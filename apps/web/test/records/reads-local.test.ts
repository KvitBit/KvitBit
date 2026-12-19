import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { ExpenseId } from "@kvitbit/domain";
import * as Effect from "effect/Effect";
import type * as Schema from "effect/Schema";
import type { PageCommand } from "../../src/app/commands";
import * as Expenses from "../../src/page/records/expenses.etsx";
import * as PriceList from "../../src/page/records/price-list.etsx";
import * as Reports from "../../src/page/records/reports.etsx";
import { ctxFor, WS } from "../support";
import { testRunApi } from "../support/local-store";

const EXPENSE_ID = "0193a000-0000-7000-8000-000000000401";

const sent: Array<Request> = [];
let restoreFetch: () => void = () => undefined;
afterEach(() => {
  restoreFetch();
  sent.length = 0;
});

/** Answers every request with `body`, recording what the page sent. */
const serve = (body: Schema.Json, status = 200) => {
  const spy = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      (...[input, init]: Parameters<typeof fetch>) => {
        sent.push(new Request(input, init));
        return Promise.resolve(Response.json(body, { status }));
      },
      { preconnect: () => undefined },
    ),
  );
  restoreFetch = () => spy.mockRestore();
};

const run = <M>(command: PageCommand<M> | undefined) => {
  if (command?._tag !== "Effect") throw new Error("Expected a page effect command");
  return Effect.runPromise(command.effect.pipe(Effect.provide(testRunApi())));
};

const pathOf = (request: Request | undefined) => new URL(request?.url ?? "http://x/").pathname;

describe("records reads over LocalStore", () => {
  test("price list loads through the cached priceListItems read", async () => {
    serve([]);
    const route: PriceList.Route = { _tag: "PriceList", ws: WS };
    const { commands } = PriceList.init(route, ctxFor({ route }));
    const reply = await run(commands?.[0]);
    expect(reply._tag).toBe("LoadedItems");
    expect(pathOf(sent[0])).toEndWith("/price-list-items");
  });

  test("expenses list loads through the cached expenses read", async () => {
    serve({ items: [], nextCursor: null });
    const route: Expenses.Route = { _tag: "Expenses", ws: WS, query: {} };
    const { commands } = Expenses.init(route, ctxFor({ route }));
    const reply = await run(commands?.[0]);
    expect(reply._tag).toBe("LoadedList");
    expect(pathOf(sent[0])).toEndWith("/expenses");
  });

  test("an expense detail loads through the cached expenses get", async () => {
    serve({
      id: EXPENSE_ID,
      revision: 1,
      status: "complete",
      supplier: null,
      supplierDocumentNumber: null,
      variableSymbol: null,
      issuedOn: null,
      taxableSupplyOn: null,
      dueOn: null,
      currency: "CZK",
      total: "100",
      vat: null,
      totals: null,
      selfAssessed: [],
      fx: null,
      totalCzk: "100",
      deductibility: "full",
      deductibleVat: null,
      deductibleVatCzk: null,
      category: null,
      tags: [],
      note: null,
      attachments: [],
      payment: { settlement: "unpaid", paid: null, payments: 0 },
      createdAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    });
    const route: Expenses.Route = {
      _tag: "Expense",
      ws: WS,
      id: ExpenseId.make(EXPENSE_ID),
      mode: "view",
    };
    const { commands } = Expenses.init(route, ctxFor({ route }));
    const reply = await run(commands?.[0]);
    expect(reply._tag).toBe("LoadedDetail");
    expect(pathOf(sent[0])).toEndWith(`/expenses/${EXPENSE_ID}`);
  });

  test("the reports archive export starts online through settle", async () => {
    serve(
      {
        id: "0193a000-0000-7000-8000-000000000501",
        status: "running",
        createdAt: "2026-12-08T00:00:00.000Z",
        readyAt: null,
        expiresAt: null,
        sizeBytes: null,
      },
      202,
    );
    const route: Reports.Route = { _tag: "Reports", ws: WS, report: "cashflow", period: "2026" };
    const ctx = ctxFor({ route });
    const { model } = Reports.init(route, ctx);
    const started = Reports.update(model, Reports.Message.RequestedArchive(), ctx);
    const reply = await run(started.commands?.[0]);
    expect(reply._tag).toBe("ReceivedArchive");
    expect(sent[0]?.method).toBe("POST");
    expect(pathOf(sent[0])).toEndWith("/exports");
  });
});
