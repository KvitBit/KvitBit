/**
 * Tier 2 SSR / hydration smoke checks for every major route group in both Czech (`cs`) and
 * English (`en`). Asserts structural and contract invariants rather than stub placeholder copy so
 * the suite stays valid both on the base scaffold and after all page groups merge.
 */
import { describe, expect, test } from "bun:test";
import { I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { Locale } from "../src/app/prefs";
import { DEMO_USER, DEMO_WORKSPACE, demoId } from "../src/demo/shell";
import { anonymous, renderPath, signedIn, WS } from "./support";

const LOCALES = I18n.LOCALES;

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

describe("server render smoke (all route groups × cs/en)", () => {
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
      expect(html).toContain('class="kb-only-light" src="/assets/brand/kvitbit-mark-light.svg"');
      expect(html).toContain('class="kb-only-dark" src="/assets/brand/kvitbit-mark-dark.svg"');
      expect(html).not.toContain("kvitbit-mark-current-");
    }
  });

  test("covers all 22 route cases across both locales", () => {
    expect(ROUTE_GROUPS.length).toBe(22);
    expect(LOCALES).toEqual(["cs", "en"]);
  });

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
    expect(html).toContain('<main class="@container grow" id="main">');
    expect(html).toContain("sticky bottom-0 z-25");
    expect(html).toContain('data-slot="bottom-nav"');
    expect(html).not.toContain("fixed right-0 bottom-0 left-0");
    expect(html).toContain("</main><nav");
  });
});
