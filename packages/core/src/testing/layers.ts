/**
 * Per-module test layers (`<Name>TestLayer`), built over in-memory repositories and port fakes.
 * Kept under `src/testing/` so production module barrels never pull in test doubles.
 */

import * as Layer from "effect/Layer";
import { ContactsLive } from "../modules/contacts/live";
import { ContactsRepoMemory } from "../modules/contacts/repo";
import { FakeContactSeries } from "../modules/contacts/series";
import { ContactSnapshotsLive } from "../modules/contacts/snapshots";
import { type DocumentActivity, DocumentActivityNone } from "../modules/documents/activity";
import { DeliveryJobsMemory } from "../modules/documents/deliveries/jobs";
import { DeliveriesRepoMemory } from "../modules/documents/deliveries/repo";
import { DocumentSenderLive } from "../modules/documents/deliveries/sender";
import { DocumentDeliveryReadsLive } from "../modules/documents/delivery";
import { DocumentFakesLive } from "../modules/documents/fakes";
import { DocumentPaymentsLive } from "../modules/documents/payments";
import { DocumentsRepoMemory } from "../modules/documents/repo";
import { DocumentSenderStub } from "../modules/documents/sender";
import { DocumentsLive } from "../modules/documents/service";
import { ExpensePayablesLive } from "../modules/expenses/payables";
import { ExpenseRecordsLive } from "../modules/expenses/records";
import { ExpensesRepoMemory } from "../modules/expenses/repo";
import { ExpensesLive } from "../modules/expenses/service";
import { FakeExpenseSuppliers } from "../modules/expenses/suppliers";
import { AlertsTestLayer } from "../modules/notifications/emit";
import { NumberingSeriesRepoMemory } from "../modules/numbering/repo";
import { NumberingSeriesLive } from "../modules/numbering/service";
import { PaymentDocumentsLive } from "../modules/payments/documentReads";
import { PaymentFakesLive } from "../modules/payments/fakes";
import { PaymentsRepoMemory } from "../modules/payments/repo";
import { PaymentsLive } from "../modules/payments/service";
import { PriceListItemsLive } from "../modules/pricelist";
import { PriceListLive } from "../modules/pricelist/live";
import { PriceListRepoMemory } from "../modules/pricelist/repo";
import { FakeDeliveryStatuses } from "../modules/recurring/deliveries";
import { RecurringIssuanceLive } from "../modules/recurring/issuance";
import { FakeDocumentLinks } from "../modules/recurring/links";
import { RecurringRepoMemory } from "../modules/recurring/repo";
import { TemplatesLive } from "../modules/recurring/service";
import { RecurringWakeupsMemory } from "../modules/recurring/wakeups";
import { ExportJobsLive, ExportsRepoMemory, FakeExportWorkflow } from "../modules/reports/exports";
import { FxFixingCacheMemory } from "../modules/reports/fxcache";
import { FakeReportPdfRenderer } from "../modules/reports/renderer";
import { ReportsLive } from "../modules/reports/service";
import { ReportsSourceMemory } from "../modules/reports/source";
import { ShareLinkKeysTest, ShareWorkspacesFake } from "../modules/sharelinks/ports";
import { ShareLinksRepoMemory } from "../modules/sharelinks/repo";
import { PublicShareLinksLive } from "../modules/sharelinks/service";
import { IssuerSnapshotsLive } from "../modules/workspaces/issuer";
import { WorkspacesLive } from "../modules/workspaces/live";
import {
  BankAccountReferencesFake,
  BrandingPreviewFake,
  CaptureInvitationDelivery,
  type DirectoryUser,
  InvitationTokensFake,
  UserDirectoryFake,
} from "../modules/workspaces/ports";
import { RegistryLookup } from "../modules/workspaces/registry";
import { WorkspacesRepoMemory } from "../modules/workspaces/repo";
import { WorkspaceSnapshotsLive } from "../modules/workspaces/snapshots";
import { FxFixingsLive } from "../shared/fx";

/**
 * Contacts on the in-memory repository, with `ContactSnapshots`, the memory repo and the
 * `FakeContactSeries` control (empty: seed series before saving preferred ones) exposed.
 * Provides its own `RegistryLookup` (tests only; production shares one with Workspaces).
 * Requires `InMemoryPortsLive` (CoreStore, MemoryTables, IdGenerator, CompanyRegistry).
 */
export const ContactsTestLayer = Layer.mergeAll(ContactsLive, ContactSnapshotsLive).pipe(
  Layer.provideMerge(Layer.mergeAll(ContactsRepoMemory, FakeContactSeries.layer, AlertsTestLayer)),
  Layer.provide(RegistryLookup.layer),
);

/** `NumberingSeries` on the in-memory repo; needs `InMemoryPortsLive` (CoreStore, MemoryTables, IdGenerator). */
export const NumberingTestLayer = NumberingSeriesLive.pipe(
  Layer.provide(NumberingSeriesRepoMemory),
);

/**
 * `Documents` plus both stage-2 seams (`DocumentPayments`, `DocumentDeliveryReads`) on the
 * memory repo, the in-memory numbering module, the port fakes and the sender stub, exposing
 * `DocumentsRepo`, `NumberingSeries` and `DocumentFixtures` for seeding.
 * Requires `InMemoryPortsLive` (CoreStore, MemoryTables, IdGenerator, ExchangeRates).
 */
export const DocumentsTestLayer = Layer.mergeAll(
  DocumentsLive,
  DocumentPaymentsLive,
  DocumentDeliveryReadsLive,
).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      DocumentsRepoMemory,
      NumberingTestLayer,
      DocumentFakesLive,
      DocumentSenderStub,
      DocumentActivityNone,
      AlertsTestLayer,
    ),
  ),
);

/**
 * `DocumentsTestLayer` with the real `DocumentSenderLive` instead of the stub, plus the memory
 * `DeliveriesRepo` and `DeliveryJobs`; exposes `DeliveriesRepo` and `StartedDeliveries`, with
 * the given `DocumentActivity` (compose tests bind `DocumentActivityLive`).
 * Requires `InMemoryPortsLive` (also EmailSender via CaptureEmailSender).
 */
export const documentsDeliveryTestLayer = <R>(activity: Layer.Layer<DocumentActivity, never, R>) =>
  Layer.mergeAll(DocumentsLive, DocumentPaymentsLive, DocumentDeliveryReadsLive).pipe(
    Layer.provideMerge(DocumentSenderLive),
    Layer.provideMerge(
      Layer.mergeAll(
        DocumentsRepoMemory,
        NumberingTestLayer,
        DocumentFakesLive,
        DeliveriesRepoMemory,
        DeliveryJobsMemory,
        ShareLinkKeysTest,
        ShareLinksRepoMemory,
        AlertsTestLayer,
        activity,
      ),
    ),
  );

/** `documentsDeliveryTestLayer` without share links or deliveries in views. */
export const DocumentsDeliveryTestLayer = documentsDeliveryTestLayer(DocumentActivityNone);

/**
 * `Expenses`, `ExpensePayables` and `ExpenseRecords` on the in-memory repo and the fake
 * supplier port (with its `FakeSupplierDirectory` control); needs `InMemoryPortsLive`.
 */
export const ExpensesTestLayer = Layer.mergeAll(
  ExpensesLive,
  ExpensePayablesLive,
  ExpenseRecordsLive,
).pipe(
  Layer.provideMerge(Layer.mergeAll(FakeExpenseSuppliers, ExpensesRepoMemory, AlertsTestLayer)),
);

/**
 * `Payments` on the memory repo and the port fakes (whose recording `DocumentSender` replaces
 * documents' stub), over `DocumentsTestLayer`. Requires `InMemoryPortsLive`.
 */
export const PaymentsTestLayer = PaymentsLive.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      PaymentDocumentsLive.pipe(Layer.provide(DocumentsTestLayer)),
      DocumentsTestLayer,
      PaymentsRepoMemory,
      PaymentFakesLive,
    ),
  ),
);

/**
 * PriceList on the in-memory repository, with `PriceListItems` and the memory repo exposed.
 * Requires `InMemoryPortsLive` (CoreStore, MemoryTables, IdGenerator).
 */
export const PriceListTestLayer = Layer.mergeAll(PriceListLive, PriceListItemsLive).pipe(
  Layer.provideMerge(PriceListRepoMemory),
);

/**
 * `Templates` + `RecurringIssuance` on the in-memory repo, fake delivery statuses and fake
 * document links (also exposed: `FakeDeliveryStatuses`, `FakeDocumentLinks`). Needs `InMemoryPortsLive` (CoreStore,
 * MemoryTables, IdGenerator) and a `Documents` layer (a stub in tests).
 */
export const RecurringTestLayer = Layer.mergeAll(TemplatesLive, RecurringIssuanceLive).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      RecurringRepoMemory,
      FakeDeliveryStatuses.layer,
      FakeDocumentLinks.layer,
      AlertsTestLayer,
      RecurringWakeupsMemory,
    ),
  ),
);

/**
 * `Reports` and `ExportJobs` on the in-memory export repo, the seedable `ReportsSourceMemory`,
 * the in-memory FX fixing cache, the fake PDF renderer and the fake workflow starter (their
 * controls are in the output).
 * Needs `InMemoryPortsLive` (CoreStore, MemoryTables, IdGenerator, BlobStorage, ExchangeRates).
 */
export const ReportsTestLayer = Layer.mergeAll(ReportsLive, ExportJobsLive).pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      ExportsRepoMemory,
      ReportsSourceMemory,
      FakeReportPdfRenderer.layer,
      FakeExportWorkflow.layer,
      AlertsTestLayer,
      FxFixingsLive.pipe(Layer.provideMerge(FxFixingCacheMemory)),
    ),
  ),
);

/**
 * `PublicShareLinksLive` over the memory repo, test keys and the `ShareWorkspaces` fake (with
 * `ShareFixtures` exposed). Needs `DocumentsTestLayer` (DocumentsRepo, DocumentDeliveryReads)
 * and `InMemoryPortsLive` (CoreStore, MemoryTables, IdGenerator).
 */
export const ShareLinksTestLayer = Layer.provideMerge(
  PublicShareLinksLive,
  Layer.mergeAll(ShareLinksRepoMemory, ShareLinkKeysTest, ShareWorkspacesFake),
);

/**
 * `WorkspacesLive` + `WorkspaceSnapshotsLive` + `IssuerSnapshotsLive` on in-memory repositories and fakes. Requires the
 * ports of `InMemoryPortsLive` (CoreStore | MemoryTables | IdGenerator | CompanyRegistry |
 * BlobStorage); provides the fakes' controls too.
 */
export const WorkspacesTestLayer = (users: ReadonlyArray<DirectoryUser> = []) => {
  const deps = Layer.mergeAll(
    WorkspacesRepoMemory,
    NumberingTestLayer,
    UserDirectoryFake.layer(users),
    RegistryLookup.layer,
    CaptureInvitationDelivery.layer,
    InvitationTokensFake,
    BrandingPreviewFake,
    BankAccountReferencesFake.layer,
    AlertsTestLayer,
  );
  return Layer.mergeAll(
    WorkspacesLive,
    IssuerSnapshotsLive.pipe(Layer.provideMerge(WorkspaceSnapshotsLive)),
  ).pipe(Layer.provideMerge(deps));
};
