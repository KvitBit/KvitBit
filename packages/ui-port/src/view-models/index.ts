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
  AutosaveTrailing,
  AutosaveView,
  AutosaveWriteOutcome,
} from "./autosave";
export {
  AUTOSAVE_DELAY_MS,
  Autosave,
  AutosaveSchema,
} from "./autosave";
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
  VatRateUnavailable,
} from "./calculation";
export type {
  FieldIssue,
  FieldPath,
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
  ImportCopy,
  ImportFile,
  ImportGuide,
  ImportInspection,
  ImportProvider,
  ImportResult,
  ImportSelection,
  ImportWarning,
} from "./imports";
export {
  canImportData,
  importCopy,
  importGuide,
  importProviders,
  importReport,
  importWarningReason,
  isSkippedImportItem,
  toggleImportCategory,
} from "./imports";
export type {
  DigestRow,
  OverrideCell,
  OverrideIntent,
  OverrideRow,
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
  emptyWebhookDraft,
  isClockTime,
  isWebhookDraftValid,
  overrideResetPatch,
  overrideRows,
  overrideTogglePatch,
  quietHoursPatch,
  quietHoursSummary,
  setDigest,
  supportedTimeZones,
  timeZoneOptions,
  toggleDraftTopic,
  upsertWebhook,
  webhookCreateBody,
  webhookDraftErrors,
  webhookRows,
  webhookTestText,
} from "./notification-settings";
export type {
  InboxTab,
  NotificationItem,
  NotificationTarget,
  PreferenceCell,
  PreferenceRow,
  PreferenceToggle,
  PushDeviceRow,
} from "./notifications";
export {
  bellLabel,
  channelLabel,
  inboxEmptyText,
  markItemsRead,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TOPICS,
  notificationChannels,
  notificationItem,
  notificationRoute,
  preferencePatch,
  preferenceRows,
  preferenceRowsFor,
  pushDeviceRows,
  pushTestText,
  setPreference,
  systemNoticeKey,
  systemNoticeText,
  topicLabel,
  UNREAD_BADGE_CAP,
  unreadBadge,
  visibleSystemNotices,
} from "./notifications";
export type {
  DocumentBillingValues,
  EffectiveBilling,
  Resolved,
  SettingLayers,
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
  KeyChord,
  NavSection,
  RouteBase,
  RouteOf,
  RouteTag,
  ShortcutAction,
  WorkspaceRoute,
} from "./routes";
export {
  activeSection,
  BankMovementListQuery,
  ContactListQuery,
  ContactRef,
  DocumentDialog,
  DocumentListQuery,
  DuplicateRef,
  EditorSource,
  ExpenseListQuery,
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
  TemplateRef,
  WEB_NAV,
} from "./routes";
export type {
  AreaLevel,
  AreaRow,
  ConsentDiff,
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
  canManageWorkspaceSettings,
  canSwitchContactsBackend,
} from "./workspace-permissions";
