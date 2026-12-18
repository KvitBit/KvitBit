import {
  type AttachmentId,
  type BankMovementId,
  type ContactId,
  CurrencyCode,
  type Deductibility,
  type ExpenseSettlement as DomainExpenseSettlement,
  type ExpenseId,
  ExpenseInput,
  type ExpenseStatus,
  type ExpenseSummary,
  ExpenseSupplierCountry,
  type ExpenseSupplierRef,
  type ExpenseVatLineInput,
  type ExpenseView,
  IsoDate,
  type Money,
  type PaymentId,
  type PaymentMethod,
  type PaymentView,
  type VatTreatment,
} from "@kvitbit/domain/contract";
import { ExpenseSearch } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export type ExpenseSettlement = DomainExpenseSettlement;

interface ExpenseSupplierData {
  readonly country: string | null;
  readonly contactId: ContactId | null;
  readonly name: string | null;
  readonly ico: string | null;
  readonly dic: string | null;
}

interface ExpenseVatLineData {
  readonly treatment: VatTreatment;
  readonly base: string;
  readonly vat: string;
  readonly selfAssessed: "standard" | "reduced" | null;
}

export type ExpenseDeductibility = Deductibility;

export interface ExpenseAttachmentData {
  readonly id: AttachmentId;
  readonly expenseId: ExpenseId;
  readonly name: string;
  readonly contentType: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly createdAt: string;
}

interface ExpenseMoneyData {
  readonly amount: string;
  readonly currency: CurrencyCode;
}

interface ExpenseVatBucketData {
  readonly treatment: VatTreatment;
  readonly ratePercent: string;
  readonly base: string;
  readonly vat: string;
  readonly gross: string;
  readonly vatCzk: string | null;
}

interface ExpenseFxData {
  readonly rate: string;
  readonly quantity: number;
  readonly fixingDate: IsoDate | null;
  readonly source: "cnb" | "manual";
}

export interface ExpenseSummaryData {
  readonly id: ExpenseId;
  readonly revision: number;
  readonly status: ExpenseStatus;
  readonly supplierName: string | null;
  readonly supplierDocumentNumber: string | null;
  readonly variableSymbol: string | null;
  readonly issuedOn: IsoDate | null;
  readonly total: string | null;
  readonly currency: CurrencyCode | null;
  readonly category: string | null;
  readonly tags: ReadonlyArray<string>;
  readonly attachments: number;
  readonly settlement: ExpenseSettlement;
}

export interface ExpenseDetailData {
  readonly id: ExpenseId;
  readonly revision: number;
  readonly status: ExpenseStatus;
  readonly supplier: ExpenseSupplierData | null;
  readonly supplierDocumentNumber: string | null;
  readonly variableSymbol: string | null;
  readonly issuedOn: IsoDate | null;
  readonly taxableSupplyOn: IsoDate | null;
  readonly dueOn: IsoDate | null;
  readonly currency: CurrencyCode | null;
  readonly total: string | null;
  readonly vat: ReadonlyArray<ExpenseVatLineData> | null;
  readonly buckets: ReadonlyArray<ExpenseVatBucketData>;
  readonly fx: ExpenseFxData | null;
  readonly totalCzk: string | null;
  readonly deductibility: ExpenseDeductibility;
  readonly deductibleVat: ExpenseMoneyData | null;
  readonly deductibleVatCzk: string | null;
  readonly category: string | null;
  readonly tags: ReadonlyArray<string>;
  readonly note: string | null;
  readonly attachments: ReadonlyArray<ExpenseAttachmentData>;
  readonly payment: {
    readonly settlement: ExpenseSettlement;
    readonly paid: ExpenseMoneyData | null;
    readonly payments: number;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ExpensePaymentData {
  readonly id: PaymentId;
  readonly amount: ExpenseMoneyData;
  readonly paidOn: IsoDate;
  readonly method: PaymentMethod;
  readonly note: string | null;
  readonly bankMovementId: BankMovementId | null;
  readonly createdAt: string;
}

export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
export const ALLOWED_ATTACHMENT_TYPES: ReadonlyArray<string> = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/heic",
];

export const COMMON_CURRENCIES: ReadonlyArray<CurrencyCode> = [
  CurrencyCode.make("CZK"),
  CurrencyCode.make("EUR"),
  CurrencyCode.make("USD"),
  CurrencyCode.make("GBP"),
];

export const EXPENSE_VAT_TREATMENTS: ReadonlyArray<VatTreatment> = [
  "standard",
  "reduced",
  "reverse_charge",
  "exempt_intra_eu_goods",
  "outside_scope",
];

export const PAYMENT_METHODS: ReadonlyArray<PaymentMethod> = [
  "bank_transfer",
  "card",
  "cash",
  "other",
];

// --- Closed contract projections ------------------------------------------------------------------

const formatDecimal = (value: BigDecimal.BigDecimal): string => BigDecimal.format(value);
const formatNullableDecimal = (value: BigDecimal.BigDecimal | null): string | null =>
  value === null ? null : formatDecimal(value);
const formatMoney = (money: Money): ExpenseMoneyData => ({
  amount: formatDecimal(money.amount),
  currency: money.currency,
});
const formatNullableMoney = (money: Money | null): ExpenseMoneyData | null =>
  money === null ? null : formatMoney(money);

export const deductibilityPercent = (d: ExpenseDeductibility): number =>
  d === "full" ? 100 : d === "none" ? 0 : d.partial;

export const decodeExpenseSummary = (r: ExpenseSummary): ExpenseSummaryData | null => ({
  id: r.id,
  revision: r.revision,
  status: r.status,
  supplierName: r.supplierName,
  supplierDocumentNumber: r.supplierDocumentNumber,
  variableSymbol: r.variableSymbol,
  issuedOn: r.issuedOn,
  total: formatNullableDecimal(r.total),
  currency: r.currency,
  category: r.category,
  tags: r.tags,
  attachments: r.attachments,
  settlement: r.settlement,
});

const supplierFromRef = (
  supplier: ExpenseSupplierRef | null | undefined,
): ExpenseSupplierData | null => {
  if (supplier === null || supplier === undefined) return null;
  if ("contact" in supplier) {
    return { contactId: supplier.contact, name: null, ico: null, dic: null, country: null };
  }
  if ("ico" in supplier) {
    return { contactId: null, name: null, ico: supplier.ico, dic: null, country: null };
  }
  return {
    contactId: null,
    name: supplier.manual.name,
    ico: supplier.manual.ico ?? null,
    dic: supplier.manual.dic ?? null,
    country: supplier.manual.country ?? null,
  };
};

const decodeExpenseInputJson = Schema.decodeUnknownOption(Schema.toCodecJson(ExpenseInput));

export function pendingExpenseForm(payload: Schema.Json): ExpenseFormState | null {
  const decoded = decodeExpenseInputJson(payload);
  if (Option.isNone(decoded)) return null;
  const r = decoded.value;
  return expenseFormFromDetail({
    status: r.status ?? "complete",
    supplier: supplierFromRef(r.supplier),
    supplierDocumentNumber: r.supplierDocumentNumber ?? null,
    variableSymbol: r.variableSymbol ?? null,
    issuedOn: r.issuedOn ?? null,
    taxableSupplyOn: r.taxableSupplyOn ?? null,
    dueOn: r.dueOn ?? null,
    currency: r.currency ?? null,
    total: r.total === null || r.total === undefined ? null : formatDecimal(r.total),
    vat:
      r.vat === null || r.vat === undefined
        ? null
        : Arr.map(r.vat, (line) => ({
            treatment: line.treatment,
            base: formatDecimal(line.base),
            vat: line.vat === undefined ? "0" : formatDecimal(line.vat),
            selfAssessed: line.selfAssessed ?? null,
          })),
    deductibility: r.deductibility ?? "full",
    category: r.category ?? null,
    tags: r.tags ?? [],
    note: r.note ?? null,
  });
}

export const decodeExpenseDetail = (r: ExpenseView): ExpenseDetailData | null => ({
  id: r.id,
  revision: r.revision,
  status: r.status,
  supplier:
    r.supplier === null
      ? null
      : {
          contactId: r.supplier.contactId,
          name: r.supplier.name,
          ico: r.supplier.ico,
          dic: r.supplier.dic,
          country: r.supplier.country ?? null,
        },
  supplierDocumentNumber: r.supplierDocumentNumber,
  variableSymbol: r.variableSymbol,
  issuedOn: r.issuedOn,
  taxableSupplyOn: r.taxableSupplyOn,
  dueOn: r.dueOn,
  currency: r.currency,
  total: formatNullableDecimal(r.total),
  vat:
    r.vat === null
      ? null
      : Arr.map(r.vat, (line) => ({
          treatment: line.treatment,
          base: formatDecimal(line.base),
          vat: formatDecimal(line.vat),
          selfAssessed: line.selfAssessed,
        })),
  buckets:
    r.totals === null
      ? []
      : Arr.map(r.totals.buckets, (bucket) => ({
          treatment: bucket.treatment,
          ratePercent: formatDecimal(bucket.ratePercent),
          base: formatDecimal(bucket.base),
          vat: formatDecimal(bucket.vat),
          gross: formatDecimal(bucket.gross),
          vatCzk: formatNullableDecimal(bucket.vatCzk),
        })),
  fx:
    r.fx === null
      ? null
      : {
          rate: formatDecimal(r.fx.rate),
          quantity: r.fx.quantity,
          fixingDate: r.fx.fixingDate,
          source: r.fx.source,
        },
  totalCzk: formatNullableDecimal(r.totalCzk),
  deductibility: r.deductibility,
  deductibleVat: formatNullableMoney(r.deductibleVat),
  deductibleVatCzk: formatNullableDecimal(r.deductibleVatCzk),
  category: r.category,
  tags: r.tags,
  note: r.note,
  attachments: r.attachments,
  payment: {
    settlement: r.payment.settlement,
    paid: formatNullableMoney(r.payment.paid),
    payments: r.payment.payments,
  },
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

export const decodePayment = (r: PaymentView): ExpensePaymentData | null => ({
  id: r.id,
  amount: formatMoney(r.amount),
  paidOn: r.paidOn,
  method: r.method,
  note: r.note,
  bankMovementId: r.bankMovementId,
  createdAt: r.createdAt,
});

// --- List filtering -------------------------------------------------------------------------------

export type ExpenseStatusFilter = "all" | "complete" | "incomplete";

export interface ExpenseFilterState {
  readonly status: ExpenseStatusFilter;
  readonly category: string | null;
  readonly search: string;
}

export const filterExpenses: {
  (
    items: ReadonlyArray<ExpenseSummaryData>,
    filter: ExpenseFilterState,
  ): ReadonlyArray<ExpenseSummaryData>;
  (
    filter: ExpenseFilterState,
  ): (items: ReadonlyArray<ExpenseSummaryData>) => ReadonlyArray<ExpenseSummaryData>;
} = Fn.dual(
  2,
  (
    items: ReadonlyArray<ExpenseSummaryData>,
    filter: ExpenseFilterState,
  ): ReadonlyArray<ExpenseSummaryData> =>
    Arr.filter(
      ExpenseSearch.search(items, filter.search),
      (item) =>
        (filter.status === "all" || item.status === filter.status) &&
        (filter.category === null || (item.category ?? "") === filter.category),
    ),
);

export const extractCategories = (
  items: ReadonlyArray<ExpenseSummaryData>,
): ReadonlyArray<string> => {
  const set = new Set<string>();
  for (const item of items) {
    if (item.category !== null && Str.trim(item.category) !== "") set.add(Str.trim(item.category));
  }
  return [...set].sort((a, b) => Str.localeCompare(b)(a));
};

// --- Form state & payload construction ------------------------------------------------------------

export interface VatRowDraft {
  readonly selfAssessed?: ExpenseVatLineData["selfAssessed"];
  readonly id: string;
  readonly treatment: VatTreatment;
  readonly base: string;
  readonly vat: string;
}

export type DeductibilityMode = "full" | "none" | "partial";

export interface ExpenseFormState {
  readonly status: ExpenseStatus;
  readonly supplierName: string;
  readonly supplierContactId: ContactId | null;
  readonly supplierCountry: string;
  readonly supplierIco: string;
  readonly supplierDic: string;
  readonly supplierDocumentNumber: string;
  readonly variableSymbol: string;
  readonly issuedOn: string;
  readonly taxableSupplyOn: string;
  readonly dueOn: string;
  readonly currency: string;
  readonly total: string;
  readonly vatRows: ReadonlyArray<VatRowDraft>;
  readonly deductibilityMode: DeductibilityMode;
  readonly deductiblePercent: string;
  readonly category: string;
  readonly tags: string;
  readonly note: string;
}

export const todayIsoDate = (now?: Date): IsoDate =>
  IsoDate.make(
    DateTime.formatIsoDateUtc(now === undefined ? DateTime.nowUnsafe() : DateTime.makeUnsafe(now)),
  );

export const emptyExpenseForm = (now?: Date): ExpenseFormState => ({
  status: "complete",
  supplierName: "",
  supplierContactId: null,
  supplierCountry: "",
  supplierIco: "",
  supplierDic: "",
  supplierDocumentNumber: "",
  variableSymbol: "",
  issuedOn: todayIsoDate(now),
  taxableSupplyOn: "",
  dueOn: "",
  currency: "CZK",
  total: "",
  vatRows: [],
  deductibilityMode: "full",
  deductiblePercent: "100",
  category: "",
  tags: "",
  note: "",
});

type ExpenseFormFields = Pick<
  ExpenseDetailData,
  | "status"
  | "supplier"
  | "supplierDocumentNumber"
  | "variableSymbol"
  | "issuedOn"
  | "taxableSupplyOn"
  | "dueOn"
  | "currency"
  | "total"
  | "vat"
  | "deductibility"
  | "category"
  | "tags"
  | "note"
>;

export const expenseFormFromDetail = (detail: ExpenseFormFields): ExpenseFormState => {
  const deductMode: DeductibilityMode =
    detail.deductibility === "full" ? "full" : detail.deductibility === "none" ? "none" : "partial";
  return {
    status: detail.status,
    supplierName: detail.supplier?.name ?? "",
    supplierContactId: detail.supplier?.contactId ?? null,
    supplierCountry: detail.supplier?.country ?? "",
    supplierIco: detail.supplier?.ico ?? "",
    supplierDic: detail.supplier?.dic ?? "",
    supplierDocumentNumber: detail.supplierDocumentNumber ?? "",
    variableSymbol: detail.variableSymbol ?? "",
    issuedOn: detail.issuedOn ?? "",
    taxableSupplyOn: detail.taxableSupplyOn ?? "",
    dueOn: detail.dueOn ?? "",
    currency: detail.currency ?? "CZK",
    total: detail.total ?? "",
    vatRows: Arr.map(detail.vat ?? [], (line, i) => ({
      id: `vat-${i}`,
      treatment: line.treatment,
      selfAssessed: line.selfAssessed,
      base: line.base,
      vat: line.vat,
    })),
    deductibilityMode: deductMode,
    deductiblePercent: String(deductibilityPercent(detail.deductibility)),
    category: detail.category ?? "",
    tags: Arr.join(detail.tags, ", "),
    note: detail.note ?? "",
  };
};

const decimalPattern = /^-?\d+(?:\.\d+)?$/;
const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const variableSymbolPattern = /^\d{1,10}$/;
const whitespace = /\s+/g;

const normalizeDecimal = (raw: string): string | null => {
  const cleaned = Str.replace(",", ".")(Str.replace(whitespace, "")(Str.trim(raw)));
  if (cleaned === "" || !decimalPattern.test(cleaned)) return null;
  return cleaned;
};

/** Difference between total and sum of VAT rows (base + vat). Null if total or rows are empty/invalid. */
export const vatBreakdownDifference: {
  (totalRaw: string, rows: ReadonlyArray<VatRowDraft>): number | null;
  (rows: ReadonlyArray<VatRowDraft>): (totalRaw: string) => number | null;
} = Fn.dual(2, (totalRaw: string, rows: ReadonlyArray<VatRowDraft>): number | null => {
  if (rows.length === 0) return null;
  const totalStr = normalizeDecimal(totalRaw);
  if (totalStr === null) return null;
  let sum = 0;
  for (const row of rows) {
    const base = normalizeDecimal(row.base);
    const vat = Str.trim(row.vat) === "" ? "0" : normalizeDecimal(row.vat);
    if (base === null || vat === null) return null;
    sum += Number(base) + Number(vat);
  }
  const diff = Math.round((Number(totalStr) - sum) * 100) / 100;
  return diff;
});

/** Remaining unpaid amount in the expense's currency, or null when unknown. */
export const remainingAmount = (detail: ExpenseDetailData): string | null => {
  if (detail.total === null) return null;
  const totalNum = Number(detail.total);
  const paidNum = detail.payment.paid === null ? 0 : Number(detail.payment.paid.amount);
  if (!(Number.isFinite(totalNum) && Number.isFinite(paidNum))) return null;
  const diff = Math.max(0, Math.round((totalNum - paidNum) * 100) / 100);
  return diff.toFixed(2);
};

interface ExpenseDraftPayload {
  supplier?: ExpenseSupplierRef | null;
  status: ExpenseStatus;
  supplierDocumentNumber?: string | null;
  variableSymbol?: string | null;
  issuedOn?: IsoDate | null;
  taxableSupplyOn?: IsoDate | null;
  dueOn?: IsoDate | null;
  currency?: CurrencyCode | null;
  total?: BigDecimal.BigDecimal | null;
  vat?: Array<ExpenseVatLineInput> | null;
  deductibility?: ExpenseDeductibility;
  category?: string | null;
  tags?: ReadonlyArray<string>;
  note?: string | null;
}

export interface BuiltExpensePayload {
  readonly payload: ExpenseInput;
  readonly errors: Readonly<Record<string, string>>;
}

type ExpenseFieldErrors = Record<string, string>;

const trimmedOrNull = (value: string): string | null => Str.trim(value) || null;
const decodeIsoDate = Schema.decodeOption(IsoDate);
const decodeCurrency = Schema.decodeOption(CurrencyCode);

function expenseSupplier(
  form: ExpenseFormState,
  errors: ExpenseFieldErrors,
): ExpenseSupplierRef | null {
  if (form.supplierContactId !== null) return { contact: form.supplierContactId };
  const name = Str.trim(form.supplierName);
  const ico = trimmedOrNull(form.supplierIco);
  const rawCountry = trimmedOrNull(Str.toUpperCase(form.supplierCountry));
  const validCountry =
    rawCountry !== null && Schema.is(ExpenseSupplierCountry)(rawCountry) ? rawCountry : null;
  if (rawCountry !== null) {
    if (validCountry === null) errors["supplier.manual.country"] = "invalid_country";
    if (name === "") errors["supplier.manual.name"] = "required";
  }
  if (name !== "") {
    return { manual: { name, ico, dic: trimmedOrNull(form.supplierDic), country: validCountry } };
  }
  return ico === null ? null : { ico };
}

function writeExpenseDate(
  payload: ExpenseDraftPayload,
  errors: ExpenseFieldErrors,
  field: "issuedOn" | "taxableSupplyOn" | "dueOn",
  raw: string,
  required = false,
) {
  const date = trimmedOrNull(raw);
  if (date === null) {
    if (required) errors[field] = "required";
    payload[field] = null;
    return;
  }
  const parsed = datePattern.test(date) ? decodeIsoDate(date) : Option.none();
  if (Option.isNone(parsed)) {
    errors[field] = "invalid_date";
  } else {
    payload[field] = parsed.value;
  }
}

function writeExpenseTotal(
  payload: ExpenseDraftPayload,
  errors: ExpenseFieldErrors,
  raw: string,
  required: boolean,
) {
  const total = trimmedOrNull(raw);
  if (total === null) {
    if (required) errors["total"] = "required";
    payload.total = null;
    return;
  }
  const normalized = normalizeDecimal(total);
  const parsed = normalized === null ? Option.none() : BigDecimal.fromString(normalized);
  if (Option.isNone(parsed) || Number(normalized) < 0) errors["total"] = "invalid_number";
  else payload.total = parsed.value;
}

/** Builds a strict ExpenseInput payload and returns client-side validation errors if any. */
export const buildExpensePayload = (form: ExpenseFormState): BuiltExpensePayload => {
  const errors: ExpenseFieldErrors = {};
  const isComplete = form.status === "complete";
  const payload: ExpenseDraftPayload = {
    status: form.status,
    supplier: expenseSupplier(form, errors),
    supplierDocumentNumber: trimmedOrNull(form.supplierDocumentNumber),
  };
  writeExpenseVariableSymbol(payload, errors, form.variableSymbol);
  writeExpenseDate(payload, errors, "issuedOn", form.issuedOn, isComplete);
  writeExpenseDate(payload, errors, "taxableSupplyOn", form.taxableSupplyOn);
  writeExpenseDate(payload, errors, "dueOn", form.dueOn);
  writeExpenseCurrency(payload, errors, form.currency, isComplete);
  writeExpenseTotal(payload, errors, form.total, isComplete);
  payload.vat = expenseVatLines(form.vatRows, errors);
  writeExpenseDeductibility(payload, errors, form);
  payload.category = trimmedOrNull(form.category);
  payload.tags = parseExpenseTags(form.tags);
  payload.note = trimmedOrNull(form.note);
  return { payload, errors };
};

function writeExpenseCurrency(
  payload: ExpenseDraftPayload,
  errors: ExpenseFieldErrors,
  raw: string,
  required: boolean,
) {
  const rawCurrency = Str.toUpperCase(Str.trim(raw));
  if (rawCurrency === "") {
    payload.currency = null;
    if (required) errors["currency"] = "required";
    return;
  }
  const parsedCurrency = decodeCurrency(rawCurrency);
  if (Option.isNone(parsedCurrency)) {
    payload.currency = null;
    errors["currency"] = "invalid_currency";
    return;
  }
  payload.currency = parsedCurrency.value;
}

function parseExpenseTags(raw: string): ReadonlyArray<string> {
  return Arr.filter(
    Arr.map(Str.split(",")(raw), (tag) => Str.trim(tag)),
    (tag) => tag !== "",
  );
}

function supportsSelfAssessed(treatment: VatTreatment): boolean {
  return treatment === "reverse_charge" || treatment === "exempt_intra_eu_goods";
}

function parseOptionalBigDecimal(raw: string): Option.Option<BigDecimal.BigDecimal> {
  const normalized = normalizeDecimal(raw);
  return normalized === null ? Option.none() : BigDecimal.fromString(normalized);
}

function expenseVatLine(
  row: VatRowDraft,
  index: number,
  errors: ExpenseFieldErrors,
): ExpenseVatLineInput | null {
  const base = parseOptionalBigDecimal(row.base);
  const vat =
    Str.trim(row.vat) === ""
      ? Option.some(BigDecimal.fromBigInt(0n))
      : parseOptionalBigDecimal(row.vat);
  if (Option.isNone(base)) errors[`vat.${index}.base`] = "invalid_number";
  if (Option.isNone(vat)) errors[`vat.${index}.vat`] = "invalid_number";
  if (Option.isNone(base) || Option.isNone(vat)) return null;
  const amounts = { treatment: row.treatment, base: base.value, vat: vat.value };
  if (row.selfAssessed === null || row.selfAssessed === undefined) return amounts;
  return supportsSelfAssessed(row.treatment)
    ? { ...amounts, selfAssessed: row.selfAssessed }
    : amounts;
}

function expenseVatLines(rows: ExpenseFormState["vatRows"], errors: ExpenseFieldErrors) {
  if (rows.length === 0) return null;
  const lines: Array<ExpenseVatLineInput> = [];
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (row === undefined) continue;
    const line = expenseVatLine(row, index, errors);
    if (line !== null) lines.push(line);
  }
  return lines;
}

function writeExpenseDeductibility(
  payload: ExpenseDraftPayload,
  errors: ExpenseFieldErrors,
  form: ExpenseFormState,
) {
  if (form.deductibilityMode === "full" || form.deductibilityMode === "none") {
    payload.deductibility = form.deductibilityMode;
    return;
  }
  const pct = Number.parseInt(Str.trim(form.deductiblePercent), 10);
  if (!Number.isInteger(pct) || pct < 1 || pct > 99)
    errors["deductiblePercent"] = "invalid_percent";
  else payload.deductibility = { partial: pct };
}

function writeExpenseVariableSymbol(
  payload: ExpenseDraftPayload,
  errors: ExpenseFieldErrors,
  raw: string,
) {
  const variableSymbol = trimmedOrNull(raw);
  if (variableSymbol !== null && !variableSymbolPattern.test(variableSymbol)) {
    errors["variableSymbol"] = "invalid_variable_symbol";
    return;
  }
  payload.variableSymbol = variableSymbol;
}

export const validateAttachmentFile = (file: {
  readonly contentType: string;
  readonly size: number;
}): "too_large" | "unsupported_type" | null => {
  const mime = Str.trim(Str.split(";")(Str.toLowerCase(file.contentType))[0] ?? "");
  if (!ALLOWED_ATTACHMENT_TYPES.includes(mime)) return "unsupported_type";
  if (file.size > ATTACHMENT_MAX_BYTES) return "too_large";
  return null;
};

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};
