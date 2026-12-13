import { WorkspaceNotificationPreferences } from "@kvitbit/api-contract";
import {
  AuditEntry,
  DashboardView,
  MemberView,
  Page,
  PaymentView,
  RecurringRunView,
  ReportView,
  TemplateView,
} from "@kvitbit/domain/contract";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import type { CachedCollection, IntentKind } from "./schema";
import type { ContractClient, GettableCollection } from "./specs";

export type ViewCodec = Schema.Top & {
  readonly DecodingServices: never;
  readonly EncodingServices: never;
};
type Exception = { readonly reason: string } & (
  | { readonly authority: "server" }
  | { readonly authority: "migration"; readonly issue: number }
);
type Operation =
  | {
      readonly kind: "read";
      readonly authority: "server";
      readonly reason: string;
      readonly view: ViewCodec;
    }
  | { readonly kind: "list"; readonly collection: CachedCollection }
  | { readonly kind: "get"; readonly collection: GettableCollection }
  | { readonly kind: "queue"; readonly intent: IntentKind }
  | { readonly kind: "feed" | "stream" }
  | ({ readonly kind: "read" | "write" | "download" | "upload" } & Exception)
  | ({ readonly kind: "issued"; readonly intent: "documents.editDraft" } & Exception);

export type LocalPolicy<Client> = {
  readonly [G in keyof Client]: { readonly [K in keyof Client[G]]: Operation };
};

const server = (reason: string) => ({ authority: "server", reason }) as const;
const snapshot = (view: ViewCodec) =>
  ({
    kind: "read",
    ...server("Exact workspace snapshot on connection loss, invalidated by the change feed"),
    view,
  }) as const;
const migration = (issue: number, reason: string) =>
  ({ authority: "migration", issue, reason }) as const;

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
  },
  me: {
    getPreferences: {
      kind: "read",
      ...migration(711, "Editor configuration is absent from the change feed"),
    },
    updatePreferences: { kind: "queue", intent: "account.updatePreferences" },
  },
  myWorkspaces: {
    listMine: { kind: "read", ...server("The session needs current workspace membership") },
    create: { kind: "write", ...server("Membership and workspace creation are authoritative") },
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
    markRead: { kind: "write", ...migration(714, "This edit has no replay and conflict handler") },
    markAllRead: {
      kind: "write",
      ...migration(714, "This edit has no replay and conflict handler"),
    },
    getPreferences: {
      kind: "read",
      ...server("Account notification state spans workspaces and has no account change feed"),
    },
    updatePreferences: {
      kind: "write",
      ...server("Delivery and device subscriptions belong to the notification service"),
    },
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
  },
  workspaceNotifications: {
    getPreferences: snapshot(WorkspaceNotificationPreferences),
    updatePreferences: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    listWebhooks: {
      kind: "read",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    createWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    updateWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    deleteWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
    testWebhook: {
      kind: "write",
      ...server("Webhook delivery and notification routing run on the server"),
    },
  },
  workspace: {
    current: {
      kind: "read",
      ...migration(711, "Editor configuration is absent from the change feed"),
    },
    updateIssuingEntity: {
      kind: "write",
      ...server("Issuing identity, numbering and banking affect financial output"),
    },
    updateSettings: { kind: "queue", intent: "workspace.updateSettings" },
    listBankAccounts: {
      kind: "read",
      ...migration(711, "Editor configuration is absent from the change feed"),
    },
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
    listSeries: {
      kind: "read",
      ...migration(711, "Editor configuration is absent from the change feed"),
    },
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
    listInvitations: { kind: "read", ...server("Membership and role policy must be current") },
    invite: { kind: "write", ...server("Membership and role policy must be current") },
    revokeInvitation: { kind: "write", ...server("Membership and role policy must be current") },
    resendInvitation: { kind: "write", ...server("Membership and role policy must be current") },
    transferOwnership: { kind: "write", ...server("Membership and role policy must be current") },
  },
  branding: {
    getBranding: {
      kind: "read",
      ...migration(711, "Editor configuration is absent from the change feed"),
    },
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
    fromIco: { kind: "write", ...server("Archival and registry import check live references") },
    archive: { kind: "write", ...server("Archival and registry import check live references") },
  },
  priceList: {
    list: { kind: "list", collection: "priceListItems" },
    create: {
      kind: "write",
      ...migration(713, "The shared outbox lacks replay and reconciliation for this change"),
    },
    update: {
      kind: "write",
      ...migration(713, "The shared outbox lacks replay and reconciliation for this change"),
    },
    archive: {
      kind: "write",
      ...migration(713, "The shared outbox lacks replay and reconciliation for this change"),
    },
  },
  documents: {
    list: { kind: "list", collection: "documents" },
    preview: { kind: "read", ...server("The server renders the draft with current settings") },
    createDraft: { kind: "queue", intent: "documents.createDraft" },
    issueFromInput: {
      kind: "write",
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    get: { kind: "get", collection: "documents" },
    edit: {
      kind: "issued",
      intent: "documents.editDraft",
      ...server("Issued edits may override a number and refresh parties"),
    },
    discardDraft: { kind: "queue", intent: "documents.discardDraft" },
    issueDraft: {
      kind: "write",
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    lock: {
      kind: "write",
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    unlock: {
      kind: "write",
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    cancel: {
      kind: "write",
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    correct: {
      kind: "write",
      ...server("Numbering, lifecycle and delivery require current document state"),
    },
    issueFinalInvoice: {
      kind: "write",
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
    record: { kind: "write", ...server("Settlement depends on current balances and locks") },
    remove: { kind: "write", ...server("Settlement depends on current balances and locks") },
    listForDocument: PaymentView.pipe(Schema.Array, snapshot),
    listForExpense: PaymentView.pipe(Schema.Array, snapshot),
  },
  expenses: {
    list: { kind: "list", collection: "expenses" },
    record: {
      kind: "write",
      ...migration(713, "The shared outbox lacks replay and reconciliation for this change"),
    },
    get: { kind: "get", collection: "expenses" },
    edit: {
      kind: "write",
      ...migration(713, "The shared outbox lacks replay and reconciliation for this change"),
    },
    remove: {
      kind: "write",
      ...server("Receipt storage and removal require server reconciliation"),
    },
    attach: {
      kind: "upload",
      ...migration(
        713,
        "Mobile capture retries blobs separately. The shared outbox has no blob replay",
      ),
    },
    attachment: { kind: "download", ...server("Attachment bytes live in object storage") },
    detach: {
      kind: "write",
      ...server("Receipt storage and removal require server reconciliation"),
    },
  },
  templates: {
    list: TemplateView.pipe(Schema.Array, snapshot),
    get: snapshot(TemplateView),
    create: { kind: "write", ...migration(714, "This edit has no replay and conflict handler") },
    update: { kind: "write", ...migration(714, "This edit has no replay and conflict handler") },
    archive: { kind: "write", ...migration(714, "This edit has no replay and conflict handler") },
    setSchedule: {
      kind: "write",
      ...migration(714, "This edit has no replay and conflict handler"),
    },
    removeSchedule: {
      kind: "write",
      ...migration(714, "This edit has no replay and conflict handler"),
    },
    resume: { kind: "write", ...migration(714, "This edit has no replay and conflict handler") },
    runs: RecurringRunView.pipe(Page, snapshot),
    use: {
      kind: "write",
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
    legacyTaxExportPreview: {
      kind: "read",
      ...server("Exports and exchange rates use authoritative financial data"),
    },
    legacyTaxExport: {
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
    inspect: {
      kind: "read",
      ...server(
        "The server previews the uploaded bundle against existing records without committing it",
      ),
    },
    execute: {
      kind: "write",
      ...server("Bulk import checks existing records and commits as a batch"),
    },
  },
  addressBooks: {
    list: {
      kind: "read",
      ...server("External address book configuration requires live backend and credential checks"),
    },
    get: {
      kind: "read",
      ...server("External address book configuration requires live backend and credential checks"),
    },
    create: { kind: "write", ...migration(714, "This edit has no replay and conflict handler") },
    update: { kind: "write", ...migration(714, "This edit has no replay and conflict handler") },
    remove: { kind: "write", ...migration(714, "This edit has no replay and conflict handler") },
    getBackend: {
      kind: "read",
      ...server("External address book configuration requires live backend and credential checks"),
    },
    setBackend: {
      kind: "write",
      ...server("External address book access requires server credentials"),
    },
    browse: { kind: "read", ...server("External address book access requires server credentials") },
    adopt: { kind: "write", ...server("External address book access requires server credentials") },
    refresh: {
      kind: "write",
      ...server("External address book access requires server credentials"),
    },
  },
  sync: {
    changes: { kind: "feed" },
    subscribeChanges: { kind: "stream" },
  },
  taxProfile: {
    defaults: {
      kind: "read",
      ...migration(711, "Editor configuration is absent from the change feed"),
    },
    get: { kind: "read", ...migration(711, "Editor configuration is absent from the change feed") },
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
