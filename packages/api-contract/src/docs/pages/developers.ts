import * as Arr from "effect/Array";
import { MCP_PATH } from "../../mcp";
import { OAUTH_AUTHORIZATION_SERVER_METADATA_PATH } from "../../oauth";
import { c, code, type DocPage, list, p, section, steps, table } from "../model";

export const SOURCE_REPOSITORY_URL = "https://github.com/KvitBit/KvitBit";
export const GITHUB_ORG_URL = "https://github.com/KvitBit";

export const FREE_PROJECT_TEXT =
  "Kvitbit is a free personal project. Registration is self-serve: there are no pricing tiers, no sales form, and no paid plan.";

export const NO_HOSTED_SANDBOX_TEXT =
  "Kvitbit has no hosted write sandbox API: API keys and OAuth grants on a hosted instance always act on a real workspace.";

export const REGISTRATION_PATH = "/api/auth/oauth2/register";

export const REGISTRATION_CHECK = `For Remote MCP, GET [OAuth server metadata](${OAUTH_AUTHORIZATION_SERVER_METADATA_PATH}) without credentials. Expect HTTP 200 and a ${c("registration_endpoint")} pointing to [dynamic client registration](${REGISTRATION_PATH}). To check the handler without creating a client, POST ${c('{"token_endpoint_auth_method":"unsupported"}')} as ${c("application/json")} to that endpoint. Expect HTTP 400 with ${c("error")} set to ${c("invalid_client_metadata")}.`;

export const SANDBOX_CHECK = `After starting Docker Compose, GET [local sandbox readiness](http://localhost:8080/readyz). Expect HTTP 200 and ${c('{"status":"ok"}')}. Use [local sign-up](http://localhost:8080/sign-up) and keep sandbox credentials on localhost.`;

/** Sign-up to first API key; also quoted by `llms.txt`. */
export const ONBOARDING_STEPS: ReadonlyArray<string> = [
  "[Sign up](/sign-up). If Kvitbit emails you a confirmation link, open it to confirm your address.",
  `Create a workspace. After you sign in without one, the app opens workspace setup at ${c("/onboarding")}.`,
  `Create a scoped API key in Workspace Settings → API keys (${c("/w/<workspace-slug>/settings/api-keys")} in the app). Workspace owners and admins create keys from a signed-in session with ${c("POST /api/v1/workspaces/{workspaceId}/api-keys")}.`,
  `Send the key with every REST request in the header ${c("Authorization: Bearer <key>")}. A key has the form ${c("kvb_<key id>_<secret>")}.`,
];

const sandboxScript = `git clone ${SOURCE_REPOSITORY_URL}.git
cd KvitBit
cat > .env <<EOF
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
KVITBIT_ENV=development
KVITBIT_EMAIL_MODE=smtp
KVITBIT_SMTP_URL=smtp://mailpit:1025
KVITBIT_SECRETS_KEYS=k1:$(openssl rand -base64 32)
KVITBIT_SECRETS_ACTIVE_KID=k1
EOF
docker compose up -d --build
docker run -d --name mailpit --network kvitbit_default -p 8025:8025 axllent/mailpit
docker compose logs -f kvitbit`;

const restQuickstart = `export KVITBIT_BASE_URL=https://kvitbit.com
curl "$KVITBIT_BASE_URL/api/v1/workspaces/$WORKSPACE_ID/documents" \\
  -H "Authorization: Bearer $KVITBIT_API_KEY"`;

/** The portal hub; `guides` are the other pages of the registry, in sidebar order. */
export const developersDoc = (guides: ReadonlyArray<DocPage>): DocPage => ({
  id: "developers",
  path: "/developers",
  mirror: "/developers.md",
  navTitle: "Overview",
  title: "Kvitbit API documentation and developer guides",
  description:
    "Automate Czech invoicing and expense management with Kvitbit. Get an API key, try the REST API in a local sandbox, or connect via MCP, webhooks or the CLI.",
  blocks: [
    p(FREE_PROJECT_TEXT),
    section("Get started", [
      steps(ONBOARDING_STEPS),
      p(REGISTRATION_CHECK),
      p(
        `To register a public client, POST JSON with your ${c("redirect_uris")} array, ${c("client_name")} and ${c('"token_endpoint_auth_method": "none"')}. Use the returned ${c("client_id")} for [OAuth with PKCE](/docs/auth). A user must still sign in and consent to workspace access.`,
      ),
      p("To test an agent without touching real data, use the [local sandbox](#local-sandbox)."),
    ]),
    section("Guides", [
      table(
        ["Guide", "What it covers"],
        Arr.map(guides, (guide) => [`[${guide.navTitle}](${guide.path})`, guide.description]),
      ),
    ]),
    section("Quickstart: REST API", [
      p(
        `The REST API lives under ${c("/api/v1")} and exchanges JSON. Every workspace request authenticates with an API key.`,
      ),
      steps([
        "Create an API key as described in [Get started](#get-started).",
        "Send the key as a bearer token and call a workspace endpoint:",
      ]),
      code("sh", restQuickstart),
      p(
        `Replace ${c("$WORKSPACE_ID")} with the ID of the workspace the key belongs to, and ${c("KVITBIT_BASE_URL")} with your server for a self-hosted instance. A signed-in session lists workspaces with ${c("GET /api/v1/workspaces")}. The [API reference](/api/v1/docs) documents every endpoint, and the [REST API guide](/docs/api) covers paging, retries, errors, and rate limits.`,
      ),
    ]),
    section("Quickstart: Remote MCP and WebMCP", [
      p(
        `An MCP client connects over Streamable HTTP at ${c(MCP_PATH)} and authorizes with OAuth for the workspace you choose. The granted scopes decide which tools the client sees. See the [Remote MCP guide](/docs/mcp) for tools, resources, and scopes.`,
      ),
      p(
        "[WebMCP](/docs/webmcp) runs in a supported browser. Public tools work without signing in, and workspace tools appear after you sign in and select a workspace.",
      ),
    ]),
    section("Local sandbox", [
      p(
        `${NO_HOSTED_SANDBOX_TEXT} To test an agent safely, run a local Kvitbit sandbox with Docker Compose from the [source repository](${SOURCE_REPOSITORY_URL}). PostgreSQL, Kvitbit, and a Mailpit inbox run on your machine, so nothing reaches production.`,
      ),
      code("sh", sandboxScript),
      p(SANDBOX_CHECK),
      list([
        `Git ignores ${c(".env")}, and Compose reads it for every command, so ${c("docker compose logs")} and ${c("docker compose down")} also see ${c("BETTER_AUTH_SECRET")}. ${c("docker-compose.yml")} refuses to run without ${c("BETTER_AUTH_SECRET")}.`,
        `${c("KVITBIT_ENV=development")} turns on local defaults: files stay in a Docker volume, sign-up has no bot check, and the app runs at ${c("http://localhost:8080")}. Without it, the container applies production rules and stops when real email, storage, HTTPS, and bot protection settings are missing.`,
        `The SMTP settings send email to Mailpit, which joins the Compose network ${c("kvitbit_default")} as ${c("mailpit")}. Open ${c("http://localhost:8080/sign-up")}, then find the confirmation email in the Mailpit inbox at ${c("http://localhost:8025")}. Follow [Get started](#get-started) with ${c("http://localhost:8080")} as the base URL.`,
        `Kvitbit encrypts uploaded import files and address-book passwords with ${c("KVITBIT_SECRETS_KEYS")}. Without it, neither works. Keep the key: files and passwords saved with a lost key cannot be read again.`,
        `Do not copy ${c(".env.example")} to ${c(".env")}: its ${c("DATABASE_URL")} points at ${c("localhost")}, which the containers cannot reach. Leave ${c("DATABASE_URL")}, ${c("DATABASE_URL_UNPOOLED")}, and ${c("DATABASE_MIGRATION_URL")} unset in ${c(".env")} and your shell so the sandbox uses its bundled database.`,
        `To use another host port, add ${c("KVITBIT_PORT=8081")} and ${c("APP_ORIGIN=http://localhost:8081")} to ${c(".env")}.`,
        `${c("docker compose logs -f kvitbit")} follows the server log. To remove the sandbox with its database and files, run ${c("docker rm -f mailpit")} and then ${c("docker compose down -v")}.`,
        `No Docker? On a hosted instance, create a dedicated workspace, give the key only the scopes you need (start with ${c("read")}), and revoke it when you finish.`,
      ]),
    ]),
    section("Machine-readable resources", [
      list([
        "[Interactive API reference](/api/v1/docs)",
        "[OpenAPI 3.1 document](/api/v1/openapi.json)",
        "[Webhook payload JSON Schema](/api/v1/webhooks.schema.json)",
        "[API catalog](/.well-known/api-catalog)",
        "[MCP server card](/mcp/server-card)",
        "[llms.txt](/llms.txt) and [llms-full.txt](/llms-full.txt)",
        `[Kvitbit on GitHub](${GITHUB_ORG_URL})`,
      ]),
    ]),
  ],
});
