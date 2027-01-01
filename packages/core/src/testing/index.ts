/**
 * `@kvitbit/core/testing`: in-memory implementations of the core store and the driven ports,
 * deterministic ids, and every module's test layer (`<Name>TestLayer`), memory repositories,
 * fakes and their test controls, for tests of the core and of the packages that compose it.
 */

// Module memory repositories, fakes and their controls (deep paths; kept off module barrels) --
export { FakeRemoteBook, FakeRemoteBookLayer, SecretBoxTest } from "../modules/addressBooks/fakes";
export { AddressBookProbeJobsMemory } from "../modules/addressBooks/jobs";
export { AddressBooksRepoMemory, ContactsBackendRepoMemory } from "../modules/addressBooks/repo";
export { BankMailTokensFake } from "../modules/bankMovements/seams";
export { ContactsRepoMemory } from "../modules/contacts/repo";
export { FakeContactSeries } from "../modules/contacts/series";
export { ApiKeyGeneratorFake } from "../modules/credentials/ports";
export { DocumentActivityNone } from "../modules/documents/activity";
export { DeliveryJobsMemory, StartedDeliveries } from "../modules/documents/deliveries/jobs";
export { DeliveriesRepoMemory } from "../modules/documents/deliveries/repo";
export {
  DocumentFakesLive,
  DocumentFixtures,
  DocumentRendererFake,
  fakePdfBytes,
} from "../modules/documents/fakes";
export { DocumentsRepoMemory } from "../modules/documents/repo";
export { DocumentSenderStub } from "../modules/documents/sender";
export { ExpensesRepoMemory } from "../modules/expenses/repo";
export {
  FakeExpenseSuppliers,
  type FakeSupplier,
  FakeSupplierDirectory,
} from "../modules/expenses/suppliers";
export { ImportSessionJobsMemory, StartedImportSessions } from "../modules/imports/jobs";
export { PushDevicesRepoMemory } from "../modules/notifications/devices-repo";
export { AlertsTestLayer } from "../modules/notifications/emit";
export { AlertJobsMemory, StartedAlertJobs } from "../modules/notifications/jobs";
export { PersonalWebhooksRepoMemory } from "../modules/notifications/personal-webhooks-repo";
export {
  NotificationTimersMemory,
  StartedNotificationTimers,
} from "../modules/notifications/timers";
export { WebhooksRepoMemory } from "../modules/notifications/webhooks-repo";
export { NumberingSeriesRepoMemory } from "../modules/numbering/repo";
export { PaymentFakesLive, PaymentFixtures } from "../modules/payments/fakes";
export { PaymentsRepoMemory } from "../modules/payments/repo";
export { FakeDeliveryStatuses } from "../modules/recurring/deliveries";
export { RecurringRepoMemory } from "../modules/recurring/repo";
export { RecurringWakeupsMemory, RequestedRecurringWakes } from "../modules/recurring/wakeups";
export { ExportsRepoMemory, FakeExportWorkflow } from "../modules/reports/exports";
export { FakeReportPdfRenderer } from "../modules/reports/renderer";
export { ReportsSourceFake, ReportsSourceMemory } from "../modules/reports/source";
export { ShareFixtures, ShareLinkKeysTest, shareLinkKeysTest } from "../modules/sharelinks/ports";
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
export { makeMemoryStore } from "../store/memory";
export { defineCollection, MemoryTables } from "../store/tables";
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

export {
  CaptureEmailSender,
  DisabledPushSender,
  DisabledWebhookSender,
  FakeCompanyRegistry,
  FixtureRates,
  MemoryBlobStorage,
  PushTokenCipherTest,
  WebhookSecretCipherTest,
  WebhookSecretGeneratorTest,
} from "./ports";
export type { TestCoreOptions, TestCoreServices } from "./TestCore";
export { CoreReposMemory, TestCore, TestCoreFakes } from "./TestCore";
