import { Api, type McpToolName } from "@kvitbit/api-contract";
import type { Action } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as OpenApi from "effect/http-api/OpenApi";
import * as Rec from "effect/Record";
import * as Str from "effect/String";

type Exposure = {
  readonly action: Action;
  readonly mode: "read" | "write" | "confirm";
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
const pending = (reason: string) => ({ gap: reason });
const session = (reason: string) => ({ credential: "session" as const, reason });
const read = (action: Action): Exposure => ({ action, mode: "read" });
const write = (action: Action): Exposure => ({ action, mode: "write" });
const confirm = (action: Action): Exposure => ({ action, mode: "confirm" });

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
const binary = channel(
  "The HTTP operation streams file bytes or accepts multipart input. It requires an MCP file transfer contract.",
);
const credential = session(
  "Credential administration belongs to the interactive session that can issue and revoke credentials.",
);
const importOperation = pending(
  "Bulk import currently authorizes by workspace role and spans several credential scope areas. It needs a per-area grant policy before MCP exposure.",
);
const webhook = session(
  "Webhook administration can configure external destinations and disclose signing secrets. Use the workspace administration UI.",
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
  me: { getPreferences: account, updatePreferences: account },
  myWorkspaces: { listMine: account, create: account },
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
  },
  workspaceNotifications: {
    getPreferences: account,
    updatePreferences: account,
    listWebhooks: webhook,
    createWebhook: webhook,
    updateWebhook: webhook,
    deleteWebhook: webhook,
    testWebhook: webhook,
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
    invite: confirm("member.invite"),
    revokeInvitation: confirm("member.invite"),
    resendInvitation: confirm("member.invite"),
    transferOwnership: freshSession,
  },
  branding: {
    getBranding: read("workspace.read"),
    updateBranding: confirm("workspace.settings"),
    previewPdf: binary,
    putImage: binary,
    getImage: binary,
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
  expenses: {
    list: legacy("list_expenses"),
    record: legacy("record_expense"),
    get: legacy("get_expense"),
    edit: write("expense.write"),
    remove: confirm("expense.write"),
    attach: binary,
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
    use: legacy("create_from_template"),
  },
  reports: {
    dashboard: read("report.run"),
    run: legacy("get_report"),
    export: binary,
    fxRate: legacy("get_fx_rate"),
    startExport: read("report.export"),
    getExport: read("report.export"),
    exportFile: binary,
  },
  imports: { inspect: importOperation, execute: importOperation },
  addressBooks: {
    list: read("workspace.settings"),
    get: read("workspace.settings"),
    create: confirm("workspace.settings"),
    update: confirm("workspace.settings"),
    remove: confirm("workspace.settings"),
    getBackend: read("contact.read"),
    setBackend: confirm("workspace.settings"),
    browse: read("contact.read"),
    adopt: write("contact.write"),
    refresh: write("contact.write"),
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

const spec = OpenApi.fromApi(Api, { referencePolicy: () => undefined });
const methods = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

export const httpOperations = new Map(
  Arr.flatMap(Rec.toEntries(spec.paths), ([path, item]) =>
    Arr.flatMap(methods, (method) => {
      const operation = item[method];
      return operation === undefined
        ? []
        : [[operation.operationId, { path, method: Str.toUpperCase(method), operation }] as const];
    }),
  ),
);
