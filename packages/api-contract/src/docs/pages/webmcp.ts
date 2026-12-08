import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import { MCP_PATH, toolJsonSchema } from "../../mcp";
import {
  WEBMCP_SITE_PAGES,
  WEBMCP_TOOLS,
  type WebMcpTool,
  type WebMcpVisibility,
  webMcpTools,
} from "../../webmcp";
import { c, type DocPage, list, note, p, section, table } from "../model";

const inputFields = (tool: WebMcpTool): string => {
  if (tool.input === undefined)
    return `${c("path")}, one of the [navigation targets](#navigation-targets)`;
  const { properties } = toolJsonSchema(tool.input);
  const names = Predicate.isObject(properties) ? Record.keys(properties) : [];
  return Arr.isArrayNonEmpty(names) ? Arr.join(Arr.map(names, c), ", ") : "None";
};

const webMcpToolRows = (visibility: WebMcpVisibility) =>
  Arr.map(
    Arr.filter(webMcpTools, (tool) => tool.visibility === visibility),
    (tool) => [c(tool.name), tool.description, inputFields(tool), tool.readOnly ? "Yes" : "No"],
  );

const toolColumns = ["Tool", "Description", "Input", "Read-only"];
const draft = WEBMCP_TOOLS.kvitbit_create_invoice_draft;

export const webmcpDoc: DocPage = {
  id: "webmcp",
  path: "/docs/webmcp",
  mirror: "/docs/webmcp.md",
  navTitle: "WebMCP",
  title: "Kvitbit WebMCP tools",
  description:
    "Browser tools that agents call in a Kvitbit tab: public site tools on every page, and workspace tools after sign-in.",
  blocks: [
    p(
      "WebMCP lets an agent that runs in your browser call tools a web page registers. In a Kvitbit tab, an agent can read the site and, once you sign in, read your workspace and save invoice drafts. It acts with your browser session, so it sees only what you can see.",
    ),
    section("Browser support", [
      p(
        `Kvitbit registers its tools through ${c("document.modelContext.registerTool")}. WebMCP is a draft web standard, so availability depends on your browser and its settings. When the browser does not expose ${c("document.modelContext")}, Kvitbit registers nothing and works as usual.`,
      ),
      p(
        "The app registers tools again when you change page, language, or workspace, and withdraws the previous set first. Tool calls reject arguments the input schema does not list.",
      ),
    ]),
    section("Public tools", [
      p("These tools are available on every page, signed in or not."),
      table(toolColumns, webMcpToolRows("public")),
    ]),
    section("Workspace tools", [
      p(
        `Sign in and open a workspace to add these tools. They call the [REST API](/docs/api) with your session. ${c(WEBMCP_TOOLS.kvitbit_list_workspaces.name)} lists every workspace you belong to and ${c(WEBMCP_TOOLS.kvitbit_lookup_ares.name)} queries the public ARES registry; the other tools act on the active workspace. Every member role can use the read tools; only ${c(WEBMCP_TOOLS.kvitbit_create_invoice_draft.name)} depends on your role. Their results carry the untrusted-content hint, because documents and contacts hold text other people wrote.`,
      ),
      table(toolColumns, webMcpToolRows("workspace")),
    ]),
    section("Navigation targets", [
      p(
        `${c(WEBMCP_TOOLS.kvitbit_navigate.name)} opens only public pages: every page of the [developer docs](/developers) and the pages below. Any other path fails input validation.`,
      ),
      table(
        ["Page", "Path"],
        Arr.map(WEBMCP_SITE_PAGES, (page) => [page.title, c(page.path)]),
      ),
    ]),
    section("Invoice drafts", [
      p(
        `${c(draft.name)} saves an unissued invoice draft in the active workspace, then opens its editor so you can review it. It never issues, sends, or numbers the invoice. Issue or email the draft yourself in the app.`,
      ),
      list([
        "The tool appears only in a workspace that is not closed, and not for the accountant role.",
        `Its input matches the Remote MCP draft arguments without ${c("kind")}, which is always an invoice.`,
        `Pass the same ${c("idempotencyKey")} to retry a call without saving a second draft.`,
      ]),
      note(
        `If you leave the page while the draft saves, the editor does not open, and the call may be cancelled before the draft reaches the server. Retry with the same ${c("idempotencyKey")} to get one draft either way.`,
      ),
    ]),
    section("WebMCP and Remote MCP", [
      table(
        ["", "WebMCP", "Remote MCP"],
        [
          ["Runs in", "Your browser tab", `The Kvitbit server at ${c(MCP_PATH)}`],
          [
            "Authorization",
            "Your signed-in browser session",
            "An [OAuth grant](/docs/auth#oauth-21-for-mcp-clients) for one workspace",
          ],
          [
            "Tools",
            `${webMcpTools.length} browser tools`,
            "Every [Remote MCP tool](/docs/mcp#tools) the granted scopes allow",
          ],
          [
            "Writes",
            "Invoice drafts only, opened for your review",
            "Writes the granted scopes allow; two-step tools preview a change before you confirm it",
          ],
        ],
      ),
      p(
        "Use [Remote MCP](/docs/mcp) for an agent that runs outside the browser or works without you. Use WebMCP when you want the agent to work in the tab you are looking at.",
      ),
    ]),
  ],
};
