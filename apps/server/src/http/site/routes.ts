import {
  MCP_PATH,
  MCP_SERVER_NAME,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  REST_API_POLICY_PATH,
  REST_API_POLICY_TITLE,
  restApiPolicy,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { loadKvitbitEnv } from "../../config-contract";
import { HttpConfig } from "../config";
import { escapeHtml } from "./head";
import { llmsText, pageMarkdown, publicPages, siteDescription } from "./pages";
import {
  aiCatalogPath,
  apiCatalogPath,
  contentSignal,
  markdownHeaders,
  markdownType,
  pageLinks,
  restrictedPaths,
  serverCardPath,
  skillsIndexPath,
  textResponse,
} from "./response";

class SkillDigestFailed extends Schema.TaggedError<
  SkillDigestFailed,
  { readonly brand: unique symbol }
>()("SkillDigestFailed", { cause: Schema.Unknown }) {}

const skillName = "kvitbit-invoicing";
const skillPath = `/.well-known/agent-skills/${skillName}/SKILL.md`;
const skillDescription =
  "Use this skill when asked to draft a Czech invoice or proforma, look up a company by IČO in ARES, or track expenses in a Kvitbit workspace. For general bookkeeping outside Kvitbit, use the relevant accounting resources.";
const cardType = "application/mcp-server-card+json";
const legacyCardPath = "/.well-known/mcp/server-card.json";
const cardCors = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD",
  "access-control-allow-headers": "Content-Type, If-None-Match",
  "access-control-expose-headers": "ETag",
};
const cache = { "cache-control": "public, max-age=300" };
const cardCache = { "cache-control": "public, max-age=3600" };
const repositoryUrl = "https://github.com/KvitBit/KvitBit";

const skillMarkdown = (origin: string) => `---
name: ${skillName}
description: ${skillDescription}
---

# Kvitbit invoicing

## When to use this skill

Use this skill when the user asks to work in Kvitbit, for example "draft a Czech VAT invoice", "create a proforma", "look up this IČO in ARES", or "record this expense". For general bookkeeping or work in another accounting app, use the resources for that task.

## Draft an invoice

1. Use [the MCP documentation](${origin}/docs/mcp.md) to connect to \`${origin}${MCP_PATH}\` and request the scopes needed for the task.
2. Confirm the workspace and look up the contact. Use ARES to check Czech company details when you have an IČO.
3. Gather line items, currency, tax treatment, and dates. Create an invoice draft and show it to the user for review.
4. Issue or send a document only when the user requests that action and completes any required confirmation.

For browser automation, use the workspace tools available in the signed-in Kvitbit tab. For REST clients, see the [OpenAPI document](${origin}/api/v1/openapi.json).
`;

const skillIndex = (origin: string, digest: string) => ({
  $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
  skills: [
    {
      name: skillName,
      type: "skill-md",
      description: skillDescription,
      url: origin + skillPath,
      digest: `sha256:${digest}`,
    },
  ],
});

const apiCatalog = (origin: string) => ({
  linkset: [
    {
      anchor: origin + apiCatalogPath,
      item: [{ href: `${origin}/api/v1` }, { href: origin + MCP_PATH }],
    },
    {
      anchor: `${origin}/api/v1`,
      "service-desc": [{ href: `${origin}/api/v1/openapi.json`, type: "application/json" }],
      "service-doc": [{ href: origin + REST_API_POLICY_PATH, type: "text/html" }],
    },
    {
      anchor: origin + MCP_PATH,
      "service-doc": [{ href: `${origin}/docs/mcp`, type: "text/html" }],
      describedby: [{ href: origin + serverCardPath, type: cardType }],
    },
  ],
});

const aiCatalog = (origin: string) => ({
  specVersion: "0.9",
  entries: [
    {
      identifier: `urn:air:${new URL(origin).hostname}:mcp:kvitbit`,
      type: cardType,
      url: origin + serverCardPath,
    },
  ],
});

const serverCard = (origin: string, version: string) => ({
  $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
  name: `cz.kvitbit/${MCP_SERVER_NAME}`,
  title: "Kvitbit",
  description: siteDescription,
  version,
  websiteUrl: `${origin}/docs/mcp`,
  repository: { url: repositoryUrl, source: "github" },
  remotes: [
    {
      type: "streamable-http",
      url: origin + MCP_PATH,
      supportedProtocolVersions: MCP_SUPPORTED_PROTOCOL_VERSIONS,
    },
  ],
});

const robots = (origin: string, production: boolean) => {
  if (!production) return "User-agent: *\nDisallow: /\n";
  const disallow = Arr.map(["/api/", MCP_PATH, ...restrictedPaths], (path) =>
    path === "/i" || path === "/s" ? `Disallow: ${path}/` : `Disallow: ${path}`,
  );
  return Arr.join(
    [
      "User-agent: *",
      `Content-Signal: ${contentSignal}`,
      "Allow: /",
      `Allow: ${serverCardPath}`,
      ...disallow,
      "",
      `Sitemap: ${origin}/sitemap.xml`,
      "",
    ],
    "\n",
  );
};

const sitemap = (origin: string, production: boolean) => {
  const entries = production
    ? Arr.map(
        [...Arr.map(publicPages, ({ path }) => path), REST_API_POLICY_PATH],
        (path) => `  <url><loc>${origin}${path}</loc></url>`,
      )
    : [];
  return Arr.join(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...entries,
      "</urlset>",
      "",
    ],
    "\n",
  );
};

const markdownRoutes = (origin: string) => {
  const summary = llmsText(origin);
  const policy = `# ${REST_API_POLICY_TITLE}\n\n${Arr.join(restApiPolicy, "\n\n")}\n`;
  const full = Arr.join([summary, policy, ...Arr.map(publicPages, pageMarkdown(origin))], "\n");
  const headers = { ...cache, ...markdownHeaders };
  return [
    ["/llms.txt", textResponse(markdownType)(headers)(summary)] as const,
    ["/llms-full.txt", textResponse(markdownType)(headers)(full)] as const,
    [
      `${REST_API_POLICY_PATH}.md`,
      textResponse(markdownType)({
        ...headers,
        link: `<${origin}${REST_API_POLICY_PATH}>; rel="canonical"`,
      })(policy),
    ] as const,
    ...Arr.flatMap(publicPages, (page) => {
      const response = textResponse(markdownType)({
        ...headers,
        link: Arr.join(pageLinks(origin)(page), ", "),
      })(pageMarkdown(origin)(page));
      const aliases = Arr.map(page.aliases ?? [], (alias) => `${alias}.md` as const);
      return Arr.map([page.mirror, ...aliases], (path) => [path, response] as const);
    }),
  ];
};

const policyHtml = HttpServerResponse.html(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${REST_API_POLICY_TITLE} | Kvitbit</title>
  <link rel="alternate" type="text/markdown" href="${REST_API_POLICY_PATH}.md">
</head>
<body>
  <main>
    <h1>${REST_API_POLICY_TITLE}</h1>
    ${Arr.join(
      Arr.map(restApiPolicy, (paragraph) => `<p>${escapeHtml(paragraph)}</p>`),
      "\n    ",
    )}
    <p><a href="/api/v1/docs">API reference</a> · <a href="${REST_API_POLICY_PATH}.md">Markdown</a></p>
  </main>
</body>
</html>`).pipe(HttpServerResponse.setHeaders(cache));

const sha256Hex = (text: string) =>
  Effect.orDie(
    Effect.tryPromise({
      try: () => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
      catch: (cause) => SkillDigestFailed.make({ cause }),
    }),
  ).pipe(Effect.map((hash) => new Uint8Array(hash).toHex()));

// `*` only counts as the whole header; inside a list it is an opaque-tag character.
const matchesIfNoneMatch = (header: string | undefined, etag: string) =>
  header !== undefined &&
  (Str.trim(header) === "*" ||
    Arr.some(Str.split(header, ","), (tag) => {
      const trimmed = Str.trim(tag);
      return trimmed === etag || trimmed === `W/${etag}`;
    }));

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

// The card is static per deployment, so a content hash is a strong validator.
const cardRoute = Effect.fn("buildServerCardRoute")(function* (origin: string, version: string) {
  const body = yield* Effect.orDie(encodeJson(serverCard(origin, version)));
  const etag = `"${yield* sha256Hex(body)}"`;
  const headers = { ...cardCache, ...cardCors, etag };
  const ok = HttpServerResponse.text(body, { contentType: `${cardType}; charset=utf-8`, headers });
  const notModified = HttpServerResponse.empty({ status: 304, headers });
  return (request: HttpServerRequest.HttpServerRequest) =>
    matchesIfNoneMatch(request.headers["if-none-match"], etag) ? notModified : ok;
});

const discoveryRoutes = Effect.fn("buildSiteDiscovery")(function* (origin: string) {
  const markdown = skillMarkdown(origin);
  const digest = yield* sha256Hex(markdown);
  const json = (
    body: ReturnType<typeof apiCatalog | typeof aiCatalog | typeof skillIndex>,
    contentType: string,
  ) => HttpServerResponse.jsonUnsafe(body, { contentType, headers: cache });
  return [
    [
      apiCatalogPath,
      json(
        apiCatalog(origin),
        'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
      ),
    ],
    [aiCatalogPath, json(aiCatalog(origin), "application/ai-catalog+json; charset=utf-8")],
    [skillsIndexPath, json(skillIndex(origin, digest), "application/json; charset=utf-8")],
    [skillPath, textResponse(markdownType)({ ...cache, ...markdownHeaders })(markdown)],
  ] as const;
});

export const SiteDiscoveryRoutesLive = HttpRouter.use(
  Effect.fn("mountSiteDiscoveryRoutes")(function* (router: HttpRouter.HttpRouter) {
    const { appOrigin, version } = yield* HttpConfig;
    const production = (yield* loadKvitbitEnv) === "production";
    yield* router.add(
      "GET",
      "/robots.txt",
      Effect.succeed(
        textResponse("text/plain; charset=utf-8")(cache)(robots(appOrigin, production)),
      ),
    );
    yield* router.add(
      "GET",
      "/sitemap.xml",
      Effect.succeed(
        textResponse("application/xml; charset=utf-8")(cache)(sitemap(appOrigin, production)),
      ),
    );
    const preflight = Effect.succeed(HttpServerResponse.empty({ headers: cardCors }));
    yield* router.add("OPTIONS", serverCardPath, preflight);
    yield* router.add("OPTIONS", legacyCardPath, preflight);
    const respond = yield* cardRoute(appOrigin, version);
    const card = Effect.map(HttpServerRequest.HttpServerRequest, respond);
    yield* router.add("GET", serverCardPath, card);
    yield* router.add("GET", legacyCardPath, card);
    const discovery = yield* discoveryRoutes(appOrigin);
    yield* router.add("GET", REST_API_POLICY_PATH, Effect.succeed(policyHtml));
    for (const [path, response] of [...markdownRoutes(appOrigin), ...discovery]) {
      yield* router.add("GET", path, Effect.succeed(response));
    }
  }),
);
