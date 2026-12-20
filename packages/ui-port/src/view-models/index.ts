/**
 * Pure view-model and form-state helpers shared by Web and Mobile (ui-port-contracts 2.7, 2.8,
 * 2.10, 8.5, 8.6, 8.10, 8.15, 8.21).
 */

export type {
  AutosaveDirective,
  AutosaveGate,
  AutosaveHoldReason,
  AutosaveInput,
  AutosaveMode,
  AutosavePendingRow,
  AutosaveStatus,
  AutosaveStep,
  AutosaveTone,
  AutosaveWriteOutcome,
} from "./autosave";
export {
  AUTOSAVE_DELAY_MS,
  Autosave,
  AutosaveSchema,
} from "./autosave";
export type {
  BankMailFeedDirtyFields,
  BankMailFeedDraft,
} from "./bank-mail-feed";
export {
  areAllowedSendersValid,
  CLEAN_FEED_DIRTY_FIELDS,
  canAutosaveFeedDraft,
  diffFeedPatch,
  dirtyFieldsFromDiff,
  feedDraftFromView,
  formatAllowedSenders,
  isOlderFeedRevision,
  mergeFeedWithDraft,
  parseAllowedSenders,
  rebaseUntouchedDraft,
  sameFeedDraft,
} from "./bank-mail-feed";
export type { Crumb } from "./breadcrumbs";
export { breadcrumbs } from "./breadcrumbs";
export type {
  FxRate,
  LivePreview,
  PreviewInput,
  PreviewLine,
} from "./calculation";
export {
  calculate,
  displayAmount,
  PreviewSync,
  rateFor,
  sameBreakdown,
} from "./calculation";
export type {
  FieldIssue,
  FormContext,
} from "./form";
export {
  DecimalText,
  Form,
  FormSpec,
  mapServerIssues,
  parseDecimalText,
} from "./form";
export type {
  ImportFile,
  ImportInspection,
  ImportOutcomeCountItem,
  ImportOutcomeView,
  ImportProvider,
  ImportResult,
  ImportSelection,
  ImportStatusLookupError,
  ImportStatusView,
  ImportWarning,
} from "./imports";
export {
  canDismissImportOutcome,
  canImportData,
  classifyImportStatusError,
  correctionPredecessorOf,
  decodePendingImport,
  describeImportOutcome,
  encodePendingImport,
  importCopy,
  importFailureReasonCode,
  importGuide,
  importOutcomeCopy,
  importProviders,
  importReport,
  importWarningReason,
  isConfirmedImportRejection,
  isImportConfirmedComplete,
  isSkippedImportItem,
  PendingImportRecord,
  pendingImportStorageKey,
  sanitizePendingImportStatus,
  toggleImportCategory,
} from "./imports";
export type {
  DigestRow,
  OverrideCell,
  OverrideIntent,
  OverrideRow,
  PersonalWebhookDraft,
  PersonalWebhookDraftErrors,
  PersonalWebhookRow,
  WebhookDeliveryRow,
  WebhookDeliveryTone,
  WebhookDraft,
  WebhookDraftErrors,
  WebhookRow,
} from "./notification-settings";
export {
  canManageWebhooks,
  DEFAULT_TIME_ZONE,
  DIGEST_MODES,
  digestModeLabel,
  digestPatch,
  digestRows,
  emptyPersonalWebhookDraft,
  emptyWebhookDraft,
  isPersonalWebhookDraftValid,
  isWebhookDraftValid,
  isWebhookRotating,
  overrideResetPatch,
  overrideRows,
  overrideTogglePatch,
  personalWebhookCreateBody,
  personalWebhookDraftErrors,
  personalWebhookDraftFromView,
  personalWebhookPatchBody,
  personalWebhookRows,
  personalWebhookScopeLabel,
  prependWebhookDelivery,
  quietHoursPatch,
  quietHoursSummary,
  setDigest,
  setPersonalDraftAllWorkspaces,
  supportedTimeZones,
  timeZoneOptions,
  toggleDraftTopic,
  togglePersonalDraftTopic,
  togglePersonalDraftWorkspace,
  upsertPersonalWebhook,
  upsertWebhook,
  WEBHOOK_ROTATE_GRACE_PRESETS,
  webhookCreateBody,
  webhookDeliveryRows,
  webhookDeliveryStatusLabel,
  webhookDraftErrors,
  webhookRotateBody,
  webhookRotationLabel,
  webhookRows,
  webhookTestText,
} from "./notification-settings";
export type {
  InboxTab,
  NotificationItem,
  PreferenceCell,
  PreferenceRow,
  PushDeviceRow,
} from "./notifications";
export {
  BUSINESS_ALERT_TOPICS,
  bellLabel,
  channelLabel,
  inboxEmptyText,
  markItemsRead,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TOPICS,
  notificationChannels,
  notificationItem,
  notificationRoute,
  OPERATIONAL_ALERT_TOPICS,
  preferencePatch,
  preferenceRows,
  preferenceRowsFor,
  pushDeviceRows,
  pushTestText,
  setPreference,
  systemNoticeKey,
  systemNoticeText,
  topicLabel,
  unreadBadge,
  visibleSystemNotices,
} from "./notifications";
export type {
  DocumentBillingValues,
  EffectiveBilling,
  SettingSource,
  WorkspaceBillingDefaults,
} from "./overrides";
export {
  OverrideForm,
  PRODUCT_DEFAULTS,
  resolveBilling,
  resolveReminders,
  resolveSetting,
} from "./overrides";
export type {
  NavSection,
  RouteBase,
} from "./routes";
export {
  activeSection,
  DocumentDialog,
  DocumentListQuery,
  MOBILE_NAV,
  matchShortcut,
  navLabelKey,
  Period,
  ReportTab,
  Route,
  Routes,
  SettingsSection,
  sectionRoute,
  switchWorkspace,
  WEB_NAV,
} from "./routes";
export type {
  AreaLevel,
  ScopePickerState,
} from "./scopes";
export {
  consentDiff,
  describeAccess,
  effectiveScopes,
  fromOAuthScopes,
  presetAvailable,
  roleScopeCeiling,
  ScopePicker,
  toAccessRequest,
  toOAuthScopes,
} from "./scopes";
export {
  canExportTaxProfile,
  canManageInvitations,
  canManageWorkspaceSettings,
  canSwitchContactsBackend,
  canWriteWorkspace,
} from "./workspace-permissions";
