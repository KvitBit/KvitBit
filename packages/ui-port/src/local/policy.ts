import {
  AddressBookView,
  ContactsBackendSetting,
  Webhooks,
  WorkspaceNotificationPreferences,
} from "@kvitbit/api-contract";
import {
  AuditEntry,
  BankMailFeedView,
  BankMailInboundLogView,
  DashboardView,
  InvitationView,
  MemberView,
  Page,
  PaymentView,
  RecurringRunView,
  ReportView,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import type { LookupKind } from "./lookups";
import type { CachedCollection, Intent, IntentKind } from "./schema";
import {
  COLLECTION_SCHEMAS,
  type ContractClient,
  type GettableCollection,
  hasReviewConflict,
  type RecordValue,
} from "./specs";

export type ViewCodec = Schema.Top & {
  readonly DecodingServices: never;
  readonly EncodingServices: never;
};
export type ConfirmedView = {
  readonly [C in GettableCollection]: {
    readonly collection: C;
    readonly record: RecordValue<C>;
  };
}[GettableCollection];
/** Declarative write-through extractor for online mutations returning gettable record views. */
export interface ConfirmsDescriptor {
  readonly collection: GettableCollection;
  /** Property names on the response carrying record views (or arrays); omit for direct views. */
  readonly path?: readonly [string, ...Array<string>] | undefined;
  readonly extract: <A>(response: A) => ReadonlyArray<ConfirmedView>;
}
type Exception = { readonly reason: string } & (
  | { readonly authority: "server" }
  | { readonly authority: "migration"; readonly issue: number }
);
export type OnlineOperation =
  | {
      readonly kind: "read";
      readonly authority: "server";
      readonly reason: string;
      readonly view: ViewCodec;
      readonly confirms?: never;
    }
  | ({
      readonly kind: "read";
      readonly confirms?: never;
    } & Exception)
  | ({
      readonly kind: "paymentRemoval" | "download" | "upload";
      readonly confirms?: never;
    } & Exception)
  | ({
      readonly kind: "bankMovementAllocate" | "write";
      readonly confirms?: ConfirmsDescriptor | undefined;
    } & Exception)
  | ({
      readonly kind: "scheduled";
      readonly intent: "templates.update";
      readonly confirms?: never;
    } & Exception)
  | ({
      readonly kind: "issued";
      readonly intent: "documents.editDraft";
      readonly confirms?: ConfirmsDescriptor | undefined;
    } & Exception);
type Operation =
  | OnlineOperation
  | { readonly kind: "list"; readonly collection: CachedCollection }
  | { readonly kind: "get"; readonly collection: GettableCollection }
  | { readonly kind: "queue"; readonly intent: IntentKind }
  | { readonly kind: "lookup"; readonly lookup: LookupKind }
  | { readonly kind: "lookupSync" | "templateDetail" | "feed" | "stream" };

export type LocalPolicy<Client> = {
  readonly [G in keyof Client]: { readonly [K in keyof Client[G]]: Operation };
};

const confirmers = {
  contacts: <A>(value: A): ReadonlyArray<ConfirmedView> =>
    Schema.is(COLLECTION_SCHEMAS.contacts.record)(value)
      ? [{ collection: "contacts", record: value }]
      : [],
  expenses: <A>(value: A): ReadonlyArray<ConfirmedView> =>
    Schema.is(COLLECTION_SCHEMAS.expenses.record)(value)
      ? [{ collection: "expenses", record: value }]
      : [],
  documents: <A>(value: A): ReadonlyArray<ConfirmedView> =>
    Schema.is(COLLECTION_SCHEMAS.documents.record)(value)
      ? [{ collection: "documents", record: value }]
      : [],
  bankMovements: <A>(value: A): ReadonlyArray<ConfirmedView> =>
    Schema.is(COLLECTION_SCHEMAS.bankMovements.record)(value)
      ? [{ collection: "bankMovements", record: value }]
      : [],
} as const;

const extractField = <A>(
  collection: GettableCollection,
  response: A,
  key: string,
): ReadonlyArray<ConfirmedView> => {
  if (!(Predicate.isObject(response) && Predicate.hasProperty(response, key))) return [];
  const value = response[key];
  const confirm = confirmers[collection];
  return Arr.isArray(value) ? Arr.flatMap(value, confirm) : confirm(value);
};

const confirmDirect = (collection: GettableCollection): ConfirmsDescriptor => ({
  collection,
  extract: confirmers[collection],
});

const confirmPath = (
  collection: GettableCollection,
  path: readonly [string, ...Array<string>],
): ConfirmsDescriptor => ({
  collection,
  path,
  extract: (response) => Arr.flatMap(path, (key) => extractField(collection, response, key)),
});

const server = (reason: string) => ({ authority: "server", reason }) as const;
const snapshot = (view: ViewCodec) =>
  ({
    kind: "read",
    ...server("Exact workspace snapshot on connection loss, invalidated by the change feed"),
    view,
  }) as const;

export const LOCAL_POLICY = {
  config: {
    getConfig: { kind: "read", ...server("Boot requires the deployment's current capabilities") },
  },
  botProtection: {
    issueChallenge: { kind: "read", ...server("Challenges are issued for a live request") },
  },
  publicShare: {
    open: { kind: "read", ...server("The server checks link expiry and revocation") },
    pdf: { kind: "download", ...server("The server checks link expiry and revocation") },
    logo: { kind: "download", ...server("The server checks link expiry and revocation") },
  },
  invitations: {
    peek: { kind: "read", ...server("Membership depends on a live invitation") },
    accept: { kind: "write", ...server("Membership depends on a live invitation") },
  },
  cliAuth: {
    start: { kind: "write", ...server("Device approval requires a live authorization session") },
    poll: { kind: "write", ...server("Device approval requires a live authorization session") },
    getSession: {
      kind: "read",
      ...server("Device approval requires a live authorization session"),
    },
    decide: { kind: "write", ...server("Device approval requires a live authorization session") },
    whoami: { kind: "read", ...server("Device approval requires a live authorization session") },
    revoke: { kind: "write", ...server("API key revocation is authoritative on the server") },
  },
  me: {
    getPreferences: { kind: "lookup", lookup: "preferences" },
    updatePreferences: { kind: "queue", intent: "account.updatePreferences" },
  },
  myWorkspaces: {
    listMine: { kind: "read", ...server("The session needs current workspace membership") },
    create: { kind: "write", ...server("Membership and workspace creation are authoritative") },
    provision: {
      kind: "write",
      ...server("Atomic workspace provisioning is authoritative on the server"),
    },
  },
  oauthConsent: {
    getConsent: { kind: "read", ...server("Consent applies to a pending authorization") },
    decide: { kind: "write", ...server("Consent applies to a pending authorization") },
  },
  registry: {
    lookupCompany: { kind: "read", ...server("Company data comes from the live registry") },
  },
  themes: {
    resolve: {
      kind: "read",
      ...server("Theme resolution uses the server’s current theme catalog"),
    },
  },
  notifications: {
    list: {
      kind: "read",
      ...server("Account notification state spans workspaces and has no account change feed"),
    },
    unreadCount: {
      kind: "read",
      ...server("Account notification state spans workspaces and has no account change feed"),
    },
    markRead: { kind: "queue", intent: "notifications.markRead" },
    markAllRead: {
      kind: "write",
      ...server(
        "Delayed bulk acknowledgement would hide notifications received after the decision",
      ),
    },
    getPreferences: {
      kind: "read",
      ...server("Account notification state spans workspaces and has no account change feed"),
    },
    updatePreferences: { kind: "queue", intent: "notifications.updatePreferences" },
    systemNotices: {
      kind: "read",
      ...server("Delivery and device subscriptions belong to the notification service"),
    },
    listPushDevices: {
      kind: "read",
      ...server("Delivery and device subscriptions belong to the notification service"),
    },
    registerPushDevice: {
      kind: "write",
      ...server("Delivery and device subscriptions belong to the notification service"),
    },
    revokePushDevice: {
      kind: "write",
      ...server("Delivery and device subscriptions belong to the notification service"),
    },
    testPushDevice: {
      kind: "write",
      ...server("Delivery and device subscriptions belong to the notification service"),
    },
    vapidPublicKey: {
      kind: "read",
      ...server("Delivery and device subscriptions belong to the notification service"),
    },
    listPersonalWebhooks: {
      kind: "read",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    createPersonalWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    updatePersonalWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    deletePersonalWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    testPersonalWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    rotatePersonalWebhookSecret: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    expirePersonalWebhookPreviousSecret: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    listPersonalWebhookDeliveries: {
      kind: "read",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    redeliverPersonalWebhookDelivery: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
  },
  workspaceNotifications: {
    getPreferences: snapshot(WorkspaceNotificationPreferences),
    updatePreferences: { kind: "queue", intent: "workspaceNotifications.updatePreferences" },
  },
  workspaceWebhooks: {
    listWebhooks: snapshot(Webhooks),
    createWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    updateWebhook: { kind: "queue", intent: "workspaceWebhooks.updateWebhook" },
    deleteWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    testWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    rotateWebhookSecret: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    expireWebhookPreviousSecret: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    listWebhookDeliveries: {
      kind: "read",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    redeliverWebhookDelivery: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
  },
  workspace: {
    current: { kind: "lookup", lookup: "workspace" },
    updateIssuingEntity: {
      kind: "write",
      ...server("Issuing identity, numbering and banking affect financial output"),
    },
    updateSettings: { kind: "queue", intent: "workspace.updateSettings" },
    listBankAccounts: { kind: "lookup", lookup: "bankAccounts" },
    createBankAccount: {
      kind: "write",
      ...server("Issuing identity, numbering and banking affect financial output"),
    },
    updateBankAccount: {
      kind: "write",
      ...server("Issuing identity, numbering and banking affect financial output"),
    },
    removeBankAccount: {
      kind: "write",
      ...server("Issuing identity, numbering and banking affect financial output"),
    },
    listSeries: { kind: "lookup", lookup: "series" },
    createSeries: {
      kind: "write",
      ...server("Issuing identity, numbering and banking affect financial output"),
    },
    updateSeries: {
      kind: "write",
      ...server("Issuing identity, numbering and banking affect financial output"),
    },
    close: {
      kind: "write",
      ...server("Issuing identity, numbering and banking affect financial output"),
    },
  },
  team: {
    listMembers: MemberView.pipe(Schema.Array, snapshot),
    setRole: { kind: "write", ...server("Membership and role policy must be current") },
    removeMember: { kind: "write", ...server("Membership and role policy must be current") },
    leave: { kind: "write", ...server("Membership and role policy must be current") },
    listInvitations: InvitationView.pipe(Schema.Array, snapshot),
    invite: { kind: "write", ...server("Membership and role policy must be current") },
    revokeInvitation: { kind: "write", ...server("Membership and role policy must be current") },
    resendInvitation: { kind: "write", ...server("Membership and role policy must be current") },
    transferOwnership: { kind: "write", ...server("Membership and role policy must be current") },
  },
  branding: {
    getBranding: { kind: "lookup", lookup: "branding" },
    updateBranding: { kind: "queue", intent: "branding.updateBranding" },
    previewPdf: {
      kind: "download",
      ...server("The server stores branding assets and renders PDFs"),
    },
    putImage: { kind: "upload", ...server("The server stores branding assets and renders PDFs") },
    getImage: { kind: "download", ...server("The server stores branding assets and renders PDFs") },
    removeImage: { kind: "write", ...server("The server stores branding assets and renders PDFs") },
  },
  apiKeys: {
    listApiKeys: { kind: "read", ...server("Key issuance and revocation require current access") },
    createApiKey: {
      kind: "write",
      ...server("Key issuance and revocation require current access"),
    },
    revokeApiKey: {
      kind: "write",
      ...server("Key issuance and revocation require current access"),
    },
  },
  connectedApps: {
    listConnectedApps: { kind: "read", ...server("Grant revocation is immediate") },
    revokeConnectedApp: { kind: "write", ...server("Grant revocation is immediate") },
  },
  contacts: {
    search: { kind: "list", collection: "contacts" },
    get: { kind: "get", collection: "contacts" },
    create: { kind: "queue", intent: "contacts.create" },
    update: { kind: "queue", intent: "contacts.update" },
    fromIco: {
      kind: "write",
      confirms: confirmDirect("contacts"),
      ...server("Archival and registry import check live references"),
    },
    archive: { kind: "write", ...server("Archival and registry import check live references") },
  },
  priceList: {
    list: { kind: "list", collection: "priceListItems" },
    create: { kind: "queue", intent: "priceList.create" },
    update: { kind: "queue", intent: "priceList.update" },
    archive: {
      kind: "write",
      ...server("Archiving has no revision precondition"),
    },
  },
  documents: {
    list: { kind: "list", collection: "documents" },
    preview: { kind: "read", ...server("The server renders the draft with current settings") },
    createDraft: { kind: "queue", intent: "documents.createDraft" },
    issueFromInput: {
      kind: "write",
      confirms: confirmDirect("documents"),
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    get: { kind: "get", collection: "documents" },
    edit: {
      kind: "issued",
      intent: "documents.editDraft",
      confirms: confirmDirect("documents"),
      ...server("Issued edits may override a number and refresh parties"),
    },
    discardDraft: { kind: "queue", intent: "documents.discardDraft" },
    issueDraft: {
      kind: "write",
      confirms: confirmDirect("documents"),
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    lock: {
      kind: "write",
      confirms: confirmDirect("documents"),
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    unlock: {
      kind: "write",
      confirms: confirmDirect("documents"),
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    cancel: {
      kind: "write",
      confirms: confirmPath("documents", ["document", "creditNote"]),
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    correct: {
      kind: "write",
      confirms: confirmDirect("documents"),
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    issueFinalInvoice: {
      kind: "write",
      confirms: confirmDirect("documents"),
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    previewSend: {
      kind: "read",
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    previewFinalInvoice: {
      kind: "read",
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    previewCorrection: {
      kind: "read",
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    send: {
      kind: "write",
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    pdf: { kind: "download", ...server("The server renders the canonical PDF") },
    history: AuditEntry.pipe(Schema.Array, snapshot),
  },
  shareLinks: {
    create: { kind: "write", ...server("Sharing requires current access and revocation state") },
    revoke: { kind: "write", ...server("Sharing requires current access and revocation state") },
    views: { kind: "read", ...server("Sharing requires current access and revocation state") },
  },
  payments: {
    record: {
      kind: "write",
      confirms: confirmPath("documents", ["issued"]),
      ...server("Settlement depends on current balances and locks"),
    },
    remove: {
      kind: "paymentRemoval",
      ...server("Removal must guard the parent record before changing its balance"),
    },
    listForDocument: PaymentView.pipe(Schema.Array, snapshot),
    listForExpense: PaymentView.pipe(Schema.Array, snapshot),
  },
  bankMovements: {
    listFeeds: BankMailFeedView.pipe(Schema.Array, snapshot),
    getFeed: snapshot(BankMailFeedView),
    updateFeed: { kind: "queue", intent: "bankMovements.updateFeed" },
    rotateFeed: {
      kind: "write",
      ...server("Rotating a bank mail feed token invalidates the previous address immediately"),
    },
    listInboundLogs: BankMailInboundLogView.pipe(Page, snapshot),
    list: { kind: "list", collection: "bankMovements" },
    get: { kind: "get", collection: "bankMovements" },
    allocate: {
      kind: "bankMovementAllocate",
      confirms: confirmDirect("bankMovements"),
      ...server("Allocation records payments and must guard target documents and expenses"),
    },
    ignore: {
      kind: "write",
      confirms: confirmDirect("bankMovements"),
      ...server("Reconciliation status changes require current movement state"),
    },
    ignoreRemainder: {
      kind: "write",
      confirms: confirmDirect("bankMovements"),
      ...server("Reconciliation status changes require current movement state"),
    },
    reopen: {
      kind: "write",
      confirms: confirmDirect("bankMovements"),
      ...server("Reopening a movement requires current movement and payment state"),
    },
  },
  expenses: {
    list: { kind: "list", collection: "expenses" },
    record: { kind: "queue", intent: "expenses.record" },
    get: { kind: "get", collection: "expenses" },
    edit: { kind: "queue", intent: "expenses.edit" },
    remove: {
      kind: "write",
      ...server("Receipt storage and removal require server reconciliation"),
    },
    attach: {
      kind: "upload",
      ...server("The capture job owns blob retries and needs a confirmed expense id"),
    },
    attachment: { kind: "download", ...server("Attachment bytes live in object storage") },
    detach: {
      kind: "write",
      ...server("Receipt storage and removal require server reconciliation"),
    },
  },
  templates: {
    list: { kind: "lookup", lookup: "templates" },
    get: { kind: "templateDetail" },
    create: { kind: "queue", intent: "templates.create" },
    update: {
      kind: "scheduled",
      intent: "templates.update",
      ...server("Content feeding an attached schedule requires a live edit"),
    },
    archive: {
      kind: "write",
      ...server("Archive has no revision precondition and detaches the current schedule"),
    },
    setSchedule: {
      kind: "write",
      ...server("Setting a schedule activates issuance and can wake an overdue occurrence"),
    },
    removeSchedule: { kind: "queue", intent: "templates.removeSchedule" },
    resume: { kind: "write", ...server("Resume can issue and send overdue occurrences") },
    runs: RecurringRunView.pipe(Page, snapshot),
    previewUse: {
      kind: "read",
      ...server("Template preview resolves current template defaults on the server"),
    },
    use: {
      kind: "write",
      confirms: confirmDirect("documents"),
      ...server("Instantiation resolves current template and document defaults"),
    },
  },
  reports: {
    dashboard: snapshot(DashboardView),
    run: snapshot(ReportView),
    export: {
      kind: "download",
      ...server("Exports and exchange rates use authoritative financial data"),
    },
    taxExportPreview: {
      kind: "read",
      ...server("Exports and exchange rates use authoritative financial data"),
    },
    taxExport: {
      kind: "download",
      ...server("Exports and exchange rates use authoritative financial data"),
    },
    fxRate: {
      kind: "read",
      ...server("Exports and exchange rates use authoritative financial data"),
    },
    startExport: {
      kind: "write",
      ...server("Exports and exchange rates use authoritative financial data"),
    },
    getExport: {
      kind: "read",
      ...server("Exports and exchange rates use authoritative financial data"),
    },
    exportFile: {
      kind: "download",
      ...server("Exports and exchange rates use authoritative financial data"),
    },
  },
  imports: {
    startSession: {
      kind: "write",
      ...server(
        "Starting an import seals the source files and begins background work on the server",
      ),
    },
    listSessions: {
      kind: "read",
      ...server("Import progress changes on the server while the app is closed"),
    },
    getSession: {
      kind: "read",
      ...server("Import progress and open issues change on the server while the app is closed"),
    },
    checkSession: {
      kind: "read",
      ...server("The server validates resolutions against current records"),
    },
    resolveSession: {
      kind: "write",
      ...server("Resolving import issues depends on current records and the session revision"),
    },
    previewSessionFile: {
      kind: "read",
      ...server("The server compares a replacement file with the sealed originals"),
    },
    replaceSessionFile: {
      kind: "write",
      ...server("Replacing a file changes the sealed originals held by the server"),
    },
    abandonSession: {
      kind: "write",
      ...server("The server settles any save in progress before closing the import"),
    },
    acknowledgeSession: {
      kind: "write",
      ...server("The server owns which closed imports are still listed"),
    },
    inspect: {
      kind: "read",
      ...server(
        "The server previews the uploaded bundle against existing records without committing it",
      ),
    },
    prepare: {
      kind: "write",
      ...server("Reserving an import recovery handle creates workspace-scoped server evidence"),
    },
    status: {
      kind: "read",
      ...server("Reading import evidence checks current authorization and committed state"),
    },
    execute: {
      kind: "write",
      ...server("Bulk import checks existing records and commits as a batch"),
    },
  },
  addressBooks: {
    list: AddressBookView.pipe(Schema.Array, snapshot),
    get: snapshot(AddressBookView),
    create: {
      kind: "write",
      ...server("Connecting an external backend requires live credential validation"),
    },
    update: {
      kind: "write",
      ...server("Updating a live external address book changes delivery configuration"),
    },
    remove: {
      kind: "write",
      ...server(
        "Removal disconnects an external contact source and must check current dependencies",
      ),
    },
    getBackend: snapshot(ContactsBackendSetting),
    setBackend: {
      kind: "write",
      ...server("External address book access requires server credentials"),
    },
    browse: { kind: "read", ...server("External address book access requires server credentials") },
    adopt: {
      kind: "write",
      confirms: confirmDirect("contacts"),
      ...server("External address book access requires server credentials"),
    },
    refresh: {
      kind: "write",
      confirms: confirmPath("contacts", ["contact"]),
      ...server("External address book access requires server credentials"),
    },
  },
  sync: {
    lookups: { kind: "lookupSync" },
    changes: { kind: "feed" },
    subscribeChanges: { kind: "stream" },
  },
  taxProfile: {
    defaults: { kind: "lookup", lookup: "taxDefaults" },
    get: { kind: "lookup", lookup: "taxProfile" },
    save: { kind: "write", ...server("Tax rules affect statutory output") },
  },
} as const satisfies LocalPolicy<ContractClient>;

export const policyFor = ({
  group,
  endpoint,
}: {
  group: string;
  endpoint: string;
}): Operation | undefined => policies.get(group)?.get(endpoint);
const policies = new Map<string, ReadonlyMap<string, Operation>>();
for (const [group, operations] of Rec.toEntries(LOCAL_POLICY)) {
  policies.set(group, new Map<string, Operation>(Rec.toEntries<string, Operation>(operations)));
}

/**
 * Whether a `Stale` write outcome keeps its outbox row for dedicated conflict recovery
 * instead of being withdrawn immediately after a synchronous 412.
 */
export const retainsStaleConflict = (
  outcome:
    | { readonly _tag: "Stale"; readonly intent: Pick<Intent, "kind" | "target"> }
    | { readonly _tag: "Confirmed" | "Queued" | "Rejected" },
): boolean =>
  outcome._tag === "Stale" &&
  (outcome.intent.kind === "priceList.update" ||
    outcome.intent.kind === "expenses.edit" ||
    (outcome.intent.target?._tag === "Server" && hasReviewConflict(outcome.intent.kind)));
