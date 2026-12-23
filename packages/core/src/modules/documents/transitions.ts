/** Thin re-export from `@kvitbit/domain/engines` (shared Document lifecycle state machine). */
export type {
  LifecycleAction,
  LifecycleState,
  TransitionOutcome,
} from "@kvitbit/domain/engines";
export {
  guard,
  hasDependents,
  hasFinalInvoice,
  LIFECYCLE_ACTIONS,
  LIFECYCLE_STATES,
  outcomeOf,
  paymentsBlockCancel,
  stateOf,
  TRANSITIONS,
} from "@kvitbit/domain/engines";
