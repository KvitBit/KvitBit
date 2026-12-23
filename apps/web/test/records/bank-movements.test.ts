import { describe, expect, it as test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { BankMovementId } from "@kvitbit/domain/contract";
import { createSend, renderActions, type Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Api } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { failureOf } from "../../src/app/api";
import { type PageCommand, RunApi } from "../../src/app/commands";
import * as Remote from "../../src/app/remote";
import * as BankMovements from "../../src/page/records/bank-movements";
import {
  type BankMovementSummaryRec,
  type BankMovementViewRec,
  buildAllocationInputs,
  proportionPercents,
} from "../../src/page/records/bank-movements-shared";
import type { Markup } from "../../src/ui/html";
import { mockWire, run } from "../public/wire";
import { ctxFor, WS } from "../support";

const renderText = async (view: (send: Send<BankMovements.Message>) => Markup): Promise<string> => {
  const fixture = Html.component({
    name: "BankMovementsFixture",
    model: Schema.Null,
    message: BankMovements.Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, view(createSend(Symbol("test")))),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

const isNamedOperation = Schema.is(Schema.Struct({ name: Schema.String }));
const operationName = (command: PageCommand<BankMovements.Message>) =>
  command._tag === "Effect" && command.name === RunApi.key && isNamedOperation(command.args)
    ? command.args.name
    : command.name;

const commandNamed = (
  commands: ReadonlyArray<PageCommand<BankMovements.Message>> | undefined,
  name: string,
) =>
  Option.getOrUndefined(
    Arr.findFirst(commands ?? [], (c) => operationName(c) === `BankMovements.${name}`),
  );

/** Applies the store's Cache notice: reloads the detail and lands the reply. */
const reloaded = async (model: BankMovements.Model, ctx: ReturnType<typeof ctxFor>) => {
  const reload = BankMovements.update(model, BankMovements.Message.CacheChanged(), ctx);
  const loaded = await run(commandNamed(reload.commands, "Get"));
  return BankMovements.update(reload.model, loaded, ctx).model.detail;
};

const MOVEMENT_ID = BankMovementId.make("0190a0a0-0000-7000-8000-000000000501");
const ACCOUNT_ID = "0190a0a0-0000-7000-8000-000000000201";
const DOC_A_ID = "0190a0a0-0000-7000-8000-000000000601";
const DOC_B_ID = "0190a0a0-0000-7000-8000-000000000602";
const PAY_A_ID = "0190a0a0-0000-7000-8000-000000000701";

const SAMPLE_SUMMARY: BankMovementSummaryRec = {
  id: MOVEMENT_ID,
  bankAccountId: ACCOUNT_ID,
  bankProvider: "fio",
  direction: "in",
  amount: { amount: "35000.00", currency: "CZK" },
  allocatedAmount: { amount: "20000.00", currency: "CZK" },
  ignoredAmount: { amount: "0.00", currency: "CZK" },
  remainingAmount: { amount: "15000.00", currency: "CZK" },
  bookedOn: "2026-12-16",
  variableSymbol: "20260039",
  counterpartyAccount: "9876543211/2010",
  counterpartyName: "Acme Czech s.r.o.",
  message: "Faktura 2026-0039 + zaloha",
  status: "partially_matched",
  reviewReason: "ambiguous_match",
  linkedCount: 1,
  primaryTargetLabel: "2026-0039",
  revision: 3,
};

const SAMPLE_DETAIL: BankMovementViewRec = {
  ...SAMPLE_SUMMARY,
  constantSymbol: "0308",
  specificSymbol: null,
  providerRef: "10000000002",
  ignoreReason: null,
  allocations: [
    {
      paymentId: PAY_A_ID,
      targetKind: "document",
      targetId: DOC_A_ID,
      targetLabel: "2026-0039",
      documentKind: "invoice",
      counterpartyName: "Acme Czech s.r.o.",
      amount: { amount: "20000.00", currency: "CZK" },
      paidOn: "2026-12-16",
      taxDocumentId: null,
    },
  ],
  candidates: [
    {
      targetKind: "document",
      targetId: DOC_B_ID,
      label: "ZF-2026-0014",
      documentKind: "proforma",
      counterpartyName: "Acme Czech s.r.o.",
      variableSymbol: "20260014",
      total: { amount: "12000.00", currency: "CZK" },
      outstanding: { amount: "12000.00", currency: "CZK" },
      dueOn: "2026-12-25",
      reason: "amount_match",
    },
  ],
  possibleDuplicate: {
    paymentId: "0190a0a0-0000-7000-8000-000000000799",
    targetKind: "document",
    targetId: DOC_A_ID,
    targetLabel: "2026-0039",
    amount: { amount: "35000.00", currency: "CZK" },
    paidOn: "2026-12-15",
    method: "bank_transfer",
  },
};

const WIRE_MATCHED_DETAIL = {
  id: MOVEMENT_ID,
  bankAccountId: ACCOUNT_ID,
  bankProvider: "fio",
  direction: "in",
  amount: { amount: "35000.00", currency: "CZK" },
  allocatedAmount: { amount: "32000.00", currency: "CZK" },
  ignoredAmount: { amount: "3000.00", currency: "CZK" },
  remainingAmount: { amount: "0.00", currency: "CZK" },
  bookedOn: "2026-12-16",
  variableSymbol: "20260039",
  constantSymbol: "0308",
  specificSymbol: null,
  counterpartyAccount: "9876543211/2010",
  counterpartyName: "Acme Czech s.r.o.",
  message: "Faktura 2026-0039 + zaloha",
  providerRef: "10000000002",
  status: "matched",
  reviewReason: null,
  ignoreReason: "Bank fee rounding",
  linkedCount: 2,
  primaryTargetLabel: "2026-0039",
  revision: 4,
  createdAt: "2026-12-16T08:00:00Z",
  updatedAt: "2026-12-16T09:00:00Z",
  allocations: [
    {
      paymentId: PAY_A_ID,
      targetKind: "document",
      targetId: DOC_A_ID,
      targetLabel: "2026-0039",
      documentKind: "invoice",
      counterpartyName: "Acme Czech s.r.o.",
      amount: { amount: "20000.00", currency: "CZK" },
      paidOn: "2026-12-16",
      taxDocumentId: null,
    },
  ],
  candidates: [],
  possibleDuplicate: null,
};

describe("Bank Movements list & detail UI (ADR-0015)", () => {
  test("list renders filters, direction badges, VS, remaining amount, and navigates on filter click", async () => {
    const route: BankMovements.Route = { _tag: "BankMovements", ws: WS, query: {} };
    const ctx = ctxFor({ route, locale: "en" });
    const started = BankMovements.init(route, ctx);
    expect(Arr.map(started.commands ?? [], operationName)).toEqual([
      "BankMovements.LoadAccounts",
      "BankMovements.List",
    ]);

    let model = BankMovements.update(
      started.model,
      BankMovements.Message.LoadedAccounts({
        seq: Remote.seqOf(started.model.accounts),
        items: [{ id: ACCOUNT_ID, label: "Fio CZK", currency: "CZK" }],
      }),
      ctx,
    ).model;
    model = BankMovements.update(
      model,
      BankMovements.Message.LoadedList({
        seq: Remote.seqOf(started.model.list),
        items: [SAMPLE_SUMMARY],
      }),
      ctx,
    ).model;

    const html = await renderText((send) => BankMovements.view(model, ctx, send));
    expect(html).toContain("Acme Czech s.r.o.");
    expect(html).toContain("20260039");
    expect(html).toContain("Fio CZK");
    expect(html).toContain("Partially matched");

    const statusNav = BankMovements.update(
      model,
      BankMovements.Message.SelectedStatusFilter({ status: "unmatched" }),
      ctx,
    );
    expect(statusNav.outMessage).toEqual({
      _tag: "Navigate",
      path: `/w/${WS}/bank-movements?status=unmatched`,
      replace: true,
    });

    const dirNav = BankMovements.update(
      model,
      BankMovements.Message.SelectedDirectionFilter({ direction: "in" }),
      ctx,
    );
    expect(dirNav.outMessage).toEqual({
      _tag: "Navigate",
      path: `/w/${WS}/bank-movements?direction=in`,
      replace: true,
    });
  });

  test("detail renders proportion bar, possible duplicate banner, linked payments, and split allocation", async () => {
    const route: BankMovements.Route = { _tag: "BankMovement", ws: WS, id: MOVEMENT_ID };
    const ctx = ctxFor({ route, locale: "en" });
    const started = BankMovements.init(route, ctx);
    const loaded = BankMovements.update(
      started.model,
      BankMovements.Message.LoadedDetail({
        seq: Remote.seqOf(started.model.detail),
        movement: SAMPLE_DETAIL,
      }),
      ctx,
    ).model;

    const pct = proportionPercents(SAMPLE_DETAIL, 12000);
    expect(Math.round(pct.linked)).toBe(57);
    expect(Math.round(pct.staged)).toBe(34);
    expect(Math.round(pct.remaining)).toBe(9);

    // Stage candidate and verify validation
    const staged = BankMovements.update(
      loaded,
      BankMovements.Message.AddedStagedTarget({
        targetKind: "document",
        targetId: DOC_B_ID,
        label: "ZF-2026-0014",
        sublabel: "Acme Czech s.r.o.",
        suggestedAmount: "12000.00",
      }),
      ctx,
    ).model;
    expect(staged.staged).toHaveLength(1);
    expect(staged.staged[0]?.amount).toBe("12000.00");

    const html = await renderText((send) => BankMovements.view(staged, ctx, send));
    expect(html).toContain("bm-duplicate-banner");
    expect(html).toContain("ZF-2026-0014");
    expect(html).toContain("2026-0039");
    expect(html).toContain("Ignore remainder");

    // Reject amounts exceeding remaining
    const tooHigh = BankMovements.update(
      staged,
      BankMovements.Message.ChangedStagedAmount({ index: 0, value: "99999" }),
      ctx,
    ).model;
    const failedValidation = BankMovements.update(
      tooHigh,
      BankMovements.Message.ClickedAllocate(),
      ctx,
    );
    expect(failedValidation.model.allocationError).toContain("exceeds remaining");
    expect(failedValidation.commands).toBeUndefined();

    expect(
      buildAllocationInputs(
        [
          {
            targetKind: "document",
            targetId: DOC_B_ID,
            label: "x",
            sublabel: null,
            amount: "0",
            note: "",
          },
        ],
        "CZK",
        "15000.00",
      )._tag,
    ).toBe("InvalidAmount");
  });

  test("submits split allocation with If-Match and Idempotency-Key and preserves key on PendingSync", async () => {
    const route: BankMovements.Route = { _tag: "BankMovement", ws: WS, id: MOVEMENT_ID };
    const ctx = ctxFor({ route, locale: "en" });
    const started = BankMovements.init(route, ctx);
    let model = BankMovements.update(
      started.model,
      BankMovements.Message.LoadedDetail({
        seq: Remote.seqOf(started.model.detail),
        movement: SAMPLE_DETAIL,
      }),
      ctx,
    ).model;
    model = BankMovements.update(
      model,
      BankMovements.Message.AddedStagedTarget({
        targetKind: "document",
        targetId: DOC_B_ID,
        label: "ZF-2026-0014",
        sublabel: "Acme Czech s.r.o.",
        suggestedAmount: "12000.00",
      }),
      ctx,
    ).model;

    const originalKey = model.allocateKey;
    const pendingSyncFailed = BankMovements.update(
      model,
      BankMovements.Message.FailedAllocate({ failure: failureOf(Api.UiError.pendingSync) }),
      ctx,
    ).model;
    expect(pendingSyncFailed.allocateKey).toBe(originalKey);
    expect(pendingSyncFailed.actionFailure?.tag).toBe("PendingSync");
    const pendingHtml = await renderText((send) =>
      BankMovements.view(pendingSyncFailed, ctx, send),
    );
    expect(pendingHtml).toContain("bm-retry-allocate");

    const captured: Array<{
      readonly ifMatch: string | null;
      readonly idempotency: string | null;
    }> = [];
    const fetch = mockWire((req) => {
      captured.push({
        ifMatch: req.headers.get("if-match"),
        idempotency: req.headers.get("idempotency-key"),
      });
      return Response.json(WIRE_MATCHED_DETAIL);
    });
    try {
      const submit = BankMovements.update(
        pendingSyncFailed,
        BankMovements.Message.ClickedAllocate(),
        ctx,
      );
      const reply = await run(commandNamed(submit.commands, "Allocate"));
      expect(reply._tag).toBe("AllocatedMovement");
      expect(captured[0]).toEqual({ ifMatch: '"3"', idempotency: originalKey });
      const settled = BankMovements.update(submit.model, reply, ctx);
      expect(settled.model.staged).toEqual([]);
      expect(settled.model.allocateKey).not.toBe(originalKey);
      // Write-through confirmed the reply into the store; its Cache notice reloads the detail.
      expect(settled.model.detail).toEqual(pendingSyncFailed.detail);
      expect(Remote.dataOf(await reloaded(settled.model, ctx))?.status).toBe("matched");
    } finally {
      fetch.mockRestore();
    }
  });

  test("ignoreRemainder and reopen send If-Match and update detail", async () => {
    const route: BankMovements.Route = { _tag: "BankMovement", ws: WS, id: MOVEMENT_ID };
    const ctx = ctxFor({ route, locale: "en" });
    const started = BankMovements.init(route, ctx);
    const loaded = BankMovements.update(
      started.model,
      BankMovements.Message.LoadedDetail({
        seq: Remote.seqOf(started.model.detail),
        movement: SAMPLE_DETAIL,
      }),
      ctx,
    ).model;

    const urls: Array<string> = [];
    const fetch = mockWire((req) => {
      urls.push(req.url);
      return Response.json(
        Str.endsWith("/reopen")(req.url)
          ? {
              ...WIRE_MATCHED_DETAIL,
              status: "partially_matched",
              ignoredAmount: { amount: "0.00", currency: "CZK" },
              remainingAmount: { amount: "3000.00", currency: "CZK" },
              revision: 5,
            }
          : WIRE_MATCHED_DETAIL,
      );
    });

    try {
      let state = BankMovements.update(
        loaded,
        BankMovements.Message.OpenedIgnoreDialog({ mode: "ignoreRemainder" }),
        ctx,
      ).model;
      state = BankMovements.update(
        state,
        BankMovements.Message.ChangedIgnoreReason({ value: "Bank fee rounding" }),
        ctx,
      ).model;
      const ignoreDialogHtml = await renderText((send) => BankMovements.view(state, ctx, send));
      expect(ignoreDialogHtml).toContain("kb-bm-ignore-dialog");

      const removeOpen = BankMovements.update(
        loaded,
        BankMovements.Message.RequestedRemovePayment({
          paymentId: "pay-1",
          targetKind: "document",
          targetId: DOC_A_ID,
        }),
        ctx,
      ).model;
      const removeDialogHtml = await renderText((send) =>
        BankMovements.view(removeOpen, ctx, send),
      );
      expect(removeDialogHtml).toContain("kb-bm-remove-payment-dialog");

      const ignoreStep = BankMovements.update(state, BankMovements.Message.ConfirmedIgnore(), ctx);
      const ignoreReply = await run(commandNamed(ignoreStep.commands, "IgnoreRemainder"));
      expect(ignoreReply._tag).toBe("UpdatedMovement");
      const ignoredModel = BankMovements.update(ignoreStep.model, ignoreReply, ctx).model;
      expect(ignoredModel.mutating).toBe(false);
      const refreshed = await reloaded(ignoredModel, ctx);
      expect(Remote.dataOf(refreshed)?.status).toBe("matched");

      const reopenStep = BankMovements.update(
        ignoredModel,
        BankMovements.Message.ClickedReopen(),
        ctx,
      );
      const reopenReply = await run(commandNamed(reopenStep.commands, "Reopen"));
      expect(reopenReply._tag).toBe("UpdatedMovement");
      expect(urls[0]).toContain("/ignore-remainder");
      expect(urls.at(-1)).toContain("/reopen");
    } finally {
      fetch.mockRestore();
    }
  });

  test("target search decodes wire-string DocumentSummary amounts and filters out paid documents", async () => {
    const route: BankMovements.Route = { _tag: "BankMovement", ws: WS, id: MOVEMENT_ID };
    const ctx = ctxFor({ route, locale: "en" });
    const started = BankMovements.init(route, ctx);
    const loaded = BankMovements.update(
      started.model,
      BankMovements.Message.LoadedDetail({
        seq: Remote.seqOf(started.model.detail),
        movement: SAMPLE_DETAIL,
      }),
      ctx,
    ).model;
    const typed = BankMovements.update(
      loaded,
      BankMovements.Message.ChangedTargetSearch({ value: "2026-0002" }),
      ctx,
    ).model;

    const fetch = mockWire(() =>
      Response.json({
        items: [
          {
            id: DOC_A_ID,
            kind: "invoice",
            number: "2026-0001",
            status: "issued",
            locked: false,
            settlement: "paid",
            overdue: false,
            revision: 2,
            contact: { id: "0190a0a0-0000-7000-8000-000000000901", name: "Paid Client s.r.o." },
            issuedOn: "2026-12-18",
            dueOn: "2027-01-01",
            total: { amount: "4200", currency: "CZK" },
          },
          {
            id: DOC_B_ID,
            kind: "invoice",
            number: "2026-0002",
            status: "issued",
            locked: false,
            settlement: "unpaid",
            overdue: false,
            revision: 2,
            contact: { id: "0190a0a0-0000-7000-8000-000000000901", name: "Open Client s.r.o." },
            issuedOn: "2026-12-18",
            dueOn: "2027-01-01",
            total: { amount: "1500", currency: "CZK" },
          },
        ],
        nextCursor: null,
      }),
    );

    try {
      const submitted = BankMovements.update(
        typed,
        BankMovements.Message.SubmittedTargetSearch(),
        ctx,
      );
      const reply = await run(commandNamed(submitted.commands, "SearchDocs"));
      expect(reply._tag).toBe("LoadedTargetResults");
      const withResults = BankMovements.update(submitted.model, reply, ctx).model;
      expect(Remote.dataOf(withResults.targetResults)).toEqual([
        {
          targetKind: "document",
          targetId: DOC_B_ID,
          label: "2026-0002",
          sublabel: "Open Client s.r.o.",
          suggestedAmount: "1500",
          currency: "CZK",
        },
      ]);
      const html = await renderText((send) => BankMovements.view(withResults, ctx, send));
      expect(html).toContain(`data-testid="bm-add-search-target-${DOC_B_ID}"`);
    } finally {
      fetch.mockRestore();
    }
  });
});
