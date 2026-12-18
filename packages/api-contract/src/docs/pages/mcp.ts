import * as Arr from "effect/Array";
import { OAUTH_SCOPES_SUPPORTED } from "../../access";
import {
  MCP_DEFAULT_PROTOCOL_VERSION,
  MCP_MAX_SUBSCRIPTIONS_PER_SESSION,
  MCP_PATH,
  MCP_PROTOCOL_VERSION,
  MCP_RESOURCES,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
} from "../../mcp";
import { httpEndpointPolicies, httpMcpToolName, mcpToolDiscovery } from "../../mcpDiscovery";
import { OAUTH_PROTECTED_RESOURCE_METADATA_PATH } from "../../oauth";
import { RATE_LIMITS, rateLimitText } from "../../rateLimits";
import { c, type DocPage, list, p, section, table } from "../model";

/** JSON-RPC methods `POST /mcp` answers; a parity test checks the server transport. */
export const MCP_METHODS = [
  "initialize",
  "ping",
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "resources/subscribe",
  "resources/unsubscribe",
] as const;

const toolModes: Readonly<Record<string, string>> = {
  single: "One call",
  two_step: "Preview, then confirm",
  two_step_when_issued: "Preview, then confirm when issuing",
};
const toolMode = (mode: string) => toolModes[mode] ?? mode;

/** Permission actions per HTTP-derived tool; a tool admitting several lists each one. */
const toolActions = new Map(
  Arr.flatMap(Arr.fromIterable(httpEndpointPolicies), ([id, policy]) =>
    "action" in policy ? [[httpMcpToolName(id), policy.anyOf ?? [policy.action]] as const] : [],
  ),
);

const toolNeeds = (tool: (typeof mcpToolDiscovery)[number]) =>
  "scope" in tool
    ? c(tool.scope)
    : Arr.join(Arr.map(toolActions.get(tool.name) ?? [tool.action], c), " or ");

const codes = (values: ReadonlyArray<string>) => Arr.join(Arr.map(values, c), ", ");

export const mcpDoc: DocPage = {
  id: "mcp",
  path: "/docs/mcp",
  mirror: "/docs/mcp.md",
  navTitle: "Remote MCP",
  title: "Kvitbit Remote MCP server",
  description:
    "Connect an MCP client over Streamable HTTP with OAuth, and see every tool, resource, scope, and protocol version the server supports.",
  blocks: [
    p(
      "[Sign up](/sign-up) and create a workspace, then connect an MCP client to it. API keys and OAuth grants on a hosted instance always act on a real workspace. To test an agent safely, run the [local sandbox](/developers#local-sandbox) and connect the client to that instance instead.",
    ),
    section("Connect", [
      list([
        `Endpoint: Streamable HTTP at ${c(MCP_PATH)}. ${c(`POST ${MCP_PATH}`)} returns JSON responses (and ${c("202 Accepted")} for client notifications) and mints a Postgres-backed ${c("MCP-Session-Id")} header on ${c("initialize")}. Stateless ${c("POST")} methods continue working when ${c("MCP-Session-Id")} is omitted.`,
        `Server-Sent Events (${c(`GET ${MCP_PATH}`)}): requires Bearer OAuth auth, ${c("MCP-Session-Id")}, and ${c("Accept: text/event-stream")} (returns ${c("406")} otherwise). Streams ${c("notifications/resources/updated")} events, supports ${c("Last-Event-ID")} replay across disconnects, re-verifies auth and scopes every 60 s, and rolls over cleanly at ~240 s with a ${c("retry:")} hint. On protocol ${c("2025-11-25")} it emits an immediate priming event.`,
        `Session termination (${c(`DELETE ${MCP_PATH}`)}): requires Bearer OAuth auth and ${c("MCP-Session-Id")}, closes the session and its subscriptions, and returns ${c("204 No Content")}.`,
        `Authorization: OAuth 2.1 for one workspace, discovered from [${OAUTH_PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}](${OAUTH_PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}). The [authentication guide](/docs/auth#oauth-21-for-mcp-clients) covers registration, PKCE, and tokens.`,
        `Protocol versions: ${codes(MCP_SUPPORTED_PROTOCOL_VERSIONS)}. The server prefers ${c(MCP_PROTOCOL_VERSION)} and assumes ${c(MCP_DEFAULT_PROTOCOL_VERSION)} when ${c("MCP-Protocol-Version")} is missing.`,
        `Methods: ${codes(MCP_METHODS)}. The server offers no prompts.`,
        `Rate limit: ${rateLimitText(RATE_LIMITS.mcpGrant)} per ${RATE_LIMITS.mcpGrant.per}.`,
        `Discovery: the [MCP server card](${MCP_PATH}/server-card) and the [AI catalog](/.well-known/ai-catalog.json).`,
      ]),
      p(
        "The granted scopes decide which tools the client sees. A two-step tool returns a preview on its first call, and a second call confirms the change.",
      ),
    ]),
    section("Tools", [
      p(
        "The Needs column gives either an OAuth scope area and level, such as `documents:read`, or a permission action, such as `document.issue`. A permission action needs the matching scope and a workspace role that allows the action.",
      ),
      table(
        ["Tool", "Needs", "Calls"],
        Arr.map(mcpToolDiscovery, (tool) => [c(tool.name), toolNeeds(tool), toolMode(tool.mode)]),
      ),
    ]),
    section("Resources", [
      p(
        `Subscribe to subscribable JSON resources with ${c("resources/subscribe")} and unsubscribe with ${c("resources/unsubscribe")} (requires ${c("MCP-Session-Id")}, up to ${MCP_MAX_SUBSCRIPTIONS_PER_SESSION} subscriptions per session). Collection URIs (${c("kvitbit://notifications")}, ${c("kvitbit://documents")}, ${c("kvitbit://contacts")}, ${c("kvitbit://expenses")}) return bounded JSON pages; ${c("kvitbit://notifications")} is strictly scoped to the authenticated member within the granted workspace.`,
      ),
      table(
        ["URI", "Kind", "Type", "Subscribable"],
        Arr.map(MCP_RESOURCES, (resource) => [
          c(resource.uri),
          resource.kind === "static" ? "Resource" : "Template",
          c(resource.mimeType),
          resource.subscribable ? "Yes" : "No",
        ]),
      ),
    ]),
    section("OAuth scopes", [
      p(
        "The server advertises these scopes. The [authentication guide](/docs/auth#oauth-scopes) explains each form.",
      ),
      list(Arr.map(OAUTH_SCOPES_SUPPORTED, c)),
    ]),
    section("Other interfaces", [
      list([
        "[REST API guide](/docs/api) and its [OpenAPI document](/api/v1/openapi.json).",
        "[WebMCP](/docs/webmcp) tools for agents that work in a browser tab.",
      ]),
    ]),
  ],
};
