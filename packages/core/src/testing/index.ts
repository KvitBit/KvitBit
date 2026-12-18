/**
 * `@kvitbit/core/testing`: in-memory implementations of the core store and the driven ports,
 * deterministic ids, and every module's test layer (`<Name>TestLayer`), memory repositories,
 * fakes and their test controls, for tests of the core and of the packages that compose it.
 */

// Module memory repositories, fakes and their controls (deep paths; kept off module barrels) --
export { FakeRemoteBook, FakeRemoteBookLayer, SecretBoxTest } from "../modules/addressBooks/fakes";
export { AddressBookProbeJobsMemory, ScheduledProbeWakes } from "../modules/addressBooks/jobs";
export { AddressBooksRepoMemory, ContactsBackendRepoMemory } from "../modules/addressBooks/repo";
export { BankMovementsRepoMemory } from "../modules/bankMovements/repo";
export { BankMailTokensFake } from "../modules/bankMovements/seams";
export { ContactsRepoMemory } from "../modules/contacts/repo";
export { FakeContactSeries } from "../modules/contacts/series";
export { DocumentActivityNone } from "../modules/documents/activity";
export { DeliveryJobsMemory, StartedDeliveries } from "../modules/documents/deliveries/jobs";
export { DeliveriesRepoMemory } from "../modules/documents/deliveries/repo";
export {
  DocumentFakesLive,
  DocumentFixtures,
  DocumentRendererFake,
  fakePdfBytes,
  type RenderCall,
} from "../modules/documents/fakes";
export { DocumentsRepoMemory } from "../modules/documents/repo";
export { DocumentSenderStub } from "../modules/documents/sender";
export { ExpensesRepoMemory } from "../modules/expenses/repo";
export {
  FakeExpenseSuppliers,
  type FakeSupplier,
  FakeSupplierDirectory,
} from "../modules/expenses/suppliers";
export { PushDevicesRepoMemory } from "../modules/notifications/devices-repo";
export { AlertsTestLayer } from "../modules/notifications/emit";
export { AlertJobsMemory, StartedAlertJobs } from "../modules/notifications/jobs";
export { NotificationsRepoMemory } from "../modules/notifications/repo";
export { NotificationSettingsRepoMemory } from "../modules/notifications/settings-repo";
export {
  NotificationTimersMemory,
  StartedNotificationTimers,
} from "../modules/notifications/timers";
export { WebhooksRepoMemory } from "../modules/notifications/webhooks-repo";
export { NumberingSeriesRepoMemory } from "../modules/numbering/repo";
export { PaymentFakesLive, PaymentFixtures, type SeedExpense } from "../modules/payments/fakes";
export { PaymentsRepoMemory } from "../modules/payments/repo";
export { PriceListRepoMemory } from "../modules/pricelist/repo";
export { FakeDeliveryStatuses } from "../modules/recurring/deliveries";
export { FakeDocumentLinks } from "../modules/recurring/links";
export { RecurringRepoMemory } from "../modules/recurring/repo";
export { RecurringWakeupsMemory, RequestedRecurringWakes } from "../modules/recurring/wakeups";
export { ExportsRepoMemory, FakeExportWorkflow } from "../modules/reports/exports";
export { FxFixingCacheMemory } from "../modules/reports/fxcache";
export { FakeReportPdfRenderer } from "../modules/reports/renderer";
export { ReportsSourceFake, ReportsSourceMemory } from "../modules/reports/source";
export {
  ShareFixtures,
  ShareLinkKeysTest,
  ShareWorkspacesFake,
  shareLinkKeysTest,
} from "../modules/sharelinks/ports";
export { ShareLinksRepoMemory } from "../modules/sharelinks/repo";
export { TaxProfilesRepoMemory } from "../modules/taxProfile/repo";
export {
  BankAccountReferencesFake,
  BrandingPreviewFake,
  CaptureInvitationDelivery,
  InvitationTokensFake,
  UserDirectoryFake,
} from "../modules/workspaces/ports";
export { WorkspacesRepoMemory } from "../modules/workspaces/repo";
export { FxFixingsMemory } from "../shared/fx";
export { IdGeneratorTest } from "../shared/ids";
export { RequestOutcomeLive } from "../shared/requestOutcome";
export type { MemoryStore } from "../store/memory";
export { CoreStoreMemory, makeMemoryStore } from "../store/memory";
export { compareScalar, matches, runQuery } from "../store/query";
export type {
  Collection,
  CollectionDef,
  Query,
  Row,
  Scalar,
  ScalarKeys,
  UniqueConstraint,
} from "../store/tables";
export { defineCollection, MemoryTables } from "../store/tables";
export type { InMemoryPortsOptions } from "./inMemoryPorts";
export { InMemoryCorePorts, InMemoryPortsLive } from "./inMemoryPorts";
export {
  ContactsTestLayer,
  DocumentsDeliveryTestLayer,
  DocumentsTestLayer,
  documentsDeliveryTestLayer,
  ExpensesTestLayer,
  NumberingTestLayer,
  PaymentsTestLayer,
  PriceListTestLayer,
  RecurringTestLayer,
  ReportsTestLayer,
  ShareLinksTestLayer,
  WorkspacesTestLayer,
} from "./layers";
export * from "./ports";
export type { TestCoreOptions, TestCoreServices } from "./TestCore";
export { CoreReposMemory, TestCore, TestCoreFakes } from "./TestCore";
