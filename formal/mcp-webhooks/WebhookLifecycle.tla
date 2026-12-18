---------------------------- MODULE WebhookLifecycle ----------------------------
(*
 * Bounded TLA+ model of ADR-0016 Webhook Lifecycle invariants:
 * - Dual-signature secret rotation iff invariant: signs with previousSecret iff
 *   prevKey /= 0 /\ now < graceUntil (both expiry and active-grace directions checked)
 * - Manual redeliver creates a linked audit trail row without overwriting original delivery
 *   history, and dynamically evaluates current/grace secret at send time
 * - `document.paid` single-fire transition (`!isPaid(before) && isPaid(after)`) across
 *   settle, editIssued, partial credit, overpayment, and payment removal
 * - Account-wide Personal Webhook delivery via `notification_deliveries`:
 *   quiet-hours deferral, J3 live membership + enabled + workspace-filter re-check,
 *   and account-deletion hard purge
 *)
EXTENDS Naturals

CONSTANTS
  MaxTime, \* Discrete clock bound (e.g. 2 in base, 3 in wide)
  Bug      \* "none" | "sign_expired_grace" | "drop_active_grace" | "overwrite_on_redeliver"
           \* | "double_fire_overpaid" | "send_personal_deferred_early"
           \* | "send_personal_ineligible" | "leak_after_delete"

VARIABLES
  now,               \* 0..MaxTime
  activeKey,         \* 1..3
  prevKey,           \* 0..3 (0 = none)
  graceUntil,        \* 0..MaxTime (valid while prevKey > 0 /\ now < graceUntil)
  badSignature,      \* BOOLEAN: usePrev /= (prevKey /= 0 /\ now < graceUntil)
  deliveryLogLen,    \* 0..3: workspace_webhook_deliveries rows for this event
  origStatus,        \* {"none", "failed", "overwritten"}: status of initial delivery row
  redeliverLinkValid,\* BOOLEAN: every redelivered row references original delivery id
  settlement,        \* {"unpaid", "partial", "paid", "overpaid"}
  paidEmittedCount,  \* 0..4
  badPaidFire,       \* BOOLEAN: fired document.paid while already paid/overpaid
  memberActive,      \* BOOLEAN: user is live Member of target Workspace
  userDeleted,       \* BOOLEAN: auth.user deleted (cascades personal_webhooks)
  hookExists,        \* BOOLEAN: personal_webhooks row exists
  hookEnabled,       \* BOOLEAN: personal_webhooks.enabled
  wsAllowed,         \* BOOLEAN: workspace_filter_ids permits target Workspace
  quietActive,       \* BOOLEAN: delivery fell in user's quiet window
  deliveryStatus,    \* {"none", "deferred", "queued", "sent", "skipped"}
  sentEarly,         \* BOOLEAN: deferred personal webhook sent before release
  sentIneligible     \* BOOLEAN: personal webhook sent when J3 checks fail

vars == <<
  now, activeKey, prevKey, graceUntil, badSignature,
  deliveryLogLen, origStatus, redeliverLinkValid,
  settlement, paidEmittedCount, badPaidFire,
  memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
  quietActive, deliveryStatus, sentEarly, sentIneligible
>>

IsPaid(s) == s \in {"paid", "overpaid"}

ExpectedPrev == (prevKey /= 0 /\ now < graceUntil)

ActualUsePrev ==
  IF Bug = "sign_expired_grace" THEN prevKey /= 0
  ELSE IF Bug = "drop_active_grace" THEN FALSE
  ELSE ExpectedPrev

TypeOK ==
  /\ now \in 0..MaxTime
  /\ activeKey \in 1..3
  /\ prevKey \in 0..3
  /\ graceUntil \in 0..MaxTime
  /\ badSignature \in BOOLEAN
  /\ deliveryLogLen \in 0..3
  /\ origStatus \in {"none", "failed", "overwritten"}
  /\ redeliverLinkValid \in BOOLEAN
  /\ settlement \in {"unpaid", "partial", "paid", "overpaid"}
  /\ paidEmittedCount \in 0..4
  /\ badPaidFire \in BOOLEAN
  /\ memberActive \in BOOLEAN
  /\ userDeleted \in BOOLEAN
  /\ hookExists \in BOOLEAN
  /\ hookEnabled \in BOOLEAN
  /\ wsAllowed \in BOOLEAN
  /\ quietActive \in BOOLEAN
  /\ deliveryStatus \in {"none", "deferred", "queued", "sent", "skipped"}
  /\ sentEarly \in BOOLEAN
  /\ sentIneligible \in BOOLEAN

Init ==
  /\ now = 0
  /\ activeKey = 1
  /\ prevKey = 0
  /\ graceUntil = 0
  /\ badSignature = FALSE
  /\ deliveryLogLen = 0
  /\ origStatus = "none"
  /\ redeliverLinkValid = TRUE
  /\ settlement = "unpaid"
  /\ paidEmittedCount = 0
  /\ badPaidFire = FALSE
  /\ memberActive = TRUE
  /\ userDeleted = FALSE
  /\ hookExists = TRUE
  /\ hookEnabled = TRUE
  /\ wsAllowed = TRUE
  /\ quietActive = FALSE
  /\ deliveryStatus = "none"
  /\ sentEarly = FALSE
  /\ sentIneligible = FALSE

\* Advance discrete clock.
Tick ==
  /\ now < MaxTime
  /\ now' = now + 1
  /\ UNCHANGED <<activeKey, prevKey, graceUntil, badSignature,
                 deliveryLogLen, origStatus, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

\* Rotate signing secret with gracePeriod > 0 (moves current -> prev with graceUntil = now + 1)
\* or immediate cutover (grace = 0, clears prev).
RotateSecret(withGrace) ==
  /\ activeKey < 3
  /\ activeKey' = activeKey + 1
  /\ IF withGrace /\ now < MaxTime THEN
       /\ prevKey' = activeKey
       /\ graceUntil' = now + 1
     ELSE
       /\ prevKey' = 0
       /\ graceUntil' = 0
  /\ UNCHANGED <<now, badSignature, deliveryLogLen, origStatus, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

\* Explicit POST .../expire-previous-secret clears grace secret immediately.
ExpirePreviousSecret ==
  /\ prevKey /= 0
  /\ prevKey' = 0
  /\ graceUntil' = 0
  /\ UNCHANGED <<now, activeKey, badSignature, deliveryLogLen, origStatus, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

\* Outbound webhook send/retry evaluates grace window dynamically at attempt time (both iff halves).
SignAttempt ==
  /\ badSignature' = (badSignature \/ (ActualUsePrev /= ExpectedPrev))
  /\ UNCHANGED <<now, activeKey, prevKey, graceUntil,
                 deliveryLogLen, origStatus, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

\* Record an initial failed workspace webhook delivery row in workspace_webhook_deliveries.
RecordInitialDelivery ==
  /\ deliveryLogLen = 0
  /\ deliveryLogLen' = 1
  /\ origStatus' = "failed"
  /\ badSignature' = (badSignature \/ (ActualUsePrev /= ExpectedPrev))
  /\ UNCHANGED <<now, activeKey, prevKey, graceUntil, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

\* Manual redeliver appends a new delivery row linked to original without mutating original row,
\* and signs using current + active-grace secrets at send time.
Redeliver ==
  /\ deliveryLogLen >= 1
  /\ deliveryLogLen < 3
  /\ badSignature' = (badSignature \/ (ActualUsePrev /= ExpectedPrev))
  /\ IF Bug = "overwrite_on_redeliver" THEN
       /\ origStatus' = "overwritten"
       /\ deliveryLogLen' = deliveryLogLen
       /\ redeliverLinkValid' = FALSE
     ELSE
       /\ origStatus' = origStatus
       /\ deliveryLogLen' = deliveryLogLen + 1
       /\ redeliverLinkValid' = redeliverLinkValid
  /\ UNCHANGED <<now, activeKey, prevKey, graceUntil,
                 settlement, paidEmittedCount, badPaidFire,
                 memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

\* Settlement transition (payment.recorded, editIssued, partial credit, payment.removed).
SettleTo(nextS) ==
  /\ nextS /= settlement
  /\ paidEmittedCount < 4
  /\ LET fires == IF Bug = "double_fire_overpaid"
                  THEN IsPaid(nextS)
                  ELSE (~IsPaid(settlement) /\ IsPaid(nextS))
     IN
     /\ settlement' = nextS
     /\ paidEmittedCount' = IF fires THEN paidEmittedCount + 1 ELSE paidEmittedCount
     /\ badPaidFire' = (badPaidFire \/ (fires /\ IsPaid(settlement)))
  /\ UNCHANGED <<now, activeKey, prevKey, graceUntil, badSignature,
                 deliveryLogLen, origStatus, redeliverLinkValid,
                 memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

\* Fan-out enqueues one personal webhook delivery into notification_deliveries.
FanoutPersonal(inQuiet) ==
  /\ deliveryStatus = "none"
  /\ memberActive /\ ~userDeleted /\ hookExists /\ hookEnabled /\ wsAllowed
  /\ quietActive' = inQuiet
  /\ deliveryStatus' = IF inQuiet THEN "deferred" ELSE "queued"
  /\ UNCHANGED <<now, activeKey, prevKey, graceUntil, badSignature,
                 deliveryLogLen, origStatus, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                 sentEarly, sentIneligible>>

\* Quiet-hours release wake moves deferred -> queued.
ReleaseDeferred ==
  /\ deliveryStatus = "deferred"
  /\ deliveryStatus' = "queued"
  /\ quietActive' = FALSE
  /\ UNCHANGED <<now, activeKey, prevKey, graceUntil, badSignature,
                 deliveryLogLen, origStatus, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                 sentEarly, sentIneligible>>

\* NotificationDispatch claim + send for personal webhook (re-checks J3 live eligibility).
DispatchPersonal ==
  /\ deliveryStatus \in {"deferred", "queued"}
  /\ LET isDeferred == (deliveryStatus = "deferred")
         eligible == (memberActive /\ ~userDeleted /\ hookExists /\ hookEnabled /\ wsAllowed)
     IN
     IF isDeferred /\ Bug /= "send_personal_deferred_early" THEN
       UNCHANGED vars
     ELSE IF ~eligible /\ Bug /= "send_personal_ineligible" THEN
       /\ deliveryStatus' = "skipped"
       /\ UNCHANGED <<now, activeKey, prevKey, graceUntil, badSignature,
                      deliveryLogLen, origStatus, redeliverLinkValid,
                      settlement, paidEmittedCount, badPaidFire,
                      memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                      quietActive, sentEarly, sentIneligible>>
     ELSE
       /\ deliveryStatus' = "sent"
       /\ sentEarly' = (sentEarly \/ isDeferred)
       /\ sentIneligible' = (sentIneligible \/ ~eligible)
       /\ UNCHANGED <<now, activeKey, prevKey, graceUntil, badSignature,
                      deliveryLogLen, origStatus, redeliverLinkValid,
                      settlement, paidEmittedCount, badPaidFire,
                      memberActive, userDeleted, hookExists, hookEnabled, wsAllowed,
                      quietActive>>

\* Concurrent churn on membership, webhook settings, workspace filter, or account deletion.
RemoveMember ==
  /\ memberActive
  /\ memberActive' = FALSE
  /\ UNCHANGED <<now, activeKey, prevKey, graceUntil, badSignature,
                 deliveryLogLen, origStatus, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 userDeleted, hookExists, hookEnabled, wsAllowed,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

DisableHook ==
  /\ hookExists /\ hookEnabled
  /\ hookEnabled' = FALSE
  /\ UNCHANGED <<now, activeKey, prevKey, graceUntil, badSignature,
                 deliveryLogLen, origStatus, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 memberActive, userDeleted, hookExists, wsAllowed,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

RestrictWorkspaceFilter ==
  /\ hookExists /\ wsAllowed
  /\ wsAllowed' = FALSE
  /\ UNCHANGED <<now, activeKey, prevKey, graceUntil, badSignature,
                 deliveryLogLen, origStatus, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 memberActive, userDeleted, hookExists, hookEnabled,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

DeleteAccount ==
  /\ ~userDeleted
  /\ userDeleted' = TRUE
  /\ memberActive' = FALSE
  /\ hookExists' = IF Bug = "leak_after_delete" THEN hookExists ELSE FALSE
  /\ UNCHANGED <<now, activeKey, prevKey, graceUntil, badSignature,
                 deliveryLogLen, origStatus, redeliverLinkValid,
                 settlement, paidEmittedCount, badPaidFire,
                 hookEnabled, wsAllowed,
                 quietActive, deliveryStatus, sentEarly, sentIneligible>>

Next ==
  \/ Tick
  \/ \E g \in BOOLEAN : RotateSecret(g)
  \/ ExpirePreviousSecret
  \/ SignAttempt
  \/ RecordInitialDelivery
  \/ Redeliver
  \/ \E s \in {"unpaid", "partial", "paid", "overpaid"} : SettleTo(s)
  \/ \E q \in BOOLEAN : FanoutPersonal(q)
  \/ ReleaseDeferred
  \/ DispatchPersonal
  \/ RemoveMember
  \/ DisableHook
  \/ RestrictWorkspaceFilter
  \/ DeleteAccount

Spec == Init /\ [][Next]_vars

\* --- Safety Invariants ---

DualSignatureGraceInvariant == ~badSignature
RedeliverCreatesAuditTrail == (origStatus /= "overwritten") /\ redeliverLinkValid
DocumentPaidSingleFire == ~badPaidFire
PersonalDeferredNotSentEarly == ~sentEarly
PersonalNoIneligibleSend == ~sentIneligible
DeletedUserHasNoHook == userDeleted => ~hookExists

=============================================================================
