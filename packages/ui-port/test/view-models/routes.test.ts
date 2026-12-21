import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as Str from "effect/String";

import {
  activeSection,
  MOBILE_NAV,
  matchShortcut,
  Route,
  type RouteBase,
  Routes,
  sectionRoute,
  switchWorkspace,
} from "../../src/view-models";

const decode = Fn.flow(Schema.decodeUnknownEffect(Route), Effect.runSync);
const ID = "0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b";
const ID2 = "0193a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6c";

/** One or more samples per Route tag, exercising every optional parameter. */
const SAMPLES: ReadonlyArray<Route> = [
  { _tag: "Landing" },
  { _tag: "DeveloperDocs", page: "developers" },
  { _tag: "DeveloperDocs", page: "mcp" },
  { _tag: "DeveloperDocs", page: "cli" },
  { _tag: "About" },
  { _tag: "SiteContact" },
  { _tag: "Legal", page: "terms" },
  { _tag: "Legal", page: "privacy" },
  { _tag: "SignUp" },
  { _tag: "SignUp", invitation: "inv tok/+=" },
  { _tag: "SignIn" },
  { _tag: "SignIn", returnTo: "/w/acme/documents?status=draft" },
  { _tag: "CheckEmail", email: "a+b@example.cz" },
  { _tag: "AuthLink", kind: "magic", token: "abc_DEF-123" },
  { _tag: "AuthLink", kind: "verify", token: "t" },
  { _tag: "AuthLink", kind: "reset", token: "t" },
  { _tag: "ResetPassword" },
  { _tag: "ResetPassword", token: "r" },
  { _tag: "AndroidDownload" },
  { _tag: "McpConsent" },
  { _tag: "McpConsent", consentId: "c-1" },
  { _tag: "CliAuthorize" },
  { _tag: "CliAuthorize", token: "tok-1" },
  { _tag: "Invitation", token: "inv" },
  { _tag: "Error", kind: "not_found" },
  { _tag: "Error", kind: "no_access" },
  { _tag: "Error", kind: "offline" },
  { _tag: "Onboarding" },
  { _tag: "Onboarding", step: 2 },
  { _tag: "Account", tab: "appearance" },
  ...Arr.map(
    [
      { _tag: "Share", token: "v1.aGVsbG8" },
      { _tag: "Dashboard", ws: "acme" },
      { _tag: "Documents", ws: "acme", query: {} },
      {
        _tag: "Documents",
        ws: "acme",
        query: {
          settlement: "partially_paid",
          overdue: true,
          from: "2026-01-01",
          to: "2026-03-31",
        },
      },
      {
        _tag: "Documents",
        ws: "acme",
        query: { text: "Nová faktura & co", status: "issued", kind: "proforma", contact: ID },
      },
      { _tag: "DocumentNew", ws: "acme", kind: "invoice" },
      { _tag: "DocumentNew", ws: "acme", kind: "proforma", from: { _tag: "Contact", id: ID } },
      { _tag: "DocumentNew", ws: "acme", kind: "invoice", from: { _tag: "Template", id: ID } },
      { _tag: "DocumentNew", ws: "acme", kind: "invoice", from: { _tag: "Duplicate", id: ID } },
      { _tag: "DocumentNew", ws: "acme", kind: "invoice", from: { _tag: "Pending", id: ID } },
      { _tag: "DocumentEdit", ws: "acme", id: ID },
      { _tag: "Document", ws: "acme", id: ID, tab: "preview" },
      { _tag: "Document", ws: "acme", id: ID, tab: "payments", dialog: "payment" },
      { _tag: "Templates", ws: "acme" },
      { _tag: "TemplateNew", ws: "acme", tab: "template" },
      { _tag: "TemplateNew", ws: "acme", tab: "schedule", from: ID },
      { _tag: "Template", ws: "acme", id: ID, tab: "runs" },
      { _tag: "Expenses", ws: "acme", query: {} },
      { _tag: "Expenses", ws: "acme", query: { text: "fuel", incomplete: true } },
      { _tag: "ExpenseCapture", ws: "acme" },
      { _tag: "ExpenseNew", ws: "acme" },
      { _tag: "ExpenseNew", ws: "acme", attachment: ID, job: "job-1" },
      { _tag: "Expense", ws: "acme", id: ID, mode: "view" },
      { _tag: "BankMovements", ws: "acme", query: {} },
      {
        _tag: "BankMovements",
        ws: "acme",
        query: { status: "unmatched", direction: "in", bankAccountId: ID, search: "2026" },
      },
      { _tag: "BankMovement", ws: "acme", id: ID },
      { _tag: "Contacts", ws: "acme", query: { role: "supplier", archived: false } },
      { _tag: "ContactNew", ws: "acme" },
      { _tag: "Contact", ws: "acme", id: ID, mode: "view" },
      { _tag: "PriceList", ws: "acme" },
      { _tag: "PriceList", ws: "acme", text: "hodina" },
      { _tag: "Reports", ws: "acme", report: "vat_summary", period: "2026-Q4" },
      { _tag: "Reports", ws: "acme", report: "revenue", period: "2026-11" },
      { _tag: "Settings", ws: "acme", section: "apiKeys" },
      { _tag: "Settings", ws: "acme", section: "addressBooks" },
      { _tag: "Settings", ws: "acme", section: "addressBooks", serverId: "book-1" },
      { _tag: "Settings", ws: "acme", section: "dangerZone" },
      { _tag: "More", ws: "my-firm-2" },
    ],
    (r) => decode(r),
  ),
];

const ALL_TAGS = Arr.map(Route.members, (member) => {
  const ast = member.fields._tag.ast;
  if (!(SchemaAST.isLiteral(ast) && Predicate.isString(ast.literal))) {
    throw new Error("expected literal route tag");
  }
  return ast.literal;
});

describe("Routes.toPath / fromPath", () => {
  test("samples cover every route", () => {
    const used: ReadonlyArray<string> = Arr.map(SAMPLES, (route) => route._tag);
    expect(new Set(used)).toEqual(new Set(ALL_TAGS));
  });

  const bases: ReadonlyArray<RouteBase> = ["/", "/app/"];
  for (const base of bases) {
    test(`round-trips every route and its canonical path (base ${base})`, () => {
      for (const route of SAMPLES) {
        const path = Routes.toPath(route, base);
        expect(Fn.pipe(path, Str.startsWith(base))).toBe(true);
        const back = Routes.fromPath(path, base);
        expect(back).toEqual(Option.some(route));
        expect(Routes.toPath(Option.getOrThrow(back), base)).toBe(path);
      }
    });
  }

  test("canonical spellings", () => {
    const p = (r: typeof Route.Encoded) => Routes.toPath(decode(r), "/");
    expect(p({ _tag: "Document", ws: "acme", id: ID, tab: "payments" })).toBe(
      `/w/acme/documents/${ID}?tab=payments`,
    );
    expect(p({ _tag: "Document", ws: "acme", id: ID, tab: "preview" })).toBe(
      `/w/acme/documents/${ID}`,
    );
    expect(p({ _tag: "Settings", ws: "acme", section: "connectedApps" })).toBe(
      "/w/acme/settings/connected-apps",
    );
    expect(p({ _tag: "Settings", ws: "acme", section: "importData" })).toBe(
      "/w/acme/settings/import-data",
    );
    expect(p({ _tag: "Reports", ws: "acme", report: "vat_summary", period: "2026" })).toBe(
      "/w/acme/reports/vat-summary?period=2026",
    );
    expect(p({ _tag: "Error", kind: "not_found" })).toBe("/error/not-found");
    expect(p({ _tag: "BankMovements", ws: "acme", query: {} })).toBe("/w/acme/bank-movements");
    expect(p({ _tag: "BankMovement", ws: "acme", id: ID })).toBe(`/w/acme/bank-movements/${ID}`);
    expect(p({ _tag: "ContactNew", ws: "acme" })).toBe("/w/acme/contacts/new");
    expect(p({ _tag: "ExpenseNew", ws: "acme" })).toBe("/w/acme/expenses/new");
    expect(p({ _tag: "TemplateNew", ws: "acme", tab: "template" })).toBe("/w/acme/templates/new");
    expect(Routes.toPath({ _tag: "Landing" }, "/app/")).toBe("/app/");
  });

  test("analyticsTemplate covers every route without leaking ids, slugs, tokens, or emails", () => {
    for (const route of SAMPLES) {
      const template = Routes.analyticsTemplate(route);
      expect(Fn.pipe(template, Str.startsWith("/"))).toBe(true);
      expect(Routes.isAnalyticsTemplate(template)).toBe(true);
      expect(template).not.toContain("acme");
      expect(template).not.toContain("my-firm-2");
      expect(template).not.toContain(ID);
      expect(template).not.toContain("a+b@example.cz");
      expect(template).not.toContain("v1.aGVsbG8");
      expect(template).not.toContain("abc_DEF-123");
      expect(template).not.toContain("book-1");
      expect(template).not.toContain("?");
    }
    expect(
      Routes.analyticsTemplate(decode({ _tag: "Document", ws: "acme", id: ID, tab: "preview" })),
    ).toBe("/w/:ws/documents/:id");
    expect(Routes.analyticsTemplate(decode({ _tag: "DocumentEdit", ws: "acme", id: ID }))).toBe(
      "/w/:ws/documents/:id/edit",
    );
    expect(Routes.analyticsTemplate(decode({ _tag: "ContactNew", ws: "acme" }))).toBe(
      "/w/:ws/contacts/new",
    );
    expect(Routes.analyticsTemplate(decode({ _tag: "ExpenseNew", ws: "acme" }))).toBe(
      "/w/:ws/expenses/new",
    );
    expect(
      Routes.analyticsTemplate(decode({ _tag: "TemplateNew", ws: "acme", tab: "template" })),
    ).toBe("/w/:ws/templates/new");
    expect(
      Routes.analyticsTemplate(
        decode({ _tag: "Settings", ws: "acme", section: "addressBooks", serverId: "book-1" }),
      ),
    ).toBe("/w/:ws/settings/address-books");
    expect(Routes.analyticsTemplate(decode({ _tag: "Share", token: "v1.aGVsbG8" }))).toBe(
      "/i/:token",
    );
  });

  test("tolerates unknown query keys, a trailing slash, a hash and '+' for spaces", () => {
    expect(Routes.fromPath("/w/acme/price-list/?text=a+b&utm=x#top", "/")).toEqual(
      Option.some(decode({ _tag: "PriceList", ws: "acme", text: "a b" })),
    );
  });

  test("opens workspace Account links as global Account tabs on web", () => {
    const appearance = { _tag: "Account", tab: "appearance" } as const;
    expect(Routes.fromPath("/w/acme/account?tab=appearance", "/")).toEqual(Option.some(appearance));
    expect(Routes.fromPath("/app/w/acme/account?tab=appearance", "/app/")).toEqual(
      Option.some(appearance),
    );
    expect(Routes.fromPath("/w/acme/account/appearance", "/")).toEqual(Option.some(appearance));
    expect(Routes.fromPath("/app/w/acme/account/appearance", "/app/")).toEqual(
      Option.some(appearance),
    );
    expect(Routes.toPath(appearance, "/")).toBe("/account/appearance");
    expect(Routes.fromPath("/w/acme/account", "/")).toEqual(
      Option.some({ _tag: "Account", tab: "profile" }),
    );
  });

  test("unknown or malformed paths are None", () => {
    const bad = [
      "",
      "relative/path",
      "/nope",
      "/w",
      "/w/acme/nope",
      "/w/Acme_Corp/account",
      "/w/Acme_Corp/account/appearance",
      "/w/acme/account?tab=bogus",
      "/w/acme/account/bogus",
      "/w/Acme_Corp", // invalid slug
      "/w/acme/documents/not-a-uuid",
      `/w/acme/documents/${ID}/edit/extra`,
      `/w/acme/documents/${ID}?tab=bogus`,
      "/w/acme/documents/new/credit_note",
      "/w/acme/templates/new?tab=runs",
      `/w/acme/documents?contact=${Fn.pipe(ID2, Str.slice(0, 10))}`,
      "/w/acme/reports/revenue", // period required
      "/w/acme/reports/revenue?period=2026-13",
      "/w/acme/settings/apiKeys", // not the kebab spelling
      "/w/acme/expenses?incomplete=maybe",
      "/onboarding?step=two",
      "/legal/cookies",
      "/auth/magic",
      "/w/acme/documents?text=%E0%A4%A", // bad escape
      "/app/w/acme", // a PWA path is not a web path
    ];
    for (const path of bad) expect(Routes.fromPath(path, "/")).toEqual(Option.none());
    expect(Routes.fromPath("/w/acme", "/app/")).toEqual(Option.none());
    expect(Routes.fromPath("/application/w/acme", "/app/")).toEqual(Option.none());
  });

  test("requires", () => {
    expect(Routes.requires({ _tag: "SignIn" })).toBe("public");
    expect(Routes.requires({ _tag: "McpConsent" })).toBe("public");
    expect(Routes.requires({ _tag: "CliAuthorize" })).toBe("public");
    expect(Routes.requires({ _tag: "CliAuthorize", token: "tok-1" })).toBe("account");
    expect(Routes.requires({ _tag: "Account", tab: "profile" })).toBe("account");
    expect(Routes.requires({ _tag: "Onboarding" })).toBe("account");
    expect(Routes.requires(decode({ _tag: "Dashboard", ws: "acme" }))).toBe("workspace");
    expect(Routes.requires(decode({ _tag: "Share", token: "v1.x" }))).toBe("public");
  });
});

describe("Routes.fromDeepLink", () => {
  test("magic links, invitations and share links on https and the app scheme", () => {
    expect(Routes.fromDeepLink("https://kvitbit.com/auth/magic/tok?x=1")).toEqual(
      Option.some({ _tag: "AuthLink", kind: "magic", token: "tok" }),
    );
    expect(Routes.fromDeepLink("https://kvitbit.com/app/invite/abc")).toEqual(
      Option.some({ _tag: "Invitation", token: "abc" }),
    );
    expect(Routes.fromDeepLink("kvitbit://s/v1.abc")).toEqual(
      Option.some(decode({ _tag: "Share", token: "v1.abc" })),
    );
  });
  test("other targets and junk open nothing", () => {
    expect(Routes.fromDeepLink("https://kvitbit.com/w/acme")).toEqual(Option.none());
    expect(Routes.fromDeepLink("https://kvitbit.com")).toEqual(Option.none());
    expect(Routes.fromDeepLink("not a url")).toEqual(Option.none());
  });
});

describe("published inbound URLs (http-mcp-contracts section 1)", () => {
  test("share, invitation and consent URLs decode and are what Routes emits", () => {
    const share = decode({ _tag: "Share", token: "v1.abc" });
    const consent = decode({ _tag: "McpConsent", consentId: "c 1/2" });
    const invitation = decode({ _tag: "Invitation", token: "inv" });
    expect(Routes.fromPath("/i/v1.abc", "/")).toEqual(Option.some(share));
    expect(Routes.fromPath("/invite/inv", "/")).toEqual(Option.some(invitation));
    expect(Routes.fromPath("/oauth/consent?consent_id=c-1", "/")).toEqual(
      Option.some(decode({ _tag: "McpConsent", consentId: "c-1" })),
    );
    expect(Routes.fromPath("/oauth/consent", "/")).toEqual(
      Option.some(decode({ _tag: "McpConsent" })),
    );
    expect(Routes.fromPath("/cli/authorize", "/")).toEqual(
      Option.some(decode({ _tag: "CliAuthorize" })),
    );
    expect(Routes.toPath(share, "/")).toBe("/i/v1.abc");
    expect(Routes.toPath(invitation, "/")).toBe("/invite/inv");
    expect(Routes.toPath(consent, "/")).toBe("/oauth/consent?consent_id=c%201%2F2");
    expect(Routes.toPath(decode({ _tag: "McpConsent" }), "/")).toBe("/oauth/consent");
    expect(Routes.toPath(decode({ _tag: "CliAuthorize" }), "/")).toBe("/cli/authorize");
    expect(Routes.fromPath(Routes.toPath(consent, "/"), "/")).toEqual(Option.some(consent));
    expect(Routes.fromDeepLink("https://kvitbit.com/i/v1.abc")).toEqual(Option.some(share));
    expect(Routes.fromDeepLink("https://kvitbit.com/invite/inv")).toEqual(Option.some(invitation));
  });
  test("documented mobile aliases still decode", () => {
    expect(Routes.fromDeepLink("kvitbit://s/v1.abc")).toEqual(
      Option.some(decode({ _tag: "Share", token: "v1.abc" })),
    );
    expect(Routes.fromPath("/app/consent/c-1", "/app/")).toEqual(
      Option.some(decode({ _tag: "McpConsent", consentId: "c-1" })),
    );
  });
  test("public site pages decode, and /privacy is an alias of the canonical privacy page", () => {
    const privacy = decode({ _tag: "Legal", page: "privacy" });
    expect(Routes.fromPath("/about", "/")).toEqual(Option.some(decode({ _tag: "About" })));
    expect(Routes.fromPath("/contact", "/")).toEqual(Option.some(decode({ _tag: "SiteContact" })));
    const cliDocs = decode({ _tag: "DeveloperDocs", page: "cli" });
    expect(Routes.fromPath("/docs/cli", "/")).toEqual(Option.some(cliDocs));
    expect(Routes.toPath(cliDocs, "/")).toBe("/docs/cli");
    expect(Routes.toPath(decode({ _tag: "DeveloperDocs", page: "developers" }), "/")).toBe(
      "/developers",
    );
    // `/cli` is retired, the hub has one path, and unknown doc pages are no route.
    for (const path of ["/cli", "/docs/developers", "/docs/nope", "/docs"]) {
      expect(Routes.fromPath(path, "/")).toEqual(Option.none());
    }
    expect(Routes.fromPath("/privacy", "/")).toEqual(Option.some(privacy));
    expect(Routes.toPath(privacy, "/")).toBe("/legal/privacy");
    expect(Routes.requires(decode({ _tag: "About" }))).toBe("public");
    expect(Routes.requires(decode({ _tag: "SiteContact" }))).toBe("public");
    expect(Routes.requires(cliDocs)).toBe("public");
    // Inherited object keys are not routes.
    for (const path of ["/constructor", "/toString", "/__proto__", "/hasOwnProperty"]) {
      expect(Routes.fromPath(path, "/")).toEqual(Option.none());
    }
  });
  test("bare and empty OAuth and CLI query values decode as incomplete public routes", () => {
    expect(Routes.fromPath("/oauth/consent", "/")).toEqual(
      Option.some(decode({ _tag: "McpConsent" })),
    );
    expect(Routes.fromPath("/oauth/consent?consent_id=", "/")).toEqual(
      Option.some(decode({ _tag: "McpConsent" })),
    );
    expect(Routes.fromPath("/cli/authorize", "/")).toEqual(
      Option.some(decode({ _tag: "CliAuthorize" })),
    );
    expect(Routes.fromPath("/cli/authorize?token=", "/")).toEqual(
      Option.some(decode({ _tag: "CliAuthorize" })),
    );
    expect(Routes.fromPath("/oauth/consent/c-1", "/")).toEqual(Option.none());
  });
});

describe("navigation", () => {
  const doc = decode({ _tag: "Document", ws: "acme", id: ID, tab: "history" });
  const report = decode({ _tag: "Reports", ws: "acme", report: "profit", period: "2026" });
  const settings = decode({ _tag: "Settings", ws: "acme", section: "team" });

  test("active section per platform", () => {
    expect(activeSection(doc, "web")).toEqual(Option.some("documents"));
    expect(activeSection(report, "mobile")).toEqual(Option.some("more"));
    // Contacts has no dock button on mobile; it lives under More.
    expect(activeSection(decode({ _tag: "Contacts", ws: "acme", query: {} }), "mobile")).toEqual(
      Option.some("more"),
    );
    expect(activeSection(decode({ _tag: "BankMovement", ws: "acme", id: ID }), "web")).toEqual(
      Option.some("bankMovements"),
    );
    expect(activeSection(decode({ _tag: "BankMovement", ws: "acme", id: ID }), "mobile")).toEqual(
      Option.some("more"),
    );
    expect(MOBILE_NAV).toEqual(["dashboard", "documents", "expenses", "more"]);
    expect(activeSection(decode({ _tag: "More", ws: "acme" }), "web")).toEqual(
      Option.some("settings"),
    );
    expect(activeSection({ _tag: "SignIn" }, "web")).toEqual(Option.none());
  });

  test("workspace switch keeps the section, drops ids, else Dashboard", () => {
    const beta = decode({ _tag: "Dashboard", ws: "beta" });
    if (beta._tag !== "Dashboard") throw new Error("unreachable");
    const same = (r: Route): Route => decode({ ...r, ws: "beta" });
    expect<Route>(switchWorkspace(doc, beta.ws)).toEqual(
      decode({ _tag: "Documents", ws: "beta", query: {} }),
    );
    expect<Route>(
      switchWorkspace(decode({ _tag: "BankMovement", ws: "acme", id: ID }), beta.ws),
    ).toEqual(decode({ _tag: "BankMovements", ws: "beta", query: {} }));
    expect<Route>(switchWorkspace(report, beta.ws)).toEqual(same(report));
    expect<Route>(switchWorkspace(settings, beta.ws)).toEqual(same(settings));
    expect<Route>(switchWorkspace({ _tag: "Account", tab: "profile" }, beta.ws)).toEqual(beta);
    expect(sectionRoute("reports", beta.ws)).toEqual(Option.none());
  });

  test("Ctrl/Cmd+K opens the switcher", () => {
    const chord = { key: "K", ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
    expect(matchShortcut(chord, false)).toEqual(Option.some("openWorkspaceSwitcher"));
    expect(matchShortcut(chord, true)).toEqual(Option.none());
    expect(matchShortcut({ ...chord, ctrlKey: false, metaKey: true }, true)).toEqual(
      Option.some("openWorkspaceSwitcher"),
    );
    expect(matchShortcut({ ...chord, shiftKey: true }, false)).toEqual(Option.none());
  });
});
