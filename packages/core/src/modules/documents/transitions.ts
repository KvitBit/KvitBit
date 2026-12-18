/** Thin re-export from `@kvitbit/domain/engines` (shared Document lifecycle state machine). */
export type {
  DocumentActionSubject,
  DocumentDependentsSubject,
  DocumentLifecycleSubject,
  DocumentLinkRef,
  DocumentLinksSubject,
  DocumentPaymentsSubject,
  LifecycleAction,
  LifecycleState,
  TransitionOutcome,
} from "@kvitbit/domain/engines";
export {
  canPerformDocumentAction,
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
