import { describe, expect, test } from "bun:test";
import { ConfigView, ReleaseInfo, SCOPE_AREAS } from "@kvitbit/api-contract";
import { I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import type { Failure } from "../../src/app/api";
import * as Android from "../../src/page/public/android.etsx";
import * as ErrorPage from "../../src/page/public/error.etsx";
import * as Landing from "../../src/page/public/landing.etsx";
import * as Legal from "../../src/page/public/legal.etsx";
import { anonymous, ctxFor, renderPath, signedIn, WS } from "../support";

const sampleFailure = (tag = "Unavailable"): Failure => ({
  tag,
  surface: "banner",
  text: { key: "error.unknown" },
  issues: [],
  retryable: true,
  staleRevision: false,
  freshBotProof: false,
  requestId: null,
});

const sampleConfig = (signUp = true): ConfigView =>
  Effect.runSync(
    Schema.decodeEffect(ConfigView)({
      version: "1.0.0",
      botProtection: "altcha",
      uploads: {
        attachment: { maxBytes: 1024, types: ["application/pdf"] },
        brandingImage: { maxBytes: 1024, types: ["image/png"] },
        themeJson: { maxBytes: 1024 },
      },
      features: { signUp, mcp: true, apiKeys: true },
    }),
  );

const sampleRelease: ReleaseInfo = Effect.runSync(
  Schema.decodeEffect(ReleaseInfo)({
    version: "1.2.3",
    versionCode: 10203,
    releasedAt: "2026-11-20T10:00:00Z",
    apkUrl: "/api/mobile/releases/1.2.3/apk",
    apkSha256: "aaaa1111bbbb2222",
    sizeBytes: 15_728_640,
    signingCertSha256: "cccc3333dddd4444",
    minAndroidSdk: 26,
    obtainiumUrl: "obtainium://add/https://kvitbit.com/api/mobile/releases/latest",
  }),
);

describe("Landing page (Screen 01)", () => {
  test("init loads config with seq=1 and ignores stale seq replies", () => {
    const ctx = ctxFor({ route: { _tag: "Landing" }, locale: "en", session: anonymous });
    const first = Landing.init({ _tag: "Landing" }, ctx);
    expect(first.model.config._tag).toBe("Loading");
    expect(first.commands?.length).toBe(1);

    // Stale seq=99 must be ignored
    const stale = Landing.update(
      first.model,
      Landing.Message.GotConfig({ seq: 99, config: sampleConfig(false) }),
      ctx,
    );
    expect(stale.model.config._tag).toBe("Loading");

    // Current seq=1 succeeds
    const loaded = Landing.update(
      first.model,
      Landing.Message.GotConfig({ seq: 1, config: sampleConfig(false) }),
      ctx,
    );
    expect(loaded.model.config._tag).toBe("Loaded");
    if (loaded.model.config._tag !== "Loaded") throw new Error("Expected Loaded");
    expect(loaded.model.config.data.features.signUp).toBe(false);
  });

  test("SSR renders landing in cs and en with Persuade hero and feature cards", async () => {
    const cs = await renderPath("/", { locale: "cs", session: anonymous });
    expect(cs.html).toContain('data-slot="landing-hero"');
    expect(cs.html).toContain("kb-pattern");
    expect(cs.html).toContain("kvitbit-lockup-horizontal");
    expect(cs.html).toContain("/sign-up");
    expect(cs.html).toContain("/android");
    expect(cs.html).toContain("/app/");
    expect(cs.html).toContain('href="/developers"');
    expect(cs.html).toContain('href="https://github.com/KvitBit"');

    const en = await renderPath("/", { locale: "en", session: anonymous });
    expect(en.html).toContain("Start for free");
    expect(en.html).toContain('href="/developers"');
    expect(en.html).toContain('href="https://github.com/KvitBit"');

    for (const [html, tagline, heading] of [
      [cs.html, "Buď si kvit", "Fakturace pro české živnostníky a malé firmy"],
      [en.html, "Stay square", "Invoicing for Czech freelancers and small companies"],
    ] as const) {
      expect(html).toMatch(new RegExp(`data-slot="landing-tagline"[^>]*>${tagline}</span>`));
      expect(html).toMatch(new RegExp(`data-slot="landing-title"[^>]*>${heading}</h1>`));
      expect(Str.split(html, heading)).toHaveLength(2);
    }
  });

  test("SSR document title names the product and the footer links to GitHub", async () => {
    for (const [locale, title] of [
      ["cs", "Fakturace pro české IT profesionály · Kvitbit"],
      ["en", "Invoicing for Czech IT professionals · Kvitbit"],
    ] as const) {
      const rendered = await renderPath("/", { locale, session: anonymous });
      expect(rendered.title).toBe(title);
      expect(rendered.html).toContain(
        '<a href="https://github.com/KvitBit" target="_blank" rel="noopener noreferrer">GitHub</a>',
      );
    }
  });
});

describe("Legal page (Screen 01)", () => {
  test("renders terms and privacy in both cs and en", async () => {
    const termsEn = await renderPath("/legal/terms", { locale: "en", session: anonymous });
    expect(termsEn.title).toContain("Terms of service");
    expect(termsEn.html).toContain("Terms of service");
    expect(termsEn.html).toContain("/legal/privacy");

    const privacyCs = await renderPath("/legal/privacy", { locale: "cs", session: anonymous });
    expect(privacyCs.title).toContain("Ochrana osobních údajů");
    expect(privacyCs.html).toContain("GDPR");

    const ctx = ctxFor({ route: { _tag: "Legal", page: "terms" }, locale: "en" });
    const init = Legal.init({ _tag: "Legal", page: "terms" }, ctx);
    expect(init.model.kind).toBe("terms");
  });
});

const mainOpen = /<main\b[^>]*>/;
const anyTag = /<[^>]*>/g;
const whitespace = /\s+/g;

const h1Pattern = /<h1[^>]*>([^<]*)<\/h1>/;
const h1Text = (html: string) => Str.trim(h1Pattern.exec(html)?.[1] ?? "");

/** Visible text of the page's `<main>`, with tags removed and whitespace collapsed. */
const mainText = (html: string) => {
  const [, afterOpen = ""] = Str.split(html, mainOpen);
  const [main = ""] = Str.split(afterOpen, "</main>");
  return Str.trim(Str.replace(whitespace, " ")(Str.replace(anyTag, " ")(main)));
};

describe("Trust pages", () => {
  const cases = [
    ["/about", { cs: "O projektu Kvitbit", en: "About Kvitbit" }],
    ["/contact", { cs: "Kontakt", en: "Contact" }],
    ["/legal/privacy", { cs: "Ochrana osobních údajů", en: "Privacy policy" }],
    ["/privacy", { cs: "Ochrana osobních údajů", en: "Privacy policy" }],
  ] as const;

  test("render in every locale with a heading, at least 500 characters and the support address", async () => {
    for (const [path, titles] of cases) {
      const texts = new Set<string>();
      for (const locale of I18n.LOCALES) {
        const page = await renderPath(path, { locale, session: anonymous });
        const heading = h1Text(page.html);
        expect(heading).not.toBe("");
        expect(page.title).toContain(heading);
        // pl, sk, uk and vi headings are pinned by the distinct-text check below, not by wording.
        const expected = locale === "cs" || locale === "en" ? titles[locale] : heading;
        expect(heading).toBe(expected);
        expect(mainText(page.html).length).toBeGreaterThanOrEqual(500);
        expect(page.html).toContain('href="mailto:support@kvitbit.com"');
        texts.add(mainText(page.html));
      }
      // Each locale has its own copy: no page falls back to another language.
      expect(texts.size).toBe(I18n.LOCALES.length);
    }
  });

  test("about and contact describe a personal project and link to GitHub", async () => {
    for (const [locale, phrase] of [
      ["cs", "nezávislý osobní projekt"],
      ["en", "independent personal project"],
    ] as const) {
      const about = await renderPath("/about", { locale, session: anonymous });
      expect(about.html).toContain(phrase);
      for (const path of ["/about", "/contact"]) {
        const page = await renderPath(path, { locale, session: anonymous });
        expect(page.html).toContain('href="https://github.com/KvitBit"');
      }
    }
  });

  test("the public footer links to about, contact, and privacy", async () => {
    for (const [locale, about, contact] of [
      ["cs", "O projektu", "Kontakt"],
      ["en", "About", "Contact"],
    ] as const) {
      const { html } = await renderPath("/", { locale, session: anonymous });
      const [, footer = ""] = Str.split(html, "<footer");
      expect(footer).toContain(`<a href="/about">${about}</a>`);
      expect(footer).toContain(`<a href="/contact">${contact}</a>`);
      expect(footer).toContain('href="/legal/privacy"');
    }
  });
});

describe("Android Download page (Screen 03)", () => {
  test("init fetches release, handles failure/retry, stale-seq, and copy toast", () => {
    const ctx = ctxFor({ route: { _tag: "AndroidDownload" }, locale: "en", session: anonymous });
    const first = Android.init({ _tag: "AndroidDownload" }, ctx);
    expect(first.model.release._tag).toBe("Loading");

    // Stale seq ignored
    const stale = Android.update(
      first.model,
      Android.Message.GotRelease({ seq: 42, release: sampleRelease }),
      ctx,
    );
    expect(stale.model.release._tag).toBe("Loading");

    // Failure -> Retry bumps seq to 2
    const failed = Android.update(
      first.model,
      Android.Message.FailedRelease({ seq: 1, failure: sampleFailure() }),
      ctx,
    );
    expect(failed.model.release._tag).toBe("Failed");

    const retried = Android.update(failed.model, Android.Message.ClickedRetry(), ctx);
    expect(retried.model.release._tag).toBe("Loading");
    if (retried.model.release._tag !== "Loading") throw new Error("Expected Loading");
    expect(retried.model.release.seq).toBe(2);

    const loaded = Android.update(
      retried.model,
      Android.Message.GotRelease({ seq: 2, release: sampleRelease }),
      ctx,
    );
    expect(loaded.model.release._tag).toBe("Loaded");

    const copied = Android.update(loaded.model, Android.Message.CopiedValue({ ok: true }), ctx);
    expect(copied.outMessage?._tag).toBe("Toast");

    // 404 NoRelease resolves cleanly to Loaded(null) without entering Failed state
    const empty = Android.update(first.model, Android.Message.NoRelease({ seq: 1 }), ctx);
    expect(empty.model.release._tag).toBe("Loaded");
    if (empty.model.release._tag !== "Loaded") throw new Error("Expected Loaded");
    expect(empty.model.release.data).toBeNull();
  });

  test("SSR renders /android with Obtainium redirect URL targeting com.kvitbit.app and /app/ PWA link", async () => {
    const { html, title } = await renderPath("/android", { locale: "en", session: anonymous });
    expect(title).toContain("Kvitbit for Android");
    expect(html).toContain("Obtainium");
    expect(html).toContain("https://apps.obtainium.imranr.dev/redirect?r=");
    expect(html).toContain("com.kvitbit.app");
    expect(html).toContain('href="/app/"');
  });
});

describe("Error pages (Screen 03)", () => {
  test("renders 404, 403 no_access, 500 server, and offline states", async () => {
    const notFound = await renderPath("/no/such/page", { locale: "en", session: anonymous });
    expect(notFound.html).toContain("404");
    expect(notFound.html).toContain("Page not found");

    const noAccess = await renderPath("/w/unknown-workspace/documents", {
      locale: "en",
      session: signedIn,
    });
    expect(noAccess.html).toContain("403");
    expect(noAccess.html).toContain("No access");
    expect(noAccess.html).toContain("Novák Design");

    const ctx = ctxFor({
      route: { _tag: "Error", kind: "server" },
      locale: "cs",
      session: anonymous,
    });
    const init = ErrorPage.init({ _tag: "Error", kind: "server" }, ctx);
    expect(ErrorPage.title(init.model, ctx)).toContain("Něco se pokazilo");
    const retried = ErrorPage.update(init.model, ErrorPage.Message.ClickedRetry(), ctx);
    expect(retried.outMessage?._tag).toBe("ReloadSession");
  });
});

describe("MCP documentation", () => {
  test("renders the public docs in Czech and English without a session", async () => {
    const cs = await renderPath("/docs/mcp", { locale: "cs", session: anonymous });
    const en = await renderPath("/docs/mcp", { locale: "en", session: anonymous });
    expect(cs.title).toContain("Kvitbit MCP");
    expect(en.title).toContain("Kvitbit MCP documentation");
    expect(en.html).toContain("<h1>Kvitbit MCP documentation</h1>");
    expect(cs.html).toContain("<h1>Kvitbit MCP — dokumentace</h1>");
    expect(en.html).toContain("/.well-known/oauth-protected-resource/mcp");
    expect(en.html).toContain("create_draft");
    expect(en.html).toContain("kvitbit://workspace");
    expect(en.html).toContain("/api/v1/openapi.json");
    expect(en.html).toContain("/llms.txt");
  });

  test("points agents to free sign-up and the local sandbox in both locales", async () => {
    const cs = await renderPath("/docs/mcp", { locale: "cs", session: anonymous });
    const en = await renderPath("/docs/mcp", { locale: "en", session: anonymous });
    for (const page of [cs, en]) {
      expect(page.html).toContain('href="/sign-up"');
      expect(page.html).toContain('href="/developers#get-started"');
      expect(page.html).toContain("Authorization: Bearer &lt;");
    }
    expect(en.html).toContain("Kvitbit is a free personal project");
    expect(en.html).toContain("no hosted write sandbox API");
    expect(cs.html).toContain("Kvitbit je bezplatný osobní projekt");
    expect(cs.html).toContain("nemá hostované sandboxové API pro zápis");
  });
});

describe("Developer portal", () => {
  const heading = "Kvitbit Developers — API &amp; MCP Documentation";

  test("renders the public portal in every locale without a session", async () => {
    for (const locale of I18n.LOCALES) {
      const page = await renderPath("/developers", { locale, session: anonymous });
      expect(page.title).toContain(heading);
      expect(page.html).toContain(`<h1>${heading}</h1>`);
      expect(Str.split(page.html, "<h1")).toHaveLength(2);
      for (const link of [
        'href="/api/v1/docs"',
        'href="/api/v1/openapi.json"',
        'href="/docs/mcp"',
        'href="/.well-known/api-catalog"',
        'href="/docs/api"',
        'href="https://github.com/KvitBit"',
        'href="/sign-in?returnTo=%2F"',
        'href="/cli"',
      ]) {
        expect(page.html).toContain(link);
      }
      for (const text of ["/api/v1", "/mcp", "WebMCP", "settings/api-keys", "kvb_"]) {
        expect(page.html).toContain(text);
      }
    }
  });

  test("explains free self-serve onboarding, key scopes, and the local sandbox", async () => {
    for (const locale of I18n.LOCALES) {
      const page = await renderPath("/developers", { locale, session: anonymous });
      for (const text of [
        'id="get-started"',
        'href="/sign-up"',
        'href="#sandbox"',
        'href="https://github.com/KvitBit/KvitBit"',
        "/sign-up",
        "/onboarding",
        "/w/&lt;workspace-slug&gt;/settings/api-keys",
        "Authorization: Bearer &lt;",
        "git clone https://github.com/KvitBit/KvitBit.git",
        "cat &gt; .env &lt;&lt;EOF",
        "BETTER_AUTH_SECRET=$(openssl rand -hex 32)",
        "KVITBIT_ENV=development",
        "KVITBIT_EMAIL_MODE=smtp",
        "KVITBIT_SMTP_URL=smtp://mailpit:1025",
        "docker compose up -d --build",
        "docker run -d --name mailpit --network kvitbit_default -p 8025:8025 axllent/mailpit",
        "docker compose logs -f kvitbit",
        "docker rm -f mailpit",
        "docker compose down -v",
        "http://localhost:8025",
        "docker-compose.yml",
        "http://localhost:8080/sign-up",
        ...Arr.map(SCOPE_AREAS, (area) => `<code>${area}</code>`),
      ]) {
        expect(page.html).toContain(text);
      }
    }
    const en = await renderPath("/developers", { locale: "en", session: anonymous });
    for (const text of [
      "Kvitbit is a free personal project",
      "no pricing tiers, no sales form, and no paid plan",
      "read (Read only): the 10 &lt;area&gt;:read scopes.",
      "read_write (Read and write): all 20 scopes.",
      "custom (Custom): only the scopes you select.",
      "no hosted write sandbox API",
    ]) {
      expect(en.html).toContain(text);
    }
    expect(en.html).not.toContain("no separate sandbox");
    const cs = await renderPath("/developers", { locale: "cs", session: anonymous });
    for (const text of [
      "Kvitbit je bezplatný osobní projekt",
      "read (Jen čtení): 10 oprávnění &lt;oblast&gt;:read.",
      "read_write (Čtení i zápis): všech 20 oprávnění.",
      "nemá hostované sandboxové API pro zápis",
    ]) {
      expect(cs.html).toContain(text);
    }
  });

  test("states the rate limits the server enforces", async () => {
    const en = await renderPath("/developers", { locale: "en", session: anonymous });
    for (const limit of [
      "API key: 600 requests per minute.",
      "Signed-in user: 1,200 requests per minute.",
      "MCP access granted through OAuth: 300 requests per minute.",
      "120 requests per minute per IP",
      "Before general availability, a breaking change can also ship within a major version",
    ]) {
      expect(en.html).toContain(limit);
    }
  });

  test("links a signed-in member straight to the API keys settings", async () => {
    const page = await renderPath("/developers", { locale: "en", session: signedIn });
    expect(page.html).toContain(`href="/w/${WS}/settings/api-keys"`);
    expect(page.html).not.toContain('href="/sign-in?returnTo=%2F"');
  });
});

describe("CLI page", () => {
  const sections = ["install", "configuration", "commands", "scripting", "resources"];

  test("renders install, configuration, commands, and exit codes in cs and en", async () => {
    for (const [locale, subtitle] of [
      ["cs", "Doklady, kontakty a náklady z příkazové řádky."],
      ["en", "Documents, contacts, and expenses from your terminal."],
    ] as const) {
      const page = await renderPath("/cli", { locale, session: anonymous });
      expect(page.title).toContain("Kvitbit CLI");
      expect(page.html).toContain("<h1>Kvitbit CLI</h1>");
      expect(Str.split(page.html, "<h1")).toHaveLength(2);
      expect(page.html).toContain(subtitle);
      expect(mainText(page.html).length).toBeGreaterThanOrEqual(500);
      for (const id of sections) {
        expect(page.html).toContain(`id="${id}"`);
        expect(page.html).toContain(`href="#${id}"`);
      }
      for (const text of [
        "npm install -g @kvitbit/cli",
        "npx @kvitbit/cli",
        "brew install kvitbit/tap/kvitbit",
        "~/.config/kvitbit/config.json",
        "$XDG_CONFIG_HOME/kvitbit/config.json",
        "0600",
        "kvb_&lt;id",
        "kvitbit config set --workspace &lt;uuid&gt;",
        "KVITBIT_API_KEY",
        "KVITBIT_WORKSPACE_ID",
        "KVITBIT_BASE_URL",
        "https://kvitbit.com",
        "--api-key &lt;key&gt;",
        "--workspace &lt;uuid&gt;",
        "--base-url &lt;url&gt;",
        "kvitbit config set | show | clear",
        "kvitbit workspaces get [&lt;id&gt;]",
        "kvitbit registry lookup &lt;ico&gt;",
        "kvitbit contacts list | get | create | from-ico | update | archive",
        "kvitbit documents list | get | create | issue",
        "kvitbit expenses list | get | create | update | delete",
        "--api-key-stdin",
        "http://localhost:8080",
        'id="commands-reference"',
        "kvitbit contacts update &lt;id&gt; --if-match &lt;revision&gt;",
        "kvitbit expenses update &lt;id&gt; --if-match &lt;revision&gt; --input",
        "kvitbit expenses delete &lt;id&gt; --if-match &lt;revision&gt;",
        "kvitbit documents issue &lt;draft-id&gt; --if-match &lt;revision&gt;",
        "kvitbit documents create --input &lt;json|@file&gt; [--idempotency-key &lt;key&gt;]",
        "kvitbit expenses create --input &lt;json|@file&gt; [--idempotency-key &lt;key&gt;]",
        "--idempotency-key",
        'href="/developers#api-keys"',
        'href="/developers"',
        'href="/api/v1/docs"',
        'href="/cli.md"',
        'href="https://github.com/KvitBit"',
      ]) {
        expect(page.html).toContain(text);
      }
    }
  });

  test("lists the exit codes 0 to 5 with their HTTP mapping", async () => {
    const page = await renderPath("/cli", { locale: "en", session: anonymous });
    for (const code of ["0", "1", "2", "3", "4", "5"]) {
      expect(page.html).toMatch(new RegExp(`<dt><code[^>]*>${code}</code></dt>`));
    }
    for (const text of [
      "HTTP 401 or 403",
      "HTTP 404, 409, 412, or 428",
      "HTTP 429, 5xx, or transport",
    ]) {
      expect(page.html).toContain(text);
    }
  });
});
