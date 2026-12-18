/**
 * Expense model (core-ports 4.7): the concrete fields the domain leaves open in `ExpenseInput`,
 * `ExpenseView` and `ExpenseSummary`, the stored rows, and the pure rules (required fields,
 * VAT arithmetic, FX, deductibility, settlement).
 *
 * Open fields cross the domain tag in their JSON form (BigDecimal as string), because the domain
 * schemas declare them `Unknown` and HttpApi passes them through undecoded. `decodeFields`
 * decodes that form; `encodeView` / `encodeSummary` encode back to it.
 *
 * Tax scope (the spec fixes none of this; ce-expenses decisions, reported as gaps):
 * - Deductibility: "full" (default), "none" or `{ partial: 1..99 }` percent of the input VAT
 *   (supplier VAT plus self-assessed VAT), rounded once per Expense. The Tax Regime exclusion
 *   (non_vat_payer claims nothing) is applied by Reports, which knows the regime on the date.
 * - Self-assessment: lines with treatment `reverse_charge` (§92a, §108(1)(c) services) or
 *   `exempt_intra_eu_goods` (§25 acquisition of goods) carry the VAT the recipient self-assesses,
 *   at `selfAssessed` ("standard" by default) in force on the tax point, rounded once per
 *   (treatment, rate) bucket (#377). The supplier's own buckets stay at VAT 0 for these.
 * - Payment rounding of cash receipts is not modelled; the supplier's gross is taken as entered.
 * - Validation issues use `request.malformed` + `params.reason`: the frozen IssueCode union has
 *   no expense codes (domain gap, same exception as core-identity, board #430).
 */

import type { Issue, IssueCode, VatBucket } from "@kvitbit/domain/contract";
import {
  AttachmentId,
  AttachmentView as AttachmentViewFields,
  CurrencyCode,
  Deductibility,
  ExpenseInput as ExpenseFields,
  ExpenseId,
  type ExpensePatch,
  ExpenseSettlement,
  ExpenseStatus,
  ExpenseSummary as ExpenseSummaryFields,
  ExpenseView as ExpenseViewFields,
  Invalid,
  IsoDate,
  MoneyMath,
  ExpenseFxView as StoredFx,
  ExpenseVatLineView as StoredVatLine,
  ExpenseSupplierView as SupplierRecord,
  ExpenseSupplierRef as SupplierRef,
  VatBreakdown as VatBreakdownSchema,
  VatBucket as VatBucketSchema,
  type VatTreatment,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import type { CnbFixing } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import type * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import { divideRound, HUNDRED, roundAt, sumAll, ZERO } from "../../engines/decimal";
import type { FxRate } from "../../engines/fx";
import { Fx } from "../../engines/fx";
import { TREATMENTS, VAT_RATE_TABLE, VatMath } from "../../engines/vat";

const CZK = CurrencyCode.make("CZK");

// Input --------------------------------------------------------------------------------------

export {
  AttachmentViewFields,
  Deductibility,
  ExpenseFields,
  ExpenseSettlement,
  ExpenseSummaryFields,
  ExpenseViewFields,
  SupplierRecord,
  SupplierRef,
};

type SelfAssessedTreatment = "standard" | "reduced";

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

export const invalid: {
  (
    path: ReadonlyArray<string | number>,
    params?: Record<string, string>,
  ): (code: IssueCode) => Invalid;
  (code: IssueCode, path: ReadonlyArray<string | number>, params?: Record<string, string>): Invalid;
} = Fn.dual(
  (args) => Predicate.isString(args[0]),
  (
    code: IssueCode,
    path: ReadonlyArray<string | number>,
    params?: Record<string, string>,
  ): Invalid => Invalid.make({ issues: [issue(code, path, params)] }),
);

const issue = (
  code: IssueCode,
  path: ReadonlyArray<string | number>,
  params?: Record<string, string>,
): Issue => (params === undefined ? { path: [...path], code } : { path: [...path], code, params });

const toSegment = (segment: PropertyKey | { readonly key: PropertyKey }): string | number => {
  const key = Predicate.isObject(segment) ? segment.key : segment;
  return Predicate.isNumber(key) ? key : String(key);
};

const encodePath = Schema.encodeOption(
  Schema.fromJsonString(Schema.Array(Schema.Union([Schema.String, Schema.Finite]))),
);

/**
 * Validates an `ExpenseInput` / `ExpensePatch` strictly: unknown keys and wrong shapes are
 * `request.malformed`, one issue per failing path.
 */
export const decodeFields = (
  input: ExpenseFields | ExpensePatch,
): Effect.Effect<ExpenseFields, Invalid> =>
  Schema.decodeEffect(ExpenseFields)(input, {
    onExcessProperty: "error",
    errors: "all",
  }).pipe(
    Effect.mapError((error) => {
      const seen = new Set<string>();
      const issues: Array<Issue> = [];
      for (const i of formatIssues(error.issue).issues) {
        const path = EffectArray.map(i.path ?? [], toSegment);
        const key = Option.getOrThrow(encodePath(path));
        if (seen.has(key)) continue;
        seen.add(key);
        issues.push(issue("request.malformed", path));
      }
      const [first, ...rest] = issues;
      return Invalid.make({ issues: [first ?? issue("request.malformed", []), ...rest] });
    }),
  );

// Rows ---------------------------------------------------------------------------------------

/** Figures derived when a complete Expense is saved; null while incomplete. */
export const ExpenseFigures = Schema.Struct({
  taxPoint: IsoDate,
  /** Supplier figures, one bucket per (treatment, ratePercent); vatCzk filled for non-CZK. */
  totals: VatBreakdownSchema,
  /** reverse_charge and exempt_intra_eu_goods buckets as the recipient self-assesses them. */
  selfAssessed: Schema.Array(VatBucketSchema),
  fx: Schema.NullOr(StoredFx),
  totalCzk: Schema.BigDecimal,
  deductibleVat: Schema.BigDecimal,
  deductibleVatCzk: Schema.BigDecimal,
});
export type ExpenseFigures = typeof ExpenseFigures.Type;

export const ExpenseRow = Schema.Struct({
  id: ExpenseId,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  status: ExpenseStatus,
  supplier: Schema.NullOr(SupplierRecord),
  supplierDocumentNumber: Schema.NullOr(Schema.String),
  variableSymbol: Schema.NullOr(Schema.String),
  issuedOn: Schema.NullOr(IsoDate),
  taxableSupplyOn: Schema.NullOr(IsoDate),
  dueOn: Schema.NullOr(IsoDate),
  currency: Schema.NullOr(CurrencyCode),
  total: Schema.NullOr(Schema.BigDecimal),
  vatLines: StoredVatLine.pipe(Schema.Array, Schema.NullOr),
  deductiblePercent: Schema.Int,
  category: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  note: Schema.NullOr(Schema.String),
  figures: Schema.NullOr(ExpenseFigures),
  /** Sum of live Payments in `currency`, kept by `ExpensePayables.settle`. */
  paid: Schema.BigDecimal,
  payments: Schema.Int,
  /** Soft removal: a removed Expense is NotFound everywhere. */
  removedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ExpenseRow = typeof ExpenseRow.Type;

export const AttachmentRow = Schema.Struct({
  id: AttachmentId,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  expenseId: ExpenseId,
  blobKey: Schema.String,
  name: Schema.String,
  contentType: Schema.String,
  bytes: Schema.Finite,
  sha256: Schema.String,
  createdAt: Schema.String,
});
export type AttachmentRow = typeof AttachmentRow.Type;

// Rules --------------------------------------------------------------------------------------

export const percentOf = (d: Deductibility): number =>
  d === "full" ? 100 : d === "none" ? 0 : d.partial;

const deductibilityOf = (percent: number): Deductibility =>
  percent === 100 ? "full" : percent === 0 ? "none" : { partial: percent };

/** The Expense's tax point: taxable supply date, else issue date. */
export const taxPointOf = (row: Pick<ExpenseRow, "issuedOn" | "taxableSupplyOn">) =>
  row.taxableSupplyOn ?? row.issuedOn;

/**
 * Required fields and arithmetic of a complete Expense. Returns every issue at once; the
 * supplier's figures are checked, never recalculated (core-ports 4.7).
 */
export const validateComplete = (row: ExpenseRow): ReadonlyArray<Issue> => {
  const { issuedOn, currency, total, taxableSupplyOn, vatLines } = row;
  if (issuedOn === null || currency === null || total === null) return requiredFieldIssues(row);

  const scale = MoneyMath.minorUnitScale(currency);
  return [
    ...precisionIssues(total, scale, ["total"]),
    ...vatBreakdownIssues({ issuedOn, taxableSupplyOn, total, vatLines }, scale),
  ];
};

const requiredFieldIssues = (row: ExpenseRow): ReadonlyArray<Issue> => {
  const issues: Array<Issue> = [];
  for (const field of ["issuedOn", "currency", "total"] as const) {
    if (row[field] === null) {
      issues.push(issue("request.malformed", [field], { reason: "required" }));
    }
  }
  return issues;
};

const precisionIssues = (
  amount: BigDecimal.BigDecimal,
  scale: number,
  path: ReadonlyArray<string | number>,
): ReadonlyArray<Issue> => {
  if (BigDecimal.normalize(amount).scale > scale) {
    return [issue("request.malformed", path, { reason: "precision", scale: String(scale) })];
  }
  return [];
};

const vatBreakdownIssues = (
  row: Pick<ExpenseRow, "taxableSupplyOn" | "vatLines"> & {
    readonly issuedOn: IsoDate;
    readonly total: BigDecimal.BigDecimal;
  },
  scale: number,
): ReadonlyArray<Issue> => {
  const { issuedOn, taxableSupplyOn, total, vatLines } = row;
  if (vatLines === null || vatLines.length === 0) return [];

  const taxPoint = taxableSupplyOn ?? issuedOn;
  if (taxPoint < (VAT_RATE_TABLE[0]?.from ?? taxPoint)) {
    const path = taxableSupplyOn === null ? "issuedOn" : "taxableSupplyOn";
    return [issue("request.malformed", [path], { reason: "before_vat_table" })];
  }
  const issues: Array<Issue> = [];
  EffectArray.forEach(vatLines, (line, index) => {
    issues.push(...vatLineIssues(line, index, taxPoint, scale));
  });
  issues.push(...vatTotalIssues(vatLines, total));
  return issues;
};

const vatLineIssues = (
  line: StoredVatLine,
  index: number,
  taxPoint: IsoDate,
  scale: number,
): ReadonlyArray<Issue> => {
  const issues = [
    ...precisionIssues(line.base, scale, ["vat", index, "base"]),
    ...precisionIssues(line.vat, scale, ["vat", index, "vat"]),
  ];
  const rated = BigDecimal.isPositive(VatMath.rateFor(line.treatment, taxPoint));
  if (!(rated || BigDecimal.isZero(line.vat))) {
    issues.push(issue("request.malformed", ["vat", index, "vat"], { reason: "vat_not_allowed" }));
  }
  if (line.selfAssessed !== null && !SELF_ASSESSED.has(line.treatment)) {
    issues.push(
      issue("request.malformed", ["vat", index, "selfAssessed"], {
        reason: "self_assessment_not_allowed",
      }),
    );
  }
  return issues;
};

const vatTotalIssues = (
  lines: ReadonlyArray<StoredVatLine>,
  total: BigDecimal.BigDecimal,
): ReadonlyArray<Issue> => {
  const gross = sumAll(EffectArray.map(lines, (line) => BigDecimal.sum(line.base, line.vat)));
  if (BigDecimal.equals(gross, total)) return [];
  return [
    issue("request.malformed", ["vat"], {
      reason: "vat_total_mismatch",
      expected: total.pipe(BigDecimal.normalize, BigDecimal.format),
      actual: gross.pipe(BigDecimal.normalize, BigDecimal.format),
    }),
  ];
};

/** Treatments whose recipient self-assesses the VAT. */
const SELF_ASSESSED: ReadonlySet<VatTreatment> = new Set([
  "reverse_charge",
  "exempt_intra_eu_goods",
]);

const byTreatment = <A>(entries: ReadonlyArray<readonly [VatTreatment, A]>) =>
  EffectArray.sort(
    entries,
    Order.mapInput(Order.Number, (entry: readonly [VatTreatment, A]) =>
      TREATMENTS.indexOf(entry[0]),
    ),
  );

const czkOf = (amount: BigDecimal.BigDecimal, fx: FxRate | null) =>
  fx === null ? amount : Fx.toCzk(amount, fx);

/** The buckets of the supplier's lines: one per treatment (one rate per tax point), summed as entered. */
const supplierBuckets = (
  lines: ReadonlyArray<StoredVatLine>,
  total: BigDecimal.BigDecimal,
  taxPoint: IsoDate,
  fx: FxRate | null,
): ReadonlyArray<VatBucket> => {
  const foreign = fx !== null;
  if (lines.length === 0) {
    return [
      {
        treatment: "outside_scope",
        ratePercent: ZERO,
        base: total,
        vat: ZERO,
        gross: total,
        vatCzk: foreign ? ZERO : null,
      },
    ];
  }
  const groups = new Map<
    VatTreatment,
    { base: BigDecimal.BigDecimal; vat: BigDecimal.BigDecimal }
  >();
  for (const line of lines) {
    const g = groups.get(line.treatment) ?? { base: ZERO, vat: ZERO };
    groups.set(line.treatment, {
      base: BigDecimal.sum(g.base, line.base),
      vat: BigDecimal.sum(g.vat, line.vat),
    });
  }
  return EffectArray.map(byTreatment([...groups]), ([treatment, g]) => ({
    treatment,
    ratePercent: VatMath.rateFor(treatment, taxPoint),
    base: BigDecimal.normalize(g.base),
    vat: BigDecimal.normalize(g.vat),
    gross: g.base.pipe(BigDecimal.sum(g.vat), BigDecimal.normalize),
    vatCzk: foreign ? czkOf(g.vat, fx) : null,
  }));
};

/** Self-assessment: VAT the recipient computes on the base, rounded once per bucket (#377). */
const selfAssessedBuckets = (
  lines: ReadonlyArray<StoredVatLine>,
  taxPoint: IsoDate,
  fx: FxRate | null,
): ReadonlyArray<VatBucket> => {
  const groups = new Map<
    string,
    { treatment: VatTreatment; as: SelfAssessedTreatment; base: BigDecimal.BigDecimal }
  >();
  for (const line of lines) {
    if (!SELF_ASSESSED.has(line.treatment)) continue;
    const as = line.selfAssessed ?? "standard";
    const key = `${line.treatment}/${as}`;
    const g = groups.get(key) ?? { treatment: line.treatment, as, base: ZERO };
    groups.set(key, { ...g, base: BigDecimal.sum(g.base, line.base) });
  }
  const ordered = [...groups.values()].sort(
    (a, b) =>
      TREATMENTS.indexOf(a.treatment) - TREATMENTS.indexOf(b.treatment) ||
      (a.as === b.as ? 0 : a.as === "standard" ? -1 : 1),
  );
  return EffectArray.map(ordered, ({ treatment, as, base }) => {
    const ratePercent = VatMath.rateFor(as, taxPoint);
    const vat = base.pipe(BigDecimal.multiply(ratePercent), divideRound(HUNDRED, 2));
    return {
      treatment,
      ratePercent,
      base: BigDecimal.normalize(base),
      vat,
      gross: base.pipe(BigDecimal.sum(vat), BigDecimal.normalize),
      vatCzk: fx === null ? null : czkOf(vat, fx),
    };
  });
};

/**
 * The Expense's rate: null for CZK, else the CNB fixing for the tax point (`fixing`, fetched with
 * `ExchangeRates.fixing(taxPoint)`); a currency CNB does not quote is `Invalid{fx.rate_missing}`.
 * Manual rates are not offered for Expenses (core-ports 4.7 stores the CNB fixing).
 */
export const resolveFx: {
  (fixing: CnbFixing | null): (row: ExpenseRow) => Result.Result<FxRate | null, Invalid>;
  (row: ExpenseRow, fixing: CnbFixing | null): Result.Result<FxRate | null, Invalid>;
} = Fn.dual(
  2,
  (row: ExpenseRow, fixing: CnbFixing | null): Result.Result<FxRate | null, Invalid> =>
    Fx.resolve({
      currency: Option.getOrThrow(Option.fromNullOr(row.currency)),
      override: null,
      fixing,
    }),
);

/** Derived figures of a valid complete Expense at rate `fx` (null for CZK). */
export const computeFigures: {
  (fx: FxRate | null): (row: ExpenseRow) => ExpenseFigures;
  (row: ExpenseRow, fx: FxRate | null): ExpenseFigures;
} = Fn.dual(2, (row: ExpenseRow, fx: FxRate | null): ExpenseFigures => {
  const currency = Option.getOrThrow(Option.fromNullOr(row.currency));
  const total = Option.getOrThrow(Option.fromNullOr(row.total));
  const taxPoint = Option.getOrThrow(Option.fromNullOr(taxPointOf(row)));
  const lines = row.vatLines ?? [];
  const totals = VatMath.fromBuckets(supplierBuckets(lines, total, taxPoint, fx), currency);
  const selfAssessed = selfAssessedBuckets(lines, taxPoint, fx);
  const claimable = BigDecimal.sum(
    totals.vat.amount,
    sumAll(EffectArray.map(selfAssessed, (b) => b.vat)),
  );
  const claimableCzk =
    fx === null
      ? claimable
      : BigDecimal.sum(
          sumAll(EffectArray.map(totals.buckets, (b) => b.vatCzk ?? ZERO)),
          sumAll(EffectArray.map(selfAssessed, (b) => b.vatCzk ?? ZERO)),
        );
  const share = (amount: BigDecimal.BigDecimal) =>
    amount.pipe(
      BigDecimal.multiply(BigDecimal.fromBigInt(BigInt(row.deductiblePercent))),
      divideRound(HUNDRED, 2),
    );
  return {
    taxPoint,
    totals,
    selfAssessed,
    fx,
    totalCzk: roundAt(czkOf(total, fx), 2),
    deductibleVat: share(claimable),
    deductibleVatCzk: share(claimableCzk),
  };
});

/** Whether `computeFigures` needs a CNB fixing. */
export const needsFixing = (row: ExpenseRow) => row.currency !== null && row.currency !== CZK;

/** Settlement derived from the paid sum and the current total (rule P1: never stored). */
export const settlementOf = (row: ExpenseRow): ExpenseSettlement => {
  if (row.payments === 0 || BigDecimal.isZero(row.paid)) return "unpaid";
  if (row.total === null) return "partially_paid";
  if (BigDecimal.isLessThan(row.paid, row.total)) return "partially_paid";
  return BigDecimal.equals(row.paid, row.total) ? "paid" : "overpaid";
};

// Views --------------------------------------------------------------------------------------

const money = (amount: BigDecimal.BigDecimal | null, currency: CurrencyCode | null) =>
  amount === null || currency === null
    ? null
    : amount.pipe(BigDecimal.normalize, MoneyMath.make(currency));

const attachmentFields = (a: AttachmentRow): AttachmentViewFields => ({
  id: a.id,
  expenseId: a.expenseId,
  name: a.name,
  contentType: a.contentType,
  bytes: a.bytes,
  sha256: a.sha256,
  createdAt: a.createdAt,
});

export const viewFields: {
  (attachments: ReadonlyArray<AttachmentRow>): (row: ExpenseRow) => ExpenseViewFields;
  (row: ExpenseRow, attachments: ReadonlyArray<AttachmentRow>): ExpenseViewFields;
} = Fn.dual(
  2,
  (row: ExpenseRow, attachments: ReadonlyArray<AttachmentRow>): ExpenseViewFields => ({
    id: row.id,
    revision: row.revision,
    status: row.status,
    supplier: row.supplier,
    supplierDocumentNumber: row.supplierDocumentNumber,
    variableSymbol: row.variableSymbol,
    issuedOn: row.issuedOn,
    taxableSupplyOn: row.taxableSupplyOn,
    dueOn: row.dueOn,
    currency: row.currency,
    total: row.total,
    vat: row.vatLines,
    totals: row.figures?.totals ?? null,
    selfAssessed: row.figures?.selfAssessed ?? [],
    fx: row.figures?.fx ?? null,
    totalCzk: row.figures?.totalCzk ?? null,
    deductibility: deductibilityOf(row.deductiblePercent),
    deductibleVat: money(row.figures?.deductibleVat ?? null, row.currency),
    deductibleVatCzk: row.figures?.deductibleVatCzk ?? null,
    category: row.category,
    tags: row.tags,
    note: row.note,
    attachments: EffectArray.map(attachments, attachmentFields),
    payment: {
      settlement: settlementOf(row),
      paid: row.payments === 0 ? null : money(row.paid, row.currency),
      payments: row.payments,
    },
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }),
);

export const summaryFields: {
  (attachments: number): (row: ExpenseRow) => ExpenseSummaryFields;
  (row: ExpenseRow, attachments: number): ExpenseSummaryFields;
} = Fn.dual(
  2,
  (row: ExpenseRow, attachments: number): ExpenseSummaryFields => ({
    id: row.id,
    revision: row.revision,
    status: row.status,
    supplierName: row.supplier?.name ?? null,
    supplierDocumentNumber: row.supplierDocumentNumber,
    variableSymbol: row.variableSymbol,
    issuedOn: row.issuedOn,
    total: row.total,
    currency: row.currency,
    category: row.category,
    tags: row.tags,
    attachments,
    settlement: settlementOf(row),
  }),
);

/** Encodes an ExpenseView to JSON object form for field-level audit diffs. */
const encodeViewJson = Schema.encodeOption(Schema.toCodecJson(ExpenseViewFields));
export const viewToJsonObject = (input: ExpenseViewFields): Schema.JsonObject =>
  Option.getOrThrow(encodeViewJson(input).pipe(Option.filter(Schema.is(Schema.JsonObject))));
/** `attach`'s result: the attachment plus the Expense revision after it (attach bumps it). */
export const AttachResultFields = Schema.Struct({
  ...AttachmentViewFields.fields,
  expenseRevision: Schema.Int,
});
export type AttachResultFields = typeof AttachResultFields.Type;
/** Identity helpers kept for tests reading closed views directly. */
export const decodeView = (view: ExpenseViewFields): ExpenseViewFields => view;
export const decodeSummary = (summary: ExpenseSummaryFields): ExpenseSummaryFields => summary;
