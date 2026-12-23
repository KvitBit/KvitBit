/**
 * @kvitbit/core (server only): the caller-facing modules over a pure core
 * (docs/design/core-ports.md, ADR-0004). Entry points: `./contract` (browser safe: domain
 * vocabulary + `can` + `userOperationPort`), `./engines` (pure engines), `./ports` (driven
 * ports + `CoreStore`), `./runtime` (system-only job steps), `./testing` (in-memory ports,
 * test layers, fakes and controls).
 */

// Composition (core-ports 10) --------------------------------------------------------------
export type { CoreExternalPorts, CoreRepos } from "./compose/CoreLive";
export { CoreLive, CoreModulesLive } from "./compose/CoreLive";
export type { CoreOperationId } from "./contract";
export {
  AgingBucket,
  CashflowView,
  can,
  PaymentRounding,
  PushDevices,
  ReceivablesView,
  roleCan,
  roleScopeCeiling,
  userOperationPort,
  VatSummaryView,
} from "./contract";
// Module layers, driven ports and the explicit non-test members callers use ----------------
export {
  AddressBookProbeJobs,
  type AddressBookRow,
  AddressBookRowSchema,
  AddressBooks,
  AddressBooksRepo,
  ContactsBackendRepo,
  ContactsBackendSettingSchema,
  RemoteUnavailable,
} from "./modules/addressBooks";
export {
  type BankMailFeedRow,
  type BankMailInboundLogRow,
  type BankMovementRow,
  BankMovementsRepo,
} from "./modules/bankMovements";
export { ContactsRepo } from "./modules/contacts";
export {
  ApiKeyGenerator,
  CredentialAccessMode,
  Credentials,
  CredentialsLive,
  CredentialsRepo,
  type McpWorkspaceGrantRow,
  MemberCredentialsRevokerLive,
  type WorkspaceApiKeyRow,
} from "./modules/credentials";
export {
  advanceDeductionsOf,
  DeliveriesRepo,
  type DeliveryBrandingSnapshot,
  DeliveryJobs,
  DeliveryLinkSnapshot,
  type DeliveryRenderSnapshot,
  DeliveryRenderSnapshotSchema,
  DocumentRecord,
  DocumentRenderer,
  DocumentSummaryData,
  DocumentsRepo,
  DocumentViewCodec,
  DocumentViewData,
  type FrozenDeliveryRenderSnapshot,
  type IssuerSnapshotRecord,
  LineViewData,
  outstandingOf,
  type RenderOptions,
} from "./modules/documents";
export {
  type DeliveryEmailInput,
  DeliveryEmailRenderer,
} from "./modules/documents/deliveries/emailRenderer";
export { ExpensesRepo } from "./modules/expenses";
export { ImportSessionJobs, type ImportSessionWake } from "./modules/imports/jobs";
export {
  AlertJobs,
  Alerts,
  deliveryChannel,
  deliveryTargetKey,
  Inbox,
  type InboxPage,
  NotificationSettingsRepo,
  NotificationsRepo,
  NotificationTimers,
  type PersonalWebhookDeliveryRow,
  type PersonalWebhookRecord,
  PersonalWebhooks,
  PersonalWebhooksLive,
  PersonalWebhooksRepo,
  PushDevicesLive,
  PushDevicesRepo,
  SuppressBusinessAlerts,
  type SystemNoticeBodies,
  type SystemNoticeRecord,
  SystemNoticesRepo,
  WebhookSecretGenerator,
  Webhooks,
  WebhooksLive,
  WebhooksRepo,
  WorkspaceAlertPreferences,
} from "./modules/notifications";
export { NumberingSeries, NumberingSeriesRepo } from "./modules/numbering";
export { PaymentsRepo } from "./modules/payments";
export { PriceListRepo } from "./modules/pricelist";
export {
  decodeLegacyPauseColumns,
  legacyPauseColumns,
  RecurringRepo,
  type RecurringWake,
  RecurringWakeups,
  SchedulePauseReason,
  TemplateViewSchema,
  wakeDueAt,
  wakeKey,
} from "./modules/recurring";
export {
  ExportsRepo,
  ExportWorkflow,
  exportBlobKey,
  FxFixingCache,
  type ReportPdfInput,
  ReportPdfRenderer,
  ReportsSource,
  type ReportViewData,
} from "./modules/reports";
export { parseTaxExportQuery } from "./modules/reports/epo";
export {
  type ShareLink,
  ShareLinkId,
  ShareLinkKeys,
  ShareLinksRepo,
  type ShareViewEventRow,
  ShareVisitorDevice,
} from "./modules/sharelinks";
export { TaxProfilesRepo } from "./modules/taxProfile";
export {
  BrandingPreview,
  type BrandingPreviewInput,
  DEFAULT_BRANDING,
  InvitationDelivery,
  InvitationTokens,
  MEMBERSHIP_USER_UNIQUE,
  SLUG_ALIAS_UNIQUE,
  StoredImageRef,
  UserDirectory,
  WorkspacesRepo,
} from "./modules/workspaces";

export {
  CoreStore,
  StoreUnavailable,
} from "./ports";
export { FxFixings, FxFixingsLive } from "./shared/fx";
export { IdGenerator, IdGeneratorLive } from "./shared/ids";
export { makeRequestOutcome } from "./shared/requestOutcome";
