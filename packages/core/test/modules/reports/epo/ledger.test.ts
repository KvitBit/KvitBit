import { describe, expect, test } from "bun:test";
import type { TaxRegime } from "@kvitbit/domain/contract";
import { IsoDate } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import { purchasesOf, salesOf, total } from "../../../../src/modules/reports/epo/ledger";
import { periodOf } from "../../../../src/modules/reports/epo/period";
import { claimsSelfAssessed, hasOutput } from "../../../../src/modules/reports/epo/vatRows";
import { bucket, docId, document, EUR, expense, fx, s } from "../fixtures";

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
    expect(EffectArray.map(sales, hasOutput)).toEqual([true, false]);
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

  test("a Final Invoice nets its advances; a Credit Note is limited by its own value", () => {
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
          corrects: { id: docId(9), number: "2026-0009" },
        }),
      ],
      NOV,
    );
    expect(fi?.standard.base.pipe(s)).toBe("5000");
    expect(fi?.standard.vat.pipe(s)).toBe("1050");
    expect(fi?.limitGross.pipe(s)).toBe("24200");
    expect(cn?.standard.base.pipe(s)).toBe("-1000");
    expect(cn?.limitGross.pipe(s)).toBe("1210");
    expect(cn?.label).toBe("2026-0002");
  });
});

describe("purchases", () => {
  test("domestic input VAT: deductible share for a payer, none otherwise", () => {
    const row = expense(1, {
      buckets: [bucket("standard", "21", "1000", "210"), bucket("reduced", "12", "100", "12")],
      deductiblePercent: 50,
    });
    const domestic = purchasesOf([row], NOV, payer);
    const [claimed] = domestic;
    expect(EffectArray.map(domestic, claimsSelfAssessed)).toEqual([false]);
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
        supplier: { contactId: null, name: "Cloud Ltd", dic: "IE6388047V", country: null },
        currency: EUR,
        fx: fx("25"),
        buckets: [bucket("reverse_charge", "0", "40", "0")],
        selfAssessed: [bucket("reverse_charge", "21", "40", "8.4", "210")],
      }),
      expense(2, {
        supplier: { contactId: null, name: "Teile GmbH", dic: "DE123456789", country: null },
        buckets: [bucket("exempt_intra_eu_goods", "0", "5000", "0")],
        selfAssessed: [bucket("exempt_intra_eu_goods", "21", "5000", "1050")],
      }),
      expense(3, {
        supplier: { contactId: null, name: "Stavba s.r.o.", dic: "CZ11111111", country: null },
        buckets: [bucket("reverse_charge", "0", "20000", "0")],
        selfAssessed: [bucket("reverse_charge", "21", "20000", "4200")],
      }),
      expense(4, {
        supplier: null,
        buckets: [bucket("reverse_charge", "0", "100", "0")],
        selfAssessed: [bucket("reverse_charge", "21", "100", "21")],
      }),
      expense(5, { taxPoint: IsoDate.make("2026-10-31") }),
    ];
    const purchases = purchasesOf(rows, NOV, payer);
    expect(EffectArray.map(purchases, claimsSelfAssessed)).toEqual([true, true, true, true]);
    expect(
      EffectArray.map(purchases, (p) => [
        p.supplier.origin,
        p.assessments[0]?.supplyKind,
        p.assessments[0]?.classification,
      ]),
    ).toEqual([
      ["eu", "services", { _tag: "Classified", channel: "eu_services", rate: "standard" }],
      ["eu", "goods", { _tag: "Classified", channel: "eu_goods", rate: "standard" }],
      ["domestic", "services", { _tag: "Classified", channel: "domestic", rate: "standard" }],
      // No VAT ID and no saved Contact: the state is unknown, not guessed.
      ["unknown", "services", { _tag: "UnknownOrigin", rate: "standard" }],
    ]);
    const [cloud] = purchases;
    expect(cloud?.selfAssessedStandard.base.pipe(s)).toBe("1000");
    expect(cloud?.selfAssessedStandard.vat.pipe(s)).toBe("210");
    expect(cloud?.selfAssessedStandard.deductible.pipe(s)).toBe("210");
    expect(cloud?.standard.base.pipe(s)).toBe("0");
    expect(total(purchases, (p) => p.selfAssessedStandard.vat).pipe(s)).toBe("5481");
  });

  test("the supplier's state: VAT prefix, else the saved Contact's country, else a DIČ's digits", () => {
    const supplier = (dic: string | null, country: string | null) =>
      expense(1, { supplier: { contactId: null, name: "S", dic, country } });
    const rows = [
      supplier(null, "US"),
      supplier("6388047V", "IE"),
      supplier("XI123456789", "GB"),
      supplier("12345678", null),
      supplier("1234567890123", null),
      supplier(null, null),
    ];
    expect(
      EffectArray.map(purchasesOf(rows, NOV, payer), (p) => [p.supplier.origin, p.supplier.vatId]),
    ).toEqual([
      ["third_country", null],
      ["eu", { country: "IE", number: "6388047V" }],
      ["eu", { country: "XI", number: "123456789" }],
      ["domestic", { country: "CZ", number: "12345678" }],
      // Too long for a DIČ and no Contact: not taken as Czech.
      ["unknown", { country: "CZ", number: "1234567890123" }],
      ["unknown", null],
    ]);
  });

  test("a non-payer self-assesses nothing", () => {
    const row = expense(1, {
      supplier: { contactId: null, name: "Cloud Ltd", dic: "IE6388047V", country: "IE" },
      buckets: [bucket("reverse_charge", "0", "100", "0")],
      selfAssessed: [bucket("reverse_charge", "21", "100", "21")],
    });
    const [p] = purchasesOf([row], NOV, () => "non_vat_payer");
    expect(p?.selfAssessedStandard.vat.pipe(s)).toBe("0");
    const [identified] = purchasesOf([row], NOV, () => "identified_person");
    expect(identified?.selfAssessedStandard.vat.pipe(s)).toBe("21");
    expect(identified?.selfAssessedStandard.deductible.pipe(s)).toBe("0");
  });

  test("a missing supplier document number falls back to the Expense id", () => {
    const [p] = purchasesOf([expense(1, { supplierDocumentNumber: null })], NOV, payer);
    expect(p?.supplierDocumentNumber).toBeNull();
    expect(p?.label).toBe(expense(1).id);
  });
});
