/**
 * @kvitbit/core (server only): the caller-facing modules over a pure core
 * (docs/design/core-ports.md, ADR-0004). Entry points: `./contract` (browser safe: domain
 * vocabulary + `can` + `userOperationPort`), `./engines` (pure engines), `./ports` (driven
 * ports + `CoreStore`), `./runtime` (system-only job steps), `./testing` (in-memory ports,
 * test layers, fakes and controls).
 */

export { BankAccountReferencesLive } from "./compose/bankAccounts";
// Composition (core-ports 10) --------------------------------------------------------------
export type {
  CoreExternalPorts,
  CoreLiveRequires,
  CoreRepos,
  CoreRequirements,
  CoreServices,
} from "./compose/CoreLive";
export { CoreLive, CoreModulesLive } from "./compose/CoreLive";
export { DocumentActivityLive } from "./compose/documentActivity";
export { ReportsSourceLive } from "./compose/reportsSource";
export { ShareWorkspacesLive } from "./compose/shareWorkspaces";
export * from "./contract";
// Module layers, driven ports and the explicit non-test members callers use ----------------
export {
  AddressBookProbeJobs,
  type AddressBookRow,
  AddressBookRowSchema,
  AddressBooks,
  AddressBooksLive,
  AddressBooksRepo,
  ContactsBackendRepo,
  ContactsBackendSettingSchema,
  RemoteAddressBook,
  RemoteRefused,
  RemoteUnavailable,
  SecretBox,
} from "./modules/addressBooks";
export {
  BankMailFeedRevokerLive,
  type BankMailFeedRow,
  type BankMailInboundLogRow,
  BankMovementPaymentsLive,
  type BankMovementRow,
  BankMovementsLive,
  BankMovementsRepo,
} from "./modules/bankMovements";
export {
  ContactSnapshotsLive,
  ContactsLive,
  ContactsRepo,
  type ContactViewData,
  ContactViewSchema,
} from "./modules/contacts";
export {
  DeliveriesRepo,
  type DeliveryBrandingSnapshot,
  DeliveryJobs,
  DeliveryLinkSnapshot,
  type DeliveryRenderSnapshot,
  DeliveryRenderSnapshotSchema,
  DocumentDeliveryReadsLive,
  DocumentPaymentsLive,
  DocumentRecord,
  DocumentRenderer,
  DocumentSenderLive,
  DocumentSummaryData,
  DocumentsLive,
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
export {
  decodeView as decodeExpenseView,
  ExpensePayablesLive,
  ExpenseRecordsLive,
  ExpensesLive,
  ExpensesRepo,
} from "./modules/expenses";
export {
  AlertJobs,
  Alerts,
  AlertsLive,
  INBOX_MAX_LIMIT,
  Inbox,
  InboxLive,
  type InboxPage,
  NotificationSettingsRepo,
  NotificationsRepo,
  NotificationTimers,
  type PreferenceChange,
  type PreferencesPatch,
  type PreferencesView,
  type PreferenceView,
  PushDevicesLive,
  PushDevicesRepo,
  type UnreadCount,
  WebhookSecretGenerator,
  WebhooksLive,
  WebhooksRepo,
  WorkspaceAlertPreferences,
} from "./modules/notifications";
export { NumberingSeries, NumberingSeriesLive, NumberingSeriesRepo } from "./modules/numbering";
export {
  PaymentDocumentsLive,
  PaymentsLive,
  PaymentsRepo,
  PaymentViewData,
} from "./modules/payments";
export { PriceListItemsLive, PriceListLive, PriceListRepo } from "./modules/pricelist";
export {
  RecurringIssuanceLive,
  RecurringRepo,
  type RecurringWake,
  RecurringWakeups,
  TemplatesLive,
  TemplateViewSchema,
  type WakeStatus,
  wakeDueAt,
  wakeKey,
} from "./modules/recurring";
export {
  type AgingBucket,
  CashflowView,
  ExportJobsLive,
  ExportsRepo,
  ExportWorkflow,
  exportBlobKey,
  FxFixingCache,
  ReceivablesView,
  type ReportPdfInput,
  ReportPdfRenderer,
  ReportsLive,
  ReportsSource,
  type ReportViewData,
  VatSummaryView,
} from "./modules/reports";
export {
  PublicShareLinksLive,
  type ShareLink,
  ShareLinkId,
  ShareLinkKeys,
  ShareLinksRepo,
  type ShareViewEventRow,
  ShareVisitorDevice,
} from "./modules/sharelinks";
export { SyncLive } from "./modules/sync";
export { TaxProfilesLive, TaxProfilesRepo } from "./modules/taxProfile";
export {
  BrandingPreview,
  type BrandingPreviewInput,
  DEFAULT_BRANDING,
  InvitationDelivery,
  InvitationTokens,
  IssuerSnapshotsLive,
  MEMBERSHIP_USER_UNIQUE,
  PaymentRounding,
  SLUG_ALIAS_UNIQUE,
  UserDirectory,
  WorkspaceSnapshotsLive,
  WorkspacesLive,
  WorkspacesRepo,
} from "./modules/workspaces";
export * from "./ports";
export { FxFixings, FxFixingsLive } from "./shared/fx";
export { IdGenerator, IdGeneratorLive, newId } from "./shared/ids";
export { makeRequestOutcome, RequestOutcomeLive } from "./shared/requestOutcome";
