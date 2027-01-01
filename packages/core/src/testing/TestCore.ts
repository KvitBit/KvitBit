/**
 * `TestCore`: the real core composition (`CoreModulesLive`) on in-memory persistence and fakes
 * for every external port, with the fakes' controls in its output:
 *
 * - `InMemoryCorePorts`: CoreStore + MemoryTables, deterministic IdGenerator (no shared
 *   `RequestOutcome`: provide one per request, as the edge does), `FakeCompanyRegistry` (registry fixtures), `FixtureRates` (CNB fixings), `CaptureEmailSender`,
 *   `MemoryBlobStorage`;
 * - `CoreReposMemory`: every module repository on MemoryTables, plus the in-memory FX cache;
 * - `TestCoreFakes`: `UserDirectoryFake` (directory users), `CaptureInvitationDelivery`,
 *   `InvitationTokensFake`, `BrandingPreviewFake`, `DocumentRendererFake` (renders in
 *   `DocumentFixtures.renders`), `FakeReportPdfRenderer`, `DeliveryJobsMemory` (started jobs in
 *   `StartedDeliveries`), `FakeExportWorkflow`, `ShareLinkKeysTest`, disabled push/webhook ports.
 *
 * The delivery steps and the delivery reconcile (`deliver`, `reconcileStaleDeliveries`, J1a)
 * run on this context as they do on CoreLive's: `DeliveriesRepoMemory` answers the reconcile's
 * stale query, and its restarts land in `StartedDeliveries`.
 *
 * Pair it with `TestClock.layer()` (test/helpers `runCore` does, at TEST_NOW).
 */
import * as Layer from "effect/Layer";
import { CoreModulesLive } from "../compose/CoreLive";
import { FakeRemoteBookLayer, SecretBoxTest } from "../modules/addressBooks/fakes";
import { AddressBookProbeJobsMemory } from "../modules/addressBooks/jobs";
import { AddressBooksRepoMemory, ContactsBackendRepoMemory } from "../modules/addressBooks/repo";
import { BankMovementsRepoMemory } from "../modules/bankMovements/repo";
import { BankMailTokensFake } from "../modules/bankMovements/seams";
import { ContactsRepoMemory } from "../modules/contacts/repo";
import { ApiKeyGeneratorFake } from "../modules/credentials/ports";
import { CredentialsRepoMemory } from "../modules/credentials/repo";
import { DeliveryJobsMemory } from "../modules/documents/deliveries/jobs";
import { DeliveriesRepoMemory } from "../modules/documents/deliveries/repo";
import { DocumentRendererFake } from "../modules/documents/fakes";
import { DocumentsRepoMemory } from "../modules/documents/repo";
import { ExpensesRepoMemory } from "../modules/expenses/repo";
import { ImportSessionJobsMemory } from "../modules/imports/jobs";
import { PushDevicesRepoMemory } from "../modules/notifications/devices-repo";
import { AlertJobsMemory } from "../modules/notifications/jobs";
import { PersonalWebhooksRepoMemory } from "../modules/notifications/personal-webhooks-repo";
import { NotificationsRepoMemory } from "../modules/notifications/repo";
import { NotificationSettingsRepoMemory } from "../modules/notifications/settings-repo";
import { NotificationTimersMemory } from "../modules/notifications/timers";
import { WebhooksRepoMemory } from "../modules/notifications/webhooks-repo";
import { NumberingSeriesRepoMemory } from "../modules/numbering/repo";
import { PaymentsRepoMemory } from "../modules/payments/repo";
import { PriceListRepoMemory } from "../modules/pricelist/repo";
import { RecurringRepoMemory } from "../modules/recurring/repo";
import { RecurringWakeupsMemory } from "../modules/recurring/wakeups";
import { ExportsRepoMemory, FakeExportWorkflow } from "../modules/reports/exports";
import { FxFixingCacheMemory } from "../modules/reports/fxcache";
import { FakeReportPdfRenderer } from "../modules/reports/renderer";
import { ShareLinkKeysTest } from "../modules/sharelinks/ports";
import { ShareLinksRepoMemory } from "../modules/sharelinks/repo";
import { TaxProfilesRepoMemory } from "../modules/taxProfile/repo";
import {
  BrandingPreviewFake,
  CaptureInvitationDelivery,
  type DirectoryUser,
  InvitationTokensFake,
  UserDirectoryFake,
} from "../modules/workspaces/ports";
import { WorkspacesRepoMemory } from "../modules/workspaces/repo";
import { InMemoryCorePorts, type InMemoryPortsOptions } from "./inMemoryPorts";
import {
  DisabledPushSender,
  DisabledWebhookSender,
  PushTokenCipherTest,
  WebhookSecretCipherTest,
  WebhookSecretGeneratorTest,
} from "./ports";

/** Every `CoreRepos` port on MemoryTables (and the in-memory FX cache). */
export const CoreReposMemory = Layer.mergeAll(
  WorkspacesRepoMemory,
  ContactsRepoMemory,
  PriceListRepoMemory,
  NumberingSeriesRepoMemory,
  DocumentsRepoMemory,
  DeliveriesRepoMemory,
  PaymentsRepoMemory,
  ShareLinksRepoMemory,
  ExpensesRepoMemory,
  RecurringRepoMemory,
  ExportsRepoMemory,
  AddressBooksRepoMemory,
  ContactsBackendRepoMemory,
  TaxProfilesRepoMemory,
  FxFixingCacheMemory,
  NotificationsRepoMemory,
  NotificationSettingsRepoMemory,
  PushDevicesRepoMemory,
  WebhooksRepoMemory,
  PersonalWebhooksRepoMemory,
  BankMovementsRepoMemory,
  CredentialsRepoMemory,
);

/** Fakes for the external ports apps/server implements, with their controls. */
export const TestCoreFakes = (users: ReadonlyArray<DirectoryUser> = []) =>
  Layer.mergeAll(
    UserDirectoryFake.layer(users),
    CaptureInvitationDelivery.layer,
    InvitationTokensFake,
    BrandingPreviewFake,
    DocumentRendererFake,
    FakeReportPdfRenderer.layer,
    DeliveryJobsMemory,
    AlertJobsMemory,
    NotificationTimersMemory,
    AddressBookProbeJobsMemory,
    RecurringWakeupsMemory,
    FakeExportWorkflow.layer,
    ImportSessionJobsMemory,
    ShareLinkKeysTest,
    FakeRemoteBookLayer,
    SecretBoxTest,
    BankMailTokensFake(),
    ApiKeyGeneratorFake,
    DisabledPushSender,
    PushTokenCipherTest,
    DisabledWebhookSender,
    WebhookSecretCipherTest,
    WebhookSecretGeneratorTest,
  );

export interface TestCoreOptions extends InMemoryPortsOptions {
  /** Users the fake `UserDirectory` knows (names and emails of Members). */
  readonly users?: ReadonlyArray<DirectoryUser>;
}

/** The whole core on memory ports and fakes; a fresh, isolated world per build. */
export const TestCore = (options: TestCoreOptions = {}) =>
  CoreModulesLive.pipe(
    Layer.provideMerge(Layer.merge(CoreReposMemory, TestCoreFakes(options.users))),
    Layer.provideMerge(InMemoryCorePorts(options)),
  );

/** Everything a test can reach under `TestCore`: services, repositories, fakes and controls. */
export type TestCoreServices = Layer.Success<ReturnType<typeof TestCore>>;
