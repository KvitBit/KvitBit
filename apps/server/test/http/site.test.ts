import { expect, test } from "bun:test";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import {
  ALL_SCOPES,
  DEVELOPER_DOCS,
  DOC_PAGES,
  docPageMarkdown,
  MCP_SUPPORTED_PROTOCOL_VERSIONS,
  RATE_LIMITS,
  READ_SCOPES,
  rateLimitText,
  SCOPE_AREAS,
} from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { validateServerRuntimeEnv } from "../../src/config-contract";
import { HttpConfigTest } from "../../src/http/config";
import { obtainiumImportUrl, releaseInfoKey } from "../../src/http/mobile/layout";
import { MobileStorage, MobileStorageLocal } from "../../src/http/mobile/storage";
import { injectHead } from "../../src/http/site/head";
import { publicPages, siteImage } from "../../src/http/site/pages";
import { SiteDiscoveryRoutesLive } from "../../src/http/site/routes";
import { emptySsrDeps } from "../../src/http/site/ssr";
import { makeStaticRoutesLayer, StaticRoutesLive } from "../../src/http/static";

const origin = "https://public.example";
// The old CLI page URL, as a link target or sitemap entry.
const cliRoot = /https:\/\/public\.example\/cli(?:\.md)?[)<]/;
const repoRoot = `${import.meta.dir}/../../../..`;
const ogImageSource = `${repoRoot}/assets/brand/web/og-image.png`;
const fixture =
  '<html><head><title>Default title</title><meta name="description" content="Default"><meta name="keywords" content="stale"><meta property="og:image" content="/stale.png"><link href="/index.md" type="text/markdown" rel="alternate"></head><body><!-- App shell --><div id="root"></div></body></html>';

const withSite = async (
  env: string,
  run: (request: (path: string, init?: RequestInit) => Promise<Response>) => Promise<void>,
  appOrigin = origin,
  renderSsr?: string,
) => {
  const files = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem>) =>
    Effect.runPromise(effect.pipe(Effect.provide(BunFileSystem.layer)));
  const root = await files(FileSystem.FileSystem.use((fs) => fs.makeTempDirectory()));
  const directory = `${root}/dist`;
  await files(FileSystem.FileSystem.use((fs) => fs.makeDirectory(directory)));
  if (renderSsr !== undefined) {
    await files(
      FileSystem.FileSystem.use((fs) =>
        fs
          .makeDirectory(`${root}/dist-ssr`)
          .pipe(Effect.andThen(fs.writeFileString(`${root}/dist-ssr/entry-server.js`, renderSsr))),
      ),
    );
  }
  await files(
    FileSystem.FileSystem.use((fs) => fs.writeFileString(`${directory}/index.html`, fixture)),
  );
  // Mirrors the brand bundle the web build copies into dist/assets/brand.
  await files(
    FileSystem.FileSystem.use((fs) =>
      fs
        .makeDirectory(`${directory}/assets/brand/web`, { recursive: true })
        .pipe(Effect.andThen(fs.copyFile(ogImageSource, `${directory}${siteImage.path}`))),
    ),
  );
  await files(
    FileSystem.FileSystem.use((fs) =>
      Effect.forEach(
        ["main.js", "main.css", "main.woff2"],
        (name) => fs.writeFileString(`${directory}/${name}`, "asset"),
        { concurrency: 1 },
      ),
    ),
  );
  const app = HttpRouter.toWebHandler(
    Layer.merge(SiteDiscoveryRoutesLive, StaticRoutesLive).pipe(
      Layer.provide(
        HttpConfigTest({
          appOrigin,
          pwaDir: Option.some(directory),
          webDir: Option.some(directory),
        }),
      ),
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: { KVITBIT_ENV: env, WEBMCP_ORIGIN_TRIAL_TOKENS: "abc=, def==" },
          }),
        ),
      ),
    ),
    { disableLogger: true },
  );
  try {
    await run((path, init) => app.handler(new Request(appOrigin + path, init)));
  } finally {
    await app.dispose();
    await files(
      FileSystem.FileSystem.use((fs) => fs.remove(root, { recursive: true, force: true })),
    );
  }
};

const sitePaths = [
  ["/", "/index.md"],
  ["/android", "/android.md"],
  ["/about", "/about.md"],
  ["/contact", "/contact.md"],
  ["/legal/privacy", "/legal/privacy.md"],
  ["/legal/terms", "/legal/terms.md"],
] as const;
const pages = [
  ...Arr.map(sitePaths, ([path]) => path),
  ...Arr.map(DEVELOPER_DOCS, (page) => page.path),
];
const markdown = [
  ...Arr.map(sitePaths, ([, mirror]) => mirror),
  ...Arr.map(DEVELOPER_DOCS, (page) => page.mirror),
];
const skillPath = "/.well-known/agent-skills/kvitbit-invoicing/SKILL.md";
const skillDescriptionLine = /^description: ([^\n]+)$/m;
const endpoints = [
  ...Arr.map(markdown, (path) => [path, "text/markdown"] as const),
  ["/privacy.md", "text/markdown"],
  ["/llms.txt", "text/markdown"],
  ["/llms-full.txt", "text/markdown"],
  ["/robots.txt", "text/plain"],
  ["/sitemap.xml", "application/xml"],
  ["/.well-known/api-catalog", "application/linkset+json"],
  ["/.well-known/ai-catalog.json", "application/ai-catalog+json"],
  ["/mcp/server-card", "application/mcp-server-card+json"],
  ["/.well-known/mcp.json", "application/json"],
  ["/.well-known/mcp/server-card.json", "application/mcp-server-card+json"],
  ["/.well-known/agent-skills/index.json", "application/json"],
  [skillPath, "text/markdown"],
] as const;

test("discovery routes take precedence over static mounts for GET and HEAD", () =>
  withSite("production", async (request) => {
    for (const [path, type] of endpoints) {
      const get = await request(path);
      const head = await request(path, { method: "HEAD" });
      expect(get.status).toBe(200);
      expect(get.headers.get("content-type")).toContain(type);
      expect(await get.text()).not.toContain("App shell");
      expect(head.status).toBe(200);
      expect(head.headers.get("content-type")).toBe(get.headers.get("content-type"));
      expect(head.headers.get("content-length")).toBe(get.headers.get("content-length"));
      expect(await head.text()).toBe("");
    }
    for (const path of ["/api/missing", "/mcp/missing", "/.well-known/missing"]) {
      expect((await request(path)).status).toBe(404);
    }
    const card = await (await request("/mcp/server-card")).json();
    expect(await (await request("/.well-known/mcp/server-card.json")).json()).toEqual(card);
    expect(card).toMatchObject({
      $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
      name: "cz.kvitbit/kvitbit",
      remotes: [{ type: "streamable-http", url: `${origin}/mcp` }],
    });
    const guide = await (await request("/docs/mcp.md")).text();
    expect(guide).toContain("OAuth 2.1 for one workspace");
    expect(guide).toContain("templates_set_schedule");
    // `/cli` was dropped, not redirected: the CLI guide lives only under `/docs`.
    for (const path of ["/cli", "/cli.md"]) {
      expect((await request(path, { redirect: "manual" })).status).toBe(404);
    }
    for (const path of ["/docs/cli", "/docs/cli.md"]) {
      expect((await request(path)).status).toBe(200);
    }
    const skills = await (await request("/.well-known/agent-skills/index.json")).json();
    const skill = await (await request(skillPath)).arrayBuffer();
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", skill)).toHex();
    const skillMarkdown = new TextDecoder().decode(skill);
    const description = Str.match(skillMarkdown, skillDescriptionLine).pipe(
      Option.getOrUndefined,
    )?.[1];
    expect(description).toContain("Use this skill when asked to draft a Czech invoice or proforma");
    expect(description).toContain("general bookkeeping outside Kvitbit");
    expect(skills).toMatchObject({
      $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
      skills: [
        {
          description,
          url: origin + skillPath,
          digest: `sha256:${digest}`,
        },
      ],
    });
    expect(skillMarkdown).toContain("## When to use this skill\n");
    expect(skillMarkdown).toContain('"look up this IČO in ARES"');
    expect(skillMarkdown).toContain("For general bookkeeping or work in another accounting app");
    expect(await (await request("/llms.txt")).text()).toContain(`Base URL: ${origin}/`);
    expect(await (await request("/llms-full.txt")).text()).toContain(
      "kvitbit_create_invoice_draft",
    );
  }));

test("publishes when to use Kvitbit and how to connect in both discovery files", () =>
  withSite("production", async (request) => {
    const discoveryFiles = await Promise.all(
      Arr.map(["/llms.txt", "/llms-full.txt"], async (path) => (await request(path)).text()),
    );
    for (const discovery of discoveryFiles) {
      for (const path of ["/developers", "/docs/api", "/docs/mcp", "/docs/cli"]) {
        expect(discovery).toContain(`](${origin}${path})`);
      }
      const [, whenToUse = ""] = Str.split(discovery, "## When to use Kvitbit\n");
      const [section] = Str.split(whenToUse, "\n## ");
      for (const guidance of [
        "VAT payers or non-VAT payers",
        "proformas, payment tax documents for VAT advances, or credit notes",
        "IČO in ARES",
        "record expenses",
        "reports as CSV",
        "QR Platba for CZK payments or EPC QR for EUR payments",
        `[Remote MCP](${origin}/mcp) over Streamable HTTP`,
        "OAuth for the target workspace",
        "sign in and select the workspace to use the available [WebMCP tools]",
        `[REST API](${origin}/api/v1/openapi.json) with a scoped API key`,
      ]) {
        expect(section).toContain(guidance);
      }
    }
  }));

test("registration aliases lead to the canonical sign-up form", () =>
  withSite("production", async (request) => {
    for (const alias of ["/register", "/signup"]) {
      const response = await request(`${alias}?next=https://other.example`, { redirect: "manual" });
      expect(response.status).toBe(308);
      expect(response.headers.get("location")).toBe("/sign-up");
      expect((await request(alias, { method: "HEAD" })).status).toBe(308);
    }
    expect((await request("/sign-up")).status).toBe(200);
  }));

const onboardingFacts = [
  "Kvitbit is a free personal project",
  "no pricing tiers, no sales form, and no paid plan",
  `[Sign up](${origin}/sign-up)`,
  "POST /api/v1/workspaces/{workspaceId}/api-keys",
  `[OAuth server metadata](${origin}/.well-known/oauth-authorization-server)`,
  `[dynamic client registration](${origin}/api/auth/oauth2/register)`,
  "invalid_client_metadata",
  "[local sandbox readiness](http://localhost:8080/readyz)",
  "[local sign-up](http://localhost:8080/sign-up)",
  "`/onboarding`",
  "Workspace Settings → API keys (`/w/<workspace-slug>/settings/api-keys`",
  "Workspace owners and admins create keys from a signed-in session",
  "`Authorization: Bearer <key>`",
  "`kvb_<key id>_<secret>`",
  "no hosted write sandbox API",
  `${origin}/developers.md#local-sandbox`,
];

const sandboxEnvLines = [
  "BETTER_AUTH_SECRET=$(openssl rand -hex 32)",
  "KVITBIT_ENV=development",
  "KVITBIT_EMAIL_MODE=smtp",
  "KVITBIT_SMTP_URL=smtp://mailpit:1025",
  "KVITBIT_SECRETS_KEYS=k1:$(openssl rand -base64 32)",
  "KVITBIT_SECRETS_ACTIVE_KID=k1",
];

const requiredAuthSecret = /BETTER_AUTH_SECRET: \$\{BETTER_AUTH_SECRET:\?/;

/** Compose `${...}` interpolation, spelled without a template placeholder. */
const composeVar = (expression: string): string => `\${${expression}}`;

const readRepoFile = (path: string) =>
  Effect.runPromise(
    FileSystem.FileSystem.use((fs) => fs.readFileString(`${repoRoot}/${path}`)).pipe(
      Effect.provide(BunFileSystem.layer),
    ),
  );

test("publishes free self-serve onboarding and the local sandbox in llms.txt and MCP docs", () =>
  withSite("production", async (request) => {
    for (const path of ["/llms.txt", "/llms-full.txt"]) {
      const discovery = await (await request(path)).text();
      const [, start = ""] = Str.split(discovery, "## Get started\n");
      const [section] = Str.split(start, "\n## ");
      for (const fact of [...onboardingFacts, "`docker compose`"]) {
        expect(section).toContain(fact);
      }
    }
    const mcp = await (await request("/docs/mcp.md")).text();
    for (const fact of [
      `[Sign up](${origin}/sign-up)`,
      "always act on a real workspace",
      `${origin}/developers.md#local-sandbox`,
    ]) {
      expect(mcp).toContain(fact);
    }
  }));

test("documents API key scopes and a local sandbox that matches docker-compose.yml", () =>
  withSite("production", async (request) => {
    const guide = await (await request("/developers.md")).text();
    for (const fact of Arr.filter(
      onboardingFacts,
      (line) => !Str.includes("#local-sandbox")(line),
    )) {
      expect(guide).toContain(fact);
    }
    const auth = await (await request("/docs/auth.md")).text();
    for (const fact of [
      `\`read\` (Read only): the ${READ_SCOPES.length} \`<area>:read\` scopes`,
      `\`read_write\` (Read and write): all ${ALL_SCOPES.length} scopes`,
      "`custom` (Custom): only the scopes you select",
      "`write` includes `read`",
      "an API key cannot create keys",
      ...Arr.map(SCOPE_AREAS, (area) => `| \`${area}\` | \`${area}:read\` | \`${area}:write\` |`),
    ]) {
      expect(auth).toContain(fact);
    }
    expect(READ_SCOPES).toHaveLength(SCOPE_AREAS.length);
    expect(ALL_SCOPES).toHaveLength(SCOPE_AREAS.length * 2);

    const [, sandbox = ""] = Str.split(guide, "## Local sandbox\n");
    for (const fact of [
      "no hosted write sandbox API",
      "https://github.com/KvitBit/KvitBit",
      `cat > .env <<EOF\n${Arr.join(sandboxEnvLines, "\n")}\nEOF\n`,
      "docker compose up -d --build",
      "docker run -d --name mailpit --network kvitbit_default -p 8025:8025 axllent/mailpit",
      "docker compose logs -f kvitbit",
      "`docker rm -f mailpit` and then `docker compose down -v`",
      "`docker-compose.yml` refuses to run without `BETTER_AUTH_SECRET`",
      "`http://localhost:8080/sign-up`",
      "Mailpit inbox at `http://localhost:8025`",
      "Do not copy `.env.example` to `.env`",
      "`KVITBIT_PORT=8081` and `APP_ORIGIN=http://localhost:8081`",
      "No Docker?",
    ]) {
      expect(sandbox).toContain(fact);
    }
    // The server's console mailer logs no message body, so the guide must not promise one.
    expect(sandbox).not.toContain("appears in `docker compose logs");
    // The commands above must keep matching the compose file they describe.
    const compose = await readRepoFile("docker-compose.yml");
    for (const contract of [
      "\n  kvitbit:\n",
      'command: ["server"]',
      `"${composeVar("KVITBIT_PORT:-8080")}:8080"`,
      "name: kvitbit\n",
      `KVITBIT_ENV: ${composeVar("KVITBIT_ENV:-")}`,
      `KVITBIT_EMAIL_MODE: ${composeVar("KVITBIT_EMAIL_MODE:-")}`,
      `KVITBIT_SMTP_URL: ${composeVar("KVITBIT_SMTP_URL:-")}`,
      `APP_ORIGIN: ${composeVar("APP_ORIGIN:-")}`,
      `KVITBIT_SECRETS_KEYS: ${composeVar("KVITBIT_SECRETS_KEYS:-")}`,
      `KVITBIT_SECRETS_ACTIVE_KID: ${composeVar("KVITBIT_SECRETS_ACTIVE_KID:-")}`,
    ]) {
      expect(compose).toContain(contract);
    }
    expect(compose).toMatch(requiredAuthSecret);
    for (const name of ["DATABASE_URL", "DATABASE_URL_UNPOOLED", "DATABASE_MIGRATION_URL"]) {
      expect(compose).toContain(`$\{${name}:-`);
    }
    expect(await readRepoFile(".gitignore")).toContain("\n.env\n");

    // The documented .env, applied over compose's fixed NODE_ENV=production, passes the
    // server's runtime config contract with the local defaults the guide describes.
    const sandboxEnv = Rec.fromEntries(
      Arr.map(Arr.append(sandboxEnvLines, "NODE_ENV=production"), (line): [string, string] => {
        const [name = "", value = ""] = Str.split(line, "=");
        return [name, name === "BETTER_AUTH_SECRET" ? "sandbox-secret" : value];
      }),
    );
    const databaseUrl = "postgres://kvitbit_app:kvitbit_app@postgres:5432/kvitbit";
    expect(validateServerRuntimeEnv({ ...sandboxEnv, DATABASE_URL: databaseUrl })).toMatchObject({
      ok: true,
      value: {
        env: "development",
        appOrigin: "http://localhost:8080",
        email: { mode: "smtp" },
        blob: { driver: "local" },
        botProtection: { mode: "none" },
      },
    });
    const { KVITBIT_ENV: _, ...withoutDevelopment } = sandboxEnv;
    expect(validateServerRuntimeEnv({ ...withoutDevelopment, DATABASE_URL: databaseUrl }).ok).toBe(
      false,
    );
  }));

test("publishes the developer portal in Markdown, discovery files, and the sitemap", () =>
  withSite("production", async (request) => {
    const guide = await (await request("/developers.md")).text();
    expect(guide).toStartWith(`# ${DOC_PAGES.developers.title}\n`);
    for (const fact of [
      "`/api/v1`",
      "`/mcp`",
      "WebMCP",
      "Workspace Settings → API keys",
      "`kvb_<key id>_<secret>`",
      `${origin}/api/v1/docs`,
      `${origin}/api/v1/openapi.json`,
      `${origin}/api/v1/webhooks.schema.json`,
      `${origin}/.well-known/api-catalog`,
      "https://github.com/KvitBit",
      ...Arr.map(Arr.drop(DEVELOPER_DOCS, 1), (page) => `(${origin}${page.mirror})`),
    ]) {
      expect(guide).toContain(fact);
    }
    expect(guide).not.toContain("no separate sandbox");
    const api = await (await request("/docs/api.md")).text();
    for (const limit of Rec.values(RATE_LIMITS)) {
      expect(api).toContain(`| ${limit.applies} | ${rateLimitText(limit)} | ${limit.per} |`);
    }
    for (const path of ["/llms.txt", "/llms-full.txt"]) {
      const discovery = await (await request(path)).text();
      for (const page of DEVELOPER_DOCS) {
        expect(discovery).toContain(
          `- [${page.title}](${origin}${page.mirror}): ${page.description}`,
        );
      }
      expect(discovery).toContain("(https://github.com/KvitBit)");
    }
    const full = await (await request("/llms-full.txt")).text();
    const sitemap = await (await request("/sitemap.xml")).text();
    for (const page of DEVELOPER_DOCS) {
      const md = await (await request(page.mirror)).text();
      expect(md).toBe(docPageMarkdown({ origin })(page));
      expect(full).toContain(Str.trimEnd(md));
      expect(sitemap).toContain(`<loc>${origin}${page.path}</loc>`);
      const html = await (await request(page.path)).text();
      expect(html).toContain(`<title>${page.title}</title>`);
      expect(html).toContain(
        `<link rel="alternate" type="text/markdown" href="${origin}${page.mirror}">`,
      );
      expect(html).toContain('"@type":"TechArticle"');
      const negotiated = await request(page.path, { headers: { accept: "text/markdown" } });
      expect(await negotiated.text()).toBe(md);
    }
    // Developer guides come before the other public pages in the full text.
    const [beforeAbout = ""] = Str.split(full, "# About Kvitbit");
    expect(beforeAbout).toContain(`# ${DOC_PAGES.developers.title}`);
  }));

test("publishes the REST versioning policy in discovery and public docs", () =>
  withSite("production", async (request) => {
    const discovery = await (await request("/llms.txt")).text();
    expect(discovery).toContain(
      `[REST API versioning and deprecation](${origin}/docs/api.md#versioning-and-deprecation)`,
    );
    const policyMarkdown = await (await request("/docs/api.md")).text();
    expect(policyMarkdown).toContain("\n## Versioning and deprecation\n");
    for (const fact of [
      "90 days",
      "Breaking changes",
      "Deprecation (RFC 9745)",
      "Sunset (RFC 8594)",
    ]) {
      expect(policyMarkdown).toContain(fact);
    }
    const catalog = await (await request("/.well-known/api-catalog")).text();
    expect(catalog).toContain(`"href":"${origin}/docs/api"`);
    expect(catalog).toContain(`"href":"${origin}/docs/carddav.md"`);
  }));

test("public pages negotiate Markdown and publish route metadata", () =>
  withSite("production", async (request) => {
    for (const [index, path] of pages.entries()) {
      const html = await request(path);
      expect(html.status).toBe(200);
      expect(html.headers.has("x-robots-tag")).toBe(false);
      expect(html.headers.get("vary")).toBe("Accept");
      expect(html.headers.get("origin-trial")).toBe("abc=, def==");
      expect(html.headers.get("link")).toContain(`<${origin}${path}>; rel="canonical"`);
      expect(html.headers.get("link")).toContain('rel="api-catalog"');
      const body = await html.text();
      expect(body).not.toContain("Default title");
      expect(body).toContain(`<link rel="canonical" href="${origin}${path}">`);
      expect(body).toContain('type="application/ld+json"');
      expect(Str.match(/<title>/g)(body).pipe(Option.getOrUndefined)).toHaveLength(1);
      expect(body).not.toContain("stale");
      const image = `${origin}/assets/brand/web/og-image.png`;
      for (const tag of [
        '<meta property="og:type" content="website">',
        `<meta property="og:image" content="${image}">`,
        '<meta property="og:image:width" content="1200">',
        '<meta property="og:image:height" content="630">',
        '<meta property="og:image:alt" content="Kvitbit: Invoicing for Czech IT professionals, by Czech IT professionals.',
        '<meta name="twitter:card" content="summary_large_image">',
        `<meta name="twitter:image" content="${image}">`,
        '<meta name="twitter:image:alt" content="Kvitbit: Invoicing for Czech IT professionals,',
        '<meta name="keywords" content="Czech invoicing, ',
      ]) {
        expect(body).toContain(tag);
      }
      const md = await request(path, { headers: { accept: "text/markdown" } });
      expect(md.headers.get("vary")).toBe("Accept");
      expect(md.headers.get("x-robots-tag")).toBe("noindex");
      expect(md.headers.get("origin-trial")).toBeNull();
      expect(await md.text()).toBe(await (await request(markdown[index] ?? "")).text());
    }
    const cases = [
      ["text/html,application/xhtml+xml,*/*;q=0.8", "text/html"],
      ["*/*", "text/html"],
      ["text/*", "text/html"],
      ["text/markdown;q=0.8,text/html;q=0.8", "text/html"],
      ["text/markdown;q=0.8,text/html;q=0.4", "text/markdown"],
      ["text/markdown;q=0,*/*;q=1", "text/html"],
      ["text/markdown;q=0.2,text/html;q=0,*/*", "text/markdown"],
      ["text/markdown;charset=utf-8,text/html;q=0.5", "text/markdown"],
      ["text/markdown;charset=ascii,text/html;q=0.5", "text/html"],
    ] as const;
    for (const [accept, type] of cases) {
      const response = await request("/", { method: "HEAD", headers: { accept } });
      expect(response.headers.get("content-type")).toContain(type);
      expect(await response.text()).toBe("");
    }
  }));

const keywordsPattern = /<meta name="keywords" content="([^"]+)">/;
const jsonLdPattern = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/;
const JsonLdGraph = Schema.Struct({
  "@context": Schema.Literal("https://schema.org"),
  "@graph": Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
});
const jsonLd = (html: string) =>
  Effect.runPromise(
    Schema.decodeEffect(Schema.fromJsonString(JsonLdGraph))(
      jsonLdPattern.exec(html)?.[1] ?? "null",
    ),
  );
const graphNode = (graph: typeof JsonLdGraph.Type, type: string) =>
  Arr.findFirst(graph["@graph"], (node) => node["@type"] === type).pipe(Option.getOrUndefined);
const expectedOrganization = {
  "@type": "Organization",
  "@id": `${origin}/#organization`,
  name: "Kvitbit",
  url: origin,
  logo: `${origin}/assets/brand/web/icon-512.png`,
  contactPoint: {
    "@type": "ContactPoint",
    email: "support@kvitbit.com",
    contactType: "customer support",
  },
  address: { "@type": "PostalAddress", addressCountry: "CZ" },
};

test("homepage has a descriptive title and WebApplication JSON-LD for a free app", () =>
  withSite("production", async (request) => {
    const body = await (await request("/")).text();
    expect(body).toContain("<title>Czech invoicing and expense management · Kvitbit</title>");
    expect(body).toContain(
      '<meta property="og:title" content="Czech invoicing and expense management · Kvitbit">',
    );
    expect(await (await request("/index.md")).text()).toStartWith("# Kvitbit\n");
    const keywords = keywordsPattern.exec(body)?.[1] ?? "";
    expect(keywords).toStartWith("Czech invoicing, expense management, ");
    expect(keywords).toContain("QR Platba");
    expect(await jsonLd(body)).toEqual({
      "@context": "https://schema.org",
      "@graph": [
        {
          "@type": ["SoftwareApplication", "WebApplication"],
          name: "Kvitbit",
          description: expect.stringContaining("Czech invoicing and expense management"),
          url: `${origin}/`,
          image: `${origin}/assets/brand/web/og-image.png`,
          keywords,
          publisher: { "@id": `${origin}/#organization` },
          applicationCategory: "BusinessApplication",
          operatingSystem: "Web, Android",
          offers: { "@type": "Offer", price: "0", priceCurrency: "CZK" },
        },
        expectedOrganization,
      ],
    });
    const docs = await jsonLd(await (await request("/docs/mcp")).text());
    expect(graphNode(docs, "TechArticle")).not.toHaveProperty("offers");
  }));

test("the developer portal and REST reference describe the same API", () =>
  withSite("production", async (request) => {
    for (const [path, title] of [
      ["/developers", "Kvitbit API documentation and developer guides"],
      ["/docs/api", "Kvitbit REST API reference"],
    ] as const) {
      const body = await (await request(path)).text();
      expect(body).toContain(`<title>${title}</title>`);
      expect(body).toContain(`<meta property="og:title" content="${title}">`);
      expect(body).toContain(`<meta property="og:url" content="${origin}${path}">`);
      expect(graphNode(await jsonLd(body), "TechArticle")).toMatchObject({
        headline: title,
        url: origin + path,
        inLanguage: "en",
        about: {
          "@type": "WebAPI",
          name: "Kvitbit REST API",
          url: `${origin}/api/v1`,
          documentation: `${origin}/docs/api`,
        },
      });
    }
  }));

test("every public page publishes the project Organization without a legal entity", () =>
  withSite("production", async (request) => {
    for (const path of [...pages, "/privacy"]) {
      const graph = await jsonLd(await (await request(path)).text());
      expect(graph["@graph"]).toHaveLength(2);
      expect(graphNode(graph, "Organization")).toEqual(expectedOrganization);
      const [primary] = graph["@graph"];
      expect(primary?.["publisher"]).toEqual({ "@id": `${origin}/#organization` });
    }
    const about = await jsonLd(await (await request("/about")).text());
    expect(graphNode(about, "AboutPage")).toMatchObject({ url: `${origin}/about` });
    const contact = await jsonLd(await (await request("/contact")).text());
    expect(graphNode(contact, "ContactPage")).toMatchObject({ url: `${origin}/contact` });
  }));

test("publishes the CLI guide in Markdown under /docs/cli", () =>
  withSite("production", async (request) => {
    const md = await (await request("/docs/cli.md")).text();
    expect(md).toStartWith(`# ${DOC_PAGES.cli.title}\n`);
    for (const fact of [
      "npm install -g @kvitbit/cli",
      "brew install kvitbit/tap/kvitbit",
      "KVITBIT_API_KEY",
    ]) {
      expect(md).toContain(fact);
    }
    expect(await (await request("/llms.txt")).text()).toContain(`(${origin}/docs/cli.md)`);
    for (const path of ["/developers.md", "/llms.txt", "/llms-full.txt", "/sitemap.xml"]) {
      expect(await (await request(path)).text()).not.toMatch(cliRoot);
    }
  }));

test("publishes the about, contact, and privacy trust pages", () =>
  withSite("production", async (request) => {
    const sitemap = await (await request("/sitemap.xml")).text();
    const discovery = await (await request("/llms.txt")).text();
    for (const [path, mirror, heading] of [
      ["/about", "/about.md", "# About Kvitbit"],
      ["/contact", "/contact.md", "# Contact Kvitbit"],
      ["/legal/privacy", "/legal/privacy.md", "# Kvitbit privacy policy"],
    ] as const) {
      const md = await (await request(mirror)).text();
      expect(md).toStartWith(`${heading}\n`);
      expect(md).toContain("support@kvitbit.com");
      const page = Arr.findFirst(publicPages, (entry) => entry.path === path).pipe(
        Option.getOrThrow,
      );
      expect(page.content(origin).length).toBeGreaterThanOrEqual(500);
      const negotiated = await request(path, { headers: { accept: "text/markdown" } });
      expect(negotiated.headers.get("content-type")).toContain("text/markdown");
      expect(await negotiated.text()).toBe(md);
      expect(sitemap).toContain(`<loc>${origin}${path}</loc>`);
      expect(discovery).toContain(`(${origin}${mirror})`);
    }
    for (const path of ["/about.md", "/contact.md"]) {
      expect(await (await request(path)).text()).toContain("https://github.com/KvitBit");
    }
    expect(await (await request("/about.md")).text()).toContain("independent personal project");
    expect(sitemap).not.toContain(`<loc>${origin}/privacy</loc>`);

    // /privacy serves the privacy page directly; crawlers get the canonical /legal/privacy.
    const alias = await request("/privacy");
    expect(alias.status).toBe(200);
    expect(alias.headers.get("link")).toContain(`<${origin}/legal/privacy>; rel="canonical"`);
    const aliasHtml = await alias.text();
    expect(aliasHtml).toContain(`<link rel="canonical" href="${origin}/legal/privacy">`);
    expect(aliasHtml).toContain("<title>Kvitbit privacy policy</title>");
    const privacyMd = await (await request("/legal/privacy.md")).text();
    const aliasMd = await request("/privacy.md");
    expect(aliasMd.headers.get("link")).toContain(`<${origin}/legal/privacy>; rel="canonical"`);
    expect(await aliasMd.text()).toBe(privacyMd);
    const negotiated = await request("/privacy", { headers: { accept: "text/markdown" } });
    expect(await negotiated.text()).toBe(privacyMd);
  }));

test("homepage social metadata survives the SSR title splice", () =>
  withSite(
    "production",
    async (request) => {
      const body = await (await request("/", { headers: { "accept-language": "en" } })).text();
      expect(body).toContain('<html lang="en"');
      expect(Str.match(/<title\b/g)(body).pipe(Option.getOrUndefined)).toHaveLength(1);
      expect(body).toContain(
        "<title data-eui>Czech invoicing and expense management · Kvitbit</title>",
      );
      expect(body).toContain(`<link rel="canonical" href="${origin}/">`);
      expect(body).toContain(`<meta property="og:image" content="${origin}${siteImage.path}">`);
      expect(body).toContain('<meta name="twitter:card" content="summary_large_image">');
    },
    origin,
    `export const renderSsr = async () => ({
      html: "<main>landing</main>",
      head: "<title data-eui>Czech invoicing and expense management · Kvitbit</title>",
      hydration: "{}",
      locale: "en",
      style: "elegant",
    });`,
  ));

test("the social card is served as a PNG from the brand bundle", () =>
  withSite("production", async (request) => {
    const response = await request(siteImage.path);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    const bytes = new Uint8Array(await response.arrayBuffer());
    expect(bytes.byteLength).toBe(Bun.file(ogImageSource).size);
    const view = new DataView(bytes.buffer);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([siteImage.width, siteImage.height]);
  }));

test("the web index.html template keeps lang and gains social metadata", async () => {
  const template = await Bun.file(`${repoRoot}/apps/web/index.html`).text();
  const home = Arr.findFirst(publicPages, (page) => page.path === "/").pipe(Option.getOrThrow);
  const html = await Effect.runPromise(injectHead(template, home, origin));
  expect(html).toContain('<html lang="cs"');
  expect(html).toContain(`<link rel="canonical" href="${origin}/">`);
  expect(html).toContain('<meta property="og:type" content="website">');
  expect(html).toContain(`<meta property="og:image" content="${origin}${siteImage.path}">`);
  expect(Str.match(/<title>/g)(html).pipe(Option.getOrUndefined)).toHaveLength(1);
});

test("head markers replace defaults and JSON-LD safely represents less-than signs", async () => {
  const html = await Effect.runPromise(
    injectHead(
      '<head><meta charset="utf-8"><!-- kvitbit:head-meta:start --><title>Default</title><!-- kvitbit:head-meta:end --></head>',
      {
        title: "</script>$&",
        description: "A < B",
        path: "/",
        mirror: "/index.md",
        schemaType: "WebApplication",
        content: () => "",
      },
      origin,
    ),
  );
  expect(html).toContain('<meta charset="utf-8">');
  expect(html).not.toContain("Default");
  expect(html).toContain("<title>&lt;/script&gt;$&amp;</title>");
  expect(html).toContain('"name":"\\u003c/script>$&"');
});

test("only production advertises public URLs and private routes opt out of indexing", async () => {
  await withSite("production", async (request) => {
    const robots = await (await request("/robots.txt")).text();
    expect(robots).toContain(`Sitemap: ${origin}/sitemap.xml`);
    expect(robots).toContain("Content-Signal: ai-train=yes, search=yes, ai-input=yes");
    const sitemap = await (await request("/sitemap.xml")).text();
    for (const page of pages) {
      expect(sitemap).toContain(`<loc>${origin}${page}</loc>`);
    }
    for (const path of ["/i/token", "/s/token"]) {
      const response = await request(path);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("x-robots-tag")).toBe("noindex");
    }
    for (const path of [
      "/w/workspace",
      "/app/page",
      "/login",
      "/account/settings",
      "/invite/token",
      "/auth/verify/example-token",
      "/check-email?email=example@example.test",
      "/onboarding",
    ]) {
      expect((await request(path)).headers.get("x-robots-tag")).toBe("noindex");
    }
  });
  await withSite("preview", async (request) => {
    expect(await (await request("/robots.txt")).text()).toBe("User-agent: *\nDisallow: /\n");
    expect(await (await request("/sitemap.xml")).text()).not.toContain("<loc>");
  });
});

const serverCardPaths = [
  "/mcp/server-card",
  "/.well-known/mcp/server-card.json",
  "/.well-known/mcp.json",
] as const;

test("all server card URLs support cross-origin conditional requests", () =>
  withSite("production", async (request) => {
    await Promise.all(
      Arr.map(serverCardPaths, async (path) => {
        const client = "https://agent.example";
        const response = await request(path, { headers: { origin: client } });
        expect(response.headers.get("access-control-allow-origin")).toBe("*");
        expect(response.headers.get("access-control-expose-headers")).toBe("ETag");
        const preflight = await request(path, {
          method: "OPTIONS",
          headers: {
            origin: client,
            "access-control-request-method": "GET",
            "access-control-request-headers": "if-none-match",
          },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
        expect(preflight.headers.get("access-control-allow-methods")).toContain("GET");
        expect(preflight.headers.get("access-control-allow-headers")).toContain("If-None-Match");
      }),
    );
  }));

const cardSchemaUrl =
  /^https:\/\/static\.modelcontextprotocol\.io\/schemas\/v1\/server-card\.schema\.json$/;
const cardName = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/;
const versionRange = /^[\^~><=]|[*xX]$/;
const remoteUrl = /^https?:\/\/[^\s]+$/;
const strongEtag = /^"[0-9a-f]{64}"$/;
const cardRecord = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown));
const cardFields = Schema.decodeUnknownEffect(
  Schema.Struct({
    $schema: Schema.String,
    name: Schema.String,
    title: Schema.String,
    description: Schema.String,
    version: Schema.String,
    websiteUrl: Schema.String,
    repository: Schema.Struct({ url: Schema.String, source: Schema.String }),
    remotes: Schema.Array(
      Schema.Struct({
        type: Schema.String,
        url: Schema.String,
        supportedProtocolVersions: Schema.Array(Schema.String),
      }),
    ),
  }),
);
const between = (value: string, min: number, max: number) =>
  value.length >= min && value.length <= max;

// Mirrors $defs.ServerCard in modelcontextprotocol/experimental-ext-server-card @ 28db12c9.
test("server cards satisfy the MCP Server Card v1 schema constraints", () =>
  withSite("production", async (request) => {
    for (const path of serverCardPaths) {
      const raw = await (await request(path)).json();
      const card = cardFields(raw).pipe(Effect.runSync);
      const keys = cardRecord(raw).pipe(Effect.runSync, Rec.keys);
      expect(Arr.sort(keys, Str.Order)).toEqual([
        "$schema",
        "description",
        "name",
        "remotes",
        "repository",
        "title",
        "version",
        "websiteUrl",
      ]);
      expect(card.$schema).toMatch(cardSchemaUrl);
      expect(between(card.name, 3, 200)).toBe(true);
      expect(card.name).toMatch(cardName);
      expect(between(card.title, 1, 100)).toBe(true);
      expect(between(card.description, 1, 100)).toBe(true);
      expect(between(card.version, 1, 255)).toBe(true);
      expect(card.version).not.toMatch(versionRange);
      expect(card.websiteUrl).toBe(`${origin}/docs/mcp`);
      expect(new URL(card.websiteUrl).origin).toBe(origin);
      expect(card.repository).toEqual({
        url: "https://github.com/KvitBit/KvitBit",
        source: "github",
      });
      expect(card.remotes).toEqual([
        {
          type: "streamable-http",
          url: `${origin}/mcp`,
          supportedProtocolVersions: [...MCP_SUPPORTED_PROTOCOL_VERSIONS],
        },
      ]);
      expect(card.remotes[0]?.url).toMatch(remoteUrl);
    }
  }));

test("server cards carry a strong ETag and answer If-None-Match with 304", () =>
  withSite("production", async (request) => {
    const etags = new Set<string>();
    for (const path of serverCardPaths) {
      for (const method of ["GET", "HEAD"]) {
        const response = await request(path, { method });
        const etag = response.headers.get("etag");
        expect(response.status).toBe(200);
        expect(etag).toMatch(strongEtag);
        expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
        etags.add(etag ?? "");
        for (const ifNoneMatch of [etag ?? "", `W/${etag}`, `"other", ${etag}`, "*"]) {
          const cached = await request(path, { method, headers: { "if-none-match": ifNoneMatch } });
          expect(cached.status).toBe(304);
          expect(cached.headers.get("etag")).toBe(etag);
          expect(cached.headers.get("cache-control")).toBe("public, max-age=3600");
          expect(cached.headers.get("access-control-allow-origin")).toBe("*");
          expect(await cached.text()).toBe("");
        }
        for (const stale of ['"stale"', '"a,*,b"']) {
          const miss = await request(path, { method, headers: { "if-none-match": stale } });
          expect(miss.status).toBe(200);
        }
      }
    }
    expect(etags.size).toBe(1);
  }));

test("robots.txt allows public discovery documents within restricted paths", () =>
  withSite("production", async (request) => {
    const robots = await (await request("/robots.txt")).text();
    expect(robots).toContain("Disallow: /api/\n");
    expect(robots).toContain("Allow: /api/v1/openapi.json\n");
    expect(robots).toContain("Allow: /api/openapi.json\n");
    expect(robots).toContain("Allow: /mcp/server-card\n");
    expect(robots).not.toContain("Disallow: /.well-known");
    expect(robots).toContain("Disallow: /mcp\n");
  }));

test("server card identity stays bounded when deployed on a long hostname", () => {
  const label = Str.repeat(63)("a");
  const appOrigin = `https://${label}.${label}.${label}.example`;
  return withSite(
    "production",
    async (request) => {
      const response = await request("/mcp/server-card");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        name: "cz.kvitbit/kvitbit",
        websiteUrl: `${appOrigin}/docs/mcp`,
        remotes: [{ url: `${appOrigin}/mcp` }],
      });
    },
    appOrigin,
  );
});

test("public aliases identify the canonical page and other SPA pages are noindex", () =>
  withSite("production", async (request) => {
    await Promise.all(
      Arr.map(
        [
          ["/index.html", "/"],
          ["/docs/mcp/", "/docs/mcp"],
          ["/developers/", "/developers"],
          ["/android/", "/android"],
          ["/about/", "/about"],
          ["/contact/", "/contact"],
          ["/privacy", "/legal/privacy"],
          ["/privacy/", "/legal/privacy"],
          ["/legal/privacy/", "/legal/privacy"],
          ["/legal/terms/", "/legal/terms"],
        ] as const,
        async ([alias, canonical]) => {
          const response = await request(alias);
          expect(response.status).toBe(200);
          expect(response.headers.get("link")).toContain(
            `<${origin}${canonical}>; rel="canonical"`,
          );
          expect(await response.text()).toContain(`href="${origin}${canonical}"`);
        },
      ),
    );
    const fallback = await request("/sign-in");
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get("x-robots-tag")).toBe("noindex");
    expect(await fallback.text()).toContain("App shell");
  }));

test("unknown web paths return a negotiated 404", () =>
  withSite("production", async (request) => {
    const path = "/some-path-that-does-not-exist";
    const markdownError = await request(path, { headers: { accept: "text/markdown" } });
    expect(markdownError.status).toBe(404);
    expect(markdownError.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(markdownError.headers.get("vary")).toBe("Accept");
    const body = await markdownError.text();
    expect(body.length).toBeGreaterThanOrEqual(20);
    expect(body).toContain("404");
    for (const link of ["/llms.txt", "/sitemap.xml", "/developers", "/docs/mcp", "/api/v1/docs"]) {
      expect(body).toContain(`](${link})`);
    }

    const html = await request(path, { headers: { accept: "text/html" } });
    expect(html.status).toBe(404);
    expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(html.headers.get("vary")).toBe("Accept");
    expect(html.headers.get("x-robots-tag")).toBe("noindex");
    expect(await html.text()).toContain("App shell");
  }));

test("web route validation preserves supported routes and assets", () =>
  withSite("production", async (request) => {
    const headers = { accept: "text/markdown" };
    for (const path of [
      "/",
      "/docs/mcp",
      "/developers",
      "/sign-in",
      "/w/acme/documents",
      "/w/acme/account?tab=profile",
      "/i/test-token",
      "/s/test-token",
      "/invite/test-token",
      "/oauth/consent",
      "/oauth/consent?consent_id=example",
      "/consent/example",
      "/onboarding",
      "/error/not-found",
      "/main.js",
    ]) {
      expect((await request(path, { headers })).status).toBe(200);
    }
    for (const path of ["/w/acme/missing", "/account/missing", "/sign-in/missing"]) {
      expect((await request(path, { headers })).status).toBe(404);
    }
  }));

test("HTML 404 retains SSR and cookie-aware caching", () =>
  withSite(
    "production",
    async (request) => {
      const response = await request("/missing-page?source=test", {
        headers: { accept: "text/html", cookie: "test=1" },
      });
      expect(response.status).toBe(404);
      expect(response.headers.get("vary")).toBe("Accept, Cookie");
      expect(response.headers.get("cache-control")).toBe("private, no-cache");
      expect(await response.text()).toContain("<main>/missing-page?source=test</main>");
    },
    origin,
    `export const renderSsr = async (input) => ({
      html: "<main>" + input.path + "</main>",
      head: "",
      hydration: "{}",
      locale: "en",
      style: "elegant",
    });`,
  ));

test("HEAD preserves the negotiated 404 headers", () =>
  withSite("production", async (request) => {
    for (const accept of ["text/html", "text/markdown"]) {
      const response = await request("/missing-page", { method: "HEAD", headers: { accept } });
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toBe(`${accept}; charset=utf-8`);
      expect(response.headers.get("vary")).toBe("Accept");
      expect(await response.text()).toBe("");
    }
  }));

test("WebMCP origin trial headers accompany HTML for GET and HEAD", () =>
  withSite("production", async (request) => {
    for (const method of ["GET", "HEAD"]) {
      for (const path of [...pages, "/w/example", "/app/", "/app/documents"]) {
        const response = await request(path, { method });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/html");
        expect(response.headers.get("origin-trial")).toBe("abc=, def==");
      }
      for (const path of [
        "/api/missing",
        "/mcp",
        "/mcp/server-card",
        "/docs/mcp.md",
        "/main.js",
        "/main.css",
        "/main.woff2",
        "/app/main.js",
      ]) {
        expect((await request(path, { method })).headers.has("origin-trial")).toBe(false);
      }
    }
  }));

test("/android HTML exposes the latest APK link for Obtainium when a release is published", async () => {
  const files = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem>) =>
    Effect.runPromise(effect.pipe(Effect.provide(BunFileSystem.layer)));
  const directory = await files(FileSystem.FileSystem.use((fs) => fs.makeTempDirectory()));
  const mobileDir = await files(FileSystem.FileSystem.use((fs) => fs.makeTempDirectory()));
  try {
    await files(
      FileSystem.FileSystem.use((fs) => fs.writeFileString(`${directory}/index.html`, fixture)),
    );
    const staticWithMobile = makeStaticRoutesLayer((config) =>
      Effect.map(MobileStorage, (mobileStorage) => ({
        mobileStorage: Option.some(mobileStorage),
        ssrDeps: emptySsrDeps(config),
      })),
    );
    const app = HttpRouter.toWebHandler(
      Layer.merge(SiteDiscoveryRoutesLive, staticWithMobile).pipe(
        Layer.provide(
          HttpConfigTest({
            appOrigin: origin,
            pwaDir: Option.some(directory),
            webDir: Option.some(directory),
          }),
        ),
        Layer.provide(MobileStorageLocal(mobileDir)),
        Layer.provide(
          ConfigProvider.layer(ConfigProvider.fromEnv({ env: { KVITBIT_ENV: "production" } })),
        ),
      ),
      { disableLogger: true },
    );
    try {
      const before = await (await app.handler(new Request(`${origin}/android`))).text();
      expect(before).not.toContain("/api/mobile/releases/");

      const infoPath = `${mobileDir}/${releaseInfoKey("0.1.0")}`;
      const encodeJson = Schema.encodeResult(Schema.fromJsonString(Schema.Unknown));
      await files(
        FileSystem.FileSystem.use((fs) =>
          fs.makeDirectory(`${mobileDir}/mobile/releases/0.1.0`, { recursive: true }).pipe(
            Effect.andThen(
              fs.writeFileString(
                infoPath,
                Result.getOrThrow(
                  encodeJson({
                    version: "0.1.0",
                    versionCode: 1000,
                    releasedAt: "2026-11-29T16:00:00.000Z",
                    apkUrl: "/api/mobile/releases/0.1.0/apk",
                    apkSha256: Str.repeat(64)("a"),
                    sizeBytes: 12345,
                    signingCertSha256: "AA:BB",
                    minAndroidSdk: 28,
                    obtainiumUrl: obtainiumImportUrl(origin),
                  }),
                ),
              ),
            ),
          ),
        ),
      );

      const after = await (await app.handler(new Request(`${origin}/android`))).text();
      expect(after).toContain(
        '<noscript><a href="/api/mobile/releases/0.1.0/apk">Download Kvitbit 0.1.0 APK</a></noscript>',
      );
    } finally {
      await app.dispose();
    }
  } finally {
    await files(
      FileSystem.FileSystem.use((fs) =>
        fs
          .remove(directory, { recursive: true, force: true })
          .pipe(Effect.andThen(fs.remove(mobileDir, { recursive: true, force: true }))),
      ),
    );
  }
});

test("/android SSR receives an empty release when mobile storage is absent", () =>
  withSite(
    "development",
    async (request) => {
      const html = await (await request("/android")).text();
      expect(html).toContain('{"_tag":"AndroidRelease","release":null}');
    },
    origin,
    `export const renderSsr = async ({ initialData }) => ({ html: "", head: "", hydration: JSON.stringify(initialData), locale: "en", style: "light" });`,
  ));
