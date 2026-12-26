/**
 * Validates one drafted source row, with a person's corrections applied, into the row the import
 * runner writes. A row that cannot be written names the field or the reason (ADR 0019).
 */
import type { IsoDate, Money } from "@kvitbit/domain/contract";
import { VAT_RATE_TABLE, VatMath } from "@kvitbit/domain/engines";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import * as EffectString from "effect/String";
import * as Struct from "effect/Struct";
import type { ContactDraft, DocumentDraft, ExpenseDraft, PaymentDraft } from "./drafts";
import { parseIsoDate } from "./normalize";
import type {
  ImportedContact,
  ImportedDocument,
  ImportedDocumentLine,
  ImportedExpense,
  ImportedPayment,
} from "./types";

export type SourceField =
  | "number"
  | "issuedOn"
  | "dueOn"
  | "taxableSupplyOn"
  | "paidOn"
  | "amount"
  | "total"
  | "name"
  | "ico"
  | "dic";

type SourceValues = Readonly<Partial<Record<SourceField, string | null>>>;
export type SourceEdits = Readonly<Partial<Record<SourceField, string>>>;

type RowProblem =
  | { readonly _tag: "InvalidField"; readonly field: SourceField; readonly reason: string }
  | { readonly _tag: "Unsupported"; readonly reason: string };

/** What a list shows for a row, whether or not the row is valid. */
export interface RowLabel {
  readonly number: string | null;
  readonly name: string | null;
  readonly total: Money | null;
  readonly date: IsoDate | null;
}

/** A checked row. `source` holds the file's own text for each field a person can correct. */
export interface CheckedRow<Row> {
  readonly label: RowLabel;
  readonly source: SourceValues;
  readonly row: Row | null;
  readonly problem: RowProblem | null;
}

const invalid = (field: SourceField, reason: string): RowProblem => ({
  _tag: "InvalidField",
  field,
  reason,
});
const unsupported = (reason: string): RowProblem => ({ _tag: "Unsupported", reason });

const decimalOf = (raw: string | null | undefined): BigDecimal.BigDecimal | null =>
  raw === null || raw === undefined
    ? null
    : Option.getOrNull(BigDecimal.fromString(EffectString.trim(raw)));

const isDecimal = (raw: string): boolean => decimalOf(raw) !== null;

const moneyOf = (raw: string | null, currency: Money["currency"]): Money | null => {
  const amount = decimalOf(raw);
  return amount === null ? null : { amount: BigDecimal.normalize(amount), currency };
};

const present = (value: string | null | undefined): string | null => {
  const trimmed = value === null || value === undefined ? "" : EffectString.trim(value);
  return trimmed === "" ? null : trimmed;
};

/** An absent optional date is fine; one that is there but unreadable is not. */
const dateProblem = (
  field: SourceField,
  raw: string | null,
  required: boolean,
): RowProblem | null => {
  if (present(raw) === null) return required ? invalid(field, "import.missing_value") : null;
  return parseIsoDate(raw) === null ? invalid(field, "import.invalid_date") : null;
};

const firstProblem = (problems: ReadonlyArray<RowProblem | null>): RowProblem | null =>
  Option.getOrNull(EffectArray.findFirst(problems, (problem) => problem !== null));

const checked = <Row>(
  parts: Pick<CheckedRow<Row>, "label" | "source">,
  problem: RowProblem | null,
  row: () => Row | null,
): CheckedRow<Row> =>
  problem === null ? { ...parts, row: row(), problem: null } : { ...parts, row: null, problem };

export const checkContact = ({
  draft,
  edits,
}: {
  readonly draft: ContactDraft;
  readonly edits: SourceEdits;
}): CheckedRow<ImportedContact> => {
  const name = present(edits.name ?? draft.name);
  const label = { number: null, name, total: null, date: null };
  const source = { name: draft.name, ico: draft.ico, dic: draft.dic };
  return checked(
    { label, source },
    name === null ? invalid("name", "import.missing_value") : null,
    () => ({
      ...draft,
      name: name ?? "",
      ico: edits.ico === undefined ? draft.ico : present(edits.ico),
      dic: edits.dic === undefined ? draft.dic : present(edits.dic),
    }),
  );
};

const EARLIEST_TAX_DATE = VAT_RATE_TABLE[0]?.from;

/** VatMath has no rates before its table starts, so such a row cannot be computed. */
const taxDateProblem = (taxPoint: IsoDate | null): RowProblem | null =>
  taxPoint !== null && EARLIEST_TAX_DATE !== undefined && taxPoint < EARLIEST_TAX_DATE
    ? unsupported("import.tax_date_unsupported")
    : null;

const areLinesReadable = (lines: ReadonlyArray<ImportedDocumentLine>): boolean =>
  EffectArray.every(lines, (line) => isDecimal(line.quantity) && isDecimal(line.unitPrice));

/** The document total for lists. Matching uses the core's own computation instead. */
const labelTotal = (draft: DocumentDraft, taxPoint: IsoDate | null): Money | null => {
  if (taxPoint === null || taxDateProblem(taxPoint) !== null) return null;
  if (draft.lines.length === 0 || !areLinesReadable(draft.lines)) return null;
  const { gross } = VatMath.calculate({
    lines: EffectArray.map(draft.lines, (line) => ({
      quantity: BigDecimal.fromStringUnsafe(line.quantity),
      unitPrice: BigDecimal.fromStringUnsafe(line.unitPrice),
      treatment: line.vat,
    })),
    currency: draft.currency,
    taxPoint,
    pricesIncludeVat: draft.pricesIncludeVat,
    fx: null,
    paymentRounding: "none",
  });
  return gross;
};

type DateField = "issuedOn" | "dueOn" | "taxableSupplyOn";
type SourceDates = Readonly<Record<DateField, string | null>>;

/** The corrected dates of a document or an expense, still as text, and the ones both need. */
const datesOf = (draft: SourceDates, edits: SourceEdits) => {
  const raw: SourceDates = {
    issuedOn: edits.issuedOn ?? draft.issuedOn,
    dueOn: edits.dueOn ?? draft.dueOn,
    taxableSupplyOn: edits.taxableSupplyOn ?? draft.taxableSupplyOn,
  };
  const issuedOn = parseIsoDate(raw.issuedOn);
  return { raw, issuedOn, taxPoint: parseIsoDate(raw.taxableSupplyOn) ?? issuedOn };
};
type RowDates = ReturnType<typeof datesOf>;

const datesProblem = ({ raw }: RowDates): RowProblem | null =>
  firstProblem([
    dateProblem("issuedOn", raw.issuedOn, true),
    dateProblem("dueOn", raw.dueOn, false),
    dateProblem("taxableSupplyOn", raw.taxableSupplyOn, false),
  ]);

const linesProblem = ({ kind, lines, manualFxRate }: DocumentDraft): RowProblem | null => {
  if (kind === null) return unsupported("document.unsupported_type");
  if (lines.length === 0) return unsupported("document.empty_lines");
  if (!areLinesReadable(lines)) return unsupported("import.invalid_line");
  return manualFxRate === undefined || isDecimal(manualFxRate)
    ? null
    : unsupported("import.invalid_exchange_rate");
};

const documentRow = (
  draft: DocumentDraft,
  number: string | null,
  { raw, issuedOn }: RowDates,
): ImportedDocument | null => {
  const { kind } = draft;
  const [firstLine, ...restLines] = draft.lines;
  if (kind === null || issuedOn === null || number === null || firstLine === undefined) return null;
  return {
    ...draft,
    kind,
    number,
    issuedOn,
    dueOn: parseIsoDate(raw.dueOn) ?? issuedOn,
    taxableSupplyOn: parseIsoDate(raw.taxableSupplyOn) ?? undefined,
    lines: [firstLine, ...restLines],
    payments: [],
  };
};

export const checkDocument = ({
  draft,
  edits,
  customer,
}: {
  readonly draft: DocumentDraft;
  readonly edits: SourceEdits;
  readonly customer: string | null;
}): CheckedRow<ImportedDocument> => {
  const number = present(edits.number ?? draft.number);
  const dates = datesOf(draft, edits);
  return checked(
    {
      label: {
        number,
        name: customer,
        total: labelTotal(draft, dates.taxPoint),
        date: dates.issuedOn,
      },
      source: Struct.pick(draft, ["number", "issuedOn", "dueOn", "taxableSupplyOn"]),
    },
    firstProblem([
      linesProblem(draft),
      number === null ? invalid("number", "import.missing_value") : null,
      datesProblem(dates),
      taxDateProblem(dates.taxPoint),
    ]),
    () => documentRow(draft, number, dates),
  );
};

const totalProblem = (total: string | null): RowProblem | null => {
  if (total === null) return invalid("total", "import.missing_value");
  return isDecimal(total) ? null : invalid("total", "import.invalid_amount");
};

const areVatLinesReadable = ({ vatLines }: ExpenseDraft): boolean =>
  EffectArray.every(vatLines, (line) => isDecimal(line.base) && isDecimal(line.vat));

const expenseRow = (
  draft: ExpenseDraft,
  number: string | null,
  total: string | null,
  { raw, issuedOn }: RowDates,
): ImportedExpense | null =>
  issuedOn === null || total === null
    ? null
    : {
        ...draft,
        supplierDocumentNumber: number,
        issuedOn,
        dueOn: parseIsoDate(raw.dueOn),
        taxableSupplyOn: parseIsoDate(raw.taxableSupplyOn),
        total,
        payments: [],
      };

export const checkExpense = ({
  draft,
  edits,
  supplier,
}: {
  readonly draft: ExpenseDraft;
  readonly edits: SourceEdits;
  readonly supplier: string | null;
}): CheckedRow<ImportedExpense> => {
  const number = present(edits.number ?? draft.supplierDocumentNumber);
  const total = present(edits.total ?? draft.total);
  const dates = datesOf(draft, edits);
  return checked(
    {
      label: {
        number,
        name: supplier ?? draft.supplierManual?.name ?? null,
        total: moneyOf(total, draft.currency),
        date: dates.issuedOn,
      },
      source: {
        number: draft.supplierDocumentNumber,
        ...Struct.pick(draft, ["issuedOn", "dueOn", "taxableSupplyOn", "total"]),
      },
    },
    firstProblem([
      areVatLinesReadable(draft) ? null : unsupported("import.invalid_line"),
      datesProblem(dates),
      totalProblem(total),
      draft.vatLines.length === 0 ? null : taxDateProblem(dates.taxPoint),
    ]),
    () => expenseRow(draft, number, total, dates),
  );
};

export const checkPayment = ({
  draft,
  edits,
  target,
}: {
  readonly draft: PaymentDraft;
  readonly edits: SourceEdits;
  /** The document or expense it pays, as its list label names it. */
  readonly target: Pick<RowLabel, "number" | "name">;
}): CheckedRow<ImportedPayment> => {
  const amount = present(edits.amount ?? draft.amount);
  const paidRaw = edits.paidOn ?? draft.paidOn;
  const paidOn = parseIsoDate(paidRaw);
  const problem = firstProblem([
    amount === null ? invalid("amount", "import.missing_value") : null,
    amount === null || isDecimal(amount) ? null : invalid("amount", "import.invalid_amount"),
    dateProblem("paidOn", paidRaw, true),
  ]);
  return checked(
    {
      label: { ...target, total: moneyOf(amount, draft.currency), date: paidOn },
      source: { amount: draft.amount, paidOn: draft.paidOn },
    },
    problem,
    () => (amount === null || paidOn === null ? null : { ...draft, amount, paidOn }),
  );
};

/** The fields a person may correct on each kind of row. */
export const EDITABLE_FIELDS: Readonly<
  Record<"contact" | "document" | "expense" | "payment", ReadonlyArray<SourceField>>
> = {
  contact: ["name", "ico", "dic"],
  document: ["number", "issuedOn", "dueOn", "taxableSupplyOn"],
  expense: ["number", "issuedOn", "dueOn", "taxableSupplyOn", "total"],
  payment: ["paidOn", "amount"],
};
