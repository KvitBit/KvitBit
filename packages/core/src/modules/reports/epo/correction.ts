/**
 * What corrective filings share: which request fields each form and filing type uses, the
 * `d_zjist` / `c_jed_vyzvy` trigger, the reasons attachment (`VetaR` kod_sekce D) and the
 * earlier EPO files a DPHDP3 D/E or DPHSHV N filing is computed against.
 */
import type {
  TaxExportWarning,
  TaxExportWireQuery,
  TaxFilingType,
  TaxForm,
} from "@kvitbit/domain/contract";
import { isCorrectiveFiling, TAX_FILING_TYPES } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import * as EffectString from "effect/String";
import type {
  Dpfdp7Correction,
  Dphdp3Correction,
  Dphdp3Query,
  Dphkh1Correction,
  DphshvCorrection,
  DphshvQuery,
  EpoContext,
  EpoCorrection,
} from "./model";
import { taxpayerDic } from "./party";
import type { EpoPeriod } from "./period";
import { type FiledForm, type FiledVeta, readFiledForm, vetyNamed } from "./previous";
import { epoDate, veta, type XmlAttr, type XmlElement } from "./xml";

type CorrectionField = keyof EpoCorrection;

const FIELDS: ReadonlyArray<CorrectionField> = [
  "discoveredOn",
  "callReference",
  "reason",
  "previousFilings",
  "lastKnownTax",
  "lastKnownLoss",
];

/** The fields a corrective filing of each form takes; řádné/opravné filings take none. */
const USES: Readonly<Record<TaxForm, ReadonlyArray<CorrectionField>>> = {
  DPHDP3: ["discoveredOn", "reason", "previousFilings"],
  DPHKH1: ["discoveredOn", "callReference"],
  DPHSHV: ["previousFilings"],
  DPFDP7: ["discoveredOn", "reason", "lastKnownTax", "lastKnownLoss"],
};

const SPACES = /\s+/u;
const LINE_BREAK = /\r?\n/u;
const CALL_REFERENCE = /^\d{1,8}\/\d{2}\/\d{4}-\d{5}-\d{6}$/u;
const REASON_MAX = 4000;
/** `poradi` has three digits. */
const REASON_LINES_MAX = 999;
const LINE = 72;
const FILES_MAX = 12;
const FILE_MAX = 512 * 1024;
/** Amount attributes have 14 digits. */
const AMOUNT_MAX = 99_999_999_999_999;

interface QueryIssue {
  readonly path: string;
  readonly reason: string;
}

const chunks = (word: string): ReadonlyArray<string> =>
  // biome-ignore lint/nursery/noMisusedSpread: XSD maxLength counts code points, not graphemes.
  EffectArray.map(EffectArray.chunksOf([...word], LINE), EffectArray.join(""));

const words = (paragraph: string): ReadonlyArray<string> => {
  const parts: ReadonlyArray<string> = EffectString.split(SPACES)(paragraph);
  return EffectArray.flatMap(EffectArray.filter(parts, EffectString.isNonEmpty), chunks);
};

const NO_LINES: ReadonlyArray<string> = [];

const fill = (lines: ReadonlyArray<string>, word: string): ReadonlyArray<string> => {
  const last = lines.at(-1);
  if (last === undefined || last.length + 1 + word.length > LINE) return [...lines, word];
  return [...lines.slice(0, -1), `${last} ${word}`];
};

/** The reasons as lines of at most 72 characters: paragraphs kept, words wrapped. */
export const reasonLines = (reason: string | undefined): ReadonlyArray<string> =>
  EffectArray.flatMap(EffectString.split(LINE_BREAK)(reason ?? ""), (paragraph) =>
    EffectArray.reduce(words(paragraph), NO_LINES, fill),
  );

/** `VetaR` records, kod_sekce D: "důvody pro podání dodatečného" přiznání. */
export const reasonRecords = (reason: string | undefined): ReadonlyArray<XmlElement> =>
  EffectArray.map(reasonLines(reason), (line, i) =>
    veta("VetaR", [
      ["kod_sekce", "D"],
      ["poradi", String(i + 1)],
      ["t_prilohy", line],
    ]),
  );

const outOfRange = (value: number | undefined, min: number) =>
  value !== undefined && (value < min || value > AMOUNT_MAX);

const valueIssues = (q: TaxExportWireQuery): ReadonlyArray<QueryIssue> => {
  const issues: Array<QueryIssue> = [];
  if (q.callReference !== undefined && !CALL_REFERENCE.test(q.callReference)) {
    issues.push({ path: "callReference", reason: "call_reference_format" });
  }
  const reason = q.reason ?? "";
  if (reason.length > REASON_MAX || reasonLines(reason).length > REASON_LINES_MAX) {
    issues.push({ path: "reason", reason: "too_long" });
  }
  const files = q.previousFilings ?? [];
  if (files.length > FILES_MAX || EffectArray.some(files, (f) => f.length > FILE_MAX)) {
    issues.push({ path: "previousFilings", reason: "too_long" });
  }
  if (outOfRange(q.lastKnownTax, -AMOUNT_MAX)) {
    issues.push({ path: "lastKnownTax", reason: "out_of_range" });
  }
  if (outOfRange(q.lastKnownLoss, 0))
    issues.push({ path: "lastKnownLoss", reason: "out_of_range" });
  return issues;
};

/** A corrective field the form and filing type do not use is rejected, not ignored. */
export const correctionIssues: {
  (filingType: TaxFilingType): (q: TaxExportWireQuery) => ReadonlyArray<QueryIssue>;
  (q: TaxExportWireQuery, filingType: TaxFilingType): ReadonlyArray<QueryIssue>;
} = Fn.dual(2, (q: TaxExportWireQuery, filingType: TaxFilingType): ReadonlyArray<QueryIssue> => {
  const uses = isCorrectiveFiling(filingType) ? USES[q.form] : [];
  const unused = EffectArray.filter(
    FIELDS,
    (field) => q[field] !== undefined && !uses.includes(field),
  );
  return [
    ...EffectArray.map(unused, (path) => ({ path, reason: "not_applicable" })),
    ...valueIssues(q),
  ];
});

export const NO_CORRECTION: EpoCorrection = {
  discoveredOn: undefined,
  callReference: undefined,
  reason: undefined,
  previousFilings: [],
  lastKnownTax: undefined,
  lastKnownLoss: 0,
};

export const dphdp3CorrectionOf = (
  q: Pick<TaxExportWireQuery, "discoveredOn" | "reason" | "previousFilings">,
): Dphdp3Correction => ({
  discoveredOn: q.discoveredOn,
  reason: q.reason,
  previousFilings: q.previousFilings ?? [],
});

export const dphkh1CorrectionOf = (
  q: Pick<TaxExportWireQuery, "discoveredOn" | "callReference">,
): Dphkh1Correction => ({
  discoveredOn: q.discoveredOn,
  callReference: q.callReference,
});

export const dphshvCorrectionOf = (
  q: Pick<TaxExportWireQuery, "previousFilings">,
): DphshvCorrection => ({
  previousFilings: q.previousFilings ?? [],
});

export const dpfdp7CorrectionOf = (
  q: Pick<TaxExportWireQuery, "discoveredOn" | "reason" | "lastKnownTax" | "lastKnownLoss">,
): Dpfdp7Correction => ({
  discoveredOn: q.discoveredOn,
  reason: q.reason,
  lastKnownTax: q.lastKnownTax,
  lastKnownLoss: q.lastKnownLoss ?? 0,
});

export const isCorrective = (ctx: EpoContext): boolean => isCorrectiveFiling(ctx.query.filingType);

/** DPHDP3 D/E and DPHSHV N report only changes against the earlier filings. */
export const isDeltaFiling = (ctx: EpoContext): boolean =>
  isCorrective(ctx) && (ctx.query.form === "DPHDP3" || ctx.query.form === "DPHSHV");

const triggerOf = (
  query: EpoContext["query"],
): {
  readonly discoveredOn: TaxExportWireQuery["discoveredOn"];
  readonly callReference: string | undefined;
} => {
  switch (query.form) {
    case "DPHKH1":
      return {
        discoveredOn: query.correction.discoveredOn,
        callReference: query.correction.callReference,
      };
    case "DPHDP3":
    case "DPFDP7":
      return { discoveredOn: query.correction.discoveredOn, callReference: undefined };
    case "DPHSHV":
      return { discoveredOn: undefined, callReference: undefined };
  }
};

/** `d_zjist` (and DPHKH1 `c_jed_vyzvy`) for a corrective filing's VetaD. */
export const triggerAttrs = (ctx: EpoContext): ReadonlyArray<XmlAttr> => {
  if (!isCorrective(ctx)) return [];
  const { discoveredOn, callReference } = triggerOf(ctx.query);
  return [
    ["d_zjist", discoveredOn === undefined ? undefined : epoDate(discoveredOn)],
    ["c_jed_vyzvy", callReference],
  ];
};

// DPHKH1 N/E: "buď d_zjist anebo č.j. výzvy" (DPHKH1.txt, d_zjist); Kvitbit asks for exactly one.
const triggerMissing = (ctx: EpoContext): TaxExportWarning | null => {
  const { discoveredOn, callReference } = triggerOf(ctx.query);
  if (ctx.query.form === "DPHKH1") {
    return (discoveredOn === undefined) === (callReference === undefined)
      ? { code: "kh_trigger_required", severity: "error" }
      : null;
  }
  return discoveredOn === undefined ? { code: "discovery_date_required", severity: "error" } : null;
};

/** The trigger checks of a corrective filing; DPHSHV N has no `d_zjist`. */
export const triggerWarnings = (ctx: EpoContext): ReadonlyArray<TaxExportWarning> => {
  if (!isCorrective(ctx) || ctx.query.form === "DPHSHV") return [];
  const missing = triggerMissing(ctx);
  const { discoveredOn } = triggerOf(ctx.query);
  // Reasons are found after the period starts and never in the future.
  const future =
    discoveredOn !== undefined &&
    (discoveredOn > ctx.filedOn || discoveredOn < ctx.query.period.from);
  return [
    ...(missing === null ? [] : [missing]),
    ...(future ? [{ code: "discovery_date_invalid" as const, severity: "error" as const }] : []),
  ];
};

/** One earlier filing that passed the checks; `number` is its 1-based place in the request. */
export interface PreviousFiling {
  readonly number: number;
  readonly filed: FiledForm;
  readonly type: string;
  /** `d_poddp` as YYYYMMDD, 0 when missing. */
  readonly filedOn: number;
}

export interface PreviousSet {
  readonly baseline: PreviousFiling | null;
  /** Dodatečné/následné filings after the baseline, in request order. */
  readonly deltas: ReadonlyArray<PreviousFiling>;
  readonly warnings: ReadonlyArray<TaxExportWarning>;
  /** False when a blocking check failed: the figures read are then incomplete. */
  readonly complete: boolean;
}

const firstVeta = (filed: FiledForm, name: string): FiledVeta | undefined =>
  vetyNamed(filed, name)[0];

const present = (text: string | undefined): text is string => text !== undefined && text !== "";

const sameNumber = (text: string | undefined, value: number | null) =>
  value === null ? !present(text) : Number(text) === value;

const samePeriod = (vetaD: FiledVeta, period: EpoPeriod) =>
  Number(vetaD.attrs.get("rok")) === period.year &&
  sameNumber(vetaD.attrs.get("mesic"), period.month) &&
  sameNumber(vetaD.attrs.get("ctvrt"), period.quarter);

/** A file without the taxpayer's DIČ is foreign unless the Workspace has none either. */
const sameTaxpayer = (filed: FiledForm, ctx: EpoContext) => {
  const dic = taxpayerDic(ctx.taxpayer);
  return dic === null || firstVeta(filed, "VetaP")?.attrs.get("dic") === dic;
};

/** `D.M.YYYY` → YYYYMMDD for ordering; 0 when missing. */
const epoDay = (text: string | undefined): number => {
  const [day = "0", month = "0", year = "0"] = EffectString.split(".")(text ?? "");
  return Number(year) * 10_000 + Number(month) * 100 + Number(day) || 0;
};

const problem = (code: TaxExportWarning["code"], number: number): TaxExportWarning => ({
  code,
  severity: "error",
  subject: String(number),
});

/** How a form's earlier filings are read. */
export interface PreviousSpec {
  /** The VetaD attribute holding the filing type. */
  readonly typeAttr: string;
  /** The filing types that start the record (DPHDP3 B/O, DPHSHV R). */
  readonly baselineTypes: ReadonlyArray<string>;
  /** Records whose amounts are read: every attribute, or the ones named. */
  readonly amounts: ReadonlyArray<readonly [veta: string, attrs: ReadonlyArray<string> | "all"]>;
}

const DECIMAL = /^-?\d{1,17}(?:\.\d{1,4})?$/u;

/** An unreadable amount would silently count as zero, so the file is refused instead. */
const amountsReadable = (filed: FiledForm, spec: PreviousSpec) =>
  EffectArray.every(spec.amounts, ([name, attrs]) =>
    EffectArray.every(vetyNamed(filed, name), (v) =>
      EffectArray.every([...v.attrs], ([attr, text]) =>
        attrs === "all" || attrs.includes(attr) ? DECIMAL.test(text) : true,
      ),
    ),
  );

type Checked = PreviousFiling | TaxExportWarning;

const isFiling = (c: Checked): c is PreviousFiling => "filed" in c;
const isProblem = (c: Checked): c is TaxExportWarning => !("filed" in c);

const checkFiled = (ctx: EpoContext, filed: FiledForm, spec: PreviousSpec, number: number) => {
  const vetaD = firstVeta(filed, "VetaD");
  const type = vetaD?.attrs.get(spec.typeAttr);
  const known = TAX_FILING_TYPES[ctx.query.form];
  const typed = EffectArray.some(known, (t) => t === type);
  if (vetaD === undefined || !typed || !amountsReadable(filed, spec)) {
    return problem("previous_filing_invalid", number);
  }
  if (!(samePeriod(vetaD, ctx.query.period) && sameTaxpayer(filed, ctx))) {
    return problem("previous_filing_mismatch", number);
  }
  return { number, filed, type: type ?? "", filedOn: epoDay(vetaD.attrs.get("d_poddp")) };
};

const checkText = (ctx: EpoContext, spec: PreviousSpec, text: string, number: number): Checked => {
  const read = readFiledForm(text);
  if (read._tag === "None") return problem("previous_filing_invalid", number);
  if (read.value.form !== ctx.query.form) return problem("previous_filing_mismatch", number);
  return checkFiled(ctx, read.value, spec, number);
};

/** Two files with the same records are the same filing, however they are formatted. */
const recordsKey = (filing: PreviousFiling): string =>
  EffectArray.join(
    EffectArray.map(
      filing.filed.vety,
      (v) =>
        `${v.name}\u0001${EffectArray.join(
          EffectArray.map([...v.attrs], ([name, value]) => `${name}\u0002${value}`),
          "\u0003",
        )}`,
    ),
    "\u0000",
  );

const duplicates = (filings: ReadonlyArray<PreviousFiling>): ReadonlyArray<TaxExportWarning> =>
  EffectArray.flatMap(filings, (filing, i) =>
    EffectArray.some(filings.slice(0, i), (earlier) => recordsKey(earlier) === recordsKey(filing))
      ? [problem("previous_filing_duplicate", filing.number)]
      : [],
  );

const isBaseline = (spec: PreviousSpec) => (f: PreviousFiling) =>
  spec.baselineTypes.includes(f.type);

const REQUIRED: PreviousSet = {
  baseline: null,
  deltas: [],
  warnings: [{ code: "previous_filing_required", severity: "error" }],
  complete: false,
};

/**
 * The earlier filings of a DPHDP3 D/E or DPHSHV N filing: exactly one baseline (DPHDP3 B/O,
 * DPHSHV R) and any dodatečné/následné filings since. The caller leaves out a filing an
 * opravné one replaced.
 */
export const previousSet: {
  (spec: PreviousSpec): (ctx: EpoContext<Dphdp3Query | DphshvQuery>) => PreviousSet;
  (ctx: EpoContext<Dphdp3Query | DphshvQuery>, spec: PreviousSpec): PreviousSet;
} = Fn.dual(2, (ctx: EpoContext<Dphdp3Query | DphshvQuery>, spec: PreviousSpec): PreviousSet => {
  const texts = ctx.query.correction.previousFilings;
  if (texts.length === 0) return REQUIRED;
  const checked = EffectArray.map(texts, (text, i) => checkText(ctx, spec, text, i + 1));
  const filings = EffectArray.filter(checked, isFiling);
  const baselines = EffectArray.filter(filings, isBaseline(spec));
  const baselineIssue: ReadonlyArray<TaxExportWarning> =
    baselines.length === 1 ? [] : [{ code: "previous_filing_baseline", severity: "error" }];
  const warnings = [
    ...EffectArray.filter(checked, isProblem),
    ...duplicates(filings),
    ...baselineIssue,
  ];
  return {
    baseline: baselines[0] ?? null,
    deltas: EffectArray.filter(filings, (f) => !isBaseline(spec)(f)),
    warnings,
    complete: warnings.length === 0,
  };
});
