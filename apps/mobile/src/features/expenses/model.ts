import {
  AttachmentId,
  BankMovementId,
  ContactId,
  CurrencyCode,
  ExpenseId,
  ExpenseInput,
  type ExpenseStatus,
  type ExpenseSummary,
  ExpenseSupplierCountry,
  type ExpenseSupplierRef,
  type ExpenseView,
  IsoDate,
  PaymentId,
  type PaymentMethod,
  type VatTreatment,
} from "@kvitbit/domain/contract";
import { roundAt, sumAll, ZERO } from "@kvitbit/domain/engines";
import { ExpenseSearch } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export type ExpenseSettlement = "unpaid" | "partially_paid" | "paid" | "overpaid";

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

export type ExpenseDeductibility = "full" | "none" | { readonly partial: number };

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

// --- Safe decoders from wire OpenStruct / Unknown -------------------------------------------------

const WireRecord = Schema.Record(Schema.String, Schema.Unknown);
const emptyRecord = (): typeof WireRecord.Type => ({});
const asRecord = Fn.flow(Schema.decodeUnknownOption(WireRecord), Option.getOrElse(emptyRecord));
const asString = Fn.flow(Schema.decodeUnknownOption(Schema.String), Option.getOrNull);
const asNumber = Fn.flow(Schema.decodeUnknownOption(Schema.Finite), Option.getOrNull);
const asDate = Fn.flow(Schema.decodeUnknownOption(IsoDate), Option.getOrNull);
const asCurrency = Fn.flow(Schema.decodeUnknownOption(CurrencyCode), Option.getOrNull);
const asExpenseId = Fn.flow(Schema.decodeUnknownOption(ExpenseId), Option.getOrNull);
const asContactId = Fn.flow(Schema.decodeUnknownOption(ContactId), Option.getOrNull);
const asAttachmentId = Fn.flow(Schema.decodeUnknownOption(AttachmentId), Option.getOrNull);
const asPaymentId = Fn.flow(Schema.decodeUnknownOption(PaymentId), Option.getOrNull);
const asBankMovementId = Fn.flow(Schema.decodeUnknownOption(BankMovementId), Option.getOrNull);
const asList = Fn.flow(Schema.decodeUnknownOption(Schema.Array(Schema.Unknown)), Option.getOrNull);
const asTags = Fn.flow(asList, (list) =>
  Arr.filterMap(list ?? [], (item) => Schema.decodeUnknownResult(Schema.String)(item)),
);
const asDecimalParts = Fn.flow(
  Schema.decodeUnknownOption(Schema.Struct({ value: Schema.BigInt, scale: Schema.Int })),
  Option.getOrNull,
);
const trailingZeros = /0+$/;

const asDecimalString = Fn.flow(
  Schema.decodeUnknownOption(Schema.Unknown),
  Option.flatMap((value) => {
    const text = asString(value);
    if (text !== null && Str.trim(text) !== "") return Option.some(Str.trim(text));
    const number = asNumber(value);
    if (number !== null) return Option.some(String(number));
    const decimal = asDecimalParts(value);
    if (decimal === null) return Option.none();
    const neg = decimal.value < 0n;
    const sign = neg ? "-" : "";
    const digits = (neg ? -decimal.value : decimal.value).toString();
    if (decimal.scale <= 0)
      return Option.some(`${sign}${digits}${Str.repeat(-decimal.scale)("0")}`);
    const padded = Str.padStart(decimal.scale + 1, "0")(digits);
    const split = padded.length - decimal.scale;
    const intPart = Str.slice(0, split)(padded);
    const fracPart = Str.replace(trailingZeros, "")(Str.slice(split)(padded));
    return Option.some(`${sign}${intPart}${fracPart === "" ? "" : `.${fracPart}`}`);
  }),
  Option.getOrNull,
);

const asSettlement = Fn.flow(
  Schema.decodeUnknownOption(Schema.Literals(["partially_paid", "paid", "overpaid"])),
  Option.getOrElse((): ExpenseSettlement => "unpaid"),
);

const asPaymentMethod = Fn.flow(
  Schema.decodeUnknownOption(Schema.Literals(["cash", "card", "other"])),
  Option.getOrElse((): PaymentMethod => "bank_transfer"),
);

const asVatTreatment = Fn.flow(
  Schema.decodeUnknownOption(
    Schema.Literals(["reduced", "exempt_intra_eu_goods", "reverse_charge", "outside_scope"]),
  ),
  Option.getOrElse((): VatTreatment => "standard"),
);

const decodeMoney = (r: ReturnType<typeof asRecord>): ExpenseMoneyData | null => {
  const amount = asDecimalString(r["amount"]);
  const currency = asCurrency(r["currency"]);
  if (amount === null || currency === null) return null;
  return { amount, currency };
};

const decodeDeductibility = (u: ReturnType<typeof asString>): ExpenseDeductibility =>
  u === "none" ? "none" : "full";

export const deductibilityPercent = (d: ExpenseDeductibility): number => {
  if (d === "full") return 100;
  if (d === "none") return 0;
  return d.partial;
};

const decodeAttachment = (r: ReturnType<typeof asRecord>): ExpenseAttachmentData | null => {
  const id = asAttachmentId(r["id"]);
  const expenseId = asExpenseId(r["expenseId"]);
  const name = asString(r["name"]);
  if (id === null || expenseId === null || name === null) return null;
  return {
    id,
    expenseId,
    name,
    contentType: asString(r["contentType"]) ?? "application/octet-stream",
    bytes: asNumber(r["bytes"]) ?? 0,
    sha256: asString(r["sha256"]) ?? "",
    createdAt: asString(r["createdAt"]) ?? "",
  };
};

export const decodeExpenseSummary = (r: ExpenseSummary): ExpenseSummaryData | null => {
  const id = asExpenseId(r["id"]);
  if (id === null) return null;
  return {
    id,
    revision: asNumber(r["revision"]) ?? 1,
    status: r.status,
    supplierName: asString(r["supplierName"]),
    supplierDocumentNumber: asString(r["supplierDocumentNumber"]),
    variableSymbol: asString(r["variableSymbol"]),
    issuedOn: asDate(r["issuedOn"]),
    total: asDecimalString(r["total"]),
    currency: asCurrency(r["currency"]),
    category: asString(r["category"]),
    tags: asTags(r["tags"]),
    attachments: asNumber(r["attachments"]) ?? 0,
    settlement: asSettlement(r["settlement"]),
  };
};

function decodeExpenseSupplier(
  supplier: ReturnType<typeof asRecord> | null,
): ExpenseSupplierData | null {
  if (supplier === null) return null;
  return {
    contactId: asContactId(supplier["contactId"]),
    name: asString(supplier["name"]),
    ico: asString(supplier["ico"]),
    dic: asString(supplier["dic"]),
    country: asString(supplier["country"]),
  };
}

function decodeExpenseVatLine(line: ReturnType<typeof asRecord>): ExpenseVatLineData {
  const selfAssessed = line["selfAssessed"];
  return {
    treatment: asVatTreatment(line["treatment"]),
    base: asDecimalString(line["base"]) ?? "0",
    vat: asDecimalString(line["vat"]) ?? "0",
    selfAssessed: selfAssessed === "standard" || selfAssessed === "reduced" ? selfAssessed : null,
  };
}

function decodeExpenseFx(fx: ReturnType<typeof asRecord> | null): ExpenseFxData | null {
  if (fx === null) return null;
  return {
    rate: asDecimalString(fx["rate"]) ?? "1",
    quantity: asNumber(fx["quantity"]) ?? 1,
    fixingDate: asDate(fx["fixingDate"]),
    source: fx["source"] === "manual" ? "manual" : "cnb",
  };
}

function decodeExpenseDeductibility(
  partial: number | null,
  value: string | null,
): ExpenseDeductibility {
  return partial !== null && partial >= 1 && partial <= 99
    ? { partial: Math.round(partial) }
    : decodeDeductibility(value);
}

function decodeExpenseAttachments(items: readonly unknown[]) {
  return Arr.filter(
    Arr.map(items, (raw) => decodeAttachment(asRecord(raw))),
    (attachment): attachment is ExpenseAttachmentData => attachment !== null,
  );
}

function decodeExpensePayment(payment: ReturnType<typeof asRecord>): ExpenseDetailData["payment"] {
  return {
    settlement: asSettlement(payment["settlement"]),
    paid: decodeMoney(asRecord(payment["paid"])),
    payments: asNumber(payment["payments"]) ?? 0,
  };
}

function decodeExpenseVatBucket(bucket: ReturnType<typeof asRecord>): ExpenseVatBucketData {
  return {
    treatment: asVatTreatment(bucket["treatment"]),
    ratePercent: asDecimalString(bucket["ratePercent"]) ?? "0",
    base: asDecimalString(bucket["base"]) ?? "0",
    vat: asDecimalString(bucket["vat"]) ?? "0",
    gross: asDecimalString(bucket["gross"]) ?? "0",
    vatCzk: asDecimalString(bucket["vatCzk"]),
  };
}

function decodeExpenseTaxDetails(r: ExpenseInput) {
  const totalsRec = asRecord(r["totals"]);
  const fxRec = Option.getOrNull(Schema.decodeUnknownOption(WireRecord)(r["fx"]));
  const rawVat = asList(r["vat"]);
  const rawBuckets = asList(totalsRec["buckets"]) ?? [];
  return {
    vat: rawVat === null ? null : Arr.map(rawVat, (entry) => decodeExpenseVatLine(asRecord(entry))),
    buckets: Arr.map(rawBuckets, (entry) => decodeExpenseVatBucket(asRecord(entry))),
    fx: decodeExpenseFx(fxRec),
    totalCzk: asDecimalString(r["totalCzk"]),
    deductibility: decodeExpenseDeductibility(
      asNumber(asRecord(r["deductibility"])["partial"]),
      asString(r["deductibility"]),
    ),
    deductibleVat: decodeMoney(asRecord(r["deductibleVat"])),
    deductibleVatCzk: asDecimalString(r["deductibleVatCzk"]),
  };
}

function expenseFields(r: ExpenseInput) {
  return {
    supplierDocumentNumber: asString(r["supplierDocumentNumber"]),
    variableSymbol: asString(r["variableSymbol"]),
    issuedOn: asDate(r["issuedOn"]),
    taxableSupplyOn: asDate(r["taxableSupplyOn"]),
    dueOn: asDate(r["dueOn"]),
    currency: asCurrency(r["currency"]),
    total: asDecimalString(r["total"]),
    ...decodeExpenseTaxDetails(r),
    category: asString(r["category"]),
    tags: asTags(r["tags"]),
    note: asString(r["note"]),
  };
}

export function pendingExpenseForm(payload: Schema.Json): ExpenseFormState | null {
  const decoded = Schema.decodeUnknownOption(ExpenseInput)(payload);
  if (Option.isNone(decoded)) return null;
  const r = decoded.value;
  const supplier = asRecord(r["supplier"]);
  const manual = asRecord(supplier["manual"]);
  return expenseFormFromDetail({
    ...expenseFields(r),
    status: r.status ?? "complete",
    supplier: decodeExpenseSupplier({
      ...manual,
      contactId: supplier["contact"],
      ico: manual["ico"] ?? supplier["ico"],
    }),
  });
}

export const decodeExpenseDetail = (r: ExpenseView): ExpenseDetailData | null => {
  const id = asExpenseId(r["id"]);
  if (id === null) return null;
  const supplierRec = Option.getOrNull(Schema.decodeUnknownOption(WireRecord)(r["supplier"]));
  return {
    id,
    revision: asNumber(r.revision) ?? 1,
    status: r.status,
    supplier: decodeExpenseSupplier(supplierRec),
    ...expenseFields(r),
    attachments: decodeExpenseAttachments(asList(r["attachments"]) ?? []),
    payment: decodeExpensePayment(asRecord(r["payment"])),
    createdAt: asString(r["createdAt"]) ?? "",
    updatedAt: asString(r["updatedAt"]) ?? "",
  };
};

export const decodePayment = Fn.flow(asRecord, (r): ExpensePaymentData | null => {
  const id = asPaymentId(r["id"]);
  const amount = decodeMoney(asRecord(r["amount"]));
  const paidOn = asDate(r["paidOn"]);
  if (id === null || amount === null || paidOn === null) return null;
  return {
    id,
    amount,
    paidOn,
    method: asPaymentMethod(r["method"]),
    note: asString(r["note"]),
    bankMovementId: asBankMovementId(r["bankMovementId"]),
    createdAt: asString(r["createdAt"]) ?? "",
  };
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
    detail.deductibility === "full" || detail.deductibility === "none"
      ? detail.deductibility
      : "partial";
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

const parseExpenseDecimal = (raw: string): BigDecimal.BigDecimal | null => {
  const normalized = normalizeDecimal(raw);
  return normalized === null ? null : Option.getOrNull(BigDecimal.fromString(normalized));
};

/** Difference between total and sum of VAT rows (base + vat). Null if total or rows are empty/invalid. */
export const vatBreakdownDifference: {
  (totalRaw: string, rows: ReadonlyArray<VatRowDraft>): number | null;
  (rows: ReadonlyArray<VatRowDraft>): (totalRaw: string) => number | null;
} = Fn.dual(2, (totalRaw: string, rows: ReadonlyArray<VatRowDraft>): number | null => {
  if (rows.length === 0) return null;
  const total = parseExpenseDecimal(totalRaw);
  if (total === null) return null;
  const parts: BigDecimal.BigDecimal[] = [];
  for (const row of rows) {
    const base = parseExpenseDecimal(row.base);
    const vat = Str.trim(row.vat) === "" ? ZERO : parseExpenseDecimal(row.vat);
    if (base === null || vat === null) return null;
    parts.push(base, vat);
  }
  return total.pipe(
    BigDecimal.subtract(sumAll(parts)),
    (diff) => roundAt(diff, 2),
    BigDecimal.toNumberUnsafe,
  );
});

/** Remaining unpaid amount in the expense's currency, or null when unknown. */
export const remainingAmount = (detail: ExpenseDetailData): string | null => {
  if (detail.total === null) return null;
  const total = Option.getOrNull(BigDecimal.fromString(detail.total));
  const paid =
    detail.payment.paid === null
      ? ZERO
      : Option.getOrNull(BigDecimal.fromString(detail.payment.paid.amount));
  if (total === null || paid === null) return null;
  const diff = total.pipe(BigDecimal.subtract(paid), BigDecimal.max(ZERO), (rem) =>
    roundAt(rem, 2),
  );
  return BigDecimal.toNumberUnsafe(diff).toFixed(2);
};

interface ExpenseDraftPayload extends ExpenseInput {
  supplier?: ExpenseSupplierRef | null;
  status: ExpenseStatus;
  supplierDocumentNumber?: string | null;
  variableSymbol?: string | null;
  issuedOn?: string | null;
  taxableSupplyOn?: string | null;
  dueOn?: string | null;
  currency?: string | null;
  total?: string | null;
  vat?: Array<{
    treatment: VatTreatment;
    base: string;
    vat: string;
    selfAssessed?: "standard" | "reduced";
  }> | null;
  deductibility?: ExpenseDeductibility;
  category?: string | null;
  tags?: ReadonlyArray<string>;
  note?: string | null;
}

export interface BuiltExpensePayload {
  readonly payload: ExpenseDraftPayload;
  readonly errors: Readonly<Record<string, string>>;
}

type ExpenseFieldErrors = Record<string, string>;

const trimmedOrNull = (value: string): string | null => Str.trim(value) || null;

function expenseSupplier(form: ExpenseFormState, errors: ExpenseFieldErrors) {
  if (form.supplierContactId !== null) return { contact: form.supplierContactId };
  const name = Str.trim(form.supplierName);
  const ico = trimmedOrNull(form.supplierIco);
  const country = trimmedOrNull(Str.toUpperCase(form.supplierCountry));
  if (country !== null) {
    if (!Schema.is(ExpenseSupplierCountry)(country))
      errors["supplier.manual.country"] = "invalid_country";
    if (name === "") errors["supplier.manual.name"] = "required";
  }
  if (name !== "") {
    return { manual: { name, ico, dic: trimmedOrNull(form.supplierDic), country } };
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
  } else if (!datePattern.test(date)) {
    errors[field] = "invalid_date";
  } else {
    payload[field] = date;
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
  if (normalized === null || Number(normalized) < 0) errors["total"] = "invalid_number";
  else payload.total = normalized;
}

function expenseVatLine(row: VatRowDraft, index: number, errors: ExpenseFieldErrors) {
  const base = normalizeDecimal(row.base);
  const vat = Str.trim(row.vat) === "" ? "0" : normalizeDecimal(row.vat);
  if (base === null) errors[`vat.${index}.base`] = "invalid_number";
  if (vat === null) errors[`vat.${index}.vat`] = "invalid_number";
  if (base === null || vat === null) return null;
  const { treatment, selfAssessed } = row;
  const amounts = { treatment, base, vat };
  return selfAssessed !== null &&
    selfAssessed !== undefined &&
    (treatment === "reverse_charge" || treatment === "exempt_intra_eu_goods")
    ? { ...amounts, selfAssessed }
    : amounts;
}

function expenseVatLines(rows: ExpenseFormState["vatRows"], errors: ExpenseFieldErrors) {
  if (rows.length === 0) return null;
  const lines: NonNullable<ExpenseDraftPayload["vat"]> = [];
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

/** Builds a strict ExpenseFields wire payload and returns client-side validation errors if any. */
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
  payload.currency = Str.toUpperCase(Str.trim(form.currency)) || null;
  if (isComplete && payload.currency === null) errors["currency"] = "required";
  writeExpenseTotal(payload, errors, form.total, isComplete);
  payload.vat = expenseVatLines(form.vatRows, errors);
  writeExpenseDeductibility(payload, errors, form);
  payload.category = trimmedOrNull(form.category);
  payload.tags = Arr.filter(
    Arr.map(Str.split(",")(form.tags), (tag) => Str.trim(tag)),
    (tag) => tag !== "",
  );
  payload.note = trimmedOrNull(form.note);

  return { payload, errors };
};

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
