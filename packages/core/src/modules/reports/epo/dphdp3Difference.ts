/**
 * DPHDP3 dodatečné (D) and dodatečné/opravné (E) returns. "V dodatečném přiznání se uvádí pouze
 * rozdíly od údajů, ze kterých byla stanovena poslední známá daň": every row is the period's
 * figure now minus the last known one, read from the earlier filings (the řádné/opravné return
 * plus every dodatečné one since). Rows Kvitbit does not compute count as unchanged, so ř.46,
 * ř.62 and ř.63 add the differences; ř.66 `dano` = ř.62 - ř.63 and ř.64/65 stay empty.
 */
import type { TaxExportWarning } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import { sumAll } from "../../../engines/decimal";
import { type PreviousFiling, previousSet, reasonLines, reasonRecords } from "./correction";
import { amountOf, type ReturnRows, type Row, record, row } from "./dphdp3Rows";
import { amountLine, type Dphdp3Query, type EpoContext } from "./model";
import { filedAmount, vetyNamed } from "./previous";
import { integerText, nonZero, veta, type XmlElement } from "./xml";

const known = (filings: ReadonlyArray<PreviousFiling>, vetaName: string, attr: string) =>
  sumAll(
    EffectArray.flatMap(filings, (f) =>
      EffectArray.map(vetyNamed(f.filed, vetaName), (v) => filedAmount(v.attrs.get(attr))),
    ),
  );

const differences = (
  filings: ReadonlyArray<PreviousFiling>,
  vetaName: string,
  rows: ReadonlyArray<Row>,
): ReadonlyArray<Row> =>
  EffectArray.map(rows, ([name, value]) =>
    row(name, BigDecimal.subtract(value, known(filings, vetaName, name))),
  );

/** Rows a taxpayer adds in EPO (ř.61 and ř.60 in Veta6, Veta5 coefficients, …). */
const MANUAL_TOTALS = ["dan_vrac", "uprav_odp"];
const ROW_RECORDS = ["Veta1", "Veta2", "Veta3", "Veta4", "Veta5"];

const manualRows = (
  filings: ReadonlyArray<PreviousFiling>,
  computed: ReadonlySet<string>,
): ReadonlyArray<TaxExportWarning> => {
  const manual = EffectArray.some(filings, (f) =>
    EffectArray.some(f.filed.vety, (v) => {
      const watched = ROW_RECORDS.includes(v.name)
        ? (name: string) => !computed.has(name)
        : (name: string) => v.name === "Veta6" && MANUAL_TOTALS.includes(name);
      return EffectArray.some(
        [...v.attrs],
        ([name, text]) => watched(name) && !BigDecimal.isZero(filedAmount(text)),
      );
    }),
  );
  return manual ? [{ code: "previous_filing_manual_rows", severity: "warning" }] : [];
};

const names = (rows: ReadonlyArray<Row>) => EffectArray.map(rows, ([name]) => name);

const computedNames = (rows: ReadonlyArray<ReadonlyArray<Row>>): ReadonlySet<string> =>
  new Set([...EffectArray.flatMap(rows, names), "odp_sum_nar"]);

const outcomeWarnings = (
  ctx: EpoContext<Dphdp3Query>,
  complete: boolean,
  changed: boolean,
  dano: BigDecimal.BigDecimal,
): ReadonlyArray<TaxExportWarning> => {
  const warnings: Array<TaxExportWarning> = [];
  if (complete && !changed) warnings.push({ code: "no_changes", severity: "error" });
  // §141(2) and (4): a return lowering or keeping the tax states its reasons in an attachment.
  if (
    changed &&
    !BigDecimal.isPositive(dano) &&
    reasonLines(ctx.query.correction.reason).length === 0
  ) {
    warnings.push({ code: "supplementary_reason_missing", severity: "warning" });
  }
  return warnings;
};

const vetaSix = (
  output: BigDecimal.BigDecimal,
  deduction: BigDecimal.BigDecimal,
  dano: BigDecimal.BigDecimal,
): XmlElement =>
  veta("Veta6", [
    ["dan_zocelk", nonZero(output, integerText)],
    ["odp_zocelk", nonZero(deduction, integerText)],
    ["dano", integerText(dano)],
  ]);

const difference = (ctx: EpoContext<Dphdp3Query>, rows: ReturnRows) => {
  const set = previousSet(ctx, {
    typeAttr: "dapdph_forma",
    baselineTypes: ["B", "O"],
    amounts: [
      ["Veta1", "all"],
      ["Veta2", "all"],
      ["Veta4", "all"],
      ["Veta6", "all"],
    ],
  });
  const filings = set.baseline === null ? set.deltas : [set.baseline, ...set.deltas];
  const output = differences(filings, "Veta1", EffectArray.flatten(rows.output));
  const exempt = differences(filings, "Veta2", rows.exempt);
  const bases = differences(filings, "Veta4", rows.bases);
  const deductions = differences(filings, "Veta4", rows.deductions);
  const taxNames = new Set(EffectArray.map(rows.output, ([, [name]]) => name));
  const outputTax = sumAll(
    EffectArray.map(
      EffectArray.filter(output, ([name]) => taxNames.has(name)),
      amountOf,
    ),
  );
  const deduction = sumAll(EffectArray.map(deductions, amountOf));
  const dano = BigDecimal.subtract(outputTax, deduction);
  const changed = EffectArray.some(
    [...output, ...exempt, ...bases, ...deductions],
    (r) => !BigDecimal.isZero(amountOf(r)),
  );
  return {
    body: [
      ...record("Veta1", output),
      ...record("Veta2", exempt),
      ...record("Veta4", [...bases, ...deductions, row("odp_sum_nar", deduction)]),
      vetaSix(outputTax, deduction, dano),
      ...reasonRecords(ctx.query.correction.reason),
    ],
    summary: [
      amountLine("output_vat", outputTax),
      amountLine("input_vat", deduction),
      amountLine("vat_difference", dano),
    ],
    warnings: [
      ...set.warnings,
      { code: "previous_filing_assessed", severity: "info" } satisfies TaxExportWarning,
      ...manualRows(
        filings,
        computedNames([EffectArray.flatten(rows.output), rows.exempt, rows.bases, rows.deductions]),
      ),
      ...outcomeWarnings(ctx, set.complete, changed, dano),
    ],
  };
};

type Difference = ReturnType<typeof difference>;

export const differenceReturn: {
  (rows: ReturnRows): (ctx: EpoContext<Dphdp3Query>) => Difference;
  (ctx: EpoContext<Dphdp3Query>, rows: ReturnRows): Difference;
} = Fn.dual(2, difference);
