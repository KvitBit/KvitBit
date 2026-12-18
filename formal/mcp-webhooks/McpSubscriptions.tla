---------------------------- MODULE McpSubscriptions ----------------------------
(*
 * Bounded TLA+ model of ADR-0016 MCP Streamable HTTP Resource Subscriptions:
 * - Session ownership bound to authenticating (grant, user, workspace)
 * - Per-URI read scope authorization on subscribe and live/replay SSE delivery
 * - User isolation on `kvitbit://notifications` (`user_id` filter in `mcp_resource_events`)
 * - Single active stream per session via monotonic `stream_generation` superseding
 * - Cloud Run 240 s rollover + `Last-Event-ID` cursor continuity
 * - `DELETE /mcp` session termination silencing subscriptions and streams
 *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  Grants,   \* e.g. {"g1", "g2"} representing two distinct users' OAuth grants in one workspace
  Uris,     \* e.g. {"notif", "doc"} ("notif" is user-scoped, "doc" is workspace-scoped)
  MaxSeq,   \* Maximum number of resource events appended to mcp_resource_events
  Bug       \* "none" | "no_session_binding" | "no_user_isolation" | "no_scope_recheck"
            \* | "no_generation_fence" | "deliver_closed"

VARIABLES
  grantActive,         \* [Grants -> BOOLEAN]: OAuth grant & membership still active
  grantScope,          \* [Grants -> SUBSET Uris]: read scopes currently held by grant
  sessionOwner,        \* Grants \cup {"none"}: owner bound to session s1 at initialize
  sessionState,        \* {"none", "active", "closed"}
  sessionGen,          \* Nat: monotonic stream_generation in mcp_sessions
  subs,                \* SUBSET Uris: active mcp_subscriptions rows for s1
  events,              \* Seq([uri: Uris, user: Grants \cup {"all"}])
  streamOpen,          \* BOOLEAN: whether a GET /mcp SSE reader is attached
  streamGen,           \* Nat: generation observed when current reader opened
  streamCursor,        \* 0..MaxSeq: Last-Event-ID cursor processed by client
  crossGrantViolation, \* BOOLEAN: non-owner mutated or opened session s1
  crossUserDelivery,   \* BOOLEAN: user-scoped notification delivered to another user
  unauthDelivery,      \* BOOLEAN: event delivered after grant revoked or scope removed
  staleGenDelivery,    \* BOOLEAN: superseded stream delivered an event
  closedDelivery       \* BOOLEAN: event delivered after DELETE /mcp closed session

vars == <<
  grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
  events, streamOpen, streamGen, streamCursor,
  crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery
>>

EventRecord == [uri: Uris, user: Grants \cup {"all"}]

TypeOK ==
  /\ grantActive \in [Grants -> BOOLEAN]
  /\ grantScope \in [Grants -> SUBSET Uris]
  /\ sessionOwner \in Grants \cup {"none"}
  /\ sessionState \in {"none", "active", "closed"}
  /\ sessionGen \in 0..4
  /\ subs \in SUBSET Uris
  /\ Len(events) <= MaxSeq
  /\ \A i \in 1..Len(events) : events[i] \in EventRecord
  /\ streamOpen \in BOOLEAN
  /\ streamGen \in 0..4
  /\ streamCursor \in 0..MaxSeq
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
  /\ streamOpen = FALSE
  /\ streamGen = 0
  /\ streamCursor = 0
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
  /\ UNCHANGED <<grantActive, grantScope, sessionGen, subs, events, streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* POST /mcp resources/subscribe
Subscribe(g, u) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ u \in grantScope[g]
  /\ (Bug = "no_session_binding" \/ sessionOwner = g)
  /\ subs' = subs \cup {u}
  /\ crossGrantViolation' = (crossGrantViolation \/ (sessionOwner /= g))
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, events,
                 streamOpen, streamGen, streamCursor,
                 crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* POST /mcp resources/unsubscribe
Unsubscribe(g, u) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ sessionOwner = g
  /\ u \in subs
  /\ subs' = subs \ {u}
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, events,
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* GET /mcp opens (or reconnects after 240s rollover with Last-Event-ID = streamCursor).
OpenStream(g) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ sessionGen < 4
  /\ (Bug = "no_session_binding" \/ sessionOwner = g)
  /\ sessionGen' = sessionGen + 1
  /\ streamOpen' = TRUE
  /\ streamGen' = sessionGen + 1
  /\ crossGrantViolation' = (crossGrantViolation \/ (sessionOwner /= g))
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, subs, events, streamCursor,
                 crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* Another Cloud Run container accepts a new GET /mcp for the same session, bumping stream_generation
\* while the older container's reader still holds the previous streamGen.
SupersedeStream ==
  /\ sessionState = "active"
  /\ streamOpen
  /\ sessionGen < 4
  /\ sessionGen' = sessionGen + 1
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, subs, events,
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* Clean Cloud Run ~240 s rollover closes the HTTP stream while preserving streamCursor (Last-Event-ID).
RolloverClose ==
  /\ streamOpen
  /\ streamOpen' = FALSE
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                 streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* Postgres trigger appends to mcp_resource_events (only while workspace has active subscriptions).
EmitEvent(u, target) ==
  /\ subs /= {}
  /\ Len(events) < MaxSeq
  /\ IF u = "notif" THEN target \in Grants ELSE target = "all"
  /\ events' = Append(events, [uri |-> u, user |-> target])
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs,
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* SSE reader processes the next event at seq = streamCursor + 1 (replay or live wakeup).
ProcessNextEvent ==
  /\ streamOpen
  /\ streamCursor < Len(events)
  /\ LET ev == events[streamCursor + 1]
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
       /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                      streamGen, streamCursor,
                      crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>
     ELSE IF ~subscribed THEN
       \* Unsubscribed URI advances cursor without emitting.
       /\ streamCursor' = streamCursor + 1
       /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                      streamOpen, streamGen,
                      crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>
     ELSE IF (~authOk /\ Bug /= "no_scope_recheck") THEN
       \* Periodic/pre-emit auth recheck catches revoked grant or downgraded scope.
       /\ streamOpen' = IF ~grantActive[owner] THEN FALSE ELSE streamOpen
       /\ streamCursor' = streamCursor + 1
       /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                      streamGen,
                      crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>
     ELSE IF (~userOk /\ Bug /= "no_user_isolation") THEN
       \* Another user's kvitbit://notifications event is filtered out.
       /\ streamCursor' = streamCursor + 1
       /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                      streamOpen, streamGen,
                      crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>
     ELSE
       \* Emit notifications/resources/updated to the stream.
       /\ streamCursor' = streamCursor + 1
       /\ crossUserDelivery' = (crossUserDelivery \/ ~userOk)
       /\ unauthDelivery' = (unauthDelivery \/ ~authOk)
       /\ staleGenDelivery' = (staleGenDelivery \/ ~genOk)
       /\ closedDelivery' = (closedDelivery \/ ~sessionOk)
       /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                      streamOpen, streamGen, crossGrantViolation>>

\* DELETE /mcp terminates the session and deletes subscriptions.
DeleteSession(g) ==
  /\ sessionState = "active"
  /\ grantActive[g]
  /\ (Bug = "no_session_binding" \/ sessionOwner = g)
  /\ sessionState' = "closed"
  /\ subs' = IF Bug = "deliver_closed" THEN subs ELSE {}
  /\ crossGrantViolation' = (crossGrantViolation \/ (sessionOwner /= g))
  /\ UNCHANGED <<grantActive, grantScope, sessionOwner, sessionGen, events,
                 streamOpen, streamGen, streamCursor,
                 crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

\* OAuth grant / membership revocation or scope downgrade.
RevokeGrant(g) ==
  /\ grantActive[g]
  /\ grantActive' = [grantActive EXCEPT ![g] = FALSE]
  /\ UNCHANGED <<grantScope, sessionOwner, sessionState, sessionGen, subs, events,
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

DowngradeScope(g, u) ==
  /\ u \in grantScope[g]
  /\ grantScope' = [grantScope EXCEPT ![g] = @ \ {u}]
  /\ UNCHANGED <<grantActive, sessionOwner, sessionState, sessionGen, subs, events,
                 streamOpen, streamGen, streamCursor,
                 crossGrantViolation, crossUserDelivery, unauthDelivery, staleGenDelivery, closedDelivery>>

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
  \/ \E u \in Uris, t \in Grants \cup {"all"} : EmitEvent(u, t)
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

=============================================================================
