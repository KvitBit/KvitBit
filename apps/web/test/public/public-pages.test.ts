import { describe, expect, test } from "bun:test";
import { ConfigView, DEVELOPER_DOCS, ReleaseInfo } from "@kvitbit/api-contract";
import { I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import type { Failure, FailureTag } from "../../src/app/api";
import * as Android from "../../src/page/public/android";
import * as ErrorPage from "../../src/page/public/error";
import * as Landing from "../../src/page/public/landing";
import * as Legal from "../../src/page/public/legal";
import { anonymous, ctxFor, mainText, renderPath, signedIn } from "../support";

const sampleFailure = (tag: FailureTag = "Unavailable"): Failure => ({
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

const mainRegion = /<main\b[^>]*>.*?<\/main>/s;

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

    for (const [html, tagline] of [
      [cs.html, "Buď si kvit"],
      [en.html, "Stay square"],
    ] as const) {
      expect(html).toMatch(new RegExp(`data-slot="landing-tagline"[^>]*>${tagline}</span>`));
    }
  });

  test("the main invoice guide stays readable without JavaScript in every locale", async () => {
    for (const locale of I18n.LOCALES) {
      const { html } = await renderPath("/", { locale, session: anonymous });
      // Track the SSR main region independently of the external scanner's page extraction.
      const main = mainRegion.exec(html)?.[0] ?? "";
      const text = mainText(main);
      expect(text.length).toBeGreaterThanOrEqual(1800);
      expect(text.length / main.length).toBeGreaterThanOrEqual(0.1);
    }
  });

  test("public pages and every developer guide have direct anchors and server-rendered text", async () => {
    const { html } = await renderPath("/", { session: anonymous });
    const paths = [
      "/about",
      "/contact",
      "/android",
      ...Arr.map(DEVELOPER_DOCS, (page) => page.path),
    ];
    for (const path of paths) {
      expect(html).toMatch(new RegExp(`<a\\b[^>]*href="${path}"`));
      const page = await renderPath(path, { session: anonymous });
      expect(mainText(page.html).length).toBeGreaterThanOrEqual(500);
    }
  });

  test("the SSR title and single H1 identify Kvitbit and both workflows in every locale", async () => {
    const hero = {
      cs: {
        topic: "Fakturace a evidence výdajů pro české podnikatele",
        subtitle:
          "Živnostníci a malé firmy mohou zdarma vystavovat faktury, evidovat výdaje a přikládat účtenky.",
      },
      en: {
        topic: "Czech invoicing and expense management",
        subtitle:
          "Freelancers and small businesses can issue invoices, record expenses and attach receipts for free.",
      },
      pl: {
        topic: "Fakturowanie i zarządzanie wydatkami w Czechach",
        subtitle:
          "Freelancerzy i małe firmy mogą bezpłatnie wystawiać faktury, rejestrować wydatki i dołączać paragony.",
      },
      sk: {
        topic: "Fakturácia a evidencia výdavkov v Česku",
        subtitle:
          "Živnostníci a malé firmy môžu zadarmo vystavovať faktúry, evidovať výdavky a prikladať účtenky.",
      },
      uk: {
        topic: "Виставлення рахунків та облік витрат у Чехії",
        subtitle:
          "Фрилансери й малі підприємства можуть безкоштовно виставляти рахунки, обліковувати витрати й додавати чеки.",
      },
      vi: {
        topic: "Lập hóa đơn và quản lý chi phí tại Séc",
        subtitle:
          "Người làm tự do và doanh nghiệp nhỏ có thể lập hóa đơn, ghi lại chi phí và đính kèm biên lai miễn phí.",
      },
    };
    for (const locale of I18n.LOCALES) {
      const rendered = await renderPath("/", { locale, session: anonymous });
      const { topic, subtitle } = hero[locale];
      expect(rendered.title).toBe(`${topic} · Kvitbit`);
      expect(rendered.html).toContain(`>${subtitle}</p>`);
      expect(Str.split(rendered.html, "<h1")).toHaveLength(2);
      expect(rendered.html).toContain(`data-slot="landing-title">Kvitbit · ${topic}</h1>`);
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

const h1Pattern = /<h1[^>]*>([^<]*)<\/h1>/;
const h1Text = (html: string) => Str.trim(h1Pattern.exec(html)?.[1] ?? "");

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
        expect(mainText(page.html).length).toBeGreaterThanOrEqual(500);
        expect(page.html).toContain('href="mailto:support@kvitbit.com"');
        texts.add(mainText(page.html));
      }
      for (const locale of ["cs", "en"] as const) {
        const page = await renderPath(path, { locale, session: anonymous });
        expect(h1Text(page.html)).toBe(titles[locale]);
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

  test("secondary public headings use the larger page heading size", async () => {
    for (const path of [
      "/about",
      "/contact",
      "/legal/terms",
      "/legal/privacy",
      "/android",
      "/reset-password",
    ]) {
      const page = await renderPath(path, { locale: "en", session: anonymous });
      expect(page.html).toContain('<h1 class="text-2xl leading-8">');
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

    const route = { _tag: "AndroidDownload" } as const;
    const preloadedEmpty = Android.init(route, {
      ...ctxFor({ route, locale: "en", session: anonymous }),
      initialData: { _tag: "AndroidRelease", release: null },
    });
    expect(preloadedEmpty.model.release).toMatchObject({ _tag: "Loaded", data: null });
    expect(preloadedEmpty.commands).toBeUndefined();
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

describe("Incomplete OAuth and CLI links", () => {
  test("bare and empty authorization routes explain how to restart", async () => {
    const consent = await renderPath("/oauth/consent", { locale: "en", session: anonymous });
    expect(consent.html).toContain("This permission request is incomplete");
    expect(consent.html).toContain("Return to the AI assistant or MCP client");
    const cli = await renderPath("/cli/authorize", { locale: "en", session: anonymous });
    expect(cli.html).toContain("This CLI authorization link is incomplete");
    expect(cli.html).toContain("Run `kvitbit login` in your terminal again");

    const consentEmpty = await renderPath("/oauth/consent?consent_id=", {
      locale: "cs",
      session: anonymous,
    });
    expect(consentEmpty.html).toContain("Žádost o oprávnění není úplná");
    const cliEmpty = await renderPath("/cli/authorize?token=", {
      locale: "cs",
      session: anonymous,
    });
    expect(cliEmpty.html).toContain("Odkaz pro přihlášení CLI není úplný");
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

const englishWrapper = /<div [^>]*lang="en"[^>]*>/;

describe("Developer docs", () => {
  test("titles and main headings identify Kvitbit and the documented tool", async () => {
    for (const [path, tool] of [
      ["/developers", "API"],
      ["/docs/api", "API"],
      ["/docs/mcp", "MCP server"],
      ["/docs/cli", "CLI"],
    ] as const) {
      const { html, title } = await renderPath(path, { session: anonymous });
      for (const text of [title, h1Text(html)]) {
        expect(text).toContain("Kvitbit");
        expect(text).toContain(tool);
      }
    }
  });

  // Block-level content parity lives in docs.parity.test.ts.
  test("render every registry page in English for any locale and session", async () => {
    for (const page of DEVELOPER_DOCS) {
      for (const [locale, session] of [
        ["cs", anonymous],
        ["en", anonymous],
        ["en", signedIn],
        ["vi", anonymous],
      ] as const) {
        const { html, title } = await renderPath(page.path, { locale, session });
        const needsBrand = page.id === "auth" || page.id === "carddav";
        expect(title).toBe(needsBrand ? `${page.title} · Kvitbit` : page.title);
        expect(Str.split(html, "<h1")).toHaveLength(2);
        expect(html).toContain('<nav aria-label="Developer docs"');
        expect(html).toMatch(englishWrapper);
      }
    }
  });

  test("the retired CLI page and unknown doc pages are not found", async () => {
    for (const path of ["/cli", "/docs/nope", "/docs/developers"]) {
      const page = await renderPath(path, { locale: "en", session: anonymous });
      expect(page.html).toContain("Page not found");
      expect(page.html).not.toContain('<nav aria-label="Developer docs"');
    }
  });

  test("the landing page and public footer link to the developer hub and REST API", async () => {
    const { html } = await renderPath("/", { locale: "en", session: anonymous });
    const [main = "", footer = ""] = Str.split(html, "<footer");
    expect(main).toContain('href="/developers"');
    expect(footer).toContain('<a href="/developers">Developers</a>');
    expect(footer).toContain('<a href="/docs/api">REST API</a>');
    expect(html).not.toContain('href="/cli"');
  });
});
