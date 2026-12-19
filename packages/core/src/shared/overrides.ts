/** Thin re-export from `@kvitbit/domain/engines` (shared override and reminder resolution). */
export type {
  EffectiveReminders,
  RemindersChoice,
  WorkspaceBillingDefaults,
  WorkspaceReminderPolicy,
} from "@kvitbit/domain/engines";
export {
  mergeSeriesByKind,
  resolveDocumentDefaults,
  resolveReminders,
} from "@kvitbit/domain/engines";
