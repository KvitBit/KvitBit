import * as Record from "effect/Record";
import type * as Schema from "effect/Schema";
import {
  CreateDraftArgs,
  DocumentIdArgs,
  GetReportArgs,
  ListContactsArgs,
  ListDocumentsArgs,
  ListExpensesArgs,
  LookupAresArgs,
  NoArgs,
} from "./mcp";

/** Cached reads answer from the browser's local store when offline (ADR-0014). */
const OFFLINE_CACHE_NOTE =
  "Offline, the answer comes from this browser's cache as { servedFrom: 'offline-cache', data }.";

/** `public` tools register on every page; `workspace` tools after sign-in with a workspace selected. */
export type WebMcpVisibility = "public" | "workspace";

export interface WebMcpTool {
  readonly name: string;
  readonly title: string;
  /** The exact description the browser registers. */
  readonly description: string;
  readonly visibility: WebMcpVisibility;
  readonly readOnly: boolean;
  /** Absent for `kvitbit_navigate`, whose path enum the web app builds from the page lists. */
  readonly input?: Schema.Top;
}

/** Remote MCP draft arguments without `kind`: the browser tool only drafts invoices. */
export const WebMcpDraftArgs = CreateDraftArgs.mapFields(({ kind: _kind, ...fields }) => fields);

/** Public pages outside the developer docs that `kvitbit_navigate` may open. */
export const WEBMCP_SITE_PAGES = [
  { path: "/", title: "Home" },
  { path: "/android", title: "Android app" },
  { path: "/legal/privacy", title: "Privacy policy" },
  { path: "/legal/terms", title: "Terms of service" },
] as const;

/** Every WebMCP tool the web app registers, keyed by name, in registration order. */
export const WEBMCP_TOOLS = {
  kvitbit_get_site_info: {
    name: "kvitbit_get_site_info",
    title: "Site info",
    description: "Get Kvitbit's product overview and integration links.",
    visibility: "public",
    readOnly: true,
    input: NoArgs,
  },
  kvitbit_get_page_context: {
    name: "kvitbit_get_page_context",
    title: "Page context",
    description: "Get the current page type and language.",
    visibility: "public",
    readOnly: true,
    input: NoArgs,
  },
  kvitbit_navigate: {
    name: "kvitbit_navigate",
    title: "Navigate",
    description: "Open a public Kvitbit page.",
    visibility: "public",
    readOnly: false,
  },
  kvitbit_list_mcp_capabilities: {
    name: "kvitbit_list_mcp_capabilities",
    title: "Remote MCP capabilities",
    description: "List remote MCP tools and resources.",
    visibility: "public",
    readOnly: true,
    input: NoArgs,
  },
  kvitbit_list_workspaces: {
    name: "kvitbit_list_workspaces",
    title: "List workspaces",
    description: "List workspaces available to the signed-in user.",
    visibility: "workspace",
    readOnly: true,
    input: NoArgs,
  },
  kvitbit_get_workspace: {
    name: "kvitbit_get_workspace",
    title: "Get workspace",
    description: "Get the active workspace.",
    visibility: "workspace",
    readOnly: true,
    input: NoArgs,
  },
  kvitbit_list_documents: {
    name: "kvitbit_list_documents",
    title: "List documents",
    description: `List documents in the active workspace. ${OFFLINE_CACHE_NOTE}`,
    visibility: "workspace",
    readOnly: true,
    input: ListDocumentsArgs,
  },
  kvitbit_get_document: {
    name: "kvitbit_get_document",
    title: "Get document",
    description: `Get a document in the active workspace. ${OFFLINE_CACHE_NOTE}`,
    visibility: "workspace",
    readOnly: true,
    input: DocumentIdArgs,
  },
  kvitbit_list_contacts: {
    name: "kvitbit_list_contacts",
    title: "Search contacts",
    description: `Search contacts in the active workspace. ${OFFLINE_CACHE_NOTE}`,
    visibility: "workspace",
    readOnly: true,
    input: ListContactsArgs,
  },
  kvitbit_lookup_ares: {
    name: "kvitbit_lookup_ares",
    title: "ARES lookup",
    description: "Look up a Czech business by its IČO.",
    visibility: "workspace",
    readOnly: true,
    input: LookupAresArgs,
  },
  kvitbit_list_expenses: {
    name: "kvitbit_list_expenses",
    title: "List expenses",
    description: `List expenses in the active workspace. ${OFFLINE_CACHE_NOTE}`,
    visibility: "workspace",
    readOnly: true,
    input: ListExpensesArgs,
  },
  kvitbit_get_report: {
    name: "kvitbit_get_report",
    title: "Run report",
    description: "Run a report for a date range in the active workspace.",
    visibility: "workspace",
    readOnly: true,
    input: GetReportArgs,
  },
  kvitbit_create_invoice_draft: {
    name: "kvitbit_create_invoice_draft",
    title: "Create invoice draft",
    description:
      "Save an unissued invoice draft and open its editor for review. Offline, the draft is " +
      "queued instead: the result is { queued: true, intentId, kind, editorOpened: false } and " +
      "the draft is saved once the browser is back online.",
    visibility: "workspace",
    readOnly: false,
    input: WebMcpDraftArgs,
  },
} as const satisfies Record.ReadonlyRecord<string, WebMcpTool>;

/** {@link WEBMCP_TOOLS} as a list in registration order, for docs and `llms.txt`. */
export const webMcpTools: ReadonlyArray<WebMcpTool> = Record.values(WEBMCP_TOOLS);
