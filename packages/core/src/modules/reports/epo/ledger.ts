/**
 * Classifies Reports rows into the CZK figures EPO forms need. Sales are issued tax documents
 * (Invoices, Payment Tax Documents, Credit Notes) netted for advances (`taxableBucketsCzk`);
 * purchases are complete Expenses. Amounts keep two decimals; forms round them.
 */
import type { IsoDate, TaxRegime, VatBucket } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import { HUNDRED, roundAt, sumAll, ZERO } from "../../../engines/decimal";
import { VatMath } from "../../../engines/vat";
import { CZK, expenseVat, taxableBucketsCzk, toCzk } from "../compute";
import type { ReportDocument, ReportExpense, StoredFx } from "../source";
import { czechDicNumber, type Origin, originOf, parseVatId, type VatId } from "./party";
import type { EpoPeriod } from "./period";

export interface EpoAmounts {
  readonly base: BigDecimal.BigDecimal;
  readonly vat: BigDecimal.BigDecimal;
}

export interface EpoParty {
  readonly name: string;
  readonly vatId: VatId | null;
  readonly origin: Origin;
}

/** A supplier whose state neither its VAT ID nor its saved Contact tells is `unknown`. */
export interface EpoSupplier {
  readonly name: string;
  readonly vatId: VatId | null;
  readonly origin: Origin | "unknown";
}

export interface EpoSale {
  readonly id: string;
  /** The document number, else its id (warnings, `c_evid_dd`). */
  readonly label: string;
  readonly kind: ReportDocument["kind"];
  readonly taxPoint: IsoDate;
  readonly buyer: EpoParty;
  /** 21 % (`standard`) and 12 % (`reduced`) output. */
  readonly standard: EpoAmounts;
  readonly reduced: EpoAmounts;
  /** Exempt intra-EU supply of goods (§64): base only. */
  readonly euGoods: BigDecimal.BigDecimal;
  /** Reverse charge: EU services (§9(1)) or domestic §92a, by `buyer.origin`. */
  readonly reverseCharge: BigDecimal.BigDecimal;
  /** Outside the scope of Czech VAT (e.g. services to a non-EU customer). */
  readonly outsideScope: BigDecimal.BigDecimal;
  /**
   * CZK incl. VAT that the KH 10,000 CZK limit compares, as a magnitude. A Credit Note (§42
   * correction) is judged by the absolute value of the correction itself (KH methodology 2024).
   */
  readonly limitGross: BigDecimal.BigDecimal;
}

export interface EpoInputLine extends EpoAmounts {
  /** The VAT claimed as a deduction (0 unless the regime is `vat_payer`). */
  readonly deductible: BigDecimal.BigDecimal;
}

interface AssessedInput extends EpoInputLine {
  readonly deductibleBase: BigDecimal.BigDecimal;
}

type SelfAssessedSupplyKind = "goods" | "services";
export type SelfAssessedRate = "standard" | "reduced";
export type SelfAssessedChannel = "eu_goods" | "eu_services" | "domestic" | "third_country";

/** Discriminated self-assessment classification for DPHDP3 Veta1 rows ř.3–13. */
type SelfAssessedClass =
  | {
      readonly _tag: "Classified";
      readonly channel: SelfAssessedChannel;
      readonly rate: SelfAssessedRate;
    }
  | {
      readonly _tag: "UnknownOrigin";
      readonly rate: SelfAssessedRate;
    };

export interface Assessment extends EpoAmounts {
  readonly supplyKind: SelfAssessedSupplyKind;
  readonly rate: SelfAssessedRate;
  readonly classification: SelfAssessedClass;
}

export interface EpoPurchase {
  readonly id: ReportExpense["id"];
  /** The supplier's document number, else the Expense id. */
  readonly label: string;
  readonly supplierDocumentNumber: string | null;
  readonly taxPoint: IsoDate;
  readonly supplier: EpoSupplier;
  /** DPHDP3 separates EU goods and services even when KH groups them on one document. */
  readonly assessments: ReadonlyArray<Assessment>;
  /** Domestic input VAT the supplier charged. */
  readonly standard: EpoInputLine;
  readonly reduced: EpoInputLine;
  /** VAT the Workspace self-assesses (reverse charge, EU acquisitions). */
  readonly selfAssessedStandard: AssessedInput;
  readonly selfAssessedReduced: AssessedInput;
  /** CZK incl. supplier VAT, a magnitude (the KH limit). */
  readonly limitGross: BigDecimal.BigDecimal;
  /** Deduction in proportion (§75, `deductiblePercent` < 100): KH B2 `pomer`. */
  readonly proportional: boolean;
}

const ZERO_AMOUNTS: EpoAmounts = { base: ZERO, vat: ZERO };
const ZERO_INPUT: EpoInputLine = { base: ZERO, vat: ZERO, deductible: ZERO };

const TAX_DOCUMENT_KINDS: ReadonlySet<string> = new Set([
  "invoice",
  "payment_tax_document",
  "credit_note",
]);

const inPeriod = (date: IsoDate | null, period: EpoPeriod): date is IsoDate =>
  date !== null && period.from <= date && date <= period.to;

const abs = (v: BigDecimal.BigDecimal) => (BigDecimal.isNegative(v) ? BigDecimal.negate(v) : v);

const sumWhere = (
  buckets: ReadonlyArray<{ readonly treatment: string } & EpoAmounts>,
  treatment: string,
): EpoAmounts => {
  const hits = EffectArray.filter(buckets, (b) => b.treatment === treatment);
  return hits.length === 0
    ? ZERO_AMOUNTS
    : {
        base: sumAll(EffectArray.map(hits, (b) => b.base)),
        vat: sumAll(EffectArray.map(hits, (b) => b.vat)),
      };
};

const saleLimit = (d: ReportDocument) => d.totals.gross.amount.pipe(toCzk(d.currency, d.fx), abs);

const toSale = (d: ReportDocument, taxPoint: IsoDate): EpoSale => {
  const buckets = taxableBucketsCzk(d);
  return {
    id: d.id,
    label: d.number ?? d.id,
    kind: d.kind,
    taxPoint,
    buyer: {
      name: d.contact.name,
      vatId: parseVatId(d.counterparty.dic, d.counterparty.country),
      origin: originOf(d.counterparty.country),
    },
    standard: sumWhere(buckets, "standard"),
    reduced: sumWhere(buckets, "reduced"),
    euGoods: sumWhere(buckets, "exempt_intra_eu_goods").base,
    reverseCharge: sumWhere(buckets, "reverse_charge").base,
    outsideScope: sumWhere(buckets, "outside_scope").base,
    limitGross: saleLimit(d),
  };
};

/** Issued tax documents (never Proformas or cancelled ones) taxed in the period. */
export const salesOf: {
  (period: EpoPeriod): (documents: ReadonlyArray<ReportDocument>) => ReadonlyArray<EpoSale>;
  (documents: ReadonlyArray<ReportDocument>, period: EpoPeriod): ReadonlyArray<EpoSale>;
} = Fn.dual(
  2,
  (documents: ReadonlyArray<ReportDocument>, period: EpoPeriod): ReadonlyArray<EpoSale> =>
    EffectArray.flatMap(documents, (d) =>
      d.status === "issued" && TAX_DOCUMENT_KINDS.has(d.kind) && inPeriod(d.taxPoint, period)
        ? [toSale(d, d.taxPoint)]
        : [],
    ),
);

/** The bucket's CZK VAT: stored `vatCzk` for foreign currency, else converted. */
const vatCzk = (b: VatBucket, currency: ReportExpense["currency"], fx: StoredFx | null) =>
  currency === CZK ? roundAt(b.vat, 2) : (b.vatCzk ?? toCzk(b.vat, currency, fx));

/** The deductible share of `vat`, rounded once (the VAT summary's rule). */
const deductibleShare = (vat: BigDecimal.BigDecimal, percent: number) =>
  percent >= 100
    ? vat
    : vat.pipe(
        BigDecimal.multiply(BigDecimal.fromBigInt(BigInt(Math.max(0, Math.round(percent))))),
        BigDecimal.divideUnsafe(HUNDRED),
        roundAt(2),
      );

const inputLine = (
  e: ReportExpense,
  buckets: ReadonlyArray<VatBucket>,
  treatment: "standard" | "reduced",
  claims: boolean,
): EpoInputLine => {
  const hits = EffectArray.filter(buckets, (b) => b.treatment === treatment);
  if (hits.length === 0) return ZERO_INPUT;
  const base = sumAll(EffectArray.map(hits, (b) => toCzk(b.base, e.currency, e.fx)));
  const vat = sumAll(EffectArray.map(hits, (b) => vatCzk(b, e.currency, e.fx)));
  return { base, vat, deductible: claims ? deductibleShare(vat, e.deductiblePercent) : ZERO };
};

const classifyAssessment = (
  supplier: EpoSupplier,
  supplyKind: SelfAssessedSupplyKind,
  rate: SelfAssessedRate,
): SelfAssessedClass => {
  if (supplier.origin === "unknown") return { _tag: "UnknownOrigin", rate };
  if (supplier.origin !== "eu") return { _tag: "Classified", channel: supplier.origin, rate };
  let channel: SelfAssessedChannel;
  if (supplyKind === "goods") {
    channel = "eu_goods";
  } else if (supplier.vatId?.country === "XI") {
    channel = "third_country";
  } else {
    channel = "eu_services";
  }
  return { _tag: "Classified", channel, rate };
};

/** Expense buckets keep the original treatment. Only ratePercent identifies the rate. */
const assessmentsOf = (e: ReportExpense, supplier: EpoSupplier, regime: TaxRegime) => {
  const { output, input } = expenseVat(e, regime);
  const claims = new Map(EffectArray.map(input, (line) => [line.bucket, line.vat] as const));
  return EffectArray.map(output, ({ bucket, base, vat }) => {
    const supplyKind: SelfAssessedSupplyKind =
      bucket.treatment === "exempt_intra_eu_goods" ? "goods" : "services";
    const rate: SelfAssessedRate = BigDecimal.equals(
      bucket.ratePercent,
      VatMath.rateFor("reduced", e.taxPoint),
    )
      ? "reduced"
      : "standard";
    return {
      supplyKind,
      rate,
      classification: classifyAssessment(supplier, supplyKind, rate),
      base,
      vat,
      deductible: claims.get(bucket) ?? ZERO,
      // Applying a ratio inferred from rounded VAT can shift ř.43/44 by a whole koruna.
      deductibleBase: claims.has(bucket) ? deductibleShare(base, e.deductiblePercent) : ZERO,
    };
  });
};

const byRate = (lines: ReturnType<typeof assessmentsOf>, rate: SelfAssessedRate): AssessedInput => {
  const hits = EffectArray.filter(lines, (line) => line.rate === rate);
  return {
    base: total(hits, (line) => line.base),
    vat: total(hits, (line) => line.vat),
    deductible: total(hits, (line) => line.deductible),
    deductibleBase: total(hits, (line) => line.deductibleBase),
  };
};

const toPurchase = (e: ReportExpense, regime: TaxRegime): EpoPurchase => {
  const claims = regime === "vat_payer";
  const supplier = supplierOf(e);
  const assessments = assessmentsOf(e, supplier, regime);
  return {
    id: e.id,
    label: e.supplierDocumentNumber ?? e.id,
    supplierDocumentNumber: e.supplierDocumentNumber,
    taxPoint: e.taxPoint,
    supplier,
    assessments,
    standard: inputLine(e, e.totals.buckets, "standard", claims),
    reduced: inputLine(e, e.totals.buckets, "reduced", claims),
    selfAssessedStandard: byRate(assessments, "standard"),
    selfAssessedReduced: byRate(assessments, "reduced"),
    limitGross: e.totals.gross.amount.pipe(toCzk(e.currency, e.fx), abs),
    proportional: e.deductiblePercent < 100,
  };
};

/** Complete Expenses taxed in the period, under the regime in force at each tax point. */
export const purchasesOf: {
  (
    period: EpoPeriod,
    regimeAt: (date: IsoDate) => TaxRegime,
  ): (expenses: ReadonlyArray<ReportExpense>) => ReadonlyArray<EpoPurchase>;
  (
    expenses: ReadonlyArray<ReportExpense>,
    period: EpoPeriod,
    regimeAt: (date: IsoDate) => TaxRegime,
  ): ReadonlyArray<EpoPurchase>;
} = Fn.dual(
  3,
  (
    expenses: ReadonlyArray<ReportExpense>,
    period: EpoPeriod,
    regimeAt: (date: IsoDate) => TaxRegime,
  ): ReadonlyArray<EpoPurchase> =>
    EffectArray.map(
      EffectArray.filter(expenses, (e) => inPeriod(e.taxPoint, period)),
      (e) => toPurchase(e, regimeAt(e.taxPoint)),
    ),
);

/** Sum of a field over rows. */
export const total: {
  <A>(pick: (row: A) => BigDecimal.BigDecimal): (rows: ReadonlyArray<A>) => BigDecimal.BigDecimal;
  <A>(rows: ReadonlyArray<A>, pick: (row: A) => BigDecimal.BigDecimal): BigDecimal.BigDecimal;
} = Fn.dual(
  2,
  <A>(rows: ReadonlyArray<A>, pick: (row: A) => BigDecimal.BigDecimal): BigDecimal.BigDecimal =>
    sumAll(EffectArray.map(rows, pick)),
);

/**
 * Where the supplier sits: a VAT ID's state prefix, else the manual or linked supplier's country. A bare
 * number without a country counts as a Czech DIČ only when it has a DIČ's 1-10 digits; with
 * neither the state is `unknown` (a self-assessed Expense then blocks the VAT forms).
 */
const supplierOf = (e: ReportExpense): EpoSupplier => {
  const country = e.supplier?.country ?? null;
  const vatId = parseVatId(e.supplier?.dic ?? null, country ?? "CZ");
  return { name: e.supplier?.name ?? "", vatId, origin: supplierOrigin(vatId, country) };
};

const supplierOrigin = (vatId: VatId | null, country: string | null): EpoSupplier["origin"] => {
  if (vatId === null) return country === null ? "unknown" : originOf(country);
  const guessedCzech = country === null && vatId.country === "CZ";
  return guessedCzech && czechDicNumber(vatId) === null ? "unknown" : originOf(vatId.country);
};
