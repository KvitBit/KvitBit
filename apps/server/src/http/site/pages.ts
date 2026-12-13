import {
  DEVELOPER_DOCS,
  DOC_PAGES,
  docBodyMarkdown,
  FREE_PROJECT_TEXT,
  GITHUB_ORG_URL,
  inlineMarkdown,
  MCP_PATH,
  NO_HOSTED_SANDBOX_TEXT,
  ONBOARDING_STEPS,
  REGISTRATION_CHECK,
  REST_API_POLICY_PATH,
  REST_API_POLICY_TITLE,
  SANDBOX_CHECK,
  SOURCE_REPOSITORY_URL,
  type WebMcpVisibility,
  webMcpTools,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Result from "effect/Result";

/** Public support address; one of the mail forwarder's aliases (`KVITBIT_MAIL_ALIASES`). */
export const supportEmail = "support@kvitbit.com";

/** Square app icon used as the schema.org Organization logo. */
export const siteLogo = "/assets/brand/web/icon-512.png";

export const siteDescription =
  "Kvitbit is a free Czech invoicing and expense management app for freelancers and small businesses.";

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
  readonly schemaType: string | readonly string[];
  readonly content: (origin: string) => string;
  /** The `<title>`, `og:title` and `twitter:title`; defaults to `title`. */
  readonly documentTitle?: string;
  /** Merged over the generated JSON-LD. */
  readonly structuredData?: ApplicationStructuredData;
  /** Other paths that serve this page; responses keep `path` as the canonical URL. */
  readonly aliases?: ReadonlyArray<`/${string}`>;
}

const overview = `Manage invoices, proformas, payment tax documents, final invoices, credit notes, expenses and payments. Look up Czech companies in ARES, use templates and recurring issuance, export reports, and send PDF documents by email.

Kvitbit supports Czech and English, multiple currencies with CNB exchange rates, Czech QR Platba (SPAYD), and EPC QR codes for euro payments. Workspaces can use the non-VAT payer, VAT payer, or identified person tax regime.`;

export const sitePages: readonly PublicPage[] = [
  {
    path: "/",
    mirror: "/index.md",
    title: "Kvitbit",
    // Matches the SSR document title from `public.landing.documentTitle` (en).
    documentTitle: "Czech invoicing and expense management · Kvitbit",
    description: siteDescription,
    schemaType: ["SoftwareApplication", "WebApplication"],
    content: () => overview,
    structuredData: {
      applicationCategory: "BusinessApplication",
      operatingSystem: "Web, Android",
      // Free public SaaS with no paid tiers (PRODUCT.md).
      offers: { "@type": "Offer", price: "0", priceCurrency: "CZK" },
    },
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
- Source code: [Kvitbit on GitHub](${GITHUB_ORG_URL})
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

The source code and other repositories of the project are at [${GITHUB_ORG_URL}](${GITHUB_ORG_URL}).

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

The website and mobile web app measure page visits, time on page and page performance with PostHog EU. Analytics receive generalized page addresses without parameters or access tokens. Signed-in feature usage includes internal user and, where applicable, workspace IDs. Invoice contents and customer personal data stay out of analytics.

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

/** Developer docs from the shared registry; the web app renders the same pages as HTML. */
export const docPages: readonly PublicPage[] = Arr.map(DEVELOPER_DOCS, (doc) => ({
  path: doc.path,
  mirror: doc.mirror,
  title: doc.title,
  description: doc.description,
  schemaType: "TechArticle",
  content: (origin: string) => docBodyMarkdown({ origin })(doc),
}));

export const publicPages: readonly PublicPage[] = [...sitePages, ...docPages];

export const pageMarkdown = (origin: string) => (page: PublicPage) =>
  `# ${page.title}\n\n> ${page.description}\n\n${page.content(origin)}\n`;

const linkList = (origin: string, pages: ReadonlyArray<PublicPage>) =>
  Arr.join(
    Arr.map(pages, (page) => `- [${page.title}](${origin}${page.mirror}): ${page.description}`),
    "\n",
  );

const webMcpToolNames = (visibility: WebMcpVisibility) =>
  Arr.join(
    Arr.filterMap(webMcpTools, (tool) =>
      tool.visibility === visibility ? Result.succeed(tool.name) : Result.failVoid,
    ),
    ", ",
  );

export const llmsText = (origin: string) => `# Kvitbit

> ${siteDescription}

Base URL: ${origin}/

${overview}

Start with the [developer guides](${origin}${DOC_PAGES.developers.path}) or go directly to the [Kvitbit REST API reference](${origin}${DOC_PAGES.api.path}), [Kvitbit MCP server setup](${origin}${DOC_PAGES.mcp.path}), or [Kvitbit CLI guide](${origin}${DOC_PAGES.cli.path}).

## When to use Kvitbit

- Create Czech invoices for VAT payers or non-VAT payers. Issue proformas, payment tax documents for VAT advances, or credit notes to correct issued invoices.
- Look up a Czech company by IČO in ARES, record expenses, or export workspace reports as CSV.
- Generate invoices with QR Platba for CZK payments or EPC QR for EUR payments when a balance is due and the bank account has an IBAN.

Use [Remote MCP](${origin}${MCP_PATH}) over Streamable HTTP for workspace actions. Authorize the client with OAuth for the target workspace. In a supported browser, sign in and select the workspace to use the available [WebMCP tools](${origin}/docs/webmcp.md). For programmatic integrations, call the [REST API](${origin}/api/v1/openapi.json) with a scoped API key.

## Get started

${FREE_PROJECT_TEXT}

${Arr.join(
  Arr.map(ONBOARDING_STEPS, (step, index) => `${index + 1}. ${inlineMarkdown(origin)(step)}`),
  "\n",
)}

${inlineMarkdown(origin)(REGISTRATION_CHECK)}

${NO_HOSTED_SANDBOX_TEXT} To test an agent safely, run a [local Docker sandbox](${origin}/developers.md#local-sandbox) with \`docker compose\` from the [source repository](${SOURCE_REPOSITORY_URL}).

${inlineMarkdown(origin)(SANDBOX_CHECK)}

## Developer documentation

${linkList(origin, docPages)}

## Pages

${linkList(origin, sitePages)}

## Agent interfaces

- [Remote MCP](${origin}${MCP_PATH}): Streamable HTTP endpoint.
- [WebMCP](${origin}/docs/webmcp.md): Public tools: ${webMcpToolNames("public")}. Workspace tools after sign-in: ${webMcpToolNames("workspace")}.
- [REST API](${origin}/api/v1/openapi.json): OpenAPI document.
- [Webhook payloads](${origin}/api/v1/webhooks.schema.json): JSON Schema of every webhook event.
- [${REST_API_POLICY_TITLE}](${origin}${REST_API_POLICY_PATH}.md#versioning-and-deprecation)
- [API catalog](${origin}/.well-known/api-catalog): API endpoints and documentation.
- [AI catalog](${origin}/.well-known/ai-catalog.json): MCP server discovery.
- [MCP server card](${origin}${MCP_PATH}/server-card): MCP connection metadata.
- [Agent skills](${origin}/.well-known/agent-skills/index.json): Invoicing skill and digest.

## Optional

- [Full text](${origin}/llms-full.txt): Every developer guide and public page in Markdown.
- [Sitemap](${origin}/sitemap.xml): Public HTML pages.
- [Kvitbit on GitHub](${GITHUB_ORG_URL}): Source code and other repositories.
`;
