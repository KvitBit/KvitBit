import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import { CurrencyCode, IsoDate } from "../src/contract";
import { documentDifferences, isSimilarDocument, overpayment, splitPayments } from "../src/engines";

const money = (amount: string, currency = "CZK") => ({
  amount: BigDecimal.fromStringUnsafe(amount),
  currency: CurrencyCode.make(currency),
});
const paid = (amount: string, paidOn: string) => ({
  amount: money(amount),
  paidOn: IsoDate.make(paidOn),
});
const imported = (...rows: ReadonlyArray<ReturnType<typeof paid>>) =>
  Arr.map(rows, (row, index) => ({ ...row, key: `p${index}` }));
const existing = (...rows: ReadonlyArray<ReturnType<typeof paid>>) =>
  Arr.map(rows, (row, index) => ({ ...row, id: index }));
const effects = (result: ReturnType<typeof splitPayments<number>>) =>
  Arr.map(result.matches, ({ effect, existing: id }) => [effect, id]);

test("each existing payment accounts for one imported payment", () => {
  const split = splitPayments({
    imported: imported(paid("100", "2026-05-02"), paid("100", "2026-05-02")),
    existing: existing(paid("100.00", "2026-05-02")),
    outstanding: money("150"),
  });
  expect(effects(split)).toEqual([
    ["already_recorded", 0],
    ["add", null],
  ]);
  expect(BigDecimal.format(split.outstandingAfter.amount)).toBe("50");
});

test("an exact match is found before a near one, whatever the order in the file", () => {
  const split = splitPayments({
    imported: imported(paid("100", "2026-05-09"), paid("100", "2026-05-02")),
    existing: existing(paid("100", "2026-05-02"), paid("100", "2026-06-30")),
    outstanding: money("0"),
  });
  expect(effects(split)).toEqual([
    ["review", 1],
    ["already_recorded", 0],
  ]);
});

test("the closest date is offered when only the amount agrees", () => {
  const split = splitPayments({
    imported: imported(paid("100", "2026-05-09")),
    existing: existing(paid("100", "2026-04-01"), paid("100", "2026-05-11")),
    outstanding: money("0"),
  });
  expect(effects(split)).toEqual([["review", 1]]);
});

test("payments above what is left are held, and what is left counts the ones before", () => {
  const split = splitPayments<number>({
    imported: imported(
      paid("60", "2026-05-01"),
      paid("60", "2026-05-02"),
      paid("40", "2026-05-03"),
    ),
    existing: [],
    outstanding: money("100"),
  });
  expect(effects(split)).toEqual([
    ["add", null],
    ["review", null],
    ["add", null],
  ]);
  expect(BigDecimal.isZero(split.outstandingAfter.amount)).toBe(true);
});

test("another currency neither matches nor overpays", () => {
  const euro = { ...paid("100", "2026-05-02"), amount: money("100", "EUR"), key: "p" };
  const split = splitPayments({
    imported: [euro],
    existing: existing(paid("100", "2026-05-02")),
    outstanding: money("10"),
  });
  expect(effects(split)).toEqual([["add", null]]);
  expect(split.outstandingAfter).toEqual(money("10"));
  expect(overpayment({ amount: euro.amount, outstanding: money("1") })).toBeNull();
});

const facts = {
  number: "A-1",
  customer: "c1",
  issuedOn: IsoDate.make("2026-05-01"),
  dueOn: IsoDate.make("2026-05-15"),
  total: money("100"),
};

test("documents are similar on customer, currency, total and issue date alone", () => {
  const same = {
    ...facts,
    number: "B-2",
    dueOn: IsoDate.make("2026-06-01"),
    total: money("100.00"),
  };
  expect(isSimilarDocument({ imported: facts, existing: same })).toBe(true);
  expect(documentDifferences({ imported: facts, existing: same })).toEqual(["number", "dueOn"]);
  for (const change of [
    { customer: "c2" },
    { issuedOn: IsoDate.make("2026-05-02") },
    { total: money("100", "EUR") },
    { total: money("100.01") },
  ])
    expect(isSimilarDocument({ imported: facts, existing: { ...same, ...change } })).toBe(false);
});
