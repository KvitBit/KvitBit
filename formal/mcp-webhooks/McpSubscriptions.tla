---------------------------- MODULE McpSubscriptions ----------------------------
(*
 * Bounded TLA+ model of ADR-0016 MCP Streamable HTTP Resource Subscriptions:
 * - Session ownership bound to authenticating (grant, user, workspace)
 * - Per-URI read scope authorization on subscribe and live/replay SSE delivery
 * - User isolation on `kvitbit://notifications` (`user_id` filter in `mcp_resource_events`)
 * - Single active stream per session via monotonic `stream_generation` superseding
 * - Two-phase sequence allocation & commit serialized on `sync_watermarks` (`FOR NO KEY UPDATE`)
 *   so out-of-order commits can never be skipped by an advancing SSE cursor
 * - Cloud Run 240 s (+ jitter) rollover, `Last-Event-ID` cursor continuity, and synthetic refresh
 *   on aged-out retention purge (including when all events for the Workspace were purged)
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
  sessionGen,          \* Nat: monotonic stream_generation in mcp_sessions
  subs,                \* SUBSET Uris: active mcp_subscriptions rows for s1
  events,              \* Seq([uri: Uris, user: Grants \cup {"all"}, committed: BOOLEAN])
  purgedUpTo,          \* 0..MaxSeq: housekeeping purged events 1..purgedUpTo
  streamOpen,          \* BOOLEAN: whether a GET /mcp SSE reader is attached
  streamGen,           \* Nat: generation observed when current reader opened
  streamCursor,        \* 0..MaxSeq: Last-Event-ID cursor processed by client
  crossGrantViolation, \* BOOLEAN: non-owner mutated or opened session s1
  crossUserDelivery,   \* BOOLEAN: user-scoped notification delivered to another user
  unauthDelivery,      \* BOOLEAN: event delivered after grant revoked or scope removed
  staleGenDelivery,    \* BOOLEAN: superseded stream delivered an event
  closedDelivery,      \* BOOLEAN: event delivered after DELETE /mcp closed session
  missedEvent          \* BOOLEAN: committed event skipped across rollover/purge/commit race

vars == <<
  grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
  events, purgedUpTo, streamOpen, streamGen, streamCursor,
  crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
  closedDelivery, missedEvent
>>

EventRecord == [uri: Uris, user: Grants \cup {"all"}, committed: BOOLEAN]

AllCommitted == \A i \in 1..Len(events) : events[i].committed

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
  /\ crossGrantViolation \in BOOLEAN
  /\ crossUserDelivery \in BOOLEAN
  /\ unauthDelivery \in BOOLEAN
  /\ staleGenDelivery \in BOOLEAN
  /\ closedDelivery \in BOOLEAN
  /\ missedEvent \in BOOLEAN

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
  /\ crossGrantViolation = FALSE
  /\ crossUserDelivery = FALSE
  /\ unauthDelivery = FALSE
  /\ staleGenDelivery = FALSE
  /\ closedDelivery = FALSE
  /\ missedEvent = FALSE

\* POST /mcp initialize mints a session bound to authenticating grant g.
Initialize(g) ==
  /\ sessionState = "none"
  /\ grantActive[g]
  /\ sessionOwner' = g
  /\ sessionState' = "active"
  /\ UNCHANGED <<grantActive, grantScope, sessionGen, subs, events, purgedUpTo,
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery, missedEvent>>

\* POST /mcp resources/subscribe
Subscribe(g, u) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ u \in grantScope[g]
  /\ (Bug = "no_session_binding" \/ sessionOwner = g)
  /\ subs' = subs \cup {u}
  /\ crossGrantViolation' = (crossGrantViolation \/ (sessionOwner /= g))
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, events,
                 purgedUpTo, streamOpen, streamGen, streamCursor,
                 crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery, missedEvent>>

\* POST /mcp resources/unsubscribe
Unsubscribe(g, u) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ sessionOwner = g
  /\ u \in subs
  /\ subs' = subs \ {u}
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, events,
                 purgedUpTo, streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery, missedEvent>>

\* GET /mcp opens (or reconnects after 240 s rollover with Last-Event-ID = streamCursor).
\* Under Postgres MVCC, latestEventSeq / minEventSeq see only committed, unpurged rows.
\* If streamCursor aged past retention (including empty-table purge), emits synthetic refresh
\* for authorized subscribed URIs and advances cursor monotonically to max(latestVisible, cursor).
OpenStream(g) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ sessionGen < 3
  /\ (Bug = "no_session_binding" \/ sessionOwner = g)
  /\ LET visibleCommitted == { i \in (purgedUpTo + 1)..Len(events) : events[i].committed }
         latestVisible    == IF visibleCommitted = {} THEN 0
                             ELSE CHOOSE i \in visibleCommitted : \A j \in visibleCommitted : j <= i
         emptyAfterPurge  == (visibleCommitted = {} /\ purgedUpTo > 0 /\ streamCursor > 0)
         agedOutPartial   == (visibleCommitted /= {} /\ purgedUpTo > 0 /\ streamCursor < purgedUpTo)
         agedOut          == (agedOutPartial \/ (emptyAfterPurge /\ Bug /= "miss_empty_purge"))
         missedPurge      == (emptyAfterPurge /\ Bug = "miss_empty_purge" /\ streamCursor < purgedUpTo)
         syntheticSeq     == IF latestVisible > streamCursor THEN latestVisible ELSE streamCursor
     IN
     /\ sessionGen' = sessionGen + 1
     /\ streamOpen' = TRUE
     /\ streamGen' = sessionGen + 1
     /\ streamCursor' = IF agedOut THEN syntheticSeq ELSE streamCursor
     /\ crossGrantViolation' = (crossGrantViolation \/ (sessionOwner /= g))
     /\ missedEvent' = (missedEvent \/ missedPurge)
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
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery, missedEvent>>

\* Clean Cloud Run ~240 s (+ jitter) rollover closes the HTTP stream while preserving streamCursor.
RolloverClose ==
  /\ streamOpen
  /\ streamOpen' = FALSE
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                 purgedUpTo, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery, missedEvent>>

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
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery, missedEvent>>

\* Phase 2 of Postgres trigger: transaction commits, making events[idx] visible under MVCC.
\* If an out-of-order commit advanced streamCursor past idx, events[idx] is permanently skipped!
CommitEvent(idx) ==
  /\ idx \in 1..Len(events)
  /\ ~events[idx].committed
  /\ events' = [events EXCEPT ![idx].committed = TRUE]
  /\ missedEvent' = (missedEvent \/ (idx <= streamCursor))
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, purgedUpTo,
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery>>

\* Housekeeping purges retained mcp_resource_events past 24 h retention (table becomes empty for ws).
PurgeEvents ==
  /\ ~streamOpen
  /\ AllCommitted
  /\ Len(events) > purgedUpTo
  /\ purgedUpTo' = Len(events)
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery, missedEvent>>

\* SSE reader queries `WHERE seq > streamCursor` (MVCC sees only committed, unpurged rows)
\* and advances streamCursor to the delivered event's seq.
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
                         events, purgedUpTo, streamGen, streamCursor,
                         crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                         closedDelivery, missedEvent>>
        ELSE IF ~subscribed THEN
          /\ streamCursor' = nextIdx
          /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
                         events, purgedUpTo, streamOpen, streamGen,
                         crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                         closedDelivery, missedEvent>>
        ELSE IF (~authOk /\ Bug /= "no_scope_recheck") THEN
          /\ streamOpen' = IF ~grantActive[owner] THEN FALSE ELSE streamOpen
          /\ streamCursor' = nextIdx
          /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
                         events, purgedUpTo, streamGen,
                         crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                         closedDelivery, missedEvent>>
        ELSE IF (~userOk /\ Bug /= "no_user_isolation") THEN
          /\ streamCursor' = nextIdx
          /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
                         events, purgedUpTo, streamOpen, streamGen,
                         crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                         closedDelivery, missedEvent>>
        ELSE
          /\ streamCursor' = nextIdx
          /\ crossUserDelivery' = (crossUserDelivery \/ ~userOk)
          /\ unauthDelivery' = (unauthDelivery \/ ~authOk)
          /\ staleGenDelivery' = (staleGenDelivery \/ ~genOk)
          /\ closedDelivery' = (closedDelivery \/ ~sessionOk)
          /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
                         events, purgedUpTo, streamOpen, streamGen, crossGrantViolation, missedEvent>>

\* DELETE /mcp terminates the session and deletes subscriptions.
DeleteSession(g) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ (Bug = "no_session_binding" \/ sessionOwner = g)
  /\ sessionState' = "closed"
  /\ subs' = IF Bug = "deliver_closed" THEN subs ELSE {}
  /\ crossGrantViolation' = (crossGrantViolation \/ (sessionOwner /= g))
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionGen, events, purgedUpTo,
                 streamOpen, streamGen, streamCursor,
                 crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery, missedEvent>>

\* OAuth grant / membership revocation or scope downgrade.
RevokeGrant(g) ==
  /\ grantActive[g]
  /\ grantActive' = [grantActive EXCEPT ![g] = FALSE]
  /\ UNCHANGED <<grantScope, sessionOwner, sessionState, sessionGen, subs, events, purgedUpTo,
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery, missedEvent>>

DowngradeScope(g, u) ==
  /\ u \in grantScope[g]
  /\ grantScope' = [grantScope EXCEPT ![g] = @ \ {u}]
  /\ UNCHANGED <<grantActive, sessionOwner, sessionState, sessionGen, subs, events, purgedUpTo,
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery,
                 closedDelivery, missedEvent>>

\* Intentional terminal state: session is closed or all grants revoked, and no stream is open.
Terminated ==
  /\ ~streamOpen
  /\ (sessionState = "closed" \/ \A g \in Grants : ~grantActive[g])
  /\ UNCHANGED vars

Next ==
  \/ \E g \in Grants : Initialize(g)
  \/ \E g \in Grants, u \in Uris : Subscribe(g, u)
  \/ \E g \in Grants, u \in Uris : Unsubscribe(g, u)
  \/ \E g \in Grants : OpenStream(g)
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
NoEventLossAcrossRollover == ~missedEvent

=============================================================================
