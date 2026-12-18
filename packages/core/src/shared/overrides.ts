/** Thin re-export from `@kvitbit/domain/engines` (shared override and reminder resolution). */
export type {
  DocumentOverrides,
  EffectiveBilling,
  EffectiveReminders,
  PartialWorkspaceBillingDefaults,
  RemindersChoice,
  Resolved,
  ResolvedDocumentDefaults,
  SeriesByKind,
  SettingLayers,
  SettingLevel,
  SettingSource,
  WorkspaceBillingDefaults,
  WorkspaceReminderPolicy,
} from "@kvitbit/domain/engines";
export {
  mergeSeriesByKind,
  PRODUCT_DEFAULTS,
  resolveBilling,
  resolveContactReminders,
  resolveDocumentDefaults,
  resolveReminders,
  resolveSetting,
} from "@kvitbit/domain/engines";
