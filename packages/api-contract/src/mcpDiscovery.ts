import type { Action } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import type { Api } from "./api";
import {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_TYPES,
  BRANDING_IMAGE_MAX_BYTES,
  BRANDING_IMAGE_TYPES,
} from "./http";
import { MCP_TOOLS, type McpToolName } from "./mcp";

/** Upload bounds checked when a signed upload link is redeemed (http-mcp-contracts 6.10). */
export type UploadLimits = {
  readonly maxBytes: number;
  readonly contentTypes: ReadonlyArray<string>;
};

/** A binary operation the MCP tool hands off to a signed HTTPS transfer link. */
export type Transfer =
  | { readonly direction: "download" }
  | ({ readonly direction: "upload" } & UploadLimits);

type Exposure = {
  readonly action: Action;
  /**
   * Holding any of these also lists and admits the tool; the handler then derives and checks
   * the exact actions from the request (bulk import spans several scope areas).
   */
  readonly anyOf?: ReadonlyArray<Action>;
  readonly openWorld?: true;
  readonly mode: "read" | "write" | "confirm";
  readonly transfer?: Transfer;
};

type EndpointPolicy =
  | Exposure
  | { readonly legacy: McpToolName }
  | { readonly resource: string }
  | { readonly channel: string }
  | { readonly gap: string }
  | { readonly credential: "session" | "fresh-session"; readonly reason: string };

type EndpointPolicies = {
  readonly [Group in keyof typeof Api.groups]: {
    readonly [Endpoint in keyof (typeof Api.groups)[Group]["endpoints"]]: EndpointPolicy;
  };
};

const legacy = (name: McpToolName) => ({ legacy: name });
const channel = (reason: string) => ({ channel: reason });
const session = (reason: string) => ({ credential: "session" as const, reason });
const read = (action: Action, openWorld?: true): Exposure => ({
  action,
  mode: "read",
  ...(openWorld && { openWorld }),
});
const write = (action: Action, openWorld?: true): Exposure => ({
  action,
  mode: "write",
  ...(openWorld && { openWorld }),
});
const confirm = (action: Action, openWorld?: true): Exposure => ({
  action,
  mode: "confirm",
  ...(openWorld && { openWorld }),
});

const account = session(
  "This operation uses an account session. MCP grants are bound to an existing workspace.",
);
const publicShare = channel(
  "The share token grants access to a public document without a workspace credential.",
);
const invitation = channel(
  "The invitation token belongs to a prospective member outside the grant's workspace context.",
);
const freshSession = {
  credential: "fresh-session",
  reason: "This operation requires a freshly authenticated account session.",
} as const;
const oauth = session("A human account session must inspect and decide OAuth consent.");
const device = session(
  "Push registration and delivery test require a device owned by the account session.",
);
const download = (action: Action): Exposure => ({
  action,
  mode: "read",
  transfer: { direction: "download" },
});
const upload = (action: Action, mode: "write" | "confirm", limits: UploadLimits): Exposure => ({
  action,
  mode,
  transfer: { direction: "upload", ...limits },
});
const brandingImage = { maxBytes: BRANDING_IMAGE_MAX_BYTES, contentTypes: BRANDING_IMAGE_TYPES };
const attachment = { maxBytes: ATTACHMENT_MAX_BYTES, contentTypes: ATTACHMENT_TYPES };
const credential = session(
  "Credential administration belongs to the interactive session that can issue and revoke credentials.",
);
const importAreas = (mode: "read" | "confirm", anyOf: readonly [Action, ...Array<Action>]) => ({
  action: anyOf[0],
  anyOf,
  mode,
});
const importSession = session(
  "Import sessions hold decisions that the importing member makes in the app. Agents inspect, prepare, execute and check one-shot imports.",
);
const bankMailFeed = session(
  "Bank Mail Feed administration manages secret inbound routing addresses and forwarding logs. Use the workspace settings UI.",
);

const endpointPolicies: EndpointPolicies = {
  config: {
    getConfig: channel(
      "Boot configuration serves HTTP clients. MCP initialization advertises protocol metadata.",
    ),
  },
  botProtection: {
    issueChallenge: channel(
      "ALTCHA challenges protect public HTTP forms. MCP uses scoped OAuth and grant rate limits.",
    ),
  },
  publicShare: { open: publicShare, pdf: publicShare, logo: publicShare },
  invitations: { peek: invitation, accept: invitation },
  cliAuth: {
    start: channel("CLI sign-in provisions workspace API keys for the terminal client."),
    poll: channel("CLI sign-in provisions workspace API keys for the terminal client."),
    getSession: oauth,
    decide: oauth,
    whoami: channel("CLI identity lookup resolves the workspace bound to an API key."),
    revoke: channel("CLI sign-out revokes the API key used for the current request."),
  },
  me: { getPreferences: account, updatePreferences: account },
  myWorkspaces: { listMine: account, create: account, provision: account },
  oauthConsent: { getConsent: oauth, decide: oauth },
  registry: { lookupCompany: legacy("lookup_ares") },
  themes: { resolve: channel("Theme compilation supplies presentation tokens to HTTP clients.") },
  notifications: {
    list: account,
    unreadCount: account,
    markRead: account,
    markAllRead: account,
    getPreferences: account,
    updatePreferences: account,
    systemNotices: account,
    listPushDevices: device,
    registerPushDevice: device,
    revokePushDevice: device,
    testPushDevice: device,
    vapidPublicKey: device,
    listPersonalWebhooks: account,
    createPersonalWebhook: account,
    updatePersonalWebhook: account,
    deletePersonalWebhook: account,
    testPersonalWebhook: account,
    rotatePersonalWebhookSecret: account,
    expirePersonalWebhookPreviousSecret: account,
    listPersonalWebhookDeliveries: account,
    redeliverPersonalWebhookDelivery: account,
  },
  workspaceNotifications: {
    getPreferences: account,
    updatePreferences: account,
  },
  workspaceWebhooks: {
    listWebhooks: read("webhook.read"),
    createWebhook: confirm("webhook.manage", true),
    updateWebhook: confirm("webhook.manage", true),
    deleteWebhook: confirm("webhook.manage", true),
    testWebhook: confirm("webhook.manage", true),
    rotateWebhookSecret: confirm("webhook.manage", true),
    expireWebhookPreviousSecret: confirm("webhook.manage", true),
    listWebhookDeliveries: read("webhook.read"),
    redeliverWebhookDelivery: confirm("webhook.manage", true),
  },
  workspace: {
    current: legacy("get_workspace"),
    updateIssuingEntity: confirm("workspace.settings"),
    updateSettings: confirm("workspace.settings"),
    listBankAccounts: read("workspace.read"),
    createBankAccount: confirm("workspace.settings"),
    updateBankAccount: confirm("workspace.settings"),
    removeBankAccount: confirm("workspace.settings"),
    listSeries: legacy("get_workspace"),
    createSeries: confirm("workspace.settings"),
    updateSeries: confirm("workspace.settings"),
    close: freshSession,
  },
  team: {
    listMembers: read("member.read"),
    setRole: confirm("member.setRole"),
    removeMember: confirm("member.setRole"),
    leave: confirm("member.leave"),
    listInvitations: read("invitation.read"),
    invite: confirm("member.invite", true),
    revokeInvitation: confirm("member.invite"),
    resendInvitation: confirm("member.invite", true),
    transferOwnership: freshSession,
  },
  branding: {
    getBranding: read("workspace.read"),
    updateBranding: confirm("workspace.settings"),
    previewPdf: download("workspace.settings"),
    putImage: upload("workspace.settings", "confirm", brandingImage),
    getImage: download("workspace.read"),
    removeImage: confirm("workspace.settings"),
  },
  apiKeys: { listApiKeys: credential, createApiKey: credential, revokeApiKey: credential },
  connectedApps: { listConnectedApps: credential, revokeConnectedApp: credential },
  contacts: {
    search: legacy("list_contacts"),
    get: read("contact.read"),
    create: legacy("upsert_contact"),
    update: legacy("upsert_contact"),
    fromIco: legacy("upsert_contact"),
    archive: confirm("contact.write"),
  },
  priceList: {
    list: legacy("list_price_list_items"),
    create: write("priceList.write"),
    update: write("priceList.write"),
    archive: confirm("priceList.write"),
  },
  documents: {
    list: legacy("list_documents"),
    preview: read("document.draft"),
    createDraft: legacy("create_draft"),
    issueFromInput: legacy("issue_document"),
    get: legacy("get_document"),
    edit: legacy("edit_document"),
    discardDraft: confirm("document.draft"),
    issueDraft: legacy("issue_document"),
    lock: legacy("lock_document"),
    unlock: confirm("document.unlock"),
    cancel: confirm("document.cancel"),
    correct: legacy("create_credit_note"),
    issueFinalInvoice: legacy("create_final_invoice"),
    send: legacy("send_document"),
    previewSend: read("document.send"),
    previewFinalInvoice: read("document.finalInvoice"),
    previewCorrection: read("document.correct"),
    pdf: legacy("get_document_pdf"),
    history: legacy("get_document_history"),
  },
  shareLinks: {
    create: confirm("share.write"),
    revoke: confirm("share.write"),
    views: read("share.read"),
  },
  payments: {
    record: legacy("record_payment"),
    remove: confirm("payment.write"),
    listForDocument: legacy("list_payments"),
    listForExpense: legacy("list_payments"),
  },
  bankMovements: {
    listFeeds: bankMailFeed,
    getFeed: bankMailFeed,
    updateFeed: bankMailFeed,
    rotateFeed: bankMailFeed,
    listInboundLogs: bankMailFeed,
    list: read("payment.read"),
    get: read("payment.read"),
    allocate: write("payment.write"),
    ignore: write("payment.write"),
    ignoreRemainder: write("payment.write"),
    reopen: write("payment.write"),
  },
  expenses: {
    list: legacy("list_expenses"),
    record: legacy("record_expense"),
    get: legacy("get_expense"),
    edit: write("expense.write"),
    remove: confirm("expense.write"),
    attach: upload("expense.write", "write", attachment),
    attachment: { resource: "kvitbit://expenses/{expenseId}/attachments/{attachmentId}" },
    detach: confirm("expense.write"),
  },
  templates: {
    list: legacy("list_invoice_templates"),
    get: read("template.read"),
    create: write("template.write"),
    update: write("template.write"),
    archive: confirm("template.write"),
    setSchedule: confirm("schedule.write"),
    removeSchedule: confirm("schedule.write"),
    resume: confirm("schedule.write"),
    runs: read("template.read"),
    previewUse: read("template.read"),
    use: legacy("create_from_template"),
  },
  reports: {
    dashboard: read("report.run"),
    run: legacy("get_report"),
    export: download("report.export"),
    fxRate: legacy("get_fx_rate"),
    startExport: write("report.export"),
    getExport: read("report.export"),
    exportFile: download("report.export"),
    taxExportPreview: read("report.export"),
    taxExport: download("report.export"),
  },
  imports: {
    startSession: importSession,
    listSessions: importSession,
    getSession: importSession,
    checkSession: importSession,
    resolveSession: importSession,
    previewSessionFile: importSession,
    replaceSessionFile: importSession,
    abandonSession: importSession,
    acknowledgeSession: importSession,
    prepare: importAreas("read", [
      "import.run",
      "contact.write",
      "document.issue",
      "payment.write",
      "expense.write",
    ]),
    status: importAreas("read", [
      "import.run",
      "contact.write",
      "document.issue",
      "payment.write",
      "expense.write",
    ]),
    inspect: importAreas("read", ["contact.read", "document.read", "payment.read", "expense.read"]),
    execute: importAreas("confirm", [
      "import.run",
      "contact.write",
      "document.issue",
      "payment.write",
      "expense.write",
    ]),
  },
  addressBooks: {
    list: read("workspace.settings"),
    get: read("workspace.settings"),
    create: confirm("workspace.settings", true),
    update: confirm("workspace.settings", true),
    remove: confirm("workspace.settings"),
    getBackend: read("contact.read"),
    setBackend: write("contact.setBackend"),
    browse: read("contact.read", true),
    adopt: write("contact.write", true),
    refresh: write("contact.write", true),
  },
  sync: {
    subscribeChanges: channel("Only HTTP clients subscribe to change notifications."),
    changes: channel(
      "The change feed keeps HTTP client caches current; agents read entities through their own tools.",
    ),
    lookups: channel(
      "Synchronized Workspace editor lookups are for HTTP client caches; agents read entities through their own tools.",
    ),
  },
  taxProfile: {
    defaults: read("taxProfile.export"),
    get: read("workspace.settings"),
    save: confirm("workspace.settings"),
  },
};

export const httpEndpointPolicies = new Map<string, EndpointPolicy>(
  Arr.flatMap(
    Rec.toEntries(endpointPolicies),
    ([group, endpoints]: readonly [string, Readonly<Record<string, EndpointPolicy>>]) =>
      Arr.map(
        Rec.toEntries(endpoints),
        ([endpoint, policy]) => [`${group}.${endpoint}`, policy] as const,
      ),
  ),
);

export const httpMcpToolName = (operationId: string): string =>
  Str.toLowerCase(Str.replace(/([a-z])([A-Z])/g, "$1_$2")(Str.replace(".", "_")(operationId)));

export const mcpToolDiscovery = [
  ...Arr.map(MCP_TOOLS, ({ name, scope, mode }) => ({ name, scope, mode })),
  ...Arr.flatMap(Arr.fromIterable(httpEndpointPolicies), ([id, policy]) =>
    "action" in policy
      ? [
          {
            name: httpMcpToolName(id),
            action: policy.action,
            mode: policy.mode === "confirm" ? "two_step" : "single",
            ...(policy.transfer !== undefined && { transfer: policy.transfer.direction }),
          },
        ]
      : [],
  ),
];
