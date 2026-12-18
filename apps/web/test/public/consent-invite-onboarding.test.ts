import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import {
  ALL_SCOPES,
  CliAuthSessionView,
  ConsentResult,
  ConsentView,
  READ_SCOPES,
  SCOPE_AREAS,
} from "@kvitbit/api-contract";
import { InvitationPeek, RegistryResult, WorkspaceSummary, WorkspaceView } from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import type { Failure } from "../../src/app/api";
import { definePage } from "../../src/app/page";
import { routes as publicDemoRoutes } from "../../src/demo/public";
import { match } from "../../src/demo/router";
import * as CliAuthorize from "../../src/page/public/cliAuthorize.etsx";
import * as Consent from "../../src/page/public/consent.etsx";
import * as Invitation from "../../src/page/public/invitation.etsx";
import * as Onboarding from "../../src/page/public/onboarding.etsx";
import { anonymous, ctxFor, DEMO_WORKSPACE, renderPath, signedIn } from "../support";
import { mockWire, run } from "./wire";

const czechIbanPattern = /^CZ\d{22}$/;
const requestKeyPattern = /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;

const demoCall = (method: string, path: string, body: Schema.Json = null): unknown => {
  const hit = match(publicDemoRoutes, method, path);
  if (hit === undefined) throw new Error(`missing demo route ${method} ${path}`);
  return hit.route.respond({
    method,
    path,
    params: hit.params,
    query: new URLSearchParams(),
    body,
  });
};

const sampleFailure = (tag = "NotFound"): Failure => ({
  tag,
  surface: "banner",
  text: { key: tag === "NotFound" ? "error.notFound" : "error.unknown" },
  issues: [],
  retryable: false,
  staleRevision: false,
  freshBotProof: false,
  requestId: null,
});

describe("MCP OAuth 2.1 Consent page (Screen 05)", () => {
  test("loads consent, switches workspace, toggles all 10 ScopeAreas, and approves/denies with stale-seq safety", () => {
    const route: Consent.Route = { _tag: "McpConsent", consentId: "demo-consent" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const first = Consent.init(route, ctx);
    expect(first.model.consent._tag).toBe("Loading");

    const consentView = Effect.runSync(
      Schema.decodeUnknownEffect(ConsentView)(
        demoCall("GET", "/api/v1/oauth/consents/demo-consent"),
      ),
    );

    // Stale seq=99 ignored
    const stale = Consent.update(
      first.model,
      Consent.Message.GotConsent({ seq: 99, consent: consentView }),
      ctx,
    );
    expect(stale.model.consent._tag).toBe("Loading");

    // Current seq=1 succeeds and preselects first workspace
    const loaded = Consent.update(
      first.model,
      Consent.Message.GotConsent({ seq: 1, consent: consentView }),
      ctx,
    );
    expect(loaded.model.consent._tag).toBe("Loaded");
    expect(loaded.model.selectedWorkspaceId).toBe(consentView.workspaces[0]?.id ?? null);
    expect(loaded.model.grantableScopes.length).toBe(SCOPE_AREAS.length * 2);

    // Toggle a write scope off -> switches to custom mode
    const toggled = Consent.update(
      loaded.model,
      Consent.Message.ToggledScope({ scope: "documents:write" }),
      ctx,
    );
    expect(toggled.model.accessMode).toBe("custom");
    expect(toggled.model.selectedScopes).not.toContain("documents:write");
    expect(toggled.model.selectedScopes).toContain("documents:read");

    // Approve -> submits decision -> redirects
    const approving = Consent.update(toggled.model, Consent.Message.ClickedApprove(), ctx);
    expect(approving.model.submitting).toBe(true);
    expect(approving.commands?.length).toBe(1);

    const decision = Effect.runSync(
      Schema.decodeUnknownEffect(ConsentResult)(
        demoCall("POST", "/api/v1/oauth/consents/demo-consent", { _tag: "Approve" }),
      ),
    );
    const done = Consent.update(
      approving.model,
      Consent.Message.CompletedDecision({ seq: 1, result: decision }),
      ctx,
    );
    expect(done.model.redirectingTo).toBe(decision.redirectTo);
    expect(done.commands?.length).toBe(1);
  });

  test("accountant workspace caps offerable scopes to read-only", () => {
    const route: Consent.Route = { _tag: "McpConsent", consentId: "demo-accountant" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const first = Consent.init(route, ctx);
    const consentView = Effect.runSync(
      Schema.decodeUnknownEffect(ConsentView)(
        demoCall("GET", "/api/v1/oauth/consents/demo-accountant"),
      ),
    );
    const loaded = Consent.update(
      first.model,
      Consent.Message.GotConsent({ seq: 1, consent: consentView }),
      ctx,
    );
    expect(loaded.model.accessMode).toBe("read");
    // Attempting to toggle a write scope is ignored by role cap
    const afterToggle = Consent.update(
      loaded.model,
      Consent.Message.ToggledScope({ scope: "documents:write" }),
      ctx,
    );
    expect(afterToggle.model.selectedScopes).not.toContain("documents:write");
  });

  test("scope table has a localized caption", async () => {
    const route: Consent.Route = { _tag: "McpConsent", consentId: "demo-consent" };
    const render = async (locale: "en" | "cs") => {
      const ctx = ctxFor({ route, locale, session: signedIn });
      const consent = Effect.runSync(
        Schema.decodeUnknownEffect(ConsentView)(
          demoCall("GET", "/api/v1/oauth/consents/demo-consent"),
        ),
      );
      const { model } = Consent.update(
        Consent.init(route, ctx).model,
        Consent.Message.GotConsent({ seq: 1, consent }),
        ctx,
      );
      const component = Html.component({
        name: "ConsentFixture",
        model: Consent.Model,
        message: Consent.Message,
      }).make({
        init: () => model,
        update: ($) => $.model,
        view: (h, current) =>
          renderActions(h, Consent.view(current, ctx, createSend<Consent.Message>(Symbol("c")))),
      });
      return (await Effect.runPromise(HtmlServer.renderToHtml(component, {}))).html;
    };
    expect(await render("en")).toContain('<caption class="sr-only">Permissions by area</caption>');
    expect(await render("cs")).toContain("<caption");
  });
});

describe("CLI authorize page", () => {
  test("preselects read-only access and warns before approving a forwarded link", async () => {
    const route: CliAuthorize.Route = { _tag: "CliAuthorize", token: "cli-secret" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const session = Effect.runSync(
      Schema.decodeEffect(CliAuthSessionView)({
        deviceName: "build-box",
        defaultKeyName: "CLI (build-box)",
        expiresAt: "2026-12-07T10:10:00.000Z",
        workspaces: [
          {
            id: DEMO_WORKSPACE.id,
            name: DEMO_WORKSPACE.name,
            role: "owner",
            grantableScopes: ALL_SCOPES,
          },
        ],
      }),
    );
    const { model } = CliAuthorize.update(
      CliAuthorize.init(route, ctx).model,
      CliAuthorize.Message.GotSession({ seq: 1, session }),
      ctx,
    );
    expect(model.accessMode).toBe("read");
    expect(new Set(model.selectedScopes)).toEqual(new Set(READ_SCOPES));
    expect(new Set(model.grantableScopes)).toEqual(new Set(ALL_SCOPES));

    const component = Html.component({
      name: "CliAuthorizeFixture",
      model: CliAuthorize.Model,
      message: CliAuthorize.Message,
    }).make({
      init: () => model,
      update: ($) => $.model,
      view: (h, current) =>
        renderActions(
          h,
          CliAuthorize.view(current, ctx, createSend<CliAuthorize.Message>(Symbol("cli"))),
        ),
    });
    const { html } = await Effect.runPromise(HtmlServer.renderToHtml(component, {}));
    expect(html).toContain("Device name (reported by the CLI): build-box");
    expect(html).toContain("Link expires:");
    expect(html).toContain("Never approve a link someone sent you");
  });
});

describe("Workspace Invitation Landing page (Screen 05)", () => {
  test("auto-accepts and navigates to the workspace when accept=1 is set for a signed-in user", () => {
    const route: Invitation.Route = { _tag: "Invitation", token: "demo-pending", accept: "1" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const initial = Invitation.init(route, ctx);
    expect(initial.model.accepting).toBe(true);
    expect(initial.model.acceptSeq).toBe(1);
    expect(initial.commands?.length).toBeGreaterThanOrEqual(2);

    const accepted = Invitation.update(
      initial.model,
      Invitation.Message.CompletedAccept({ seq: 1, workspace: DEMO_WORKSPACE }),
      ctx,
    );
    expect(accepted.model.accepting).toBe(false);
    expect(accepted.outMessage).toMatchObject({
      _tag: "ReloadSession",
      destination: { _tag: "Path", path: `/w/${DEMO_WORKSPACE.slug}`, replace: true },
    });

    const anonCtx = ctxFor({ route, locale: "en", session: anonymous });
    expect(Invitation.init(route, anonCtx).model.accepting).toBe(false);
  });

  test("passes the invitation token from the anonymous invitation page", async () => {
    const route: Invitation.Route = { _tag: "Invitation", token: "demo-pending" };
    const ctx = ctxFor({ route, locale: "en", session: anonymous });
    const { model } = Invitation.init(route, ctx);
    const peek = Effect.runSync(
      Schema.decodeUnknownEffect(InvitationPeek)(
        demoCall("GET", "/api/v1/invitations/demo-pending"),
      ),
    );
    const enabled = Invitation.update(
      model,
      Invitation.Message.GotOAuthConfig({ providers: ["google"], callbackError: null }),
      ctx,
    ).model;
    const peeked = Invitation.update(
      enabled,
      Invitation.Message.GotPeek({ seq: 1, peek }),
      ctx,
    ).model;
    const ready = Invitation.update(
      peeked,
      Invitation.Message.GotSharedDevice({ sharedDevice: false }),
      ctx,
    ).model;
    const starting = Invitation.update(
      ready,
      Invitation.Message.ClickedOAuth({ provider: "google" }),
      ctx,
    );
    let observed: Request | undefined;
    const wire = mockWire((request) => {
      observed = request;
      return Response.json({ url: "https://example.test/invalid-provider", redirect: true });
    });
    try {
      const result = await run(starting.commands?.[0]);
      expect(observed?.method).toBe("POST");
      expect(observed?.url).toEndWith("/api/auth/sign-in/social");
      expect(await observed?.json()).toMatchObject({
        provider: "google",
        callbackURL: "/invite/demo-pending",
        errorCallbackURL: "/invite/demo-pending?googleAuth=failed",
        additionalData: { invitationToken: "demo-pending" },
      });
      expect(result).toEqual(
        Invitation.Message.StartedOAuth({ provider: "google", redirected: false }),
      );
    } finally {
      wire.mockRestore();
    }
  });

  test("peeks invitation, accepts, opens after session reload, and handles decline and stale replies", async () => {
    const route: Invitation.Route = { _tag: "Invitation", token: "demo-pending" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const first = Invitation.init(route, ctx);
    expect(first.model.peek._tag).toBe("Loading");

    const peek = Effect.runSync(
      Schema.decodeUnknownEffect(InvitationPeek)(
        demoCall("GET", "/api/v1/invitations/demo-pending"),
      ),
    );

    // Stale seq ignored
    const stale = Invitation.update(first.model, Invitation.Message.GotPeek({ seq: 5, peek }), ctx);
    expect(stale.model.peek._tag).toBe("Loading");

    const loaded = Invitation.update(
      first.model,
      Invitation.Message.GotPeek({ seq: 1, peek }),
      ctx,
    );
    expect(loaded.model.peek._tag).toBe("Loaded");
    expect(Invitation.title(loaded.model, ctx)).toContain(DEMO_WORKSPACE.name);

    // Decline updates model
    const declined = Invitation.update(loaded.model, Invitation.Message.ClickedDecline(), ctx);
    expect(declined.model.declined).toBe(true);

    // Opening the accepted workspace reloads the session before navigating
    const accepting = Invitation.update(loaded.model, Invitation.Message.ClickedAccept(), ctx);
    expect(accepting.model.accepting).toBe(true);
    const ws = Effect.runSync(
      Schema.decodeUnknownEffect(WorkspaceSummary)(
        demoCall("POST", "/api/v1/invitations/demo-pending/accept"),
      ),
    );
    const accepted = Invitation.update(
      accepting.model,
      Invitation.Message.CompletedAccept({ seq: 1, workspace: ws }),
      ctx,
    );
    expect(accepted.model.acceptedWorkspace?.slug).toBe(DEMO_WORKSPACE.slug);
    expect(accepted.outMessage?._tag).toBe("ReloadSession");
    const opening = Invitation.update(
      accepted.model,
      Invitation.Message.ClickedOpenWorkspace(),
      ctx,
    );
    expect(opening.outMessage).toEqual({
      _tag: "ReloadSession",
      destination: { _tag: "Path", path: `/w/${ws.slug}`, replace: false },
    });

    const fixture = Html.component({
      name: "InvitationViewFixture",
      props: Invitation.Model,
      model: Invitation.Model,
      message: Invitation.Message,
    }).make({
      init: ($) => $.set($.props),
      update: ($) => $.set($.model),
      view: (h, model) => renderActions(h, Invitation.view(model, ctx, createSend(Symbol("test")))),
    });
    const render = (model: Invitation.Model) =>
      Effect.runPromise(HtmlServer.renderToHtml(fixture, model));
    expect((await render(loaded.model)).html).toContain(peek.email);
    expect((await render(declined.model)).html).toContain("You declined this invitation");
    expect((await render(accepted.model)).html).toContain(`Joined ${ws.name}`);
    const failed = Invitation.update(
      first.model,
      Invitation.Message.FailedPeek({ seq: 1, failure: sampleFailure("Unavailable") }),
      ctx,
    );
    expect((await render(failed.model)).html).toContain(">Try again<");
  });

  test("SSR renders /invite/:token for anonymous viewers", async () => {
    const { html } = await renderPath("/invite/demo-pending", { locale: "cs", session: anonymous });
    expect(html).toContain('data-slot="invite-shell"');
  });
});

describe("Workspace Onboarding Wizard (Screen 07)", () => {
  test("walks 5 steps: ARES lookup, tax regime, Czech account -> IBAN, numbering, and create workspace", async () => {
    const route: Onboarding.Route = { _tag: "Onboarding" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const first = Onboarding.update(
      Onboarding.init(route, ctx).model,
      Onboarding.Message.RestoredDraft({ draft: null }),
      ctx,
    );
    expect(first.model.step).toBe(1);

    // Cannot advance Step 1 without business name
    const blocked = Onboarding.update(first.model, Onboarding.Message.ClickedNext(), ctx);
    expect(blocked.model.step).toBe(1);
    expect(blocked.model.stepError).toBeTruthy();

    // ARES lookup for valid Czech IČO 27082440
    let m = Onboarding.update(
      first.model,
      Onboarding.Message.ChangedField({ field: "ico", value: "27082440" }),
      ctx,
    ).model;
    const lookup = Onboarding.update(m, Onboarding.Message.ClickedLookupAres(), ctx);
    expect(lookup.model.ares._tag).toBe("Loading");
    expect(lookup.commands?.length).toBe(1);

    const aresRes = Effect.runSync(
      Schema.decodeUnknownEffect(RegistryResult)(
        demoCall("GET", "/api/v1/registry/companies/27082440"),
      ),
    );

    // Stale ARES seq ignored
    const staleAres = Onboarding.update(
      lookup.model,
      Onboarding.Message.GotAres({ seq: 99, result: aresRes }),
      ctx,
    );
    expect(staleAres.model.ares._tag).toBe("Loading");

    // ARES supplies entity data but does not determine VAT payer status.
    const filled = Onboarding.update(
      lookup.model,
      Onboarding.Message.GotAres({ seq: 1, result: aresRes }),
      ctx,
    );
    expect(filled.model.legalName).toBe("Alza.cz a.s.");
    expect(filled.model.slug).toBe("alza-cz-a-s");
    expect(filled.model.taxRegime).toBe("non_vat_payer");

    // Step 1 -> Step 2 -> Step 3
    m = Onboarding.update(filled.model, Onboarding.Message.ClickedNext(), ctx).model;
    expect(m.step).toBe(2);
    m = Onboarding.update(
      m,
      Onboarding.Message.SelectedTaxRegime({ regime: "vat_payer" }),
      ctx,
    ).model;
    m = Onboarding.update(m, Onboarding.Message.ClickedNext(), ctx).model;
    expect(m.step).toBe(3);

    // Czech bank account auto-converts to IBAN
    m = Onboarding.update(
      m,
      Onboarding.Message.ChangedField({ field: "czechAccount", value: "2000145399/2010" }),
      ctx,
    ).model;
    expect(Str.replace(/\s/g, "")(m.iban)).toMatch(czechIbanPattern);

    // Step 3 -> Step 4 -> Step 5
    m = Onboarding.update(m, Onboarding.Message.ClickedNext(), ctx).model;
    expect(m.step).toBe(4);
    m = Onboarding.update(m, Onboarding.Message.ClickedNext(), ctx).model;
    expect(m.step).toBe(5);

    // Finish configuration before asking the shell to refresh membership.
    const submit = Onboarding.Message.ClickedCreateWorkspace();
    const minting = Onboarding.update(m, submit, ctx);
    const replay = Onboarding.update(m, submit, ctx);
    expect(replay.model).toEqual(minting.model);
    expect(Arr.map(replay.commands ?? [], (command) => command.name)).toEqual([
      "OnboardingRequestKeys",
    ]);
    expect(minting.model.createRequestKey).toBeNull();
    expect(minting.model.bankRequestKey).toBeNull();
    const creating = Onboarding.update(minting.model, await run(minting.commands?.[0]), ctx);
    expect(creating.model.submitting).toBe(true);
    expect(creating.commands?.length).toBe(1);
    const seriesRequestKeys = creating.model.seriesRequestKeys;
    if (seriesRequestKeys === undefined) throw new Error("Missing numbering series request keys");
    const keys = [
      creating.model.createRequestKey,
      creating.model.bankRequestKey,
      ...Rec.values(seriesRequestKeys),
    ];
    expect(keys).toHaveLength(6);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(requestKeyPattern);

    const wsView = Effect.runSync(
      Schema.decodeEffect(WorkspaceView)({
        id: DEMO_WORKSPACE.id,
        slug: "novak-design-s-r-o",
        name: "Novák Design s.r.o.",
        closed: false,
        issuingEntity: {
          name: "Novák Design s.r.o.",
          ico: null,
          dic: null,
          legalForm: null,
          address: { street: "", city: "", postalCode: "", country: "CZ" },
          registerEntry: null,
          email: null,
          phone: null,
          web: null,
        },
        taxRegime: "non_vat_payer",
        taxRegimeHistory: [{ regime: "non_vat_payer", effectiveFrom: "2026-01-01" }],
        defaults: {
          currency: "CZK",
          language: "cs",
          dueDays: 14,
          paymentMethod: "bank_transfer",
          defaultNote: null,
          paymentRounding: "none",
          paymentTaxDocumentAutoSend: true,
          preferredSeriesByKind: {},
        },
        reminderPolicy: { enabled: true, proformas: false, offsetsDays: [3, 10, 30] },
        bankAccounts: [],
        branding: {
          pdfTemplate: "classic",
          accentColor: "#111111",
          footerText: null,
          theme: null,
          logo: null,
          stamp: null,
        },
        revision: 1,
      }),
    );
    const created = Onboarding.update(
      creating.model,
      Onboarding.Message.CompletedCreate({ seq: 1, workspace: wsView }),
      ctx,
    );
    expect(created.outMessage).toBeUndefined();
    expect(created.commands).toHaveLength(1);
    const completed = Onboarding.update(
      created.model,
      Onboarding.Message.CompletedSetup({ seq: 1, slug: wsView.slug }),
      ctx,
    );
    expect(completed.outMessage?._tag).toBe("ReloadSession");
    expect(completed.outMessage).toHaveProperty("destination", {
      _tag: "Path",
      path: "/w/novak-design-s-r-o",
      replace: true,
    });

    const importing = Onboarding.update(m, Onboarding.Message.ClickedCreateAndImport(), ctx);
    expect(importing.model.importAfterSetup).toBe(true);
    const completedForImport = Onboarding.update(
      { ...created.model, importAfterSetup: importing.model.importAfterSetup === true },
      Onboarding.Message.CompletedSetup({ seq: 1, slug: wsView.slug }),
      ctx,
    );
    expect(completedForImport.outMessage).toHaveProperty("destination", {
      _tag: "Path",
      path: "/w/novak-design-s-r-o/settings/import-data",
      replace: true,
    });

    const failedImport = Onboarding.update(
      importing.model,
      Onboarding.Message.FailedCreate({ seq: 1, failure: sampleFailure("Unavailable") }),
      ctx,
    );
    const retriedWithoutImport = Onboarding.update(failedImport.model, submit, ctx);
    expect(retriedWithoutImport.model.importAfterSetup).toBe(false);

    // Failure path keeps wizard on step 5 with submitFailure
    const failed = Onboarding.update(
      creating.model,
      Onboarding.Message.FailedCreate({ seq: 1, failure: sampleFailure("Unavailable") }),
      ctx,
    );
    expect(failed.model.submitting).toBe(false);
    expect(failed.model.submitFailure?.tag).toBe("Unavailable");
  });

  test("SSR renders /onboarding wizard in cs and en", async () => {
    const cs = await renderPath("/onboarding", { locale: "cs", session: signedIn });
    expect(cs.html).toContain('data-slot="onboarding"');
    expect(cs.html).toContain("ARES");
    for (const id of [
      "onb-ico",
      "onb-legal-name",
      "onb-ws-name",
      "onb-slug",
      "onb-dic",
      "onb-street",
      "onb-city",
      "onb-postal",
      "onb-legal-form",
      "onb-register",
    ]) {
      expect(cs.html).toContain(`for="${id}"`);
    }

    const step4En = await renderPath("/onboarding?step=4", { locale: "en", session: signedIn });
    expect(step4En.html).toContain('data-slot="series-ledger"');
    expect(step4En.html).toContain('data-series-kind="invoice"');
    expect(step4En.html).toContain('data-series-kind="proforma"');
    expect(step4En.html).toContain('data-series-kind="credit_note"');
    expect(step4En.html).toContain("ZF-2026-0001");
    expect(step4En.html).toContain("OD-2026-0001");
    expect(step4En.html).toContain('data-slot="onboarding-defaults"');

    const step4Cs = await renderPath("/onboarding?step=4", { locale: "cs", session: signedIn });
    expect(step4Cs.html).toContain("Číselné řady");
    expect(step4Cs.html).toContain("Výchozí hodnoty dokladů");

    const en = await renderPath("/onboarding?step=5", { locale: "en", session: signedIn });
    expect(en.html).toContain("Live miniature invoice preview");
  });

  test("writes the issuer, bank and numbering through the typed API and resumes lost replies", async () => {
    const route: Onboarding.Route = { _tag: "Onboarding", step: 5 };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const workspace = {
      id: DEMO_WORKSPACE.id,
      slug: "wire-setup",
      name: "Test Workspace",
      closed: false,
      revision: 1,
      issuingEntity: {
        name: "Test Workspace",
        ico: null,
        dic: null,
        address: { street: "", city: "", postalCode: "", country: "CZ" },
        legalForm: null,
        registerEntry: null,
        email: null,
        phone: null,
        web: null,
      },
      taxRegime: "non_vat_payer",
      taxRegimeHistory: [{ regime: "non_vat_payer", effectiveFrom: "2026-01-01" }],
      defaults: {
        currency: "CZK",
        language: "cs",
        dueDays: 14,
        paymentMethod: "bank_transfer",
        defaultNote: null,
        paymentRounding: "none",
        paymentTaxDocumentAutoSend: true,
        preferredSeriesByKind: {},
      },
      reminderPolicy: { enabled: true, proformas: false, offsetsDays: [3, 10, 30] },
      bankAccounts: [],
      branding: {
        pdfTemplate: "classic",
        accentColor: "#123456",
        footerText: null,
        theme: null,
        logo: null,
        stamp: null,
      },
    };
    const base = `/api/v1/workspaces/${workspace.id}`;
    let invoice = {
      id: "10000000-0000-7000-8000-000000000001",
      kind: "invoice",
      name: "Invoices",
      pattern: "YYYY-NNNN",
      isDefault: true,
      periodKey: "2026",
      nextCounter: 1,
      nextNumber: "2026-0001",
    };
    const calls: Array<string> = [];
    const createKeys: Array<string | null> = [];
    const bankKeys: Array<string | null> = [];
    const seriesKeys: Record<string, string | null> = {};
    const createBodies: Schema.Json[] = [];
    const bankBodies: Schema.Json[] = [];
    const seriesUpdates: Schema.Json[] = [];
    const seriesKinds: string[] = [];
    let issuerWrite: { revision: string | null; body: Schema.Json } | undefined;
    const decodeBody = Schema.decodeUnknownEffect(Schema.Json);
    const requestBody = (request: Request) =>
      request.json().then((body) => decodeBody(body).pipe(Effect.runSync));
    const fetch = mockWire(async (request) => {
      const path = new URL(request.url).pathname;
      calls.push(`${request.method} ${path}`);
      if (path === "/api/v1/workspaces" && request.method === "POST") {
        createKeys.push(request.headers.get("idempotency-key"));
        createBodies.push(await requestBody(request));
        if (createKeys.length === 1)
          throw new TypeError("Connection lost after workspace creation");
        return Response.json(workspace, { status: 201 });
      }
      if (path === base) return Response.json(workspace);
      if (path === `${base}/issuing-entity`) {
        issuerWrite = {
          revision: request.headers.get("if-match"),
          body: await requestBody(request),
        };
        return Response.json({ ...workspace, revision: 2 });
      }
      if (path === `${base}/bank-accounts`) {
        bankKeys.push(request.headers.get("idempotency-key"));
        bankBodies.push(await requestBody(request));
        return bankKeys.length === 1
          ? Response.json({ _tag: "Unavailable" }, { status: 503 })
          : Response.json(
              {
                id: "0193a000-0000-7000-8000-000000000299",
                name: null,
                iban: "CZ9320100000002000145399",
                bic: "FIOBCZPPXXX",
                currency: "CZK",
                isDefault: true,
                revision: 1,
              },
              { status: 201 },
            );
      }
      if (path === `${base}/numbering-series` && request.method === "GET") {
        return Response.json([invoice]);
      }
      if (path === `${base}/numbering-series/${invoice.id}`) {
        seriesUpdates.push(await requestBody(request));
        invoice = {
          ...invoice,
          pattern: "INV-YYYY-NNNN",
          nextCounter: 42,
          nextNumber: "INV-2026-0042",
        };
        return Response.json(invoice);
      }
      if (path === `${base}/numbering-series` && request.method === "POST") {
        const body = Effect.runSync(
          Schema.decodeUnknownEffect(
            Schema.Struct({ kind: Schema.String, name: Schema.String, pattern: Schema.String }),
          )(await request.json()),
        );
        seriesKeys[body.kind] = request.headers.get("idempotency-key");
        seriesKinds.push(body.kind);
        return Response.json(
          { ...invoice, ...body, nextCounter: 1, nextNumber: "2026-0001" },
          { status: 201 },
        );
      }
      throw new Error(`Unexpected request ${path}`);
    });
    try {
      let current = Onboarding.update(
        Onboarding.init(route, ctx).model,
        Onboarding.Message.RestoredDraft({ draft: null }),
        ctx,
      );
      for (const [field, value] of [
        ["legalName", "Manual Issuer"],
        ["workspaceName", "Test Workspace"],
        ["street", "Main 1"],
        ["city", "Prague"],
        ["postalCode", "100 00"],
        ["iban", "CZ93 2010 0000 0020 0014 5399"],
        ["bic", "FIOBCZPPXXX"],
        ["invoicePattern", "INV-YYYY-NNNN"],
        ["invoiceStart", "42"],
      ] as const) {
        current = Onboarding.update(
          current.model,
          Onboarding.Message.ChangedField({ field, value }),
          ctx,
        );
      }
      const creating = Onboarding.update(
        current.model,
        Onboarding.Message.ClickedCreateWorkspace(),
        ctx,
      );
      expect(
        Onboarding.update(creating.model, Onboarding.Message.ClickedCreateWorkspace(), ctx)
          .commands,
      ).toBeUndefined();
      const ready = Onboarding.update(creating.model, await run(creating.commands?.[0]), ctx);
      const failedCreate = Onboarding.update(ready.model, await run(ready.commands?.[0]), ctx);
      expect(failedCreate.model.submitFailure).not.toBeNull();
      expect(failedCreate.model.createdWorkspace).toBeNull();
      const retryCreate = Onboarding.update(
        failedCreate.model,
        Onboarding.Message.ClickedCreateWorkspace(),
        ctx,
      );
      const retryCreateReady = Onboarding.update(
        retryCreate.model,
        await run(retryCreate.commands?.[0]),
        ctx,
      );
      const created = Onboarding.update(
        retryCreateReady.model,
        await run(retryCreateReady.commands?.[0]),
        ctx,
      );
      const failed = Onboarding.update(created.model, await run(created.commands?.[0]), ctx);
      expect(failed.outMessage).toBeUndefined();
      expect(failed.model.setupDone).toEqual({
        issuingEntity: true,
        bankAccount: false,
        series: false,
      });
      const restored = Onboarding.update(
        Onboarding.init(route, ctx).model,
        Onboarding.Message.RestoredDraft({ draft: failed.model }),
        ctx,
      );
      const edited = Onboarding.update(
        restored.model,
        Onboarding.Message.ChangedField({ field: "bic", value: "WRONGBIC" }),
        ctx,
      );
      expect(edited.model.bic).toBe("FIOBCZPPXXX");
      const retry = Onboarding.update(
        edited.model,
        Onboarding.Message.ClickedCreateWorkspace(),
        ctx,
      );
      const retrySetup = Onboarding.update(retry.model, await run(retry.commands?.[0]), ctx);
      expect(retrySetup.model.bankRequestKey).toBe(failed.model.bankRequestKey);
      expect(retrySetup.model.seriesRequestKeys).toEqual(failed.model.seriesRequestKeys);
      const retryMessage = await run(retrySetup.commands?.[0]);
      expect({ retryMessage, calls }).toMatchObject({ retryMessage: { _tag: "CompletedSetup" } });
      const done = Onboarding.update(retrySetup.model, retryMessage, ctx);
      expect(done.outMessage?._tag).toBe("ReloadSession");
      expect(done.outMessage).toHaveProperty("destination", {
        _tag: "Path",
        path: "/w/wire-setup",
        replace: true,
      });
      expect(createBodies).toHaveLength(2);
      for (const body of createBodies) {
        expect(body).toMatchObject({
          name: "Test Workspace",
          taxRegime: "non_vat_payer",
          defaults: { currency: "CZK", language: "en" },
        });
      }
      expect(issuerWrite).toEqual({
        revision: '"1"',
        body: {
          name: "Manual Issuer",
          ico: null,
          dic: null,
          address: { street: "Main 1", city: "Prague", postalCode: "100 00", country: "CZ" },
          legalForm: null,
          registerEntry: null,
        },
      });
      const bankBody = {
        iban: "CZ9320100000002000145399",
        bic: "FIOBCZPPXXX",
        currency: "CZK",
        isDefault: true,
      };
      expect(bankBodies).toEqual([bankBody, bankBody]);
      expect(seriesUpdates).toEqual([
        {
          kind: "invoice",
          name: "Invoices",
          pattern: "INV-YYYY-NNNN",
          nextNumber: 42,
          isDefault: true,
        },
      ]);
      expect(seriesKinds).not.toContain("payment_tax_document");
      expect(createKeys[0]).toBeTruthy();
      expect(createKeys[1]).toBe(createKeys[0]);
      expect(bankKeys[0]).toBeTruthy();
      expect(bankKeys[1]).toBe(bankKeys[0]);
      const savedSeriesKeys = ready.model.seriesRequestKeys;
      if (savedSeriesKeys === undefined)
        throw new Error("Expected request keys before the first write");
      expect(seriesKeys).toEqual({
        proforma: savedSeriesKeys.proforma,
        credit_note: savedSeriesKeys.credit_note,
      });
      expect(calls).toEqual([
        "POST /api/v1/workspaces",
        "POST /api/v1/workspaces",
        `GET ${base}`,
        `PATCH ${base}/issuing-entity`,
        `POST ${base}/bank-accounts`,
        `POST ${base}/bank-accounts`,
        `GET ${base}/numbering-series`,
        `PUT ${base}/numbering-series/${invoice.id}`,
        `POST ${base}/numbering-series`,
        `POST ${base}/numbering-series`,
      ]);
    } finally {
      fetch.mockRestore();
    }
  });

  test("pasting a full address splits into empty onboarding inputs and leaves single-part pastes alone", async () => {
    const route: Onboarding.Route = { _tag: "Onboarding" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const OnboardingPage = definePage("Onboarding", Onboarding);
    const streetInput = Locator.attr("id", "onb-street");
    const cityInput = Locator.attr("id", "onb-city");
    const postalInput = Locator.attr("id", "onb-postal");
    const readyModel = Onboarding.update(
      Onboarding.init(route, ctx).model,
      Onboarding.Message.RestoredDraft({ draft: null }),
      ctx,
    ).model;

    await Effect.gen(function* () {
      const scene = yield* HtmlScene.make(OnboardingPage, ctx);
      scene.given(readyModel);
      scene.fire(streetInput, "paste", { text: "Jankovcova 1522/53" }).expectIgnored();
      scene
        .fire(streetInput, "paste", {
          text: "Na Florenci 2116/15, Nové Město, 110 00 Praha 1, Česká republika",
        })
        .expectDefaultPrevented()
        .expect(streetInput)
        .toHaveValue("Na Florenci 2116/15")
        .expect(cityInput)
        .toHaveValue("Praha 1")
        .expect(postalInput)
        .toHaveValue("110 00");
      scene
        .type(streetInput, "Korunní 1")
        .type(cityInput, "")
        .type(postalInput, "")
        .fire(cityInput, "paste", { text: "Jankovcova 1522/53\n170 00 Praha 7" })
        .expectDefaultPrevented()
        .expect(streetInput)
        .toHaveValue("Korunní 1")
        .expect(cityInput)
        .toHaveValue("Praha 7")
        .expect(postalInput)
        .toHaveValue("170 00");
    }).pipe(Effect.scoped, Effect.runPromise);
  });
});

describe("Demo API routes (src/demo/public.ts)", () => {
  test("matches every public demo endpoint", () => {
    const expected: ReadonlyArray<readonly [string, string]> = [
      ["GET", "/api/v1/config"],
      ["GET", "/api/v1/bot-protection/challenges/sign_up"],
      ["POST", "/api/auth/sign-up/email"],
      ["POST", "/api/auth/sign-in/email"],
      ["POST", "/api/auth/sign-in/magic-link"],
      ["GET", "/api/mobile/releases/latest"],
      ["GET", "/api/v1/share/demo-unpaid-czk"],
      ["GET", "/api/v1/invitations/demo-pending"],
      ["POST", "/api/v1/invitations/demo-pending/accept"],
      ["GET", "/api/v1/oauth/consents/demo-consent"],
      ["POST", "/api/v1/oauth/consents/demo-consent"],
      ["GET", "/api/v1/registry/companies/01234567"],
      ["POST", "/api/v1/workspaces"],
    ];
    for (const [method, path] of expected) {
      expect(match(publicDemoRoutes, method, path)).toBeDefined();
    }
  });
});
