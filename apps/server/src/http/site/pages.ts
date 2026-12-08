import {
  ALL_SCOPES,
  MCP_PATH,
  MCP_RESOURCES,
  mcpToolDiscovery,
  OAUTH_SCOPES_SUPPORTED,
  READ_SCOPES,
  REST_API_POLICY_PATH,
  REST_API_POLICY_TITLE,
  SCOPE_AREAS,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import { RATE_LIMITS } from "../edge/RateLimiter";

export const githubOrgUrl = "https://github.com/KvitBit";

/** Public support address; one of the mail forwarder's aliases (`KVITBIT_MAIL_ALIASES`). */
export const supportEmail = "support@kvitbit.com";

/** Square app icon used as the schema.org Organization logo. */
export const siteLogo = "/assets/brand/web/icon-512.png";

export const siteDescription =
  "Kvitbit is an invoicing and expense management app for Czech freelancers and small businesses.";

/** Social card served from the web build's brand bundle (`assets/brand/web/og-image.png`). */
export const siteImage = {
  path: "/assets/brand/web/og-image.png",
  width: 1200,
  height: 630,
  alt: "Kvitbit: Invoicing for Czech IT professionals, by Czech IT professionals. Scriptable, automatable, AI-native invoice and expense tracking on Web, App, CLI, MCP and API.",
} as const;

export const siteKeywords: readonly string[] = [
  "Czech invoicing",
  "expense management",
  "invoicing for IT professionals",
  "VAT invoices",
  "ARES lookup",
  "QR Platba",
  "Android app",
  "CLI",
  "MCP",
  "REST API",
];

/** schema.org SoftwareApplication fields; `offers` describes the free public service. */
export interface ApplicationStructuredData {
  readonly applicationCategory: string;
  readonly operatingSystem: string;
  readonly offers: {
    readonly "@type": "Offer";
    readonly price: string;
    readonly priceCurrency: string;
  };
}

export interface PublicPage {
  readonly path: `/${string}`;
  readonly mirror: `/${string}`;
  readonly title: string;
  readonly description: string;
  readonly schemaType: string;
  readonly content: (origin: string) => string;
  /** The `<title>`, `og:title` and `twitter:title`; defaults to `title`. */
  readonly documentTitle?: string;
  /** Merged over the generated JSON-LD. */
  readonly structuredData?: ApplicationStructuredData;
  /** Other paths that serve this page; responses keep `path` as the canonical URL. */
  readonly aliases?: ReadonlyArray<`/${string}`>;
}

const webMcpTools = {
  public: [
    "kvitbit_get_site_info",
    "kvitbit_get_page_context",
    "kvitbit_navigate",
    "kvitbit_list_mcp_capabilities",
  ],
  workspace: [
    "kvitbit_list_workspaces",
    "kvitbit_get_workspace",
    "kvitbit_list_documents",
    "kvitbit_get_document",
    "kvitbit_list_contacts",
    "kvitbit_lookup_ares",
    "kvitbit_list_expenses",
    "kvitbit_get_report",
    "kvitbit_create_invoice_draft",
  ],
};

const overview = `Manage invoices, proformas, payment tax documents, final invoices, credit notes, expenses and payments. Look up Czech companies in ARES, use templates and recurring issuance, export reports, and send PDF documents by email.

Kvitbit supports Czech and English, multiple currencies with CNB exchange rates, Czech QR Platba (SPAYD), and EPC QR codes for euro payments. Workspaces can use the non-VAT payer, VAT payer, or identified person tax regime.`;

const mcpDocs = (
  origin: string,
) => `${freeProject} [Sign up](${origin}/sign-up) and create a workspace, then connect an MCP client to it. ${noHostedSandbox} To test an agent safely, run the [local Docker sandbox](${origin}/developers.md#local-sandbox) and connect the client to that instance instead.

Connect an MCP client using Streamable HTTP at \`${origin}${MCP_PATH}\`. Authorize the client with OAuth for the workspace you want to use. Workspace access and granted scopes control which operations are available. For workspace REST requests, use a scoped API key.

- [OAuth protected resource metadata](${origin}/.well-known/oauth-protected-resource/mcp)
- [REST API OpenAPI document](${origin}/api/v1/openapi.json)
- [${REST_API_POLICY_TITLE}](${origin}${REST_API_POLICY_PATH}.md)

### Remote MCP tools

${Arr.join(
  Arr.map(
    mcpToolDiscovery,
    (tool) => `- \`${tool.name}\` (${"scope" in tool ? tool.scope : tool.action})`,
  ),
  "\n",
)}

### Remote MCP resources

${Arr.join(
  Arr.map(MCP_RESOURCES, ({ uri }) => `- \`${uri}\``),
  "\n",
)}

### OAuth scopes

${Arr.join(
  Arr.map(OAUTH_SCOPES_SUPPORTED, (scope) => `- \`${scope}\``),
  "\n",
)}

### WebMCP

Supported browsers expose these public tools: ${Arr.join(webMcpTools.public, ", ")}.

Signing in and selecting a workspace makes these tools available: ${Arr.join(webMcpTools.workspace, ", ")}.

The invoice tool creates an unissued draft and opens it for review. Issue or email it separately through the app.`;

const perMinute = (max: number) => max.toLocaleString("en-US");

const sourceRepoUrl = `${githubOrgUrl}/KvitBit`;

const freeProject =
  "Kvitbit is a free personal project. Registration is self-serve: there are no pricing tiers, no sales form, and no paid plan.";

const noHostedSandbox =
  "Kvitbit has no hosted write sandbox API: API keys and OAuth grants on a hosted instance always act on a real workspace.";

const onboardingSteps = (
  origin: string,
) => `1. [Sign up](${origin}/sign-up). If Kvitbit emails you a confirmation link, open it to confirm your address.
2. Create a workspace. After you sign in without one, the app opens workspace setup at \`/onboarding\`.
3. Create a scoped API key in Workspace Settings → API keys (\`/w/<workspace-slug>/settings/api-keys\` in the app). Workspace owners and admins create keys from a signed-in session.
4. Send the key with every REST request in the header \`Authorization: Bearer <key>\`. A key has the form \`kvb_<key id>_<secret>\`.`;

const scopeList = Arr.join(
  Arr.map(SCOPE_AREAS, (area) => `\`${area}\``),
  ", ",
);

const developersDocs = (
  origin: string,
) => `Build on Kvitbit with the REST API, Remote MCP, or WebMCP.

${freeProject}

## Get started

${onboardingSteps(origin)}

To test an agent without touching real data, use the [local sandbox](#local-sandbox).

## Quickstart: REST API

The REST API lives under \`${origin}/api/v1\` and exchanges JSON. Every workspace request authenticates with an API key.

1. Create an API key as described in [Get started](#get-started).
2. Send the key as a bearer token and call a workspace endpoint:

\`\`\`sh
curl "${origin}/api/v1/workspaces/$WORKSPACE_ID/documents" \\
  -H "Authorization: Bearer $KVITBIT_API_KEY"
\`\`\`

Replace \`$WORKSPACE_ID\` with the ID of the workspace the key belongs to. A signed-in session lists it with \`GET /api/v1/workspaces\`. The [API reference](${origin}/api/v1/docs) documents every endpoint, and the [OpenAPI document](${origin}/api/v1/openapi.json) is machine-readable.

## Quickstart: Remote MCP and WebMCP

An MCP client connects over Streamable HTTP at \`${origin}${MCP_PATH}\` and authorizes with OAuth for the workspace you choose. The granted scopes decide which tools the client sees. See the [MCP documentation](${origin}/docs/mcp.md) for tools, resources, and scopes.

WebMCP runs in a supported browser. Public tools work without signing in, and workspace tools appear after you sign in and select a workspace.

## API keys

API keys let scripts and integrations act as you, limited by the permissions you choose. A key belongs to one workspace and cannot hold more permissions than your own role. The secret is shown once when you create the key, so store it right away. A revoked key stops working immediately.

Create keys in Workspace Settings → API keys (\`/w/<workspace-slug>/settings/api-keys\`). Only workspace owners and admins can create or revoke keys, and only from a signed-in session: an API key cannot create keys. The app path uses the workspace slug, while REST paths use the workspace ID.

When you create a key, choose its access:

- \`read\` (Read only): the ${READ_SCOPES.length} \`<area>:read\` scopes.
- \`read_write\` (Read and write): all ${ALL_SCOPES.length} scopes.
- \`custom\` (Custom): only the scopes you select.

A scope has the form \`<area>:<level>\`, for example \`documents:write\`. The level is \`read\` or \`write\`, and \`write\` includes \`read\`. Areas: ${scopeList}.

## Authentication

- REST API: an API key in the header \`Authorization: Bearer kvb_<key id>_<secret>\`.
- Remote MCP: OAuth granted for one workspace and approved on the consent screen.
- The web app uses a sign-in session. Integrations should use API keys or OAuth instead.

## Rate limits

- API key: ${perMinute(RATE_LIMITS.apiKey.max)} requests per minute.
- Signed-in user: ${perMinute(RATE_LIMITS.session.max)} requests per minute.
- MCP access granted through OAuth: ${perMinute(RATE_LIMITS.mcpGrant.max)} requests per minute.
- Public config, OpenAPI document and API reference: ${perMinute(RATE_LIMITS.publicMetadata.max)} requests per minute per IP.

Rate-limited responses carry \`RateLimit\` and \`RateLimit-Policy\` headers. On HTTP 429, \`Retry-After\` gives the wait in seconds.

## Versioning and deprecation

The major version is part of the URL (\`/api/v1\`). Backward-compatible changes, such as new endpoints and optional fields, can ship within a major version. Breaking changes ship in a new major version. Before general availability, a breaking change can also ship within a major version with an explicit override.

Kvitbit gives at least 90 days of notice before retiring an endpoint or major version. Deprecated operations carry \`Deprecation\` and \`Sunset\` headers and a \`rel="sunset"\` link to migration guidance. Read the [${REST_API_POLICY_TITLE}](${origin}${REST_API_POLICY_PATH}.md) policy.

## Local sandbox

${noHostedSandbox} To test an agent safely, run a local Kvitbit sandbox with Docker Compose from the [source repository](${sourceRepoUrl}). PostgreSQL, Kvitbit, and a Mailpit inbox run on your machine, so nothing reaches production.

\`\`\`sh
git clone ${sourceRepoUrl}.git
cd KvitBit
cat > .env <<EOF
BETTER_AUTH_SECRET=$(openssl rand -hex 32)
KVITBIT_ENV=development
KVITBIT_EMAIL_MODE=smtp
KVITBIT_SMTP_URL=smtp://mailpit:1025
EOF
docker compose up -d --build
docker run -d --name mailpit --network kvitbit_default -p 8025:8025 axllent/mailpit
docker compose logs -f kvitbit
\`\`\`

- Git ignores \`.env\`, and Compose reads it for every command, so \`docker compose logs\` and \`docker compose down\` also see \`BETTER_AUTH_SECRET\`. \`docker-compose.yml\` refuses to run without \`BETTER_AUTH_SECRET\`.
- \`KVITBIT_ENV=development\` turns on local defaults: files stay in a Docker volume, sign-up has no bot check, and the app runs at \`http://localhost:8080\`. Without it, the container applies production rules and stops when real email, storage, HTTPS, and bot protection settings are missing.
- The SMTP settings send email to Mailpit, which joins the Compose network \`kvitbit_default\` as \`mailpit\`. Open \`http://localhost:8080/sign-up\`, then find the confirmation email in the Mailpit inbox at \`http://localhost:8025\`. Follow [Get started](#get-started) with \`http://localhost:8080\` as the base URL.
- Do not copy \`.env.example\` to \`.env\`: its \`DATABASE_URL\` points at \`localhost\`, which the containers cannot reach. Leave \`DATABASE_URL\`, \`DATABASE_URL_UNPOOLED\`, and \`DATABASE_MIGRATION_URL\` unset in \`.env\` and your shell so the sandbox uses its bundled database.
- To use another host port, add \`KVITBIT_PORT=8081\` and \`APP_ORIGIN=http://localhost:8081\` to \`.env\`.
- \`docker compose logs -f kvitbit\` follows the server log. To remove the sandbox with its database and files, run \`docker rm -f mailpit\` and then \`docker compose down -v\`.
- No Docker? On a hosted instance, create a dedicated workspace, give the key only the scopes you need (start with \`read\`), and revoke it when you finish.

## Resources

- [Interactive API reference](${origin}/api/v1/docs)
- [OpenAPI specification (JSON)](${origin}/api/v1/openapi.json)
- [MCP documentation](${origin}/docs/mcp.md)
- [Kvitbit CLI](${origin}/cli.md)
- [API catalog](${origin}/.well-known/api-catalog)
- [llms.txt for agents](${origin}/llms.txt)
- [Kvitbit on GitHub](${githubOrgUrl})`;

// Same lines as commandReference in apps/web/src/page/public/cli.etsx.
const commandReference = Arr.join(
  [
    "kvitbit login [--name <label>] [--no-browser] [--api-key <key> | --api-key-stdin]",
    "kvitbit logout",
    "kvitbit config set [--api-key <key> | --api-key-stdin] [--workspace <uuid>] [--base-url <url>]",
    "kvitbit config show",
    "kvitbit config clear",
    "kvitbit workspaces get [<id>]",
    "kvitbit registry lookup <ico>",
    "kvitbit contacts list [--search <text>] [--kind customer|supplier]",
    "kvitbit contacts get <id>",
    "kvitbit contacts create [field flags] [--input <json|@file>] [--idempotency-key <key>]",
    "kvitbit contacts from-ico <ico> [--kind customer|supplier]",
    "kvitbit contacts update <id> --if-match <revision> [field flags] [--input <json|@file>]",
    "kvitbit contacts archive <id>",
    "kvitbit documents list [--kind <kind>] [--status <status>] [--contact <id>] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--search <text>]",
    "kvitbit documents get <id>",
    "kvitbit documents create --input <json|@file> [--idempotency-key <key>]",
    "kvitbit documents issue <draft-id> --if-match <revision> [--input <json|@file>] [--idempotency-key <key>]",
    "kvitbit documents issue --input <json|@file> [--idempotency-key <key>]",
    "kvitbit expenses list [--incomplete]",
    "kvitbit expenses get <id>",
    "kvitbit expenses create --input <json|@file> [--idempotency-key <key>]",
    "kvitbit expenses update <id> --if-match <revision> --input <json|@file>",
    "kvitbit expenses delete <id> --if-match <revision>",
  ],
  "\n",
);

/** Mirrors apps/web/src/page/public/cli.etsx; keep both in step with packages/cli. */
const cliDocs = (
  origin: string,
) => `The \`kvitbit\` command calls the Kvitbit REST API with a workspace API key. Use it in shell scripts, CI jobs, or for quick work in a terminal. Like the rest of Kvitbit, it is free.

## Install

Install the \`@kvitbit/cli\` package from npm, or use Homebrew:

\`\`\`sh
npm install -g @kvitbit/cli
brew install kvitbit/tap/kvitbit
\`\`\`

To run it once without installing, use \`npx @kvitbit/cli\`.

## Authentication and configuration

Run \`kvitbit login\` to sign in through your browser with a one-time secret URL. Pick a workspace and scopes in Kvitbit, approve, and the CLI stores the issued API key and workspace UUID automatically. Use \`--no-browser\` over SSH or on headless hosts. The [developer portal](${origin}/developers.md#api-keys) covers API keys and scopes.

For non-interactive scripts and CI, pipe an existing key to \`kvitbit login --api-key-stdin\` (the workspace is detected automatically), or set \`KVITBIT_API_KEY\` and \`KVITBIT_WORKSPACE_ID\` or \`kvitbit config set --workspace <uuid>\`.

\`kvitbit login\` and \`kvitbit config set\` store the API key in your system secrets service (macOS Keychain, Linux Secret Service, or Windows Credential Manager) and save other settings to \`~/.config/kvitbit/config.json\` (or \`$XDG_CONFIG_HOME/kvitbit/config.json\`). When no keyring is available, the key falls back to \`config.json\` with mode \`0600\`. To keep a non-interactive key out of your shell history, pipe it in with \`--api-key-stdin\` instead of \`--api-key\`.

\`\`\`sh
kvitbit login
# or non-interactive (auto-detects workspace):
printf "%s" "$KVITBIT_API_KEY" | kvitbit login --api-key-stdin
kvitbit config show
\`\`\`

Environment variables:

- \`KVITBIT_API_KEY\`: API key.
- \`KVITBIT_WORKSPACE_ID\`: Workspace UUID.
- \`KVITBIT_BASE_URL\`: Server address, \`https://kvitbit.com\` by default. Change it for a self-hosted server or a local sandbox. Every request carries the API key, so the address must use \`https://\`. Plain \`http://\` works only for localhost, such as \`http://localhost:8080\`.

Global flags apply to a single command:

- \`--api-key <key>\`: API key.
- \`--workspace <uuid>\`: Workspace UUID.
- \`--base-url <url>\`: Server address.
- \`--json\`: Print JSON instead of text.

## Commands

Every command works in the workspace that the API key belongs to.

- \`kvitbit login\`: Sign in via a secret browser URL, or non-interactively with an API key.
- \`kvitbit logout\`: Sign out by removing the stored API key and workspace id.
- \`kvitbit config set | show | clear\`: Save, print, or delete the local configuration.
- \`kvitbit workspaces get [<id>]\`: Show the configured workspace, or the workspace with the given ID.
- \`kvitbit registry lookup <ico>\`: Look up a Czech company by IČO in the ARES register.
- \`kvitbit contacts list | get | create | from-ico | update | archive\`: Manage contacts. \`from-ico\` creates a contact from ARES data, and \`archive\` archives one.
- \`kvitbit documents list | get | create | issue\`: List and show invoices and other documents, create a draft, and issue it. Issuing assigns the document number.
- \`kvitbit expenses list | get | create | update | delete\`: List, show, create, update, and delete expenses.

Run any command with \`--help\` to see its flags. List commands take \`--limit\` and \`--cursor\`, and print the cursor of the next page when there is one.

\`\`\`text
${commandReference}
\`\`\`

\`--input\` takes the request body in the API's JSON format, inline or as \`@path/to/file.json\`. The CLI checks it against the API schema before sending it. The contact field flags (\`--name\`, \`--ico\`, \`--dic\`, \`--email\`, \`--phone\`, \`--street\`, \`--city\`, \`--postal-code\`, \`--country\`, \`--kind\`) override the same fields from \`--input\`.

Updates, deletes, and issuing a draft need \`--if-match\` with the record's current \`revision\`, which \`get\` prints. If someone changed the record since you read it, the write fails with exit code \`4\` and nothing is overwritten.

\`documents issue <id>\` issues a draft. Without an id, it takes a new document in \`--input\`, the same JSON as \`documents create\`, and issues it in one step.

\`\`\`sh
kvitbit registry lookup 27082440
kvitbit contacts from-ico 27082440
kvitbit documents list --json
\`\`\`

\`\`\`sh
kvitbit documents create --input @invoice.json --json
kvitbit documents issue <draft-id> --if-match <revision>
\`\`\`

## Scripting and exit codes

With \`--json\`, commands print JSON that a script or \`jq\` can parse. The exit code tells a script what failed:

- \`0\`: Success.
- \`1\`: Unexpected error.
- \`2\`: Usage error, invalid input, or missing configuration.
- \`3\`: Authentication or authorization error (HTTP 401 or 403).
- \`4\`: Not found or conflict (HTTP 404, 409, 412, or 428).
- \`5\`: Rate limit, server, or network error (HTTP 429, 5xx, or transport).

A create or issue that ends with exit code \`5\` may still have reached the server, and running it again can create a second record. So \`contacts create\`, \`documents create\`, \`documents issue\`, and \`expenses create\` take \`--idempotency-key\` with a value you choose (8 to 128 letters, digits, \`-\` or \`_\`; a UUID works). Repeat the same command with the same key within 24 hours, and the server answers with the first result instead of creating again.

## Resources

- [Developer portal](${origin}/developers.md): API keys, scopes, and rate limits.
- [Interactive API reference](${origin}/api/v1/docs)
- [Kvitbit on GitHub](${githubOrgUrl})`;

export const publicPages: readonly PublicPage[] = [
  {
    path: "/",
    mirror: "/index.md",
    title: "Kvitbit",
    // Matches the SSR document title from `public.landing.documentTitle` (en).
    documentTitle: "Invoicing for Czech IT professionals · Kvitbit",
    description: siteDescription,
    schemaType: "WebApplication",
    content: () => overview,
    structuredData: {
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web, Android",
      // Free public SaaS with no paid tiers (PRODUCT.md).
      offers: { "@type": "Offer", price: "0", priceCurrency: "CZK" },
    },
  },
  {
    path: "/developers",
    mirror: "/developers.md",
    title: "Kvitbit Developers — API & MCP Documentation",
    description:
      "Free sign-up, quickstarts, API keys and scopes, authentication, rate limits, versioning, and a local sandbox for the Kvitbit REST API and MCP server.",
    schemaType: "TechArticle",
    content: developersDocs,
  },
  {
    path: "/cli",
    mirror: "/cli.md",
    title: "Kvitbit CLI",
    description:
      "Install the kvitbit command from npm or Homebrew and manage contacts, documents, and expenses from the terminal, with JSON output and structured exit codes.",
    schemaType: "TechArticle",
    content: cliDocs,
  },
  {
    path: "/docs/mcp",
    mirror: "/docs/mcp.md",
    title: "Kvitbit MCP documentation",
    description: "Connect to Kvitbit with remote MCP, WebMCP, or the REST API.",
    schemaType: "TechArticle",
    content: mcpDocs,
  },
  {
    path: "/android",
    mirror: "/android.md",
    title: "Kvitbit for Android",
    description: "Install the signed Kvitbit Android app or open the mobile web app.",
    schemaType: "MobileApplication",
    content: (
      origin,
    ) => `Download the signed APK from the [Android page](${origin}/android). The page shows the minimum Android version and signing certificate fingerprint when a release is available. Add [the release feed](${origin}/api/mobile/releases/latest) to Obtainium to follow updates.

You can also open the [mobile web app](${origin}/app/) in your browser and add it to your home screen.`,
  },
  {
    path: "/about",
    mirror: "/about.md",
    title: "About Kvitbit",
    description:
      "Kvitbit is an independent personal project for Czech invoicing, run without a company.",
    schemaType: "AboutPage",
    content: (
      origin,
    ) => `Kvitbit is an independent personal project. No company stands behind it: there is no registered business, so this site lists no company ID (IČO), VAT number, or office address. The project is run from the Czech Republic by the person who writes the code.

Kvitbit issues invoices, proformas, payment tax documents, and credit notes, and keeps track of expenses, contacts, and payments. It supports VAT payers, non-VAT payers, and identified persons, looks up companies in ARES, and adds QR Platba and EPC QR codes to invoices.

The same features are available in the [web app](${origin}/), the [Android app](${origin}/android), the [REST API](${origin}/developers), and through [MCP](${origin}/docs/mcp) from an AI assistant. Kvitbit is free to use and has no paid plans.

- Email: [${supportEmail}](mailto:${supportEmail})
- Source code: [Kvitbit on GitHub](${githubOrgUrl})
- [Contact](${origin}/contact)`,
  },
  {
    path: "/contact",
    mirror: "/contact.md",
    title: "Contact Kvitbit",
    description: "Reach the author of Kvitbit by email or on GitHub.",
    schemaType: "ContactPage",
    content: () => `Kvitbit is a personal project, so your message reaches the person who builds it.

## Email

Write to [${supportEmail}](mailto:${supportEmail}) with questions about Kvitbit, bug reports, account problems, and requests about your personal data, such as access, correction, export, or deletion. If your question concerns a workspace, include its name and the email address you sign in with.

Never send passwords, passkeys, or API keys by email. Report security problems privately by email, not in a public GitHub issue.

## GitHub

The source code and other repositories of the project are at [${githubOrgUrl}](${githubOrgUrl}).

## What Kvitbit does not offer

There is no phone line, chat, or office to visit. Kvitbit does not give tax or accounting advice; ask a tax advisor about your own returns and filings.`,
  },
  {
    path: "/legal/privacy",
    mirror: "/legal/privacy.md",
    aliases: ["/privacy"],
    title: "Kvitbit privacy policy",
    description: "How Kvitbit processes account, workspace, and usage data.",
    schemaType: "WebPage",
    content: (
      origin,
    ) => `Kvitbit processes account details, workspace business records, and the documents, expenses, and contacts you store to operate the service. It uses essential session cookies and stores interface preferences. It does not use advertising or tracking cookies.

The website and mobile web app measure page visits with PostHog EU. Analytics receive generalized page addresses without parameters or access tokens. Invoice contents and customer personal data stay out of analytics.

Public document share links are excluded from search engines and can be revoked at any time.

Manage access, correction, export, and deletion of your account data in Account settings. Kvitbit is a personal project; send questions about your data and other requests under the GDPR to [${supportEmail}](mailto:${supportEmail}). See the [privacy policy](${origin}/legal/privacy) for the complete notice.`,
  },
  {
    path: "/legal/terms",
    mirror: "/legal/terms.md",
    title: "Kvitbit terms of service",
    description: "Terms for using Kvitbit to manage invoices, contacts, and expenses.",
    schemaType: "WebPage",
    content: (
      origin,
    ) => `Workspace owners are responsible for the accuracy of business details, the selected tax regime, and statutory filings. Keep session credentials, passkeys, and API keys confidential.

Kvitbit supports exporting workspace data. For self-hosted installations, the operator is responsible for backups and uptime. See the [terms of service](${origin}/legal/terms) for the complete terms.`,
  },
];

export const pageMarkdown = (origin: string) => (page: PublicPage) =>
  `# ${page.title}\n\n> ${page.description}\n\n${page.content(origin)}\n`;

export const llmsText = (origin: string) => `# Kvitbit

> ${siteDescription}

Base URL: ${origin}/

${overview}

## When to use Kvitbit

- Create Czech invoices for VAT payers or non-VAT payers. Issue proformas, payment tax documents for VAT advances, or credit notes to correct issued invoices.
- Look up a Czech company by IČO in ARES, record expenses, or export workspace reports as CSV.
- Generate invoices with QR Platba for CZK payments or EPC QR for EUR payments when a balance is due and the bank account has an IBAN.

Use [Remote MCP](${origin}${MCP_PATH}) over Streamable HTTP for workspace actions. Authorize the client with OAuth for the target workspace. In a supported browser, sign in and select the workspace to use the available [WebMCP tools](${origin}/docs/mcp.md#webmcp). For programmatic integrations, call the [REST API](${origin}/api/v1/openapi.json) with a scoped API key.

## Get started

${freeProject}

${onboardingSteps(origin)}

${noHostedSandbox} To test an agent safely, run a [local Docker sandbox](${origin}/developers.md#local-sandbox) with \`docker compose\` from the [source repository](${sourceRepoUrl}).

## Pages

${Arr.join(
  Arr.map(publicPages, (page) => `- [${page.title}](${origin}${page.mirror}): ${page.description}`),
  "\n",
)}

## Agent interfaces

- [Remote MCP](${origin}${MCP_PATH}): Streamable HTTP endpoint.
- [WebMCP](${origin}/docs/mcp.md#webmcp): Public tools include ${Arr.join(webMcpTools.public, ", ")}. Signed-in workspace tools include ${Arr.join(webMcpTools.workspace, ", ")}.
- [REST API](${origin}/api/v1/openapi.json): OpenAPI document.
- [${REST_API_POLICY_TITLE}](${origin}${REST_API_POLICY_PATH}.md)
- [Developer portal](${origin}/developers.md): Sign-up, quickstarts, API keys and scopes, authentication, rate limits, versioning, and the local sandbox.
- [Kvitbit CLI](${origin}/cli.md): The \`kvitbit\` command for shell scripts and CI, with JSON output and structured exit codes.
- [API catalog](${origin}/.well-known/api-catalog): API endpoints and documentation.
- [AI catalog](${origin}/.well-known/ai-catalog.json): MCP server discovery.
- [MCP server card](${origin}${MCP_PATH}/server-card): MCP connection metadata.
- [Agent skills](${origin}/.well-known/agent-skills/index.json): Invoicing skill and digest.

## Optional

- [Full text](${origin}/llms-full.txt): All public page summaries and MCP capabilities.
- [Sitemap](${origin}/sitemap.xml): Public HTML pages.
- [Kvitbit on GitHub](${githubOrgUrl}): Source code and other repositories.
`;
