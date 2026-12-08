import { describe, expect, test } from "bun:test";
import type { TaxRegime } from "@kvitbit/domain/contract";
import { IsoDate } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import { purchasesOf, salesOf, total } from "../../../../src/modules/reports/epo/ledger";
import { periodOf } from "../../../../src/modules/reports/epo/period";
import { bucket, d, docId, document, EUR, expense, fx, s } from "../fixtures";

const NOV = periodOf({ year: 2026, month: 11 });
const payer = (): TaxRegime => "vat_payer";

describe("sales", () => {
  test("issued tax documents taxed in the period, by treatment, in CZK", () => {
    const sales = salesOf(
      [
        document(1, {
          buckets: [
            bucket("standard", "21", "1000", "210"),
            bucket("reduced", "12", "500", "60"),
            bucket("outside_scope", "0", "300", "0"),
          ],
        }),
        document(2, { kind: "proforma", taxPoint: null }),
        document(3, { status: "cancelled" }),
        document(4, { taxPoint: IsoDate.make("2026-12-01") }),
        document(5, {
          currency: EUR,
          fx: fx("25"),
          counterparty: { dic: "DE123456789", ico: null, country: "DE" },
          buckets: [bucket("reverse_charge", "0", "100", "0")],
        }),
      ],
      NOV,
    );
    expect(EffectArray.map(sales, (x) => x.id)).toEqual([docId(1), docId(5)]);
    const [domestic, eu] = sales;
    expect(domestic?.standard.base.pipe(s)).toBe("1000");
    expect(domestic?.standard.vat.pipe(s)).toBe("210");
    expect(domestic?.reduced.vat.pipe(s)).toBe("60");
    expect(domestic?.outsideScope.pipe(s)).toBe("300");
    expect(domestic?.buyer).toEqual({
      name: "Odběratel s.r.o.",
      vatId: { country: "CZ", number: "12345678" },
      origin: "domestic",
    });
    expect(domestic?.limitGross.pipe(s)).toBe("2070");
    expect(eu?.reverseCharge.pipe(s)).toBe("2500");
    expect(eu?.buyer.origin).toBe("eu");
    expect(eu?.limitGross.pipe(s)).toBe("2500");
  });

  test("a Final Invoice nets its advances; a Credit Note is limited by its original", () => {
    const [fi, cn] = salesOf(
      [
        document(1, {
          finalInvoice: true,
          buckets: [bucket("standard", "21", "20000", "4200")],
          advanceDeductions: [bucket("standard", "21", "15000", "3150")],
        }),
        document(2, {
          kind: "credit_note",
          buckets: [bucket("standard", "21", "-1000", "-210")],
          corrects: { id: docId(9), number: "2026-0009", gross: d("24200") },
        }),
      ],
      NOV,
    );
    expect(fi?.standard.base.pipe(s)).toBe("5000");
    expect(fi?.standard.vat.pipe(s)).toBe("1050");
    expect(fi?.limitGross.pipe(s)).toBe("24200");
    expect(cn?.standard.base.pipe(s)).toBe("-1000");
    expect(cn?.limitGross.pipe(s)).toBe("24200");
    expect(cn?.label).toBe("2026-0002");
  });
});

describe("purchases", () => {
  test("domestic input VAT: deductible share for a payer, none otherwise", () => {
    const row = expense(1, {
      buckets: [bucket("standard", "21", "1000", "210"), bucket("reduced", "12", "100", "12")],
      deductiblePercent: 50,
    });
    const [claimed] = purchasesOf([row], NOV, payer);
    expect(claimed?.standard.vat.pipe(s)).toBe("210");
    expect(claimed?.standard.deductible.pipe(s)).toBe("105");
    expect(claimed?.reduced.deductible.pipe(s)).toBe("6");
    expect(claimed?.proportional).toBe(true);
    expect(claimed?.supplier.origin).toBe("domestic");
    expect(claimed?.limitGross.pipe(s)).toBe("1322");
    const [unclaimed] = purchasesOf([row], NOV, () => "non_vat_payer");
    expect(unclaimed?.standard.deductible.pipe(s)).toBe("0");
  });

  test("self-assessed VAT: EU services, EU goods, domestic reverse charge", () => {
    const rows = [
      expense(1, {
        supplier: { contactId: null, name: "Cloud Ltd", dic: "IE6388047V" },
        currency: EUR,
        fx: fx("25"),
        buckets: [bucket("reverse_charge", "0", "40", "0")],
        selfAssessed: [bucket("standard", "21", "40", "8.4", "210")],
      }),
      expense(2, {
        supplier: { contactId: null, name: "Teile GmbH", dic: "DE123456789" },
        buckets: [bucket("exempt_intra_eu_goods", "0", "5000", "0")],
        selfAssessed: [bucket("standard", "21", "5000", "1050")],
      }),
      expense(3, {
        supplier: { contactId: null, name: "Stavba s.r.o.", dic: "CZ11111111" },
        buckets: [bucket("reverse_charge", "0", "20000", "0")],
        selfAssessed: [bucket("standard", "21", "20000", "4200")],
      }),
      expense(4, {
        supplier: null,
        buckets: [bucket("reverse_charge", "0", "100", "0")],
        selfAssessed: [bucket("standard", "21", "100", "21")],
      }),
      expense(5, { taxPoint: IsoDate.make("2026-10-31") }),
    ];
    const purchases = purchasesOf(rows, NOV, payer);
    expect(EffectArray.map(purchases, (p) => [p.supplier.origin, p.goods])).toEqual([
      ["eu", false],
      ["eu", true],
      ["domestic", false],
      ["eu", false],
    ]);
    const [cloud] = purchases;
    expect(cloud?.selfAssessedStandard.base.pipe(s)).toBe("1000");
    expect(cloud?.selfAssessedStandard.vat.pipe(s)).toBe("210");
    expect(cloud?.selfAssessedStandard.deductible.pipe(s)).toBe("210");
    expect(cloud?.standard.base.pipe(s)).toBe("0");
    expect(total(purchases, (p) => p.selfAssessedStandard.vat).pipe(s)).toBe("5481");
  });

  test("a missing supplier document number falls back to the Expense id", () => {
    const [p] = purchasesOf([expense(1, { supplierDocumentNumber: null })], NOV, payer);
    expect(p?.supplierDocumentNumber).toBeNull();
    expect(p?.label).toBe(expense(1).id);
  });
});
