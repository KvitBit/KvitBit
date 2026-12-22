import { describe, expect, test } from "bun:test";
import { Command } from "@effect/ui";
import { HtmlServer } from "@effect/ui/html";
import { HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { PreconditionFailed } from "@kvitbit/api-contract";
import { ExpenseId, type ExpensePatch, ExpenseView } from "@kvitbit/domain";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { failureFromUnknown } from "../../src/app/api";
import { definePage } from "../../src/app/page";
import { routes } from "../../src/demo/records";
import { isStatus, match } from "../../src/demo/router";
import { demoId } from "../../src/demo/shell";
import * as Expenses from "../../src/page/records/expenses";
import {
  computeExpensePreview,
  type ExpenseSummaryRecord,
  type ExpenseViewRecord,
  normalizeExpenseView,
} from "../../src/page/records/shared";
import { queuedIntent, queuingStore, type RecordedWrite, runCommand } from "../documents/fixtures";
import { ctxFor, renderPath, WS } from "../support";
import { testRunApi } from "../support/local-store";

const SAMPLE_SUMMARY: ExpenseSummaryRecord = {
  id: "0193a000-0000-7000-8000-000000000401",
  revision: 1,
  status: "complete",
  supplierName: "Alza.cz a.s.",
  supplierDocumentNumber: "2026-ALZ-1",
  issuedOn: "2026-11-16",
  total: "24200.00",
  currency: "CZK",
  category: "Hardware",
  tags: ["monitor"],
  attachments: 1,
  settlement: "paid",
};

const SAMPLE_INCOMPLETE: ExpenseSummaryRecord = {
  id: "0193a000-0000-7000-8000-000000000403",
  revision: 1,
  status: "incomplete",
  supplierName: null,
  supplierDocumentNumber: null,
  issuedOn: null,
  total: null,
  currency: null,
  category: null,
  tags: [],
  attachments: 1,
  settlement: "unpaid",
};

const SAMPLE_VIEW: ExpenseViewRecord = {
  id: "0193a000-0000-7000-8000-000000000401",
  revision: 2,
  status: "complete",
  supplier: { contactId: null, name: "Alza.cz a.s.", ico: "27082440", dic: "CZ27082440" },
  supplierDocumentNumber: "2026-ALZ-1",
  issuedOn: "2026-11-16",
  taxableSupplyOn: "2026-11-16",
  dueOn: "2026-11-30",
  currency: "CZK",
  total: "24200.00",
  vat: [{ treatment: "standard", base: "20000.00", vat: "4200.00", selfAssessed: null }],
  totals: null,
  selfAssessed: [],
  fx: null,
  totalCzk: "24200.00",
  deductibility: "full",
  deductibleVat: { amount: "4200.00", currency: "CZK" },
  deductibleVatCzk: "4200.00",
  category: "Hardware",
  tags: ["monitor"],
  note: null,
  attachments: [],
  payment: { settlement: "unpaid", paid: null, payments: 0 },
  createdAt: "2026-11-16T08:00:00.000Z",
  updatedAt: "2026-11-16T08:00:00.000Z",
};

describe("Expenses page TEA", () => {
  test("init loads expenses list and uses Czech term Náklady in cs", () => {
    const route: Expenses.Route = { _tag: "Expenses", ws: WS, query: {} };
    const ctxCs = ctxFor({ route, locale: "cs" });
    const ctxEn = ctxFor({ route, locale: "en" });
    const res = Expenses.init(route, ctxCs);
    expect(res.model.list._tag).toBe("Loading");
    expect(res.commands?.length).toBe(1);
    expect(Expenses.title(res.model, ctxCs)).toBe("Náklady");
    expect(Expenses.title(res.model, ctxEn)).toBe("Expenses");
  });

  test("stale-seq safety drops out-of-order list responses", () => {
    const route: Expenses.Route = { _tag: "Expenses", ws: WS, query: {} };
    const ctx = ctxFor({ route });
    let { model } = Expenses.init(route, ctx);
    // Switch filter bumps seq to 2
    model = Expenses.update(
      model,
      Expenses.Message.SelectedFilter({ filter: "incomplete" }),
      ctx,
    ).model;
    expect(model.list._tag).toBe("Loading");
    // Late seq 1 response must be ignored
    model = Expenses.update(
      model,
      Expenses.Message.LoadedList({ seq: 1, items: [SAMPLE_SUMMARY] }),
      ctx,
    ).model;
    expect(model.list._tag).toBe("Loading");
    // Current seq 2 response succeeds
    model = Expenses.update(
      model,
      Expenses.Message.LoadedList({ seq: 2, items: [SAMPLE_INCOMPLETE] }),
      ctx,
    ).model;
    expect(model.list._tag).toBe("Loaded");
    if (model.list._tag !== "Loaded") throw new Error("Expected Loaded");
    expect(model.list.data).toHaveLength(1);
    expect(model.list.data[0]?.status).toBe("incomplete");
  });

  test("equal or older cache replies keep the editor and its confirmed revision", () => {
    const route: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "edit",
    };
    const ctx = ctxFor({ route });
    const loaded = Expenses.update(
      Expenses.init(route, ctx).model,
      Expenses.Message.LoadedDetail({ seq: 1, expense: SAMPLE_VIEW }),
      ctx,
    ).model;
    const changed = Expenses.update(
      loaded,
      Expenses.Message.ChangedEditorField({ field: "note", value: "Saved note" }),
      ctx,
    ).model;
    const saving = Expenses.update(changed, Expenses.Message.BlurredEditor(), ctx).model;
    const expense = { ...SAMPLE_VIEW, revision: 3, note: "Saved note" };
    const saved = Expenses.update(
      saving,
      Expenses.Message.AutosaveConfirmed({
        editorKey: saving.editor?.idempotencyKey ?? "",
        seq: saving.editor?.autosave.seq ?? 0,
        expense,
      }),
      ctx,
    ).model;
    expect(saved.editor?.autosave.status._tag).toBe("Saved");
    for (const revision of [expense.revision, expense.revision - 1]) {
      const refreshing = Expenses.update(saved, Expenses.Message.CacheChanged(), ctx).model;
      const refreshed = Expenses.update(
        refreshing,
        Expenses.Message.LoadedDetail({
          seq: refreshing.detail._tag === "Refreshing" ? refreshing.detail.seq : 0,
          expense: { ...expense, revision },
        }),
        ctx,
      ).model;
      expect(refreshed.editor).toEqual(saved.editor);
      expect(refreshed.detail._tag === "Loaded" && refreshed.detail.data.revision).toBe(
        expense.revision,
      );
    }
  });

  test("repeated receipt uploads preserve the actual PATCH revision and detach clears the receipt", async () => {
    const route: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "edit",
    };
    const ctx = ctxFor({ route });
    const receipt = {
      id: "0193a000-0000-7000-8000-000000000402",
      expenseId: SAMPLE_VIEW.id,
      name: "receipt.pdf",
      bytes: 3,
      contentType: "application/pdf",
      sha256: "abc",
      createdAt: SAMPLE_VIEW.createdAt,
    };
    let server = { ...SAMPLE_VIEW, variableSymbol: null, attachments: [receipt] };
    const sent: string[] = [];
    const matchHeaders: Array<string | null> = [];
    const fetch = (request: Request) => {
      sent.push(request.method);
      if (request.method === "POST") return Response.json(receipt, { status: 201 });
      if (request.method === "PATCH") {
        matchHeaders.push(request.headers.get("if-match"));
        server = { ...server, note: "Edited", revision: 3 };
      }
      if (request.method === "DELETE") {
        server = { ...server, attachments: [], revision: 4 };
        return new Response(null, { status: 204 });
      }
      return Response.json(server);
    };
    let model = Expenses.update(
      Expenses.init(route, ctx).model,
      Expenses.Message.LoadedDetail({ seq: 1, expense: server }),
      ctx,
    ).model;
    const dispatch = async (message: Expenses.Message) => {
      const result = Expenses.update(model, message, ctx);
      const reply = await runCommand({ commands: result.commands, fetch });
      model = Expenses.update(result.model, reply, ctx).model;
    };
    const upload = Expenses.Message.SelectedDetailFiles({
      files: [new File(["abc"], receipt.name, { type: receipt.contentType })],
    });
    await dispatch(upload);
    await dispatch(upload);
    expect(model.detail._tag === "Loaded" && model.detail.data.attachments).toEqual([receipt]);
    model = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "note", value: "Edited" }),
      ctx,
    ).model;
    await dispatch(Expenses.Message.BlurredEditor());
    expect(matchHeaders).toEqual(['"2"']);
    expect(model.editor?.autosave.status._tag).toBe("Saved");
    model = Expenses.update(model, Expenses.Message.RequestedDetach({ id: receipt.id }), ctx).model;
    await dispatch(Expenses.Message.ConfirmedDetach());
    expect(sent).toEqual(["POST", "GET", "POST", "GET", "PATCH", "DELETE", "GET"]);
    expect(model.detail._tag === "Loaded" && model.detail.data.attachments).toEqual([]);
    expect(model.editor?.revision).toBe(4);
  });

  test("attachment removal installs the validated revision and drops pre-detach reads", () => {
    const route: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "view",
    };
    const ctx = ctxFor({ route });
    const loaded = Expenses.update(
      Expenses.init(route, ctx).model,
      Expenses.Message.LoadedDetail({ seq: 1, expense: SAMPLE_VIEW }),
      ctx,
    ).model;
    const refreshing = Expenses.update(loaded, Expenses.Message.CacheChanged(), ctx).model;
    const detached = Expenses.update(
      refreshing,
      Expenses.Message.DetachedAttachment({
        id: "removed",
        expense: { ...SAMPLE_VIEW, revision: 4 },
      }),
      ctx,
    ).model;
    const late = Expenses.update(
      detached,
      Expenses.Message.LoadedDetail({ seq: 2, expense: SAMPLE_VIEW }),
      ctx,
    ).model;
    expect(late.detail._tag === "Loaded" && late.detail.data.revision).toBe(4);
  });

  test("cache-triggered detail refresh preserves a dirty expense draft and its revision", () => {
    const route: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "edit",
    };
    const ctx = ctxFor({ route });
    const loaded = Expenses.update(
      Expenses.init(route, ctx).model,
      Expenses.Message.LoadedDetail({ seq: 1, expense: SAMPLE_VIEW }),
      ctx,
    ).model;
    const edited = Expenses.update(
      loaded,
      Expenses.Message.ChangedEditorField({ field: "note", value: "Unsaved note" }),
      ctx,
    ).model;
    const autosaveSeq = edited.editor?.autosave.seq;
    const refreshing = Expenses.update(edited, Expenses.Message.CacheChanged(), ctx).model;
    const refreshed = Expenses.update(
      refreshing,
      Expenses.Message.LoadedDetail({
        seq: refreshing.detail._tag === "Refreshing" ? refreshing.detail.seq : 0,
        expense: { ...SAMPLE_VIEW, revision: 3, note: "Server note" },
      }),
      ctx,
    ).model;

    expect(refreshed.editor?.note).toBe("Unsaved note");
    expect(refreshed.editor?.revision).toBe(SAMPLE_VIEW.revision);
    expect(refreshed.editor?.autosave.seq).toBe(autosaveSeq);
    expect(refreshed.editor?.autosave.status._tag).toBe("Dirty");
    expect(refreshed.detail._tag).toBe("Loaded");
  });

  test("cache-triggered detail refresh preserves an expense save already in flight", () => {
    const route: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "edit",
    };
    const ctx = ctxFor({ route });
    const loaded = Expenses.update(
      Expenses.init(route, ctx).model,
      Expenses.Message.LoadedDetail({ seq: 1, expense: SAMPLE_VIEW }),
      ctx,
    ).model;
    const edited = Expenses.update(
      loaded,
      Expenses.Message.ChangedEditorField({ field: "note", value: "Saving note" }),
      ctx,
    ).model;
    const saving = Expenses.update(edited, Expenses.Message.BlurredEditor(), ctx).model;
    const autosaveSeq = saving.editor?.autosave.seq;
    const refreshing = Expenses.update(saving, Expenses.Message.CacheChanged(), ctx).model;
    const refreshed = Expenses.update(
      refreshing,
      Expenses.Message.LoadedDetail({
        seq: refreshing.detail._tag === "Refreshing" ? refreshing.detail.seq : 0,
        expense: { ...SAMPLE_VIEW, revision: 3, note: "Server note" },
      }),
      ctx,
    ).model;

    expect(refreshed.editor?.note).toBe("Saving note");
    expect(refreshed.editor?.revision).toBe(SAMPLE_VIEW.revision);
    expect(refreshed.editor?.autosave.seq).toBe(autosaveSeq);
    expect(refreshed.editor?.autosave.status._tag).toBe("Saving");
  });

  test("conflict reload requires a server-only read and keeps the conflict after failure", async () => {
    const route: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "edit",
    };
    const ctx = ctxFor({ route });
    const loaded = Expenses.update(
      Expenses.init(route, ctx).model,
      Expenses.Message.LoadedDetail({ seq: 1, expense: SAMPLE_VIEW }),
      ctx,
    ).model;
    const edited = Expenses.update(
      loaded,
      Expenses.Message.ChangedEditorField({ field: "note", value: "Conflicted note" }),
      ctx,
    ).model;
    const saving = Expenses.update(edited, Expenses.Message.BlurredEditor(), ctx);
    const autosaveSeq = saving.model.editor?.autosave.seq ?? 0;
    const stale = Expenses.update(
      saving.model,
      Expenses.Message.AutosaveSettled({
        seq: autosaveSeq,
        editorKey: saving.model.editor?.idempotencyKey ?? "",
        outcome: { _tag: "Stale" },
      }),
      ctx,
    );
    const reload = Expenses.update(stale.model, Expenses.Message.ClickedReloadAutosave(), ctx);
    expect(Expenses.update(reload.model, Expenses.Message.CacheChanged(), ctx).model).toBe(
      reload.model,
    );
    const requestedPolicies: Array<string | undefined> = [];
    const store: Partial<LocalStoreService> = {
      get: (request) => {
        requestedPolicies.push(request.policy);
        return Effect.fail({ _tag: "Offline" });
      },
    };
    const command = reload.commands?.[0];
    if (command?._tag !== "Effect") throw new Error("Expected a conflict reload command");
    const failedReply = await Effect.runPromise(
      command.effect.pipe(Effect.provide(testRunApi({ store }))),
    );
    const failedReload = Expenses.update(reload.model, failedReply, ctx);

    expect(requestedPolicies).toEqual(["serverOnly"]);
    expect(failedReply._tag).toBe("FailedDetail");
    expect(failedReload.model.editor?.note).toBe("Conflicted note");
    expect(failedReload.model.editor?.revision).toBe(SAMPLE_VIEW.revision);
    expect(failedReload.model.editor?.autosave.status._tag).toBe("Stale");
    const failedPage = definePage("ExpenseConflictReloadFixture", {
      ...Expenses,
      init: () => ({ model: failedReload.model }),
    });
    const failedHtml = await Effect.runPromise(
      HtmlServer.renderToHtml(failedPage, ctx).pipe(Effect.provide(testRunApi())),
    );
    expect(failedHtml.html).toContain('id="exp-note"');
    expect(failedHtml.html).toContain("Conflicted note");

    const acceptedReload = Expenses.update(
      reload.model,
      Expenses.Message.ReloadedConflictDetail({
        seq: reload.model.detail._tag === "Refreshing" ? reload.model.detail.seq : 0,
        autosaveSeq,
        expense: { ...SAMPLE_VIEW, revision: 4, note: "Server value" },
      }),
      ctx,
    );
    expect(acceptedReload.model.editor?.note).toBe("Server value");
    expect(acceptedReload.model.editor?.revision).toBe(4);
    expect(acceptedReload.model.editor?.autosave.status._tag).toBe("Clean");

    const changedDuringReload = Expenses.update(
      reload.model,
      Expenses.Message.ChangedEditorField({ field: "note", value: "Edit during reload" }),
      ctx,
    ).model;
    const keptEdit = Expenses.update(
      changedDuringReload,
      Expenses.Message.ReloadedConflictDetail({
        seq: reload.model.detail._tag === "Refreshing" ? reload.model.detail.seq : 0,
        autosaveSeq,
        expense: { ...SAMPLE_VIEW, revision: 4, note: "Server value" },
      }),
      ctx,
    );
    expect(keptEdit.model.editor?.note).toBe("Edit during reload");
    expect(keptEdit.model.editor?.autosave.status._tag).toBe("Stale");
  });

  test("VAT & FX math preview computes partial deductibility and CNB CZK equivalent", () => {
    const preview = computeExpensePreview({
      total: "121.00",
      currency: "EUR",
      vatLines: [{ treatment: "standard", base: "100.00", vat: "21.00", selfAssessed: null }],
      deductibilityMode: "partial",
      deductibilityPercent: "50",
      fxRate: "25.20",
      fxQuantity: 1,
    });
    expect(preview.sumBase).toBe(100);
    expect(preview.sumVat).toBe(21);
    expect(preview.sumGross).toBe(121);
    expect(preview.difference).toBe(0);
    expect(preview.deductiblePercent).toBe(50);
    expect(preview.deductibleVat).toBe(10.5);
    expect(preview.totalCzk).toBe(3049.2);
    expect(preview.deductibleVatCzk).toBe(264.6);
  });

  test("reverse charge self-assessed VAT contributes to deductible VAT", () => {
    const preview = computeExpensePreview({
      total: "100.00",
      currency: "EUR",
      vatLines: [
        { treatment: "reverse_charge", base: "100.00", vat: "0.00", selfAssessed: "standard" },
      ],
      deductibilityMode: "full",
      deductibilityPercent: "100",
      fxRate: "25.00",
      fxQuantity: 1,
    });
    expect(preview.difference).toBe(0);
    expect(preview.deductibleVat).toBe(21);
    expect(preview.deductibleVatCzk).toBe(525);
  });

  test("editor validates supplier IČO before calling ARES and fills supplier on success", () => {
    const route: Expenses.Route = { _tag: "ExpenseNew", ws: WS };
    const ctx = ctxFor({ route });
    let { model } = Expenses.init(route, ctx);
    model = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "supplierIco", value: "123" }),
      ctx,
    ).model;
    const bad = Expenses.update(model, Expenses.Message.ClickedAresLookup(), ctx);
    expect(bad.commands ?? []).toHaveLength(0);
    expect(bad.model.editor?.aresError).not.toBeNull();

    // Valid Czech IČO (Alza: 27082440) triggers ARES command
    model = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "supplierIco", value: "27082440" }),
      ctx,
    ).model;
    const ok = Expenses.update(model, Expenses.Message.ClickedAresLookup(), ctx);
    expect(ok.commands?.length).toBe(1);
    expect(ok.model.editor?.aresBusy).toBe(true);
    const seq = ok.model.editor?.aresSeq ?? 0;

    // Stale ARES seq is ignored
    const stale = Expenses.update(
      ok.model,
      Expenses.Message.LoadedAresSupplier({
        seq: seq - 1,
        contactId: "c-old",
        name: "Old",
        ico: "27082440",
        dic: null,
      }),
      ctx,
    );
    expect(stale.model.editor?.supplierName).toBe("");

    // Current ARES seq fills supplier fields
    const loaded = Expenses.update(
      ok.model,
      Expenses.Message.LoadedAresSupplier({
        seq,
        contactId: "c-alza",
        name: "Alza.cz a.s.",
        ico: "27082440",
        dic: "CZ27082440",
      }),
      ctx,
    );
    expect(loaded.model.editor?.supplierName).toBe("Alza.cz a.s.");
    expect(loaded.model.editor?.supplierDic).toBe("CZ27082440");
    expect(loaded.model.editor?.supplierContactId).toBe("c-alza");
  });

  test("currency change to EUR fetches CNB FX rate and updates preview", () => {
    const route: Expenses.Route = { _tag: "ExpenseNew", ws: WS };
    const ctx = ctxFor({ route });
    const { model } = Expenses.init(route, ctx);
    const changed = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "currency", value: "EUR" }),
      ctx,
    );
    expect(changed.commands?.length).toBe(2);
    expect(changed.model.editor?.fxBusy).toBe(true);
    const seq = changed.model.editor?.fxSeq ?? 0;
    const fxLoaded = Expenses.update(
      changed.model,
      Expenses.Message.LoadedFxRate({ seq, rate: "25.20", quantity: 1, fixingDate: "2026-11-24" }),
      ctx,
    );
    expect(fxLoaded.model.editor?.fxRate).toBe("25.20");
    expect(fxLoaded.model.editor?.fxBusy).toBe(false);
  });

  test("payment removal waits for the parent expense and refreshes it only on success", () => {
    const route: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "view",
    };
    const ctx = ctxFor({ route });
    const id = "0193a000-0000-7000-8000-000000000501";
    const request = Expenses.Message.RequestedRemovePayment({ id });
    const confirm = Expenses.Message.ConfirmedRemovePayment();
    const waiting = Expenses.update(Expenses.init(route, ctx).model, request, ctx).model;
    expect(Expenses.update(waiting, confirm, ctx).commands ?? []).toEqual([]);
    const loaded = Expenses.update(
      waiting,
      Expenses.Message.LoadedDetail({ seq: 1, expense: SAMPLE_VIEW }),
      ctx,
    ).model;
    const cancelled = Expenses.update(loaded, Expenses.Message.CancelledRemovePayment(), ctx).model;
    expect(Expenses.update(cancelled, confirm, ctx).commands ?? []).toEqual([]);
    const reason = Expenses.update(
      loaded,
      Expenses.Message.ChangedRemovePaymentReason({ value: "Duplicate" }),
      ctx,
    ).model;
    const sent = Expenses.update(reason, confirm, ctx);
    expect(sent.model.dialog).toEqual({
      _tag: "ConfirmRemovePayment",
      paymentId: id,
      reason: "Duplicate",
      busy: true,
    });
    expect(sent.commands).toHaveLength(1);
    const removed = Expenses.update(sent.model, Expenses.Message.RemovedPayment({ id }), ctx);
    expect(removed.model.dialog).toEqual({ _tag: "Closed" });
    expect(removed.commands).toHaveLength(1);
  });

  test("expense detail opens payment dialog and records payment", () => {
    const route: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "view",
    };
    const ctx = ctxFor({ route });
    let { model } = Expenses.init(route, ctx);
    model = Expenses.update(
      model,
      Expenses.Message.LoadedDetail({ seq: 1, expense: SAMPLE_VIEW }),
      ctx,
    ).model;
    const opened = Expenses.update(
      model,
      Expenses.Message.OpenedPaymentDialog({ presetFull: true }),
      ctx,
    );
    expect(opened.model.dialog).toMatchObject({ _tag: "RecordPayment", amount: "24200.00" });
    const submitted = Expenses.update(opened.model, Expenses.Message.SubmittedPayment(), ctx);
    expect(submitted.commands?.length).toBe(1);
    expect(submitted.model.dialog).toMatchObject({ _tag: "RecordPayment", submitting: true });
  });

  // biome-ignore lint/suspicious/useExpect: HtmlScene asserts the rendered input value.
  test("expense editor dispatches supplier name and country input", async () => {
    const route: Expenses.Route = { _tag: "ExpenseNew", ws: WS };
    const ctx = ctxFor({ route });
    const page = definePage("ExpenseEditorFixture", Expenses);
    const countryInput = Locator.attr("id", "exp-supplier-country");
    const supplierInput = Locator.attr("id", "exp-supplier-name");

    const debounce = Command.make("ExpensesAutosaveDebounce", { args: {}, mode: "switch" }, () =>
      Effect.succeed(Expenses.Message.AutosaveDue({ seq: 1 })),
    ).make();

    await Effect.gen(function* () {
      const scene = yield* HtmlScene.make(page, ctx);
      scene
        .fire(supplierInput, "input", { value: "Alza.cz a.s." })
        .expect(supplierInput)
        .toHaveValue("Alza.cz a.s.")
        .resolve(debounce, Expenses.Message.AutosaveDue({ seq: 1 }))
        .fire(countryInput, "input", { value: "CZ" })
        .expect(countryInput)
        .toHaveValue("CZ")
        .resolve(debounce, Expenses.Message.AutosaveDue({ seq: 2 }));
    }).pipe(Effect.provide(testRunApi()), Effect.scoped, Effect.runPromise);
  });

  test("manual country loads, blocks invalid saves, and can be cleared", () => {
    const route: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "edit",
    };
    const ctx = ctxFor({ route, locale: "en" });
    const rawExpense = Effect.runSync(
      Schema.decodeEffect(Schema.toCodecJson(ExpenseView))({
        ...SAMPLE_VIEW,
        variableSymbol: null,
        supplier: { ...SAMPLE_VIEW.supplier, country: "DE" },
      }),
    );
    const expense = normalizeExpenseView(rawExpense);
    const loaded = Expenses.update(
      Expenses.init(route, ctx).model,
      Expenses.Message.LoadedDetail({ seq: 1, expense }),
      ctx,
    );
    expect(loaded.model.editor?.supplierCountry).toBe("DE");
    const change = (value: string) =>
      Expenses.update(
        loaded.model,
        Expenses.Message.ChangedEditorField({ field: "supplierCountry", value }),
        ctx,
      ).model;
    const invalid = change("ZZ");
    const blocked = Expenses.update(invalid, Expenses.Message.SubmittedEditor(), ctx);
    expect(blocked.model.editor?.error).toContain("country code");
    expect(
      Expenses.update(invalid, Expenses.Message.BlurredEditor(), ctx).model.editor?.autosave.status
        ._tag,
    ).toBe("ValidationError");
    expect(
      Expenses.update(change(""), Expenses.Message.SubmittedEditor(), ctx).model.editor?.saving,
    ).toBe(true);
    expect(
      Expenses.update(change("sk"), Expenses.Message.SubmittedEditor(), ctx).model.editor?.saving,
    ).toBe(true);
  });

  test("demo preserves a manual country on partial edits and accepts an explicit clear", () => {
    const base = `/api/v1/workspaces/${demoId(1)}/expenses`;
    const request = (method: string, path: string, body: ExpensePatch) => {
      const found = match(routes, method, path);
      if (found === undefined) throw new Error("Missing demo route");
      return found.route.respond({
        method,
        path,
        params: found.params,
        query: new URLSearchParams(),
        body,
      });
    };
    const manual = { name: "Example", country: "DE" };
    const created = request("POST", base, { supplier: { manual } });
    if (!isStatus(created)) throw new Error("Expected demo response");
    const hasId = Schema.is(Schema.Struct({ id: Schema.String }));
    if (!hasId(created.body)) throw new Error("Missing demo expense id");
    const { id } = created.body;
    const expensePath = `${base}/${id}`;
    expect(request("PATCH", expensePath, { note: "Updated" })).toMatchObject({
      supplier: { country: "DE" },
    });
    expect(
      request("PATCH", expensePath, { supplier: { manual: { ...manual, country: null } } }),
    ).toMatchObject({
      supplier: { country: null },
    });
    request("DELETE", expensePath, {});
  });

  test("auto-create navigation keeps the same instanceKey and preserves trailing edits in place", () => {
    const newRoute: Expenses.Route = { _tag: "ExpenseNew", ws: WS };
    const savedRoute: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "edit",
    };
    const viewRoute: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "view",
    };
    const otherEditRoute: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make("0193a000-0000-7000-8000-000000000403"),
      mode: "edit",
    };

    expect(Expenses.instanceKey(ctxFor({ route: newRoute }))).toBe(
      Expenses.instanceKey(ctxFor({ route: savedRoute })),
    );
    expect(Expenses.instanceKey(ctxFor({ route: viewRoute }))).not.toBe(
      Expenses.instanceKey(ctxFor({ route: savedRoute })),
    );

    const ctx = ctxFor({ route: newRoute });
    let model = Expenses.init(newRoute, ctx).model;
    model = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "supplierName", value: "Alza.cz" }),
      ctx,
    ).model;
    model = Expenses.update(
      model,
      Expenses.Message.ChangedExpenseStatus({ status: "incomplete" }),
      ctx,
    ).model;
    const due = Expenses.update(model, Expenses.Message.BlurredEditor(), ctx);
    expect(due.commands?.length).toBe(1);
    const savingSeq = due.model.editor?.autosave.seq ?? 0;
    expect(savingSeq).toBeGreaterThan(0);
    model = due.model;

    // Trailing edit while create is in flight
    model = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "note", value: "trailing note" }),
      ctx,
    ).model;

    const confirmed = Expenses.update(
      model,
      Expenses.Message.AutosaveConfirmed({
        editorKey: model.editor?.idempotencyKey ?? "",
        seq: savingSeq,
        expense: SAMPLE_VIEW,
      }),
      ctx,
    );
    expect(confirmed.outMessage?._tag).toBe("Navigate");
    expect(confirmed.commands?.length).toBe(1);
    expect(confirmed.model.editor?.id).toBe(SAMPLE_VIEW.id);
    expect(confirmed.model.editor?.note).toBe("trailing note");
    expect(confirmed.model.editor?.autosave.status._tag).toBe("Saving");

    // In-place route update from /expenses/new -> /expenses/:id?mode=edit preserves editor & trailing save
    const synced = Expenses.update(
      confirmed.model,
      Expenses.Message.ChangedExpenseRoute({ route: savedRoute }),
      ctxFor({ route: savedRoute }),
    );
    expect(synced.model.route).toEqual(savedRoute);
    expect(synced.model.editor?.id).toBe(SAMPLE_VIEW.id);
    expect(synced.model.editor?.note).toBe("trailing note");
    expect(synced.model.editor?.autosave.status._tag).toBe("Saving");
    expect(synced.commands).toBeUndefined();

    // Navigating to a different expense ID re-initializes the page
    const switched = Expenses.update(
      synced.model,
      Expenses.Message.ChangedExpenseRoute({ route: otherEditRoute }),
      ctxFor({ route: otherEditRoute }),
    );
    expect(switched.model.route).toEqual(otherEditRoute);
    expect(switched.model.editor).toBeNull();
    expect(switched.model.detail._tag).toBe("Loading");
    expect(switched.commands?.length).toBeGreaterThan(0);
  });

  test("SSR renders expenses list, capture, and editor routes in cs and en", async () => {
    const csList = await renderPath(`/w/${WS}/expenses`, { locale: "cs" });
    expect(csList.title).toContain("Náklady");
    expect(csList.html).toContain('data-slot="dropzone"');

    const enList = await renderPath(`/w/${WS}/expenses`, { locale: "en" });
    expect(enList.title).toContain("Expenses");

    const capture = await renderPath(`/w/${WS}/expenses/capture`, { locale: "cs" });
    expect(capture.html).toContain('data-slot="capture-stage"');
    expect(capture.html).toContain('data-testid="expense-capture-empty-file-input"');

    const newExp = await renderPath(`/w/${WS}/expenses/new?mode=edit`, { locale: "en" });
    expect(newExp.html).toContain('data-slot="expense-split"');
  });

  test("renders a loaded expense in the list and the payment amount on its detail page", async () => {
    const listRoute: Expenses.Route = { _tag: "Expenses", ws: WS, query: {} };
    const detailRoute: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "view",
    };
    const page = definePage("LoadedExpensesFixture", {
      ...Expenses,
      init(route, ctx) {
        const { model } = Expenses.init(route, ctx);
        if (route._tag === "Expenses") {
          const loaded = Expenses.Message.LoadedList({ seq: 1, items: [SAMPLE_SUMMARY] });
          return { model: Expenses.update(model, loaded, ctx).model };
        }
        const loaded = Expenses.Message.LoadedDetail({ seq: 1, expense: SAMPLE_VIEW });
        const detail = Expenses.update(model, loaded, ctx).model;
        const opened = Expenses.Message.OpenedPaymentDialog({ presetFull: true });
        return { model: Expenses.update(detail, opened, ctx).model };
      },
    });
    const list = await Effect.runPromise(
      HtmlServer.renderToHtml(page, ctxFor({ route: listRoute })).pipe(
        Effect.provide(testRunApi()),
      ),
    );
    expect(list.html).toContain("2026-ALZ-1");
    const detail = await Effect.runPromise(
      HtmlServer.renderToHtml(page, ctxFor({ route: detailRoute })).pipe(
        Effect.provide(testRunApi()),
      ),
    );
    expect(detail.html).toContain('id="pay-amount"');
    expect(detail.html).toContain('value="24200.00"');
  });

  test("editorFromExpense, field handlers, autosave handlers, and save handlers cover all branches", () => {
    const editRoute: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(SAMPLE_VIEW.id),
      mode: "edit",
    };
    const ctx = ctxFor({ route: editRoute, locale: "en" });
    const noWsCtx = { ...ctx, workspace: null };
    const initModel = Expenses.init(editRoute, ctx).model;

    // editorFromExpense with deductibility: "full" and non-empty vat
    const loadedFull = Expenses.update(
      initModel,
      Expenses.Message.LoadedDetail({ seq: 1, expense: SAMPLE_VIEW }),
      ctx,
    ).model;
    expect(loadedFull.editor?.deductibilityMode).toBe("full");
    expect(loadedFull.editor?.deductibilityPercent).toBe("100");
    expect(loadedFull.editor?.vatLines).toHaveLength(1);

    // editorFromExpense with deductibility: "none", null vat, null issuedOn/taxableSupplyOn/currency
    const noneExpense: ExpenseViewRecord = {
      ...SAMPLE_VIEW,
      deductibility: "none",
      vat: null,
      issuedOn: null,
      taxableSupplyOn: null,
      currency: null,
    };
    const loadedNone = Expenses.update(
      initModel,
      Expenses.Message.LoadedDetail({ seq: 1, expense: noneExpense }),
      ctx,
    ).model;
    expect(loadedNone.editor?.deductibilityMode).toBe("none");
    expect(loadedNone.editor?.deductibilityPercent).toBe("0");
    expect(loadedNone.editor?.currency).toBe("CZK");
    expect(loadedNone.editor?.vatLines).toHaveLength(0);

    // editorFromExpense with deductibility: { partial: 60 }
    const partialExpense: ExpenseViewRecord = {
      ...SAMPLE_VIEW,
      deductibility: { partial: 60 },
      vat: [],
    };
    const loadedPartial = Expenses.update(
      initModel,
      Expenses.Message.LoadedDetail({ seq: 1, expense: partialExpense }),
      ctx,
    ).model;
    expect(loadedPartial.editor?.deductibilityMode).toBe("partial");
    expect(loadedPartial.editor?.deductibilityPercent).toBe("60");

    // expenseEditorFieldsHandlers
    let m = loadedFull;
    m = Expenses.update(
      m,
      Expenses.Message.ChangedEditorField({ field: "supplierName", value: "New Supplier" }),
      ctx,
    ).model;
    expect(m.editor?.supplierContactId).toBeNull();
    m = Expenses.update(
      m,
      Expenses.Message.ChangedEditorField({ field: "supplierIco", value: "12345678" }),
      ctx,
    ).model;
    m = Expenses.update(
      m,
      Expenses.Message.ChangedEditorField({ field: "currency", value: "EUR" }),
      ctx,
    ).model;
    m = Expenses.update(
      m,
      Expenses.Message.ChangedEditorField({ field: "currency", value: "CZK" }),
      ctx,
    ).model;
    m = Expenses.update(
      m,
      Expenses.Message.ChangedEditorField({ field: "note", value: "Test note" }),
      ctx,
    ).model;
    m = Expenses.update(
      m,
      Expenses.Message.ChangedExpenseStatus({ status: "incomplete" }),
      ctx,
    ).model;
    m = Expenses.update(
      m,
      Expenses.Message.ChangedExpenseStatus({ status: "complete" }),
      ctx,
    ).model;
    m = Expenses.update(m, Expenses.Message.ChangedDeductibilityMode({ mode: "none" }), ctx).model;
    expect(m.editor?.deductibilityPercent).toBe("0");
    m = Expenses.update(
      m,
      Expenses.Message.ChangedDeductibilityMode({ mode: "partial" }),
      ctx,
    ).model;
    expect(m.editor?.deductibilityPercent).toBe("50");
    m = Expenses.update(m, Expenses.Message.ChangedDeductibilityMode({ mode: "full" }), ctx).model;
    expect(m.editor?.deductibilityPercent).toBe("100");
    m = Expenses.update(m, Expenses.Message.AddedVatRow(), ctx).model;
    expect(m.editor?.vatLines).toHaveLength(2);
    m = Expenses.update(m, Expenses.Message.RemovedVatRow({ index: 1 }), ctx).model;
    expect(m.editor?.vatLines).toHaveLength(1);

    // Guard paths when editor is null
    expect(
      Expenses.update(
        initModel,
        Expenses.Message.ChangedEditorField({ field: "note", value: "x" }),
        ctx,
      ).model.editor,
    ).toBeNull();
    expect(
      Expenses.update(initModel, Expenses.Message.ChangedExpenseStatus({ status: "complete" }), ctx)
        .model.editor,
    ).toBeNull();
    expect(
      Expenses.update(initModel, Expenses.Message.ChangedDeductibilityMode({ mode: "full" }), ctx)
        .model.editor,
    ).toBeNull();
    expect(Expenses.update(initModel, Expenses.Message.AddedVatRow(), ctx).model.editor).toBeNull();
    expect(
      Expenses.update(initModel, Expenses.Message.RemovedVatRow({ index: 0 }), ctx).model.editor,
    ).toBeNull();

    // expenseAutosaveHandlers
    const seq1 = m.editor?.autosave.seq ?? 0;
    const due = Expenses.update(m, Expenses.Message.AutosaveDue({ seq: seq1 }), ctx);
    expect(due.commands?.length).toBe(1);

    const confirmed = Expenses.update(
      due.model,
      Expenses.Message.AutosaveConfirmed({
        editorKey: due.model.editor?.idempotencyKey ?? "",
        seq: seq1,
        expense: { ...SAMPLE_VIEW, revision: 3 },
      }),
      ctx,
    );
    expect(confirmed.model.editor?.revision).toBe(3);

    // Edit again and blur
    const edited2 = Expenses.update(
      confirmed.model,
      Expenses.Message.ChangedEditorField({ field: "note", value: "Second edit" }),
      ctx,
    ).model;
    const blurred = Expenses.update(edited2, Expenses.Message.BlurredEditor(), ctx);
    expect(blurred.commands?.length).toBe(1);
    const seq2 = blurred.model.editor?.autosave.seq ?? 0;

    // AutosaveSettled mismatch ignored
    const failOutcome = { _tag: "Failed", error: failureFromUnknown(new Error("net")) } as const;
    const mismatched = Expenses.update(
      blurred.model,
      Expenses.Message.AutosaveSettled({
        seq: seq2 + 99,
        editorKey: blurred.model.editor?.idempotencyKey ?? "",
        outcome: failOutcome,
      }),
      ctx,
    );
    expect(mismatched.model.editor?.autosave.status._tag).toBe("Saving");

    // AutosaveSettled match -> Failed
    const settled = Expenses.update(
      blurred.model,
      Expenses.Message.AutosaveSettled({
        seq: seq2,
        editorKey: blurred.model.editor?.idempotencyKey ?? "",
        outcome: failOutcome,
      }),
      ctx,
    );
    expect(settled.model.editor?.autosave.status._tag).toBe("Failed");

    // ClickedRetryAutosave & ClickedReloadAutosave
    const retried = Expenses.update(settled.model, Expenses.Message.ClickedRetryAutosave(), ctx);
    expect(retried.commands?.length).toBe(1);
    expect(
      Expenses.update(settled.model, Expenses.Message.ClickedReloadAutosave(), ctx).commands ?? [],
    ).toHaveLength(0);
    const stale = Expenses.update(
      blurred.model,
      Expenses.Message.AutosaveSettled({
        seq: seq2,
        editorKey: blurred.model.editor?.idempotencyKey ?? "",
        outcome: { _tag: "Stale" },
      }),
      ctx,
    );
    const reloaded = Expenses.update(stale.model, Expenses.Message.ClickedReloadAutosave(), ctx);
    expect(reloaded.commands?.length).toBe(1);

    // Autosave guards with workspace: null
    expect(
      Expenses.update(m, Expenses.Message.AutosaveDue({ seq: seq1 }), noWsCtx).commands ?? [],
    ).toHaveLength(0);
    expect(
      Expenses.update(m, Expenses.Message.BlurredEditor(), noWsCtx).commands ?? [],
    ).toHaveLength(0);
    expect(
      Expenses.update(settled.model, Expenses.Message.ClickedRetryAutosave(), noWsCtx).commands ??
        [],
    ).toHaveLength(0);
    expect(
      Expenses.update(stale.model, Expenses.Message.ClickedReloadAutosave(), noWsCtx).commands ??
        [],
    ).toHaveLength(0);

    // expenseSaveHandlers
    // Missing total on complete expense -> totalRequired error
    const noTotal = Expenses.update(
      loadedFull,
      Expenses.Message.ChangedEditorField({ field: "total", value: "" }),
      ctx,
    ).model;
    const missingTotalRes = Expenses.update(noTotal, Expenses.Message.SubmittedEditor(), ctx);
    expect(missingTotalRes.model.editor?.error).not.toBeNull();
    expect(missingTotalRes.commands ?? []).toHaveLength(0);

    // VAT mismatch on complete expense -> vatMismatch error
    const wrongTotal = Expenses.update(
      loadedFull,
      Expenses.Message.ChangedEditorField({ field: "total", value: "99999.00" }),
      ctx,
    ).model;
    const mismatchRes = Expenses.update(wrongTotal, Expenses.Message.SubmittedEditor(), ctx);
    expect(mismatchRes.model.editor?.error).not.toBeNull();
    expect(mismatchRes.commands ?? []).toHaveLength(0);

    // Valid submit -> saving: true + command
    const submitted = Expenses.update(loadedFull, Expenses.Message.SubmittedEditor(), ctx);
    expect(submitted.model.editor?.saving).toBe(true);
    expect(submitted.commands?.length).toBe(1);

    // Guard when already saving
    expect(
      Expenses.update(submitted.model, Expenses.Message.SubmittedEditor(), ctx).commands ?? [],
    ).toHaveLength(0);

    // FailedSave (staleRevision true & false) and guard when editor is null
    const baseFailure = failureFromUnknown(new Error("server error"));
    const failedStale = Expenses.update(
      submitted.model,
      Expenses.Message.FailedSave({
        failure: { ...baseFailure, staleRevision: true },
      }),
      ctx,
    );
    expect(failedStale.model.editor?.saving).toBe(false);
    expect(failedStale.model.editor?.error).not.toBeNull();

    const failedOther = Expenses.update(
      submitted.model,
      Expenses.Message.FailedSave({
        failure: { ...baseFailure, staleRevision: false },
      }),
      ctx,
    );
    expect(failedOther.model.editor?.error).toBe(
      "Something went wrong on our side. Please try again.",
    );
    expect(
      Expenses.update(
        initModel,
        Expenses.Message.FailedSave({
          failure: { ...baseFailure, staleRevision: false },
        }),
        ctx,
      ).model.editor,
    ).toBeNull();

    // SavedExpense -> clears editor and navigates
    const saved = Expenses.update(
      submitted.model,
      Expenses.Message.SavedExpense({ expense: SAMPLE_VIEW }),
      ctx,
    );
    expect(saved.model.editor).toBeNull();
    expect(saved.outMessage).toBeDefined();
  });

  test("new complete expense keeps ARES error visible and allows non-Czech manual IČO once complete", () => {
    const newRoute: Expenses.Route = { _tag: "ExpenseNew", ws: WS };
    const ctx = ctxFor({ route: newRoute, locale: "en" });
    let model = Expenses.init(newRoute, ctx).model;
    model = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "supplierIco", value: "12345678" }),
      ctx,
    ).model;
    expect(model.editor?.error).toBeNull();
    const lookedUp = Expenses.update(model, Expenses.Message.ClickedAresLookup(), ctx);
    expect(lookedUp.model.editor?.aresError).toBe("Enter a valid 8-digit Czech IČO.");
    let completed = Expenses.update(
      lookedUp.model,
      Expenses.Message.ChangedEditorField({ field: "total", value: "1210.00" }),
      ctx,
    ).model;
    completed = Expenses.update(
      completed,
      Expenses.Message.ChangedVatRow({ index: 0, field: "base", value: "1000.00" }),
      ctx,
    ).model;
    completed = Expenses.update(
      completed,
      Expenses.Message.ChangedVatRow({ index: 0, field: "vat", value: "210.00" }),
      ctx,
    ).model;
    const seq = completed.editor?.autosave.seq ?? 0;
    const due = Expenses.update(completed, Expenses.Message.AutosaveDue({ seq }), ctx);
    expect(due.model.editor?.autosave.status._tag).toBe("Saving");
    expect(due.commands?.length).toBe(1);
  });

  test("AddedVatRow uses text debounce and editor view renders error banner without dropping form sections", () => {
    const newRoute: Expenses.Route = { _tag: "ExpenseNew", ws: WS };
    const ctx = ctxFor({ route: newRoute, locale: "en" });
    let model = Expenses.init(newRoute, ctx).model;
    model = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "total", value: "3500.00" }),
      ctx,
    ).model;
    model = Expenses.update(
      model,
      Expenses.Message.ChangedVatRow({ index: 0, field: "base", value: "2000.00" }),
      ctx,
    ).model;
    model = Expenses.update(
      model,
      Expenses.Message.ChangedVatRow({ index: 0, field: "vat", value: "420.00" }),
      ctx,
    ).model;
    const added = Expenses.update(model, Expenses.Message.AddedVatRow(), ctx);
    expect(added.model.editor?.vatLines).toHaveLength(2);
    expect(added.model.editor?.autosave.status._tag).toBe("Dirty");
    expect(added.commands?.length).toBe(1);

    const seq = added.model.editor?.autosave.seq ?? 0;
    const due = Expenses.update(added.model, Expenses.Message.AutosaveDue({ seq }), ctx);
    expect(due.model.editor?.autosave.status._tag).toBe("ValidationError");
    expect(due.model.editor?.error).not.toBeNull();
  });
});

test("a search with a remaining expense page shows partial coverage instead of an empty workspace", async () => {
  const route: Expenses.Route = { _tag: "Expenses", ws: WS, query: { text: "Needle" } };
  const page = definePage("PartialExpenseSearch", {
    ...Expenses,
    init(path, ctx) {
      const { model } = Expenses.init(path, ctx);
      const loaded = Expenses.Message.LoadedList({
        seq: 1,
        items: [SAMPLE_SUMMARY],
        partialList: true,
      });
      return { model: Expenses.update(model, loaded, ctx).model };
    },
  });
  const result = await Effect.runPromise(
    HtmlServer.renderToHtml(page, ctxFor({ route, locale: "en" })).pipe(
      Effect.provide(testRunApi()),
    ),
  );
  expect(result.html).toContain("Results include only the expenses loaded so far.");
});

const pendingSave = () => {
  const route: Expenses.Route = { _tag: "Expenses", ws: WS, query: {} };
  const ctx = ctxFor({ route });
  const msg = Expenses.Message;
  const update = (model: Expenses.Model, message: Expenses.Message) =>
    Expenses.update(model, message, ctx);
  const pending = [
    {
      id: SAMPLE_VIEW.id,
      revision: null,
      intentIds: ["create"],
      attention: false,
      sync: "deferred" as const,
      payload: { ...SAMPLE_VIEW, supplier: null, vat: null, status: "incomplete" },
    },
  ];
  const loaded = update(Expenses.init(route, ctx).model, msg.PendingChanged({ pending }));
  const opened = update(loaded.model, msg.EditPending({ id: SAMPLE_VIEW.id }));
  const change = (value: string) => msg.ChangedEditorField({ field: "note", value });
  const edited = update(opened.model, change("Edited"));
  const save = update(edited.model, msg.BlurredEditor());
  const drained = msg.PendingChanged({ pending: [] });
  return { update, save, change, drained };
};

test("expenses matches a drained create by editor and save sequence and keeps trailing input", async () => {
  const { update, save, change, drained } = pendingSave();
  const reply = Expenses.Message.AutosaveConfirmed({
    editorKey: save.model.editor?.idempotencyKey ?? "",
    seq: save.model.editor?.autosave.seq ?? 0,
    expense: { ...SAMPLE_VIEW, revision: 3 },
  });
  const saved = update(update(save.model, drained).model, reply);
  expect(saved.model.editor).toMatchObject({
    id: SAMPLE_VIEW.id,
    revision: 3,
    autosave: { status: { _tag: "Saved" } },
  });
  const other = pendingSave().save.model;
  expect(update(other, reply).model.editor).toEqual(other.editor);
  const trailing = update(save.model, change("Latest"));
  const follow = update(trailing.model, reply);
  expect(update(follow.model, drained).model.editor?.note).toBe("Latest");
  const writes: RecordedWrite[] = [];
  await runCommand({ commands: follow.commands, store: queuingStore({ writes }) });
  expect(writes[0]?.input).toMatchObject({
    expenseId: SAMPLE_VIEW.id,
    expectedRevision: 3,
    payload: { note: "Latest" },
  });
});

test("expenses retains an interactive conflict in the outbox", async () => {
  const { save } = pendingSave();
  const discarded: string[] = [];
  const reply = await runCommand({
    commands: save.commands,
    store: {
      write: (kind) =>
        Effect.succeed({
          _tag: "Stale",
          intent: queuedIntent({
            kind,
            targetId: SAMPLE_VIEW.id,
            state: { _tag: "Stale", reason: "revisionChanged" },
          }),
          error: PreconditionFailed.make({ currentRevision: 4 }),
        }),
      discard: (_, id) =>
        Effect.sync(() => {
          discarded.push(id);
        }),
    },
  });
  expect(reply).toMatchObject({ _tag: "AutosaveSettled", outcome: { _tag: "Stale" } });
  expect(discarded).toEqual([]);
});

test("expenses uses its own replayed revision even if blur beats the outbox reply", async () => {
  const { update, save, change, drained } = pendingSave();
  const writes: RecordedWrite[] = [];
  const store: Partial<LocalStoreService> = {
    ...queuingStore({ writes, id: "edit" }),
    get: () =>
      Schema.decodeEffect(Schema.toCodecJson(ExpenseView))({
        ...SAMPLE_VIEW,
        variableSymbol: null,
        revision: 4,
      }).pipe(
        Effect.orDie,
        Effect.map((value) => ({ value, source: "cache" as const, pending: [] })),
      ),
  };
  const queued = update(
    save.model,
    await runCommand({ commands: save.commands, store: queuingStore({ writes, id: "edit" }) }),
  );
  const refresh = update(queued.model, drained);
  const changed = update(refresh.model, change("After reconnect"));
  const replay = await runCommand({ commands: refresh.commands, store });
  const adopted = update(changed.model, replay);
  expect(adopted.model.editor).toMatchObject({
    id: SAMPLE_VIEW.id,
    revision: 4,
    note: "After reconnect",
  });
  const assertBlur = async (beforeBlur: typeof changed) => {
    const next = update(beforeBlur.model, Expenses.Message.BlurredEditor());
    await runCommand({ commands: next.commands, store });
    expect(writes.at(-1)?.input).toMatchObject({ expenseId: SAMPLE_VIEW.id, expectedRevision: 4 });
  };
  await assertBlur(changed);
  await assertBlur(adopted);
});

describe("Expense variableSymbol & Bank Movement chip (ADR-0015)", () => {
  test("validates variableSymbol (1-10 digits) and includes it in payload", async () => {
    const route: Expenses.Route = { _tag: "ExpenseNew", ws: WS };
    const ctx = ctxFor({ route, locale: "en" });
    let model = Expenses.init(route, ctx).model;
    model = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "supplierName", value: "Alza.cz a.s." }),
      ctx,
    ).model;
    model = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "total", value: "1000" }),
      ctx,
    ).model;
    model = Expenses.update(
      model,
      Expenses.Message.ChangedVatRow({ index: 0, field: "base", value: "1000" }),
      ctx,
    ).model;
    model = Expenses.update(
      model,
      Expenses.Message.ChangedVatRow({ index: 0, field: "vat", value: "0" }),
      ctx,
    ).model;

    // Non-numeric or >10 digits fails validation
    const invalidVs = Expenses.update(
      model,
      Expenses.Message.ChangedEditorField({ field: "variableSymbol", value: "12345678901" }),
      ctx,
    ).model;
    const blocked = Expenses.update(invalidVs, Expenses.Message.SubmittedEditor(), ctx);
    expect(blocked.model.editor?.error).toContain("1 to 10 digits");
    expect(blocked.commands).toBeUndefined();

    // Valid 10-digit VS submits in payload
    const validVs = Expenses.update(
      invalidVs,
      Expenses.Message.ChangedEditorField({ field: "variableSymbol", value: "2026120441" }),
      ctx,
    ).model;
    const writes: RecordedWrite[] = [];
    const submitted = Expenses.update(validVs, Expenses.Message.SubmittedEditor(), ctx);
    expect(submitted.commands?.length).toBe(1);
    await runCommand({ commands: submitted.commands, store: queuingStore({ writes, id: "vs" }) });
    expect(writes.at(-1)?.input).toMatchObject({
      payload: { variableSymbol: "2026120441" },
    });
  });

  test("renders variableSymbol and linked Bank Movement chip on Expense detail", async () => {
    const expenseId = ExpenseId.make(SAMPLE_VIEW.id);
    const route: Expenses.Route = { _tag: "Expense", ws: WS, id: expenseId, mode: "view" };
    const ctx = ctxFor({ route, locale: "en" });
    const started = Expenses.init(route, ctx);
    const movementId = "0190a0a0-0000-7000-8000-000000000501";
    let model = Expenses.update(
      started.model,
      Expenses.Message.LoadedDetail({
        seq: 1,
        expense: { ...SAMPLE_VIEW, variableSymbol: "2026120441" },
      }),
      ctx,
    ).model;
    model = Expenses.update(
      model,
      Expenses.Message.LoadedPayments({
        seq: 1,
        payments: [
          {
            id: "0190a0a0-0000-7000-8000-000000000701",
            revision: 1,
            amount: { amount: "24200.00", currency: "CZK" },
            paidOn: "2026-12-15",
            method: "bank_transfer",
            note: null,
            bankMovementId: movementId,
            createdAt: "2026-12-15T10:00:00Z",
          },
        ],
      }),
      ctx,
    ).model;

    const Page = definePage("ExpenseVsDetail", {
      Route: Expenses.Route,
      Model: Expenses.Model,
      Message: Expenses.Message,
      init: () => ({ model }),
      update: () => ({ model }),
      view: Expenses.view,
      title: Expenses.title,
    });
    const html = (
      await Effect.runPromise(HtmlServer.renderToHtml(Page, ctx).pipe(Effect.provide(testRunApi())))
    ).html;
    expect(html).toContain("Variable symbol");
    expect(html).toContain("2026120441");
    expect(html).toContain(`/w/${WS}/bank-movements/${movementId}`);
    expect(html).toContain("expense-payment-movement-0190a0a0-0000-7000-8000-000000000701");
  });
});
