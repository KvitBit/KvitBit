import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { CurrencyCode, Invalid, IsoDate, LOCALES, NumberingSeriesId } from "../src/contract";
import {
  addDays,
  addDaysWithinRange,
  addMonths,
  addMonthsWithinRange,
  canPerformDocumentAction,
  compareDates,
  computeExpenseFigures,
  DELIVERY_KIND_TITLE,
  daysBetween,
  daysInMonth,
  divideRound,
  ExpenseFigures,
  ExpenseMath,
  Fx,
  guard,
  HUNDRED,
  hasDependents,
  hasFinalInvoice,
  isInIsoRange,
  isValidIco,
  LINE_LABELS,
  MAX_ISO_DATE,
  mergeSeriesByKind,
  Numbering,
  outcomeOf,
  PRODUCT_DEFAULTS,
  paymentsBlockCancel,
  pragueDate,
  pragueStartOfDay,
  REMINDER_PREFIX,
  Reminders,
  resolveBilling,
  resolveContactReminders,
  resolveDocumentDefaults,
  resolveReminders,
  resolveSetting,
  roundAt,
  Schedules,
  StatutoryText,
  stateOf,
  sumAll,
  toCzk,
  VatMath,
  VatRateUnavailable,
  ZERO,
} from "../src/engines";

const d = (s: string) => BigDecimal.fromStringUnsafe(s);
const fmt = (n: BigDecimal.BigDecimal) => n.pipe(BigDecimal.normalize, BigDecimal.format);
const D = (s: string) => IsoDate.make(s);
const CZK = CurrencyCode.make("CZK");
const EUR = CurrencyCode.make("EUR");
const S1 = NumberingSeriesId.make("01900000-0000-7000-8000-000000001001");
const S2 = NumberingSeriesId.make("01900000-0000-7000-8000-000000001002");

describe("decimal helpers", () => {
  test("exports ZERO, HUNDRED, roundAt, divideRound, sumAll", () => {
    expect(fmt(ZERO)).toBe("0");
    expect(fmt(HUNDRED)).toBe("100");
    expect(d("1.005").pipe(roundAt(2), fmt)).toBe("1.01");
    expect(d("-1.005").pipe(roundAt(2), fmt)).toBe("-1.01");
    expect(d("10").pipe(divideRound(d("3"), 2), fmt)).toBe("3.33");
    expect(fmt(sumAll([d("1.1"), d("2.2"), d("3.3")]))).toBe("6.6");
  });
});

describe("calendar and schedules", () => {
  test("calendar arithmetic and Prague date conversion", () => {
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(addDays(D("2026-11-23"), 14)).toBe(D("2026-12-07"));
    expect(addDaysWithinRange(MAX_ISO_DATE, 1)).toBeNull();
    expect(addMonths(D("2026-01-31"), 1)).toBe(D("2026-02-28"));
    expect(addMonthsWithinRange(MAX_ISO_DATE, 1)).toBeNull();
    expect(daysBetween(D("2026-11-01"), D("2026-11-23"))).toBe(22);
    expect(compareDates(D("2026-01-01"), D("2026-01-02"))).toBe(-1);
    expect(compareDates(D("2026-01-02"), D("2026-01-01"))).toBe(1);
    expect(compareDates(D("2026-01-01"), D("2026-01-01"))).toBe(0);
    expect(isInIsoRange("2026-11-23")).toBe(true);
    expect(isInIsoRange("10000-01-01")).toBe(false);
    const midnight = pragueStartOfDay(D("2026-11-23"));
    expect(pragueDate(midnight)).toBe(D("2026-11-23"));
  });

  test("Schedules.occurrenceWithinRange clamps to ISO range", () => {
    const monthly = { every: { months: 1 }, startOn: D("2026-01-31") } as const;
    expect(Schedules.occurrence(monthly, 1)).toBe(D("2026-02-28"));
    expect(Schedules.occurrenceWithinRange(monthly, 1)).toBe(D("2026-02-28"));
    expect(
      Schedules.occurrenceWithinRange({ every: { years: 10 }, startOn: D("9995-01-01") }, 1),
    ).toBeNull();
    expect(Schedules.nextOccurrences(monthly, D("2026-01-01"), 2)).toEqual([
      D("2026-01-31"),
      D("2026-02-28"),
    ]);
    expect(Result.isSuccess(Schedules.validate(monthly))).toBe(true);
    expect(
      Result.isFailure(Schedules.validate({ every: { weeks: 0 }, startOn: D("2026-01-01") })),
    ).toBe(true);
    expect(
      Result.isFailure(
        Schedules.validate({
          every: { weeks: 1 },
          startOn: D("2026-05-01"),
          endOn: D("2026-04-01"),
        }),
      ),
    ).toBe(true);
    expect(Reminders.reminderSteps(D("2026-11-23"), [3, 14])).toEqual([
      { step: 0, offsetDays: 3, date: D("2026-11-26") },
      { step: 1, offsetDays: 14, date: D("2026-12-07") },
    ]);
    expect(Reminders.untilReminder(D("2026-11-23"), 3, pragueStartOfDay(D("2026-11-26")))).toBe(0);
  });
});

describe("Fx and VatMath gap-bridging helpers", () => {
  test("Fx resolves CNB and manual rates and converts to CZK", () => {
    const fixing = {
      fixingDate: D("2026-11-20"),
      sequence: 225,
      rates: [{ code: EUR, quantity: 1, rate: d("25.24") }],
    };
    expect(Fx.selectFixing([fixing], D("2026-11-23"))._tag).toBe("Some");
    expect(Fx.needsFixing(EUR, null)).toBe(true);
    expect(Fx.needsFixing(CZK, null)).toBe(false);
    const rate = Result.getOrThrow(Fx.resolve({ currency: EUR, override: null, fixing }));
    expect(rate?.source).toBe("cnb");
    expect(d("100").pipe(toCzk({ rate: d("25.245"), quantity: 1 }), fmt)).toBe("2524.5");
    expect(
      Result.isFailure(
        Fx.resolve({
          currency: CZK,
          override: { manual: { rate: d("25"), quantity: 1 } },
          fixing: null,
        }),
      ),
    ).toBe(true);
  });

  test("VatMath.tryRateFor returns Result without throwing for pre-2024 dates", () => {
    expect(Result.map(VatMath.tryRateFor("standard", D("2026-11-23")), fmt)).toEqual(
      Result.succeed("21"),
    );
    expect(Result.map(VatMath.tryRateFor("reduced", D("2026-11-23")), fmt)).toEqual(
      Result.succeed("12"),
    );
    expect(Result.map(VatMath.tryRateFor("reverse_charge", D("2026-11-23")), fmt)).toEqual(
      Result.succeed("0"),
    );
    const early = VatMath.tryRateFor("outside_scope", D("2023-12-31"));
    expect(early).toEqual(
      Result.fail(
        VatRateUnavailable.make({ treatment: "outside_scope", taxPoint: D("2023-12-31") }),
      ),
    );
  });

  test("VatMath.lineAmounts computes full-precision bottom-up and top-down line amounts", () => {
    const bottomUp = VatMath.lineAmounts(
      { quantity: d("1"), unitPrice: d("0.125"), treatment: "standard" },
      { taxPoint: D("2026-11-23"), pricesIncludeVat: false },
    );
    expect([fmt(bottomUp.net), fmt(bottomUp.vat), fmt(bottomUp.gross)]).toEqual([
      "0.125",
      "0.02625",
      "0.15125",
    ]);

    const topDown = VatMath.lineAmounts(
      { quantity: d("1"), unitPrice: d("121"), treatment: "standard" },
      { taxPoint: D("2026-11-23"), pricesIncludeVat: true },
    );
    expect([fmt(topDown.net), fmt(topDown.vat), fmt(topDown.gross)]).toEqual(["100", "21", "121"]);

    const zeroRated = VatMath.lineAmounts(
      { quantity: d("2"), unitPrice: d("50"), treatment: "reverse_charge" },
      { taxPoint: D("2026-11-23"), pricesIncludeVat: true },
    );
    expect([fmt(zeroRated.net), fmt(zeroRated.vat), fmt(zeroRated.gross)]).toEqual([
      "100",
      "0",
      "100",
    ]);
  });
});

describe("Numbering.preview", () => {
  test("returns validated consecutive sample numbers", () => {
    expect(Numbering.preview("FV-YYYY-NNNN", 42, D("2026-11-23"))).toEqual(
      Result.succeed(["FV-2026-0042", "FV-2026-0043", "FV-2026-0044"]),
    );
    expect(Numbering.preview("YYYY-MM-NNN", 1, D("2026-03-05"), 2)).toEqual(
      Result.succeed(["2026-03-001", "2026-03-002"]),
    );
    expect(Numbering.preview("YYYY-NNNN", 1, D("2026-03-05"), 0)).toEqual(Result.succeed([]));
  });

  test("fails on invalid pattern, counter or >20-char overflow", () => {
    expect(Result.isFailure(Numbering.preview("FV-YYYY", 1, D("2026-11-23")))).toBe(true);
    expect(Result.isFailure(Numbering.preview("YYYY-NNNN", 0, D("2026-11-23")))).toBe(true);
    expect(
      Result.isFailure(Numbering.preview("YYYY-NNNN", Numbering.MAX_COUNTER, D("2026-11-23"), 2)),
    ).toBe(true);
    const overflow = Numbering.preview("ABCDEFGHIJ-YYYY-NNNN", 9999, D("2026-11-23"), 3);
    expect(overflow).toEqual(
      Result.fail(
        Invalid.make({
          issues: [
            {
              path: ["pattern"],
              code: "numbering.pattern_invalid",
              params: { reason: "too_long" },
            },
          ],
        }),
      ),
    );
  });
});

describe("StatutoryText", () => {
  test("supports Final Invoice titles in every Locale and exports non-barrel constants", () => {
    for (const language of LOCALES) {
      expect(
        StatutoryText.title({ kind: "invoice", taxDocument: true, final: true, language }),
      ).not.toBe("");
      expect(
        StatutoryText.title({ kind: "invoice", taxDocument: false, final: true, language }),
      ).not.toBe("");
      expect(LINE_LABELS.advanceDeduction[language]).not.toBe("");
      expect(DELIVERY_KIND_TITLE[language].invoice).not.toBe("");
      expect(REMINDER_PREFIX[language]).not.toBe("");
    }
    expect(
      StatutoryText.title({ kind: "invoice", taxDocument: true, final: true, language: "cs" }),
    ).toBe("Faktura – vyúčtování záloh");
    expect(
      StatutoryText.title({ kind: "invoice", taxDocument: false, final: true, language: "cs" }),
    ).toBe("Vyúčtovací faktura");
    expect(
      StatutoryText.title({ kind: "proforma", taxDocument: true, final: true, language: "cs" }),
    ).toBe("Zálohová faktura");
    expect(
      Arr.map(
        StatutoryText.notes({
          kind: "invoice",
          language: "en",
          regime: "non_vat_payer",
          treatments: new Set(["outside_scope"]),
          issuerRegisterEntry: { _tag: "TradeRegister" },
        }),
        (note) => note.text,
      ),
    ).toContain("Natural person registered in the Trade Register.");
  });
});

describe("transitions", () => {
  test("state machine, guards and canPerformDocumentAction", () => {
    expect(stateOf({ status: "issued", locked: true })).toBe("locked");
    expect(stateOf({ status: "issued", locked: false })).toBe("issued");
    expect(stateOf({ status: "draft", locked: false })).toBe("draft");
    expect(outcomeOf({ status: "issued", locked: true }, "edit")).toBe("document_locked");
    expect(Effect.runSync(guard({ status: "issued", locked: false }, "lock"))).toBe("ok");
    expect(
      guard({ status: "draft", locked: false }, "send").pipe(Effect.flip, Effect.runSync).reason,
    ).toBe("illegal_transition");
    expect(hasFinalInvoice({ links: [{ relation: "final_invoice_for" }] })).toBe(true);
    expect(paymentsBlockCancel({ payments: 1 })).toBe(true);
    expect(hasDependents({ kind: "proforma", payments: 1, links: [] })).toBe(true);
    expect(
      hasDependents({ kind: "invoice", payments: 0, links: [{ relation: "corrected_by" }] }),
    ).toBe(true);

    expect(canPerformDocumentAction({ status: null, kind: "invoice", locked: false }, "edit")).toBe(
      false,
    );
    expect(
      canPerformDocumentAction({ status: "draft", kind: "invoice", locked: false }, "issue"),
    ).toBe(true);
    expect(
      canPerformDocumentAction(
        { status: "issued", kind: "invoice", locked: false, settled: false },
        "recordPayment",
      ),
    ).toBe(true);
    expect(
      canPerformDocumentAction(
        { status: "issued", kind: "invoice", locked: false, settled: true },
        "recordPayment",
      ),
    ).toBe(false);
    expect(
      canPerformDocumentAction({ status: "issued", kind: "proforma", locked: false }, "correct"),
    ).toBe(false);
    expect(
      canPerformDocumentAction(
        { status: "issued", kind: "payment_tax_document", locked: false },
        "correct",
      ),
    ).toBe(true);
    expect(
      canPerformDocumentAction(
        { status: "issued", kind: "proforma", locked: true },
        "finalInvoice",
      ),
    ).toBe(true);
    expect(
      canPerformDocumentAction(
        { status: "issued", kind: "invoice", locked: false },
        "finalInvoice",
      ),
    ).toBe(false);
  });
});

describe("overrides", () => {
  test("provenance resolution and scalar core resolution agree", () => {
    const resolved = resolveSetting({ contact: 30, workspace: 14, fallback: 7 });
    expect(resolved).toEqual({
      value: 30,
      source: "contact",
      overridden: false,
      inherited: 30,
      inheritedSource: "contact",
    });

    const workspace = {
      currency: CZK,
      language: "cs" as const,
      dueDays: 14,
      paymentMethod: "bank_transfer" as const,
      seriesByKind: { invoice: S1 },
      defaultNote: null,
    };
    const billing = resolveBilling({
      kind: "invoice",
      document: { dueDays: 7 },
      contact: { currency: EUR },
      workspace,
    });
    const core = resolveDocumentDefaults({
      kind: "invoice",
      document: { dueDays: 7 },
      contact: { currency: EUR },
      workspace,
    });
    expect(core.currency).toBe(billing.currency.value);
    expect(core.dueDays).toBe(billing.dueDays.value);
    expect(core.series).toBe(billing.series.value);
    expect(core.note).toBeNull();
    expect(billing.note.value).toBe(PRODUCT_DEFAULTS.defaultNote);
    expect(mergeSeriesByKind({ proforma: S2 }, { invoice: S1 })).toEqual({
      invoice: S1,
      proforma: S2,
    });

    expect(
      resolveReminders({
        kind: "invoice",
        choice: "inherit",
        workspace: { enabled: true, proformas: false, offsetsDays: [3, 14] },
      }),
    ).toEqual({ arms: true, offsetsDays: [3, 14] });
    expect(resolveContactReminders({ mode: "custom", offsetsDays: [5] }, [3, 14])).toMatchObject({
      value: [5],
      source: "contact",
      overridden: true,
    });
  });
});

describe("expenses", () => {
  test("computes supplier buckets, self-assessed buckets, FX and deductibility", () => {
    const noLines = computeExpenseFigures({
      currency: CZK,
      total: d("1000"),
      taxPoint: D("2026-11-23"),
      vatLines: [],
      deductiblePercent: 100,
      fx: null,
    });
    expect(noLines.totals.buckets).toHaveLength(1);
    expect(noLines.totals.buckets[0]?.treatment).toBe("outside_scope");
    expect(fmt(noLines.totalCzk)).toBe("1000");

    const foreign = ExpenseMath.computeFigures({
      currency: EUR,
      total: d("221"),
      taxPoint: D("2026-11-23"),
      vatLines: [
        { treatment: "standard", base: d("100"), vat: d("21"), selfAssessed: null },
        { treatment: "reverse_charge", base: d("100"), vat: d("0"), selfAssessed: "reduced" },
      ],
      deductiblePercent: 50,
      fx: { rate: d("25"), quantity: 1, fixingDate: D("2026-11-23"), source: "cnb" },
    });
    expect(Arr.map(foreign.totals.buckets, (b) => b.treatment)).toEqual([
      "standard",
      "reverse_charge",
    ]);
    expect(foreign.selfAssessed).toHaveLength(1);
    expect(fmt(foreign.selfAssessed[0]?.vat ?? ZERO)).toBe("12");
    expect(fmt(foreign.selfAssessed[0]?.vatCzk ?? ZERO)).toBe("300");
    expect(fmt(foreign.totalCzk)).toBe("5525");
    // Claimable VAT = 21 + 12 = 33 EUR -> 50% = 16.5 EUR; CZK = 525 + 300 = 825 -> 50% = 412.5 CZK
    expect(fmt(foreign.deductibleVat)).toBe("16.5");
    expect(fmt(foreign.deductibleVatCzk)).toBe("412.5");
    const roundTripped = Effect.runSync(
      Schema.encodeEffect(ExpenseFigures)(foreign).pipe(
        Effect.flatMap(Schema.decodeEffect(ExpenseFigures)),
      ),
    );
    expect(roundTripped).toEqual(foreign);
  });
});

describe("isValidIco", () => {
  test("validates 8-digit Czech IČO with mod-11 checksum", () => {
    expect(isValidIco("27074358")).toBe(true);
    expect(isValidIco("00000141")).toBe(true);
    expect(isValidIco("00000060")).toBe(true);
    expect(isValidIco("27074359")).toBe(false);
    expect(isValidIco("2707435")).toBe(false);
    expect(isValidIco("2707435a")).toBe(false);
  });
});
