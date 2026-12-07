import {
  MCP_PATH,
  MCP_RESOURCES,
  mcpToolDiscovery,
  OAUTH_SCOPES_SUPPORTED,
  REST_API_POLICY_PATH,
  REST_API_POLICY_TITLE,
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
) => `Connect an MCP client using Streamable HTTP at \`${origin}${MCP_PATH}\`. Authorize the client with OAuth for the workspace you want to use. Workspace access and granted scopes control which operations are available. For workspace REST requests, use a scoped API key.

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

const developersDocs = (
  origin: string,
) => `Build on Kvitbit with the REST API, Remote MCP, or WebMCP.

## Quickstart: REST API

The REST API lives under \`${origin}/api/v1\` and exchanges JSON. Every workspace request authenticates with an API key.

1. Create an API key in Workspace Settings → API keys (\`/w/<workspace>/settings/api-keys\` in the app, after you [sign in](${origin}/sign-in)).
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

## Demo and sandbox

Kvitbit has no separate sandbox environment: an API key always acts on a real workspace. To experiment safely, create a dedicated workspace, issue a key with only the permissions you need (start with read access), and revoke it when you finish. You can also run Kvitbit on your own server. The source is on [GitHub](${githubOrgUrl}).

## Resources

- [Interactive API reference](${origin}/api/v1/docs)
- [OpenAPI specification (JSON)](${origin}/api/v1/openapi.json)
- [MCP documentation](${origin}/docs/mcp.md)
- [API catalog](${origin}/.well-known/api-catalog)
- [llms.txt for agents](${origin}/llms.txt)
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
      "Quickstarts, API keys, authentication, rate limits, and versioning for the Kvitbit REST API and MCP server.",
    schemaType: "TechArticle",
    content: developersDocs,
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
- [Developer portal](${origin}/developers.md): Quickstarts, API keys, authentication, rate limits, and versioning.
- [API catalog](${origin}/.well-known/api-catalog): API endpoints and documentation.
- [AI catalog](${origin}/.well-known/ai-catalog.json): MCP server discovery.
- [MCP server card](${origin}${MCP_PATH}/server-card): MCP connection metadata.
- [Agent skills](${origin}/.well-known/agent-skills/index.json): Invoicing skill and digest.

## Optional

- [Full text](${origin}/llms-full.txt): All public page summaries and MCP capabilities.
- [Sitemap](${origin}/sitemap.xml): Public HTML pages.
- [Kvitbit on GitHub](${githubOrgUrl}): Source code and other repositories.
`;
