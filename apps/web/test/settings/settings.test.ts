import { describe, expect, it as test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import {
  ALL_SCOPES,
  ApiKeyId,
  ApiKeyToken,
  type ApiKeyView,
  type ConnectedAppView,
  READ_SCOPES,
  SCOPE_AREAS,
  Unauthorized,
} from "@kvitbit/api-contract";
import {
  BankAccountId,
  CurrencyCode,
  InvitationView,
  IsoDate,
  MemberView,
  NumberingSeriesId,
  NumberingSeriesView,
  UserId,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceView,
} from "@kvitbit/domain";
import { createSend, renderActions, type Send } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n, ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { failureFromUnknown } from "../../src/app/api";
import { LOCALE_NAME } from "../../src/app/locales";
import { definePage } from "../../src/app/page";
import * as Remote from "../../src/app/remote";
import { demoRoutes } from "../../src/demo";
import { match } from "../../src/demo/router";
import { czechAccountFromIban, previewNumberingPattern } from "../../src/page/settings/models";
import * as Settings from "../../src/page/settings/settings";
import type { Markup } from "../../src/ui/html";
import { SyncTabsScroll, UiSelect } from "../../src/ui/sdk";
import { runCommand } from "../documents/fixtures";
import { mockWire, run } from "../public/wire";
import { ctxFor, DEMO_USER, DEMO_WORKSPACE, renderPath, signedIn, WS } from "../support";

const EMAIL_SUBJECT_DISABLED = /id="kb-email-document-cs-subject"[^>]*\bdisabled\b/;

const PREVIEW_LANGUAGE_SELECT = /<ui-select[^>]*id="kb-branding-preview-language"[^>]*value="en"/;

const renderText = async (view: (send: Send<Settings.Message>) => Markup): Promise<string> => {
  const fixture = Html.component({
    name: "SettingsViewFixture",
    model: Schema.Null,
    message: Settings.Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, view(createSend(Symbol("test")))),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

const workspaceFixture = <A>(endpoint: string, schema: Schema.Decoder<A>) => {
  const path = `/api/v1/workspaces/${DEMO_WORKSPACE.id}/${endpoint}`;
  const fixture = match(demoRoutes, "GET", path);
  if (fixture === undefined) throw new Error(`Missing fixture for ${path}`);
  return Effect.runSync(
    Schema.decodeUnknownEffect(schema)(
      fixture.route.respond({
        method: "GET",
        path,
        params: fixture.params,
        query: new URLSearchParams(),
        body: null,
      }),
    ),
  );
};

const sampleWorkspace: WorkspaceView = {
  id: WorkspaceId.make(DEMO_WORKSPACE.id),
  slug: WorkspaceSlug.make(DEMO_WORKSPACE.slug),
  name: DEMO_WORKSPACE.name,
  closed: false,
  revision: 3,
  issuingEntity: {
    name: "Novák Design s.r.o.",
    ico: "27082440",
    dic: "CZ27082440",
    address: { street: "Korunní 1", city: "Praha", postalCode: "101 00", country: "CZ" },
    legalForm: "s.r.o.",
    registerEntry: "C 123456, Městský soud v Praze",
    email: "info@novakdesign.cz",
    phone: "+420 222 333 444",
    web: "https://novakdesign.cz",
  },
  taxRegime: "vat_payer",
  taxRegimeHistory: [
    { regime: "non_vat_payer", effectiveFrom: IsoDate.make("2024-01-01") },
    { regime: "vat_payer", effectiveFrom: IsoDate.make("2025-01-01") },
  ],
  defaults: {
    currency: CurrencyCode.make("CZK"),
    language: "cs",
    dueDays: 14,
    paymentMethod: "bank_transfer",
    defaultNote: "Děkujeme.",
    paymentRounding: "whole_unit",
    paymentTaxDocumentAutoSend: true,
    preferredSeriesByKind: {},
  },
  reminderPolicy: {
    enabled: true,
    proformas: false,
    offsetsDays: [3, 10, 30],
  },
  bankAccounts: [],
  branding: {
    pdfTemplate: "classic",
    accentColor: "#111111",
    footerText: "Novák Design s.r.o.",
    theme: { _tag: "Preset", id: "graphite_atelier" },
    logo: null,
    stamp: null,
  },
};

test("only team and notification settings watch the active workspace cache", () => {
  for (const section of ["team", "notifications"] as const) {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section };
    const ctx = ctxFor({ route });
    const { model } = Settings.init(route, ctx);
    expect(Settings.subscriptions(ctx, model)).toHaveLength(1);
    expect(Settings.subscriptions({ ...ctx, workspace: null }, model)).toHaveLength(0);
    expect(Settings.onRouteChange(route)).toEqual({
      key: [section, "", ""],
      message: Settings.Message.OpenedSection({ section }),
    });
  }
  const brandingRoute: Settings.Route = { _tag: "Settings", ws: WS, section: "branding" };
  const branding = ctxFor({ route: brandingRoute });
  expect(
    Settings.subscriptions(branding, Settings.init(brandingRoute, branding).model),
  ).toHaveLength(0);
  expect(Settings.onRouteChange({ _tag: "More", ws: WS })).toBeNull();
});

describe("Settings page (Screens 18-21 & More hub)", () => {
  test("initializes and renders every Settings section in every locale", async () => {
    const renders = await Promise.all(
      Arr.flatMap(Settings.SETTINGS_SECTIONS, (section) =>
        Arr.map(I18n.LOCALES, async (locale) => {
          const route: Settings.Route = { _tag: "Settings", ws: WS, section };
          const ctx = ctxFor({ route, locale });
          const { model } = Settings.init(route, ctx);
          const html = await renderText((send) => Settings.view(model, ctx, send));
          return { html, title: Settings.title(model, ctx) };
        }),
      ),
    );
    for (const { html, title } of renders) {
      expect(html.length).toBeGreaterThan(200);
      expect(title.length).toBeGreaterThan(3);
    }
  });

  test("reuses workspace data shared by sections and retries an unread section with a new sequence", () => {
    const entity = ctxFor({ route: { _tag: "Settings", ws: WS, section: "issuingEntity" } });
    const tax = ctxFor({ route: { _tag: "Settings", ws: WS, section: "taxRegime" } });
    const numbering = ctxFor({ route: { _tag: "Settings", ws: WS, section: "numbering" } });
    const started = Settings.init({ _tag: "Settings", ws: WS, section: "issuingEntity" }, entity);
    expect(started.commands).toHaveLength(1);
    const loaded = Settings.update(
      started.model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      entity,
    ).model;

    const taxTab = Settings.update(
      loaded,
      Settings.Message.OpenedSection({ section: "taxRegime" }),
      tax,
    );
    expect(taxTab.commands).toEqual([]);
    expect(taxTab.model.workspace).toBe(loaded.workspace);

    const opened = Settings.update(
      taxTab.model,
      Settings.Message.OpenedSection({ section: "numbering" }),
      numbering,
    );
    expect(opened.model.series).toEqual({ _tag: "Loading", seq: 1 });
    const failed = Settings.update(
      opened.model,
      Settings.Message.FailedSeries({ seq: 1, failure: failureFromUnknown(new Error("offline")) }),
      numbering,
    );
    const retried = Settings.update(failed.model, Settings.Message.ClickedRetry(), numbering);
    expect(retried.commands).toHaveLength(1);
    expect(retried.model.series).toEqual({ _tag: "Loading", seq: 2 });
    expect(retried.model.workspace).toBe(loaded.workspace);
  });

  test("scopes Settings state to the active workspace, viewer, role and closure", () => {
    const numbering = ctxFor({ route: { _tag: "Settings", ws: WS, section: "numbering" } });
    const team = ctxFor({ route: { _tag: "Settings", ws: WS, section: "team" } });
    const other = ctxFor({
      route: { _tag: "Settings", ws: WorkspaceSlug.make("jana-osvc"), section: "numbering" },
    });

    expect(other.workspace).not.toBeNull();
    expect(Settings.instanceKey(numbering)).toBe(Settings.instanceKey(team));
    expect(Settings.instanceKey(numbering)).not.toBe(Settings.instanceKey(other));
    expect(
      Settings.init(
        { _tag: "Settings", ws: WorkspaceSlug.make("jana-osvc"), section: "numbering" },
        other,
      ).model.series,
    ).toEqual({ _tag: "Loading", seq: 1 });

    const member = { ...numbering, workspace: { ...DEMO_WORKSPACE, role: "member" as const } };
    expect(Settings.instanceKey(member)).not.toBe(Settings.instanceKey(numbering));
    const closed = { ...numbering, workspace: { ...DEMO_WORKSPACE, closed: true } };
    expect(Settings.instanceKey(closed)).not.toBe(Settings.instanceKey(numbering));
    if (signedIn._tag !== "SignedIn") throw new Error("Expected signed-in fixture");
    const otherViewer = {
      ...numbering,
      session: { ...signedIn, user: { ...signedIn.user, id: "another viewer" } },
    };
    expect(Settings.instanceKey(otherViewer)).not.toBe(Settings.instanceKey(numbering));
  });

  test("refreshes the workspace revision after saving a series and retains the draft on failure", () => {
    const route = { _tag: "Settings", ws: WS, section: "issuingEntity" } as const;
    const entity = ctxFor({ route });
    const numbering = ctxFor({ route: { ...route, section: "numbering" } });
    const started = Settings.init(route, entity);
    const loaded = Settings.update(
      started.model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      entity,
    ).model;
    const series = Settings.update(
      loaded,
      Settings.Message.OpenedSection({ section: "numbering" }),
      numbering,
    ).model;
    const [item] = workspaceFixture("numbering-series", Schema.NonEmptyArray(NumberingSeriesView));
    const saved = Settings.update(series, Settings.Message.SavedSeries({ item }), numbering);
    expect(saved.model.workspace).toEqual({ _tag: "Refreshing", seq: 2, data: sampleWorkspace });
    const reopened = Settings.update(
      saved.model,
      Settings.Message.OpenedSection({ section: "issuingEntity" }),
      entity,
    ).model;
    const draft = Settings.update(
      reopened,
      Settings.Message.ChangedEntityField({ field: "name", value: "New name" }),
      entity,
    ).model;
    expect(
      Settings.update(draft, Settings.Message.ClickedSaveEntity(), entity).commands,
    ).toBeUndefined();

    const failure = failureFromUnknown(new Error("offline"));
    const failed = Settings.update(
      draft,
      Settings.Message.FailedWorkspace({ seq: 2, failure }),
      entity,
    ).model;
    expect(failed.workspace).toMatchObject({ data: sampleWorkspace });
    expect(failed.refreshFailures.workspace).toEqual(failure);
    expect(
      Settings.update(failed, Settings.Message.ClickedSaveEntity(), entity).commands,
    ).toBeUndefined();

    const retry = Settings.update(failed, Settings.Message.ClickedRetry(), entity);
    expect(retry.model.workspace).toMatchObject({ _tag: "Refreshing", seq: 3 });
    const fresh = Settings.update(
      retry.model,
      Settings.Message.GotWorkspace({ seq: 3, data: { ...sampleWorkspace, revision: 4 } }),
      entity,
    ).model;
    expect(fresh.entityForm.name).toBe("New name");
    expect(
      Settings.update(fresh, Settings.Message.ClickedSaveEntity(), entity).commands,
    ).toHaveLength(1);
  });

  test("saving the business details preserves a Document Defaults draft and syncs shared values", async () => {
    const route = { _tag: "Settings", ws: WS, section: "documentDefaults" } as const;
    const defaults = ctxFor({ route });
    const issuing = ctxFor({ route: { ...route, section: "issuingEntity" } });
    const loaded = Settings.update(
      Settings.init(route, defaults).model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      defaults,
    ).model;
    const draft = Settings.update(
      loaded,
      Settings.Message.ChangedDefaultNote({ value: "draft review" }),
      defaults,
    ).model;
    const other = Settings.update(
      draft,
      Settings.Message.OpenedSection({ section: "issuingEntity" }),
      issuing,
    );
    const request = Settings.update(other.model, Settings.Message.ClickedSaveEntity(), issuing);
    const reopened = Settings.update(
      request.model,
      Settings.Message.OpenedSection({ section: "documentDefaults" }),
      defaults,
    );
    const wire = mockWire(() =>
      Response.json({
        ...sampleWorkspace,
        revision: 4,
        issuingEntity: { ...sampleWorkspace.issuingEntity, name: "Saved company" },
        defaults: { ...sampleWorkspace.defaults, dueDays: 30, paymentTaxDocumentAutoSend: false },
      }),
    );
    try {
      const reply = await run(request.commands?.[0]);
      const saved = Settings.update(reopened.model, reply, defaults).model;
      expect(saved.defaultsForm.defaultNote).toBe("draft review");
      expect(saved.defaultsForm.paymentTaxDocumentAutoSend).toBe(false);
      expect(saved.defaultsForm.dueDays).toBe("30");
      expect(saved.entityForm.name).toBe("Saved company");
      expect(saved.entityForm.saving).toBe(false);
    } finally {
      wire.mockRestore();
    }
  });

  test("keeps edits made to a submitted form before its save replies", async () => {
    const route = { _tag: "Settings", ws: WS, section: "issuingEntity" } as const;
    const entity = ctxFor({ route });
    const defaults = ctxFor({ route: { ...route, section: "documentDefaults" } });
    const loaded = Settings.update(
      Settings.init(route, entity).model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      entity,
    ).model;
    const first = Settings.update(
      loaded,
      Settings.Message.ChangedEntityField({ field: "name", value: "First" }),
      entity,
    ).model;
    const saving = Settings.update(first, Settings.Message.ClickedSaveEntity(), entity);
    const edited = Settings.update(
      saving.model,
      Settings.Message.ChangedEntityField({ field: "name", value: "Later draft" }),
      entity,
    ).model;
    const other = Settings.update(
      edited,
      Settings.Message.OpenedSection({ section: "documentDefaults" }),
      defaults,
    );
    const returned = Settings.update(
      other.model,
      Settings.Message.OpenedSection({ section: "issuingEntity" }),
      entity,
    );
    const wire = mockWire(async (request) => {
      expect(await request.json()).toMatchObject({ name: "First" });
      return Response.json({
        ...sampleWorkspace,
        revision: 4,
        issuingEntity: {
          ...sampleWorkspace.issuingEntity,
          name: "First",
          web: "https://updated.example",
        },
      });
    });
    try {
      const reply = await run(saving.commands?.[0]);
      const settled = Settings.update(returned.model, reply, entity).model;
      expect(settled.entityForm).toMatchObject({
        name: "Later draft",
        web: "https://updated.example",
        saving: false,
      });
      expect(settled.workspace).toMatchObject({ data: { issuingEntity: { name: "First" } } });
    } finally {
      wire.mockRestore();
    }
  });

  test("promotes a replacement default bank account in the cached list", async () => {
    const route = { _tag: "Settings", ws: WS, section: "bankAccounts" } as const;
    const ctx = ctxFor({ route });
    const item = {
      id: BankAccountId.make("0190a0a0-0000-7000-8000-0000000000a2"),
      name: "Current",
      iban: "CZ6508000000192000145399",
      bic: "GIBACZPX",
      currency: CurrencyCode.make("CZK"),
      isDefault: true,
      revision: 1,
    };
    const replacement = {
      ...item,
      id: BankAccountId.make("0190a0a0-0000-7000-8000-0000000000a3"),
      name: "Replacement",
      isDefault: false,
    };
    const loaded = Settings.update(
      Settings.init(route, ctx).model,
      Settings.Message.GotBankAccounts({ seq: 1, items: [item, replacement] }),
      ctx,
    ).model;
    const asked = Settings.update(
      loaded,
      Settings.Message.ClickedAskRemoveBank({ id: item.id }),
      ctx,
    );
    const selected = Settings.update(
      asked.model,
      Settings.Message.ChangedBankReplacement({ value: replacement.id }),
      ctx,
    );
    const removing = Settings.update(
      selected.model,
      Settings.Message.ClickedConfirmRemoveBank(),
      ctx,
    );
    const wire = mockWire((request) => {
      expect(request.method).toBe("DELETE");
      expect(new URL(request.url).searchParams.get("replacement")).toBe(replacement.id);
      return new Response(null, { status: 204 });
    });
    const removed = await run(removing.commands?.[0])
      .then((reply) => Settings.update(removing.model, reply, ctx).model)
      .finally(() => wire.mockRestore());
    const numbering = ctxFor({ route: { ...route, section: "numbering" } });
    const other = Settings.update(
      removed,
      Settings.Message.OpenedSection({ section: "numbering" }),
      numbering,
    );
    const reopened = Settings.update(
      other.model,
      Settings.Message.OpenedSection({ section: "bankAccounts" }),
      ctx,
    );
    expect(reopened.model.bankAccounts).toMatchObject({
      data: [{ ...replacement, isDefault: true }],
    });
    expect(reopened.commands).toMatchObject([{ args: { name: "Settings.LoadPending" } }]);
  });

  test("optimistically sets a bank account as default without toast and rolls back on failure", async () => {
    const route = { _tag: "Settings", ws: WS, section: "bankAccounts" } as const;
    const ctx = ctxFor({ route });
    const czkA = {
      id: BankAccountId.make("0190a0a0-0000-7000-8000-0000000000b1"),
      name: "CZK A",
      iban: "CZ6508000000192000145399",
      bic: "GIBACZPX",
      currency: CurrencyCode.make("CZK"),
      isDefault: true,
      revision: 1,
    };
    const czkB = {
      ...czkA,
      id: BankAccountId.make("0190a0a0-0000-7000-8000-0000000000b2"),
      name: "CZK B",
      iban: "CZ1208000000192000145300",
      isDefault: false,
    };
    const eurA = {
      ...czkA,
      id: BankAccountId.make("0190a0a0-0000-7000-8000-0000000000b3"),
      name: "EUR A",
      iban: "CZ9808000000192000145301",
      currency: CurrencyCode.make("EUR"),
      isDefault: true,
    };
    const loaded = Settings.update(
      Settings.init(route, ctx).model,
      Settings.Message.GotBankAccounts({ seq: 1, items: [czkA, czkB, eurA] }),
      ctx,
    ).model;

    // Clicking Make default flips CZK accounts immediately while leaving EUR untouched
    const promoted = Settings.update(
      loaded,
      Settings.Message.ClickedMakeBankDefault({ id: czkB.id }),
      ctx,
    );
    expect(
      Arr.map(Remote.dataOf(promoted.model.bankAccounts) ?? [], (b) => ({
        id: b.id,
        isDefault: b.isDefault,
      })),
    ).toEqual([
      { id: czkA.id, isDefault: false },
      { id: czkB.id, isDefault: true },
      { id: eurA.id, isDefault: true },
    ]);

    // Confirming adopts the server revision without emitting a Saved toast
    const okWire = mockWire(() => Response.json({ ...czkB, isDefault: true, revision: 2 }));
    try {
      const okReply = await run(promoted.commands?.[0]);
      expect(okReply).toMatchObject({ _tag: "SavedBank", silent: true });
      const confirmed = Settings.update(promoted.model, okReply, ctx);
      expect(confirmed.outMessage).toBeUndefined();
      expect(
        Arr.findFirst(Remote.dataOf(confirmed.model.bankAccounts) ?? [], (b) => b.id === czkB.id),
      ).toEqual(Option.some({ ...czkB, isDefault: true, revision: 2 }));
    } finally {
      okWire.mockRestore();
    }

    // Failing rolls back isDefault to czkA and sets actionFailure
    const failWire = mockWire(() => new Response("down", { status: 503 }));
    try {
      const failReply = await run(promoted.commands?.[0]);
      expect(failReply._tag).toBe("FailedMakeBankDefault");
      const rolledBack = Settings.update(promoted.model, failReply, ctx).model;
      expect(rolledBack.actionFailure).not.toBeNull();
      expect(
        Arr.map(Remote.dataOf(rolledBack.bankAccounts) ?? [], (b) => ({
          id: b.id,
          isDefault: b.isDefault,
        })),
      ).toEqual([
        { id: czkA.id, isDefault: true },
        { id: czkB.id, isDefault: false },
        { id: eurA.id, isDefault: true },
      ]);
    } finally {
      failWire.mockRestore();
    }
  });

  test("refreshes cached credentials after a member role changes", () => {
    const route = { _tag: "Settings", ws: WS, section: "team" } as const;
    const ctx = ctxFor({ route });
    const started = Settings.init(route, ctx).model;
    const cached = {
      ...started,
      apiKeys: { _tag: "Loaded", seq: 1, data: [] } as const,
      connectedApps: { _tag: "Loaded", seq: 1, data: [] } as const,
    };
    const updated = Settings.update(
      cached,
      Settings.Message.UpdatedMemberRole({ userId: UserId.make(DEMO_USER.id), role: "member" }),
      ctx,
    );
    expect(updated.model.apiKeys).toEqual({ _tag: "Refreshing", seq: 2, data: [] });
    expect(updated.model.connectedApps).toEqual({ _tag: "Refreshing", seq: 2, data: [] });
    expect(updated.commands).toHaveLength(2);
  });

  test("renders the Mobile More hub when route._tag === More", async () => {
    const route: Settings.Route = { _tag: "More", ws: WS };
    const ctxCs = ctxFor({ route, locale: "cs" });
    const ctxEn = ctxFor({ route, locale: "en" });
    const { model } = Settings.init(route, ctxCs);
    expect(Settings.title(model, ctxCs)).toBe("Více");
    expect(Settings.title(model, ctxEn)).toBe("More");
    const html = await renderText((send) => Settings.view(model, ctxEn, send));
    expect(html).toContain(`/w/${WS}/settings/issuing-entity`);
    expect(html).toContain("/account/profile");
    expect(html).toContain(`/w/${WS}/templates`);
  });

  test("keeps document defaults and reminder autosave controls below the shell header", async () => {
    const renderSection = (section: "documentDefaults" | "reminders") => {
      const route: Settings.Route = { _tag: "Settings", ws: WS, section };
      const ctx = ctxFor({ route, locale: "en", session: signedIn });
      const { model } = Settings.init(route, ctx);
      return renderText((send) => Settings.view(model, ctx, send));
    };
    const [defaultsHtml, remindersHtml] = await Promise.all([
      renderSection("documentDefaults"),
      renderSection("reminders"),
    ]);

    for (const html of [defaultsHtml, remindersHtml]) {
      expect(html).toContain('class="sticky top-[var(--kb-below-header)]');
      expect(html).toContain('data-testid="autosave-status"');
    }
  });

  test("labels the issuing entity settings tab clearly", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "issuingEntity" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const { model } = Settings.init(route, ctx);
    const html = await renderText((send) => Settings.view(model, ctx, send));
    expect(html).toContain("Issuing entity");
  });

  test("handles Issuing Entity edits and ARES lookup", () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "issuingEntity" };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Settings.init(route, ctx);
    model = Settings.update(
      model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      ctx,
    ).model;
    expect(model.entityForm.name).toBe("Novák Design s.r.o.");
    expect(model.entityForm.registerEntry).toContain("C 123456");

    const aresRes = Settings.update(model, Settings.Message.ClickedAresLookup(), ctx);
    expect(aresRes.model.entityForm.lookingUpAres).toBe(true);
    expect(aresRes.commands?.length).toBe(1);

    const populated = Settings.update(
      aresRes.model,
      Settings.Message.GotAresResult({
        result: {
          ico: "27082440",
          name: "Alza.cz a.s.",
          address: {
            street: "Jankovcova 1522/53",
            city: "Praha 7",
            postalCode: "170 00",
            country: "CZ",
          },
          dic: "CZ27082440",
          legalForm: "a.s.",
          registerEntry: "B 8573, Městský soud v Praze",
          terminatedOn: null,
        },
      }),
      ctx,
    );
    expect(populated.model.entityForm.name).toBe("Alza.cz a.s.");
    expect(populated.model.entityForm.registerEntry).toBe("B 8573, Městský soud v Praze");
    expect(populated.outMessage?._tag).toBe("Toast");
  });

  test("splits pasted full addresses across empty Issuing Entity address inputs", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "issuingEntity" };
    const ctx = ctxFor({ route, locale: "en" });
    const SettingsPage = definePage("Settings", Settings);
    const streetInput = Locator.attr("id", "kb-entity-street");
    const cityInput = Locator.attr("id", "kb-entity-city");
    const postalInput = Locator.attr("id", "kb-entity-postal");
    const countryInput = Locator.attr("id", "kb-entity-country");
    const loadedModel = Settings.update(
      Settings.init(route, ctx).model,
      Settings.Message.GotWorkspace({
        seq: 1,
        data: {
          ...sampleWorkspace,
          issuingEntity: {
            ...sampleWorkspace.issuingEntity,
            address: { street: "", city: "", postalCode: "", country: "CZ" },
          },
        },
      }),
      ctx,
    ).model;

    await Effect.gen(function* () {
      const scene = yield* HtmlScene.make(SettingsPage, ctx);
      scene
        .given(loadedModel)
        .expectMount(
          SyncTabsScroll({
            tabKey: Arr.join(Settings.SETTINGS_SECTIONS, "\0"),
            selected: "issuingEntity",
          }),
        )
        .fire(streetInput, "paste", { text: "Friedrichstraße 123, 10117 Berlin, Germany" })
        .expectDefaultPrevented()
        .expect(streetInput)
        .toHaveValue("Friedrichstraße 123")
        .expect(cityInput)
        .toHaveValue("Berlin")
        .expect(postalInput)
        .toHaveValue("10117")
        .expect(countryInput)
        .toHaveValue("DE");
    }).pipe(Effect.scoped, Effect.runPromise);

    // Read-only members ignore PastedEntityAddress messages.
    const readonlyCtx = ctxFor({
      route,
      locale: "en",
      session: {
        _tag: "SignedIn",
        user: DEMO_USER,
        workspaces: [{ ...DEMO_WORKSPACE, role: "accountant" }],
      },
    });
    const init = Settings.init(route, readonlyCtx).model;
    const after = Settings.update(
      init,
      Settings.Message.PastedEntityAddress({
        street: "A 1",
        city: "B",
        postalCode: "110 00",
        country: "CZ",
      }),
      readonlyCtx,
    );
    expect(after.model.entityForm.street).toBe("");
  });

  test("shows both periods after returning to the initial Tax Regime on creation day", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "taxRegime" };
    const ctx = ctxFor({ route, locale: "en" });
    const period = { regime: "non_vat_payer", effectiveFrom: IsoDate.make("2026-11-23") } as const;
    const { model } = Settings.update(
      Settings.init(route, ctx).model,
      Settings.Message.GotWorkspace({
        seq: 1,
        data: { ...sampleWorkspace, taxRegime: period.regime, taxRegimeHistory: [period, period] },
      }),
      ctx,
    );
    const html = await renderText((send) => Settings.view(model, ctx, send));
    const dates = Str.match(html, />23 Nov 2026</g).pipe(Option.getOrThrow);
    expect(dates).toHaveLength(2);
  });

  test("handles Tax Regime history and scheduled change confirmation", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "taxRegime" };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Settings.init(route, ctx);
    model = Settings.update(
      model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      ctx,
    ).model;
    const html = await renderText((send) => Settings.view(model, ctx, send));
    expect(html).not.toContain("Schedule regime change");
    expect(html).not.toContain("kb-tax-confirm-dialog");

    const changed = Settings.update(
      model,
      Settings.Message.ChangedTaxRegime({ regime: "identified_person" }),
      ctx,
    );
    expect(changed.model.taxForm.autosave.status._tag).toBe("Dirty");
    expect(changed.commands?.length).toBe(1);

    const due = Settings.update(
      changed.model,
      Settings.Message.SettingsAutosaveDue({
        form: "taxForm",
        seq: changed.model.taxForm.autosave.seq,
      }),
      ctx,
    );
    expect(due.model.taxForm.autosave.status._tag).toBe("Saving");
    expect(due.commands?.length).toBe(1);

    const confirmed = Settings.update(
      due.model,
      Settings.Message.SettingsAutosaveConfirmedWorkspace({
        form: "taxForm",
        seq: due.model.taxForm.autosave.seq,
        data: { ...sampleWorkspace, revision: 6, taxRegime: "identified_person" },
      }),
      ctx,
    );
    expect(confirmed.model.taxForm.autosave.status._tag).toBe("Saved");
    expect(Remote.dataOf(confirmed.model.workspace)?.revision).toBe(6);

    const stale = Settings.update(
      due.model,
      Settings.Message.SettingsAutosaveSettled({
        form: "taxForm",
        seq: due.model.taxForm.autosave.seq,
        outcome: { _tag: "Stale" },
      }),
      ctx,
    );
    expect(stale.model.taxForm.autosave.status._tag).toBe("Stale");
    const reloading = Settings.update(
      stale.model,
      Settings.Message.ClickedReloadSettingsAutosave({ form: "taxForm" }),
      ctx,
    );
    expect(reloading.model.autosaveReloading).toBe("taxForm");
    expect(reloading.commands?.length).toBe(1);
  });

  test("derives Czech domestic account number from CZ IBAN and manages Bank Accounts CRUD", async () => {
    expect(czechAccountFromIban("CZ6508000000192000145399")).toBe("19-2000145399/0800");
    expect(czechAccountFromIban("DE89370400440532013000")).toBeNull();

    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "bankAccounts" };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Settings.init(route, ctx);
    const accId = BankAccountId.make("0193a000-0000-7000-8000-000000000201");
    model = Settings.update(
      model,
      Settings.Message.GotBankAccounts({
        seq: 1,
        items: [
          {
            id: accId,
            name: "Fio CZK",
            iban: "CZ6508000000192000145399",
            bic: "GIBACZPX",
            currency: CurrencyCode.make("CZK"),
            isDefault: true,
            revision: 1,
          },
        ],
      }),
      ctx,
    ).model;
    const html = await renderText((send) => Settings.view(model, ctx, send));
    expect(html).toContain("19-2000145399/0800");
    expect(html).toContain("GIBACZPX");
    expect(html).toContain(`data-testid="bank-account-edit-${accId}"`);
    expect(html).toContain(`data-testid="bank-account-remove-${accId}"`);
    expect(html).not.toContain("bank-account-make-default-");

    model = Settings.update(model, Settings.Message.ClickedEditBank({ id: accId }), ctx).model;
    expect(model.bankForm.editingId).toBe(accId);
    const editing = await renderText((send) => Settings.view(model, ctx, send));
    expect(editing).not.toContain("Save changes");
    expect(editing).not.toContain('data-slot="card-actions"');

    const edited = Settings.update(
      model,
      Settings.Message.ChangedBankField({ field: "name", value: "Fio Main" }),
      ctx,
    );
    expect(edited.model.bankForm.autosave.status._tag).toBe("Dirty");
    const flushed = Settings.update(
      edited.model,
      Settings.Message.BlurredSettingsForm({ form: "bankForm" }),
      ctx,
    );
    expect(flushed.model.bankForm.autosave.status._tag).toBe("Saving");
    expect(flushed.commands?.length).toBe(1);

    const confirmed = Settings.update(
      flushed.model,
      Settings.Message.SettingsAutosaveConfirmedBank({
        seq: flushed.model.bankForm.autosave.seq,
        item: {
          id: accId,
          name: "Fio Main",
          iban: "CZ6508000000192000145399",
          bic: "GIBACZPX",
          currency: CurrencyCode.make("CZK"),
          isDefault: true,
          revision: 2,
        },
      }),
      ctx,
    );
    expect(confirmed.model.bankForm.autosave.status._tag).toBe("Saved");
    expect(confirmed.model.bankForm.editingId).toBe(accId);
    expect(Remote.dataOf(confirmed.model.bankAccounts)?.[0]?.revision).toBe(2);

    const reloaded = Settings.update(
      Settings.update(
        confirmed.model,
        Settings.Message.ClickedReloadSettingsAutosave({ form: "bankForm" }),
        ctx,
      ).model,
      Settings.Message.GotBankAccounts({
        seq: 3,
        items: [
          {
            id: accId,
            name: "Fio Reloaded",
            iban: "CZ6508000000192000145399",
            bic: "GIBACZPX",
            currency: CurrencyCode.make("CZK"),
            isDefault: true,
            revision: 3,
          },
        ],
      }),
      ctx,
    ).model;
    expect(reloaded.bankForm.name).toBe("Fio Reloaded");
    expect(reloaded.autosaveReloading).toBeNull();

    model = Settings.update(model, Settings.Message.ClickedAskRemoveBank({ id: accId }), ctx).model;
    expect(model.bankForm.removingId).toBe(accId);
  });

  test("picks the branding PDF preview language from a ui-select dropdown", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "branding" };
    const ctx = ctxFor({ route, locale: "en" });
    const loaded = Settings.update(
      Settings.init(route, ctx).model,
      Settings.Message.GotBranding({
        seq: 1,
        data: {
          ...sampleWorkspace.branding,
          revision: sampleWorkspace.revision,
          resolvedTheme: null,
        },
      }),
      ctx,
    ).model;

    const html = await renderText((send) => Settings.view(loaded, ctx, send));
    expect(html).toMatch(PREVIEW_LANGUAGE_SELECT);
    expect(html).toContain('aria-label="Preview language"');
    for (const locale of I18n.LOCALES) {
      expect(html).toContain(`value="${locale}" label="${LOCALE_NAME[locale]}"`);
    }

    const SettingsPage = definePage("Settings", Settings);
    const language = Locator.attr("id", "kb-branding-preview-language");
    await Effect.gen(function* () {
      const scene = yield* HtmlScene.make(SettingsPage, ctx);
      scene
        .given(loaded)
        .expectMount(
          SyncTabsScroll({
            tabKey: Arr.join(Settings.SETTINGS_SECTIONS, "\0"),
            selected: "branding",
          }),
        )
        .fireElement(UiSelect.binding, language, "valuechange", { value: "vi" })
        .expect(language)
        .toHaveAttribute("value", "vi");
    }).pipe(Effect.scoped, Effect.runPromise);
  });

  test("toggles distinct Classic Czech vs Modern Minimal miniature PDF preview layouts", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "branding" };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Settings.init(route, ctx);

    model = Settings.update(
      model,
      Settings.Message.GotBranding({
        seq: 1,
        data: {
          ...sampleWorkspace.branding,
          revision: sampleWorkspace.revision,
          resolvedTheme: null,
        },
      }),
      ctx,
    ).model;

    const classicHtml = await renderText((send) => Settings.view(model, ctx, send));
    expect(classicHtml).toContain('data-slot="pdf-mini-classic"');
    expect(classicHtml).not.toContain('data-slot="pdf-mini-modern"');
    expect(classicHtml).toContain('data-testid="branding-logo-file-input"');
    expect(classicHtml).toContain('data-testid="branding-stamp-file-input"');

    model = Settings.update(
      model,
      Settings.Message.SelectedPdfTemplate({ template: "modern_minimal" }),
      ctx,
    ).model;
    const modernHtml = await renderText((send) => Settings.view(model, ctx, send));
    expect(modernHtml).toContain('data-slot="pdf-mini-modern"');
    expect(modernHtml).not.toContain('data-slot="pdf-mini-classic"');

    model = Settings.update(
      model,
      Settings.Message.SelectedWorkspaceTheme({ choice: "forest" }),
      ctx,
    ).model;
    const saved = Settings.update(model, Settings.Message.ClickedSaveBranding(), ctx);
    expect(saved.commands?.length).toBe(1);
  });

  test("loads stored branding images by sha256 and tracks replace, remove and fetch failure", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "branding" };
    const ctx = ctxFor({ route, locale: "en" });
    const started = Settings.init(route, ctx);
    const logo = {
      contentType: "image/png",
      bytes: 4,
      sha256: "sha-logo",
      updatedAt: "2026-01-01T00:00:00Z",
    };
    const stamp = { ...logo, sha256: "sha-stamp" };
    const branding = {
      ...sampleWorkspace.branding,
      resolvedTheme: null,
      revision: 3,
      logo,
      stamp,
    };
    const seq = started.model.branding._tag === "Loading" ? started.model.branding.seq : 0;

    const loaded = Settings.update(
      started.model,
      Settings.Message.GotBranding({ seq, data: branding }),
      ctx,
    );
    expect(loaded.model.brandingImages.logo).toEqual({ _tag: "Loading", sha256: logo.sha256 });
    expect(loaded.commands?.length).toBe(2);
    expect(
      Arr.some(
        Settings.update(loaded.model, Settings.Message.ClickedPreviewPdf(), ctx).commands ?? [],
        (c) => c.name === "Settings.LoadBrandingImage",
      ),
    ).toBe(false);
    const loadingHtml = await renderText((send) => Settings.view(loaded.model, ctx, send));
    expect(loadingHtml).not.toContain("<img");

    let model = Settings.update(
      loaded.model,
      Settings.Message.GotBrandingImage({
        kind: "logo",
        sha256: logo.sha256,
        src: "data:image/png;base64,AAAA",
      }),
      ctx,
    ).model;
    model = Settings.update(
      model,
      Settings.Message.FailedBrandingImage({ kind: "stamp", sha256: stamp.sha256 }),
      ctx,
    ).model;
    const html = await renderText((send) => Settings.view(model, ctx, send));
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain("load image");

    const replaced = { ...logo, sha256: "sha-logo-2" };
    const uploaded = Settings.update(
      model,
      Settings.Message.UploadedBrandingImage({ kind: "logo", ref: replaced }),
      ctx,
    );
    expect(uploaded.model.brandingImages.logo).toEqual({
      _tag: "Loading",
      sha256: replaced.sha256,
    });
    expect(uploaded.model.workspace).toMatchObject({ _tag: "Loading", seq: 2 });
    expect(uploaded.commands?.length).toBe(3);
    const stale = Settings.update(
      uploaded.model,
      Settings.Message.GotBrandingImage({ kind: "logo", sha256: logo.sha256, src: "data:old" }),
      ctx,
    );
    expect(stale.model.brandingImages.logo._tag).toBe("Loading");

    const retried = Settings.update(
      uploaded.model,
      Settings.Message.ClickedRetryBrandingImage({ kind: "stamp" }),
      ctx,
    );
    expect(retried.model.brandingImages.stamp).toEqual({ _tag: "Loading", sha256: stamp.sha256 });
    expect(retried.commands?.length).toBe(1);

    const removed = Settings.update(
      retried.model,
      Settings.Message.RemovedBrandingImage({ kind: "stamp" }),
      ctx,
    );
    expect(removed.model.brandingImages.stamp).toEqual({ _tag: "Empty" });
    const removedHtml = await renderText((send) => Settings.view(removed.model, ctx, send));
    expect(removedHtml).toContain("Not uploaded");
  });

  test("previews Numbering Series patterns live and rejects >20-char patterns", async () => {
    const p1 = previewNumberingPattern("FV-YYYY-NNNN", 42, 2026, 11);
    expect(p1.valid).toBe(true);
    expect(p1.samples).toEqual(["FV-2026-0042", "FV-2026-0043", "FV-2026-0044"]);

    const tooLong = previewNumberingPattern("VERY-LONG-PREFIX-YYYY-NNNNNN", 1, 2026, 11);
    expect(tooLong.tooLong).toBe(true);
    expect(tooLong.valid).toBe(false);

    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "numbering" };
    const ctx = ctxFor({ route, locale: "cs" });
    let { model } = Settings.init(route, ctx);
    model = Settings.update(
      model,
      Settings.Message.ClickedInsertToken({ token: "-MM" }),
      ctx,
    ).model;
    expect(model.numberingForm.pattern).toBe("YYYY-NNNN-MM");
    const html = await renderText((send) => Settings.view(model, ctx, send));
    expect(html).toContain("2026-0001-11");

    const items = workspaceFixture("numbering-series", Schema.Array(NumberingSeriesView));
    model = Settings.update(model, Settings.Message.GotSeries({ seq: 1, items }), ctx).model;
    const loaded = await renderText((send) => Settings.view(model, ctx, send));
    for (const series of items) {
      expect(loaded).toContain(series.name);
      expect(loaded).toContain(`data-testid="numbering-series-edit-${series.id}"`);
    }
  });

  test("previews bilingual drafts and saves each email purpose independently", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "documentDefaults" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const edit = (
      current: Settings.Model,
      patch: Parameters<typeof Settings.Message.EditedEmailText>[0],
    ) => Settings.update(current, Settings.Message.EditedEmailText(patch), ctx).model;
    let { model } = Settings.init(route, ctx);
    const loading = await renderText((send) => Settings.view(model, ctx, send));
    expect(loading).toMatch(EMAIL_SUBJECT_DISABLED);
    model = Settings.update(
      model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      ctx,
    ).model;
    model = edit(model, {
      purpose: "document",
      language: "cs",
      patch: { subject: "Faktura {number} {typo}" },
    });
    model = edit(model, { purpose: "reminder", language: "en", patch: { body: "Due {dueOn}" } });
    const html = await renderText((send) => Settings.view(model, ctx, send));
    expect(html).toContain('for="kb-email-document-cs-subject"');
    expect(html).not.toMatch(EMAIL_SUBJECT_DISABLED);
    expect(html).toContain('id="kb-email-document-en-body"');
    expect(html).toContain("Faktura 2026-0042 {typo}");
    expect(html).toContain("Unknown placeholders: {typo}");
    const reminderRoute = { ...route, section: "reminders" as const };
    const reminderCtx = ctxFor({ route: reminderRoute, locale: "en", session: signedIn });
    const reminderModel = { ...model, route: reminderRoute };
    const reminderHtml = await renderText((send) =>
      Settings.view(reminderModel, reminderCtx, send),
    );
    expect(reminderHtml).toContain("Due 2026-12-15");

    const capturePatch = async (message: Settings.Message, pageCtx = ctx) => {
      let payload: unknown;
      await runCommand({
        commands: Settings.update(model, message, pageCtx).commands,
        fetch: async (request) => {
          payload = await request.json();
          return Response.json({}, { status: 500 });
        },
      });
      return payload;
    };
    expect(await capturePatch(Settings.Message.ClickedSaveDefaults())).toMatchObject({
      emailTexts: { document: { cs: { subject: "Faktura {number} {typo}" } } },
    });
    model = edit(model, {
      purpose: "reminder",
      language: "en",
      patch: { body: null, subject: null },
    });
    const payload = await capturePatch(Settings.Message.ClickedSaveReminders(), reminderCtx);
    expect(payload).toEqual(
      expect.objectContaining({
        emailTexts: { reminder: { en: { body: null, subject: null } } },
      }),
    );
  });

  test.each([
    {
      section: "documentDefaults",
      purpose: "document",
      save: Settings.Message.ClickedSaveDefaults,
    },
    {
      section: "reminders",
      purpose: "reminder",
      save: Settings.Message.ClickedSaveReminders,
    },
  ] as const)(
    "saves the local $purpose subject alongside refreshed email fields at the new revision",
    async ({ section, purpose, save }) => {
      const route: Settings.Route = { _tag: "Settings", ws: WS, section };
      const ctx = ctxFor({ route, locale: "en", session: signedIn });
      const numbering = ctxFor({ route: { ...route, section: "numbering" } });
      const loaded = Settings.update(
        Settings.init(route, ctx).model,
        Settings.Message.GotWorkspace({
          seq: 1,
          data: {
            ...sampleWorkspace,
            emailTexts: { [purpose]: { cs: { body: "Old body" }, en: { subject: "Old English" } } },
          },
        }),
        ctx,
      ).model;
      const edited = Settings.update(
        loaded,
        Settings.Message.EditedEmailText({
          purpose,
          language: "cs",
          patch: { subject: "Local Czech" },
        }),
        ctx,
      ).model;
      const switched = Settings.update(
        edited,
        Settings.Message.OpenedSection({ section: "numbering" }),
        numbering,
      ).model;
      const [item] = workspaceFixture(
        "numbering-series",
        Schema.NonEmptyArray(NumberingSeriesView),
      );
      const refreshing = Settings.update(
        switched,
        Settings.Message.SavedSeries({ item }),
        numbering,
      );
      const reopened = Settings.update(
        refreshing.model,
        Settings.Message.OpenedSection({ section }),
        ctx,
      ).model;
      const refreshed = Settings.update(
        reopened,
        Settings.Message.GotWorkspace({
          seq: 2,
          data: {
            ...sampleWorkspace,
            revision: 4,
            emailTexts: {
              [purpose]: { cs: { body: "Remote body" }, en: { subject: "Remote English" } },
            },
          },
        }),
        ctx,
      ).model;
      let outgoing: { revision: string | null; payload: unknown } | undefined;
      await runCommand({
        commands: Settings.update(refreshed, save(), ctx).commands,
        fetch: async (request) => {
          outgoing = { revision: request.headers.get("If-Match"), payload: await request.json() };
          return Response.json({}, { status: 500 });
        },
      });
      expect(outgoing).toMatchObject({
        revision: '"4"',
        payload: {
          emailTexts: {
            [purpose]: {
              cs: { subject: "Local Czech", body: "Remote body" },
              en: { subject: "Remote English" },
            },
          },
        },
      });
    },
  );

  test.each([
    {
      section: "documentDefaults",
      purpose: "document",
      language: "cs",
      text: "v příloze zasíláme fakturu 2026-0042.",
    },
    {
      section: "documentDefaults",
      purpose: "document",
      language: "en",
      text: "Please find attached your invoice 2026-0042.",
    },
    {
      section: "reminders",
      purpose: "reminder",
      language: "cs",
      text: "zatím jsme nezaznamenali úhradu faktury 2026-0042",
    },
    {
      section: "reminders",
      purpose: "reminder",
      language: "en",
      text: "We have not yet received payment for invoice 2026-0042",
    },
  ] as const)(
    "previews the default $language $purpose body for a subject-only edit",
    async ({ section, purpose, language, text }) => {
      const route: Settings.Route = { _tag: "Settings", ws: WS, section };
      const ctx = ctxFor({ route, locale: "en", session: signedIn });
      const initial = Settings.init(route, ctx).model;
      const loaded = Settings.update(
        initial,
        Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
        ctx,
      ).model;
      const edited = Settings.update(
        loaded,
        Settings.Message.EditedEmailText({
          purpose,
          language,
          patch: { subject: "Subject only sentinel", body: "" },
        }),
        ctx,
      ).model;
      const html = await renderText((send) => Settings.view(edited, ctx, send));
      expect(html).toContain("<p>Subject only sentinel</p>");
      expect(html).toContain(
        `<p class="whitespace-pre-wrap">${language === "cs" ? "Dobrý den," : "Hello,"}\n${text}`,
      );
    },
  );

  test("merges and resets email texts through the demo settings endpoint", () => {
    const path = `/api/v1/workspaces/${DEMO_WORKSPACE.id}/settings`;
    const settings = match(demoRoutes, "PATCH", path);
    if (settings === undefined) throw new Error("Missing demo workspace settings route.");
    const patch = (body: Schema.Json) =>
      settings.route.respond({
        method: "PATCH",
        path,
        params: settings.params,
        query: new URLSearchParams(),
        body,
      });

    expect(patch({ emailTexts: { document: false } })).toMatchObject({ status: 400 });
    patch({ emailTexts: { document: { cs: { subject: "Faktura {number}" } } } });
    patch({ emailTexts: { reminder: { en: { body: "Due {dueOn}" } } } });
    expect(patch({ emailTexts: { document: { cs: { subject: null } } } })).toMatchObject({
      emailTexts: {
        document: { cs: { subject: null } },
        reminder: { en: { body: "Due {dueOn}" } },
      },
    });
  });

  test("updates Document Defaults and Overdue Reminders offsets + auto-send PTD", () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "reminders" };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Settings.init(route, ctx);
    model = Settings.update(
      model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      ctx,
    ).model;
    model = Settings.update(
      model,
      Settings.Message.ChangedNewReminderOffset({ value: "14" }),
      ctx,
    ).model;
    model = Settings.update(model, Settings.Message.ClickedAddReminderOffset(), ctx).model;
    expect(model.remindersForm.offsetsDays).toEqual([3, 10, 14, 30]);

    model = Settings.update(
      model,
      Settings.Message.ClickedRemoveReminderOffset({ day: 10 }),
      ctx,
    ).model;
    expect(model.remindersForm.offsetsDays).toEqual([3, 14, 30]);

    model = Settings.update(
      model,
      Settings.Message.ToggledRemindersAutoSendPtd({ checked: false }),
      ctx,
    ).model;
    expect(model.remindersForm.paymentTaxDocumentAutoSend).toBe(false);
    const saved = Settings.update(model, Settings.Message.ClickedSaveReminders(), ctx);
    expect(saved.commands?.length).toBe(1);
  });

  test("toggles granular Read/Write scopes across all 12 ScopeAreas and reveals one-time kvb_ secret", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "apiKeys" };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Settings.init(route, ctx);
    model = Settings.update(model, Settings.Message.ClickedToggleCreateApiKey(), ctx).model;
    model = Settings.update(
      model,
      Settings.Message.ChangedApiKeyName({ value: "CI Bot" }),
      ctx,
    ).model;

    // Start from custom empty-ish by switching to read_write then toggling every single area
    model = Settings.update(
      model,
      Settings.Message.SelectedApiKeyPreset({ preset: "read_write" }),
      ctx,
    ).model;
    expect(model.apiKeysForm.selectedScopes.length).toBe(ALL_SCOPES.length);

    // Toggle every one of the 12 ScopeAreas: unchecking read clears write too
    expect(SCOPE_AREAS.length).toBe(12);
    for (const area of SCOPE_AREAS) {
      model = Settings.update(
        model,
        Settings.Message.ToggledApiKeyScope({ scope: `${area}:read` }),
        ctx,
      ).model;
      expect(model.apiKeysForm.selectedScopes).not.toContain(`${area}:read`);
      expect(model.apiKeysForm.selectedScopes).not.toContain(`${area}:write`);

      // Checking write automatically enables read as well
      model = Settings.update(
        model,
        Settings.Message.ToggledApiKeyScope({ scope: `${area}:write` }),
        ctx,
      ).model;
      expect(model.apiKeysForm.selectedScopes).toContain(`${area}:read`);
      expect(model.apiKeysForm.selectedScopes).toContain(`${area}:write`);
    }

    // Verify all 12 areas appear in the rendered scope matrix
    const matrixHtml = await renderText((send) => Settings.view(model, ctx, send));
    expect(matrixHtml).toContain('data-slot="scope-matrix"');
    expect(matrixHtml).toContain("Documents");
    expect(matrixHtml).toContain("Share links");
    expect(matrixHtml).toContain("Notifications");
    expect(matrixHtml).toContain("Webhooks");

    // Verify accountant role ceiling caps write scopes
    const accountantCtx = {
      ...ctx,
      workspace: { ...DEMO_WORKSPACE, role: "accountant" as const },
    };
    const capped = ViewModels.ScopePicker.rows(Settings.scopePickerFromModel(model, accountantCtx));
    expect(Arr.every(capped, (r) => !r.writeEnabled && r.readEnabled)).toBe(true);

    // One-time kvb_ secret reveal & dismissal
    const keyId = ApiKeyId.make("k9x4m2p8q1r7");
    const secret = ApiKeyToken.make("kvb_k9x4m2p8q1r7_9fK2mP7xQ4vL8nR1wT6yB3cH5jD0sA2eF4g");
    const createdKey: ApiKeyView = {
      id: keyId,
      name: "CI Bot",
      prefix: "kvb_k9x4m2p8q1r7",
      access: "read",
      scopes: [...READ_SCOPES],
      createdBy: { userId: UserId.make(DEMO_USER.id), name: DEMO_USER.name },
      createdAt: "2026-11-24T12:00:00.000Z",
      lastUsedAt: null,
      expiresAt: null,
    };
    const pending = Settings.update(
      model,
      Settings.Message.CreatedApiKey({ created: { key: createdKey, secret } }),
      ctx,
    );
    expect(pending.commands).toHaveLength(1);
    expect(pending.model.apiKeys).toEqual({ _tag: "Loading", seq: 2 });
    const existing: ApiKeyView = {
      ...createdKey,
      id: ApiKeyId.make("y7x4m2p8q1r7"),
      name: "Existing key",
      expiresAt: "2027-06-30T00:00:00Z",
    };
    const stale = Settings.update(
      pending.model,
      Settings.Message.GotApiKeys({ seq: 1, items: [existing] }),
      ctx,
    );
    expect(stale.model.apiKeys).toBe(pending.model.apiKeys);
    model = Settings.update(
      stale.model,
      Settings.Message.GotApiKeys({ seq: 2, items: [existing, createdKey] }),
      ctx,
    ).model;
    expect(model.apiKeys).toMatchObject({ data: [existing, createdKey] });
    model = Settings.update(
      model,
      Settings.Message.CreatedApiKey({ created: { key: createdKey, secret } }),
      ctx,
    ).model;
    expect(model.apiKeys).toMatchObject({ data: [createdKey, existing] });
    expect(model.apiKeysForm.createdSecret).toBe(secret);
    const keysHtml = await renderText((send) => Settings.view(model, ctx, send));
    expect(keysHtml).toContain(secret);
    expect(keysHtml).toContain('class="kb-num">30 Jun 2027<');
    expect(keysHtml).not.toContain("2027-06-30");
    expect(keysHtml).toContain(`data-testid="api-key-revoke-${keyId}"`);
    expect(keysHtml).toContain(`data-testid="api-key-revoke-${existing.id}"`);

    model = Settings.update(model, Settings.Message.ClickedDismissApiKeySecret(), ctx).model;
    expect(model.apiKeysForm.createdSecret).toBeNull();
  });

  test("renders Connected MCP Apps with scope matrix and revokes grants", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "connectedApps" };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Settings.init(route, ctx);
    const app: ConnectedAppView = {
      grantId: "grant-1",
      client: { id: "claude", name: "Claude Desktop", redirectHost: "claude.ai" },
      member: { userId: UserId.make(DEMO_USER.id), name: DEMO_USER.name },
      access: "custom",
      scopes: ["documents:read", "reports:read"],
      createdAt: "2026-11-01T10:00:00.000Z",
      lastUsedAt: "2026-11-24T10:00:00.000Z",
    };
    model = Settings.update(
      model,
      Settings.Message.GotConnectedApps({ seq: 1, items: [app] }),
      ctx,
    ).model;
    const html = await renderText((send) => Settings.view(model, ctx, send));
    expect(html).toContain("Claude Desktop");
    expect(html).toContain("claude.ai");
    expect(html).toContain('class="kb-num">24 Nov 2026<');
    expect(html).not.toContain("2026-11-24");
    expect(html).toContain('data-testid="connected-app-revoke-grant-1"');

    model = Settings.update(
      model,
      Settings.Message.ClickedAskRevokeApp({ grantId: "grant-1" }),
      ctx,
    ).model;
    const revoked = Settings.update(
      model,
      Settings.Message.RevokedApp({ grantId: "grant-1" }),
      ctx,
    );
    expect(revoked.model.connectedApps._tag).toBe("Loaded");
    if (revoked.model.connectedApps._tag !== "Loaded") throw new Error("Expected Loaded");
    expect(revoked.model.connectedApps.data).toHaveLength(0);
  });

  test("guards Danger Zone workspace closure until exact workspace name is typed", () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "dangerZone" };
    const ctx = ctxFor({ route, locale: "en" });
    let { model } = Settings.init(route, ctx);

    // Wrong name -> no command emitted
    model = Settings.update(
      model,
      Settings.Message.ChangedCloseConfirm({ value: "wrong" }),
      ctx,
    ).model;
    expect(
      Settings.update(model, Settings.Message.ClickedCloseWorkspace(), ctx).commands,
    ).toBeUndefined();

    // Exact workspace name -> command emitted
    model = Settings.update(
      model,
      Settings.Message.ChangedCloseConfirm({ value: DEMO_WORKSPACE.name }),
      ctx,
    ).model;
    const res = Settings.update(model, Settings.Message.ClickedCloseWorkspace(), ctx);
    expect(res.commands?.length).toBe(1);
    expect(res.model.dangerForm.closing).toBe(true);
  });

  test("renders Team members and invitations and submits a new invitation", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "team" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    let { model } = Settings.init(route, ctx);
    const initial = await renderText((send) => Settings.view(model, ctx, send));
    expect(initial).toContain(">Members<");
    model = Settings.update(
      model,
      Settings.Message.ChangedInviteEmail({ value: "ucetni@example.cz" }),
      ctx,
    ).model;
    model = Settings.update(
      model,
      Settings.Message.ChangedInviteRole({ role: "accountant" }),
      ctx,
    ).model;
    const sent = Settings.update(model, Settings.Message.ClickedSendInvite(), ctx);
    expect(sent.commands?.length).toBe(1);

    const members = workspaceFixture("members", Schema.Array(MemberView));
    const invitations = workspaceFixture("invitations", Schema.Array(InvitationView));
    model = Settings.update(
      model,
      Settings.Message.GotMembers({ seq: 1, items: members }),
      ctx,
    ).model;
    model = Settings.update(
      model,
      Settings.Message.GotInvitations({ seq: 1, items: invitations }),
      ctx,
    ).model;
    const html = await renderText((send) => Settings.view(model, ctx, send));
    expect(html).toContain("petr.dvorak@example.cz");
    expect(html).toContain("tomas.kral@example.cz");
    const removable = Arr.filter(
      members,
      (member) => member.role !== "owner" && member.userId !== DEMO_USER.id,
    );
    for (const member of removable) {
      expect(html).toContain(`data-testid="team-member-remove-${member.userId}"`);
    }
    for (const invitation of invitations) {
      expect(html).toContain(`data-testid="team-invitation-resend-${invitation.id}"`);
      expect(html).toContain(`data-testid="team-invitation-revoke-${invitation.id}"`);
    }
  });

  test("places settings form submit buttons inside CardActions footers in cs and en", async () => {
    const pos = (needle: string, haystack: string) =>
      Option.getOrElse(Str.indexOf(needle)(haystack), () => -1);
    const cases = [
      ["bankAccounts", "en", "Add bank account"],
      ["bankAccounts", "cs", "Přidat bankovní účet"],
      ["numbering", "en", "Add series"],
      ["numbering", "cs", "Přidat řadu"],
      ["team", "en", "Invite member"],
      ["team", "cs", "Pozvat člena"],
    ] as const;

    for (const [section, locale, label] of cases) {
      const route: Settings.Route = { _tag: "Settings", ws: WS, section };
      const ctx = ctxFor({ route, locale, session: signedIn });
      const { model } = Settings.init(route, ctx);
      const html = await renderText((send) => Settings.view(model, ctx, send));
      const formGridAt = pos('data-slot="form-grid"', html);
      const actionsAt = pos('data-slot="card-actions"', html);
      const buttonAt = pos(`>${label}</button>`, html);
      expect(formGridAt).toBeGreaterThan(-1);
      expect(actionsAt).toBeGreaterThan(formGridAt);
      expect(buttonAt).toBeGreaterThan(actionsAt);
    }

    // Edit-mode Cancel button sits inside CardActions alongside Save changes
    const bankRoute: Settings.Route = { _tag: "Settings", ws: WS, section: "bankAccounts" };
    const bankCtx = ctxFor({ route: bankRoute, locale: "en", session: signedIn });
    const bankId = BankAccountId.make("0193a000-0000-7000-8000-0000000000b1");
    let bankModel = Settings.init(bankRoute, bankCtx).model;
    bankModel = Settings.update(
      bankModel,
      Settings.Message.GotBankAccounts({
        seq: 1,
        items: [
          {
            id: bankId,
            name: "Main CZK",
            iban: "CZ6508000000192000145399",
            bic: "GIBACZPX",
            currency: CurrencyCode.make("CZK"),
            isDefault: true,
            revision: 1,
          },
        ],
      }),
      bankCtx,
    ).model;
    bankModel = Settings.update(
      bankModel,
      Settings.Message.ClickedEditBank({ id: bankId }),
      bankCtx,
    ).model;
    const bankEditHtml = await renderText((send) => Settings.view(bankModel, bankCtx, send));
    expect(pos('data-slot="card-actions"', bankEditHtml)).toBe(-1);
    expect(pos(">Cancel</button>", bankEditHtml)).toBe(-1);
    expect(pos(">Save changes</button>", bankEditHtml)).toBe(-1);
  });

  test("places inline field action buttons inside field-control in Business details and Reminders", async () => {
    const pos = (needle: string, haystack: string) =>
      Option.getOrElse(Str.indexOf(needle)(haystack), () => -1);
    for (const [section, inputId, buttonLabel] of [
      ["issuingEntity", 'id="kb-entity-ico"', ">Refresh from ARES</button>"],
      ["reminders", 'id="kb-reminders-new-offset"', ">Add day</button>"],
    ] as const) {
      const route: Settings.Route = { _tag: "Settings", ws: WS, section };
      const ctx = ctxFor({ route, locale: "en", session: signedIn });
      const initial = Settings.init(route, ctx).model;
      const model = Settings.update(
        initial,
        Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
        ctx,
      ).model;
      const html = await renderText((send) => Settings.view(model, ctx, send));
      const controlAt = pos('data-slot="field-control"', html);
      const inputAt = pos(inputId, html);
      const buttonAt = pos(buttonLabel, html);
      expect(controlAt).toBeGreaterThan(-1);
      expect(inputAt).toBeGreaterThan(controlAt);
      expect(buttonAt).toBeGreaterThan(inputAt);
    }
  });

  test("server-renders Settings and More routes cleanly via SSR", async () => {
    const s1 = await renderPath(`/w/${WS}/settings/branding`, { locale: "cs", session: signedIn });
    expect(s1.html).toContain("Vzhled");
    const s2 = await renderPath(`/w/${WS}/settings/api-keys`, { locale: "en", session: signedIn });
    expect(s2.html).toContain("API keys");
    const s3 = await renderPath(`/w/${WS}/more`, { locale: "cs", session: signedIn });
    expect(s3.html).toContain("Více");
  });

  test("autosave reload replaces stale local branding and workspace form drafts, and settle rereads pending", () => {
    const sampleBranding = {
      pdfTemplate: "classic" as const,
      accentColor: "#14532d",
      footerText: "Initial footer",
      theme: null,
      resolvedTheme: null,
      logo: null,
      stamp: null,
      signature: null,
      revision: 2,
    };
    const brandingRoute: Settings.Route = { _tag: "Settings", ws: WS, section: "branding" };
    const bCtx = ctxFor({ route: brandingRoute, locale: "en", session: signedIn });
    const bLoaded = Settings.update(
      Settings.init(brandingRoute, bCtx).model,
      Settings.Message.GotBranding({ seq: 1, data: sampleBranding }),
      bCtx,
    ).model;
    const bEdited = Settings.update(
      bLoaded,
      Settings.Message.ChangedFooterText({ value: "Stale local footer" }),
      bCtx,
    ).model;
    const bReloading = Settings.update(
      bEdited,
      Settings.Message.ClickedReloadSettingsAutosave({ form: "brandingForm" }),
      bCtx,
    );
    expect(bReloading.model.branding._tag).toBe("Refreshing");
    expect(bReloading.model.autosaveReloading).toBe("brandingForm");
    const bReloaded = Settings.update(
      bReloading.model,
      Settings.Message.GotBranding({
        seq: 2,
        data: { ...sampleBranding, footerText: "Fresh server footer" },
      }),
      bCtx,
    ).model;
    expect(bReloaded.brandingForm.footerText).toBe("Fresh server footer");
    expect(bReloaded.brandingForm.autosave.status._tag).toBe("Clean");
    expect(bReloaded.autosaveReloading).toBeNull();

    const defaultsRoute: Settings.Route = { _tag: "Settings", ws: WS, section: "documentDefaults" };
    const dCtx = ctxFor({ route: defaultsRoute, locale: "en", session: signedIn });
    const dLoaded = Settings.update(
      Settings.init(defaultsRoute, dCtx).model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      dCtx,
    ).model;
    const dEdited = Settings.update(
      dLoaded,
      Settings.Message.ChangedDefaultDueDays({ value: "99" }),
      dCtx,
    ).model;
    const dReloading = Settings.update(
      dEdited,
      Settings.Message.ClickedReloadSettingsAutosave({ form: "defaultsForm" }),
      dCtx,
    );
    const dReloaded = Settings.update(
      dReloading.model,
      Settings.Message.GotWorkspace({
        seq: 2,
        data: {
          ...sampleWorkspace,
          defaults: { ...sampleWorkspace.defaults, dueDays: 21 },
        },
      }),
      dCtx,
    ).model;
    expect(dReloaded.defaultsForm.dueDays).toBe("21");
    expect(dReloaded.defaultsForm.autosave.status._tag).toBe("Clean");
    expect(dReloaded.autosaveReloading).toBeNull();

    const wsConfirmed = Settings.update(
      dLoaded,
      Settings.Message.SettingsAutosaveConfirmedWorkspace({
        form: "defaultsForm",
        seq: 1,
        data: sampleWorkspace,
      }),
      dCtx,
    );
    expect(wsConfirmed.model.pendingSeq).toBe(dLoaded.pendingSeq + 1);
    expect(wsConfirmed.commands?.length ?? 0).toBeGreaterThan(0);

    const brConfirmed = Settings.update(
      bLoaded,
      Settings.Message.SettingsAutosaveConfirmedBranding({ seq: 1, data: sampleBranding }),
      bCtx,
    );
    expect(brConfirmed.model.pendingSeq).toBe(bLoaded.pendingSeq + 1);
    expect(brConfirmed.commands?.length ?? 0).toBeGreaterThan(0);

    const settled = Settings.update(
      dLoaded,
      Settings.Message.SettingsAutosaveSettled({
        form: "defaultsForm",
        seq: 1,
        outcome: { _tag: "Queued" },
      }),
      dCtx,
    );
    expect(settled.model.pendingSeq).toBe(dLoaded.pendingSeq + 1);
    expect(settled.commands?.length ?? 0).toBeGreaterThan(0);
  });

  test("autosaveEntityCommand sends issuing entity patch and handles success and failure", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "issuingEntity" };
    const ctx = ctxFor({ route, locale: "en", session: signedIn });
    const loaded = Settings.update(
      Settings.init(route, ctx).model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      ctx,
    ).model;

    // 1. Filled optional fields -> success
    const editedFilled = Settings.update(
      loaded,
      Settings.Message.ChangedEntityField({ field: "name", value: "Novák Design Updated" }),
      ctx,
    ).model;
    const dueFilled = Settings.update(
      editedFilled,
      Settings.Message.BlurredSettingsForm({ form: "entityForm" }),
      ctx,
    );
    expect(loaded.workspace._tag).toBe("Loaded");
    expect(dueFilled.model.entityForm.autosave.status._tag).toBe("Saving");
    expect(dueFilled.commands?.length).toBe(1);
    const okMsg = await runCommand({
      commands: dueFilled.commands,
      fetch: async () => Response.json(sampleWorkspace),
    });
    expect(okMsg._tag).toBe("SettingsAutosaveConfirmedWorkspace");

    const errMsg = await runCommand({
      commands: dueFilled.commands,
      fetch: async () => Response.json({ code: "internal", message: "boom" }, { status: 500 }),
    });
    expect(errMsg._tag).toBe("SettingsAutosaveSettled");

    // 2. Blank optional fields -> exercises `|| null` and `|| "CZ"` fallbacks
    const blankFields: Array<
      "ico" | "dic" | "legalForm" | "registerEntry" | "country" | "email" | "phone" | "web"
    > = ["ico", "dic", "legalForm", "registerEntry", "country", "email", "phone", "web"];
    let blankModel = loaded;
    for (const field of blankFields) {
      blankModel = Settings.update(
        blankModel,
        Settings.Message.ChangedEntityField({ field, value: "" }),
        ctx,
      ).model;
    }
    const dueBlank = Settings.update(
      blankModel,
      Settings.Message.BlurredSettingsForm({ form: "entityForm" }),
      ctx,
    );
    expect(dueBlank.commands?.length).toBe(1);
    const okBlank = await runCommand({
      commands: dueBlank.commands,
      fetch: async () => Response.json(sampleWorkspace),
    });
    expect(okBlank._tag).toBe("SettingsAutosaveConfirmedWorkspace");
  });

  test("viewBranding gates controls on initial branding read and preserves non-default fields on edit", async () => {
    const brandingRoute = { _tag: "Settings" as const, ws: WS, section: "branding" as const };
    const ctx = ctxFor({ route: brandingRoute, locale: "en", session: signedIn });
    const init = Settings.init(brandingRoute, ctx);
    const loadingHtml = await renderText((send) => Settings.view(init.model, ctx, send));
    expect(loadingHtml).not.toContain('data-template-option="modern_minimal"');

    const loaded = Settings.update(
      init.model,
      Settings.Message.GotBranding({
        seq: 1,
        data: {
          pdfTemplate: "classic",
          accentColor: "#2563EB",
          footerText: "Existing legal footer",
          logo: null,
          stamp: null,
          theme: { _tag: "Preset", id: "ocean" },
          resolvedTheme: null,
          revision: 2,
        },
      }),
      ctx,
    ).model;
    const edited = Settings.update(
      loaded,
      Settings.Message.SelectedPdfTemplate({ template: "modern_minimal" }),
      ctx,
    );
    const seq = edited.model.brandingForm.autosave.seq;
    const due = Settings.update(
      edited.model,
      Settings.Message.SettingsAutosaveDue({ form: "brandingForm", seq }),
      ctx,
    );
    expect(due.model.brandingForm.autosave.status._tag).toBe("Saving");
    let bodyText = "";
    await runCommand({
      commands: due.commands,
      fetch: async (request) => {
        bodyText = await request.clone().text();
        return Response.json({
          pdfTemplate: "modern_minimal",
          accentColor: "#2563EB",
          footerText: "Existing legal footer",
          logo: null,
          stamp: null,
          theme: { _tag: "Preset", id: "ocean" },
          resolvedTheme: null,
          revision: 3,
        });
      },
    });
    expect(bodyText).toContain('"pdfTemplate":"modern_minimal"');
    expect(bodyText).toContain('"accentColor":"#2563EB"');
    expect(bodyText).toContain('"footerText":"Existing legal footer"');
  });

  test("numbering series edit autosaves valid patterns, holds invalid patterns, and keeps create explicit", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "numbering" };
    const ctx = ctxFor({ route, locale: "en" });
    const seriesId = NumberingSeriesId.make("0193a000-0000-7000-8000-000000000301");
    let { model } = Settings.init(route, ctx);
    model = Settings.update(
      model,
      Settings.Message.GotSeries({
        seq: 1,
        items: [
          {
            id: seriesId,
            kind: "invoice",
            name: "Main",
            pattern: "YYYY-NNNN",
            isDefault: true,
            nextCounter: 1,
            nextNumber: "2026-0001",
            periodKey: "2026",
          },
        ],
      }),
      ctx,
    ).model;

    // Create mode keeps explicit Add button and does not autosave.
    const createHtml = await renderText((send) => Settings.view(model, ctx, send));
    expect(createHtml).toContain("Add series");
    const createEdit = Settings.update(
      model,
      Settings.Message.ChangedSeriesField({ field: "name", value: "New" }),
      ctx,
    );
    expect(createEdit.model.numberingForm.autosave.status._tag).toBe("Clean");
    expect(createEdit.commands ?? []).toHaveLength(0);

    // Edit mode hides Save/Cancel and autosaves valid patterns.
    model = Settings.update(model, Settings.Message.ClickedEditSeries({ id: seriesId }), ctx).model;
    const editHtml = await renderText((send) => Settings.view(model, ctx, send));
    expect(editHtml).not.toContain("Save changes");
    expect(editHtml).not.toContain('data-slot="card-actions"');

    // Invalid pattern holds in ValidationError.
    const invalid = Settings.update(
      model,
      Settings.Message.ChangedSeriesField({ field: "pattern", value: "BAD-YYYY" }),
      ctx,
    );
    const invalidBlur = Settings.update(
      invalid.model,
      Settings.Message.BlurredSettingsForm({ form: "numberingForm" }),
      ctx,
    );
    expect(invalidBlur.model.numberingForm.autosave.status._tag).toBe("ValidationError");
    expect(invalidBlur.commands ?? []).toHaveLength(0);

    // Valid pattern flushes on blur and confirms in place.
    const valid = Settings.update(
      invalidBlur.model,
      Settings.Message.ChangedSeriesField({ field: "pattern", value: "INV-YYYY-NNNN" }),
      ctx,
    );
    const flushed = Settings.update(
      valid.model,
      Settings.Message.BlurredSettingsForm({ form: "numberingForm" }),
      ctx,
    );
    expect(flushed.model.numberingForm.autosave.status._tag).toBe("Saving");
    const okMsg = await runCommand({
      commands: flushed.commands,
      fetch: async () =>
        Response.json({
          id: seriesId,
          kind: "invoice",
          name: "Main",
          pattern: "INV-YYYY-NNNN",
          isDefault: true,
          nextCounter: 1,
          nextNumber: "INV-2026-0001",
          periodKey: "2026",
        }),
    });
    expect(okMsg._tag).toBe("SettingsAutosaveConfirmedSeries");

    const confirmed = Settings.update(flushed.model, okMsg, ctx);
    expect(confirmed.model.numberingForm.autosave.status._tag).toBe("Saved");
    expect(confirmed.model.numberingForm.editingId).toBe(seriesId);
    expect(Remote.dataOf(confirmed.model.series)?.[0]?.pattern).toBe("INV-YYYY-NNNN");

    const reloaded = Settings.update(
      Settings.update(
        confirmed.model,
        Settings.Message.ClickedReloadSettingsAutosave({ form: "numberingForm" }),
        ctx,
      ).model,
      Settings.Message.GotSeries({
        seq: 3,
        items: [
          {
            id: seriesId,
            kind: "invoice",
            name: "Reloaded",
            pattern: "REL-YYYY-NNNN",
            isDefault: true,
            nextCounter: 5,
            nextNumber: "2026-0005",
            periodKey: "2026",
          },
        ],
      }),
      ctx,
    ).model;
    expect(reloaded.numberingForm.name).toBe("Reloaded");
    expect(reloaded.autosaveReloading).toBeNull();
  });

  test("taxRegime and bankAccount autosave commands send If-Match and settle on ok/error", async () => {
    const taxRoute: Settings.Route = { _tag: "Settings", ws: WS, section: "taxRegime" };
    const taxCtx = ctxFor({ route: taxRoute, locale: "en" });
    let taxModel = Settings.update(
      Settings.init(taxRoute, taxCtx).model,
      Settings.Message.GotWorkspace({ seq: 1, data: sampleWorkspace }),
      taxCtx,
    ).model;
    taxModel = Settings.update(
      taxModel,
      Settings.Message.ChangedTaxRegime({ regime: "non_vat_payer" }),
      taxCtx,
    ).model;
    const taxDue = Settings.update(
      taxModel,
      Settings.Message.SettingsAutosaveDue({
        form: "taxForm",
        seq: taxModel.taxForm.autosave.seq,
      }),
      taxCtx,
    );
    const taxOk = await runCommand({
      commands: taxDue.commands,
      fetch: async () =>
        Response.json({ ...sampleWorkspace, revision: 6, taxRegime: "non_vat_payer" }),
    });
    expect(taxOk._tag).toBe("SettingsAutosaveConfirmedWorkspace");
    const taxErr = await runCommand({
      commands: taxDue.commands,
      fetch: async () => Response.json({ message: "stale" }, { status: 412 }),
    });
    expect(taxErr._tag).toBe("SettingsAutosaveSettled");

    const bankRoute: Settings.Route = { _tag: "Settings", ws: WS, section: "bankAccounts" };
    const bankCtx = ctxFor({ route: bankRoute, locale: "en" });
    const accId = BankAccountId.make("0193a000-0000-7000-8000-000000000209");
    let bankModel = Settings.update(
      Settings.init(bankRoute, bankCtx).model,
      Settings.Message.GotBankAccounts({
        seq: 1,
        items: [
          {
            id: accId,
            name: "Fio",
            iban: "CZ6508000000192000145399",
            bic: "GIBACZPX",
            currency: CurrencyCode.make("CZK"),
            isDefault: true,
            revision: 4,
          },
        ],
      }),
      bankCtx,
    ).model;
    bankModel = Settings.update(
      bankModel,
      Settings.Message.ClickedEditBank({ id: accId }),
      bankCtx,
    ).model;
    bankModel = Settings.update(
      bankModel,
      Settings.Message.ChangedBankField({ field: "name", value: "Fio 2" }),
      bankCtx,
    ).model;
    const bankDue = Settings.update(
      bankModel,
      Settings.Message.BlurredSettingsForm({ form: "bankForm" }),
      bankCtx,
    );
    let ifMatch = "";
    const bankOk = await runCommand({
      commands: bankDue.commands,
      fetch: (req) => {
        ifMatch = req.headers.get("if-match") ?? "";
        return Promise.resolve(
          Response.json({
            id: accId,
            name: "Fio 2",
            iban: "CZ6508000000192000145399",
            bic: "GIBACZPX",
            currency: "CZK",
            isDefault: true,
            revision: 5,
          }),
        );
      },
    });
    expect(ifMatch).toBe('"4"');
    expect(bankOk._tag).toBe("SettingsAutosaveConfirmedBank");

    // Returning to Create mode preserves monotonic seq and unlocks Create.
    const backToCreate = Settings.update(bankModel, Settings.Message.ClickedNewBank(), bankCtx);
    expect(backToCreate.model.bankForm.editingId).toBeNull();
    expect(backToCreate.model.bankForm.autosave.seq).toBeGreaterThan(0);

    // Cross-section refreshAfterMutation refreshes cached workspace on bank confirm.
    const withCachedWs: Settings.Model = {
      ...bankModel,
      workspace: { _tag: "Loaded", seq: 1, data: sampleWorkspace },
    };
    const afterBankConfirm = Settings.update(withCachedWs, bankOk, bankCtx);
    expect(afterBankConfirm.model.workspace._tag).toBe("Refreshing");
    expect(afterBankConfirm.commands?.length).toBe(1);

    // Tax regime renders a skeleton during initial workspace load.
    const loadingTax = Settings.init(taxRoute, taxCtx).model;
    const loadingTaxHtml = await renderText((send) => Settings.view(loadingTax, taxCtx, send));
    expect(loadingTaxHtml).not.toContain("kb-tax-regime-select");
    expect(loadingTaxHtml).not.toContain("kb-tax-effective");
  });

  test("renders sign-in re-auth action on Danger Zone banner when reauthentication_required occurs", async () => {
    const route: Settings.Route = { _tag: "Settings", ws: WS, section: "dangerZone" };
    const ctx = ctxFor({ route, locale: "en" });
    const base = Settings.init(route, ctx).model;
    const failed = Settings.update(
      base,
      Settings.Message.FailedAction({
        failure: failureFromUnknown(Unauthorized.make({ reason: "reauthentication_required" })),
      }),
      ctx,
    ).model;
    const html = await renderText((send) => Settings.view(failed, ctx, send));
    expect(html).toContain("For your security, please sign in again.");
    expect(html).toContain(`href="/sign-in?returnTo=%2Fw%2F${WS}%2Fsettings%2Fdanger-zone"`);
  });
});
