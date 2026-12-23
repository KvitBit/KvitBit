/**
 * Tier 2 TEA & architecture invariants for @kvitbit/web:
 *   1. Route codec round-trip (`toPath -> fromPath`) and Shell access gate invariants.
 *   2. `Remote<A>` sequence-guard invariants (stale/out-of-order/post-settlement replies dropped).
 *   3. Shell `update` invariants (unmounted page messages dropped, workspace switcher toggle/close,
 *      prefs serialize/parse round-trip across all presets and random custom seeds).
 *   4. Static architecture checks (zero React imports, zero direct document./window. DOM mutations
 *      in `src/page/**` outside Command effects, zero raw hex literals in `src/styles/pages/**`).
 */
import { describe, expect, test } from "bun:test";
import { Router } from "@effect/ui";
import { DEVELOPER_DOCS } from "@kvitbit/api-contract";
import {
  AttachmentId,
  BankAccountId,
  BankMovementId,
  ContactId,
  DocumentId,
  ExpenseId,
  IsoDate,
  ShareToken,
  TemplateId,
  type ThemeContrast,
  type ThemeMode,
  type ThemePresetId,
  type ThemeStyle,
  WorkspaceSlug,
} from "@kvitbit/domain";
import { I18n, Style, Theme, ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as fc from "fast-check";
import ts from "typescript";
import type { Failure, FailureTag } from "../../src/app/api";
import { Intent_ } from "../../src/app/intent";
import type { Route } from "../../src/app/page";
import {
  defaultPrefs,
  type Locale,
  PREFS_COOKIE,
  type Prefs,
  parsePrefs,
  readCookie,
  serializePrefs,
} from "../../src/app/prefs";
import * as Remote from "../../src/app/remote";
import {
  BrowserRoutes,
  type Gate,
  gate,
  href,
  magicSignInCallback,
  NOT_FOUND,
  routeFromPath,
} from "../../src/app/routing";
import type { SessionState } from "../../src/app/session";
import { DEMO_USER, DEMO_WORKSPACE, DEMO_WORKSPACES, demoId } from "../../src/demo/shell";
import { init, Message, type Model, Navigate, update } from "../../src/main";

const { join, relative, resolve } = Path.Path.pipe(Effect.provide(Path.layer), Effect.runSync);
const WEB_SRC = resolve(import.meta.dirname, "../../src");

const arbSlug = fc
  .stringMatching(/^[a-z][a-z0-9]{2,8}(-[a-z0-9]{1,6})?$/)
  .map((s) => WorkspaceSlug.make(s));

const arbUuid = fc.integer({ min: 1, max: 10_000 }).map((n) => demoId(n));
const arbDocId = arbUuid.map((s) => DocumentId.make(s));
const arbContactId = arbUuid.map((s) => ContactId.make(s));
const arbTemplateId = arbUuid.map((s) => TemplateId.make(s));
const arbExpenseId = arbUuid.map((s) => ExpenseId.make(s));
const arbAttachmentId = arbUuid.map((s) => AttachmentId.make(s));
const arbBankAccountId = arbUuid.map((s) => BankAccountId.make(s));
const arbBankMovementId = arbUuid.map((s) => BankMovementId.make(s));

const arbSafeToken = fc.stringMatching(/^[a-zA-Z0-9._-]{1,24}$/);
const arbSearchText = fc.stringMatching(/^[a-zA-Z0-9 _.-]{1,24}$/);

const arbIsoDate = fc
  .tuple(
    fc.integer({ min: 2024, max: 2030 }),
    fc.integer({ min: 1, max: 12 }),
    fc.integer({ min: 1, max: 28 }),
  )
  .map(([y, m, d]) =>
    IsoDate.make(`${y}-${Str.padStart(2, "0")(String(m))}-${Str.padStart(2, "0")(String(d))}`),
  );

const arbPeriod = fc.oneof(
  fc.integer({ min: 2024, max: 2030 }).map((y) => String(y)),
  fc
    .tuple(fc.integer({ min: 2024, max: 2030 }), fc.integer({ min: 1, max: 4 }))
    .map(([y, q]) => `${y}-Q${q}`),
  fc
    .tuple(fc.integer({ min: 2024, max: 2030 }), fc.integer({ min: 1, max: 12 }))
    .map(([y, m]) => `${y}-${Str.padStart(2, "0")(String(m))}`),
);

const arbRoute: fc.Arbitrary<Route> = fc.oneof(
  fc.constant<Route>({ _tag: "Landing" }),
  fc
    .constantFrom(...Arr.map(DEVELOPER_DOCS, (page) => page.id))
    .map((page): Route => ({ _tag: "DeveloperDocs", page })),
  fc.constant<Route>({ _tag: "About" }),
  fc.constant<Route>({ _tag: "SiteContact" }),
  fc
    .constantFrom("terms" as const, "privacy" as const)
    .map((page): Route => ({ _tag: "Legal", page })),
  fc
    .option(arbSafeToken, { nil: undefined })
    .map(
      (invitation): Route =>
        invitation === undefined ? { _tag: "SignUp" } : { _tag: "SignUp", invitation },
    ),
  fc
    .option(fc.constantFrom("/w/novak-design", "/account/profile", "/"), { nil: undefined })
    .map(
      (returnTo): Route =>
        returnTo === undefined ? { _tag: "SignIn" } : { _tag: "SignIn", returnTo },
    ),
  fc
    .constantFrom("jana@example.cz", "user+1@test.org")
    .map((email): Route => ({ _tag: "CheckEmail", email })),
  fc
    .tuple(fc.constantFrom("verify" as const, "magic" as const, "reset" as const), arbSafeToken)
    .map(([kind, token]): Route => ({ _tag: "AuthLink", kind, token })),
  fc
    .option(arbSafeToken, { nil: undefined })
    .map(
      (token): Route =>
        token === undefined ? { _tag: "ResetPassword" } : { _tag: "ResetPassword", token },
    ),
  fc.constant<Route>({ _tag: "AndroidDownload" }),
  arbSafeToken.map((t): Route => ({ _tag: "Share", token: ShareToken.make(`v1.${t}`) })),
  arbSafeToken.map((consentId): Route => ({ _tag: "McpConsent", consentId })),
  arbSafeToken.map((token): Route => ({ _tag: "CliAuthorize", token })),
  arbSafeToken.map((token): Route => ({ _tag: "Invitation", token })),
  fc
    .constantFrom("not_found" as const, "no_access" as const, "server" as const, "offline" as const)
    .map((kind): Route => ({ _tag: "Error", kind })),
  fc
    .option(fc.integer({ min: 1, max: 4 }), { nil: undefined })
    .map(
      (step): Route => (step === undefined ? { _tag: "Onboarding" } : { _tag: "Onboarding", step }),
    ),
  fc
    .constantFrom(
      "profile" as const,
      "appearance" as const,
      "security" as const,
      "sessions" as const,
      "danger" as const,
    )
    .map((tab): Route => ({ _tag: "Account", tab })),
  arbSlug.map((ws): Route => ({ _tag: "Dashboard", ws })),
  fc
    .record(
      {
        ws: arbSlug,
        text: arbSearchText,
        status: fc.constantFrom("draft" as const, "issued" as const, "cancelled" as const),
        kind: fc.constantFrom(
          "invoice" as const,
          "proforma" as const,
          "payment_tax_document" as const,
          "credit_note" as const,
        ),
        settlement: fc.constantFrom(
          "unpaid" as const,
          "partially_paid" as const,
          "paid" as const,
          "overpaid" as const,
        ),
        overdue: fc.boolean(),
        contact: arbContactId,
        from: arbIsoDate,
        to: arbIsoDate,
      },
      { requiredKeys: ["ws"] },
    )
    .map(({ ws, ...query }): Route => ({ _tag: "Documents", ws, query })),
  fc
    .record(
      {
        ws: arbSlug,
        kind: fc.constantFrom("invoice" as const, "proforma" as const),
        from: fc.oneof(
          arbContactId.map((id) => ({ _tag: "Contact" as const, id })),
          arbTemplateId.map((id) => ({ _tag: "Template" as const, id })),
          arbDocId.map((id) => ({ _tag: "Duplicate" as const, id })),
        ),
      },
      { requiredKeys: ["ws", "kind"] },
    )
    .map((r): Route => ({ _tag: "DocumentNew", ...r })),
  fc.tuple(arbSlug, arbDocId).map(([ws, id]): Route => ({ _tag: "DocumentEdit", ws, id })),
  fc
    .record(
      {
        ws: arbSlug,
        id: arbDocId,
        tab: fc.constantFrom(
          "preview" as const,
          "payments" as const,
          "share" as const,
          "history" as const,
        ),
        dialog: fc.constantFrom(
          "issue" as const,
          "payment" as const,
          "send" as const,
          "cancel" as const,
          "correct" as const,
        ),
      },
      { requiredKeys: ["ws", "id", "tab"] },
    )
    .map((r): Route => ({ _tag: "Document", ...r })),
  arbSlug.map((ws): Route => ({ _tag: "Templates", ws })),
  fc
    .record(
      {
        ws: arbSlug,
        tab: fc.constantFrom("template" as const, "schedule" as const),
        from: arbDocId,
      },
      { requiredKeys: ["ws", "tab"] },
    )
    .map((r): Route => ({ _tag: "TemplateNew", ...r })),
  fc
    .record({
      ws: arbSlug,
      id: arbTemplateId,
      tab: fc.constantFrom("template" as const, "schedule" as const, "runs" as const),
    })
    .map((r): Route => ({ _tag: "Template", ...r })),
  fc
    .record(
      {
        ws: arbSlug,
        text: arbSearchText,
        incomplete: fc.boolean(),
      },
      { requiredKeys: ["ws"] },
    )
    .map(({ ws, ...query }): Route => ({ _tag: "Expenses", ws, query })),
  arbSlug.map((ws): Route => ({ _tag: "ExpenseCapture", ws })),
  fc
    .record(
      {
        ws: arbSlug,
        attachment: arbAttachmentId,
        job: arbSafeToken,
      },
      { requiredKeys: ["ws"] },
    )
    .map((r): Route => ({ _tag: "ExpenseNew", ...r })),
  fc
    .record(
      {
        ws: arbSlug,
        id: arbExpenseId,
        mode: fc.constantFrom("view" as const, "edit" as const),
        attachment: arbAttachmentId,
        job: arbSafeToken,
      },
      { requiredKeys: ["ws", "id", "mode"] },
    )
    .map((r): Route => ({ _tag: "Expense", ...r })),
  fc
    .record(
      {
        ws: arbSlug,
        status: fc.constantFrom(
          "unmatched" as const,
          "partially_matched" as const,
          "matched" as const,
          "ignored" as const,
        ),
        direction: fc.constantFrom("in" as const, "out" as const),
        bankAccountId: arbBankAccountId,
        search: arbSearchText,
      },
      { requiredKeys: ["ws"] },
    )
    .map(({ ws, ...query }): Route => ({ _tag: "BankMovements", ws, query })),
  fc.tuple(arbSlug, arbBankMovementId).map(([ws, id]): Route => ({ _tag: "BankMovement", ws, id })),
  fc
    .record(
      {
        ws: arbSlug,
        text: arbSearchText,
        role: fc.constantFrom("customer" as const, "supplier" as const),
        archived: fc.boolean(),
      },
      { requiredKeys: ["ws"] },
    )
    .map(({ ws, ...query }): Route => ({ _tag: "Contacts", ws, query })),
  arbSlug.map((ws): Route => ({ _tag: "ContactNew", ws })),
  fc
    .record({
      ws: arbSlug,
      id: arbContactId,
      mode: fc.constantFrom("view" as const, "edit" as const),
    })
    .map((r): Route => ({ _tag: "Contact", ...r })),
  fc
    .record({ ws: arbSlug, text: arbSearchText }, { requiredKeys: ["ws"] })
    .map((r): Route => ({ _tag: "PriceList", ...r })),
  fc
    .record({
      ws: arbSlug,
      report: fc.constantFrom(...ViewModels.ReportTab.literals),
      period: arbPeriod,
    })
    .map((r): Route => ({ _tag: "Reports", ...r })),
  fc
    .record({
      ws: arbSlug,
      section: fc.constantFrom(...ViewModels.SettingsSection.literals),
    })
    .map((r): Route => ({ _tag: "Settings", ...r })),
  arbSlug.map((ws): Route => ({ _tag: "More", ws })),
);

// Representative sample of every single one of the 33 Route tags for exhaustive gate verification.
const WS_MEMBER = DEMO_WORKSPACE.slug;
const WS_NON_MEMBER = WorkspaceSlug.make("foreign-workspace");

const sampleRoutesFor = (ws: WorkspaceSlug): ReadonlyArray<Route> => [
  { _tag: "Landing" },
  { _tag: "DeveloperDocs", page: "cli" },
  { _tag: "About" },
  { _tag: "SiteContact" },
  { _tag: "Legal", page: "terms" },
  { _tag: "SignUp" },
  { _tag: "SignIn" },
  { _tag: "CheckEmail", email: "a@b.cz" },
  { _tag: "AuthLink", kind: "verify", token: "tok1" },
  { _tag: "ResetPassword" },
  { _tag: "AndroidDownload" },
  { _tag: "Share", token: ShareToken.make("v1.tok") },
  { _tag: "McpConsent", consentId: "c1" },
  { _tag: "Invitation", token: "inv1" },
  { _tag: "Error", kind: "not_found" },
  { _tag: "CliAuthorize", token: "cli-tok1" },
  { _tag: "Onboarding" },
  { _tag: "Account", tab: "profile" },
  { _tag: "Dashboard", ws },
  { _tag: "Documents", ws, query: {} },
  { _tag: "DocumentNew", ws, kind: "invoice" },
  { _tag: "DocumentEdit", ws, id: DocumentId.make(demoId(10)) },
  { _tag: "Document", ws, id: DocumentId.make(demoId(10)), tab: "preview" },
  { _tag: "Templates", ws },
  { _tag: "TemplateNew", ws, tab: "template" },
  { _tag: "Template", ws, id: TemplateId.make(demoId(11)), tab: "template" },
  { _tag: "Expenses", ws, query: {} },
  { _tag: "ExpenseCapture", ws },
  { _tag: "ExpenseNew", ws },
  { _tag: "Expense", ws, id: ExpenseId.make(demoId(12)), mode: "view" },
  { _tag: "BankMovements", ws, query: {} },
  { _tag: "BankMovement", ws, id: BankMovementId.make(demoId(15)) },
  { _tag: "Contacts", ws, query: {} },
  { _tag: "ContactNew", ws },
  { _tag: "Contact", ws, id: ContactId.make(demoId(13)), mode: "view" },
  { _tag: "PriceList", ws },
  { _tag: "Reports", ws, report: "revenue", period: "2026" },
  { _tag: "Settings", ws, section: "issuingEntity" },
  { _tag: "More", ws },
];

const expectedScope = {
  Landing: "public",
  DeveloperDocs: "public",
  About: "public",
  SiteContact: "public",
  Legal: "public",
  SignUp: "public",
  SignIn: "public",
  CheckEmail: "public",
  AuthLink: "public",
  ResetPassword: "public",
  AndroidDownload: "public",
  Share: "public",
  McpConsent: "public",
  Invitation: "public",
  Error: "public",
  CliAuthorize: "account",
  Onboarding: "account",
  Account: "account",
  Dashboard: "workspace",
  Documents: "workspace",
  DocumentNew: "workspace",
  DocumentEdit: "workspace",
  Document: "workspace",
  Templates: "workspace",
  TemplateNew: "workspace",
  Template: "workspace",
  Expenses: "workspace",
  ExpenseCapture: "workspace",
  ExpenseNew: "workspace",
  Expense: "workspace",
  BankMovements: "workspace",
  BankMovement: "workspace",
  Contacts: "workspace",
  ContactNew: "workspace",
  Contact: "workspace",
  PriceList: "workspace",
  Reports: "workspace",
  Settings: "workspace",
  More: "workspace",
} satisfies Record<Route["_tag"], "public" | "account" | "workspace">;

const mkFailure = (tag: FailureTag = "Offline"): Failure => ({
  tag,
  surface: "banner",
  text: { key: "error.offline" },
  issues: [],
  retryable: true,
  staleRevision: false,
  freshBotProof: false,
  requestId: null,
});

const bootModel = (path: string, session: SessionState, prefs: Prefs = defaultPrefs("cs")): Model =>
  init({ path, prefs, session, today: "2026-11-26" }).model;

// --- 1. Route round-trip & Shell gate invariants -------------------------------------------------

describe("route round-trip & Shell access gate invariants", () => {
  test("toPath -> fromPath round-trips across all 30 Route variants (fast-check)", async () => {
    await fc.assert(
      fc.property(arbRoute, (route) => {
        const path = href(route);
        expect(Str.startsWith("/")(path)).toBe(true);
        const parsed = routeFromPath(path);
        expect(parsed).toEqual(route);
      }),
      { numRuns: 200, seed: 20261124 },
    );
  });

  test("browser history preserves the selected tab in workspace Account links", () => {
    for (const path of ["/w/acme/account?tab=appearance", "/w/acme/account/appearance"]) {
      const matched = Option.getOrThrow(BrowserRoutes.parse(path));
      expect(routeFromPath(BrowserRoutes.print(matched))).toEqual({
        _tag: "Account",
        tab: "appearance",
      });
    }
  });

  test("Effect UI router preserves app URLs and leaves other mount points native", () => {
    for (const route of sampleRoutesFor(WS_MEMBER)) {
      const matched = Option.getOrThrow(BrowserRoutes.parse(href(route)));
      expect(matched._tag).not.toBe("UnknownPath");
    }
    expect(routeFromPath("/s/v1.demo")).toEqual(routeFromPath("/i/v1.demo"));
    expect(routeFromPath("/consent/demo")).toEqual(routeFromPath("/oauth/consent?consent_id=demo"));
    expect(Option.getOrThrow(BrowserRoutes.parse("/s/v1.demo"))._tag).toBe("ShareAlias");
    expect(Option.getOrThrow(BrowserRoutes.parse("/consent/demo"))._tag).toBe("McpConsentAlias");
    expect(Option.getOrThrow(BrowserRoutes.parse("/i/demo.pdf"))._tag).toBe("Share");
    expect(Option.getOrThrow(BrowserRoutes.parse("/s/demo.pdf"))._tag).toBe("ShareAlias");

    for (const url of [
      "/app",
      "/app/",
      "/app/w/example",
      "/api/v1/shares/token/pdf",
      "/api/auth/get-session",
      "/mcp",
      "/mcp/server-card",
      "/.well-known/oauth-protected-resource/mcp",
      "/manifest.webmanifest",
      "/llms.txt",
      "/llms-full.txt",
      "/robots.txt",
      "/sitemap.xml",
      "/index.md",
      "/docs/mcp.md?download=1",
      ...Arr.map(DEVELOPER_DOCS, (page) => page.mirror),
      "/android.md",
      "/about.md",
      "/contact.md",
      "/privacy.md",
      "/legal/privacy.md",
      "/legal/terms.md",
      "/download.pdf?language=en",
      "/legal/unknown.pdf",
    ]) {
      expect(BrowserRoutes.parse(url).pipe(Option.isNone)).toBe(true);
    }
  });

  test("unknown paths resolve to NOT_FOUND", () => {
    for (const bad of [
      "/no/such/page",
      "/w/",
      "/legal/unknown",
      "/account/nope",
      "/error/bogus",
      "/cli",
      "/docs/nope",
      "/docs/developers",
    ]) {
      expect(routeFromPath(bad)).toEqual(NOT_FOUND);
    }
  });

  test("Shell gate exhaustively enforces public/account/workspace across all 5 session states", () => {
    const signedInSession: SessionState = {
      _tag: "SignedIn",
      user: { ...DEMO_USER },
      workspaces: DEMO_WORKSPACES,
    };
    const unavailableSession: SessionState = {
      _tag: "Unavailable",
      failure: mkFailure("Offline"),
    };
    const sessions: ReadonlyArray<SessionState> = [
      { _tag: "Unknown" },
      { _tag: "Anonymous" },
      unavailableSession,
      signedInSession,
    ];

    const memberRoutes = sampleRoutesFor(WS_MEMBER);
    const nonMemberRoutes = sampleRoutesFor(WS_NON_MEMBER);
    expect(new Set<string>(Arr.map(memberRoutes, (route) => route._tag))).toEqual(
      new Set(Rec.keys(expectedScope)),
    );

    let checks = 0;

    const expectedMemberGate = (
      route: (typeof memberRoutes)[number],
      scope: (typeof expectedScope)[keyof typeof expectedScope],
      session: SessionState,
    ): Gate => {
      if (route._tag === "Landing" && session._tag === "SignedIn") {
        return { _tag: "Redirect", route: { _tag: "Dashboard", ws: WS_MEMBER } };
      }
      if (scope === "public" || session._tag === "SignedIn") return { _tag: "Allow" };
      if (session._tag === "Unknown") return { _tag: "Wait" };
      if (session._tag === "Unavailable") return { _tag: "Retry" };
      return { _tag: "Redirect", route: { _tag: "SignIn", returnTo: href(route) } };
    };

    for (const route of memberRoutes) {
      const scope = expectedScope[route._tag];
      for (const session of sessions) {
        const result = gate(route, session, href(route), null);
        checks += 1;
        expect(result).toEqual(expectedMemberGate(route, scope, session));
      }
    }

    // Signed-in non-member on every workspace route must redirect to no_access
    for (const route of nonMemberRoutes) {
      const scope = expectedScope[route._tag];
      const result = gate(route, signedInSession, href(route), null);
      checks += 1;
      let expected: Gate = { _tag: "Allow" };
      if (route._tag === "Landing") {
        expected = { _tag: "Redirect", route: { _tag: "Dashboard", ws: WS_MEMBER } };
      } else if (scope === "workspace") {
        expected = { _tag: "Redirect", route: { _tag: "Error", kind: "no_access" } };
      }
      expect(result).toEqual(expected);
    }

    expect(checks).toBe(Rec.keys(expectedScope).length * 5);
  });

  test("signed-in Landing goes to the remembered, first open or first Workspace, else onboarding", () => {
    const summary = (slug: string, closed: boolean) => ({
      ...DEMO_WORKSPACE,
      slug: WorkspaceSlug.make(slug),
      closed,
    });
    const open = summary("open-co", false);
    const shut = summary("shut-co", true);
    const other = summary("other-co", false);
    const cases: ReadonlyArray<readonly [ReadonlyArray<typeof open>, string | null, Route]> = [
      [[open, other], "other-co", { _tag: "Dashboard", ws: other.slug }],
      [[open, shut], "shut-co", { _tag: "Dashboard", ws: shut.slug }],
      [[shut, open], "removed-co", { _tag: "Dashboard", ws: open.slug }],
      [[shut, open], null, { _tag: "Dashboard", ws: open.slug }],
      [[shut], null, { _tag: "Dashboard", ws: shut.slug }],
      [[], "removed-co", { _tag: "Onboarding" }],
    ];
    for (const [workspaces, remembered, home] of cases) {
      const session: SessionState = { _tag: "SignedIn", user: { ...DEMO_USER }, workspaces };
      expect(gate({ _tag: "Landing" }, session, "/", remembered)).toEqual({
        _tag: "Redirect",
        route: home,
      });
      expect(href(home)).not.toBe("/");
    }
    // Every other public route, including auth and invite callbacks, stays reachable signed in.
    const signedInSession: SessionState = {
      _tag: "SignedIn",
      user: { ...DEMO_USER },
      workspaces: DEMO_WORKSPACES,
    };
    for (const path of [
      magicSignInCallback,
      "/sign-in?returnTo=%2Fw%2Fnovak-design",
      "/auth/verify/tok1",
      "/invite/inv1",
      "/oauth/consent?consent_id=c1",
    ]) {
      const route = routeFromPath(path);
      expect(route._tag).not.toBe("Landing");
      expect(gate(route, signedInSession, path, null)).toEqual({ _tag: "Allow" });
    }
  });
});

// --- 2. Remote<A> sequence-guard invariants ------------------------------------------------------

describe("Remote<A> sequence-guard invariants", () => {
  type Op =
    | { readonly kind: "load" }
    | { readonly kind: "succeed"; readonly seqDelta: -2 | -1 | 0 | 1; readonly value: number }
    | { readonly kind: "fail"; readonly seqDelta: -2 | -1 | 0 | 1; readonly msg: FailureTag };

  const arbOp: fc.Arbitrary<Op> = fc.oneof(
    fc.constant<Op>({ kind: "load" }),
    fc.record({
      kind: fc.constant("succeed" as const),
      seqDelta: fc.constantFrom(-2 as const, -1 as const, 0 as const, 1 as const),
      value: fc.integer({ min: -1000, max: 1000 }),
    }),
    fc.record({
      kind: fc.constant("fail" as const),
      seqDelta: fc.constantFrom(-2 as const, -1 as const, 0 as const, 1 as const),
      msg: fc.constantFrom("Timeout" as const, "Offline" as const, "Unexpected" as const),
    }),
  );

  test("stale, future, and post-settlement replies never overwrite newer loads or data (fast-check)", async () => {
    await fc.assert(
      fc.property(fc.array(arbOp, { minLength: 1, maxLength: 50 }), (ops) => {
        let state: Remote.Remote<number> = Remote.idle;

        for (const op of ops) {
          const prev = state;
          const prevSeq = Remote.seqOf(prev);
          let expected: Remote.Remote<number>;
          let ignoredReply = false;

          switch (op.kind) {
            case "load": {
              state = Remote.load(prev);
              const seq = prevSeq + 1;
              expected =
                prev._tag === "Loaded" || prev._tag === "Refreshing"
                  ? { _tag: "Refreshing", seq, data: prev.data }
                  : { _tag: "Loading", seq };
              break;
            }
            case "succeed": {
              const targetSeq = Math.max(0, prevSeq + op.seqDelta);
              state = Remote.succeed(prev, targetSeq, op.value);
              ignoredReply = !Remote.isPending(prev) || targetSeq !== prevSeq;
              expected = ignoredReply ? prev : { _tag: "Loaded", seq: prevSeq, data: op.value };
              break;
            }
            case "fail": {
              const targetSeq = Math.max(0, prevSeq + op.seqDelta);
              const failure: Failure = mkFailure(op.msg);
              state = Remote.fail(prev, targetSeq, failure);
              ignoredReply = !Remote.isPending(prev) || targetSeq !== prevSeq;
              expected = ignoredReply ? prev : { _tag: "Failed", seq: prevSeq, failure };
              break;
            }
          }

          expect(state).toEqual(expected);
          expect(Remote.isPending(state)).toBe(
            expected._tag === "Loading" || expected._tag === "Refreshing",
          );
          expect(Remote.dataOf(state)).toBe(
            expected._tag === "Loaded" || expected._tag === "Refreshing"
              ? expected.data
              : undefined,
          );
          expect(ignoredReply && state !== prev).toBe(false);
          expect(Remote.seqOf(state)).toBeGreaterThanOrEqual(prevSeq);
        }
      }),
      { numRuns: 200, seed: 20261125 },
    );
  });

  test("deterministic out-of-order reply scenario: slow load #1 cannot overwrite load #2", () => {
    const r1 = Remote.load<string>(Remote.idle);
    expect(r1).toEqual({ _tag: "Loading", seq: 1 });

    const r2 = Remote.load(r1);
    expect(r2).toEqual({ _tag: "Loading", seq: 2 });

    // Stale reply for seq 1 is ignored
    const afterStale = Remote.succeed(r2, 1, "stale-v1");
    expect(afterStale).toBe(r2);

    // Current reply for seq 2 succeeds
    const afterCurrent = Remote.succeed(afterStale, 2, "fresh-v2");
    expect(afterCurrent).toEqual({ _tag: "Loaded", seq: 2, data: "fresh-v2" });

    // Duplicate/late failure for seq 2 after settlement is ignored
    const afterLateFail = Remote.fail(afterCurrent, 2, mkFailure("Offline"));
    expect(afterLateFail).toBe(afterCurrent);

    // Refresh preserves shown data while seq advances to 3
    const r3 = Remote.load(afterCurrent);
    expect(r3).toEqual({ _tag: "Refreshing", seq: 3, data: "fresh-v2" });
    expect(Remote.succeed(r3, 2, "old")).toBe(r3);
  });
});

// --- 3. Shell update & prefs invariants ----------------------------------------------------------

describe("Shell update & prefs invariants", () => {
  const signedInSession: SessionState = {
    _tag: "SignedIn",
    user: { ...DEMO_USER },
    workspaces: DEMO_WORKSPACES,
  };

  test("redirects only after the request that refreshes the session succeeds", () => {
    const path = "/sign-in";
    const destination = `/w/${WS_MEMBER}/documents`;
    const signedOut = bootModel(path, { _tag: "Anonymous" });
    const refresh = update(
      signedOut,
      Message.PageIntent({
        path,
        intent: Intent_.reloadSession({ _tag: "Path", path: destination, replace: true }),
      }),
    );
    expect(refresh.model.path).toBe(path);
    expect(refresh.model.pendingNav).toEqual({ _tag: "Path", path: destination, replace: true });
    expect(refresh.commands).toHaveLength(1);

    const stale = update(
      refresh.model,
      Message.LoadedSession({ seq: signedOut.sessionSeq, state: signedInSession }),
    );
    expect(stale.model).toBe(refresh.model);

    const loaded = update(
      refresh.model,
      Message.LoadedSession({ seq: refresh.model.sessionSeq, state: signedInSession }),
    );
    expect(loaded.model.session).toEqual(signedInSession);
    expect(loaded.commands?.[0]).toMatchObject({ args: { path: destination, replace: true } });
    const navigated = update(loaded.model, Message.ChangedUrl({ path: destination }));
    expect(navigated.model).toMatchObject({ path: destination, waitingForSession: false });
    expect(navigated.model.route._tag).toBe("Documents");
  });

  test("plain sign-in selects a workspace or onboarding from the refreshed membership", () => {
    const path = "/sign-in";
    const signedOut = bootModel(path, { _tag: "Anonymous" });
    const refresh = update(
      signedOut,
      Message.PageIntent({ path, intent: Intent_.reloadSession({ _tag: "DefaultSignedIn" }) }),
    );
    for (const [state, destination] of [
      [signedInSession, `/w/${WS_MEMBER}`],
      [{ ...signedInSession, workspaces: [] }, "/onboarding"],
    ] as const) {
      const loaded = update(
        refresh.model,
        Message.LoadedSession({ seq: refresh.model.sessionSeq, state }),
      );
      expect(loaded.commands?.[0]).toMatchObject({ args: { path: destination, replace: true } });
      const result = update(loaded.model, Message.ChangedUrl({ path: destination }));
      expect(result.model).toMatchObject({ path: destination, waitingForSession: false });
    }
  });

  test("Landing renders at once and is replaced by the dashboard once the session is signed in", () => {
    const cold = init({
      path: "/",
      prefs: defaultPrefs("cs"),
      session: { _tag: "Unknown" },
      today: "2026-11-26",
    });
    expect(cold.model).toMatchObject({
      path: "/",
      route: { _tag: "Landing" },
      waitingForSession: false,
    });
    expect(cold.commands).toHaveLength(1);
    const seq = cold.model.sessionSeq;
    // The server confirmed anonymity: caches a previous session left on this origin are wiped.
    const anonymous = update(
      cold.model,
      Message.LoadedSession({ seq, state: { _tag: "Anonymous" } }),
    );
    expect(anonymous.model).toMatchObject({ path: "/", route: { _tag: "Landing" } });
    expect(anonymous.commands).toHaveLength(1);
    // A failed load proves nothing about the session, so it wipes nothing.
    const unavailable = update(
      cold.model,
      Message.LoadedSession({ seq, state: { _tag: "Unavailable", failure: mkFailure() } }),
    );
    expect(unavailable.model).toMatchObject({ path: "/", route: { _tag: "Landing" } });
    expect(unavailable.commands ?? []).toEqual([]);
    for (const [state, destination] of [
      [signedInSession, `/w/${WS_MEMBER}`],
      [{ ...signedInSession, workspaces: [] }, "/onboarding"],
    ] as const) {
      const settled = update(cold.model, Message.LoadedSession({ seq, state }));
      expect(settled.model.path).toBe(destination);
      expect(settled.commands?.[0]).toMatchObject({ args: { path: destination, replace: true } });
      expect(settled.model.lastWorkspace).toBe(destination === "/onboarding" ? null : WS_MEMBER);
    }
  });

  test("visiting a Workspace remembers it for later visits to / and plain sign-ins", () => {
    const other = DEMO_WORKSPACES[1]?.slug ?? WS_MEMBER;
    expect(other).not.toBe(WS_MEMBER);
    const onOther = bootModel(`/w/${other}/documents`, signedInSession);
    expect(onOther.lastWorkspace).toBe(other);
    const booted = init({
      path: `/w/${other}/documents`,
      prefs: defaultPrefs("cs"),
      session: signedInSession,
      today: "2026-11-26",
    });
    // Booting signed in also activates the user's local store (ADR-0014): one more command.
    expect(booted.commands).toHaveLength(2);
    expect(booted.commands?.[0]).toMatchObject({ args: { name: "PersistLastWorkspace" } });
    const sameAgain = update(onOther, Message.ChangedUrl({ path: `/w/${other}` }));
    expect(sameAgain.model.lastWorkspace).toBe(other);
    expect(sameAgain.commands ?? []).toEqual([]);

    const home = update(onOther, Message.ChangedUrl({ path: "/" }));
    expect(home.model).toMatchObject({
      path: `/w/${other}`,
      route: { _tag: "Dashboard", ws: other },
    });
    expect(home.commands).toHaveLength(1);
    expect(home.commands?.[0]).toMatchObject({ args: { path: `/w/${other}`, replace: true } });

    const signIn = init({
      path: "/sign-in",
      prefs: defaultPrefs("cs"),
      session: { _tag: "Anonymous" },
      today: "2026-11-26",
      lastWorkspace: other,
    }).model;
    const refresh = update(
      signIn,
      Message.PageIntent({
        path: "/sign-in",
        intent: Intent_.reloadSession({ _tag: "DefaultSignedIn" }),
      }),
    );
    const loaded = update(
      refresh.model,
      Message.LoadedSession({ seq: refresh.model.sessionSeq, state: signedInSession }),
    );
    expect(loaded.commands?.[0]).toMatchObject({ args: { path: `/w/${other}`, replace: true } });
  });

  test("ignores intents from other routes and while the protected shell waits", () => {
    const path = `/w/${WS_MEMBER}/documents`;
    const intent = Intent_.toast("stale", "info");
    const open = bootModel(path, signedInSession);
    expect(update(open, Message.PageIntent({ path: "/", intent })).model).toBe(open);
    const waiting = bootModel(path, { _tag: "Unknown" });
    expect(waiting.waitingForSession).toBe(true);
    expect(update(waiting, Message.PageIntent({ path, intent })).model).toBe(waiting);
  });

  test("the shell navigation command accepts same-origin destinations only", async () => {
    const actual = await Effect.runPromise(
      Effect.gen(function* () {
        const router = yield* Router.Router;
        const external = yield* Navigate.make({ path: "https://example.invalid/", replace: false })
          .effect;
        const internal = yield* Navigate.make({ path: "/sign-in", replace: false }).effect;
        return { external, internal, path: router.location().url };
      }).pipe(
        Effect.provide(
          Navigate.layer.pipe(Layer.provideMerge(Router.memory({ routes: BrowserRoutes }))),
        ),
      ),
    );
    expect(actual).toEqual({ external: "blocked", internal: "navigated", path: "/sign-in" });
  });

  test("workspace switcher toggle, close, and navigation reset invariants", () => {
    const wsModel = bootModel(`/w/${WS_MEMBER}`, signedInSession);
    expect(wsModel.switcherOpen).toBe(false);

    const opened = update(wsModel, Message.ToggledSwitcher()).model;
    expect(opened.switcherOpen).toBe(true);

    const toggledClosed = update(opened, Message.ToggledSwitcher()).model;
    expect(toggledClosed.switcherOpen).toBe(false);

    const shortcutOpened = update(toggledClosed, Message.ToggledSwitcher()).model;
    expect(shortcutOpened.switcherOpen).toBe(true);
    // Ctrl/Cmd+K belongs to the command palette now; it leaves the switcher alone.
    const palette = update(toggledClosed, Message.PressedPaletteShortcut()).model;
    expect(palette.switcherOpen).toBe(false);
    expect(palette.palette.open).toBe(true);

    const closed = update(shortcutOpened, Message.ClosedSwitcher()).model;
    expect(closed.switcherOpen).toBe(false);

    // Idempotent close
    expect(update(closed, Message.ClosedSwitcher()).model.switcherOpen).toBe(false);

    // Navigation closes an open switcher
    const afterNav = update(
      shortcutOpened,
      Message.ChangedUrl({ path: `/w/${WS_MEMBER}/documents` }),
    ).model;
    expect(afterNav.switcherOpen).toBe(false);

    // The palette shortcut works site-wide, including public and account routes
    for (const path of ["/legal/terms", "/account/profile"]) {
      const publicModel = bootModel(path, signedInSession);
      const onPublic = update(publicModel, Message.PressedPaletteShortcut()).model;
      expect(onPublic.switcherOpen).toBe(false);
      expect(onPublic.palette.open).toBe(true);
    }
  });

  test("prefs serialize/parse round-trip exhaustively across every locale × preset combination", () => {
    const locales: ReadonlyArray<Locale> = I18n.LOCALES;
    const styles: ReadonlyArray<ThemeStyle> = ["elegant", "cozy"];
    const modes: ReadonlyArray<ThemeMode> = ["system", "light", "dark"];
    const contrasts: ReadonlyArray<ThemeContrast> = ["standard", "medium", "high"];
    const presets: ReadonlyArray<ThemePresetId> = Theme.PRESET_IDS;

    let count = 0;
    for (const locale of locales) {
      for (const style of styles) {
        for (const mode of modes) {
          for (const contrast of contrasts) {
            for (const id of presets) {
              const prefs: Prefs = {
                locale,
                style,
                mode,
                contrast,
                theme: { _tag: "Preset", id },
              };
              const serialized = serializePrefs(prefs);
              const parsed = parsePrefs(serialized);
              expect(parsed).toEqual(Option.some(prefs));
              // Cookie round-trip
              const header = `other=1; ${PREFS_COOKIE}=${encodeURIComponent(serialized)}; theme=x`;
              const fromCookie = parsePrefs(readCookie(header, PREFS_COOKIE));
              expect(fromCookie).toEqual(Option.some(prefs));
              count += 1;
            }
          }
        }
      }
    }

    expect(count).toBe(
      locales.length * styles.length * modes.length * contrasts.length * presets.length,
    );
    expect(count).toBe(6 * 2 * 3 * 3 * 6);
  });

  test("prefs serialize/parse round-trip across random custom hex seeds (fast-check)", async () => {
    const arbHex = fc
      .integer({ min: 0, max: 0xffffff })
      .map((n) => `#${Str.toUpperCase(Str.padStart(6, "0")(n.toString(16)))}`);

    const arbSeedPrefs: fc.Arbitrary<Prefs> = fc.record({
      locale: fc.constantFrom(...I18n.LOCALES),
      style: fc.constantFrom("elegant" as const, "cozy" as const),
      mode: fc.constantFrom("system" as const, "light" as const, "dark" as const),
      contrast: fc.constantFrom("standard" as const, "medium" as const, "high" as const),
      theme: arbHex.map((hex) => ({ _tag: "Seed" as const, hex })),
    });

    await fc.assert(
      fc.property(arbSeedPrefs, (prefs) => {
        const parsed = parsePrefs(serializePrefs(prefs));
        expect(parsed).toEqual(Option.some(prefs));
      }),
      { numRuns: 100, seed: 20261126 },
    );
  });

  test("parsePrefs returns None for empty and malformed inputs", () => {
    const jsonEncoder = Schema.encodeEffect(Schema.fromJsonString(Schema.Json));
    const encodeJson = (value: Schema.Json) => jsonEncoder(value).pipe(Effect.runSync);
    const malformed = [
      null,
      undefined,
      "",
      "{}",
      "not-json",
      encodeJson({
        locale: "de",
        style: "elegant",
        mode: "dark",
        contrast: "standard",
        theme: { _tag: "Preset", id: "forest" },
      }),
      encodeJson({
        locale: "cs",
        style: "brutalist",
        mode: "dark",
        contrast: "standard",
        theme: { _tag: "Preset", id: "forest" },
      }),
      encodeJson({
        locale: "cs",
        style: "elegant",
        mode: "dark",
        contrast: "standard",
        theme: { _tag: "Seed", hex: "not-hex" },
      }),
    ];
    for (const raw of malformed) {
      expect(parsePrefs(raw).pipe(Option.isNone)).toBe(true);
    }
  });
});

// --- 4. Static architecture checks ---------------------------------------------------------------

const walkFiles = (dir: string, ext: string): ReadonlyArray<string> =>
  [...new Bun.Glob(`**/*${ext}`).scanSync({ cwd: dir, absolute: true, dot: true })].sort(
    Order.String,
  );

const stripCssComments = (src: string): string => Str.replace(/\/\*[\s\S]*?\*\//g, "")(src);

const literal = (node: ts.Node | undefined): string | undefined =>
  Option.fromUndefinedOr(node).pipe(
    Option.filter(ts.isStringLiteralLike),
    Option.map((textNode) => textNode.text),
    Option.getOrUndefined,
  );

const member = (
  node: ts.Node,
): { readonly receiver: ts.Expression; readonly name?: string } | undefined => {
  if (ts.isPropertyAccessExpression(node))
    return { receiver: node.expression, name: node.name.text };
  if (ts.isElementAccessExpression(node)) {
    const name = literal(node.argumentExpression);
    return name === undefined ? { receiver: node.expression } : { receiver: node.expression, name };
  }
  return undefined;
};

const retired = "foldkit";
const forbiddenPackage = (name: string) =>
  Arr.some(
    ["react", "react-dom", retired],
    (root) => name === root || Str.startsWith(`${root}/`)(name),
  ) || Str.startsWith(`@${retired}/`)(name);

const domMutators = new Set([
  "innerHTML",
  "outerHTML",
  "insertAdjacentHTML",
  "appendChild",
  "removeChild",
  "replaceChild",
  "replaceChildren",
  "setAttribute",
  "removeAttribute",
  "toggleAttribute",
  "setHTML",
  "setHTMLUnsafe",
]);
const browserGlobals = new Set(["document", "window"]);
const effectFactories = new Set(["sync", "promise", "tryPromise", "gen", "suspend"]);

// ADR-0014 layer 4. Keep in step with the transport allowlist in biome.jsonc. Effect
// callbacks get no exemption here: deferring a fetch does not move it into the adapter.
const transportAllowlist = ["src/local/", "src/entry.ts", "src/start.ts", "src/entry-server.ts"];
const httpClientDemoFiles = ["src/demo/router.ts", "src/demo/layer.ts"];
const transportGuarded = (path: string) =>
  Str.startsWith("src/")(path) &&
  !Arr.some(transportAllowlist, (entry) =>
    Str.endsWith("/")(entry) ? Str.startsWith(entry)(path) : path === entry,
  );
const mobileTransport = /mobileApiFetch|effect\/http\/(?:Fetch)?HttpClient/;
const transportGlobals = new Set([
  "fetch",
  "XMLHttpRequest",
  "indexedDB",
  "caches",
  "localStorage",
  "sessionStorage",
  "BroadcastChannel",
  "WebSocket",
  "EventSource",
]);
const trailingGlob = /\*\*$/;
// `(x)`, `x as T`, `x satisfies T`, `x!` and `<T>x` evaluate to `x`.
const unwrapExpression = (expression: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(expression) ||
  ts.isAsExpression(expression) ||
  ts.isSatisfiesExpression(expression) ||
  ts.isNonNullExpression(expression) ||
  ts.isTypeAssertionExpression(expression)
    ? unwrapExpression(expression.expression)
    : expression;

const globalObjects = new Set(["globalThis", "window", "self", "top", "parent", "frames"]);
const navigatorMembers = new Set(["locks", "storage", "sendBeacon"]);
const requestBuilders = new Set(["get", "post", "put", "patch", "del", "delete", "make"]);

const bindingNames = (name: ts.BindingName): ReadonlyArray<string> =>
  ts.isIdentifier(name)
    ? [name.text]
    : Arr.flatMap(name.elements, (element) =>
        ts.isOmittedExpression(element) ? [] : bindingNames(element.name),
      );

const importNames = ({ importClause }: ts.ImportDeclaration): ReadonlyArray<string> => {
  const bindings = importClause?.namedBindings;
  let named: ReadonlyArray<string> = [];
  if (bindings !== undefined) {
    named = ts.isNamespaceImport(bindings)
      ? [bindings.name.text]
      : Arr.map(bindings.elements, (element) => element.name.text);
  }
  return importClause?.name === undefined ? named : [importClause.name.text, ...named];
};

const statementNames = (statement: ts.Statement): ReadonlyArray<string> => {
  if (ts.isVariableStatement(statement)) {
    return Arr.flatMap(statement.declarationList.declarations, ({ name }) => bindingNames(name));
  }
  if (ts.isImportDeclaration(statement)) return importNames(statement);
  const named =
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isEnumDeclaration(statement);
  return named && statement.name !== undefined ? [statement.name.text] : [];
};

const loopNames = (node: ts.Node): ReadonlyArray<string> => {
  const loop = ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node);
  const initializer = loop ? node.initializer : undefined;
  return initializer !== undefined && ts.isVariableDeclarationList(initializer)
    ? Arr.flatMap(initializer.declarations, ({ name }) => bindingNames(name))
    : [];
};

// Names a node binds for its own subtree: block statements, parameters, catch and loop variables.
const scopeNames = (node: ts.Node): ReadonlyArray<string> => {
  if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isModuleBlock(node)) {
    return Arr.flatMap(node.statements, statementNames);
  }
  if (ts.isCaseClause(node) || ts.isDefaultClause(node)) {
    return Arr.flatMap(node.statements, statementNames);
  }
  if (ts.isFunctionLike(node)) {
    const own = ts.isFunctionExpression(node) && node.name !== undefined ? [node.name.text] : [];
    return [...own, ...Arr.flatMap(node.parameters, ({ name }) => bindingNames(name))];
  }
  if (ts.isCatchClause(node) && node.variableDeclaration !== undefined) {
    return bindingNames(node.variableDeclaration.name);
  }
  return loopNames(node);
};

// TypeScript types `parent` as present; the source file's is missing at runtime.
const ancestors = (node: ts.Node): ReadonlyArray<ts.Node> => {
  const parent: ts.Node | undefined = node.parent;
  return parent === undefined ? [] : [parent, ...ancestors(parent)];
};

const shadowed = (node: ts.Identifier): boolean =>
  Arr.some(ancestors(node), (scope) => scopeNames(scope).includes(node.text));

const inTypeNode = (node: ts.Node): boolean =>
  Arr.some(
    ancestors(node),
    (ancestor) => ts.isTypeNode(ancestor) && !ts.isExpressionWithTypeArguments(ancestor),
  );

const isValueReference = (node: ts.Identifier): boolean => {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node;
  if (ts.isBindingElement(parent)) return parent.initializer === node;
  if (ts.isShorthandPropertyAssignment(parent)) return !inTypeNode(node);
  if ("name" in parent && parent.name === node) return false;
  const nonValue =
    ts.isQualifiedName(parent) ||
    ts.isImportSpecifier(parent) ||
    ts.isExportSpecifier(parent) ||
    ts.isLabeledStatement(parent) ||
    ts.isBreakOrContinueStatement(parent);
  return !(nonValue || inTypeNode(node));
};

// `window`, `globalThis.self`, `window.window`; `navigator` directly or through them.
const globalReceiver = (expression: ts.Expression): string | undefined => {
  const inner = unwrapExpression(expression);
  if (ts.isIdentifier(inner)) {
    const global = globalObjects.has(inner.text) || inner.text === "navigator";
    return global && !shadowed(inner) ? inner.text : undefined;
  }
  const access = member(inner);
  const object = access === undefined ? undefined : globalReceiver(access.receiver);
  const name = access?.name;
  if (object === undefined || !globalObjects.has(object) || name === undefined) return undefined;
  return globalObjects.has(name) || name === "navigator" ? name : undefined;
};

// An alias may pick the global through `a ? window : b` or `window ?? b`.
const aliasSources = (expression: ts.Expression): ReadonlyArray<ts.Expression> => {
  const inner = unwrapExpression(expression);
  if (ts.isConditionalExpression(inner)) {
    return [...aliasSources(inner.whenTrue), ...aliasSources(inner.whenFalse)];
  }
  const logical =
    ts.isBinaryExpression(inner) &&
    [
      ts.SyntaxKind.BarBarToken,
      ts.SyntaxKind.QuestionQuestionToken,
      ts.SyntaxKind.AmpersandAmpersandToken,
    ].includes(inner.operatorToken.kind);
  return logical ? [...aliasSources(inner.left), ...aliasSources(inner.right)] : [inner];
};

const aliasedGlobal = (expression: ts.Expression): string | undefined =>
  Arr.findFirst(aliasSources(expression), (source) =>
    Option.fromUndefinedOr(globalReceiver(source)),
  ).pipe(Option.getOrUndefined);

const propertyKey = (element: ts.BindingElement): string | undefined => {
  const key = element.propertyName ?? element.name;
  if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) return key.text;
  return ts.isComputedPropertyName(key) ? literal(key.expression) : undefined;
};

const destructuredKey = (pattern: ts.ObjectBindingPattern, receiver: string) => {
  const allowed =
    receiver === "navigator" ? navigatorMembers : new Set([...transportGlobals, "navigator"]);
  return Arr.findFirst(pattern.elements, (element) => {
    const key = element.dotDotDotToken === undefined ? propertyKey(element) : "...";
    const hit =
      key === "..." || (key !== undefined && (allowed.has(key) || globalObjects.has(key)));
    return hit ? Option.some(key) : Option.none();
  }).pipe(Option.getOrUndefined);
};

const aliasTarget = (node: ts.Node): readonly [ts.Node, ts.Expression] | undefined => {
  if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && node.initializer !== undefined) {
    return [node.name, node.initializer];
  }
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ? [node.left, node.right]
    : undefined;
};

const aliasTransport = (node: ts.Node): string | undefined => {
  const target = aliasTarget(node);
  const receiver = target === undefined ? undefined : aliasedGlobal(target[1]);
  if (target === undefined || receiver === undefined) return undefined;
  if (!ts.isObjectBindingPattern(target[0])) return `alias of ${receiver}`;
  const key = destructuredKey(target[0], receiver);
  return key === undefined ? undefined : `${receiver}.${key}`;
};

const requestModules = (file: ts.SourceFile): ReadonlySet<string> =>
  new Set([
    "HttpClientRequest",
    ...Arr.flatMap(file.statements, (statement) =>
      ts.isImportDeclaration(statement) &&
      literal(statement.moduleSpecifier) === "effect/http/HttpClientRequest" &&
      statement.importClause?.namedBindings !== undefined &&
      ts.isNamespaceImport(statement.importClause.namedBindings)
        ? [statement.importClause.namedBindings.name.text]
        : [],
    ),
  ]);

const transportAccess = (node: ts.Node, modules: ReadonlySet<string>): string | undefined => {
  if (ts.isIdentifier(node)) {
    const bare = transportGlobals.has(node.text) && isValueReference(node) && !shadowed(node);
    return bare ? node.text : undefined;
  }
  const access = member(node);
  if (access?.name === undefined) return aliasTransport(node);
  const module = unwrapExpression(access.receiver).getText();
  if (modules.has(module) && requestBuilders.has(access.name)) return `${module}.${access.name}`;
  const receiver = globalReceiver(access.receiver);
  const used = `${receiver}.${access.name}`;
  if (receiver === undefined) return undefined;
  if (globalObjects.has(receiver) && transportGlobals.has(access.name)) return used;
  return receiver === "navigator" && navigatorMembers.has(access.name) ? used : undefined;
};

const jsxSourceExtension = /\.e?tsx$/;

const sourceViolations = (
  filename: string,
  code: string,
  page: boolean,
  transport = false,
): ReadonlyArray<string> => {
  const file = ts.createSourceFile(
    filename,
    code,
    ts.ScriptTarget.Latest,
    true,
    jsxSourceExtension.test(filename) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const violations: string[] = [];
  const record = (node: ts.Node, reason: string) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    violations.push(`${filename}:${line + 1} ${reason}`);
  };
  const modules = requestModules(file);
  const visit = (node: ts.Node, deferred: boolean) => {
    let imported: string | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      imported = literal(node.moduleSpecifier);
    } else if (ts.isExternalModuleReference(node)) {
      imported = literal(node.expression);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      imported = literal(node.argument.literal);
    } else if (ts.isCallExpression(node)) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        node.expression.getText(file) === "require"
      ) {
        imported = literal(node.arguments[0]);
      }
      const call = member(node.expression);
      if (
        page &&
        call?.receiver.getText(file) === "Effect" &&
        call.name !== undefined &&
        Str.startsWith("run")(call.name)
      ) {
        record(node, "starts an Effect inside a page");
      }
    }
    if (imported !== undefined && forbiddenPackage(imported)) record(node, `imports ${imported}`);

    const access = member(node);
    if (access?.name !== undefined && Str.toLowerCase(access.name) === "innerhtml")
      record(node, "accesses raw HTML");
    const transportUse = transport ? transportAccess(node, modules) : undefined;
    if (transportUse !== undefined) record(node, `uses ${transportUse} outside the adapter`);
    if (page && !deferred && access !== undefined && transportUse === undefined) {
      const receiver = access.receiver.getText(file);
      const globalMember = member(access.receiver);
      const explicitGlobal =
        globalMember?.receiver.getText(file) === "globalThis" &&
        globalMember.name !== undefined &&
        browserGlobals.has(globalMember.name);
      const localReceiver = ts.isIdentifier(access.receiver) && shadowed(access.receiver);
      if (
        (browserGlobals.has(receiver) && !localReceiver) ||
        explicitGlobal ||
        (receiver === "history" &&
          ["pushState", "replaceState", "go", "back", "forward"].includes(access.name ?? "")) ||
        (access.name !== undefined && domMutators.has(access.name))
      ) {
        record(node, "accesses browser state or mutates DOM outside an Effect");
      }
    }

    ts.forEachChild(node, (child) => {
      const factory =
        ts.isPropertyAssignment(node) &&
        node.name.getText(file) === "try" &&
        ts.isObjectLiteralExpression(node.parent)
          ? node.parent.parent
          : node;
      const call = ts.isCallExpression(factory) ? member(factory.expression) : undefined;
      const callback = ts.isArrowFunction(child) || ts.isFunctionExpression(child);
      const lazy =
        callback &&
        call?.receiver.getText(file) === "Effect" &&
        call.name !== undefined &&
        effectFactories.has(call.name);
      visit(child, deferred || lazy);
    });
  };
  visit(file, false);
  return violations;
};

describe("static architecture invariants", () => {
  test("detects dynamic React imports and computed DOM mutations", () => {
    const source = Arr.join(
      ['const view = () => { import("react/dom");', 'element["replaceChildren"](); };'],
      " ",
    );
    expect(sourceViolations("fixture.ts", source, true)).toEqual([
      "fixture.ts:1 imports react/dom",
      "fixture.ts:1 accesses browser state or mutates DOM outside an Effect",
    ]);
  });

  test("flags transport and storage globals even inside Effect callbacks", () => {
    const source = Arr.join(
      [
        'const a = Effect.sync(() => fetch("/api"));',
        "const b = Effect.promise(() => globalThis.indexedDB.databases());",
        "const c = (window as Window).localStorage;",
        "const d = Effect.sync(() => globalThis.navigator.locks);",
        "const e = navigator.storage;",
        'const f = HttpClientRequest.post("/api");',
        'const g = Req.get("/api");',
        "const { fetch: h } = window;",
        "const i = new BroadcastChannel(name);",
        "const j = window.window.fetch;",
        "const k = window[`caches`];",
        "const l = ready ? window : fallback;",
        "const m = (w = globalThis) => w;",
        "const { ...n } = self;",
        "const { o = fetch } = options;",
        "type P = (fetch: number) => void;",
        "const q = fetch;",
      ],
      "\n",
    );
    const code = `import * as Req from "effect/http/HttpClientRequest";\n${source}`;
    expect(sourceViolations("fixture.ts", code, false, true)).toEqual([
      "fixture.ts:2 uses fetch outside the adapter",
      "fixture.ts:3 uses globalThis.indexedDB outside the adapter",
      "fixture.ts:4 uses window.localStorage outside the adapter",
      "fixture.ts:5 uses navigator.locks outside the adapter",
      "fixture.ts:6 uses navigator.storage outside the adapter",
      "fixture.ts:7 uses HttpClientRequest.post outside the adapter",
      "fixture.ts:8 uses Req.get outside the adapter",
      "fixture.ts:9 uses window.fetch outside the adapter",
      "fixture.ts:10 uses BroadcastChannel outside the adapter",
      "fixture.ts:11 uses window.fetch outside the adapter",
      "fixture.ts:12 uses window.caches outside the adapter",
      "fixture.ts:13 uses alias of window outside the adapter",
      "fixture.ts:14 uses alias of globalThis outside the adapter",
      "fixture.ts:15 uses self.... outside the adapter",
      "fixture.ts:16 uses fetch outside the adapter",
      "fixture.ts:18 uses fetch outside the adapter",
    ]);
  });

  test("ignores local bindings, declarations, types and deferred DOM reads", () => {
    const source = Arr.join(
      [
        "const load = (fetch: () => number) => fetch();",
        "const store = { caches: 1, localStorage: 2 };",
        "const width = store.caches + window.innerWidth + navigator.language;",
        "type Fetch = typeof fetch;",
        "const title = Effect.sync(() => document.title);",
        "interface Client { fetch(): void; get caches(): number }",
        "class Cache { get caches() { return 1; } fetch() { return 2; } }",
        "const { clipboard: storage } = navigator;",
        "const view = <Image fetch={1} />;",
        "function run() { const window = { fetch: 1 }; return window.fetch; }",
      ],
      "\n",
    );
    expect(sourceViolations("fixture.tsx", source, true, true)).toEqual([
      "fixture.tsx:3 accesses browser state or mutates DOM outside an Effect",
    ]);
    expect(transportGuarded("src/page/records/contacts.tsx")).toBe(true);
    expect(transportGuarded("src/local/idb/database.ts")).toBe(false);
    expect(transportGuarded("src/entry.ts")).toBe(false);
    expect(transportGuarded("src/start.ts")).toBe(false);
    expect(transportGuarded("test/local/database.test.ts")).toBe(false);
  });

  test("the transport allowlist matches the biome.jsonc guards", async () => {
    const includes = Schema.String.pipe(Schema.Array, Schema.optional);
    const BiomeGuards = Schema.Struct({
      plugins: Schema.Array(Schema.Unknown),
      overrides: Schema.Array(Schema.Struct({ includes, linter: Schema.optional(Schema.Unknown) })),
    });
    const config = await Effect.runPromise(
      Schema.decodeUnknownEffect(BiomeGuards)(
        Bun.JSONC.parse(await Bun.file(resolve(WEB_SRC, "../../../biome.jsonc")).text()),
      ),
    );
    const decodePlugin = Schema.decodeUnknownOption(
      Schema.Struct({ path: Schema.String, includes }),
    );
    const plugins = Arr.getSomes(Arr.map(config.plugins, (entry) => decodePlugin(entry)));
    const exclusions = (globs: ReadonlyArray<string> | undefined) =>
      Arr.filterMap(globs ?? [], (glob) =>
        Str.startsWith("!apps/web/src/")(glob)
          ? Result.succeed(Str.replace(trailingGlob, "")(Str.slice("!apps/web/".length)(glob)))
          : Result.failVoid,
      );
    const pluginExclusions = (name: string) =>
      Arr.findFirst(plugins, (entry) => entry.path === name).pipe(
        Option.map((entry) => exclusions(entry.includes)),
        Option.getOrElse(() => []),
      );
    const sorted = (paths: ReadonlyArray<string>) => Arr.sort(paths, Order.String);
    expect(sorted(pluginExclusions("./lint/no-raw-transport.grit"))).toEqual(
      sorted(transportAllowlist),
    );
    expect(sorted(pluginExclusions("./lint/no-transport-lookup.grit"))).toEqual(
      sorted([...transportAllowlist, "src/demo/layer.ts"]),
    );
    const guarded = Arr.filter(config.overrides, ({ includes: globs }) =>
      Arr.some(globs ?? [], Str.startsWith("!apps/web/src/")),
    );
    expect(guarded.length).toBe(1);
    // Biome replaces rule options per override, so each apps/web override repeats the core bans.
    const ImportBans = Schema.Struct({
      rules: Schema.Struct({
        style: Schema.Struct({
          noRestrictedImports: Schema.Struct({
            options: Schema.Struct({
              paths: Schema.Record(Schema.String, Schema.String),
              patterns: Schema.Array(Schema.Struct({ group: Schema.Array(Schema.String) })),
            }),
          }),
        }),
      }),
    });
    const decodeBans = Schema.decodeUnknownOption(ImportBans);
    const bans = (globs: ReadonlyArray<string>) =>
      Arr.getSomes(
        Arr.map(
          Arr.filter(config.overrides, ({ includes: own }) =>
            Arr.some(own ?? [], (glob) => Arr.contains(globs, glob)),
          ),
          ({ linter }) => decodeBans(linter),
        ),
      );
    const coreGroup = Arr.head(bans(["apps/**"])).pipe(
      Option.flatMap(({ rules }) => Arr.head(rules.style.noRestrictedImports.options.patterns)),
      Option.map(({ group }) => group),
      Option.getOrElse((): ReadonlyArray<string> => []),
    );
    const webBans = bans(["apps/web/src/**", "apps/web/src/{page,ui,webmcp}/**"]);
    expect(coreGroup.length).toBeGreaterThan(0);
    expect(webBans.length).toBe(3);
    for (const { rules } of webBans) {
      const { paths, patterns } = rules.style.noRestrictedImports.options;
      expect(paths["@kvitbit/core/runtime"]).toBeDefined();
      expect(Arr.map(patterns, ({ group }) => group)).toContainEqual(coreGroup);
    }
    expect(sorted(Arr.flatMap(guarded, ({ includes: globs }) => exclusions(globs)))).toEqual(
      sorted([...transportAllowlist, ...httpClientDemoFiles]),
    );
  });

  test("scans JSX expressions in .tsx files", () => {
    const source = 'const view = () => <div>{import("react/dom")}</div>;';
    expect(sourceViolations("fixture.tsx", source, true)).toEqual([
      "fixture.tsx:1 imports react/dom",
    ]);
  });

  test("mobile features leave raw network access to adapters", async () => {
    const root = resolve(WEB_SRC, "../../mobile/src/features");
    const files = Arr.flatMap([".ts", ".tsx"], (ext) => walkFiles(root, ext));
    expect(files.length).toBeGreaterThan(0);
    const violations: string[] = [];
    for (const file of files) {
      const path = relative(root, file);
      if (Str.includes(".test.")(path)) continue;
      const source = await Bun.file(file).text();
      violations.push(
        ...Arr.filter(
          sourceViolations(path, source, false, true),
          (line) =>
            Str.includes("outside the adapter")(line) &&
            !Str.includes("uses navigator.locks ")(line),
        ),
      );
      // Only OAuth bootstrap and the multipart branding adapter need the authenticated fetch service.
      if (
        path !== "auth/use-google-sign-in.ts" &&
        path !== "settings/platform-helpers.ts" &&
        mobileTransport.test(source)
      )
        violations.push(path);
    }
    expect(violations).toEqual([]);
  });

  test("web source and tests use the Effect UI runtime and page effects own DOM access", async () => {
    const webRoot = resolve(WEB_SRC, "..");
    const files = Arr.flatMap(["src", "test"], (dir) =>
      Arr.flatMap([".ts", ".tsx"], (ext) => walkFiles(join(webRoot, dir), ext)),
    );
    const violations = await Effect.forEach(
      files,
      (file) =>
        Effect.promise(() => Bun.file(file).text()).pipe(
          Effect.map((source) => {
            const path = relative(webRoot, file);
            return sourceViolations(
              path,
              source,
              Str.startsWith("src/page/")(path),
              transportGuarded(path),
            );
          }),
        ),
      { concurrency: 4 },
    ).pipe(Effect.map(Arr.flatten), Effect.runPromise);
    expect(violations).toEqual([]);
    const dependenciesSchema = Schema.Record(Schema.String, Schema.String);
    const manifestJson = Schema.fromJsonString(
      Schema.Struct({
        dependencies: Schema.optional(dependenciesSchema),
        devDependencies: Schema.optional(dependenciesSchema),
      }),
    );
    const manifest = Schema.decodeEffect(manifestJson)(
      await Bun.file(join(webRoot, "package.json")).text(),
    ).pipe(Effect.runSync);
    const dependencies = Rec.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    expect(Arr.filter(dependencies, forbiddenPackage)).toEqual([]);
  });

  test("zero raw hex color literals in apps/web/src/styles/** and full Tailwind @theme inline token parity", async () => {
    const stylesDir = join(WEB_SRC, "styles");
    const cssFiles = walkFiles(stylesDir, ".css");
    expect(cssFiles.length).toBeGreaterThan(0);

    const hexValuePattern = /:\s*[^;{}]*#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;

    const violations = await Effect.forEach(
      cssFiles,
      (file) =>
        Effect.promise(() => Bun.file(file).text()).pipe(
          Effect.map((source) => {
            const matches = Str.match(hexValuePattern)(stripCssComments(source));
            return Option.map(
              matches,
              (values) => `${relative(WEB_SRC, file)}: ${Arr.join(values, ", ")}`,
            );
          }),
        ),
      { concurrency: 4 },
    ).pipe(Effect.map(Arr.getSomes), Effect.runPromise);
    expect(violations).toEqual([]);

    const entryCss = stripCssComments(await Bun.file(join(stylesDir, "index.css")).text());
    expect(entryCss).toContain('@import "tailwindcss";');
    expect(entryCss).toContain("@theme inline");
    expect(entryCss).toContain("--color-*: initial;");

    for (const { tailwindVar, sourceVar } of [
      ...Style.TAILWIND_COLOR_TOKENS,
      ...Style.TAILWIND_RADIUS_TOKENS,
      ...Style.TAILWIND_FONT_TOKENS,
    ]) {
      expect(entryCss).toContain(`${tailwindVar}: var(${sourceVar});`);
    }
  });
});
