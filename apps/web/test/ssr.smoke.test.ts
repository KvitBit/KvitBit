/**
 * Tier 2 SSR / hydration smoke checks for every major route group in every Locale. Asserts structural and contract invariants rather than stub placeholder copy so
 * the suite stays valid both on the base scaffold and after all page groups merge.
 */
import { describe, expect, test } from "bun:test";
import { ReleaseInfo } from "@kvitbit/api-contract";
import { InvitationPeek, SharedDocumentView } from "@kvitbit/domain";
import { I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { defaultPrefs, type Locale, serializePrefs } from "../src/app/prefs";
import { BootstrapJson } from "../src/app/root";
import { DEMO_USER, DEMO_WORKSPACE, DEMO_WORKSPACES, demoId } from "../src/demo/shell";
import { renderSsrEffect } from "../src/entry-server";
import { anonymous, mainText, renderPath, signedIn, WS } from "./support";

const LOCALES = I18n.LOCALES;
// The bundler fingerprints brand URLs, so match each master's file name.
const MARK_LIGHT_SRC = /class="kb-only-light" src="[^"]*\/kvitbit-mark-light[^"/]*\.svg"/;
const MARK_DARK_SRC = /class="kb-only-dark" src="[^"]*\/kvitbit-mark-dark[^"/]*\.svg"/;

interface RouteCase {
  readonly name: string;
  readonly path: string;
  readonly expectedChrome: "public" | "workspace";
}

const ROUTE_GROUPS: ReadonlyArray<RouteCase> = [
  // A signed-in viewer of / gets the Workspace dashboard (flow 1.1); anonymous Landing is below.
  { name: "landing redirect", path: "/", expectedChrome: "workspace" },
  { name: "legal terms", path: "/legal/terms", expectedChrome: "public" },
  { name: "legal privacy", path: "/legal/privacy", expectedChrome: "public" },
  { name: "sign-in", path: "/sign-in", expectedChrome: "public" },
  { name: "sign-up", path: "/sign-up", expectedChrome: "public" },
  { name: "android", path: "/android", expectedChrome: "public" },
  { name: "developers", path: "/developers", expectedChrome: "public" },
  { name: "about", path: "/about", expectedChrome: "public" },
  { name: "cli docs", path: "/docs/cli", expectedChrome: "public" },
  { name: "api docs", path: "/docs/api", expectedChrome: "public" },
  { name: "contact", path: "/contact", expectedChrome: "public" },
  { name: "privacy alias", path: "/privacy", expectedChrome: "public" },
  { name: "share", path: "/i/v1.demo-share-token", expectedChrome: "public" },
  { name: "consent", path: "/oauth/consent?consent_id=demo-consent", expectedChrome: "public" },
  { name: "invitation", path: "/invite/demo-invite-token", expectedChrome: "public" },
  { name: "onboarding", path: "/onboarding", expectedChrome: "public" },
  { name: "dashboard", path: `/w/${WS}`, expectedChrome: "workspace" },
  { name: "documents", path: `/w/${WS}/documents`, expectedChrome: "workspace" },
  { name: "document new", path: `/w/${WS}/documents/new/invoice`, expectedChrome: "workspace" },
  {
    name: "document detail",
    path: `/w/${WS}/documents/${demoId(200)}`,
    expectedChrome: "workspace",
  },
  { name: "templates", path: `/w/${WS}/templates`, expectedChrome: "workspace" },
  { name: "expenses", path: `/w/${WS}/expenses`, expectedChrome: "workspace" },
  { name: "bank-movements", path: `/w/${WS}/bank-movements`, expectedChrome: "workspace" },
  {
    name: "bank-movement detail",
    path: `/w/${WS}/bank-movements/${demoId(500)}`,
    expectedChrome: "workspace",
  },
  { name: "contacts", path: `/w/${WS}/contacts`, expectedChrome: "workspace" },
  { name: "price-list", path: `/w/${WS}/price-list`, expectedChrome: "workspace" },
  { name: "reports", path: `/w/${WS}/reports/revenue?period=2026`, expectedChrome: "workspace" },
  { name: "settings", path: `/w/${WS}/settings/issuing-entity`, expectedChrome: "workspace" },
  { name: "account", path: "/account/profile", expectedChrome: "public" },
  { name: "404", path: "/no/such/page", expectedChrome: "public" },
];

const requiredMarkup = (locale: Locale, chrome: RouteCase["expectedChrome"]) => [
  'class="kb-root"',
  `lang="${locale}"`,
  'id="kb-theme-vars"',
  "--md-sys-color-surface",
  "--md-sys-color-primary",
  'id="main"',
  ...(chrome === "workspace" ? ['data-slot="app"', 'data-slot="sidebar"'] : ['data-slot="public"']),
];

const inspectSsr = (
  html: string,
  title: string,
  locale: Locale,
  chrome: RouteCase["expectedChrome"],
) => ({
  missingMarkup: Arr.filter(
    requiredMarkup(locale, chrome),
    (markup) => !Str.includes(markup)(html),
  ),
  unexpectedMarkup: Arr.filter(["[object Object]", ">undefined<"], (markup) =>
    Str.includes(markup)(html),
  ),
  title: Str.trim(title),
});

describe("server render smoke (all route groups × every locale)", () => {
  test("discloses cookieless product analytics in Czech and English", async () => {
    const { html: cs } = await renderPath("/legal/privacy", { locale: "cs", session: anonymous });
    const { html: en } = await renderPath("/legal/privacy", { locale: "en", session: anonymous });

    expect(cs).toContain("PostHog EU (Frankfurt nad Mohanem, Německo)");
    expect(cs).toContain("Analytika bez souborů cookie");
    expect(cs).toContain("Nepoužíváme reklamní ani sledovací soubory cookie.");
    expect(cs).toContain("Obsah faktur ani osobní údaje vašich zákazníků");
    expect(en).toContain("PostHog EU (Frankfurt, Germany)");
    expect(en).toContain("Cookieless analytics");
    expect(en).toContain("We do not use advertising or tracking cookies.");
    expect(en).toContain("We do not send invoice contents");
    expect(en).toContain("personal data to PostHog.");
  });

  test("renders fixed-ink light and dark mark assets in workspace and public chrome", async () => {
    const { html: workspaceHtml } = await renderPath(`/w/${WS}`, {
      locale: "en",
      session: signedIn,
    });
    const { html: publicHtml } = await renderPath("/", {
      locale: "en",
      session: anonymous,
    });

    for (const html of [workspaceHtml, publicHtml]) {
      expect(html).toMatch(MARK_LIGHT_SRC);
      expect(html).toMatch(MARK_DARK_SRC);
      expect(html).not.toContain("kvitbit-mark-current-");
    }
  });

  test("covers all 30 route cases across every locale", () => {
    expect(ROUTE_GROUPS.length).toBe(30);
    expect(LOCALES).toEqual(["cs", "en", "pl", "sk", "uk", "vi"]);
  });

  test.each([
    ["pl-PL,pl;q=0.9,en;q=0.8", "pl"],
    ["sk-SK,sk;q=0.9,cs;q=0.8", "sk"],
    ["uk-UA,uk;q=0.9,ru;q=0.8", "uk"],
    ["vi-VN,vi;q=0.9,en-US;q=0.8", "vi"],
    ["en;q=0.5, sk;q=0.9", "sk"],
    ["de-DE,de;q=0.9", "cs"],
  ] as const)("Accept-Language %s renders the %s UI", async (acceptLanguage, expected) => {
    const rendered = await Effect.runPromise(
      renderSsrEffect({
        path: "/sign-in",
        today: "2026-11-29",
        acceptLanguage,
        session: anonymous,
      }),
    );
    expect(rendered.locale).toBe(expected);
    expect(rendered.html).toContain(`lang="${expected}"`);
  });

  test("a stored language preference wins over Accept-Language", async () => {
    const cookie = encodeURIComponent(serializePrefs(defaultPrefs("uk")));
    const rendered = await Effect.runPromise(
      renderSsrEffect({
        path: "/sign-in",
        today: "2026-11-29",
        cookieHeader: `kb_prefs=${cookie}`,
        acceptLanguage: "pl",
        session: anonymous,
      }),
    );
    expect(rendered.locale).toBe("uk");
  });

  test.each(["/legal/terms", "/legal/privacy", "/about", "/contact", "/android", "/sign-in"])(
    "%s has its own visible text in every locale",
    async (path) => {
      const texts = await Promise.all(
        Arr.map(LOCALES, (locale) =>
          renderPath(path, { locale, session: anonymous }).then(({ html }) => mainText(html)),
        ),
      );
      for (const text of texts) expect(text).not.toBe("");
      expect(new Set(texts).size).toBe(LOCALES.length);
    },
  );

  for (const locale of LOCALES) {
    describe(`locale=${locale}`, () => {
      for (const entry of ROUTE_GROUPS) {
        test(`renders ${entry.name} (${entry.path})`, async () => {
          const { html, title } = await renderPath(entry.path, { locale, session: signedIn });
          const inspected = inspectSsr(html, title, locale, entry.expectedChrome);
          expect(inspected.missingMarkup).toEqual([]);
          expect(inspected.unexpectedMarkup).toEqual([]);
          expect(inspected.title).toContain("Kvitbit");
        });
      }
    });
  }

  test.each(LOCALES)("anonymous viewer of a workspace route sees sign-in in %s", async (locale) => {
    const { html, title } = await renderPath(`/w/${WS}/documents`, {
      locale,
      session: anonymous,
    });
    const inspected = inspectSsr(html, title, locale, "public");
    expect(inspected.missingMarkup).toEqual([]);
    expect(inspected.unexpectedMarkup).toEqual([]);
    expect(inspected.title).toContain("Kvitbit");
    expect(html).not.toContain('data-slot="sidebar"');
  });

  test.each([
    ["anonymous", anonymous],
    ["unresolved", { _tag: "Unknown" }],
  ] as const)("%s viewer of / gets Landing without a loading state", async (_label, session) => {
    const { html, title } = await renderPath("/", { locale: "en", session });
    const inspected = inspectSsr(html, title, "en", "public");
    expect(inspected.missingMarkup).toEqual([]);
    expect(inspected.unexpectedMarkup).toEqual([]);
    expect(html).toContain('data-slot="landing-hero"');
    expect(html).not.toContain('data-slot="sidebar"');
    expect(html).not.toContain('aria-busy="true"');
  });

  test("anonymous viewer of an account route redirects to public chrome (sign-in)", async () => {
    const { html, title } = await renderPath("/account/profile", {
      locale: "en",
      session: anonymous,
    });
    const inspected = inspectSsr(html, title, "en", "public");
    expect(inspected.missingMarkup).toEqual([]);
    expect(inspected.unexpectedMarkup).toEqual([]);
    expect(inspected.title).toContain("Kvitbit");
  });

  test("signed-in non-member of a workspace renders public error chrome (no_access)", async () => {
    const { html, title } = await renderPath("/w/foreign-workspace/documents", {
      locale: "cs",
      session: {
        _tag: "SignedIn",
        user: { ...DEMO_USER },
        workspaces: [DEMO_WORKSPACE],
      },
    });
    const inspected = inspectSsr(html, title, "cs", "public");
    expect(inspected.missingMarkup).toEqual([]);
    expect(inspected.unexpectedMarkup).toEqual([]);
    expect(inspected.title).toContain("Kvitbit");
    expect(html).not.toContain('data-slot="sidebar"');
  });

  test("workspace shell renders sticky bottom navigation in flow after main", async () => {
    const { html } = await renderPath(`/w/${WS}/more`, {
      locale: "en",
      session: signedIn,
    });
    expect(html).toContain(
      '<main class="@container grow pr-[var(--kb-inset-right)] pl-[var(--kb-column-inset-left)] min-[901px]:pb-[var(--kb-inset-bottom)]" id="main">',
    );
    expect(html).toContain("sticky bottom-0 z-25");
    expect(html).toContain('data-slot="bottom-nav"');
    expect(html).not.toContain("fixed right-0 bottom-0 left-0");
    expect(html).toContain("</main><nav");
  });

  test("entry-server renders remembered workspace from kb_last_ws cookie and respects Accept-Language", async () => {
    const secondWs = DEMO_WORKSPACES[1];
    expect(secondWs).toBeDefined();
    if (secondWs === undefined) return;
    const rendered = await Effect.runPromise(
      renderSsrEffect({
        path: "/",
        today: "2026-11-29",
        cookieHeader: `kb_last_ws=${encodeURIComponent(secondWs.slug)}`,
        acceptLanguage: "en-US,en;q=0.9",
        session: signedIn,
      }),
    );
    expect(rendered.locale).toBe("en");
    expect(rendered.html).toContain('data-slot="sidebar"');
    expect(rendered.html).toContain(secondWs.name);
    expect(rendered.hydration).toContain(secondWs.slug);
  });

  test("entry-server preloads /android, /i/:token, and /invite/:token without loading skeletons", async () => {
    const release = await Effect.runPromise(
      Schema.decodeEffect(ReleaseInfo)({
        version: "2.0.0",
        versionCode: 20000,
        releasedAt: "2026-11-29T10:00:00.000Z",
        apkUrl: "/api/mobile/releases/2.0.0/apk",
        apkSha256: Str.repeat(64)("b"),
        sizeBytes: 5_000_000,
        signingCertSha256: "AA:BB:CC",
        minAndroidSdk: 28,
        obtainiumUrl:
          "https://apps.obtainium.imranr.dev/redirect?r=obtainium%3A%2F%2Fapp%2Fkvitbit",
      }),
    );
    const androidSsr = await Effect.runPromise(
      renderSsrEffect({
        path: "/android",
        today: "2026-11-29",
        acceptLanguage: "en",
        session: anonymous,
        initialData: { _tag: "AndroidRelease", release },
      }),
    );
    expect(androidSsr.html).toContain("2.0.0");
    expect(androidSsr.html).toContain("/api/mobile/releases/2.0.0/apk");
    expect(androidSsr.html).not.toContain("kb-skeleton");

    const peek = await Effect.runPromise(
      Schema.decodeEffect(InvitationPeek)({
        workspaceName: "Preloaded Studio s.r.o.",
        inviterName: "Eva",
        role: "member",
        email: "new@example.test",
        status: "pending",
        expiresAt: "2026-12-31T00:00:00Z",
      }),
    );
    const inviteSsr = await Effect.runPromise(
      renderSsrEffect({
        path: "/invite/preload-token",
        today: "2026-11-29",
        acceptLanguage: "en",
        session: anonymous,
        initialData: { _tag: "Invitation", token: "preload-token", peek },
      }),
    );
    expect(inviteSsr.html).toContain("Preloaded Studio s.r.o.");
    expect(inviteSsr.html).toContain("new@example.test");
    expect(inviteSsr.html).not.toContain("kb-skeleton");

    const doc = await Effect.runPromise(
      Schema.decodeEffect(Schema.toCodecJson(SharedDocumentView))({
        kind: "invoice",
        number: "2026-9999",
        status: "issued",
        settlement: "unpaid",
        taxDocument: true,
        dates: {
          issuedOn: "2026-11-20",
          taxableSupplyOn: "2026-11-20",
          dueOn: "2026-12-04",
        },
        issuer: {
          workspaceId: DEMO_WORKSPACE.id,
          name: "Preloaded Issuer s.r.o.",
          ico: "12345678",
          dic: null,
          address: { street: "Main 1", city: "Prague", postalCode: "11000", country: "CZ" },
          registerEntry: null,
          email: "billing@issuer.test",
          phone: null,
          web: null,
          regime: "non_vat_payer",
          bankAccount: null,
        },
        branding: {
          pdfTemplate: "classic",
          accentColor: "#0F5D42",
          footerText: null,
          theme: null,
          logo: null,
          stamp: null,
        },
        contact: {
          contactId: demoId(301),
          name: "Preloaded Customer s.r.o.",
          ico: null,
          dic: null,
          legalForm: null,
          address: { street: "Second 2", city: "Brno", postalCode: "60200", country: "CZ" },
          billingEmails: [],
        },
        lines: [],
        totals: {
          buckets: [
            {
              treatment: "standard",
              ratePercent: "21",
              base: "5000.00",
              vat: "0.00",
              gross: "5000.00",
              vatCzk: null,
            },
          ],
          net: { amount: "5000.00", currency: "CZK" },
          vat: { amount: "0.00", currency: "CZK" },
          roundingAdjustment: { amount: "0.00", currency: "CZK" },
          gross: { amount: "5000.00", currency: "CZK" },
          vatCzk: null,
        },
        statutoryNotes: [],
        paymentQr: null,
        language: "en",
        amountDue: { amount: "5000.00", currency: "CZK" },
        correctsNumber: null,
        note: null,
        updatedAt: null,
        pdfUrl: "/api/v1/share/preload-share/pdf",
        viewerIsIssuer: false,
      }),
    );
    const shareSsr = await Effect.runPromise(
      renderSsrEffect({
        path: "/i/preload-share",
        today: "2026-11-29",
        acceptLanguage: "en",
        session: anonymous,
        initialData: { _tag: "Share", token: "preload-share", doc },
      }),
    );
    expect(shareSsr.html).toContain("2026-9999");
    expect(shareSsr.html).toContain("Preloaded Issuer s.r.o.");
    expect(shareSsr.html).not.toContain("kb-skeleton");
    // The browser entry hydrates only when `#kb-state` decodes; otherwise it mounts a second tree.
    const decodeBootstrap = Schema.decodeExit(BootstrapJson(Schema.JsonObject));
    for (const rendered of [androidSsr, inviteSsr, shareSsr]) {
      expect(decodeBootstrap(rendered.hydration).pipe(Exit.isSuccess)).toBe(true);
    }
  });
});
