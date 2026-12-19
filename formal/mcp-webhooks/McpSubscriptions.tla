---------------------------- MODULE McpSubscriptions ----------------------------
(*
 * Bounded TLA+ model of ADR-0016 MCP Streamable HTTP Resource Subscriptions:
 * - Session ownership bound to authenticating (grant, user, workspace)
 * - Per-URI read scope authorization on subscribe and live/replay SSE delivery
 * - User isolation on `kvitbit://notifications` (`user_id` filter in `mcp_resource_events`)
 * - Single active stream per session via monotonic `stream_generation` superseding
 * - Two-phase sequence allocation & commit serialized on `sync_watermarks` (`FOR NO KEY UPDATE`)
 *   so out-of-order commits can never be skipped by an advancing SSE cursor
 * - Separate initial GET /mcp (priming at LatestWatermark) vs Cloud Run rollover reconnect with
 *   `Last-Event-ID` and `sync_watermarks.mcp_purged_seq` aging (handling Last-Event-ID: 0 and
 *   partial/full purges without spurious refreshes on caught-up cursors)
 * - `DELETE /mcp` session termination silencing subscriptions and streams
 *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  Grants,   \* e.g. {"g1", "g2"} representing two distinct users' OAuth grants in one workspace
  Uris,     \* e.g. {"notif", "doc"} ("notif" is user-scoped, "doc" is workspace-scoped)
  MaxSeq,   \* Maximum number of resource events appended to mcp_resource_events
  Bug       \* "none" | "no_session_binding" | "no_user_isolation" | "no_scope_recheck"
            \* | "no_generation_fence" | "deliver_closed"
            \* | "no_commit_lock" | "miss_empty_purge"

VARIABLES
  grantActive,         \* [Grants -> BOOLEAN]: OAuth grant & membership still active
  grantScope,          \* [Grants -> SUBSET Uris]: read scopes currently held by grant
  sessionOwner,        \* Grants \cup {"none"}: owner bound to session s1 at initialize
  sessionState,        \* {"none", "active", "closed"}
  sessionGen,          \* Nat: monotonic stream_generation in mcp_sessions (0 = never opened)
  subs,                \* SUBSET Uris: active mcp_subscriptions rows for s1
  events,              \* Seq([uri: Uris, user: Grants \cup {"all"}, committed: BOOLEAN])
  purgedUpTo,          \* 0..MaxSeq: sync_watermarks.mcp_purged_seq after housekeeping purge
  streamOpen,          \* BOOLEAN: whether a GET /mcp SSE reader is currently attached
  streamGen,           \* Nat: generation observed when current reader opened
  streamCursor,        \* 0..MaxSeq: Last-Event-ID cursor held by client
  covered,             \* SUBSET (1..MaxSeq): event indices covered by initial open, subscribe baseline, delivery, or synthetic refresh
  crossGrantViolation, \* BOOLEAN: non-owner mutated or opened session s1
  crossUserDelivery,   \* BOOLEAN: user-scoped notification delivered to another user
  unauthDelivery,      \* BOOLEAN: event delivered after grant revoked or scope removed
  staleGenDelivery,    \* BOOLEAN: superseded stream delivered an event
  closedDelivery       \* BOOLEAN: event delivered after DELETE /mcp closed session

vars == <<
  grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
  events, purgedUpTo, streamOpen, streamGen, streamCursor, covered,
  crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
  closedDelivery
>>

EventRecord == [uri: Uris, user: Grants \cup {"all"}, committed: BOOLEAN]

AllCommitted == \A i \in 1..Len(events) : events[i].committed

MaxNat(a, b) == IF a >= b THEN a ELSE b

VisibleCommitted == { i \in (purgedUpTo + 1)..Len(events) : events[i].committed }

LatestWatermark ==
  IF VisibleCommitted = {} THEN purgedUpTo
  ELSE MaxNat(
         purgedUpTo,
         CHOOSE i \in VisibleCommitted : \A j \in VisibleCommitted : j <= i
       )

TypeOK ==
  /\ grantActive \in [Grants -> BOOLEAN]
  /\ grantScope \in [Grants -> SUBSET Uris]
  /\ sessionOwner \in Grants \cup {"none"}
  /\ sessionState \in {"none", "active", "closed"}
  /\ sessionGen \in 0..3
  /\ subs \in SUBSET Uris
  /\ Len(events) <= MaxSeq
  /\ \A i \in 1..Len(events) : events[i] \in EventRecord
  /\ purgedUpTo \in 0..MaxSeq
  /\ purgedUpTo <= Len(events)
  /\ streamOpen \in BOOLEAN
  /\ streamGen \in 0..3
  /\ streamCursor \in 0..MaxSeq
  /\ covered \in SUBSET (1..MaxSeq)
  /\ crossGrantViolation \in BOOLEAN
  /\ crossUserDelivery \in BOOLEAN
  /\ unauthDelivery \in BOOLEAN
  /\ staleGenDelivery \in BOOLEAN
  /\ closedDelivery \in BOOLEAN

Init ==
  /\ grantActive = [g \in Grants |-> TRUE]
  /\ grantScope = [g \in Grants |-> Uris]
  /\ sessionOwner = "none"
  /\ sessionState = "none"
  /\ sessionGen = 0
  /\ subs = {}
  /\ events = <<>>
  /\ purgedUpTo = 0
  /\ streamOpen = FALSE
  /\ streamGen = 0
  /\ streamCursor = 0
  /\ covered = {}
  /\ crossGrantViolation = FALSE
  /\ crossUserDelivery = FALSE
  /\ unauthDelivery = FALSE
  /\ staleGenDelivery = FALSE
  /\ closedDelivery = FALSE

\* POST /mcp initialize mints a session bound to authenticating grant g.
Initialize(g) ==
  /\ sessionState = "none"
  /\ grantActive[g]
  /\ sessionOwner' = g
  /\ sessionState' = "active"
  /\ UNCHANGED <<grantActive, grantScope, sessionGen, subs, events, purgedUpTo,
                 streamOpen, streamGen, streamCursor, covered,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery>>

\* POST /mcp resources/subscribe
Subscribe(g, u) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ u \in grantScope[g]
  /\ (Bug = "no_session_binding" \/ sessionOwner = g)
  /\ subs' = subs \cup {u}
  \* Events already committed for u before subscribing are not required retroactively.
  /\ covered' = covered \cup { i \in 1..Len(events) : events[i].uri = u /\ events[i].committed }
  /\ crossGrantViolation' = (crossGrantViolation \/ (sessionOwner /= g))
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, events,
                 purgedUpTo, streamOpen, streamGen, streamCursor,
                 crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* POST /mcp resources/unsubscribe
Unsubscribe(g, u) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ sessionOwner = g
  /\ u \in subs
  /\ subs' = subs \ {u}
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, events,
                 purgedUpTo, streamOpen, streamGen, streamCursor, covered,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery>>

\* First GET /mcp without Last-Event-ID: server primes at LatestWatermark (GREATEST(MAX(seq), mcp_purged_seq)).
OpenInitialStream(g) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ sessionGen = 0
  /\ (Bug = "no_session_binding" \/ sessionOwner = g)
  /\ LET latest == LatestWatermark
     IN
     /\ sessionGen' = 1
     /\ streamOpen' = TRUE
     /\ streamGen' = 1
     /\ streamCursor' = latest
     /\ covered' = covered \cup (1..latest)
     /\ crossGrantViolation' = (crossGrantViolation \/ (sessionOwner /= g))
     /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, subs, events, purgedUpTo,
                    crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* Subsequent GET /mcp resuming after rollover/disconnect with Last-Event-ID = streamCursor.
\* Base checks sync_watermarks.mcp_purged_seq (streamCursor < purgedUpTo); mutant miss_empty_purge
\* skips synthetic refresh when mcp_resource_events is empty (reproducing the buggy minEventSeq check).
ReconnectStream(g) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ sessionGen > 0
  /\ ~streamOpen
  /\ sessionGen < 3
  /\ (Bug = "no_session_binding" \/ sessionOwner = g)
  /\ LET latest == LatestWatermark
         agedOut ==
           IF Bug = "miss_empty_purge"
           THEN (VisibleCommitted /= {} /\ purgedUpTo > 0 /\ streamCursor < purgedUpTo)
           ELSE (streamCursor < purgedUpTo)
         syntheticSeq == MaxNat(latest, streamCursor)
     IN
     /\ sessionGen' = sessionGen + 1
     /\ streamOpen' = TRUE
     /\ streamGen' = sessionGen + 1
     /\ streamCursor' = IF agedOut THEN syntheticSeq ELSE streamCursor
     /\ covered' = IF agedOut THEN (covered \cup (1..syntheticSeq)) ELSE covered
     /\ crossGrantViolation' = (crossGrantViolation \/ (sessionOwner /= g))
     /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, subs, events, purgedUpTo,
                    crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* Another Cloud Run container accepts a new GET /mcp for the same session, bumping stream_generation
\* while the older container's reader still holds the previous streamGen.
SupersedeStream ==
  /\ sessionState = "active"
  /\ streamOpen
  /\ sessionGen < 3
  /\ sessionGen' = sessionGen + 1
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, subs, events, purgedUpTo,
                 streamOpen, streamGen, streamCursor, covered,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery>>

\* Clean Cloud Run ~240 s (+ 0-10 s jitter) rollover closes the HTTP stream while preserving streamCursor.
RolloverClose ==
  /\ streamOpen
  /\ streamOpen' = FALSE
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                 purgedUpTo, streamGen, streamCursor, covered,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery>>

\* Phase 1 of Postgres trigger: allocate identity seq in mcp_resource_events.
\* Under sync_watermarks FOR NO KEY UPDATE (Bug /= "no_commit_lock"), a second transaction in the
\* same Workspace cannot allocate a seq until the prior transaction commits.
AllocateEvent(u, target) ==
  /\ subs /= {}
  /\ Len(events) < MaxSeq
  /\ (Bug = "no_commit_lock" \/ AllCommitted)
  /\ IF u = "notif" THEN target \in Grants ELSE target = "all"
  /\ events' = Append(events, [uri |-> u, user |-> target, committed |-> FALSE])
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, purgedUpTo,
                 streamOpen, streamGen, streamCursor, covered,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery>>

\* Phase 2 of Postgres trigger: transaction commits, making events[idx] visible under MVCC.
CommitEvent(idx) ==
  /\ idx \in 1..Len(events)
  /\ ~events[idx].committed
  /\ events' = [events EXCEPT ![idx].committed = TRUE]
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, purgedUpTo,
                 streamOpen, streamGen, streamCursor, covered,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery>>

\* Housekeeping purges retained mcp_resource_events past 24 h retention (partial or full purge)
\* and atomically advances sync_watermarks.mcp_purged_seq (purgedUpTo).
PurgeEvents ==
  /\ ~streamOpen
  /\ AllCommitted
  /\ Len(events) > purgedUpTo
  /\ \E p \in (purgedUpTo + 1)..Len(events) :
       purgedUpTo' = p
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                 streamOpen, streamGen, streamCursor, covered,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery>>

\* SSE reader queries `WHERE seq > streamCursor` (MVCC sees only committed, unpurged rows)
\* and advances streamCursor to the processed event's seq.
ProcessNextEvent ==
  /\ streamOpen
  /\ LET visible == { i \in (streamCursor + 1)..Len(events) :
                        i > purgedUpTo /\ events[i].committed }
     IN
     /\ visible /= {}
     /\ LET nextIdx == CHOOSE i \in visible : \A j \in visible : i <= j
            ev == events[nextIdx]
            owner == sessionOwner
            sessionOk == (sessionState = "active")
            genOk == (streamGen = sessionGen)
            authOk == (owner /= "none" /\ grantActive[owner] /\ ev.uri \in grantScope[owner])
            userOk == (ev.user = "all" \/ ev.user = owner)
            subscribed == (ev.uri \in subs)
        IN
        IF (~sessionOk /\ Bug /= "deliver_closed") \/ (~genOk /\ Bug /= "no_generation_fence") THEN
          \* Reader detects closed session or superseded generation and exits cleanly.
          /\ streamOpen' = FALSE
          /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
                         events, purgedUpTo, streamGen, streamCursor, covered,
                         crossGrantViolation, crossUserDelivery, unauthDelivery,
                         staleGenDelivery, closedDelivery>>
        ELSE IF ~subscribed THEN
          /\ streamCursor' = nextIdx
          /\ covered' = covered \cup {nextIdx}
          /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
                         events, purgedUpTo, streamOpen, streamGen,
                         crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                         closedDelivery>>
        ELSE IF (~authOk /\ Bug /= "no_scope_recheck") THEN
          /\ streamOpen' = IF ~grantActive[owner] THEN FALSE ELSE streamOpen
          /\ streamCursor' = nextIdx
          /\ covered' = covered \cup {nextIdx}
          /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
                         events, purgedUpTo, streamGen,
                         crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                         closedDelivery>>
        ELSE IF (~userOk /\ Bug /= "no_user_isolation") THEN
          /\ streamCursor' = nextIdx
          /\ covered' = covered \cup {nextIdx}
          /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
                         events, purgedUpTo, streamOpen, streamGen,
                         crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                         closedDelivery>>
        ELSE
          /\ streamCursor' = nextIdx
          /\ covered' = covered \cup {nextIdx}
          /\ crossUserDelivery' = (crossUserDelivery \/ ~userOk)
          /\ unauthDelivery' = (unauthDelivery \/ ~authOk)
          /\ staleGenDelivery' = (staleGenDelivery \/ ~genOk)
          /\ closedDelivery' = (closedDelivery \/ ~sessionOk)
          /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
                         events, purgedUpTo, streamOpen, streamGen, crossGrantViolation>>

\* DELETE /mcp terminates the session and deletes subscriptions.
DeleteSession(g) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ (Bug = "no_session_binding" \/ sessionOwner = g)
  /\ sessionState' = "closed"
  /\ subs' = IF Bug = "deliver_closed" THEN subs ELSE {}
  /\ crossGrantViolation' = (crossGrantViolation \/ (sessionOwner /= g))
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionGen, events, purgedUpTo,
                 streamOpen, streamGen, streamCursor, covered,
                 crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* OAuth grant / membership revocation or scope downgrade.
RevokeGrant(g) ==
  /\ grantActive[g]
  /\ grantActive' = [grantActive EXCEPT ![g] = FALSE]
  /\ UNCHANGED <<grantScope, sessionOwner, sessionState, sessionGen, subs, events, purgedUpTo,
                 streamOpen, streamGen, streamCursor, covered,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery>>

DowngradeScope(g, u) ==
  /\ u \in grantScope[g]
  /\ grantScope' = [grantScope EXCEPT ![g] = @ \ {u}]
  /\ UNCHANGED <<grantActive, sessionOwner, sessionState, sessionGen, subs, events,
                 purgedUpTo, streamOpen, streamGen, streamCursor, covered,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery>>

\* Intentional terminal state: session is closed or all grants revoked, and no stream is open.
Terminated ==
  /\ ~streamOpen
  /\ (sessionState = "closed" \/ \A g \in Grants : ~grantActive[g])
  /\ UNCHANGED vars

Next ==
  \/ \E g \in Grants : Initialize(g)
  \/ \E g \in Grants, u \in Uris : Subscribe(g, u)
  \/ \E g \in Grants, u \in Uris : Unsubscribe(g, u)
  \/ \E g \in Grants : OpenInitialStream(g)
  \/ \E g \in Grants : ReconnectStream(g)
  \/ SupersedeStream
  \/ RolloverClose
  \/ \E u \in Uris, t \in Grants \cup {"all"} : AllocateEvent(u, t)
  \/ \E i \in 1..MaxSeq : CommitEvent(i)
  \/ PurgeEvents
  \/ ProcessNextEvent
  \/ \E g \in Grants : DeleteSession(g)
  \/ \E g \in Grants : RevokeGrant(g)
  \/ \E g \in Grants, u \in Uris : DowngradeScope(g, u)
  \/ Terminated

Spec == Init /\ [][Next]_vars

\* --- Safety Invariants ---

SessionOwnershipBound == ~crossGrantViolation
NoCrossUserNotification == ~crossUserDelivery
NoUnauthorizedDelivery == ~unauthDelivery
SingleActiveStreamDelivery == ~staleGenDelivery
ClosedSessionSilent == ~closedDelivery

\* Pure state-derived invariant (zero reference to Bug): whenever an active session has an open
\* stream, every committed event that is subscribed, authorized, targeted to this owner, and not
\* yet covered (by initial open, subscribe baseline, delivery, or synthetic refresh) must still
\* be reachable by future live/replay drain (above both streamCursor and purgedUpTo).
NoEventLossAcrossRollover ==
  (sessionGen > 0 /\ streamOpen /\ sessionState = "active"
    /\ sessionOwner /= "none" /\ grantActive[sessionOwner]) =>
    \A i \in 1..Len(events) :
      (events[i].committed
        /\ i \notin covered
        /\ events[i].uri \in subs
        /\ events[i].uri \in grantScope[sessionOwner]
        /\ (events[i].user = "all" \/ events[i].user = sessionOwner))
      => (i > streamCursor /\ i > purgedUpTo)

=============================================================================
