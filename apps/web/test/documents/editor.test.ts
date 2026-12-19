import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import {
  CurrencyCode,
  DocumentInput,
  type DocumentView,
  IsoDate,
  LineView,
  StatutoryNote,
  TemplateId,
} from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import { Api, ViewModels } from "@kvitbit/ui-port";
import type {
  Intent,
  LocalChange,
  LocalStoreService,
  LookupKind,
  LookupRequest,
  LookupValue,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type { ReviewAction } from "../../src/app/edit-review";
import type { PendingEdit } from "../../src/app/pending";
import * as Editor from "../../src/page/documents/editor";
import { ContactOptionData, TemplateViewData } from "../../src/page/documents/shared";
import { ctxFor, DEMO_USER, DEMO_WORKSPACE, renderPath, WS } from "../support";
import { testLocalStore, testRunApi } from "../support/local-store";
import {
  commandEffect,
  DOC_ID,
  jsonDocument,
  queuedIntent,
  queuingStore,
  type RecordedWrite,
  runCommand,
  sampleProforma,
  sessionWithRole,
} from "./fixtures";

const lineInputPatterns = [
  /<input[^>]*id="line-desc-[^"]+"[^>]*aria-label="Description"/,
  /<input[^>]*id="line-qty-[^"]+"[^>]*aria-label="Qty"/,
  /<input[^>]*id="line-unit-[^"]+"[^>]*aria-label="Unit"/,
  /<input[^>]*id="line-price-[^"]+"[^>]*aria-label="Unit price"/,
];
const requestKeyPattern = /^[0-9a-f-]{36}$/;
const createDraftPathPattern = /^POST .*\/documents$/;
const disabledIssueButtonPattern = /<button[^>]*disabled[^>]*>Issue document<\/button>/;

const sampleContact = Effect.runSync(
  Schema.decodeEffect(ContactOptionData)({
    id: "0193a000-0000-7000-8000-000000000201",
    roles: ["customer"],
    name: "Alza.cz a.s.",
    ico: "27082440",
    dic: "CZ27082440",
    legalForm: "a.s.",
    address: { street: "Jankovcova 53", city: "Praha 7", postalCode: "170 00", country: "CZ" },
    billingEmails: ["fakturace@alza.example.cz"],
    phone: null,
    note: null,
    defaults: { dueDays: 21, currency: "EUR", language: "en", paymentMethod: "bank_transfer" },
    archived: false,
    revision: 1,
  }),
);

const pendingDraftId = "0193a000-0000-7000-8000-000000000611";
const pendingDraftInput = Effect.runSync(
  Schema.decodeEffect(DocumentInput)({
    kind: "invoice",
    contact: sampleContact.id,
    lines: [{ description: "Saved offline draft" }],
  }),
);
const pendingDraftPayload = Effect.runSync(
  Schema.encodeEffect(Schema.toCodecJson(DocumentInput))(pendingDraftInput),
);

const disabledEditor = /<fieldset[^>]*disabled/;

const deniedTemplateLookup: LocalStoreService["lookup"] = <K extends LookupKind>(
  request: LookupRequest<K>,
) =>
  request.kind === "templates"
    ? Effect.fail(Api.toUiError(new Error("template access denied")))
    : lookupEmpty(request);

function lookupEmpty<K extends LookupKind>(
  request: LookupRequest<K>,
): Effect.Effect<LookupValue<K>, Api.UiError>;
function lookupEmpty(request: LookupRequest): Effect.Effect<unknown, Api.UiError> {
  return request.kind === "workspace"
    ? Effect.fail(Api.toUiError(new Error("workspace lookup unused")))
    : Effect.succeed([]);
}

const newInvoiceRoute: Editor.Route = { _tag: "DocumentNew", ws: WS, kind: "invoice" };
const editRoute: Editor.Route = { _tag: "DocumentEdit", ws: WS, id: DOC_ID };
const savedLine = (description: string) =>
  Effect.runSync(
    Schema.decodeEffect(Schema.toCodecJson(LineView))({
      id: "0193a000-0000-7000-8000-000000000651",
      item: null,
      description,
      quantity: "1",
      unit: "ks",
      unitPrice: "12000",
      treatment: "standard",
      ratePercent: "21",
      amount: "12000",
      deducts: null,
    }),
  );
const draft: DocumentView = {
  ...sampleProforma,
  kind: "invoice",
  number: null,
  status: "draft",
  lines: [savedLine("Saved line")],
};

/** `draft` as confirmed at `revision`, its line described as `description`. */
const draftAt = (revision: number, description: string): DocumentView => ({
  ...draft,
  revision,
  lines: [savedLine(description)],
});

const preparedEditor = (
  doc: DocumentView | null,
  ctx = ctxFor({ route: doc === null ? newInvoiceRoute : editRoute }),
  existingPending: ReadonlyArray<PendingEdit> = [],
) => {
  const route = doc === null ? newInvoiceRoute : editRoute;
  const update = (current: Editor.Model, message: Editor.Message) =>
    Editor.update(current, message, ctx);
  const initial = Editor.init(route, ctx).model;
  const sourced =
    doc === null
      ? initial
      : update(
          initial,
          Editor.Message.LoadedSourceDocument({
            seq: 1,
            data: { doc, pending: existingPending },
          }),
        ).model;
  const loaded = update(
    sourced,
    Editor.Message.LoadedLookups({
      seq: 1,
      data: {
        workspace: null,
        contacts: [sampleContact],
        priceList: [],
        series: [],
        bankAccounts: [],
        templates: [],
      },
    }),
  );
  const model =
    doc === null
      ? update(loaded.model, Editor.Message.SelectedContact({ contactId: sampleContact.id })).model
      : loaded.model;
  const describeLine = (current: Editor.Model, value: string) =>
    update(
      current,
      Editor.Message.UpdatedLineField({
        key: current.lines[0]?.key ?? "l1",
        field: "description",
        value,
      }),
    );
  return { update, model, describeLine, ctx };
};

const renderEditor = (model: Editor.Model, ctx: ReturnType<typeof ctxFor>) => {
  const send = createSend<Editor.Message>(Symbol("EditorTest"));
  const component = Html.component({
    name: "EditorTest",
    model: Editor.Model,
    message: Editor.Message,
  }).make({
    init: () => model,
    update: ($) => $.model,
    view: (h, current) => renderActions(h, Editor.view(current, ctx, send)),
  });
  return Effect.runPromise(HtmlServer.renderToHtml(component, {}));
};

describe("DocumentEditor page (Screen 10)", () => {
  test("init loads lookups and starts with one line", () => {
    const ctxCs = ctxFor({ route: newInvoiceRoute, locale: "cs" });
    const ctxEn = ctxFor({ route: newInvoiceRoute, locale: "en" });
    const res = Editor.init(newInvoiceRoute, ctxCs);
    expect(res.model.lookups._tag).toBe("Loading");
    expect(res.model.lines.length).toBe(1);
    expect(Editor.title(res.model, ctxCs)).toBe("Nová faktura");
    expect(Editor.title(res.model, ctxEn)).toBe("New invoice");
  });

  test("cached drafts load before synchronized lookups and keep edits when lookups arrive", async () => {
    const ctx = ctxFor({ route: editRoute, locale: "en" });
    const started = Editor.init(editRoute, ctx);
    let onlineCalls = 0;
    const reply = await runCommand({
      commands: started.commands,
      store: {
        get: () => Effect.succeed({ value: draft, source: "cache" as const, pending: [] }),
        online: () => {
          onlineCalls += 1;
          return Effect.never;
        },
      },
    });
    expect(reply._tag).toBe("LoadedSourceDocument");
    expect(onlineCalls).toBe(0);

    const loaded = Editor.update(started.model, reply, ctx);
    expect(loaded.model.savedDoc).toEqual(draft);
    expect(loaded.model.lines[0]?.description).toBe("Saved line");
    expect((await renderEditor(loaded.model, ctx)).html).toContain("Saved line");

    const edited = Editor.update(
      loaded.model,
      Editor.Message.ChangedNote({ value: "Unsaved note" }),
      ctx,
    );
    const refreshed = Editor.update(
      edited.model,
      Editor.Message.LoadedSyncedLookups({
        seq: 1,
        data: { workspace: null, series: [], bankAccounts: [], templates: [] },
      }),
      ctx,
    );
    expect(refreshed.model.noteOverride).toBe("Unsaved note");
    expect(refreshed.model.lines[0]?.description).toBe("Saved line");
  });

  test("local lookup refreshes keep current editor input", () => {
    const ctx = ctxFor({ route: editRoute, locale: "en" });
    const { update, model } = preparedEditor(draft, ctx);
    const edited = update(model, Editor.Message.ChangedNote({ value: "Unsaved note" }));
    const refreshed = update(
      edited.model,
      Editor.Message.LoadedLookups({
        seq: 2,
        data: {
          workspace: null,
          contacts: [sampleContact],
          priceList: [],
          series: [],
          bankAccounts: [],
          templates: [],
        },
      }),
    );
    expect(refreshed.model.noteOverride).toBe("Unsaved note");
    expect(refreshed.model.lines[0]?.description).toBe("Saved line");
  });

  test("committed cache notices refresh lookups when the changed collection is unspecified", async () => {
    const ctx = ctxFor({ route: newInvoiceRoute, locale: "en" });
    const workspace = ctx.workspace;
    if (workspace === null) throw new Error("Expected a workspace");
    const change: LocalChange = {
      _tag: "Cache",
      scope: { _tag: "Workspace", userId: "user-1", workspaceId: workspace.id },
      collections: [],
    };
    const model = Editor.init(newInvoiceRoute, ctx).model;
    const subscriptions = Editor.cacheSubscriptions(ctx, model);
    const local = Option.getOrUndefined(
      Arr.findFirst(subscriptions, (subscription) => subscription.name === "editor-local-lookups"),
    );
    const synced = Option.getOrUndefined(
      Arr.findFirst(subscriptions, (subscription) => subscription.name === "editor-synced-lookups"),
    );
    if (local === undefined || synced === undefined) throw new Error("Expected lookup watchers");
    const localMessages = await Effect.runPromise(
      local.stream.pipe(
        Stream.runCollect,
        Effect.provide(testLocalStore({ changes: Stream.make(change) })),
      ),
    );
    const syncedMessages = await Effect.runPromise(
      synced.stream.pipe(
        Stream.runCollect,
        Effect.provide(testLocalStore({ changes: Stream.make(change) })),
      ),
    );
    expect(Arr.map(localMessages, (message) => message._tag)).toEqual(["LocalLookupsChanged"]);
    expect(Arr.map(syncedMessages, (message) => message._tag)).toEqual(["SyncedLookupsChanged"]);
  });

  test("a denied template lookup keeps independent billing lookups available", async () => {
    const ctx = ctxFor({ route: newInvoiceRoute, locale: "en" });
    const started = Editor.init(newInvoiceRoute, ctx);
    const local = Editor.update(
      started.model,
      Editor.Message.LoadedLookups({
        seq: 1,
        data: {
          workspace: null,
          contacts: [sampleContact],
          priceList: [],
          series: [],
          bankAccounts: [],
          templates: [],
        },
      }),
      ctx,
    );
    const syncedCommand = Option.getOrUndefined(
      Arr.findFirst(
        local.commands ?? [],
        (command) => command.groupKey === '{"name":"LoadEditorSyncedLookups"}',
      ),
    );
    if (syncedCommand === undefined) throw new Error("Expected a synced lookup read");
    const loaded = Editor.update(
      local.model,
      await runCommand({ commands: [syncedCommand], store: { lookup: deniedTemplateLookup } }),
      ctx,
    );
    expect(loaded.model.syncedLookups).toMatchObject({
      _tag: "Loaded",
      data: { series: [], bankAccounts: [], templates: [], templatesUnavailable: true },
    });
    const html = (await renderEditor(loaded.model, ctx)).html;
    expect(html).toContain("Templates are unavailable in this mode.");
  });

  test("line items add, update, move, and remove cleanly", () => {
    const ctx = ctxFor({ route: newInvoiceRoute });
    const { model } = Editor.init(newInvoiceRoute, ctx);
    const s1 = Editor.update(
      model,
      Editor.Message.UpdatedLineField({ key: "l1", field: "description", value: "First" }),
      ctx,
    );
    const s2 = Editor.update(s1.model, Editor.Message.AddedLine(), ctx);
    expect(s2.model.lines.length).toBe(2);
    const s3 = Editor.update(
      s2.model,
      Editor.Message.UpdatedLineField({ key: "l2", field: "description", value: "Second" }),
      ctx,
    );
    const moved = Editor.update(
      s3.model,
      Editor.Message.MovedLine({ key: "l2", direction: "up" }),
      ctx,
    );
    expect(moved.model.lines[0]?.description).toBe("Second");
    expect(moved.model.lines[1]?.description).toBe("First");

    const removed = Editor.update(moved.model, Editor.Message.RemovedLine({ key: "l2" }), ctx);
    expect(removed.model.lines.length).toBe(1);
    expect(removed.model.lines[0]?.key).toBe("l1");
  });

  test("ARES quick-add selects returned contact and stale lookup seq is dropped", () => {
    const ctx = ctxFor({ route: newInvoiceRoute });
    const { model } = Editor.init(newInvoiceRoute, ctx);
    const stale = Editor.update(
      model,
      Editor.Message.LoadedLookups({
        seq: 999,
        data: {
          workspace: null,
          contacts: [sampleContact],
          priceList: [],
          series: [],
          bankAccounts: [],
          templates: [],
        },
      }),
      ctx,
    );
    expect(stale.model.lookups._tag).toBe("Loading");

    const loaded = Editor.update(
      stale.model,
      Editor.Message.LoadedLookups({
        seq: 1,
        data: {
          workspace: null,
          contacts: [],
          priceList: [],
          series: [],
          bankAccounts: [],
          templates: [],
        },
      }),
      ctx,
    );
    const toggled = Editor.update(loaded.model, Editor.Message.ToggledAres(), ctx);
    expect(toggled.model.aresOpen).toBe(true);
    const added = Editor.update(
      toggled.model,
      Editor.Message.AresSucceeded({ contact: sampleContact }),
      ctx,
    );
    expect(added.model.contactId).toBe(sampleContact.id);
    expect(added.model.aresOpen).toBe(false);
    expect(added.outMessage?._tag).toBe("Toast");
  });

  test("offers explicit draft saving and opens an already saved draft without another write", async () => {
    const ctx = ctxFor({ route: newInvoiceRoute, locale: "en" });
    const { model, update } = preparedEditor(null, ctx);
    const { html } = await renderEditor(model, ctx);
    expect(html).toContain(">Save draft<");
    expect(html).toContain(">Issue document<");
    const saved = update(
      { ...model, savedDoc: draft, dirty: false },
      Editor.Message.ClickedSaveDraft(),
    );
    expect(saved.commands).toBeUndefined();
    expect(saved.outMessage?._tag).toBe("Navigate");
  });

  test("validation rejects missing contact before submitting", () => {
    const ctx = ctxFor({ route: newInvoiceRoute, locale: "en" });
    const { model } = Editor.init(newInvoiceRoute, ctx);
    const res = Editor.update(model, Editor.Message.ClickedSaveDraft(), ctx);
    expect(res.model.submitError).toContain("customer");
    expect(res.commands).toBeUndefined();
  });

  test("VAT/FX calculation engine matches standard 21% and EUR->CZK conversion", () => {
    const calc = ViewModels.calculate({
      lines: [
        {
          quantity: BigDecimal.fromBigInt(2n),
          unitPrice: BigDecimal.fromBigInt(1000n),
          treatment: "standard",
        },
      ],
      currency: CurrencyCode.make("EUR"),
      taxPoint: IsoDate.make("2026-11-24"),
      pricesIncludeVat: false,
      fx: { rate: BigDecimal.fromBigInt(25n), quantity: 1 },
      paymentRounding: "none",
      direction: "outgoing",
      taxRegime: "vat_payer",
      kind: "invoice",
    });
    expect(Result.isSuccess(calc)).toBe(true);
    if (Result.isFailure(calc)) throw new Error("Expected invoice totals");
    expect(calc.success.breakdown.net.amount.pipe(BigDecimal.format)).toBe("2000");
    expect(calc.success.breakdown.vat.amount.pipe(BigDecimal.format)).toBe("420");
    expect(calc.success.breakdown.gross.amount.pipe(BigDecimal.format)).toBe("2420");
    expect(calc.success.breakdown.vatCzk).not.toBeNull();
    if (calc.success.breakdown.vatCzk === null) throw new Error("Expected VAT in CZK");
    expect(calc.success.breakdown.vatCzk.amount.pipe(BigDecimal.format)).toBe("10500");
  });

  test("issues edited draft content at the revision returned by PATCH and replays only issue after a lost reply", async () => {
    const { update, model, describeLine } = preparedEditor(draft);
    expect(model.lines[0]?.description).toBe("Saved line");
    expect(model.lines[0]?.unitPrice).toBe("12000");
    const edited = describeLine(model, "Change before Issue");
    const requests: Array<{
      path: string;
      method: string;
      revision: string | null;
      key: string | null;
      body: unknown;
    }> = [];
    let issues = 0;
    const fetch = async (request: Request) => {
      requests.push({
        path: new URL(request.url).pathname,
        method: request.method,
        revision: request.headers.get("if-match"),
        key: request.headers.get("idempotency-key"),
        body: await request.json(),
      });
      if (request.method === "PATCH") return jsonDocument({ ...draft, revision: 11 });
      if (++issues === 1) throw new TypeError("lost issue reply");
      return jsonDocument({ ...draft, revision: 12, status: "issued" });
    };

    const save = update(edited.model, Editor.Message.ClickedIssue());
    expect(
      update(save.model, Editor.Message.AutosaveDue({ seq: save.model.previewSeq })).commands,
    ).toBeUndefined();
    const mint = update(save.model, await runCommand({ commands: save.commands, fetch }));
    const issue = update(mint.model, await runCommand({ commands: mint.commands }));
    const failed = update(issue.model, await runCommand({ commands: issue.commands, fetch }));
    const retry = update(failed.model, Editor.Message.ClickedIssue());
    const done = update(retry.model, await runCommand({ commands: retry.commands, fetch }));

    expect(Arr.map(requests, ({ method, revision }) => [method, revision])).toEqual([
      ["PATCH", '"3"'],
      ["POST", '"11"'],
      ["POST", '"11"'],
    ]);
    expect(requests[0]?.body).toEqual({
      lines: [
        {
          description: "Change before Issue",
          quantity: "1",
          unit: "ks",
          unitPrice: "12000",
          vat: "standard",
        },
      ],
    });
    expect(requests[1]?.path).toEndWith(`/${DOC_ID}/issue`);
    expect(requests[1]?.key).toMatch(requestKeyPattern);
    expect(requests[2]).toEqual(requests[1]);
    expect(done.model.savedDoc?.status).toBe("issued");
    expect(done.outMessage?._tag).toBe("Navigate");
  });

  test("reopening a draft shows its stored variable symbol without a blank-field hint", async () => {
    const { update, model, ctx } = preparedEditor(
      { ...draft, variableSymbol: "2026001" },
      ctxFor({ route: editRoute, locale: "en" }),
    );
    expect(model.variableSymbol).toBe("2026001");
    const rendered = await renderEditor(model, ctx);
    expect(rendered.html).toContain('value="2026001"');
    expect(rendered.html).not.toContain("keeps the stored value");
    const saving = update(model, Editor.Message.AutosaveDue({ seq: model.previewSeq }));
    expect(saving.commands).toBeUndefined();
  });

  test("keeps the persisted symbol visible and blocks autosave and issue after it is cleared", async () => {
    const { update, model, ctx } = preparedEditor(
      draft,
      ctxFor({ route: editRoute, locale: "en" }),
    );
    const requests: Array<{ method: string; revision: string | null; body: unknown }> = [];
    const fetch = async (request: Request) => {
      requests.push({
        method: request.method,
        revision: request.headers.get("if-match"),
        body: await request.json(),
      });
      return jsonDocument({ ...draft, revision: 3 + requests.length });
    };
    const edited = update(model, Editor.Message.ChangedVariableSymbol({ value: "777" }));
    const saving = update(
      edited.model,
      Editor.Message.AutosaveDue({ seq: edited.model.previewSeq }),
    );
    const saved = update(saving.model, await runCommand({ commands: saving.commands, fetch }));
    expect(requests).toEqual([
      { method: "PATCH", revision: '"3"', body: { variableSymbol: "777" } },
    ]);

    const cleared = update(saved.model, Editor.Message.ChangedVariableSymbol({ value: "" }));
    expect(
      update(cleared.model, Editor.Message.AutosaveDue({ seq: cleared.model.previewSeq })).commands,
    ).toBeUndefined();
    expect(update(cleared.model, Editor.Message.ClickedIssue()).commands).toBeUndefined();
    const rendered = await renderEditor(cleared.model, ctx);
    expect(rendered.html).toContain("777");
    expect(rendered.html).toMatch(disabledIssueButtonPattern);

    const replaced = update(cleared.model, Editor.Message.ChangedVariableSymbol({ value: "888" }));
    const savingForIssue = update(replaced.model, Editor.Message.ClickedIssue());
    const minting = update(
      savingForIssue.model,
      await runCommand({ commands: savingForIssue.commands, fetch }),
    );
    const issuing = update(minting.model, await runCommand({ commands: minting.commands }));
    await runCommand({ commands: issuing.commands, fetch });
    expect(requests.slice(1)).toEqual([
      { method: "PATCH", revision: '"4"', body: { variableSymbol: "888" } },
      { method: "POST", revision: '"5"', body: {} },
    ]);
  });

  test("issuing a new invoice retries its original key and starts no draft or replacement issue", async () => {
    const { model, update, describeLine } = preparedEditor(null);
    const edited = describeLine(model, "New invoice line");
    const mint = update(edited.model, Editor.Message.ClickedIssue());
    const issue = update(mint.model, await runCommand({ commands: mint.commands }));
    const requests: Array<{ path: string; key: string | null; body: unknown }> = [];
    const fetch = async (request: Request) => {
      requests.push({
        path: new URL(request.url).pathname,
        key: request.headers.get("idempotency-key"),
        body: await request.json(),
      });
      if (requests.length === 1) throw new TypeError("lost reply");
      return jsonDocument({ ...draft, status: "issued", revision: 7 }, 201);
    };
    const failed = update(issue.model, await runCommand({ commands: issue.commands, fetch }));
    expect(update(failed.model, Editor.Message.ClickedSaveDraft()).commands).toBeUndefined();
    const retry = update(failed.model, Editor.Message.ClickedIssue());
    const done = update(retry.model, await runCommand({ commands: retry.commands, fetch }));
    expect(requests[0]?.path).toEndWith("/documents/issue");
    expect(requests[0]?.key).toMatch(requestKeyPattern);
    expect(requests[0]?.body).toMatchObject({
      input: { lines: [{ description: "New invoice line" }] },
    });
    expect(requests[1]).toEqual(requests[0]);
    expect(done.outMessage?._tag).toBe("Navigate");
  });

  test("debounces preview at 400 ms and autosave at 3 s and ignores answers to older edits", async () => {
    const { update, describeLine, model, ctx } = preparedEditor(null);
    const first = describeLine(model, "Earlier");
    const edited = describeLine(first.model, "Latest");
    const [previewTimer, autosaveTimer] = edited.commands ?? [];
    if (previewTimer === undefined || autosaveTimer === undefined)
      throw new Error("Missing editor timers");
    const [previewDue, saveDue] = await Effect.runPromise(
      Effect.gen(function* () {
        const previewFiber = yield* Effect.forkChild(commandEffect([previewTimer]));
        const saveFiber = yield* Effect.forkChild(commandEffect([autosaveTimer]));
        yield* TestClock.adjust(399);
        expect(previewFiber.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust(1);
        const preview = yield* Fiber.join(previewFiber);
        yield* TestClock.adjust(2599);
        expect(saveFiber.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust(1);
        return [preview, yield* Fiber.join(saveFiber)] as const;
      }).pipe(Effect.provide([TestClock.layer(), testRunApi()])),
    );
    expect(
      update(edited.model, Editor.Message.DebouncedPreview({ seq: first.model.previewSeq }))
        .commands,
    ).toBeUndefined();
    const preview = update(edited.model, previewDue);
    expect(
      update(preview.model, Editor.Message.DebouncedPreview({ seq: edited.model.previewSeq }))
        .commands,
    ).toBeUndefined();
    const canonical = {
      ...draft,
      statutoryNotes: [
        Effect.runSync(
          Schema.decodeEffect(StatutoryNote)({
            code: "commercial_register",
            text: "Authoritative tax note",
          }),
        ),
      ],
      paymentQr: { format: "spayd" as const, payload: "SPD*1.0*AM:14520*CC:CZK" },
    };
    const reply = await runCommand({
      commands: preview.commands,
      fetch: async (request) => {
        expect(new URL(request.url).pathname).toEndWith("/documents/preview");
        expect(await request.json()).toMatchObject({ lines: [{ description: "Latest" }] });
        return jsonDocument(canonical);
      },
    });
    const newer = describeLine(preview.model, "Newer");
    expect(update(newer.model, reply).model.serverPreview._tag).toBe("Idle");
    const settled = update(preview.model, reply);
    expect(settled.model.calcDrift).toBe(true);
    const rendered = await renderEditor(settled.model, ctx);
    expect(rendered.html).toContain("Authoritative tax note");
    expect(rendered.html).toContain('alt="Platební QR kód"');
    expect(update(settled.model, saveDue).model.draftWrite?.intent).toBe("autosave");
  });

  test("serializes autosave creation and newer edits, and replays the exact attempt after a lost reply", async () => {
    const { update, model, describeLine, ctx } = preparedEditor(null);
    const first = describeLine(model, "First version");
    const mint = update(first.model, Editor.Message.AutosaveDue({ seq: first.model.previewSeq }));
    const create = update(mint.model, await runCommand({ commands: mint.commands }));
    const second = describeLine(create.model, "Second version");
    const ready = update(
      second.model,
      Editor.Message.AutosaveDue({ seq: second.model.previewSeq }),
    );
    expect(ready.commands).toBeUndefined();
    expect(update(ready.model, Editor.Message.ClickedIssue()).commands).toBeUndefined();

    const requests: Array<{
      method: string;
      key: string | null;
      revision: string | null;
      body: unknown;
    }> = [];
    const fetch = async (request: Request) => {
      requests.push({
        method: request.method,
        key: request.headers.get("idempotency-key"),
        revision: request.headers.get("if-match"),
        body: await request.json(),
      });
      if (requests.length === 1) throw new TypeError("lost draft reply");
      if (request.method === "POST") return jsonDocument({ ...draft, revision: 19 }, 201);
      return jsonDocument({ ...draft, revision: 20 });
    };
    const failed = update(ready.model, await runCommand({ commands: create.commands, fetch }));
    expect((await renderEditor(failed.model, ctx)).html).toContain("Zkusit znovu");
    const retry = update(failed.model, Editor.Message.ClickedRetryAutosave());
    const patch = update(retry.model, await runCommand({ commands: retry.commands, fetch }));
    const saved = update(patch.model, await runCommand({ commands: patch.commands, fetch }));

    expect(requests[0]?.key).toMatch(requestKeyPattern);
    expect(requests[0]?.body).toMatchObject({ lines: [{ description: "First version" }] });
    // The retry reuses the page's key, so the server cannot create a second draft.
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[2]).toMatchObject({
      method: "PATCH",
      revision: '"19"',
      body: { lines: [{ description: "Second version" }] },
    });
    expect(saved.model.savedDoc?.revision).toBe(20);
    expect(saved.model.dirty).toBe(false);
    expect(saved.outMessage).toBeUndefined();
  });

  test("a stale draft stops issuance and autosave, and reload keeps local edits for review", async () => {
    const { update, describeLine, model, ctx } = preparedEditor(draft);
    const edited = describeLine(model, "Keep this local");
    const save = update(edited.model, Editor.Message.ClickedIssue());
    const conflict = update(
      save.model,
      await runCommand({
        commands: save.commands,
        fetch: () =>
          Response.json({ _tag: "PreconditionFailed", currentRevision: 23 }, { status: 412 }),
      }),
    );
    expect(conflict.model.revisionState).toBe("stale");
    expect(conflict.commands).toBeUndefined();
    expect((await renderEditor(conflict.model, ctx)).html).toContain("Načíst aktuální verzi");
    expect(update(conflict.model, Editor.Message.ClickedIssue()).commands).toBeUndefined();

    const reload = update(conflict.model, Editor.Message.ClickedReloadRevision());
    const cacheChange = update(reload.model, Editor.Message.CacheChanged());
    const cacheNotice = update(
      cacheChange.model,
      Editor.Message.CachedRevisionRead({
        seq: cacheChange.model.cacheCheckSeq,
        id: draft.id,
        revision: 23,
      }),
    );
    expect(cacheNotice.model.revisionState).toBe("loading");
    let readPolicy: string | undefined;
    const reviewed = update(
      cacheNotice.model,
      await runCommand({
        commands: reload.commands,
        store: {
          get: (request) => {
            readPolicy = request.policy;
            return Effect.succeed({
              value: { ...draft, revision: 23, paymentMethod: "cash" as const },
              source: "server" as const,
              pending: [],
            });
          },
        },
      }),
    );
    expect(readPolicy).toBe("serverOnly");
    expect(reviewed.model.savedDoc?.revision).toBe(23);
    expect(reviewed.model.revisionState).toBe("review");
    expect(reviewed.model.revisionChanges).toContain("Způsob úhrady");
    expect(reviewed.model.lines[0]?.description).toBe("Keep this local");
    expect(
      update(reviewed.model, Editor.Message.AutosaveDue({ seq: reviewed.model.previewSeq }))
        .commands,
    ).toBeUndefined();
  });

  test("issued documents never autosave and accountants cannot write from a direct editor route", async () => {
    const issued = { ...draft, status: "issued", number: "2026-0023" } as const;
    const { model, update, describeLine } = preparedEditor(issued);
    const edited = describeLine(model, "Explicit save only");
    expect(edited.commands?.length).toBe(1);
    expect(
      update(edited.model, Editor.Message.AutosaveDue({ seq: edited.model.previewSeq })).commands,
    ).toBeUndefined();

    const explicitSave = update(edited.model, Editor.Message.ClickedSaveIssued());
    const requests: Array<{ method: string; revision: string | null; body: unknown }> = [];
    const saved = update(
      explicitSave.model,
      await runCommand({
        commands: explicitSave.commands,
        fetch: async (request) => {
          requests.push({
            method: request.method,
            revision: request.headers.get("if-match"),
            body: await request.json(),
          });
          return jsonDocument({ ...issued, revision: 4 });
        },
      }),
    );
    expect(requests).toEqual([
      {
        method: "PATCH",
        revision: '"3"',
        body: {
          lines: [
            {
              description: "Explicit save only",
              quantity: "1",
              unit: "ks",
              unitPrice: "12000",
              vat: "standard",
            },
          ],
        },
      },
    ]);
    expect(saved.outMessage?._tag).toBe("Navigate");

    const readOnly = preparedEditor(
      draft,
      ctxFor({ route: editRoute, locale: "en", session: sessionWithRole("accountant") }),
    );
    const rendered = await renderEditor(readOnly.model, readOnly.ctx);
    expect(rendered.html).toContain("This document cannot be edited here.");
    expect(rendered.html).not.toContain("Issue document");
    expect(rendered.html).not.toContain("Save draft");
    expect(
      readOnly.update(readOnly.model, Editor.Message.ClickedSaveDraft()).commands,
    ).toBeUndefined();
    expect(readOnly.update(readOnly.model, Editor.Message.ClickedIssue()).commands).toBeUndefined();
  });

  test("renders cs and en via SSR with plain copy (no Live or Živá qualifiers)", async () => {
    const cs = await renderPath(`/w/${WS}/documents/new/invoice`, { locale: "cs" });
    expect(cs.html).toContain("Náhled faktury");
    expect(cs.html).toContain("Rekapitulace DPH");
    expect(cs.html).not.toContain("Živá");
    const en = await renderPath(`/w/${WS}/documents/new/invoice`, { locale: "en" });
    expect(en.html).toContain("Invoice preview");
    expect(en.html).toContain("VAT summary");
    expect(en.html).not.toContain("Live ");
  });

  test("renders aligned unit price, VAT recap gross, and net subtotal labels in cs and en", async () => {
    const csEditor = preparedEditor(draft, ctxFor({ route: editRoute, locale: "cs" }));
    const csDirty = csEditor.describeLine(csEditor.model, "Saved line updated");
    const csHtml = (await renderEditor(csDirty.model, csEditor.ctx)).html;
    expect(csHtml).toContain("Cena / j.");
    expect(csHtml).not.toContain("Cena / ks");
    expect(csHtml).toContain(">Celkem s DPH<");
    expect(csHtml).toContain(">Celkem bez DPH<");

    const enEditor = preparedEditor(draft, ctxFor({ route: editRoute, locale: "en" }));
    const enDirty = enEditor.describeLine(enEditor.model, "Saved line updated");
    const enHtml = (await renderEditor(enDirty.model, enEditor.ctx)).html;
    expect(enHtml).toContain("Unit price");
    for (const pattern of lineInputPatterns) expect(enHtml).toMatch(pattern);
    expect(enHtml).toContain(">Total incl. VAT<");
    expect(enHtml).toContain(">Subtotal (excl. VAT)<");
  });
});

describe("DocumentEditor due term toggle", () => {
  test("switching to date mode stores the picked date as days after issue", async () => {
    const { update, model, ctx } = preparedEditor(null);
    const issued = { ...model, issuedOn: "2026-12-01" };
    const byDate = update(issued, Editor.Message.SelectedDueMode({ mode: "date" })).model;
    expect(byDate.dueMode).toBe("date");
    const picked = update(byDate, Editor.Message.ChangedDueDate({ value: "2026-12-31" })).model;
    expect(picked.dueDaysOverride).toBe("30");
    const { html } = await renderEditor(picked, ctx);
    expect(html).toContain('id="editor-due-date"');
    expect(html).toContain('value="2026-12-31"');
    expect(html).not.toContain('id="editor-due-days"');
  });

  test("ignores due dates before the issue date or unparsable input", () => {
    const { update, model } = preparedEditor(null);
    const issued = { ...model, issuedOn: "2026-12-01", dueMode: "date" as const };
    expect(update(issued, Editor.Message.ChangedDueDate({ value: "2026-11-30" })).model).toBe(
      issued,
    );
    expect(update(issued, Editor.Message.ChangedDueDate({ value: "" })).model).toBe(issued);
  });
  describe("draft writes through the local store", () => {
    const ctxEn = () => ctxFor({ route: newInvoiceRoute, locale: "en" });
    const refused = () => new Response("refused", { status: 409 });
    const createIntent = queuedIntent({
      kind: "documents.createDraft",
      targetId: null,
      id: "create-1",
    });
    const outboxOf = (...intents: ReadonlyArray<Intent>) => Effect.succeed(intents);
    const ownChange = (ctx: ReturnType<typeof ctxFor>, workspaceId = ctx.workspace?.id ?? "") => ({
      _tag: "Outbox" as const,
      scope: { _tag: "Workspace" as const, userId: "user-1", workspaceId },
    });
    /** Messages of the editor's outbox subscription against a store double (`take`: stop after). */
    const outboxMessages = (
      ctx: ReturnType<typeof ctxFor>,
      model: Editor.Model,
      store: Partial<LocalStoreService>,
      take?: number,
    ) => {
      const [subscription] = Editor.subscriptions(ctx, model);
      if (subscription === undefined) return Promise.reject(new Error("no outbox subscription"));
      const stream =
        take === undefined ? subscription.stream : Stream.take(subscription.stream, take);
      return Effect.runPromise(
        stream.pipe(Stream.runCollect, Effect.provide(testLocalStore(store))),
      );
    };
    const readOutbox = (model: Editor.Model, edits: ReadonlyArray<PendingEdit> = []) =>
      Editor.Message.ReadOutbox({ epoch: model.outboxEpoch, edits });
    /** An offline editor with one queued create (`create-1`) and its recorded writes. */
    const queuedCreate = async (ctx: ReturnType<typeof ctxFor>) => {
      const prepared = preparedEditor(null, ctx);
      const save = await mintedSave(
        prepared.update,
        prepared.describeLine(prepared.model, "Offline draft").model,
      );
      const writes: Array<RecordedWrite> = [];
      const queued = prepared.update(
        save.model,
        await runCommand({
          commands: save.commands,
          store: queuingStore({ writes, id: "create-1" }),
        }),
      );
      return { ...prepared, writes, queued: queued.model };
    };
    /** An editor on `draft` with one queued edit (`edit-1`). */
    const queuedEdit = async (ctx: ReturnType<typeof ctxFor>) => {
      const prepared = preparedEditor(draft, ctx);
      const save = prepared.update(
        prepared.describeLine(prepared.model, "Queued edit").model,
        Editor.Message.ClickedSaveDraft(),
      );
      const writes: Array<RecordedWrite> = [];
      const queued = prepared.update(
        save.model,
        await runCommand({
          commands: save.commands,
          store: queuingStore({ writes, id: "edit-1" }),
        }),
      );
      return { ...prepared, writes, queued: queued.model };
    };
    /** A new draft's first save mints its request key, then sends the create. */
    const mintedSave = async (
      update: ReturnType<typeof preparedEditor>["update"],
      model: Editor.Model,
    ) => {
      const save = update(model, Editor.Message.ClickedSaveDraft());
      return update(save.model, await runCommand({ commands: save.commands }));
    };

    test("create confirmed: the store sends the draft and the editor opens the saved document", async () => {
      const { update, model, describeLine } = preparedEditor(null, ctxEn());
      const save = await mintedSave(update, describeLine(model, "Online draft").model);
      const paths: Array<string> = [];
      const reply = await runCommand({
        commands: save.commands,
        fetch: (request) => {
          paths.push(`${request.method} ${new URL(request.url).pathname}`);
          return jsonDocument(draft, 201);
        },
      });
      const saved = update(save.model, reply);
      expect(paths).toEqual([expect.stringMatching(createDraftPathPattern)]);
      expect(saved.model.savedDoc?.id).toBe(draft.id);
      expect(saved.model.pendingCreate).toBeNull();
      expect(saved.outMessage?._tag).toBe("Navigate");
    });

    test("create queued offline: the editor settles, shows the badge and chains edits on it", async () => {
      const ctx = ctxEn();
      const { update, model, describeLine } = preparedEditor(null, ctx);
      const save = await mintedSave(update, describeLine(model, "Offline draft").model);
      const writes: Array<RecordedWrite> = [];
      const queued = update(
        save.model,
        await runCommand({
          commands: save.commands,
          store: queuingStore({ writes, id: "create-1" }),
        }),
      );
      expect(writes[0]?.kind).toBe("documents.createDraft");
      expect(writes[0]?.input).toMatchObject({
        requestKey: expect.stringMatching(requestKeyPattern),
        payload: { lines: [{ description: "Offline draft" }] },
      });
      expect(queued.outMessage).toBeUndefined();
      expect(queued.model).toMatchObject({
        draftWrite: null,
        dirty: false,
        savedDoc: null,
        pendingCreate: "create-1",
        pending: [{ intentId: "create-1", kind: "documents.createDraft", targetId: null }],
      });
      expect((await renderEditor(queued.model, ctx)).html).toContain("Waiting to sync");

      const edit = update(
        describeLine(queued.model, "Offline edit").model,
        Editor.Message.ClickedSaveDraft(),
      );
      await runCommand({
        commands: edit.commands,
        store: { ...queuingStore({ writes, id: "edit-1" }), outbox: () => outboxOf(createIntent) },
      });
      expect(writes[1]?.input).toMatchObject({
        documentId: { pendingIntentId: "create-1" },
        expectedRevision: null,
        payload: { lines: [{ description: "Offline edit" }] },
      });

      const issue = update(queued.model, Editor.Message.ClickedIssue());
      expect(issue.commands).toBeUndefined();
      expect(issue.model.submitError).toContain("once it syncs");
    });

    test("reopens a pending create and chains a later edit to its original intent", async () => {
      const route: Editor.Route = {
        _tag: "DocumentNew",
        ws: WS,
        kind: "invoice",
        from: { _tag: "Pending", id: pendingDraftId },
      };
      const ctx = ctxFor({ route, locale: "en" });
      const started = Editor.init(route, ctx);
      const load = Option.getOrUndefined(
        Arr.findFirst(
          started.commands ?? [],
          (command) => command.groupKey === '{"name":"LoadPendingDraft"}',
        ),
      );
      if (load === undefined) throw new Error("Expected a pending draft read");
      const create = {
        ...queuedIntent({ kind: "documents.createDraft", targetId: null, id: pendingDraftId }),
        payload: pendingDraftPayload,
      };
      const missing = Editor.update(
        started.model,
        await runCommand({ commands: [load], store: { outbox: () => Effect.succeed([]) } }),
        ctx,
      );
      expect(missing.model.pendingDraft._tag).toBe("Failed");
      for (const blocked of [started.model, missing.model]) {
        const ready = Editor.update(
          blocked,
          Editor.Message.LoadedLookups({
            seq: 1,
            data: {
              workspace: null,
              contacts: [sampleContact],
              priceList: [],
              series: [],
              bankAccounts: [],
              templates: [],
            },
          }),
          ctx,
        ).model;
        const chosen = Editor.update(
          ready,
          Editor.Message.SelectedContact({ contactId: sampleContact.id }),
          ctx,
        );
        expect(chosen.model).toBe(ready);
        for (const click of [Editor.Message.ClickedSaveDraft(), Editor.Message.ClickedIssue()]) {
          const attempt = Editor.update(ready, click, ctx);
          expect(attempt.model.draftWrite).toBeNull();
          expect(attempt.commands).toBeUndefined();
        }
        expect((await renderEditor(ready, ctx)).html).toMatch(disabledEditor);
      }
      const retry = Editor.update(missing.model, Editor.Message.ClickedRetry(), ctx);
      const loaded = Editor.update(
        retry.model,
        await runCommand({
          commands: Arr.filter(
            retry.commands ?? [],
            (command) => command.groupKey === load.groupKey,
          ),
          store: { outbox: () => Effect.succeed([create]) },
        }),
        ctx,
      );
      expect(loaded.model).toMatchObject({
        contactId: sampleContact.id,
        lines: [{ description: "Saved offline draft" }],
        pendingCreate: pendingDraftId,
        savedInput: pendingDraftInput,
      });

      const changed = Editor.update(
        loaded.model,
        Editor.Message.UpdatedLineField({
          key: loaded.model.lines[0]?.key ?? "l1",
          field: "description",
          value: "Edited after reopen",
        }),
        ctx,
      );
      const save = Editor.update(changed.model, Editor.Message.ClickedSaveDraft(), ctx);
      const writes: Array<RecordedWrite> = [];
      await runCommand({
        commands: save.commands,
        store: {
          ...queuingStore({ writes, id: "edit-after-reopen" }),
          outbox: () => Effect.succeed([create]),
        },
      });
      expect(writes[0]?.input).toMatchObject({
        documentId: { pendingIntentId: pendingDraftId },
        expectedRevision: null,
        payload: { lines: [{ description: "Edited after reopen" }] },
      });
    });

    test("create rejected: the editor keeps the input and shows the failure", async () => {
      const { update, model, describeLine } = preparedEditor(null, ctxEn());
      const save = await mintedSave(update, describeLine(model, "Keep me").model);
      const failed = update(
        save.model,
        await runCommand({ commands: save.commands, fetch: refused }),
      );
      expect(failed.model.submitError).not.toBeNull();
      expect(failed.model.pendingCreate).toBeNull();
      expect(failed.model.lines[0]?.description).toBe("Keep me");
      expect(failed.outMessage).toBeUndefined();
    });

    test("edit confirmed: sends If-Match from the confirmed revision", async () => {
      const { update, model, describeLine } = preparedEditor(draft);
      const save = update(
        describeLine(model, "Online edit").model,
        Editor.Message.ClickedSaveDraft(),
      );
      const revisions: Array<string | null> = [];
      const reply = await runCommand({
        commands: save.commands,
        fetch: (request) => {
          revisions.push(request.headers.get("if-match"));
          return jsonDocument({ ...draft, revision: draft.revision + 1 });
        },
      });
      const saved = update(save.model, reply);
      expect(revisions).toEqual([`"${draft.revision}"`]);
      expect(saved.model.savedDoc?.revision).toBe(draft.revision + 1);
      expect(saved.model.pending).toEqual([]);
    });

    test("edit queued offline: keeps the confirmed document and marks it pending", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { update, model, describeLine } = preparedEditor(draft, ctx);
      const save = update(
        describeLine(model, "Queued edit").model,
        Editor.Message.ClickedSaveDraft(),
      );
      const writes: Array<RecordedWrite> = [];
      const queued = update(
        save.model,
        await runCommand({ commands: save.commands, store: queuingStore({ writes }) }),
      );
      expect(writes[0]?.input).toMatchObject({
        documentId: draft.id,
        expectedRevision: draft.revision,
        payload: { lines: [{ description: "Queued edit" }] },
      });
      expect(queued.model.savedDoc).toEqual(draft);
      expect(queued.model.pending).toMatchObject([{ targetId: draft.id }]);
      expect(queued.model.dirty).toBe(false);
      expect((await renderEditor(queued.model, ctx)).html).toContain("Waiting to sync");
    });

    test("edit rejected: keeps the input and reports the conflict", async () => {
      const { update, model, describeLine } = preparedEditor(draft);
      const save = update(describeLine(model, "Mine").model, Editor.Message.ClickedSaveDraft());
      const failed = update(
        save.model,
        await runCommand({ commands: save.commands, fetch: refused }),
      );
      expect(failed.model.submitError).not.toBeNull();
      expect(failed.model.pending).toEqual([]);
      expect(failed.model.lines[0]?.description).toBe("Mine");
    });

    test("a stale draft is not reviewed against a cached copy", async () => {
      const { update, describeLine, model } = preparedEditor(draft);
      const issue = update(describeLine(model, "Mine").model, Editor.Message.ClickedIssue());
      const stale = update(
        issue.model,
        await runCommand({
          commands: issue.commands,
          fetch: () =>
            Response.json({ _tag: "PreconditionFailed", currentRevision: 23 }, { status: 412 }),
        }),
      );
      const reload = update(stale.model, Editor.Message.ClickedReloadRevision());
      const reply = await runCommand({
        commands: reload.commands,
        store: {
          get: () => Effect.succeed({ value: draft, source: "cache" as const, pending: [] }),
        },
      });
      expect(reply._tag).toBe("FailedRevision");
      expect(update(reload.model, reply).model.savedDoc?.revision).toBe(draft.revision);
    });

    test("a document loaded with queued edits shows the pending badge", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { model } = preparedEditor(draft, ctx, [
        { intentId: "edit-0", kind: "documents.editDraft", targetId: draft.id, attention: true },
      ]);
      const html = (await renderEditor(model, ctx)).html;
      expect(html).toContain("data-pending");
      expect(html).toContain("Needs attention");
    });

    test("the outbox subscription runs only while the editor has queued edits", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      expect(Editor.subscriptions(ctx, preparedEditor(draft, ctx).model)).toEqual([]);
      const { update, queued } = await queuedEdit(ctx);
      expect(Arr.map(Editor.subscriptions(ctx, queued), (s) => s.name)).toEqual([
        "documents-editor-outbox",
      ]);
      const drained = update(queued, readOutbox(queued));
      expect(Editor.subscriptions(ctx, drained.model)).toEqual([]);
    });

    test("the subscription reads on start and on this Workspace's outbox changes only", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { queued } = await queuedEdit(ctx);
      let reads = 0;
      const counted = {
        outbox: () =>
          Effect.sync(() => {
            reads += 1;
            return [];
          }),
      };
      const other = await outboxMessages(ctx, queued, {
        ...counted,
        changes: Stream.make(ownChange(ctx, "other-workspace"), {
          _tag: "Cache" as const,
          scope: ownChange(ctx).scope,
          collections: [],
        }),
      });
      expect(other).toEqual([readOutbox(queued)]);
      const own = await outboxMessages(ctx, queued, {
        ...counted,
        changes: Stream.make(ownChange(ctx)),
      });
      expect(own).toEqual([readOutbox(queued), readOutbox(queued)]);
      expect(reads).toBe(3);
      const failing = await outboxMessages(ctx, queued, {
        outbox: () => Effect.fail(Api.UiError.offline),
        changes: Stream.make(ownChange(ctx)),
      });
      expect(failing).toEqual([]);
    });

    test("a drain committed during the start read still produces a read", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { queued } = await queuedEdit(ctx);
      const edit = queuedIntent({ kind: "documents.editDraft", targetId: draft.id, id: "edit-1" });
      const messages = await PubSub.unbounded<LocalChange>().pipe(
        Effect.flatMap((pubsub) => {
          let reads = 0;
          return Effect.promise(() =>
            outboxMessages(
              ctx,
              queued,
              {
                changes: Stream.fromPubSub(pubsub),
                // The first read sees the queue before the drain, which commits during that read.
                outbox: () =>
                  Effect.suspend(() => {
                    reads += 1;
                    return reads === 1
                      ? PubSub.publish(pubsub, ownChange(ctx)).pipe(Effect.as([edit]))
                      : outboxOf();
                  }),
              },
              2,
            ),
          );
        }),
        Effect.runPromise,
      );
      expect(Arr.map(messages, (m) => (m._tag === "ReadOutbox" ? m.edits.length : -1))).toEqual([
        1, 0,
      ]);
    });

    test("a queued edit drains: writes wait for the confirmed revision, then use it", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { update, describeLine, writes, queued } = await queuedEdit(ctx);
      const drained = update(queued, readOutbox(queued));
      expect(drained.model).toMatchObject({ pending: [], rereading: true });
      const notice = update(drained.model, Editor.Message.CacheChanged());
      const ignoredNotice = update(
        notice.model,
        Editor.Message.CachedRevisionRead({
          seq: notice.model.cacheCheckSeq,
          id: draft.id,
          revision: draft.revision + 1,
        }),
      );
      expect(ignoredNotice.model.revisionState).toBe("current");
      // The order number is not read back from a document, so typing it cannot look like a conflict.
      const typed = update(
        describeLine(ignoredNotice.model, "Typed meanwhile").model,
        Editor.Message.ChangedOrderNumber({ value: "PO-7" }),
      ).model;
      expect(update(typed, Editor.Message.ClickedSaveDraft()).commands).toBeUndefined();
      const due = update(typed, Editor.Message.AutosaveDue({ seq: typed.previewSeq }));
      expect(due.commands).toBeUndefined();
      const confirmed = draftAt(draft.revision + 1, "Queued edit");
      let readPolicy: string | undefined;
      const reread = await runCommand({
        commands: drained.commands,
        store: {
          get: (request) => {
            readPolicy = request.policy;
            return Effect.succeed({ value: confirmed, source: "server" as const, pending: [] });
          },
        },
      });
      expect(readPolicy).toBe("serverOnly");
      const adopted = update(due.model, reread);
      expect(adopted.model.savedDoc?.revision).toBe(draft.revision + 1);
      expect(adopted.model.rereading).toBe(false);
      expect(adopted.model.lines[0]?.description).toBe("Typed meanwhile");
      await runCommand({
        commands: adopted.commands,
        store: queuingStore({ writes, id: "edit-2" }),
      });
      expect(writes[1]?.input).toMatchObject({
        documentId: draft.id,
        expectedRevision: draft.revision + 1,
        payload: { lines: [{ description: "Typed meanwhile" }] },
      });
    });

    test("the re-read keeps the old revision during a conflict review or after a status change", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { update, queued } = await queuedEdit(ctx);
      const drained = update(queued, readOutbox(queued));
      const issued = { ...draft, status: "issued" as const, revision: draft.revision + 1 };
      const kept = update(
        drained.model,
        Editor.Message.LoadedSyncedDraft({ doc: issued, pending: [] }),
      );
      expect(kept.model.savedDoc).toEqual(draft);
      expect(kept.model.rereading).toBe(false);
      const failed = update(drained.model, Editor.Message.FailedSyncedDraft());
      expect(failed.model).toMatchObject({ rereading: false, savedDoc: draft });
    });

    test("an outbox read from before a newer queued edit cannot drop it", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { update, describeLine, queued } = await queuedEdit(ctx);
      const staleRead = readOutbox(queued);
      const save = update(describeLine(queued, "Second").model, Editor.Message.ClickedSaveDraft());
      const second = update(
        save.model,
        await runCommand({
          commands: save.commands,
          store: queuingStore({ writes: [], id: "edit-2" }),
        }),
      );
      expect(second.model.pending).toHaveLength(2);
      const after = update(second.model, staleRead);
      expect(after.model.pending).toHaveLength(2);
      expect(after.commands).toBeUndefined();
    });

    test("an own edit discarded after waiting on the user is unsaved again, with the old revision", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { update, writes, queued } = await queuedEdit(ctx);
      const stale = {
        intentId: "edit-1",
        kind: "documents.editDraft" as const,
        targetId: draft.id,
        attention: true,
      };
      const waiting = update(queued, readOutbox(queued, [stale]));
      expect(waiting.model.pending).toEqual([stale]);
      const discarded = update(waiting.model, readOutbox(waiting.model));
      expect(discarded.commands).toBeUndefined();
      expect(discarded.model.savedDoc?.revision).toBe(draft.revision);
      expect(discarded.model.dirty).toBe(true);
      expect((await renderEditor(discarded.model, ctx)).html).not.toContain("Draft saved");
      // Saving again sends the discarded change, patched against the confirmed input.
      const save = update(discarded.model, Editor.Message.ClickedSaveDraft());
      await runCommand({ commands: save.commands, store: queuingStore({ writes, id: "edit-2" }) });
      expect(writes[1]?.input).toMatchObject({
        expectedRevision: draft.revision,
        payload: { lines: [{ description: "Queued edit" }] },
      });
    });

    test("an own edit drained into content that changed elsewhere goes to the stale review", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { update, writes, queued } = await queuedEdit(ctx);
      const drained = update(queued, readOutbox(queued));
      const theirs = draftAt(draft.revision + 1, "Their edit");
      const reread = await runCommand({
        commands: drained.commands,
        store: {
          get: () => Effect.succeed({ value: theirs, source: "server" as const, pending: [] }),
        },
      });
      const stale = update(drained.model, reread);
      expect(stale.model).toMatchObject({ revisionState: "stale", rereading: false });
      expect(stale.model.savedDoc).toEqual(draft);
      expect(stale.model.lines[0]?.description).toBe("Queued edit");
      expect(update(stale.model, Editor.Message.ClickedSaveDraft()).commands).toBeUndefined();
      const html = (await renderEditor(stale.model, ctx)).html;
      expect(html).toContain("The draft changed elsewhere meanwhile");
      expect(html).toContain("Reload latest version");
      const cs = Editor.update(drained.model, reread, ctxFor({ route: editRoute }));
      expect(cs.model.submitError).toContain("Koncept se mezitím změnil jinde");
      // After the review, saving reasserts the user's synced edit onto the latest revision.
      const reload = update(stale.model, Editor.Message.ClickedReloadRevision());
      const review = update(reload.model, Editor.Message.LoadedRevision({ doc: theirs }));
      expect(review.model).toMatchObject({ revisionState: "review", dirty: true });
      const save = update(review.model, Editor.Message.ClickedSaveDraft());
      await runCommand({ commands: save.commands, store: queuingStore({ writes, id: "edit-2" }) });
      expect(writes[1]?.input).toMatchObject({
        expectedRevision: theirs.revision,
        payload: { lines: [{ description: "Queued edit" }] },
      });
    });

    test("a newer cached revision marks a dirty draft stale without replacing its input", () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { model, describeLine, update } = preparedEditor(draft, ctx);
      const edited = describeLine(model, "Keep this local");
      const check = update(edited.model, Editor.Message.CacheChanged());
      const stale = update(
        check.model,
        Editor.Message.CachedRevisionRead({
          seq: check.model.cacheCheckSeq,
          id: draft.id,
          revision: draft.revision + 1,
        }),
      );
      expect(stale.model).toMatchObject({
        savedDoc: draft,
        revisionState: "stale",
        dirty: true,
        submitError: expect.any(String),
      });
      expect(stale.model.lines[0]?.description).toBe("Keep this local");
    });

    test("a cleared variable symbol elsewhere is not adopted as the user's synced edit", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const prepared = preparedEditor(draft, ctx);
      const withSymbol = prepared.update(
        prepared.describeLine(prepared.model, "Queued edit").model,
        Editor.Message.ChangedVariableSymbol({ value: "2026001" }),
      ).model;
      const save = prepared.update(withSymbol, Editor.Message.ClickedSaveDraft());
      const queued = prepared.update(
        save.model,
        await runCommand({
          commands: save.commands,
          store: queuingStore({ writes: [], id: "edit-1" }),
        }),
      ).model;
      const drained = prepared.update(queued, readOutbox(queued));
      const cleared = Editor.Message.LoadedSyncedDraft({
        doc: draftAt(draft.revision + 1, "Queued edit"),
        pending: [],
      });
      expect(prepared.update(drained.model, cleared).model.revisionState).toBe("stale");
    });

    test("issuing a clean draft waits for its queued edits and saves first during a review", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const { update, queued } = await queuedEdit(ctx);
      const waiting = update(queued, Editor.Message.ClickedIssue());
      expect(waiting.commands).toBeUndefined();
      expect(waiting.model.submitError).toContain("once it syncs");

      const { model } = preparedEditor(draft, ctx);
      const stale = { ...model, revisionState: "stale" as const };
      const reload = update(stale, Editor.Message.ClickedReloadRevision());
      const theirs = draftAt(draft.revision + 1, "Their edit");
      const review = update(reload.model, Editor.Message.LoadedRevision({ doc: theirs }));
      expect(review.model).toMatchObject({ revisionState: "review", dirty: false });
      const issue = update(review.model, Editor.Message.ClickedIssue());
      const methods: Array<string> = [];
      await runCommand({
        commands: issue.commands,
        fetch: (request) => {
          methods.push(request.method);
          return jsonDocument(theirs);
        },
      });
      expect(methods[0]).toBe("PATCH");
    });

    test("edits queued in an earlier session hold saves and autosave until they sync", async () => {
      const ctx = ctxFor({ route: editRoute, locale: "en" });
      const earlier = {
        intentId: "edit-0",
        kind: "documents.editDraft" as const,
        targetId: draft.id,
        attention: false,
      };
      const { update, describeLine, model } = preparedEditor(draft, ctx, [earlier]);
      expect(model.waitForSync).toBe(true);
      expect((await renderEditor(model, ctx)).html).toContain(
        "This draft has earlier changes waiting to sync",
      );
      expect((await renderEditor(model, ctxFor({ route: editRoute }))).html).toContain(
        "Koncept má z dřívějška změny čekající na synchronizaci",
      );
      const typed = describeLine(model, "Typed while waiting").model;
      expect(update(typed, Editor.Message.ClickedSaveDraft()).commands).toBeUndefined();
      expect(update(typed, Editor.Message.ClickedIssue()).commands).toBeUndefined();
      const due = update(typed, Editor.Message.AutosaveDue({ seq: typed.previewSeq }));
      expect(due.commands).toBeUndefined();

      // Typed meanwhile: the synced revision goes through the stale review.
      const drainedTyped = update(due.model, readOutbox(due.model));
      expect(drainedTyped.model.rereading).toBe(true);
      const earlierSynced = draftAt(draft.revision + 1, "Earlier session");
      const loaded = Editor.Message.LoadedSyncedDraft({ doc: earlierSynced, pending: [] });
      const review = update(drainedTyped.model, loaded);
      expect(review.model).toMatchObject({ revisionState: "stale", waitForSync: false });
      expect(review.commands).toBeUndefined();

      // Untouched: the editor reopens the synced revision and saves on top of it.
      const drained = update(model, readOutbox(model));
      const reread = await runCommand({
        commands: drained.commands,
        store: {
          get: () =>
            Effect.succeed({ value: earlierSynced, source: "server" as const, pending: [] }),
        },
      });
      const reopened = update(drained.model, reread);
      expect(reopened.model).toMatchObject({ waitForSync: false, rereading: false, dirty: false });
      expect(reopened.model.savedDoc?.revision).toBe(draft.revision + 1);
      expect(reopened.model.lines[0]?.description).toBe("Earlier session");
      const writes: Array<RecordedWrite> = [];
      const save = update(
        describeLine(reopened.model, "After sync").model,
        Editor.Message.ClickedSaveDraft(),
      );
      await runCommand({ commands: save.commands, store: queuingStore({ writes, id: "edit-1" }) });
      expect(writes[0]?.input).toMatchObject({
        expectedRevision: draft.revision + 1,
        payload: { lines: [{ description: "After sync" }] },
      });
    });

    test("an earlier-session edit discarded from the outbox releases saves on the same revision", () => {
      const { update, model } = preparedEditor(draft, undefined, [
        { intentId: "edit-0", kind: "documents.editDraft", targetId: draft.id, attention: true },
      ]);
      const drained = update(model, readOutbox(model));
      expect(drained.model.rereading).toBe(true);
      const settled = update(
        drained.model,
        Editor.Message.LoadedSyncedDraft({ doc: draft, pending: [] }),
      );
      expect(settled.model).toMatchObject({ waitForSync: false, rereading: false });
      expect(settled.model.savedDoc).toEqual(draft);
      expect(update(settled.model, Editor.Message.ClickedSaveDraft()).commands).toBeDefined();
    });

    test("a re-read that finds more queued edits keeps saves waiting", () => {
      const { update, model } = preparedEditor(draft, undefined, [
        { intentId: "edit-0", kind: "documents.editDraft", targetId: draft.id, attention: false },
      ]);
      const drained = update(model, readOutbox(model));
      const another = {
        intentId: "edit-9",
        kind: "documents.editDraft" as const,
        targetId: draft.id,
        attention: false,
      };
      const settled = update(
        drained.model,
        Editor.Message.LoadedSyncedDraft({ doc: draft, pending: [another] }),
      );
      expect(settled.model).toMatchObject({
        waitForSync: true,
        rereading: false,
        pending: [another],
      });
      expect(update(settled.model, Editor.Message.ClickedSaveDraft()).commands).toBeUndefined();
    });

    test("a queued create leaves the outbox: saves and autosave stop and nothing is written", async () => {
      const ctx = ctxEn();
      const { update, describeLine, writes, queued } = await queuedCreate(ctx);
      const read = await outboxMessages(ctx, queued, { outbox: () => outboxOf() });
      expect(read).toEqual([readOutbox(queued)]);
      const synced = update(queued, readOutbox(queued));
      expect(synced.commands).toBeUndefined();
      expect(synced.model.createSynced).toBe(true);
      const html = (await renderEditor(synced.model, ctx)).html;
      expect(html).toContain("This editor can no longer save the draft");
      expect(html).toContain("Open documents list");
      const csHtml = (await renderEditor(synced.model, ctxFor({ route: newInvoiceRoute }))).html;
      expect(csHtml).toContain("Tento editor už koncept neuloží");

      expect(update(synced.model, Editor.Message.ClickedSaveDraft()).commands).toBeUndefined();
      const edited = describeLine(synced.model, "After sync");
      const autosave = update(
        edited.model,
        Editor.Message.AutosaveDue({ seq: edited.model.previewSeq }),
      );
      expect(autosave.commands).toBeUndefined();
      expect(writes).toHaveLength(1);
    });

    test("an edit chained on a create that already left the outbox is refused before it is queued", async () => {
      const ctx = ctxEn();
      const { update, describeLine, writes, queued } = await queuedCreate(ctx);
      const edit = update(
        describeLine(queued, "Late edit").model,
        Editor.Message.ClickedSaveDraft(),
      );
      const reply = await runCommand({
        commands: edit.commands,
        store: { ...queuingStore({ writes, id: "edit-1" }), outbox: () => outboxOf() },
      });
      expect(reply).toEqual(Editor.Message.RefusedSyncedCreate());
      expect(writes).toHaveLength(1);
      const stopped = update(edit.model, reply);
      expect(stopped.model).toMatchObject({ createSynced: true, draftWrite: null, pending: [] });
    });

    test("a chained edit confirmed after its create drained reopens writing", async () => {
      const ctx = ctxEn();
      const { update, describeLine, queued } = await queuedCreate(ctx);
      const edit = update(
        describeLine(queued, "Online again").model,
        Editor.Message.ClickedSaveDraft(),
      );
      // Online, the store drains the create first, so its outbox change beats the edit's reply.
      const drained = update(edit.model, readOutbox(edit.model));
      expect(drained.model.createSynced).toBe(true);
      const confirmed = update(drained.model, Editor.Message.DraftWriteSucceeded({ doc: draft }));
      expect(confirmed.model).toMatchObject({ createSynced: false, pendingCreate: null });
      expect(confirmed.model.savedDoc?.id).toBe(draft.id);
    });

    test("a create still in the outbox keeps its edits chained on the pending intent", async () => {
      const ctx = ctxEn();
      const { update, describeLine, writes, queued } = await queuedCreate(ctx);
      const [read] = await outboxMessages(ctx, queued, { outbox: () => outboxOf(createIntent) }, 1);
      const still = update(queued, read ?? readOutbox(queued));
      expect(still.model).toMatchObject({ createSynced: false, pendingCreate: "create-1" });
      expect(still.model.pending).toMatchObject([{ intentId: "create-1" }]);
      const edit = update(
        describeLine(still.model, "Chained").model,
        Editor.Message.ClickedSaveDraft(),
      );
      await runCommand({
        commands: edit.commands,
        store: { ...queuingStore({ writes, id: "edit-1" }), outbox: () => outboxOf(createIntent) },
      });
      expect(writes[1]?.input).toMatchObject({
        documentId: { pendingIntentId: "create-1" },
        expectedRevision: null,
      });
    });

    test("hydrating a duplicate route marks the draft dirty and schedules autosave", () => {
      const ctx = ctxEn();
      const route = {
        _tag: "DocumentNew" as const,
        ws: WS,
        kind: "invoice" as const,
        from: { _tag: "Duplicate" as const, id: draft.id },
      };
      const started = Editor.init(route, ctx);
      const source = Editor.update(
        started.model,
        Editor.Message.LoadedSourceDocument({ seq: 1, data: { doc: draft, pending: [] } }),
        ctx,
      );
      const loaded = Editor.update(
        source.model,
        Editor.Message.LoadedLookups({
          seq: 1,
          data: {
            workspace: null,
            contacts: [],
            series: [],
            bankAccounts: [],
            priceList: [],
            templates: [],
          },
        }),
        ctx,
      );
      expect(loaded.model.dirty).toBe(true);
      expect(source.commands?.length ?? 0).toBeGreaterThan(0);
      const due = Editor.update(
        loaded.model,
        Editor.Message.AutosaveDue({ seq: loaded.model.previewSeq }),
        ctx,
      );
      expect(due.model.draftWrite?.operation._tag).toBe("Create");
    });
  });
});

test("conflicting draft lines stay atomic and a manual combination needs a fresh preview", async () => {
  const { model, update, ctx } = preparedEditor(draft, ctxFor({ route: editRoute, locale: "en" }));
  const version = (quantity: string, unitPrice: string) => ({
    contact: sampleContact.id,
    lines: [{ description: "Design", quantity, unitPrice, unit: "h", vat: "standard" }],
  });
  const mine = version("3", "100");
  const latest = version("2", "120");
  const act = (current: Editor.Model, action: ReviewAction) =>
    update(current, Editor.Message.ReviewEdit({ action }));
  const typed = update(model, Editor.Message.ChangedNote({ value: "Keep this" }));
  const opened = act(typed.model, {
    _tag: "Read",
    failure: null,
    review: {
      id: draft.id,
      kind: "documents.editDraft",
      intentId: "draft",
      requestKey: "key",
      userId: DEMO_USER.id,
      workspaceId: DEMO_WORKSPACE.id,
      revision: 4,
      groups: [
        {
          key: "lines",
          fields: ["lines"],
          original: "2 × 100",
          mine: "3 × 100",
          latest: "2 × 120",
          conflict: true,
        },
      ],
      mine,
      latest,
      suggested: mine,
    },
  });
  expect(act(opened.model, { _tag: "Stage" }).model.conflict?.staged).toBeNull();
  const selected = act(opened.model, { _tag: "Choose", key: "lines", latest: true });
  const staged = act(selected.model, { _tag: "Stage" });
  expect(staged.model.lines[0]).toMatchObject({ quantity: "2", unitPrice: "120" });
  expect(staged.model.noteOverride).toBe("Keep this");
  const edited = update(
    staged.model,
    Editor.Message.UpdatedLineField({
      key: staged.model.lines[0]?.key ?? "",
      field: "quantity",
      value: "3",
    }),
  );
  expect(edited.model.lines[0]).toMatchObject({ quantity: "3", unitPrice: "120" });
  expect(act(edited.model, { _tag: "Submit" }).commands).toBeUndefined();
  const seq = edited.model.previewSeq;
  const loading = update(edited.model, Editor.Message.DebouncedPreview({ seq }));
  const preview = update(loading.model, Editor.Message.GotPreview({ seq, doc: draft }));
  expect(act(preview.model, { _tag: "Submit" }).commands).toHaveLength(1);
  const changed = update(preview.model, Editor.Message.ChangedNote({ value: "Changed again" }));
  expect(act(changed.model, { _tag: "Submit" }).commands).toBeUndefined();
  expect((await renderEditor(changed.model, ctx)).html).toContain("I reviewed the preview");
});

describe("Templates.previewUse seeding", () => {
  const tplId = TemplateId.make("0193a000-0000-7000-8000-000000000801");
  const seededInputJson = {
    kind: "invoice",
    contact: sampleContact.id,
    currency: "EUR",
    due: { inDays: 21 },
    note: "Server-resolved seed note",
    lines: [
      {
        description: "Server-resolved retainer",
        quantity: "2",
        unit: "h",
        unitPrice: "1500",
        vat: "standard",
      },
    ],
  };
  const cachedTemplate = Effect.runSync(
    Schema.decodeEffect(Schema.toCodecJson(TemplateViewData))({
      id: tplId,
      name: "Cached Retainer",
      revision: 1,
      archived: false,
      input: {
        name: "Cached Retainer",
        kind: "invoice",
        contact: sampleContact.id,
        currency: "CZK",
        due: { inDays: 14 },
        note: "Offline cached note",
        lines: [
          {
            description: "Cached offline line",
            quantity: "1",
            unit: "ks",
            unitPrice: "900",
            vat: "standard",
          },
        ],
      },
      schedule: null,
    }),
  );

  test("opening DocumentNew from a template calls templates.previewUse and seeds the editor", async () => {
    const route: Editor.Route = {
      _tag: "DocumentNew",
      ws: WS,
      kind: "invoice",
      from: { _tag: "Template", id: tplId },
    };
    const ctx = ctxFor({ route, locale: "en" });
    const initialized = Editor.init(route, ctx);
    expect(initialized.commands).toHaveLength(2);
    const previewCmd = initialized.commands?.[1];
    expect(previewCmd).toBeDefined();

    const seen: Array<{ method: string; pathname: string }> = [];
    const reply = await runCommand({
      commands: previewCmd === undefined ? [] : [previewCmd],
      fetch: (request) => {
        seen.push({ method: request.method, pathname: new URL(request.url).pathname });
        return Response.json(seededInputJson);
      },
    });
    expect(seen).toEqual([
      {
        method: "POST",
        pathname: `/api/v1/workspaces/${DEMO_WORKSPACE.id}/templates/${tplId}/preview-use`,
      },
    ]);
    expect(reply._tag).toBe("LoadedTemplateSeed");

    const seeded = Editor.update(initialized.model, reply, ctx);
    expect(seeded.model.contactId).toBe(sampleContact.id);
    expect(seeded.model.currencyOverride).toBe("EUR");
    expect(seeded.model.dueDaysOverride).toBe("21");
    expect(seeded.model.noteOverride).toBe("Server-resolved seed note");
    expect(seeded.model.lines[0]).toMatchObject({
      description: "Server-resolved retainer",
      quantity: "2",
      unit: "h",
      unitPrice: "1500",
    });
  });

  test("selecting a template calls templates.previewUse and falls back to cached template when offline", async () => {
    const ctx = ctxFor({ route: newInvoiceRoute, locale: "en" });
    const initialized = Editor.init(newInvoiceRoute, ctx);
    const withLookups = Editor.update(
      initialized.model,
      Editor.Message.LoadedLookups({
        seq: 1,
        data: {
          workspace: null,
          contacts: [sampleContact],
          priceList: [],
          series: [],
          bankAccounts: [],
          templates: [],
        },
      }),
      ctx,
    );
    const withSynced = Editor.update(
      withLookups.model,
      Editor.Message.LoadedSyncedLookups({
        seq: 1,
        data: {
          workspace: null,
          series: [],
          bankAccounts: [],
          templates: [cachedTemplate],
        },
      }),
      ctx,
    );

    // Online selection uses server previewUse
    const selected = Editor.update(
      withSynced.model,
      Editor.Message.SelectedTemplate({ templateId: tplId }),
      ctx,
    );
    expect(selected.commands).toHaveLength(1);
    const previewCmd = selected.commands?.[0];
    expect(previewCmd).toBeDefined();
    const onlineReply = await runCommand({
      commands: previewCmd === undefined ? [] : [previewCmd],
      fetch: () => Response.json(seededInputJson),
    });
    const onlineApplied = Editor.update(selected.model, onlineReply, ctx);
    expect(onlineApplied.model.noteOverride).toBe("Server-resolved seed note");
    expect(onlineApplied.model.dirty).toBe(true);

    // Offline selection falls back gracefully to cached template
    const offlineSelected = Editor.update(
      withSynced.model,
      Editor.Message.SelectedTemplate({ templateId: tplId }),
      ctx,
    );
    const offlineReply = await runCommand({
      commands: offlineSelected.commands,
      store: { online: () => Effect.fail({ _tag: "Offline" }) },
    });
    expect(offlineReply._tag).toBe("FailedTemplateSeed");
    const fallbackApplied = Editor.update(offlineSelected.model, offlineReply, ctx);
    expect(fallbackApplied.model.noteOverride).toBe("Offline cached note");
    expect(fallbackApplied.model.lines[0]?.description).toBe("Cached offline line");

    // Opening from a template route while offline falls back once syncedLookups loads
    const fromTemplateRoute: Editor.Route = {
      _tag: "DocumentNew",
      ws: WS,
      kind: "invoice",
      from: { _tag: "Template", id: tplId },
    };
    const fromTemplateCtx = ctxFor({ route: fromTemplateRoute, locale: "en" });
    const opened = Editor.init(fromTemplateRoute, fromTemplateCtx);
    const openedPreviewCmd = opened.commands?.[1];
    const offlineInitReply = await runCommand({
      commands: openedPreviewCmd === undefined ? [] : [openedPreviewCmd],
      store: { online: () => Effect.fail({ _tag: "Offline" }) },
    });
    const waitingFallback = Editor.update(opened.model, offlineInitReply, fromTemplateCtx);
    expect(waitingFallback.model.templateSeed.fallbackId).toBe(tplId);
    const afterLookups = Editor.update(
      waitingFallback.model,
      Editor.Message.LoadedLookups({
        seq: 1,
        data: {
          workspace: null,
          contacts: [sampleContact],
          priceList: [],
          series: [],
          bankAccounts: [],
          templates: [],
        },
      }),
      fromTemplateCtx,
    );
    const afterSynced = Editor.update(
      afterLookups.model,
      Editor.Message.LoadedSyncedLookups({
        seq: 1,
        data: {
          workspace: null,
          series: [],
          bankAccounts: [],
          templates: [cachedTemplate],
        },
      }),
      fromTemplateCtx,
    );
    expect(afterSynced.model.templateSeed.fallbackId).toBeNull();
    expect(afterSynced.model.noteOverride).toBe("Offline cached note");
    expect(afterSynced.model.lines[0]?.description).toBe("Cached offline line");
  });
});
