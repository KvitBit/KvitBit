/**
 * Every palette command. Ids, copy and parity live elsewhere (`i18n/catalog/{en,cs}/commands`,
 * `parity.ts`); this table says where each command may run and how. Rich forms open their
 * editor; `Workspaces.close` and `transferOwnership` open the settings flow that asks for a
 * fresh session (core-ports R1d); everything else runs in the palette.
 */

import type {
  ContactId,
  DocumentId,
  ExpenseId,
  TemplateId,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";

import type { Route } from "../view-models/routes";
import type {
  CommandGroup,
  CommandId,
  CommandSpec,
  DocumentFacts,
  Execution,
  ParamSpec,
  Reach,
  RouteAt,
  RouteBuilder,
  Subject,
} from "./types";

// --- Route builders ------------------------------------------------------------------------------

const fixed =
  (route: Route): RouteBuilder =>
  () =>
    Option.some(route);

const inWorkspace =
  (build: (ws: WorkspaceSlug, at: RouteAt) => Route): RouteBuilder =>
  (at) =>
    at.ws === null ? Option.none() : Option.some(build(at.ws, at));

const onDocument =
  (build: (ws: WorkspaceSlug, id: DocumentId) => Route): RouteBuilder =>
  (at) =>
    at.ws !== null && at.subject?.kind === "document"
      ? Option.some(build(at.ws, at.subject.id))
      : Option.none();

const onContact =
  (build: (ws: WorkspaceSlug, id: ContactId) => Route): RouteBuilder =>
  (at) =>
    at.ws !== null && at.subject?.kind === "contact"
      ? Option.some(build(at.ws, at.subject.id))
      : Option.none();

const onExpense =
  (build: (ws: WorkspaceSlug, id: ExpenseId) => Route): RouteBuilder =>
  (at) =>
    at.ws !== null && at.subject?.kind === "expense"
      ? Option.some(build(at.ws, at.subject.id))
      : Option.none();

const onTemplate =
  (build: (ws: WorkspaceSlug, id: TemplateId) => Route): RouteBuilder =>
  (at) =>
    at.ws !== null && at.subject?.kind === "template"
      ? Option.some(build(at.ws, at.subject.id))
      : Option.none();

const onPriceListItem: RouteBuilder = (at) =>
  at.ws !== null && at.subject?.kind === "priceListItem"
    ? Option.some({ _tag: "PriceList", ws: at.ws, text: at.subject.name })
    : Option.none();

const settings = (section: Extract<Route, { _tag: "Settings" }>["section"]) =>
  inWorkspace((ws) => ({ _tag: "Settings", ws, section }));

const account = (tab: Extract<Route, { _tag: "Account" }>["tab"]) =>
  fixed({ _tag: "Account", tab });

const report = (kind: Extract<Route, { _tag: "Reports" }>["report"]) =>
  inWorkspace((ws, at) => ({ _tag: "Reports", ws, report: kind, period: at.period }));

const documents = (query: Extract<Route, { _tag: "Documents" }>["query"]) =>
  inWorkspace((ws) => ({ _tag: "Documents", ws, query }));

const documentTab = (tab: Extract<Route, { _tag: "Document" }>["tab"]) =>
  onDocument((ws, id) => ({ _tag: "Document", ws, id, tab }));

const documentDialog = (dialog: "correct") =>
  onDocument((ws, id) => ({ _tag: "Document", ws, id, tab: "preview", dialog }));

const templateTab = (tab: Extract<Route, { _tag: "Template" }>["tab"]) =>
  onTemplate((ws, id) => ({ _tag: "Template", ws, id, tab }));

// --- Executions ----------------------------------------------------------------------------------

const navigate = (route: RouteBuilder): Execution => ({ _tag: "Navigate", route });
const editor = (route: RouteBuilder): Execution => ({ _tag: "Editor", route });
const reauth = (route: RouteBuilder): Execution => ({ _tag: "Reauth", route });
const run = (
  confirm: "none" | "default" | "destructive" = "none",
  params: ReadonlyArray<ParamSpec> = [],
): Execution => ({ _tag: "Run", params, confirm });

const param = (name: string, kind: ParamSpec["kind"], required = true): ParamSpec => ({
  name,
  kind,
  required,
});

// --- Subject conditions --------------------------------------------------------------------------

const onFacts =
  (test: (facts: DocumentFacts) => boolean) =>
  (subject: Subject): boolean =>
    subject.kind === "document" && test(subject.facts);

const isDraft = onFacts((f) => f.status === "draft");
const isIssued = onFacts((f) => f.status === "issued");
const isEditable = onFacts((f) => f.status === "draft" || (f.status === "issued" && !f.locked));
const isUnlockedIssued = onFacts((f) => f.status === "issued" && !f.locked);
const isLocked = onFacts((f) => f.status === "issued" && f.locked);
const isPayable = onFacts(
  (f) => f.status === "issued" && !f.settled && (f.kind === "invoice" || f.kind === "proforma"),
);
const isCorrectable = onFacts(
  (f) =>
    f.status === "issued" &&
    !f.locked &&
    (f.kind === "invoice" || f.kind === "payment_tax_document"),
);
const isIssuedProforma = onFacts((f) => f.status === "issued" && f.kind === "proforma");
const notArchived = (subject: Subject): boolean =>
  (subject.kind === "contact" || subject.kind === "priceListItem") && !subject.archived;

// --- Table ---------------------------------------------------------------------------------------

type Extra = Partial<Omit<CommandSpec, "id" | "group" | "reach" | "execution">>;

const BASE = {
  requires: null,
  online: false,
  mutates: false,
  subject: null,
  when: null,
  core: [],
  http: [],
  quick: false,
  contextRoutes: [],
} as const satisfies Omit<CommandSpec, "id" | "group" | "reach" | "execution">;

const command = (
  id: CommandId,
  group: CommandGroup,
  reach: Reach,
  execution: Execution,
  extra: Extra = {},
): CommandSpec => ({ ...BASE, id, group, reach, execution, ...extra });

const publicPages: ReadonlyArray<CommandSpec> = [
  command("nav.home", "navigate", "signedOut", navigate(fixed({ _tag: "Landing" }))),
  command(
    "nav.developers",
    "help",
    "anywhere",
    navigate(fixed({ _tag: "DeveloperDocs", page: "developers" })),
  ),
  command(
    "nav.apiDocs",
    "help",
    "anywhere",
    navigate(fixed({ _tag: "DeveloperDocs", page: "api" })),
  ),
  command(
    "nav.cliDocs",
    "help",
    "anywhere",
    navigate(fixed({ _tag: "DeveloperDocs", page: "cli" })),
  ),
  command(
    "nav.mcpDocs",
    "help",
    "anywhere",
    navigate(fixed({ _tag: "DeveloperDocs", page: "mcp" })),
  ),
  command("nav.about", "help", "anywhere", navigate(fixed({ _tag: "About" }))),
  command("nav.contact", "help", "anywhere", navigate(fixed({ _tag: "SiteContact" }))),
  command("nav.terms", "help", "anywhere", navigate(fixed({ _tag: "Legal", page: "terms" }))),
  command("nav.privacy", "help", "anywhere", navigate(fixed({ _tag: "Legal", page: "privacy" }))),
  command("nav.android", "help", "anywhere", navigate(fixed({ _tag: "AndroidDownload" }))),
  command("auth.signIn", "account", "signedOut", navigate(fixed({ _tag: "SignIn" })), {
    quick: true,
  }),
  command("auth.signUp", "account", "signedOut", navigate(fixed({ _tag: "SignUp" })), {
    quick: true,
  }),
  command("auth.resetPassword", "account", "signedOut", navigate(fixed({ _tag: "ResetPassword" }))),
  command("share.downloadPdf", "document", "share", run(), {
    online: true,
    core: ["PublicShareLinks.open", "PublicShareLinks.pdf", "PublicShareLinks.logo"],
    quick: true,
    contextRoutes: ["Share"],
  }),
];

/** Theme and language: queued account preferences when signed in, browser keys when not. */
const preference = (id: CommandId): CommandSpec =>
  command(id, "preferences", "anywhere", run(), { http: ["me.updatePreferences"] });

const preferences: ReadonlyArray<CommandSpec> = [
  preference("ui.theme.light"),
  preference("ui.theme.dark"),
  preference("ui.theme.system"),
  preference("ui.locale.cs"),
  preference("ui.locale.en"),
  preference("ui.locale.pl"),
  preference("ui.locale.sk"),
  preference("ui.locale.uk"),
  preference("ui.locale.vi"),
];

const accountCommands: ReadonlyArray<CommandSpec> = [
  command("account.profile", "account", "signedIn", navigate(account("profile")), {
    http: ["site:/api/auth/update-user"],
  }),
  command("account.appearance", "account", "signedIn", navigate(account("appearance")), {
    http: ["me.getPreferences", "themes.resolve"],
  }),
  command("account.notifications", "account", "signedIn", navigate(account("notifications")), {
    core: [
      "Inbox.preferences",
      "Inbox.setPreferences",
      "PersonalWebhooks.list",
      "PersonalWebhooks.create",
      "PersonalWebhooks.update",
      "PersonalWebhooks.remove",
      "PersonalWebhooks.test",
      "PersonalWebhooks.rotateSecret",
      "PersonalWebhooks.expirePreviousSecret",
      "PersonalWebhooks.listDeliveries",
      "PersonalWebhooks.redeliver",
      "PushDevices.list",
      "PushDevices.register",
      "PushDevices.revoke",
    ],
    http: ["notifications.vapidPublicKey"],
  }),
  command("account.security", "account", "signedIn", navigate(account("security")), {
    http: ["site:/api/auth/passkey/list-user-passkeys"],
  }),
  command("account.sessions", "account", "signedIn", navigate(account("sessions")), {
    http: ["site:/api/auth/list-sessions", "site:/api/auth/revoke-session"],
  }),
  command("account.changeEmail", "account", "signedIn", editor(account("security")), {
    online: true,
    http: ["site:/api/auth/change-email"],
  }),
  command("account.changePassword", "account", "signedIn", editor(account("security")), {
    online: true,
    http: ["site:/api/auth/change-password"],
  }),
  command("account.delete", "account", "signedIn", reauth(account("danger")), {
    online: true,
    http: ["site:/api/auth/delete-user"],
  }),
  command("account.signOut", "account", "signedIn", run("default"), {
    http: ["site:/api/auth/sign-out"],
  }),
  command("account.revokeOtherSessions", "account", "signedIn", run("destructive"), {
    online: true,
    http: ["site:/api/auth/revoke-other-sessions"],
  }),
  command("passkey.add", "account", "signedIn", run(), {
    online: true,
    http: [
      "site:/api/auth/passkey/generate-register-options",
      "site:/api/auth/passkey/verify-registration",
    ],
  }),
  command("workspace.create", "workspace", "signedIn", editor(fixed({ _tag: "Onboarding" })), {
    online: true,
    core: ["Workspaces.create"],
  }),
  command("workspace.switch", "workspace", "signedIn", run("none", [param("workspace", "text")]), {
    core: ["Workspaces.listMine"],
    quick: true,
  }),
  command(
    "invitation.accept",
    "workspace",
    "signedIn",
    run("default", [param("invitation", "text")]),
    {
      online: true,
      core: ["Workspaces.peekInvitation", "Workspaces.acceptInvitation"],
    },
  ),
  command("registry.lookup", "workspace", "signedIn", run("none", [param("ico", "ico")]), {
    online: true,
    core: ["Workspaces.lookupCompany"],
  }),
  command("cliAuth.authorize", "account", "signedIn", run("default", [param("code", "text")]), {
    online: true,
    http: ["cliAuth.getSession", "cliAuth.decide"],
    contextRoutes: ["CliAuthorize"],
  }),
  command("notifications.open", "account", "signedIn", run(), {
    core: ["Inbox.list", "Inbox.unreadCount", "Inbox.markRead"],
    http: ["notifications.systemNotices"],
  }),
  command("notifications.markAllRead", "account", "signedIn", run(), {
    online: true,
    core: ["Inbox.markAllRead"],
  }),
  command("pushDevice.sendTest", "account", "signedIn", run(), {
    online: true,
    core: ["PushDevices.sendTest"],
  }),
  command("help.feedback", "help", "signedIn", run(), {
    online: true,
    http: ["site:/api/feedback"],
  }),
];

const scoped = (
  id: CommandId,
  group: CommandGroup,
  execution: Execution,
  extra: Extra = {},
): CommandSpec => command(id, group, "workspace", execution, extra);

const workspacePages: ReadonlyArray<CommandSpec> = [
  scoped(
    "nav.dashboard",
    "navigate",
    navigate(inWorkspace((slug) => ({ _tag: "Dashboard", ws: slug }))),
    {
      requires: "report.run",
      core: ["Reports.dashboard"],
    },
  ),
  scoped("nav.documents", "navigate", navigate(documents({})), {
    requires: "document.read",
    core: ["Documents.list"],
  }),
  scoped("nav.invoices", "navigate", navigate(documents({ kind: "invoice" })), {
    requires: "document.read",
  }),
  scoped("nav.proformas", "navigate", navigate(documents({ kind: "proforma" })), {
    requires: "document.read",
  }),
  scoped("nav.drafts", "navigate", navigate(documents({ status: "draft" })), {
    requires: "document.read",
  }),
  scoped("nav.overdue", "navigate", navigate(documents({ overdue: true })), {
    requires: "document.read",
  }),
  scoped(
    "nav.templates",
    "navigate",
    navigate(inWorkspace((slug) => ({ _tag: "Templates", ws: slug }))),
    {
      requires: "template.read",
      core: ["Templates.list", "Templates.get"],
    },
  ),
  scoped(
    "nav.expenses",
    "navigate",
    navigate(inWorkspace((slug) => ({ _tag: "Expenses", ws: slug, query: {} }))),
    {
      requires: "expense.read",
      core: ["Expenses.list"],
    },
  ),
  scoped(
    "nav.bankMovements",
    "navigate",
    navigate(inWorkspace((slug) => ({ _tag: "BankMovements", ws: slug, query: {} }))),
    {
      requires: "payment.read",
      core: [
        "BankMovements.list",
        "BankMovements.get",
        "BankMovements.allocate",
        "BankMovements.ignore",
        "BankMovements.ignoreRemainder",
        "BankMovements.reopen",
      ],
    },
  ),
  scoped(
    "nav.contacts",
    "navigate",
    navigate(inWorkspace((slug) => ({ _tag: "Contacts", ws: slug, query: {} }))),
    {
      requires: "contact.read",
      core: ["Contacts.search"],
    },
  ),
  scoped(
    "nav.priceList",
    "navigate",
    navigate(inWorkspace((slug) => ({ _tag: "PriceList", ws: slug }))),
    {
      requires: "priceList.read",
      core: ["PriceList.list"],
    },
  ),
  scoped("report.revenue", "report", navigate(report("revenue")), {
    requires: "report.run",
    core: ["Reports.run"],
  }),
  scoped("report.vatSummary", "report", navigate(report("vat_summary")), {
    requires: "report.run",
  }),
  scoped("report.receivables", "report", navigate(report("receivables")), {
    requires: "report.run",
  }),
  scoped("report.expenses", "report", navigate(report("expenses")), { requires: "report.run" }),
  scoped("report.profit", "report", navigate(report("profit")), { requires: "report.run" }),
  scoped("report.cashflow", "report", navigate(report("cashflow")), { requires: "report.run" }),
];

const settingsPages: ReadonlyArray<CommandSpec> = [
  scoped("settings.issuingEntity", "settings", navigate(settings("issuingEntity")), {
    requires: "workspace.read",
    core: ["Workspaces.current", "Workspaces.updateIssuingEntity"],
  }),
  scoped("settings.taxRegime", "settings", navigate(settings("taxRegime")), {
    requires: "workspace.read",
  }),
  scoped("settings.taxProfile", "settings", navigate(settings("taxProfile")), {
    requires: "workspace.settings",
    core: ["TaxProfiles.get", "TaxProfiles.save"],
  }),
  scoped("settings.bankAccounts", "settings", navigate(settings("bankAccounts")), {
    requires: "workspace.read",
    core: [
      "Workspaces.saveBankAccount",
      "Workspaces.removeBankAccount",
      "BankMovements.listFeeds",
      "BankMovements.getFeed",
      "BankMovements.updateFeed",
      "BankMovements.rotateFeed",
      "BankMovements.listInboundLogs",
    ],
    http: ["workspace.listBankAccounts"],
  }),
  scoped("settings.branding", "settings", navigate(settings("branding")), {
    requires: "workspace.read",
    core: [
      "Workspaces.setBrandingImage",
      "Workspaces.brandingImage",
      "Workspaces.removeBrandingImage",
      "Workspaces.previewBranding",
    ],
  }),
  scoped("settings.numbering", "settings", navigate(settings("numbering")), {
    requires: "workspace.read",
    core: ["Workspaces.configureSeries", "Workspaces.listSeries"],
  }),
  scoped("settings.documentDefaults", "settings", navigate(settings("documentDefaults")), {
    requires: "workspace.read",
    core: ["Workspaces.updateSettings"],
  }),
  scoped("settings.reminders", "settings", navigate(settings("reminders")), {
    requires: "workspace.read",
  }),
  scoped("settings.team", "settings", navigate(settings("team")), {
    requires: "member.read",
    core: [
      "Workspaces.members",
      "Workspaces.invitations",
      "Workspaces.resendInvitation",
      "Workspaces.revokeInvitation",
      "Workspaces.setRole",
    ],
    http: ["team.removeMember"],
  }),
  scoped("settings.addressBooks", "settings", navigate(settings("addressBooks")), {
    requires: "contact.read",
    core: [
      "AddressBooks.list",
      "AddressBooks.get",
      "AddressBooks.update",
      "AddressBooks.remove",
      "AddressBooks.getBackend",
      "AddressBooks.setBackend",
      "AddressBooks.browse",
      "AddressBooks.adopt",
    ],
  }),
  scoped("settings.apiKeys", "settings", navigate(settings("apiKeys")), {
    requires: "apiKey.manage",
    http: ["apiKeys.listApiKeys", "apiKeys.revokeApiKey"],
  }),
  scoped("settings.notifications", "settings", navigate(settings("notifications")), {
    requires: "workspace.read",
    core: [
      "WorkspaceAlertPreferences.get",
      "WorkspaceAlertPreferences.set",
      "Webhooks.list",
      "Webhooks.update",
      "Webhooks.remove",
      "Webhooks.test",
      "Webhooks.rotateSecret",
      "Webhooks.expirePreviousSecret",
      "Webhooks.listDeliveries",
      "Webhooks.redeliver",
    ],
  }),
  scoped("settings.connectedApps", "settings", navigate(settings("connectedApps")), {
    requires: "grant.read.own",
    http: [
      "connectedApps.listConnectedApps",
      "connectedApps.revokeConnectedApp",
      "oauthConsent.getConsent",
      "oauthConsent.decide",
    ],
  }),
  scoped("settings.importData", "settings", navigate(settings("importData")), {
    requires: "workspace.settings",
  }),
  scoped("settings.dangerZone", "settings", navigate(settings("dangerZone")), {
    requires: "workspace.read",
  }),
];

const createCommands: ReadonlyArray<CommandSpec> = [
  scoped(
    "document.newInvoice",
    "create",
    editor(inWorkspace((slug) => ({ _tag: "DocumentNew", ws: slug, kind: "invoice" }))),
    {
      requires: "document.draft",
      mutates: true,
      core: ["Documents.createDraft", "Documents.preview"],
      quick: true,
      contextRoutes: ["Documents", "Dashboard"],
    },
  ),
  scoped(
    "document.newProforma",
    "create",
    editor(inWorkspace((slug) => ({ _tag: "DocumentNew", ws: slug, kind: "proforma" }))),
    { requires: "document.draft", mutates: true, contextRoutes: ["Documents"] },
  ),
  scoped(
    "contact.new",
    "create",
    editor(inWorkspace((slug) => ({ _tag: "Contact", ws: slug, id: "new", mode: "edit" }))),
    {
      requires: "contact.write",
      mutates: true,
      core: ["Contacts.save"],
      contextRoutes: ["Contacts"],
    },
  ),
  scoped("contact.fromIco", "create", run("none", [param("ico", "ico")]), {
    requires: "contact.write",
    online: true,
    mutates: true,
    core: ["Contacts.fromIco"],
    quick: true,
    contextRoutes: ["Contacts"],
  }),
  scoped(
    "expense.new",
    "create",
    editor(inWorkspace((slug) => ({ _tag: "Expense", ws: slug, id: "new", mode: "edit" }))),
    {
      requires: "expense.write",
      online: true,
      mutates: true,
      core: ["Expenses.record"],
      quick: true,
      contextRoutes: ["Expenses"],
    },
  ),
  scoped(
    "expense.capture",
    "create",
    editor(inWorkspace((slug) => ({ _tag: "ExpenseCapture", ws: slug }))),
    {
      requires: "expense.write",
      mutates: true,
      contextRoutes: ["Expenses"],
    },
  ),
  scoped(
    "template.new",
    "create",
    editor(inWorkspace((slug) => ({ _tag: "Template", ws: slug, id: "new", tab: "template" }))),
    {
      requires: "template.write",
      online: true,
      mutates: true,
      core: ["Templates.save"],
      contextRoutes: ["Templates"],
    },
  ),
  scoped(
    "priceList.new",
    "create",
    editor(inWorkspace((slug) => ({ _tag: "PriceList", ws: slug }))),
    {
      requires: "priceList.write",
      online: true,
      mutates: true,
      core: ["PriceList.save"],
      contextRoutes: ["PriceList"],
    },
  ),
  scoped(
    "member.invite",
    "create",
    run("default", [param("email", "email"), param("role", "role")]),
    {
      requires: "member.invite",
      online: true,
      mutates: true,
      core: ["Workspaces.invite"],
    },
  ),
  scoped("apiKey.create", "create", editor(settings("apiKeys")), {
    requires: "apiKey.manage",
    online: true,
    mutates: true,
    http: ["apiKeys.createApiKey"],
  }),
  scoped("webhook.new", "create", editor(settings("notifications")), {
    requires: "webhook.manage",
    online: true,
    mutates: true,
    core: ["Webhooks.create"],
  }),
  scoped("addressBook.new", "create", editor(settings("addressBooks")), {
    requires: "workspace.settings",
    online: true,
    mutates: true,
    core: ["AddressBooks.create"],
  }),
  scoped("import.start", "create", editor(settings("importData")), {
    requires: "workspace.settings",
    online: true,
    mutates: true,
    http: ["imports.inspect", "imports.prepare", "imports.status", "imports.execute"],
  }),
  scoped("report.dataExport", "report", run("default"), {
    requires: "report.export",
    online: true,
    core: ["Reports.export", "Reports.startExport", "Reports.getExport", "Reports.exportFile"],
  }),
  scoped("report.taxExport", "report", navigate(report("vat_summary")), {
    requires: "taxProfile.export",
    core: ["TaxProfiles.defaults", "Reports.taxExportPreview", "Reports.taxExportFile"],
    http: ["reports.taxExport"],
  }),
  scoped(
    "report.fxRate",
    "report",
    run("none", [param("currency", "currency"), param("date", "date", false)]),
    {
      requires: "report.run",
      online: true,
      core: ["Reports.fxRate"],
    },
  ),
  scoped("workspace.leave", "workspace", run("destructive"), {
    requires: "member.leave",
    online: true,
    core: ["Workspaces.leave"],
  }),
  scoped("workspace.transferOwnership", "workspace", reauth(settings("dangerZone")), {
    requires: "workspace.transferOwnership",
    online: true,
    mutates: true,
    core: ["Workspaces.transferOwnership"],
  }),
  scoped("workspace.close", "workspace", reauth(settings("dangerZone")), {
    requires: "workspace.close",
    online: true,
    mutates: true,
    core: ["Workspaces.close"],
  }),
];

const onDoc = (
  id: CommandId,
  execution: Execution,
  extra: Extra & Pick<CommandSpec, "requires">,
): CommandSpec =>
  scoped(id, "document", execution, { subject: "document", contextRoutes: ["Document"], ...extra });

const documentCommands: ReadonlyArray<CommandSpec> = [
  onDoc("document.open", navigate(documentTab("preview")), {
    requires: "document.read",
    core: ["Documents.get"],
  }),
  onDoc(
    "document.edit",
    editor(onDocument((slug, id) => ({ _tag: "DocumentEdit", ws: slug, id }))),
    {
      requires: "document.edit",
      mutates: true,
      when: isEditable,
      core: ["Documents.edit"],
    },
  ),
  onDoc("document.issue", run("default"), {
    requires: "document.issue",
    online: true,
    mutates: true,
    when: isDraft,
    core: ["Documents.issue"],
  }),
  onDoc("document.discardDraft", run("destructive"), {
    requires: "document.draft",
    mutates: true,
    when: isDraft,
    core: ["Documents.discardDraft"],
  }),
  onDoc("document.send", run("default", [param("recipient", "email", false)]), {
    requires: "document.send",
    online: true,
    mutates: true,
    when: isIssued,
    core: ["Documents.send", "Documents.previewSend"],
  }),
  onDoc("document.downloadPdf", run(), {
    requires: "document.pdf",
    online: true,
    core: ["Documents.pdf"],
  }),
  onDoc(
    "document.recordPayment",
    run("default", [param("amount", "amount"), param("paidOn", "date", false)]),
    {
      requires: "payment.write",
      online: true,
      mutates: true,
      when: isPayable,
      core: ["Payments.record"],
    },
  ),
  onDoc("document.payments", navigate(documentTab("payments")), {
    requires: "payment.read",
    core: ["Payments.listFor", "Payments.remove"],
  }),
  onDoc("document.history", navigate(documentTab("history")), {
    requires: "document.history",
    core: ["Documents.history"],
  }),
  onDoc("document.lock", run(), {
    requires: "document.lock",
    online: true,
    mutates: true,
    when: isUnlockedIssued,
    core: ["Documents.lock"],
  }),
  onDoc("document.unlock", run("default", [param("reason", "text")]), {
    requires: "document.unlock",
    online: true,
    mutates: true,
    when: isLocked,
    core: ["Documents.unlock"],
  }),
  onDoc("document.cancel", run("destructive", [param("reason", "text")]), {
    requires: "document.cancel",
    online: true,
    mutates: true,
    when: isUnlockedIssued,
    core: ["Documents.cancel"],
  }),
  onDoc("document.correct", editor(documentDialog("correct")), {
    requires: "document.correct",
    online: true,
    mutates: true,
    when: isCorrectable,
    core: ["Documents.correct", "Documents.previewCorrection"],
  }),
  onDoc("document.finalInvoice", run("default"), {
    requires: "document.finalInvoice",
    online: true,
    mutates: true,
    when: isIssuedProforma,
    core: ["Documents.issueFinalInvoice", "Documents.previewFinalInvoice"],
  }),
  onDoc(
    "document.duplicate",
    editor(
      onDocument((slug, id) => ({
        _tag: "DocumentNew",
        ws: slug,
        kind: "invoice",
        from: { _tag: "Duplicate", id },
      })),
    ),
    { requires: "document.draft", mutates: true, core: ["Documents.createDraft"] },
  ),
  onDoc(
    "document.saveAsTemplate",
    editor(
      onDocument((slug, id) => ({
        _tag: "Template",
        ws: slug,
        id: "new",
        tab: "template",
        from: id,
      })),
    ),
    { requires: "template.write", online: true, mutates: true, core: ["Templates.save"] },
  ),
  onDoc("document.share", run(), {
    requires: "share.write",
    online: true,
    mutates: true,
    when: isIssued,
    core: ["PublicShareLinks.create"],
  }),
  onDoc("document.revokeShare", run("destructive"), {
    requires: "share.write",
    online: true,
    mutates: true,
    when: isIssued,
    core: ["PublicShareLinks.revoke"],
  }),
  onDoc("document.shareViews", navigate(documentTab("share")), {
    requires: "share.read",
    when: isIssued,
    core: ["PublicShareLinks.views"],
  }),
];

const recordCommands: ReadonlyArray<CommandSpec> = [
  scoped(
    "contact.open",
    "contact",
    navigate(onContact((slug, id) => ({ _tag: "Contact", ws: slug, id, mode: "view" }))),
    {
      subject: "contact",
      requires: "contact.read",
      core: ["Contacts.get"],
    },
  ),
  scoped(
    "contact.edit",
    "contact",
    editor(onContact((slug, id) => ({ _tag: "Contact", ws: slug, id, mode: "edit" }))),
    {
      subject: "contact",
      requires: "contact.write",
      mutates: true,
      contextRoutes: ["Contact"],
      core: ["Contacts.save"],
    },
  ),
  scoped("contact.archive", "contact", run("destructive"), {
    subject: "contact",
    requires: "contact.write",
    online: true,
    mutates: true,
    when: notArchived,
    contextRoutes: ["Contact"],
    core: ["Contacts.archive"],
  }),
  scoped(
    "contact.newInvoice",
    "contact",
    editor(
      onContact((slug, id) => ({
        _tag: "DocumentNew",
        ws: slug,
        kind: "invoice",
        from: { _tag: "Contact", id },
      })),
    ),
    { subject: "contact", requires: "document.draft", mutates: true, contextRoutes: ["Contact"] },
  ),
  scoped(
    "contact.documents",
    "contact",
    navigate(onContact((slug, id) => ({ _tag: "Documents", ws: slug, query: { contact: id } }))),
    { subject: "contact", requires: "document.read", contextRoutes: ["Contact"] },
  ),
  scoped("contact.refresh", "contact", run(), {
    subject: "contact",
    requires: "contact.write",
    online: true,
    mutates: true,
    contextRoutes: ["Contact"],
    core: ["AddressBooks.refresh"],
  }),
  scoped(
    "expense.open",
    "expense",
    navigate(onExpense((slug, id) => ({ _tag: "Expense", ws: slug, id, mode: "view" }))),
    {
      subject: "expense",
      requires: "expense.read",
      core: ["Expenses.get", "Expenses.attachment"],
    },
  ),
  scoped(
    "expense.edit",
    "expense",
    editor(onExpense((slug, id) => ({ _tag: "Expense", ws: slug, id, mode: "edit" }))),
    {
      subject: "expense",
      requires: "expense.write",
      online: true,
      mutates: true,
      contextRoutes: ["Expense"],
      core: ["Expenses.edit", "Expenses.attach", "Expenses.detach"],
    },
  ),
  scoped("expense.remove", "expense", run("destructive"), {
    subject: "expense",
    requires: "expense.write",
    online: true,
    mutates: true,
    contextRoutes: ["Expense"],
    core: ["Expenses.remove"],
  }),
  scoped("priceListItem.open", "priceList", navigate(onPriceListItem), {
    subject: "priceListItem",
    requires: "priceList.read",
  }),
  scoped("priceListItem.archive", "priceList", run("destructive"), {
    subject: "priceListItem",
    requires: "priceList.write",
    online: true,
    mutates: true,
    when: notArchived,
    core: ["PriceList.archive"],
  }),
];

const onTpl = (id: CommandId, execution: Execution, extra: Extra): CommandSpec =>
  scoped(id, "template", execution, { subject: "template", contextRoutes: ["Template"], ...extra });

const templateCommands: ReadonlyArray<CommandSpec> = [
  onTpl("template.edit", editor(templateTab("template")), {
    requires: "template.write",
    online: true,
    mutates: true,
    core: ["Templates.save"],
  }),
  onTpl("template.schedule", editor(templateTab("schedule")), {
    requires: "schedule.write",
    online: true,
    mutates: true,
    core: ["Templates.schedule"],
  }),
  onTpl("template.resume", run("default"), {
    requires: "schedule.write",
    online: true,
    mutates: true,
    core: ["Templates.resume"],
  }),
  onTpl("template.use", run(), {
    requires: "document.draft",
    online: true,
    mutates: true,
    core: ["Templates.use"],
  }),
  onTpl("template.runs", navigate(templateTab("runs")), {
    requires: "template.read",
    core: ["Templates.runs"],
  }),
  onTpl("template.archive", run("destructive"), {
    requires: "template.write",
    online: true,
    mutates: true,
    core: ["Templates.archive"],
  }),
];

/** Every command, in display order within its group. */
export const COMMANDS: ReadonlyArray<CommandSpec> = [
  ...publicPages,
  ...preferences,
  ...accountCommands,
  ...workspacePages,
  ...settingsPages,
  ...createCommands,
  ...documentCommands,
  ...recordCommands,
  ...templateCommands,
];

const byId: ReadonlyMap<CommandId, CommandSpec> = new Map(
  Arr.map(COMMANDS, (spec) => [spec.id, spec] as const),
);

/** The spec of a command id (every id has one; the parity test proves it). */
export const commandSpec = (id: CommandId): Option.Option<CommandSpec> =>
  Option.fromNullishOr(byId.get(id));
