import * as Arr from "effect/Array";
import {
  ALL_SCOPES,
  OAUTH_OFFLINE_ACCESS,
  OAUTH_SCOPE_PREFIX,
  READ_SCOPES,
  SCOPE_AREAS,
} from "../../access";
import { API_KEY_PREFIX } from "../../api-key";
import { MCP_PATH } from "../../mcp";
import {
  OAUTH_ACCESS_TOKEN_SECONDS,
  OAUTH_AUTHORIZATION_SERVER_METADATA_PATH,
  OAUTH_DEFAULT_SCOPE,
  OAUTH_GRANT_TYPES,
  OAUTH_PROTECTED_RESOURCE_METADATA_PATH,
  OAUTH_REFRESH_REUSE_SECONDS,
  OAUTH_REFRESH_TOKEN_SECONDS,
  OAUTH_TOKEN_ENDPOINT_AUTH_METHODS,
} from "../../oauth";
import { c, type DocPage, list, p, section, table, warning } from "../model";

const codes = (values: ReadonlyArray<string>) => Arr.join(Arr.map(values, c), ", ");
const hours = (seconds: number) => seconds / 3600;
const days = (seconds: number) => seconds / 86_400;

export const authDoc: DocPage = {
  id: "auth",
  path: "/docs/auth",
  mirror: "/docs/auth.md",
  navTitle: "Authentication",
  title: "Authentication and scopes",
  description:
    "API keys, scopes, and the OAuth 2.1 authorization server that Remote MCP clients use, with discovery documents, PKCE, and token lifetimes.",
  blocks: [
    section("Credentials", [
      table(
        ["Credential", "Used by", "How to send it"],
        [
          [
            "API key",
            "REST API, [CLI](/docs/cli), [CardDAV](/docs/carddav)",
            `${c("Authorization: Bearer <key>")}, or the Basic auth password for CardDAV`,
          ],
          ["OAuth access token", "[Remote MCP](/docs/mcp)", c("Authorization: Bearer <token>")],
          [
            "Sign-in session",
            "The Kvitbit web and Android apps",
            "A session cookie on the web, a session bearer token on Android",
          ],
        ],
      ),
      p("Integrations should use API keys or OAuth. Sessions belong to the apps."),
    ]),
    section("API keys", [
      p(
        `An API key has the form ${c(`${API_KEY_PREFIX}<key id>_<secret>`)}. The key id is 8 to 64 letters, digits, and hyphens. The secret is 32 to 128 base64url characters and can contain ${c("_")}, so only the first ${c("_")} after the key id separates the two.`,
      ),
      p(
        `A key belongs to one workspace and cannot hold more permissions than your own role. Workspace owners and admins create and revoke keys in Workspace Settings → API keys (${c("/w/<workspace-slug>/settings/api-keys")}), from a signed-in session only: an API key cannot create keys. The secret is shown once, so store it right away. A revoked key stops working immediately.`,
      ),
      p("When you create a key, choose its access:"),
      list([
        `${c("read")} (Read only): the ${READ_SCOPES.length} ${c("<area>:read")} scopes.`,
        `${c("read_write")} (Read and write): all ${ALL_SCOPES.length} scopes.`,
        `${c("custom")} (Custom): only the scopes you select.`,
      ]),
      warning(
        "Never send API keys by email or paste them into issues. Report a leaked key by revoking it.",
      ),
    ]),
    section("Scopes", [
      p(
        `A scope has the form ${c("<area>:<level>")}, for example ${c("documents:write")}. The level is ${c("read")} or ${c("write")}, and ${c("write")} includes ${c("read")}. The ${c("notifications")} area gates reading and marking a member's own workspace alerts (such as Remote MCP notification resources and tools); ${c("webhooks")} gates workspace webhook inspection and management for owners and admins.`,
      ),
      table(
        ["Area", "Read scope", "Write scope"],
        Arr.map(SCOPE_AREAS, (area) => [c(area), c(`${area}:read`), c(`${area}:write`)]),
      ),
    ]),
    section("OAuth 2.1 for MCP clients", [
      p(
        `Remote MCP clients authorize with OAuth 2.1. The protected resource is ${c(MCP_PATH)} on the Kvitbit origin. Read the endpoints from the discovery documents instead of hard-coding them:`,
      ),
      list([
        `[${OAUTH_PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}](${OAUTH_PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}) (RFC 9728), also served at ${c(OAUTH_PROTECTED_RESOURCE_METADATA_PATH)}.`,
        `[${OAUTH_AUTHORIZATION_SERVER_METADATA_PATH}](${OAUTH_AUTHORIZATION_SERVER_METADATA_PATH}) (RFC 8414).`,
      ]),
      list([
        "Clients register themselves with dynamic client registration (RFC 7591), with no initial access token, or identify themselves with a client metadata document URL.",
        `PKCE with ${c("S256")} is required.`,
        `Grant types: ${codes(OAUTH_GRANT_TYPES)}. Token endpoint authentication: ${codes(OAUTH_TOKEN_ENDPOINT_AUTH_METHODS)}.`,
        `The authorization request must carry a non-empty ${c("state")} and exactly one ${c("resource")} parameter, the absolute URL of ${c(MCP_PATH)}.`,
        "The user picks a workspace and approves the scopes on the consent screen. A grant covers one workspace.",
        `Access tokens are opaque and last ${hours(OAUTH_ACCESS_TOKEN_SECONDS)} hour. Refresh tokens last ${days(OAUTH_REFRESH_TOKEN_SECONDS)} days and rotate on use. Parallel refreshes within ${OAUTH_REFRESH_REUSE_SECONDS} seconds get the same tokens.`,
        `A client that asks for no scope gets ${c(OAUTH_DEFAULT_SCOPE)}.`,
      ]),
    ]),
    section("OAuth scopes", [
      table(
        ["Scope", "Grants"],
        [
          [c(`${OAUTH_SCOPE_PREFIX}read`), "Every `<area>:read` scope."],
          [c(`${OAUTH_SCOPE_PREFIX}write`), "Every scope."],
          [
            c(`${OAUTH_SCOPE_PREFIX}<area>:<level>`),
            "One API scope, for example `kvitbit:documents:write`.",
          ],
          [c(OAUTH_OFFLINE_ACCESS), "A refresh token."],
        ],
      ),
      p(
        "Users can review and revoke connected apps in Workspace Settings. Revoking a grant invalidates its tokens.",
      ),
    ]),
  ],
};
