/**
 * The Route model shared by Web (base "/") and the PWA / Expo Router (base "/app/"),
 * ui-port-contracts 2.10. Query state lives in the route so links and back navigation restore it.
 * `Routes.toPath(Routes.fromPath(p)) == p` holds for every canonical path.
 *
 * The spec leaves the list-query, report, settings and dialog vocabularies unnamed; they are
 * defined here from screens 09-21 and can move to `@kvitbit/api-contract` unchanged.
 */

import type { DocPageId } from "@kvitbit/api-contract";
import {
  AttachmentId,
  BankAccountId,
  BankMovementDirection,
  BankMovementId,
  BankMovementStatus,
  ContactId,
  DocumentId,
  DocumentKind,
  DocumentSettlement,
  DocumentStatus,
  ExpenseId,
  IsoDate,
  ReportKind,
  ShareToken,
  TemplateId,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const INTEGER_PARAM = /^-?\d+$/;
const URL_AUTHORITY_END = /[/?#]|$/;

// --- Vocabularies --------------------------------------------------------------------------------

/** The filters of the domain `DocumentQuery` (documents list, `GET ws/documents`). */
export const DocumentListQuery = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(DocumentStatus),
  kind: Schema.optionalKey(DocumentKind),
  settlement: Schema.optionalKey(DocumentSettlement),
  overdue: Schema.optionalKey(Schema.Boolean),
  contact: Schema.optionalKey(ContactId),
  from: Schema.optionalKey(IsoDate),
  to: Schema.optionalKey(IsoDate),
});
export type DocumentListQuery = typeof DocumentListQuery.Type;

export const ContactListQuery = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  role: Schema.optionalKey(Schema.Literals(["customer", "supplier"])),
  archived: Schema.optionalKey(Schema.Boolean),
});

export type ContactListQuery = typeof ContactListQuery.Type;

export const ExpenseListQuery = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
  incomplete: Schema.optionalKey(Schema.Boolean),
});

export type ExpenseListQuery = typeof ExpenseListQuery.Type;

export const BankMovementListQuery = Schema.Struct({
  status: Schema.optionalKey(BankMovementStatus),
  direction: Schema.optionalKey(BankMovementDirection),
  bankAccountId: Schema.optionalKey(BankAccountId),
  search: Schema.optionalKey(Schema.String),
});

export type BankMovementListQuery = typeof BankMovementListQuery.Type;

export const ReportTab = ReportKind;
export type ReportTab = typeof ReportTab.Type;

/** A report period: a year `2026`, a quarter `2026-Q4` or a month `2026-11`. */
export const Period = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^\d{4}(?:-Q[1-4]|-(?:0[1-9]|1[0-2]))?$/)),
);
export type Period = typeof Period.Type;

/** Settings sections of screens 19-21. */
export const SettingsSection = Schema.Literals([
  "issuingEntity",
  "taxRegime",
  "taxProfile",
  "bankAccounts",
  "branding",
  "numbering",
  "documentDefaults",
  "reminders",
  "team",
  "addressBooks",
  "apiKeys",
  "notifications",
  "connectedApps",
  "importData",
  "dangerZone",
  "about",
]);
export type SettingsSection = typeof SettingsSection.Type;

/** Dialogs a Document detail can open from a link (screens 11 and 13). */
export const DocumentDialog = Schema.Literals(["issue", "payment", "send", "cancel", "correct"]);
export type DocumentDialog = typeof DocumentDialog.Type;

export const ContactRef = Schema.TaggedStruct("Contact", { id: ContactId });
export const TemplateRef = Schema.TaggedStruct("Template", { id: TemplateId });
export const DuplicateRef = Schema.TaggedStruct("Duplicate", { id: DocumentId });
const PendingRef = Schema.TaggedStruct("Pending", {
  id: Schema.String.pipe(Schema.check(Schema.isUUID(7))),
});
export const EditorSource = Schema.Union([ContactRef, TemplateRef, DuplicateRef, PendingRef]);
export type EditorSource = typeof EditorSource.Type;

// --- Route ---------------------------------------------------------------------------------------

// Exhaustive over DocPageId: a doc page added to the registry fails typecheck here until listed.
const DOC_PAGE_IDS = {
  developers: "developers",
  api: "api",
  auth: "auth",
  mcp: "mcp",
  webhooks: "webhooks",
  cli: "cli",
  carddav: "carddav",
  webmcp: "webmcp",
} as const satisfies { readonly [Id in DocPageId]: Id };
const DocPageIdSchema = Schema.Literals(Rec.values(DOC_PAGE_IDS));

const opt = Schema.optionalKey;

export const Route = Schema.Union([
  // Public
  Schema.TaggedStruct("Landing", {}),
  // `/developers` (the hub) and `/docs/<page>`, one per `@kvitbit/api-contract` doc page.
  Schema.TaggedStruct("DeveloperDocs", { page: DocPageIdSchema }),
  Schema.TaggedStruct("About", {}),
  // `Contact` is the workspace contact record route.
  Schema.TaggedStruct("SiteContact", {}),
  Schema.TaggedStruct("Legal", { page: Schema.Literals(["terms", "privacy"]) }),
  Schema.TaggedStruct("SignUp", { invitation: opt(Schema.String) }),
  Schema.TaggedStruct("SignIn", { returnTo: opt(Schema.String) }),
  Schema.TaggedStruct("CheckEmail", { email: Schema.String }),
  Schema.TaggedStruct("AuthLink", {
    kind: Schema.Literals(["verify", "magic", "reset"]),
    token: Schema.String,
  }),
  Schema.TaggedStruct("ResetPassword", { token: opt(Schema.String) }),
  Schema.TaggedStruct("AndroidDownload", {}),
  Schema.TaggedStruct("Share", { token: ShareToken }),
  Schema.TaggedStruct("McpConsent", { consentId: opt(Schema.String) }),
  Schema.TaggedStruct("Invitation", {
    token: Schema.String,
    accept: opt(Schema.Literal("1")),
  }),
  Schema.TaggedStruct("Error", {
    kind: Schema.Literals(["not_found", "no_access", "server", "offline"]),
  }),
  // Account scope
  Schema.TaggedStruct("CliAuthorize", { token: opt(Schema.String) }),
  Schema.TaggedStruct("Onboarding", { step: opt(Schema.Int) }),
  Schema.TaggedStruct("Account", {
    tab: Schema.Literals([
      "profile",
      "appearance",
      "security",
      "sessions",
      "notifications",
      "danger",
    ]),
  }),
  // Workspace scope
  Schema.TaggedStruct("Dashboard", { ws: WorkspaceSlug }),
  Schema.TaggedStruct("Documents", { ws: WorkspaceSlug, query: DocumentListQuery }),
  Schema.TaggedStruct("DocumentNew", {
    ws: WorkspaceSlug,
    kind: Schema.Literals(["invoice", "proforma"]),
    from: opt(EditorSource),
  }),
  Schema.TaggedStruct("DocumentEdit", { ws: WorkspaceSlug, id: DocumentId }),
  Schema.TaggedStruct("Document", {
    ws: WorkspaceSlug,
    id: DocumentId,
    tab: Schema.Literals(["preview", "payments", "share", "history"]),
    dialog: opt(DocumentDialog),
  }),
  Schema.TaggedStruct("Templates", { ws: WorkspaceSlug }),
  Schema.TaggedStruct("TemplateNew", {
    ws: WorkspaceSlug,
    tab: Schema.Literals(["template", "schedule"]),
    from: opt(DocumentId), // new template prefilled from this document
  }),
  Schema.TaggedStruct("Template", {
    ws: WorkspaceSlug,
    id: TemplateId,
    tab: Schema.Literals(["template", "schedule", "runs"]),
  }),
  Schema.TaggedStruct("Expenses", { ws: WorkspaceSlug, query: ExpenseListQuery }),
  Schema.TaggedStruct("ExpenseCapture", { ws: WorkspaceSlug }),
  Schema.TaggedStruct("ExpenseNew", {
    ws: WorkspaceSlug,
    attachment: opt(AttachmentId),
    job: opt(Schema.String),
  }),
  Schema.TaggedStruct("Expense", {
    ws: WorkspaceSlug,
    id: ExpenseId,
    mode: Schema.Literals(["view", "edit"]),
    attachment: opt(AttachmentId),
    job: opt(Schema.String),
  }),
  Schema.TaggedStruct("BankMovements", { ws: WorkspaceSlug, query: BankMovementListQuery }),
  Schema.TaggedStruct("BankMovement", { ws: WorkspaceSlug, id: BankMovementId }),
  Schema.TaggedStruct("Contacts", { ws: WorkspaceSlug, query: ContactListQuery }),
  Schema.TaggedStruct("ContactNew", { ws: WorkspaceSlug }),
  Schema.TaggedStruct("Contact", {
    ws: WorkspaceSlug,
    id: ContactId,
    mode: Schema.Literals(["view", "edit"]),
  }),
  Schema.TaggedStruct("PriceList", { ws: WorkspaceSlug, text: opt(Schema.String) }),
  Schema.TaggedStruct("Reports", { ws: WorkspaceSlug, report: ReportTab, period: Period }),
  Schema.TaggedStruct("Settings", {
    ws: WorkspaceSlug,
    section: SettingsSection,
    serverId: opt(Schema.String),
  }),
  Schema.TaggedStruct("More", { ws: WorkspaceSlug }), // mobile navigation bar tab; web redirects to Settings
]);
export type Route = typeof Route.Type;
export type RouteTag = Route["_tag"];
export type RouteOf<T extends RouteTag> = Extract<Route, { readonly _tag: T }>;
export type WorkspaceRoute = Extract<Route, { readonly ws: WorkspaceSlug }>;

export type RouteBase = "/" | "/app/";

// --- Path codec ----------------------------------------------------------------------------------

/** camelCase or snake_case literal -> kebab-case path segment. */
const kebab = (value: string): string => {
  let segment = "";
  for (const character of value) {
    if (character >= "A" && character <= "Z") {
      segment += `-${Str.toLowerCase(character)}`;
    } else if (character === "_") {
      segment += "-";
    } else {
      segment += character;
    }
  }
  return segment;
};
const unkebab = (segment: string, values: ReadonlyArray<string>): string | undefined =>
  Option.getOrUndefined(Arr.findFirst(values, (v) => kebab(v) === segment));

const SETTINGS_SECTIONS = SettingsSection.literals;
const ERROR_KINDS = ["not_found", "no_access", "server", "offline"] as const;
const REPORT_KINDS = ReportKind.literals;

type Query = ReadonlyArray<readonly [string, string | undefined]>;

const enc = (value: string): string => encodeURIComponent(value);
const dec = (value: string): string | undefined =>
  Result.try(() => decodeURIComponent(Fn.pipe(value, Str.replace(/\+/g, " ")))).pipe(
    Result.getOrUndefined,
  );

const withQuery = (path: string, query: Query): string => {
  const parts = Arr.flatMap(query, ([k, v]) => (v === undefined ? [] : [`${k}=${enc(v)}`]));
  return parts.length === 0 ? path : `${path}?${Arr.join(parts, "&")}`;
};

const bool = (value: boolean | undefined): string | undefined =>
  value === undefined ? undefined : String(value);

const workspacePathOf = (r: WorkspaceRoute): string => {
  const w = `/w/${r.ws}`;
  switch (r._tag) {
    case "Dashboard":
      return w;
    case "Documents":
      return withQuery(`${w}/documents`, [
        ["text", r.query.text],
        ["status", r.query.status],
        ["kind", r.query.kind],
        ["settlement", r.query.settlement],
        ["overdue", bool(r.query.overdue)],
        ["contact", r.query.contact],
        ["from", r.query.from],
        ["to", r.query.to],
      ]);
    case "DocumentNew":
      return withQuery(`${w}/documents/new/${r.kind}`, sourceQuery(r.from));
    case "DocumentEdit":
      return `${w}/documents/${r.id}/edit`;
    case "Document":
      return withQuery(`${w}/documents/${r.id}`, [
        ["tab", r.tab === "preview" ? undefined : r.tab],
        ["dialog", r.dialog],
      ]);
    case "Templates":
      return `${w}/templates`;
    case "TemplateNew":
      return withQuery(`${w}/templates/new`, [
        ["tab", r.tab === "template" ? undefined : r.tab],
        ["from", r.from],
      ]);
    case "Template":
      return withQuery(`${w}/templates/${r.id}`, [
        ["tab", r.tab === "template" ? undefined : r.tab],
      ]);
    case "Expenses":
      return withQuery(`${w}/expenses`, [
        ["text", r.query.text],
        ["incomplete", bool(r.query.incomplete)],
      ]);
    case "ExpenseCapture":
      return `${w}/expenses/capture`;
    case "ExpenseNew":
      return withQuery(`${w}/expenses/new`, [
        ["attachment", r.attachment],
        ["job", r.job],
      ]);
    case "Expense":
      return withQuery(`${w}/expenses/${r.id}`, [
        ["mode", r.mode === "view" ? undefined : r.mode],
        ["attachment", r.attachment],
        ["job", r.job],
      ]);
    case "BankMovements":
      return withQuery(`${w}/bank-movements`, [
        ["status", r.query.status],
        ["direction", r.query.direction],
        ["bankAccountId", r.query.bankAccountId],
        ["search", r.query.search],
      ]);
    case "BankMovement":
      return `${w}/bank-movements/${r.id}`;
    case "Contacts":
      return withQuery(`${w}/contacts`, [
        ["text", r.query.text],
        ["role", r.query.role],
        ["archived", bool(r.query.archived)],
      ]);
    case "ContactNew":
      return `${w}/contacts/new`;
    case "Contact":
      return withQuery(`${w}/contacts/${r.id}`, [["mode", r.mode === "view" ? undefined : r.mode]]);
    case "PriceList":
      return withQuery(`${w}/price-list`, [["text", r.text]]);
    case "Reports":
      return withQuery(`${w}/reports/${kebab(r.report)}`, [["period", r.period]]);
    case "Settings":
      return withQuery(`${w}/settings/${kebab(r.section)}`, [["serverId", r.serverId]]);
    case "More":
      return `${w}/more`;
  }
};

/** Path below the base, starting with "/". */
const pathOf = (r: Route): string => {
  if ("ws" in r) return workspacePathOf(r);
  switch (r._tag) {
    case "Landing":
      return "/";
    case "DeveloperDocs":
      return r.page === "developers" ? "/developers" : `/docs/${r.page}`;
    case "About":
      return "/about";
    case "SiteContact":
      return "/contact";
    case "Legal":
      return `/legal/${r.page}`;
    case "SignUp":
      return withQuery("/sign-up", [["invitation", r.invitation]]);
    case "SignIn":
      return withQuery("/sign-in", [["returnTo", r.returnTo]]);
    case "CheckEmail":
      return withQuery("/check-email", [["email", r.email]]);
    case "AuthLink":
      return `/auth/${r.kind}/${enc(r.token)}`;
    case "ResetPassword":
      return withQuery("/reset-password", [["token", r.token]]);
    case "AndroidDownload":
      return "/android";
    // Published inbound URLs (http-mcp-contracts section 1): emails, share links and the OAuth
    // provider point here, so they are what Routes emits.
    case "Share":
      return `/i/${enc(r.token)}`;
    case "McpConsent":
      return withQuery("/oauth/consent", [["consent_id", r.consentId]]);
    case "Invitation":
      return withQuery(`/invite/${enc(r.token)}`, [["accept", r.accept]]);
    case "Error":
      return `/error/${kebab(r.kind)}`;
    case "CliAuthorize":
      return withQuery("/cli/authorize", [["token", r.token]]);
    case "Onboarding":
      return withQuery("/onboarding", [["step", r.step?.toString()]]);
    case "Account":
      return `/account/${r.tab}`;
  }
};

const sourceKeys = {
  Contact: "contact",
  Template: "template",
  Duplicate: "duplicate",
  Pending: "pending",
} as const;
const sourceQuery = (from: EditorSource | undefined): Query =>
  from === undefined ? [] : [[sourceKeys[from._tag], from.id]];

const parseQuery = (search: string): Map<string, string> | undefined => {
  const out = new Map<string, string>();
  if (search === "") return out;
  for (const part of Str.split(search, "&")) {
    if (part === "") continue;
    const eq = Option.getOrElse(Fn.pipe(part, Str.indexOf("=")), () => -1);
    const key = dec(eq < 0 ? part : Fn.pipe(part, Str.slice(0, eq)));
    const value = dec(eq < 0 ? "" : Fn.pipe(part, Str.slice(eq + 1)));
    if (key === undefined || value === undefined) return undefined;
    out.set(key, value);
  }
  return out;
};

/** Copies the present query keys onto `target` (absent keys stay absent). */
const pick = (q: Map<string, string>, keys: ReadonlyArray<string>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = q.get(key);
    if (value !== undefined) out[key] = value;
  }
  return out;
};

const parseBool = (value: string | undefined): boolean | string | undefined => {
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
};

const parseIntParam = (value: string | undefined): number | string | undefined =>
  value !== undefined && INTEGER_PARAM.test(value) ? Number(value) : value;

const queryValue = (query: Map<string, string>, key: string): string | undefined => {
  const value = query.get(key);
  return value === "" ? undefined : value;
};

const withDefined = <A>(record: Record<string, A | undefined>): Record<string, A> =>
  Rec.filter(record, Predicate.isNotUndefined);

/** Builds a candidate for the Route schema to validate (ids, slugs and literals). */
const rawRoute = (segments: ReadonlyArray<string>, query: Map<string, string>): unknown => {
  if (segments[0] === "w") return workspaceRoute(segments, query);
  const [section, value, token] = segments;
  switch (segments.length) {
    case 0:
      return { _tag: "Landing" };
    case 1:
      return oneSegmentRoute(section, query);
    case 2:
      return twoSegmentRoute(section, value, query);
    case 3:
      return section === "auth" ? { _tag: "AuthLink", kind: value, token } : undefined;
    default:
      return undefined;
  }
};

/** One-segment public pages without parameters. `/privacy` is a short alias of /legal/privacy. */
const FIXED_PAGES: Readonly<Record<string, Route>> = {
  android: { _tag: "AndroidDownload" },
  developers: { _tag: "DeveloperDocs", page: "developers" },
  about: { _tag: "About" },
  contact: { _tag: "SiteContact" },
  privacy: { _tag: "Legal", page: "privacy" },
};

const oneSegmentRoute = (section: string | undefined, query: Map<string, string>): unknown => {
  switch (section) {
    case "sign-up":
      return { _tag: "SignUp", ...pick(query, ["invitation"]) };
    case "sign-in":
      return { _tag: "SignIn", ...pick(query, ["returnTo"]) };
    case "check-email":
      return { _tag: "CheckEmail", ...pick(query, ["email"]) };
    case "reset-password":
      return { _tag: "ResetPassword", ...pick(query, ["token"]) };
    case "onboarding":
      return withDefined({ _tag: "Onboarding", step: parseIntParam(query.get("step")) });
    default:
      return section === undefined
        ? undefined
        : Option.getOrUndefined(Rec.get(FIXED_PAGES, section));
  }
};

const twoSegmentRoute = (
  section: string | undefined,
  value: string | undefined,
  query: Map<string, string>,
): unknown => {
  switch (section) {
    case "docs":
      // The hub lives at `/developers`; `/docs/developers` is not a second path for it.
      return value === "developers" ? undefined : { _tag: "DeveloperDocs", page: value };
    case "legal":
      return { _tag: "Legal", page: value };
    case "i":
    // Mobile App Links use /s/* (DeepLinks port).
    case "s":
      return { _tag: "Share", token: value };
    case "oauth":
      return value === "consent"
        ? withDefined({ _tag: "McpConsent", consentId: queryValue(query, "consent_id") })
        : undefined;
    case "cli":
      return value === "authorize"
        ? withDefined({ _tag: "CliAuthorize", token: queryValue(query, "token") })
        : undefined;
    case "consent":
      // Expo Router also accepts /consent/[consentId] (ui-port-contracts 2.10).
      return { _tag: "McpConsent", consentId: value };
    case "invite":
      return query.get("accept") === "1"
        ? { _tag: "Invitation", token: value, accept: "1" }
        : { _tag: "Invitation", token: value };
    case "error":
      return { _tag: "Error", kind: unkebab(value ?? "", ERROR_KINDS) };
    case "account":
      return { _tag: "Account", tab: value };
    default:
      return undefined;
  }
};

const workspaceRoute = (segments: ReadonlyArray<string>, query: Map<string, string>): unknown => {
  const [, ws, section, id, suffix] = segments;
  if (ws === undefined || segments.length > 5) return undefined;
  if (section === undefined) return { _tag: "Dashboard", ws };
  if (section === "documents") return documentRoute(ws, query, id, suffix);
  if (suffix !== undefined) return undefined;
  return id === undefined
    ? workspaceList(ws, section, query)
    : workspaceDetail(ws, section, id, query);
};

const workspaceList = (ws: string, section: string, query: Map<string, string>): unknown => {
  switch (section) {
    case "account":
      return Schema.is(WorkspaceSlug)(ws)
        ? { _tag: "Account", tab: query.get("tab") ?? "profile" }
        : undefined;
    case "templates":
      return { _tag: "Templates", ws };
    case "expenses":
      return {
        _tag: "Expenses",
        ws,
        query: withDefined({
          ...pick(query, ["text"]),
          incomplete: parseBool(query.get("incomplete")),
        }),
      };
    case "bank-movements":
      return {
        _tag: "BankMovements",
        ws,
        query: pick(query, ["status", "direction", "bankAccountId", "search"]),
      };
    case "contacts":
      return {
        _tag: "Contacts",
        ws,
        query: withDefined({
          ...pick(query, ["text", "role"]),
          archived: parseBool(query.get("archived")),
        }),
      };
    case "price-list":
      return { _tag: "PriceList", ws, ...pick(query, ["text"]) };
    case "more":
      return { _tag: "More", ws };
    default:
      return undefined;
  }
};

const workspaceDetail = (
  ws: string,
  section: string,
  id: string,
  query: Map<string, string>,
): unknown => {
  switch (section) {
    case "account":
      return Schema.is(WorkspaceSlug)(ws) ? { _tag: "Account", tab: id } : undefined;
    case "templates":
      return id === "new"
        ? withDefined({
            _tag: "TemplateNew",
            ws,
            tab: query.get("tab") ?? "template",
            from: query.get("from"),
          })
        : {
            _tag: "Template",
            ws,
            id,
            tab: query.get("tab") ?? "template",
          };
    case "expenses":
      if (id === "capture") return { _tag: "ExpenseCapture", ws };
      if (id === "new") return { _tag: "ExpenseNew", ws, ...pick(query, ["attachment", "job"]) };
      return {
        _tag: "Expense",
        ws,
        id,
        mode: query.get("mode") ?? "view",
        ...pick(query, ["attachment", "job"]),
      };
    case "bank-movements":
      return { _tag: "BankMovement", ws, id };
    case "contacts":
      return id === "new"
        ? { _tag: "ContactNew", ws }
        : { _tag: "Contact", ws, id, mode: query.get("mode") ?? "view" };
    case "reports":
      return { _tag: "Reports", ws, report: unkebab(id, REPORT_KINDS), ...pick(query, ["period"]) };
    case "settings":
      // Accept the reported camel-case deep link while generating canonical kebab-case URLs.
      return withDefined({
        _tag: "Settings",
        ws,
        section: id === "dangerZone" ? id : unkebab(id, SETTINGS_SECTIONS),
        serverId: queryValue(query, "serverId"),
      });
    default:
      return undefined;
  }
};

const documentRoute = (
  ws: string,
  query: Map<string, string>,
  id: string | undefined,
  suffix: string | undefined,
): unknown => {
  if (id === undefined) {
    return {
      _tag: "Documents",
      ws,
      query: withDefined({
        ...pick(query, ["text", "status", "kind", "settlement", "contact", "from", "to"]),
        overdue: parseBool(query.get("overdue")),
      }),
    };
  }
  if (suffix === undefined) {
    return {
      _tag: "Document",
      ws,
      id,
      tab: query.get("tab") ?? "preview",
      ...pick(query, ["dialog"]),
    };
  }
  if (id === "new")
    return withDefined({ _tag: "DocumentNew", ws, kind: suffix, from: documentSource(query) });
  return suffix === "edit" ? { _tag: "DocumentEdit", ws, id } : undefined;
};

const documentSource = (query: Map<string, string>) => {
  if (query.has("pending")) return { _tag: "Pending", id: query.get("pending") };
  if (query.has("contact")) return { _tag: "Contact", id: query.get("contact") };
  if (query.has("template")) return { _tag: "Template", id: query.get("template") };
  if (query.has("duplicate")) return { _tag: "Duplicate", id: query.get("duplicate") };
};

const decodeRoute = Schema.decodeUnknownOption(Route);

const PUBLIC_TAGS: ReadonlySet<RouteTag> = new Set<RouteTag>([
  "Landing",
  "DeveloperDocs",
  "About",
  "SiteContact",
  "Legal",
  "SignUp",
  "SignIn",
  "CheckEmail",
  "AuthLink",
  "ResetPassword",
  "AndroidDownload",
  "Share",
  "McpConsent",
  "Invitation",
  "Error",
]);

/** Routes an App Link may open directly (magic and auth links, invitations, share links). */
const DEEP_LINK_TAGS: ReadonlySet<RouteTag> = new Set<RouteTag>([
  "AuthLink",
  "Invitation",
  "Share",
]);

const fromPath = (path: string, base: RouteBase): Option.Option<Route> => {
  const { pathname, search } = splitPath(path);
  const relative = pathBelowBase(pathname, base);
  if (relative === undefined) return Option.none();
  const segments = decodeSegments(relative);
  if (segments === undefined) return Option.none();
  const query = parseQuery(search);
  if (query === undefined) return Option.none();
  const candidate = rawRoute(segments, query);
  return candidate === undefined ? Option.none() : decodeRoute(candidate);
};

const splitPath = (path: string): { pathname: string; search: string } => {
  const hash = Fn.pipe(path, Str.indexOf("#"));
  const noHash = Option.isNone(hash) ? path : Fn.pipe(path, Str.slice(0, hash.value));
  const queryStart = Fn.pipe(noHash, Str.indexOf("?"));
  return Option.isNone(queryStart)
    ? { pathname: noHash, search: "" }
    : {
        pathname: Fn.pipe(noHash, Str.slice(0, queryStart.value)),
        search: Fn.pipe(noHash, Str.slice(queryStart.value + 1)),
      };
};

const pathBelowBase = (pathname: string, base: RouteBase): string | undefined => {
  if (base === "/") return Fn.pipe(pathname, Str.startsWith("/")) ? pathname : undefined;
  if (pathname === "/app") return "/";
  return Fn.pipe(pathname, Str.startsWith("/app/"))
    ? Fn.pipe(pathname, Str.slice("/app".length))
    : undefined;
};

const decodeSegments = (path: string): ReadonlyArray<string> | undefined => {
  const segments: Array<string> = [];
  for (const segment of Str.split(path, "/")) {
    if (segment === "") continue;
    const decoded = dec(segment);
    if (decoded === undefined) return undefined;
    segments.push(decoded);
  }
  return segments;
};

const fromDeepLink = (url: string): Option.Option<Route> => {
  const scheme = Option.getOrElse(Fn.pipe(url, Str.indexOf("://")), () => -1);
  if (scheme < 0) return Option.none();
  const protocol = Str.toLowerCase(Fn.pipe(url, Str.slice(0, scheme)));
  const afterScheme = Fn.pipe(url, Str.slice(scheme + 3));
  // https://host/path keeps the path; kvitbit://path treats the host part as the first segment.
  const path =
    protocol === "http" || protocol === "https"
      ? Fn.pipe(
          afterScheme,
          Str.slice(Option.getOrElse(Str.search(afterScheme, URL_AUTHORITY_END), () => -1)),
        )
      : `/${afterScheme}`;
  const normalized = path === "" || Fn.pipe(path, Str.startsWith("?")) ? `/${path}` : path;
  const route = Option.orElse(fromPath(normalized, "/"), () => fromPath(normalized, "/app/"));
  return Option.filter(route, (r) => DEEP_LINK_TAGS.has(r._tag));
};

const ANALYTICS_TEMPLATES = {
  Landing: () => "/",
  DeveloperDocs: (r: RouteOf<"DeveloperDocs">) =>
    r.page === "developers" ? "/developers" : `/docs/${r.page}`,
  About: () => "/about",
  SiteContact: () => "/contact",
  Legal: (r: RouteOf<"Legal">) => `/legal/${r.page}`,
  SignUp: () => "/sign-up",
  SignIn: () => "/sign-in",
  CheckEmail: () => "/check-email",
  AuthLink: (r: RouteOf<"AuthLink">) => `/auth/${r.kind}/:token`,
  ResetPassword: () => "/reset-password",
  AndroidDownload: () => "/android",
  Share: () => "/i/:token",
  McpConsent: () => "/oauth/consent",
  Invitation: () => "/invite/:token",
  Error: (r: RouteOf<"Error">) => `/error/${kebab(r.kind)}`,
  CliAuthorize: () => "/cli/authorize",
  Onboarding: () => "/onboarding",
  Account: (r: RouteOf<"Account">) => `/account/${r.tab}`,
  Dashboard: () => "/w/:ws",
  Documents: () => "/w/:ws/documents",
  DocumentNew: (r: RouteOf<"DocumentNew">) => `/w/:ws/documents/new/${r.kind}`,
  DocumentEdit: () => "/w/:ws/documents/:id/edit",
  Document: () => "/w/:ws/documents/:id",
  Templates: () => "/w/:ws/templates",
  TemplateNew: () => "/w/:ws/templates/new",
  Template: () => "/w/:ws/templates/:id",
  Expenses: () => "/w/:ws/expenses",
  ExpenseCapture: () => "/w/:ws/expenses/capture",
  ExpenseNew: () => "/w/:ws/expenses/new",
  Expense: () => "/w/:ws/expenses/:id",
  BankMovements: () => "/w/:ws/bank-movements",
  BankMovement: () => "/w/:ws/bank-movements/:id",
  Contacts: () => "/w/:ws/contacts",
  ContactNew: () => "/w/:ws/contacts/new",
  Contact: () => "/w/:ws/contacts/:id",
  PriceList: () => "/w/:ws/price-list",
  Reports: (r: RouteOf<"Reports">) => `/w/:ws/reports/${kebab(r.report)}`,
  Settings: (r: RouteOf<"Settings">) => `/w/:ws/settings/${kebab(r.section)}`,
  More: () => "/w/:ws/more",
} satisfies { readonly [K in RouteTag]: (route: RouteOf<K>) => string };

/** Parameterized analytics path template, exhaustive over every Route variant and free of PII. */
const analyticsTemplate = (route: Route): string => Match.valueTags(route, ANALYTICS_TEMPLATES);

const ANALYTICS_TEMPLATE_SET: ReadonlySet<string> = new Set([
  "/",
  "/developers",
  ...Arr.filterMap(Rec.values(DOC_PAGE_IDS), (page) =>
    page === "developers" ? Result.failVoid : Result.succeed(`/docs/${page}`),
  ),
  "/about",
  "/contact",
  "/legal/terms",
  "/legal/privacy",
  "/sign-up",
  "/sign-in",
  "/check-email",
  "/auth/verify/:token",
  "/auth/magic/:token",
  "/auth/reset/:token",
  "/reset-password",
  "/android",
  "/i/:token",
  "/oauth/consent",
  "/invite/:token",
  ...Arr.map(ERROR_KINDS, (kind) => `/error/${kebab(kind)}`),
  "/cli/authorize",
  "/onboarding",
  "/account/profile",
  "/account/appearance",
  "/account/security",
  "/account/sessions",
  "/account/notifications",
  "/account/danger",
  "/w/:ws",
  "/w/:ws/documents",
  "/w/:ws/documents/new/invoice",
  "/w/:ws/documents/new/proforma",
  "/w/:ws/documents/:id/edit",
  "/w/:ws/documents/:id",
  "/w/:ws/templates",
  "/w/:ws/templates/new",
  "/w/:ws/templates/:id",
  "/w/:ws/expenses",
  "/w/:ws/expenses/capture",
  "/w/:ws/expenses/new",
  "/w/:ws/expenses/:id",
  "/w/:ws/bank-movements",
  "/w/:ws/bank-movements/:id",
  "/w/:ws/contacts",
  "/w/:ws/contacts/new",
  "/w/:ws/contacts/:id",
  "/w/:ws/price-list",
  ...Arr.map(REPORT_KINDS, (report) => `/w/:ws/reports/${kebab(report)}`),
  ...Arr.map(SETTINGS_SECTIONS, (section) => `/w/:ws/settings/${kebab(section)}`),
  "/w/:ws/more",
]);

/** Whether `path` is already one of the canonical templates produced by `analyticsTemplate`. */
const isAnalyticsTemplate = (path: string): boolean => ANALYTICS_TEMPLATE_SET.has(path);

export const Routes = {
  /** "/w/acme/documents/0193…?tab=payments"; defaults (tab preview, mode view) are omitted. */
  toPath: (r: Route, base: RouteBase): string => {
    const path = pathOf(r);
    return base === "/" ? path : `/app${path === "/" ? "/" : path}`;
  },
  /** None for an unknown path, a malformed id or slug, or a path outside `base`. */
  fromPath,
  /**
   * App Links (https or the app scheme): magic and auth links, invitations and share links only.
   * Anything else opens the app without a target (None).
   */
  fromDeepLink,
  analyticsTemplate,
  isAnalyticsTemplate,
  requires: (r: Route): "public" | "account" | "workspace" => {
    if ((r._tag === "CliAuthorize" && r.token === undefined) || PUBLIC_TAGS.has(r._tag)) {
      return "public";
    }
    return "ws" in r ? "workspace" : "account";
  },
};

// --- Navigation ----------------------------------------------------------------------------------

export type NavSection =
  | "dashboard"
  | "documents"
  | "templates"
  | "expenses"
  | "bankMovements"
  | "contacts"
  | "priceList"
  | "reports"
  | "settings"
  | "more";

/** The section a route belongs to; None outside the Workspace scope. */
const sectionOf = (r: Route): Option.Option<NavSection> => {
  switch (r._tag) {
    case "Dashboard":
      return Option.some("dashboard");
    case "Documents":
    case "DocumentNew":
    case "DocumentEdit":
    case "Document":
      return Option.some("documents");
    case "Templates":
    case "TemplateNew":
    case "Template":
      return Option.some("templates");
    case "Expenses":
    case "ExpenseCapture":
    case "ExpenseNew":
    case "Expense":
      return Option.some("expenses");
    case "BankMovements":
    case "BankMovement":
      return Option.some("bankMovements");
    case "Contacts":
    case "ContactNew":
    case "Contact":
      return Option.some("contacts");
    case "PriceList":
      return Option.some("priceList");
    case "Reports":
      return Option.some("reports");
    case "Settings":
      return Option.some("settings");
    case "More":
      return Option.some("more");
    default:
      return Option.none();
  }
};

/** Web navigation rail / drawer, in order. */
export const WEB_NAV: ReadonlyArray<NavSection> = [
  "dashboard",
  "documents",
  "templates",
  "expenses",
  "bankMovements",
  "contacts",
  "priceList",
  "reports",
  "settings",
];

/** Mobile navigation dock (screen 06): Home, Documents, Expenses, More. Contacts lives under More. */
export const MOBILE_NAV: ReadonlyArray<NavSection> = ["dashboard", "documents", "expenses", "more"];

/** Text key of a section's navigation label. */
export const navLabelKey = (section: NavSection): `shell.nav.${NavSection}` =>
  `shell.nav.${section}`;

/** The highlighted navigation item: sections without their own mobile tab live under More. */
export const activeSection: {
  (platform: "web" | "mobile"): (r: Route) => Option.Option<NavSection>;
  (r: Route, platform: "web" | "mobile"): Option.Option<NavSection>;
} = Fn.dual(
  2,
  (r: Route, platform: "web" | "mobile"): Option.Option<NavSection> =>
    Option.map(sectionOf(r), (section) => {
      if (platform === "mobile") return MOBILE_NAV.includes(section) ? section : "more";
      return section === "more" ? "settings" : section;
    }),
);

const DEFAULT_SETTINGS: SettingsSection = "issuingEntity";

/** The entry route of a section in a Workspace. `current` keeps report and settings context. */
export const sectionRoute: {
  (slug: WorkspaceSlug, current?: Route): (section: NavSection) => Option.Option<WorkspaceRoute>;
  (section: NavSection, slug: WorkspaceSlug, current?: Route): Option.Option<WorkspaceRoute>;
} = Fn.dual(
  (args) => Predicate.isString(args[1]),
  (section: NavSection, slug: WorkspaceSlug, current?: Route): Option.Option<WorkspaceRoute> => {
    switch (section) {
      case "dashboard":
        return Option.some({ _tag: "Dashboard", ws: slug });
      case "documents":
        return Option.some({ _tag: "Documents", ws: slug, query: {} });
      case "templates":
        return Option.some({ _tag: "Templates", ws: slug });
      case "expenses":
        return Option.some({ _tag: "Expenses", ws: slug, query: {} });
      case "bankMovements":
        return Option.some({ _tag: "BankMovements", ws: slug, query: {} });
      case "contacts":
        return Option.some({ _tag: "Contacts", ws: slug, query: {} });
      case "priceList":
        return Option.some({ _tag: "PriceList", ws: slug });
      case "reports":
        return current?._tag === "Reports" ? Option.some({ ...current, ws: slug }) : Option.none(); // a period is required; callers pick one
      case "settings":
        return Option.some({
          _tag: "Settings",
          ws: slug,
          section: current?._tag === "Settings" ? current.section : DEFAULT_SETTINGS,
        });
      case "more":
        return Option.some({ _tag: "More", ws: slug });
    }
  },
);

/**
 * Workspace switch (screen 06): the same section in the new Workspace when it exists (Documents
 * stays Documents, ids and filters are dropped), else its Dashboard. Non-Workspace routes go to
 * the new Workspace's Dashboard.
 */
export const switchWorkspace: {
  (slug: WorkspaceSlug): (r: Route) => WorkspaceRoute;
  (r: Route, slug: WorkspaceSlug): WorkspaceRoute;
} = Fn.dual(
  2,
  (r: Route, slug: WorkspaceSlug): WorkspaceRoute =>
    sectionOf(r).pipe(
      Option.flatMap((section) => sectionRoute(section, slug, r)),
      Option.getOrElse((): WorkspaceRoute => ({ _tag: "Dashboard", ws: slug })),
    ),
);

// --- Keyboard shortcuts (web) ---------------------------------------------------------------------

export type ShortcutAction = "openWorkspaceSwitcher";

interface Shortcut {
  /** Ctrl on Windows/Linux, Cmd on macOS. */
  readonly mod: boolean;
  readonly shift: boolean;
  readonly key: string;
  readonly action: ShortcutAction;
}

/** Spec 8.6 and user-flows 2.3 name one shortcut: Ctrl/Cmd+K opens the Workspace switcher. */
const SHORTCUTS: ReadonlyArray<Shortcut> = [
  { mod: true, shift: false, key: "k", action: "openWorkspaceSwitcher" },
];

export interface KeyChord {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

/** Matches a key event against `SHORTCUTS`; `mac` picks Cmd instead of Ctrl as the modifier. */
export const matchShortcut: {
  (mac: boolean): (chord: KeyChord) => Option.Option<ShortcutAction>;
  (chord: KeyChord, mac: boolean): Option.Option<ShortcutAction>;
} = Fn.dual(2, (chord: KeyChord, mac: boolean): Option.Option<ShortcutAction> => {
  const mod = mac ? chord.metaKey && !chord.ctrlKey : chord.ctrlKey && !chord.metaKey;
  const found = Option.getOrUndefined(
    Arr.findFirst(
      SHORTCUTS,
      (s) =>
        s.key === Str.toLowerCase(chord.key) &&
        s.mod === mod &&
        s.shift === chord.shiftKey &&
        !chord.altKey,
    ),
  );
  return Option.fromNullishOr(found?.action);
});
