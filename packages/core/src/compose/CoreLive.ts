/**
 * The core composition (core-ports 10): every module Live with every cross-module seam bound to
 * the module that owns it. What stays open is what the core cannot provide itself:
 *
 * - `CoreStore` and `CoreRepos` (the persistence ports; SQL implementations come with the
 *   adapters, memory ones in `@kvitbit/core/testing`),
 * - `CoreExternalPorts`: the driven ports of core-ports 6 (CompanyRegistry, ExchangeRates,
 *   BlobStorage; EmailSender is used by the DocumentDelivery steps at call time) and the
 *   ports apps/server implements (UserDirectory, InvitationTokens, InvitationDelivery,
 *   BrandingPreview, DocumentRenderer, ReportPdfRenderer, DeliveryJobs, ExportWorkflow,
 *   ShareLinkKeys, RecurringWakeups).
 *
 * The DocumentDelivery steps and the delivery half of OutboxReconcile (`deliver`, `claim`,
 * `dispatch`, `giveUp`, `reconcileStaleDeliveries` in modules/documents/deliveries, J1-J1a) are
 * not layers: apps/server runs them from its workflow and cron with the same `CoreStore`,
 * `DeliveriesRepo`, `DeliveryJobs` and `EmailSender` it builds CoreLive from.
 *
 * `RequestOutcome` is not bound: the edge provides one per request and `withIdempotency` reads
 * it optionally from the call site. `ShareVisitorDevice` is a `Context.Reference` the share
 * route sets per request.
 *
 * Layers are memoized by reference within one build, so `RegistryLookup.layer` (with its cache)
 * is built once and shared by Workspaces and Contacts. That cache lives as long as one CoreLive
 * build: apps build CoreLive once per process, so it is process-wide there, while each
 * `TestCore` build starts empty.
 *
 * No layer keeps a per-request service from its build: each captures only its declared build
 * dependencies (`Context.pick`) and merges the call-site context (RequestOutcome,
 * an enclosing transaction) on every call.
 */
import type {
  BankMailTokens,
  BlobStorage,
  CompanyRegistry,
  EmailSender,
  ExchangeRates,
  PushSender,
  PushTokenCipher,
  WebhookSecretCipher,
  WebhookSender,
} from "@kvitbit/domain/ports";
import * as Layer from "effect/Layer";
import {
  AddressBookAnchorsLive,
  AddressBookHealthRepoLive,
  type AddressBookProbeJobs,
  AddressBooksLive,
  type AddressBooksRepo,
  type ContactsBackendRepo,
  type RemoteAddressBook,
  type SecretBox,
} from "../modules/addressBooks";
import {
  BankMailFeedRevokerLive,
  BankMovementPaymentsLive,
  BankMovementsLive,
  type BankMovementsRepo,
} from "../modules/bankMovements";
import { ContactSnapshotsLive, ContactsLive, type ContactsRepo } from "../modules/contacts";
import {
  type ApiKeyGenerator,
  CredentialsLive,
  type CredentialsRepo,
  MemberCredentialsRevokerLive,
} from "../modules/credentials";
import {
  type DeliveriesRepo,
  type DeliveryJobs,
  DocumentDeliveryReadsLive,
  DocumentPaymentsLive,
  type DocumentRenderer,
  DocumentSenderLive,
  DocumentsLive,
  type DocumentsRepo,
} from "../modules/documents";
import {
  ExpensePayablesLive,
  ExpenseRecordsLive,
  ExpensesLive,
  type ExpensesRepo,
} from "../modules/expenses";
import {
  type AlertJobs,
  AlertsLive,
  InboxLive,
  type NotificationSettingsRepo,
  type NotificationsRepo,
  type NotificationTimers,
  PersonalWebhooksLive,
  type PersonalWebhooksRepo,
  PushDevicesLive,
  type PushDevicesRepo,
  type WebhookSecretGenerator,
  WebhooksLive,
  type WebhooksRepo,
  WorkspaceAlertPreferencesLive,
} from "../modules/notifications";
import { NumberingSeriesLive, type NumberingSeriesRepo } from "../modules/numbering";
import { PaymentDocumentsLive, PaymentsLive, type PaymentsRepo } from "../modules/payments";
import { PriceListItemsLive, PriceListLive, type PriceListRepo } from "../modules/pricelist";
import {
  RecurringIssuanceLive,
  type RecurringRepo,
  type RecurringWakeups,
  TemplatesLive,
} from "../modules/recurring";
import {
  ExportJobsLive,
  type ExportsRepo,
  type ExportWorkflow,
  type FxFixingCache,
  type ReportPdfRenderer,
  ReportsLive,
} from "../modules/reports";
import {
  DeliveryShareLinksLive,
  PublicShareLinksLive,
  type ShareLinkKeys,
  type ShareLinksRepo,
} from "../modules/sharelinks";
import { SyncLive } from "../modules/sync";
import { TaxProfilesLive, type TaxProfilesRepo } from "../modules/taxProfile";
import {
  type BrandingPreview,
  type InvitationDelivery,
  type InvitationTokens,
  IssuerSnapshotsLive,
  RegistryLookup,
  type UserDirectory,
  WorkspaceSnapshotsLive,
  WorkspacesLive,
  type WorkspacesRepo,
} from "../modules/workspaces";
import { FxFixingsLive } from "../shared/fx";
import { IdGeneratorLive } from "../shared/ids";
import type { CoreStore } from "../store/CoreStore";
import { BankAccountReferencesLive } from "./bankAccounts";
import {
  ContactSeriesLookupLive,
  DeliveryStatusLookupLive,
  ExpenseSuppliersLive,
  PaymentSettingsLive,
} from "./bindings";
import { DocumentActivityLive } from "./documentActivity";
import { ReportsSourceLive } from "./reportsSource";
import { ShareWorkspacesLive } from "./shareWorkspaces";

/** One repository port per module, plus the FX fixing cache (the `fx_fixings` table). */
export type CoreRepos =
  | WorkspacesRepo
  | ContactsRepo
  | PriceListRepo
  | NumberingSeriesRepo
  | DocumentsRepo
  | DeliveriesRepo
  | PaymentsRepo
  | ShareLinksRepo
  | ExpensesRepo
  | RecurringRepo
  | ExportsRepo
  | AddressBooksRepo
  | ContactsBackendRepo
  | TaxProfilesRepo
  | FxFixingCache
  | NotificationsRepo
  | NotificationSettingsRepo
  | PushDevicesRepo
  | WebhooksRepo
  | PersonalWebhooksRepo
  | BankMovementsRepo
  | CredentialsRepo;

/** Ports implemented outside the core (adapters, apps/server). */
export type CoreExternalPorts =
  | CompanyRegistry
  | ExchangeRates
  | EmailSender
  | BlobStorage
  | PushSender
  | PushTokenCipher
  | WebhookSender
  | WebhookSecretCipher
  | WebhookSecretGenerator
  | UserDirectory
  | InvitationTokens
  | InvitationDelivery
  | BrandingPreview
  | DocumentRenderer
  | ReportPdfRenderer
  | DeliveryJobs
  | AlertJobs
  | NotificationTimers
  | AddressBookProbeJobs
  | ExportWorkflow
  | RecurringWakeups
  | ShareLinkKeys
  | RemoteAddressBook
  | SecretBox
  | BankMailTokens
  | ApiKeyGenerator;

// Tiers, lowest first; each tier is built from the outputs of the tiers below it.

/**
 * Seams over repositories and external ports only. `DocumentActivity` is required by
 * `DocumentsLive`, whose owner reads (`get`, previews) add `share` and `deliveries`; write
 * results, stored and visitor views never carry them.
 */
const repoSeams = Layer.mergeAll(
  AlertsLive,
  InboxLive,
  WorkspaceAlertPreferencesLive,
  PushDevicesLive,
  WebhooksLive,
  PersonalWebhooksLive,
  DocumentActivityLive,
  BankAccountReferencesLive,
  BankMovementPaymentsLive,
  BankMailFeedRevokerLive,
  MemberCredentialsRevokerLive,
  ShareWorkspacesLive,
  FxFixingsLive,
);

const readSeams = Layer.mergeAll(
  RegistryLookup.layer,
  NumberingSeriesLive,
  PriceListItemsLive,
  ContactSnapshotsLive,
  ContactSeriesLookupLive,
  DeliveryStatusLookupLive,
  ExpensePayablesLive,
  ExpenseRecordsLive,
  PaymentDocumentsLive,
  DocumentDeliveryReadsLive,
  DeliveryShareLinksLive,
);

const identity = Layer.mergeAll(
  ReportsSourceLive,
  ContactsLive,
  PriceListLive,
  SyncLive,
  TaxProfilesLive,
  AddressBooksLive.pipe(
    Layer.provideMerge(Layer.mergeAll(AddressBookHealthRepoLive, AddressBookAnchorsLive)),
  ),
);

const workspaces = Layer.mergeAll(
  WorkspacesLive,
  CredentialsLive,
  IssuerSnapshotsLive,
  PaymentSettingsLive,
  ExpenseSuppliersLive,
).pipe(Layer.provideMerge(WorkspaceSnapshotsLive));

const documentSeams = Layer.mergeAll(DocumentSenderLive, DocumentPaymentsLive);

const documents = Layer.mergeAll(DocumentsLive, ExpensesLive);

const dependents = Layer.mergeAll(
  PaymentsLive,
  BankMovementsLive,
  PublicShareLinksLive,
  TemplatesLive,
  RecurringIssuanceLive,
  ReportsLive,
  ExportJobsLive,
);

/**
 * Every module and seam, requiring `CoreStore | CoreRepos | CoreExternalPorts | IdGenerator`.
 * Its output holds the nine domain service tags, the job services (`RecurringIssuance`,
 * `ExportJobs`) and the internal seams the workflows call (`DocumentDeliveryReads`, `DocumentSender`, ...).
 */
export const CoreModulesLive = dependents.pipe(
  Layer.provideMerge(documents),
  Layer.provideMerge(documentSeams),
  Layer.provideMerge(workspaces),
  Layer.provideMerge(identity),
  Layer.provideMerge(readSeams),
  Layer.provideMerge(repoSeams),
);

/** `CoreModulesLive` with real UUIDv7 ids. */
export const CoreLive = CoreModulesLive.pipe(Layer.provide(IdGeneratorLive));

/** What `CoreLive` may require: persistence and the external ports, nothing internal. */
export type CoreLiveRequires = CoreStore | CoreRepos | CoreExternalPorts;

/** What `CoreLive` requires (a subset of `CoreLiveRequires`; the smoke test asserts it). */
export type CoreRequirements =
  typeof CoreLive extends Layer.Layer<infer _A, infer _E, infer R> ? R : never;

/** What `CoreLive` provides. */
export type CoreServices = Layer.Success<typeof CoreLive>;
