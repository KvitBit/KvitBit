import { describe, expect, test } from "bun:test";
import * as Schema from "effect/Schema";
import { decimal2, expectedInvoice, InvoiceSchema, PaymentsSchema, persistedInvoice } from "./seed";
import {
  type FixtureInvoice,
  SYNTHETIC_INVOICES,
  SYNTHETIC_OUTPUT_VAT,
  SYNTHETIC_RECEIVABLES,
} from "./synthetic-business";

const cents = (amount: string): number => Math.round(Number(amount) * 100);
const sum = (amounts: ReadonlyArray<string>): number =>
  amounts.reduce((total, amount) => total + cents(amount), 0);
const RATES = { standard: 21, reduced: 12, reverse_charge: 0, outside_scope: 0 } as const;

const invoiceNamed = (key: string): FixtureInvoice => {
  const invoice = SYNTHETIC_INVOICES.find((candidate) => candidate.key === key);
  if (invoice === undefined) throw new Error(`No fixture invoice ${key}`);
  return invoice;
};

describe("synthetic fixture data", () => {
  test.each([...SYNTHETIC_INVOICES])(
    "$key adds up",
    ({ lines, expected, payments, outstanding }) => {
      for (const bucket of expected.buckets) {
        const base = lines
          .filter((line) => line.vat === bucket.treatment)
          .reduce((total, line) => total + Number(line.quantity) * cents(line.unitPrice), 0);
        expect(cents(bucket.base)).toBe(base);
        expect(Number(bucket.rate)).toBe(RATES[bucket.treatment]);
        expect(cents(bucket.vat)).toBe(Math.round((base * RATES[bucket.treatment]) / 100));
        expect(cents(bucket.gross)).toBe(base + cents(bucket.vat));
      }
      expect(new Set(expected.buckets.map(({ treatment }) => treatment))).toEqual(
        new Set(lines.map(({ vat }) => vat)),
      );
      expect(cents(expected.net)).toBe(sum(expected.buckets.map(({ base }) => base)));
      expect(cents(expected.vat)).toBe(sum(expected.buckets.map(({ vat }) => vat)));
      expect(cents(expected.gross)).toBe(cents(expected.net) + cents(expected.vat));
      expect(cents(outstanding ?? "0")).toBe(
        cents(expected.gross) - sum(payments.map(({ amount }) => amount)),
      );
    },
  );

  test("report totals cover every invoice", () => {
    const open = SYNTHETIC_INVOICES.flatMap((invoice) =>
      invoice.outstanding === null ? [] : [{ ...invoice, owed: invoice.outstanding }],
    );
    const late = open.filter(({ expected }) => expected.overdue);
    expect(sum(open.map(({ owed }) => owed))).toBe(cents(SYNTHETIC_RECEIVABLES.total));
    expect(sum(late.map(({ owed }) => owed))).toBe(cents(SYNTHETIC_RECEIVABLES.overdue.total));
    expect(late).toHaveLength(SYNTHETIC_RECEIVABLES.overdue.count);
    expect(sum(SYNTHETIC_INVOICES.map(({ expected }) => expected.vat))).toBe(
      cents(SYNTHETIC_OUTPUT_VAT),
    );
  });
});

describe("persisted invoice comparison", () => {
  const czk = (amount: string) => ({ currency: "CZK", amount });
  const view = (amounts: { readonly vat: string }) =>
    Schema.decodeUnknownSync(InvoiceSchema)({
      kind: "invoice",
      status: "issued",
      settlement: "partially_paid",
      overdue: true,
      dates: { issuedOn: "2026-02-09", taxableSupplyOn: "2026-02-09", dueOn: "2026-02-23" },
      totals: {
        net: czk("3000.05"),
        vat: czk(amounts.vat),
        gross: czk("3450.06"),
        buckets: [
          {
            treatment: "standard",
            ratePercent: "21",
            base: "1000.05",
            vat: "210.01",
            gross: "1210.06",
          },
          { treatment: "reduced", ratePercent: "12", base: "2000", vat: "240", gross: "2240" },
        ],
      },
    });
  // The API may list payments in any order.
  const payments = Schema.decodeUnknownSync(PaymentsSchema)([
    { amount: czk("450.06"), paidOn: "2026-03-02" },
    { amount: czk("1000"), paidOn: "2026-02-20" },
  ]);
  const expected = expectedInvoice(invoiceNamed("overdue-partial-mixed"));

  test("accepts the API's wire form", () => {
    expect<unknown>(persistedInvoice(view({ vat: "450.01" }), payments)).toEqual(expected);
  });

  test("rejects a one-haléř VAT difference and a missing payment", () => {
    expect<unknown>(persistedInvoice(view({ vat: "450.02" }), payments)).not.toEqual(expected);
    expect<unknown>(persistedInvoice(view({ vat: "450.01" }), payments.slice(1))).not.toEqual(
      expected,
    );
  });

  test("pads decimals without rounding extra precision away", () => {
    expect(["2100", "0.5", "-3.25", "1.005"].map(decimal2)).toEqual([
      "2100.00",
      "0.50",
      "-3.25",
      "1.005",
    ]);
  });
});
