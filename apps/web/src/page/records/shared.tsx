/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Private shared schemas, decoders, VAT/FX math helpers and Effect UI Commands for the `records`
 * page group (Expenses, Contacts, Price List, Reports). Kept private inside `src/page/records/`.
 */
import {
  ContactDefaults,
  type ContactView,
  EmailTexts,
  ExpenseId,
  type ExpenseSummary,
  type ExpenseView,
  IsoDate,
  Locale,
  PaymentMethod,
  type PaymentView,
  type PriceListItemView,
  type ReportKind,
  type ReportView,
  VatTreatment,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  daysInMonth,
  divideRound,
  Fx,
  HUNDRED,
  pragueDate,
  roundAt,
  sumAll,
  VatMath,
  ZERO,
} from "@kvitbit/domain/engines";
import { Format, I18n, ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type Failure, failureFromUnknown, request } from "../../app/api";
import { downloadFile } from "../../app/browser";
import { copy, type Translator } from "../../app/i18n";
import type { PageContext } from "../../app/page";
import type { BadgeTone } from "../../ui/kit";

export { apiCommand } from "../../app/commands";

export const enumLabel: {
  <E extends I18n.EnumName>(name: E, value: I18n.EnumLabels[E]): (t: Translator) => string;
  <E extends I18n.EnumName>(t: Translator, name: E, value: I18n.EnumLabels[E]): string;
} = Fn.dual(
  3,
  <E extends I18n.EnumName>(t: Translator, name: E, value: I18n.EnumLabels[E]): string =>
    t.translate(I18n.enumText({ name, value })),
);

// --- Common value schemas (JSON-safe for Effect UI SSR Model codecs) -------------------------------

const MoneyRecord = Schema.Struct({
  amount: Schema.String,
  currency: Schema.String,
});
type MoneyRecord = typeof MoneyRecord.Type;

const VatBucketRecord = Schema.Struct({
  treatment: Schema.String,
  ratePercent: Schema.String,
  base: Schema.String,
  vat: Schema.String,
  gross: Schema.String,
  vatCzk: Schema.NullOr(Schema.String),
});
type VatBucketRecord = typeof VatBucketRecord.Type;

const VatBreakdownRecord = Schema.Struct({
  buckets: Schema.Array(VatBucketRecord),
  net: MoneyRecord,
  vat: MoneyRecord,
  roundingAdjustment: MoneyRecord,
  gross: MoneyRecord,
  vatCzk: Schema.NullOr(MoneyRecord),
});
type VatBreakdownRecord = typeof VatBreakdownRecord.Type;

// --- Contact schemas -----------------------------------------------------------------------------

export const ContactRoleLiteral = Schema.Literals(["customer", "supplier"]);
export type ContactRoleLiteral = typeof ContactRoleLiteral.Type;

const ContactAddressRecord = Schema.Struct({
  street: Schema.NullOr(Schema.String),
  city: Schema.NullOr(Schema.String),
  postalCode: Schema.NullOr(Schema.String),
  country: Schema.String,
});

const ReminderPolicyRecord = Schema.Union([
  Schema.Struct({ mode: Schema.Literal("inherit") }),
  Schema.Struct({ mode: Schema.Literal("disabled") }),
  Schema.Struct({ mode: Schema.Literal("custom"), offsetsDays: Schema.Array(Schema.Int) }),
]);
type ReminderPolicyRecord = typeof ReminderPolicyRecord.Type;

export const ContactDefaultsRecord = Schema.Struct({
  currency: Schema.optionalKey(Schema.String),
  language: Schema.optionalKey(Locale),
  dueDays: Schema.optionalKey(Schema.Int),
  paymentMethod: Schema.optionalKey(Schema.String),
  preferredSeriesByKind: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  defaultNote: Schema.optionalKey(Schema.String),
  reminderPolicy: Schema.optionalKey(ReminderPolicyRecord),
  emailTexts: Schema.optionalKey(EmailTexts),
});
export type ContactDefaultsRecord = typeof ContactDefaultsRecord.Type;

export const ContactRecord = Schema.Struct({
  sourceBookId: Schema.optional(Schema.String),
  id: Schema.String,
  roles: Schema.Array(ContactRoleLiteral),
  name: Schema.String,
  ico: Schema.NullOr(Schema.String),
  dic: Schema.NullOr(Schema.String),
  legalForm: Schema.NullOr(Schema.String),
  address: ContactAddressRecord,
  billingEmails: Schema.Array(Schema.String),
  phone: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  defaults: ContactDefaultsRecord,
  registryFetchedAt: Schema.NullOr(Schema.String),
  archived: Schema.Boolean,
  revision: Schema.Int,
});
export type ContactRecord = typeof ContactRecord.Type;

// --- Price List schemas --------------------------------------------------------------------------

export const PriceListItemRecord = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  unit: Schema.NullOr(Schema.String),
  unitPrice: Schema.String,
  currency: Schema.String,
  vat: Schema.NullOr(Schema.String),
  archived: Schema.Boolean,
  revision: Schema.Int,
});
export type PriceListItemRecord = typeof PriceListItemRecord.Type;

// --- Expense & Payment schemas -------------------------------------------------------------------

const ExpenseStatusLiteral = Schema.Literals(["complete", "incomplete"]);

export const ExpenseSettlementLiteral = Schema.Literals([
  "unpaid",
  "partially_paid",
  "paid",
  "overpaid",
]);
export type ExpenseSettlementLiteral = typeof ExpenseSettlementLiteral.Type;

const ExpenseSupplierRecord = Schema.Struct({
  country: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  contactId: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  ico: Schema.NullOr(Schema.String),
  dic: Schema.NullOr(Schema.String),
});
type ExpenseSupplierRecord = typeof ExpenseSupplierRecord.Type;

const ExpenseVatLineRecord = Schema.Struct({
  treatment: Schema.String,
  base: Schema.String,
  vat: Schema.String,
  selfAssessed: Schema.NullOr(Schema.Literals(["standard", "reduced"])),
});

const ExpenseFxRecord = Schema.Struct({
  rate: Schema.String,
  quantity: Schema.Int,
  fixingDate: Schema.NullOr(Schema.String),
  source: Schema.Literals(["cnb", "manual"]),
});
type ExpenseFxRecord = typeof ExpenseFxRecord.Type;

export const ExpenseAttachmentRecord = Schema.Struct({
  id: Schema.String,
  expenseId: Schema.String,
  name: Schema.String,
  contentType: Schema.String,
  bytes: Schema.Finite,
  sha256: Schema.String,
  createdAt: Schema.String,
});
export type ExpenseAttachmentRecord = typeof ExpenseAttachmentRecord.Type;

const DeductibilityRecord = Schema.Union([
  Schema.Literals(["full", "none"]),
  Schema.Struct({ partial: Schema.Int }),
]);
type DeductibilityRecord = typeof DeductibilityRecord.Type;

export const ExpenseSummaryRecord = Schema.Struct({
  id: Schema.String,
  revision: Schema.Int,
  status: ExpenseStatusLiteral,
  supplierName: Schema.NullOr(Schema.String),
  supplierDocumentNumber: Schema.NullOr(Schema.String),
  variableSymbol: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  issuedOn: Schema.NullOr(Schema.String),
  total: Schema.NullOr(Schema.String),
  currency: Schema.NullOr(Schema.String),
  category: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  attachments: Schema.Int,
  settlement: ExpenseSettlementLiteral,
});
export type ExpenseSummaryRecord = typeof ExpenseSummaryRecord.Type;

export const ExpenseViewRecord = Schema.Struct({
  id: Schema.String,
  revision: Schema.Int,
  status: ExpenseStatusLiteral,
  supplier: Schema.NullOr(ExpenseSupplierRecord),
  supplierDocumentNumber: Schema.NullOr(Schema.String),
  variableSymbol: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  issuedOn: Schema.NullOr(Schema.String),
  taxableSupplyOn: Schema.NullOr(Schema.String),
  dueOn: Schema.NullOr(Schema.String),
  currency: Schema.NullOr(Schema.String),
  total: Schema.NullOr(Schema.String),
  vat: ExpenseVatLineRecord.pipe(Schema.Array, Schema.NullOr),
  totals: Schema.NullOr(VatBreakdownRecord),
  selfAssessed: Schema.Array(VatBucketRecord),
  fx: Schema.NullOr(ExpenseFxRecord),
  totalCzk: Schema.NullOr(Schema.String),
  deductibility: DeductibilityRecord,
  deductibleVat: Schema.NullOr(MoneyRecord),
  deductibleVatCzk: Schema.NullOr(Schema.String),
  category: Schema.NullOr(Schema.String),
  tags: Schema.Array(Schema.String),
  note: Schema.NullOr(Schema.String),
  attachments: Schema.Array(ExpenseAttachmentRecord),
  payment: Schema.Struct({
    settlement: ExpenseSettlementLiteral,
    paid: Schema.NullOr(MoneyRecord),
    payments: Schema.Int,
  }),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type ExpenseViewRecord = typeof ExpenseViewRecord.Type;

export const PaymentRecord = Schema.Struct({
  id: Schema.String,
  revision: Schema.Int,
  amount: MoneyRecord,
  paidOn: Schema.String,
  method: PaymentMethod,
  note: Schema.NullOr(Schema.String),
  bankMovementId: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  createdAt: Schema.String,
});
export type PaymentRecord = typeof PaymentRecord.Type;

// --- Reports schemas -----------------------------------------------------------------------------

const ReportPeriodRecord = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
});

const ReportAmountRow = Schema.Struct({
  key: Schema.String,
  label: Schema.NullOr(Schema.String),
  count: Schema.Int,
  net: MoneyRecord,
  vat: MoneyRecord,
  gross: MoneyRecord,
  original: Schema.NullOr(MoneyRecord),
});
type ReportAmountRow = typeof ReportAmountRow.Type;

const ReportAmountTotals = Schema.Struct({
  count: Schema.Int,
  net: MoneyRecord,
  vat: MoneyRecord,
  gross: MoneyRecord,
});

export const RevenueReportRecord = Schema.Struct({
  report: Schema.Literal("revenue"),
  period: ReportPeriodRecord,
  groupBy: Schema.Literals(["month", "contact", "currency"]),
  rows: Schema.Array(ReportAmountRow),
  totals: ReportAmountTotals,
});
export type RevenueReportRecord = typeof RevenueReportRecord.Type;

export const ExpensesReportRecord = Schema.Struct({
  report: Schema.Literal("expenses"),
  period: ReportPeriodRecord,
  groupBy: Schema.Literals(["month", "contact", "currency", "category"]),
  rows: Schema.Array(ReportAmountRow),
  totals: ReportAmountTotals,
  incomplete: Schema.Int,
});
export type ExpensesReportRecord = typeof ExpensesReportRecord.Type;

export const ProfitReportRecord = Schema.Struct({
  report: Schema.Literal("profit"),
  period: ReportPeriodRecord,
  incomplete: Schema.NullOr(Schema.Int),
  rows: Schema.Array(
    Schema.Struct({
      month: Schema.String,
      revenue: MoneyRecord,
      expenses: MoneyRecord,
      profit: MoneyRecord,
    }),
  ),
  totals: Schema.Struct({
    revenue: MoneyRecord,
    expenses: MoneyRecord,
    profit: MoneyRecord,
  }),
});
export type ProfitReportRecord = typeof ProfitReportRecord.Type;

export const CashflowReportRecord = Schema.Struct({
  report: Schema.Literal("cashflow"),
  period: ReportPeriodRecord,
  points: Schema.Array(
    Schema.Struct({
      month: Schema.String,
      in: MoneyRecord,
      out: MoneyRecord,
      net: MoneyRecord,
    }),
  ),
  totals: Schema.Struct({
    in: MoneyRecord,
    out: MoneyRecord,
    net: MoneyRecord,
  }),
});
export type CashflowReportRecord = typeof CashflowReportRecord.Type;

const ReceivableRowRecord = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  number: Schema.NullOr(Schema.String),
  contact: Schema.Struct({ id: Schema.NullOr(Schema.String), name: Schema.String }),
  currency: Schema.String,
  dueOn: Schema.NullOr(Schema.String),
  daysOverdue: Schema.Int,
  outstanding: MoneyRecord,
  outstandingCzk: MoneyRecord,
});

export const ReceivablesReportRecord = Schema.Struct({
  report: Schema.Literal("receivables"),
  period: ReportPeriodRecord,
  asOf: Schema.String,
  buckets: Schema.Array(
    Schema.Struct({
      bucket: Schema.Literals(["not_due", "1_30", "31_60", "61_90", "over_90"]),
      count: Schema.Int,
      total: MoneyRecord,
      documents: Schema.Array(ReceivableRowRecord),
    }),
  ),
  total: MoneyRecord,
  overdue: Schema.Struct({ total: MoneyRecord, count: Schema.Int }),
});
export type ReceivablesReportRecord = typeof ReceivablesReportRecord.Type;

const VatLineRecord = Schema.Struct({
  month: Schema.String,
  treatment: Schema.String,
  ratePercent: Schema.String,
  base: MoneyRecord,
  vat: MoneyRecord,
  documents: Schema.Array(
    Schema.Union([
      Schema.TaggedStruct("Document", { id: Schema.String }),
      Schema.TaggedStruct("Expense", { id: Schema.String }),
    ]),
  ),
});
type VatLineRecord = typeof VatLineRecord.Type;

export const VatSummaryReportRecord = Schema.Struct({
  report: Schema.Literal("vat_summary"),
  period: ReportPeriodRecord,
  incomplete: Schema.NullOr(Schema.Int),
  output: Schema.Array(VatLineRecord),
  input: Schema.Array(VatLineRecord),
  totals: Schema.Struct({ output: MoneyRecord, input: MoneyRecord, payable: MoneyRecord }),
});
export type VatSummaryReportRecord = typeof VatSummaryReportRecord.Type;

export const ReportDataRecord = Schema.Union([
  RevenueReportRecord,
  ExpensesReportRecord,
  ProfitReportRecord,
  CashflowReportRecord,
  ReceivablesReportRecord,
  VatSummaryReportRecord,
]);
export type ReportDataRecord = typeof ReportDataRecord.Type;

// --- Wire normalization helpers (open/branded domain views -> JSON-safe records) -----------------

const WireField = Schema.Union([
  Schema.String,
  Schema.Finite,
  Schema.Boolean,
  Schema.ObjectKeyword,
]).pipe(Schema.UndefinedOr, Schema.NullOr);
type WireField = typeof WireField.Type;

const WireFields = Schema.Record(Schema.String, WireField);
const readFields = Schema.decodeUnknownOption(WireFields);
const emptyFields: typeof WireFields.Type = {};
const asRecord = Fn.compose(
  readFields,
  Option.getOrElse(() => emptyFields),
);
const readString = Schema.is(Schema.String);
const readPaymentMethod = Schema.is(PaymentMethod);
const readNumber = Schema.is(Schema.Finite);
const readInt = Schema.is(Schema.Int);
const readBoolean = Schema.is(Schema.Boolean);
const str = (u: WireField, fallback = ""): string => (readString(u) ? u : fallback);
const optStr = (u: WireField): string | null => (readString(u) ? u : null);
const num = (u: WireField, fallback = 0): number => (readNumber(u) ? u : fallback);
const int = (u: WireField, fallback = 0): number => Math.trunc(num(u, fallback));
const optionalInt = (u: WireField): number | null => (readInt(u) ? u : null);
const bool = (u: WireField, fallback = false): boolean => (readBoolean(u) ? u : fallback);

export const decimalToString = (u: WireField): string => optDecimalToString(u) ?? "0";

const optDecimalToString = (u: WireField): string | null => {
  if (readString(u)) return u;
  if (readNumber(u)) return String(u);
  if (BigDecimal.isBigDecimal(u)) return u.pipe(BigDecimal.normalize, BigDecimal.format);
  return null;
};

const parseMoney = (u: WireField, fallbackCurrency = "CZK"): MoneyRecord => {
  const r = asRecord(u);
  return {
    amount: decimalToString(r["amount"]),
    currency: str(r["currency"], fallbackCurrency),
  };
};

const parseOptMoney = (u: WireField): MoneyRecord | null =>
  u === null || u === undefined ? null : parseMoney(u);

const parseVatBucket = Fn.compose(
  asRecord,
  (r): VatBucketRecord => ({
    treatment: str(r["treatment"], "standard"),
    ratePercent: decimalToString(r["ratePercent"]),
    base: decimalToString(r["base"]),
    vat: decimalToString(r["vat"]),
    gross: decimalToString(r["gross"]),
    vatCzk: optDecimalToString(r["vatCzk"]),
  }),
);

const parseVatBreakdown = (u: WireField): VatBreakdownRecord | null => {
  if (u === null || u === undefined) return null;
  const r = asRecord(u);
  const buckets = Arr.isArray(r["buckets"]) ? Arr.map(r["buckets"], parseVatBucket) : [];
  return {
    buckets,
    net: parseMoney(r["net"]),
    vat: parseMoney(r["vat"]),
    roundingAdjustment: parseMoney(r["roundingAdjustment"]),
    gross: parseMoney(r["gross"]),
    vatCzk: parseOptMoney(r["vatCzk"]),
  };
};

const parseContactReminders = (value: WireField): ReminderPolicyRecord | undefined => {
  const rp = asRecord(value);
  if (rp["mode"] === "disabled") return { mode: "disabled" };
  if (rp["mode"] === "inherit") return { mode: "inherit" };
  if (rp["mode"] === "custom") {
    return {
      mode: "custom",
      offsetsDays: Arr.isArray(rp["offsetsDays"])
        ? Arr.map(rp["offsetsDays"], (x) => (readNumber(x) ? Math.trunc(x) : 0))
        : [],
    };
  }
  return undefined;
};

const parseContactDefaults = (def: ReturnType<typeof asRecord>): ContactDefaultsRecord => {
  const reminderPolicy = parseContactReminders(def["reminderPolicy"]);
  const seriesRaw = asRecord(def["preferredSeriesByKind"]);
  const seriesEntries = Arr.filter(Rec.toEntries(seriesRaw), (entry): entry is [string, string] =>
    readString(entry[1]),
  );
  const currency = readString(def["currency"]) ? { currency: def["currency"] } : undefined;
  const language = Schema.is(Locale)(def["language"]) ? { language: def["language"] } : undefined;
  const dueDays = readNumber(def["dueDays"]) ? { dueDays: int(def["dueDays"]) } : undefined;
  const method = readString(def["paymentMethod"])
    ? { paymentMethod: def["paymentMethod"] }
    : undefined;
  const series =
    seriesEntries.length > 0
      ? { preferredSeriesByKind: Rec.fromEntries(seriesEntries) }
      : undefined;
  const note = readString(def["defaultNote"]) ? { defaultNote: def["defaultNote"] } : undefined;
  const emailTextsOpt = Schema.decodeUnknownOption(EmailTexts)(def["emailTexts"]);
  const emailTexts = Option.isSome(emailTextsOpt) ? { emailTexts: emailTextsOpt.value } : undefined;
  const reminders = reminderPolicy === undefined ? undefined : { reminderPolicy };
  return {
    ...currency,
    ...language,
    ...dueDays,
    ...method,
    ...series,
    ...note,
    ...emailTexts,
    ...reminders,
  };
};

export const normalizeContact = (raw: ContactView): ContactRecord => {
  const r = asRecord(raw);
  const addr = asRecord(r["address"]);
  const sourceBookId = optStr(asRecord(r["remote"])["bookId"]);
  const rolesRaw = Arr.isArray(r["roles"]) ? r["roles"] : ["customer"];
  const roles = Arr.filter(
    rolesRaw,
    (x): x is ContactRoleLiteral => x === "customer" || x === "supplier",
  );
  return {
    id: str(r["id"]),
    sourceBookId: sourceBookId ?? undefined,
    roles: roles.length > 0 ? roles : ["customer"],
    name: str(r["name"]),
    ico: optStr(r["ico"]),
    dic: optStr(r["dic"]),
    legalForm: optStr(r["legalForm"]),
    address: {
      street: optStr(addr["street"]),
      city: optStr(addr["city"]),
      postalCode: optStr(addr["postalCode"]),
      country: str(addr["country"], "CZ"),
    },
    billingEmails: Arr.isArray(r["billingEmails"])
      ? Arr.filter(r["billingEmails"], (e): e is string => readString(e))
      : [],
    phone: optStr(r["phone"]),
    note: optStr(r["note"]),
    defaults: parseContactDefaults(asRecord(r["defaults"])),
    registryFetchedAt: optStr(r["registryFetchedAt"]),
    archived: bool(r["archived"]),
    revision: int(r["revision"], 1),
  };
};

export const normalizePriceListItem = (raw: PriceListItemView): PriceListItemRecord => {
  const r = asRecord(raw);
  return {
    id: str(r["id"]),
    name: str(r["name"]),
    description: optStr(r["description"]),
    unit: optStr(r["unit"]),
    unitPrice: decimalToString(r["unitPrice"]),
    currency: str(r["currency"], "CZK"),
    vat: optStr(r["vat"]),
    archived: bool(r["archived"]),
    revision: int(r["revision"], 1),
  };
};

export const normalizeExpenseSummary = (raw: ExpenseSummary): ExpenseSummaryRecord => {
  const r = asRecord(raw);
  const settlement =
    r["settlement"] === "paid" ||
    r["settlement"] === "partially_paid" ||
    r["settlement"] === "overpaid" ||
    r["settlement"] === "unpaid"
      ? r["settlement"]
      : "unpaid";
  return {
    id: str(r["id"]),
    revision: int(r["revision"], 1),
    status: r["status"] === "incomplete" ? "incomplete" : "complete",
    supplierName: optStr(r["supplierName"]),
    supplierDocumentNumber: optStr(r["supplierDocumentNumber"]),
    variableSymbol: optStr(r["variableSymbol"]),
    issuedOn: optStr(r["issuedOn"]),
    total: optDecimalToString(r["total"]),
    currency: optStr(r["currency"]),
    category: optStr(r["category"]),
    tags: Arr.isArray(r["tags"]) ? Arr.filter(r["tags"], (x): x is string => readString(x)) : [],
    attachments: int(r["attachments"], 0),
    settlement,
  };
};

const normalizeAttachment = Fn.compose(
  asRecord,
  (r): ExpenseAttachmentRecord => ({
    id: str(r["id"]),
    expenseId: str(r["expenseId"]),
    name: str(r["name"], "attachment"),
    contentType: str(r["contentType"], "application/octet-stream"),
    bytes: num(r["bytes"], 0),
    sha256: str(r["sha256"]),
    createdAt: str(r["createdAt"]),
  }),
);

const parseExpenseSupplier = (value: WireField): ExpenseSupplierRecord | null => {
  if (value === null || value === undefined) return null;
  const supplier = asRecord(value);
  return {
    contactId: optStr(supplier["contactId"]),
    name: optStr(supplier["name"]),
    ico: optStr(supplier["ico"]),
    dic: optStr(supplier["dic"]),
    country: optStr(supplier["country"]),
  };
};

const parseExpenseFx = (value: WireField): ExpenseFxRecord | null => {
  if (value === null || value === undefined) return null;
  const fx = asRecord(value);
  return {
    rate: decimalToString(fx["rate"]),
    quantity: int(fx["quantity"], 1),
    fixingDate: optStr(fx["fixingDate"]),
    source: fx["source"] === "manual" ? "manual" : "cnb",
  };
};

const parseExpenseDeductibility = (value: WireField): DeductibilityRecord => {
  if (value === "none") return "none";
  const deduction = asRecord(value);
  return "partial" in deduction
    ? { partial: Math.max(1, Math.min(99, int(deduction["partial"], 50))) }
    : "full";
};

const parseExpensePayment = (value: WireField): ExpenseViewRecord["payment"] => {
  const payment = asRecord(value);
  const settlement = payment["settlement"];
  return {
    settlement: Schema.is(ExpenseSettlementLiteral)(settlement) ? settlement : "unpaid",
    paid: parseOptMoney(payment["paid"]),
    payments: int(payment["payments"]),
  };
};

const parseExpenseVat = (value: WireField): ExpenseViewRecord["vat"] =>
  Arr.isArray(value)
    ? Arr.map(value, (line) => {
        const l = asRecord(line);
        return {
          treatment: str(l["treatment"], "standard"),
          base: decimalToString(l["base"]),
          vat: decimalToString(l["vat"]),
          selfAssessed:
            l["selfAssessed"] === "standard" || l["selfAssessed"] === "reduced"
              ? l["selfAssessed"]
              : null,
        };
      })
    : null;

export const normalizeExpenseView = (raw: ExpenseView): ExpenseViewRecord => {
  const r = asRecord(raw);
  return {
    id: str(r["id"]),
    revision: int(r["revision"], 1),
    status: r["status"] === "incomplete" ? "incomplete" : "complete",
    supplier: parseExpenseSupplier(r["supplier"]),
    supplierDocumentNumber: optStr(r["supplierDocumentNumber"]),
    variableSymbol: optStr(r["variableSymbol"]),
    issuedOn: optStr(r["issuedOn"]),
    taxableSupplyOn: optStr(r["taxableSupplyOn"]),
    dueOn: optStr(r["dueOn"]),
    currency: optStr(r["currency"]),
    total: optDecimalToString(r["total"]),
    vat: parseExpenseVat(r["vat"]),
    totals: parseVatBreakdown(r["totals"]),
    selfAssessed: Arr.isArray(r["selfAssessed"]) ? Arr.map(r["selfAssessed"], parseVatBucket) : [],
    fx: parseExpenseFx(r["fx"]),
    totalCzk: optDecimalToString(r["totalCzk"]),
    deductibility: parseExpenseDeductibility(r["deductibility"]),
    deductibleVat: parseOptMoney(r["deductibleVat"]),
    deductibleVatCzk: optDecimalToString(r["deductibleVatCzk"]),
    category: optStr(r["category"]),
    tags: Arr.isArray(r["tags"]) ? Arr.filter(r["tags"], (x): x is string => readString(x)) : [],
    note: optStr(r["note"]),
    attachments: Arr.isArray(r["attachments"])
      ? Arr.map(r["attachments"], normalizeAttachment)
      : [],
    payment: parseExpensePayment(r["payment"]),
    createdAt: str(r["createdAt"]),
    updatedAt: str(r["updatedAt"]),
  };
};

export const normalizePayment = (raw: PaymentView): PaymentRecord => {
  const r = asRecord(raw);
  return {
    id: str(r["id"]),
    revision: int(r["revision"], 1),
    amount: parseMoney(r["amount"]),
    paidOn: str(r["paidOn"]),
    method: readPaymentMethod(r["method"]) ? r["method"] : "bank_transfer",
    note: optStr(r["note"]),
    bankMovementId: optStr(r["bankMovementId"]),
    createdAt: str(r["createdAt"]),
  };
};

const parseAmountRow = Fn.compose(
  asRecord,
  (r): ReportAmountRow => ({
    key: str(r["key"]),
    label: optStr(r["label"]),
    count: int(r["count"]),
    net: parseMoney(r["net"]),
    vat: parseMoney(r["vat"]),
    gross: parseMoney(r["gross"]),
    original: parseOptMoney(r["original"]),
  }),
);

const parseAmountTotals = (raw: WireField) => {
  const r = asRecord(raw);
  return {
    count: int(r["count"]),
    net: parseMoney(r["net"]),
    vat: parseMoney(r["vat"]),
    gross: parseMoney(r["gross"]),
  };
};

const parseVatLine = Fn.compose(asRecord, (r): VatLineRecord => {
  const docs = Arr.isArray(r["documents"])
    ? Arr.map(r["documents"], (d) => {
        const dr = asRecord(d);
        return dr["_tag"] === "Expense"
          ? ({ _tag: "Expense", id: str(dr["id"]) } as const)
          : ({ _tag: "Document", id: str(dr["id"]) } as const);
      })
    : [];
  return {
    month: str(r["month"]),
    treatment: str(r["treatment"], "standard"),
    ratePercent: decimalToString(r["ratePercent"]),
    base: parseMoney(r["base"]),
    vat: parseMoney(r["vat"]),
    documents: docs,
  };
});

const parseReceivableBucket = Fn.compose(
  asRecord,
  (br): ReceivablesReportRecord["buckets"][number] => {
    const bucket =
      br["bucket"] === "1_30" ||
      br["bucket"] === "31_60" ||
      br["bucket"] === "61_90" ||
      br["bucket"] === "over_90"
        ? br["bucket"]
        : "not_due";
    return {
      bucket,
      count: int(br["count"]),
      total: parseMoney(br["total"]),
      documents: Arr.isArray(br["documents"])
        ? Arr.map(br["documents"], (doc) => {
            const dr = asRecord(doc);
            const c = asRecord(dr["contact"]);
            return {
              id: str(dr["id"]),
              kind: str(dr["kind"], "invoice"),
              number: optStr(dr["number"]),
              contact: { id: optStr(c["id"]), name: str(c["name"]) },
              currency: str(dr["currency"], "CZK"),
              dueOn: optStr(dr["dueOn"]),
              daysOverdue: int(dr["daysOverdue"]),
              outstanding: parseMoney(dr["outstanding"], str(dr["currency"], "CZK")),
              outstandingCzk: parseMoney(dr["outstandingCzk"], "CZK"),
            };
          })
        : [],
    };
  },
);

const parseReceivables = (
  r: ReturnType<typeof asRecord>,
  period: ReceivablesReportRecord["period"],
): ReceivablesReportRecord => {
  const overdueRaw = asRecord(r["overdue"]);
  return {
    report: "receivables",
    period,
    asOf: str(r["asOf"], period.to),
    buckets: Arr.isArray(r["buckets"]) ? Arr.map(r["buckets"], parseReceivableBucket) : [],
    total: parseMoney(r["total"]),
    overdue: { total: parseMoney(overdueRaw["total"]), count: int(overdueRaw["count"]) },
  };
};

const parseProfitReport = (
  r: ReturnType<typeof asRecord>,
  period: ProfitReportRecord["period"],
): ProfitReportRecord => {
  const totalsRaw = asRecord(r["totals"]);
  return {
    report: "profit",
    period,
    incomplete: optionalInt(r["incomplete"]),
    rows: Arr.isArray(r["rows"])
      ? Arr.map(r["rows"], (row) => {
          const rr = asRecord(row);
          return {
            month: str(rr["month"]),
            revenue: parseMoney(rr["revenue"]),
            expenses: parseMoney(rr["expenses"]),
            profit: parseMoney(rr["profit"]),
          };
        })
      : [],
    totals: {
      revenue: parseMoney(totalsRaw["revenue"]),
      expenses: parseMoney(totalsRaw["expenses"]),
      profit: parseMoney(totalsRaw["profit"]),
    },
  };
};

const parseCashflowReport = (
  r: ReturnType<typeof asRecord>,
  period: CashflowReportRecord["period"],
): CashflowReportRecord => {
  const totalsRaw = asRecord(r["totals"]);
  return {
    report: "cashflow",
    period,
    points: Arr.isArray(r["points"])
      ? Arr.map(r["points"], (pt) => {
          const pr = asRecord(pt);
          return {
            month: str(pr["month"]),
            in: parseMoney(pr["in"]),
            out: parseMoney(pr["out"]),
            net: parseMoney(pr["net"]),
          };
        })
      : [],
    totals: {
      in: parseMoney(totalsRaw["in"]),
      out: parseMoney(totalsRaw["out"]),
      net: parseMoney(totalsRaw["net"]),
    },
  };
};

const parseVatSummaryReport = (
  r: ReturnType<typeof asRecord>,
  period: VatSummaryReportRecord["period"],
): VatSummaryReportRecord => {
  const totalsRaw = asRecord(r["totals"]);
  return {
    report: "vat_summary",
    period,
    incomplete: optionalInt(r["incomplete"]),
    output: Arr.isArray(r["output"]) ? Arr.map(r["output"], parseVatLine) : [],
    input: Arr.isArray(r["input"]) ? Arr.map(r["input"], parseVatLine) : [],
    totals: {
      output: parseMoney(totalsRaw["output"]),
      input: parseMoney(totalsRaw["input"]),
      payable: parseMoney(totalsRaw["payable"]),
    },
  };
};

export const normalizeReport: {
  (fallbackKind: ReportKind): (raw: ReportView) => ReportDataRecord;
  (raw: ReportView, fallbackKind: ReportKind): ReportDataRecord;
} = Fn.dual(2, (raw: ReportView, fallbackKind: ReportKind): ReportDataRecord => {
  const r = asRecord(raw);
  const periodRaw = asRecord(r["period"]);
  const period = { from: str(periodRaw["from"]), to: str(periodRaw["to"]) };
  const kind = str(r["report"], fallbackKind);
  switch (kind) {
    case "expenses":
      return {
        report: "expenses",
        period,
        groupBy:
          r["groupBy"] === "contact" || r["groupBy"] === "currency" || r["groupBy"] === "category"
            ? r["groupBy"]
            : "month",
        rows: Arr.isArray(r["rows"]) ? Arr.map(r["rows"], parseAmountRow) : [],
        totals: parseAmountTotals(r["totals"]),
        incomplete: int(r["incomplete"]),
      };
    case "profit":
      return parseProfitReport(r, period);
    case "cashflow":
      return parseCashflowReport(r, period);
    case "receivables":
      return parseReceivables(r, period);
    case "vat_summary":
      return parseVatSummaryReport(r, period);
    default:
      return {
        report: "revenue",
        period,
        groupBy: r["groupBy"] === "contact" || r["groupBy"] === "currency" ? r["groupBy"] : "month",
        rows: Arr.isArray(r["rows"]) ? Arr.map(r["rows"], parseAmountRow) : [],
        totals: parseAmountTotals(r["totals"]),
      };
  }
});

// --- Formatting & domain helpers -----------------------------------------------------------------

export const canWrite = (ctx: PageContext): boolean =>
  ctx.workspace !== null &&
  !ctx.workspace.closed &&
  ViewModels.roleCan(ctx.workspace.role, "document.edit");

export const moneyText: {
  (amount: string, currency: string): (locale: Locale) => string;
  (locale: Locale, amount: string, currency: string): string;
} = Fn.dual(3, (locale: Locale, amount: string, currency: string): string =>
  Format.formatMoney(locale, { amount, currency }),
);

export const dateText: {
  (iso: string | null): (locale: Locale) => string;
  (locale: Locale, iso: string | null): string;
} = Fn.dual(2, (locale: Locale, iso: string | null): string =>
  iso === null || iso === "" ? "—" : Format.formatDate({ locale, date: iso }),
);

export const settlementTone = (settlement: ExpenseSettlementLiteral): BadgeTone => {
  switch (settlement) {
    case "paid":
      return "paid";
    case "partially_paid":
      return "proforma";
    case "overpaid":
      return "overdue";
    case "unpaid":
      return "draft";
  }
};

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export {
  ISO_CURRENCY_CODES as CURRENCIES,
  ISO_CURRENCY_OPTIONS as CURRENCY_SELECT_OPTIONS,
} from "@kvitbit/domain/contract";

export const VAT_TREATMENTS: ReadonlyArray<VatTreatment> = [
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

const decodeVatTreatment = Schema.decodeUnknownOption(VatTreatment);
const DEFAULT_VAT_REFERENCE_DATE = IsoDate.make("2024-01-01");

/** Default Czech VAT rate percent for a treatment (post-2024-01-01, via shared VatMath). */
export const vatRatePercent = (treatment: string): number =>
  Option.match(decodeVatTreatment(treatment), {
    onNone: () => 0,
    onSome: (valid) =>
      Number(BigDecimal.format(VatMath.rateFor(valid, DEFAULT_VAT_REFERENCE_DATE))),
  });

const whitespace = /\s+/g;
const userDecimal = /^-?\d+(\.\d+)?$/;
const unsignedInteger = /^\d+$/;

/** Parse a user-typed decimal string (accepts comma or dot). */
export const trimToNull = (value: string): string | null => Str.trim(value) || null;

export const normalizeOptionalText =
  (normalize: (value: string) => string) =>
  (value: string): string | null =>
    trimToNull(value) === null ? null : normalize(value);

export const textOrEmpty = (value: string | null | undefined): string => value ?? "";

export const parseUserDecimal = (raw: string): number | null => {
  const normalized = Str.replace(",", ".")(Str.replace(whitespace, "")(Str.trim(raw)));
  if (normalized === "" || !userDecimal.test(normalized)) return null;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
};

const parseUserBigDecimal = (raw: string): BigDecimal.BigDecimal | null => {
  const normalized = Str.replace(",", ".")(Str.replace(whitespace, "")(Str.trim(raw)));
  if (normalized === "" || !userDecimal.test(normalized)) return null;
  return Option.getOrNull(BigDecimal.fromString(normalized));
};

const toNumber = (value: BigDecimal.BigDecimal): number => Number(BigDecimal.format(value));

/** Round half away from zero to `decimals` places (shared domain `roundAt`). */
const roundHalfAway = (value: number, decimals = 2): number =>
  BigDecimal.fromNumber(value).pipe(
    Option.map(roundAt(decimals)),
    Option.map(toNumber),
    Option.getOrElse(() => value),
  );

export const formatDecimalFixed: {
  (decimals: number): (value: number) => string;
  (value: number, decimals: number): string;
} = Fn.dual(2, (value: number, decimals: number): string =>
  roundHalfAway(value, decimals).toFixed(decimals),
);

/** Live preview math for an expense's VAT lines, deductible VAT, and CZK FX equivalent. */
export interface ExpenseMathPreview {
  readonly sumBase: number;
  readonly sumVat: number;
  readonly sumGross: number;
  readonly total: number | null;
  readonly difference: number | null;
  readonly deductiblePercent: number;
  readonly deductibleVat: number;
  readonly fxRate: number | null;
  readonly fxQuantity: number;
  readonly totalCzk: number | null;
  readonly deductibleVatCzk: number | null;
}

type ExpensePreviewInput = {
  readonly total: string;
  readonly currency: string;
  readonly vatLines: ReadonlyArray<{
    readonly treatment: string;
    readonly base: string;
    readonly vat: string;
    readonly selfAssessed: "standard" | "reduced" | null;
  }>;
  readonly deductibilityMode: "full" | "none" | "partial";
  readonly deductibilityPercent: string;
  readonly fxRate: string;
  readonly fxQuantity: number;
};

const selfAssessedLineVat = (
  line: ExpensePreviewInput["vatLines"][number],
  base: BigDecimal.BigDecimal,
): BigDecimal.BigDecimal => {
  if (line.treatment !== "reverse_charge" && line.treatment !== "exempt_intra_eu_goods") {
    return ZERO;
  }
  const rate = VatMath.rateFor(line.selfAssessed ?? "standard", DEFAULT_VAT_REFERENCE_DATE);
  return base.pipe(BigDecimal.multiply(rate), divideRound(HUNDRED, 2));
};

const sumExpenseVat = (vatLines: ExpensePreviewInput["vatLines"]) => {
  const bases = Arr.map(vatLines, (line) => parseUserBigDecimal(line.base) ?? ZERO);
  const vats = Arr.map(vatLines, (line) => parseUserBigDecimal(line.vat) ?? ZERO);
  const selfAssessed = Arr.map(vatLines, (line, index) =>
    selfAssessedLineVat(line, bases[index] ?? ZERO),
  );
  return {
    sumBase: roundAt(sumAll(bases), 2),
    sumVat: roundAt(sumAll(vats), 2),
    selfAssessedVat: roundAt(sumAll(selfAssessed), 2),
  };
};

export const partialDeductibilityPercent = (percent: string): number =>
  Math.max(1, Math.min(99, Math.trunc(parseUserDecimal(percent) ?? 50)));

const expenseDeductibilityPercent = (
  mode: ExpensePreviewInput["deductibilityMode"],
  percent: string,
): number => {
  if (mode === "full") return 100;
  if (mode === "none") return 0;
  return partialDeductibilityPercent(percent);
};

const expensePreviewCzk = (
  input: ExpensePreviewInput,
  total: BigDecimal.BigDecimal | null,
  deductibleVat: BigDecimal.BigDecimal,
) => {
  const fxQuantity = Math.max(1, input.fxQuantity || 1);
  if (input.currency === "CZK") {
    return {
      fxRate: null,
      fxQuantity,
      totalCzk: total === null ? null : total.pipe(roundAt(2), toNumber),
      deductibleVatCzk: toNumber(deductibleVat),
    };
  }
  const fxRate = parseUserBigDecimal(input.fxRate);
  if (fxRate === null || !BigDecimal.isGreaterThan(fxRate, ZERO)) {
    return {
      fxRate: fxRate === null ? null : toNumber(fxRate),
      fxQuantity,
      totalCzk: null,
      deductibleVatCzk: null,
    };
  }
  const fx = { rate: fxRate, quantity: fxQuantity };
  return {
    fxRate: toNumber(fxRate),
    fxQuantity,
    totalCzk: total === null ? null : Fx.toCzk(total, fx).pipe(roundAt(2), toNumber),
    deductibleVatCzk: Fx.toCzk(deductibleVat, fx).pipe(roundAt(2), toNumber),
  };
};

export const computeExpensePreview = (input: ExpensePreviewInput): ExpenseMathPreview => {
  const { sumBase, sumVat, selfAssessedVat } = sumExpenseVat(input.vatLines);
  const sumGross = sumBase.pipe(BigDecimal.sum(sumVat), roundAt(2));
  const total = parseUserBigDecimal(input.total);
  const difference =
    total === null || input.vatLines.length === 0
      ? null
      : total.pipe(BigDecimal.subtract(sumGross), roundAt(2), toNumber);

  const deductiblePercent = expenseDeductibilityPercent(
    input.deductibilityMode,
    input.deductibilityPercent,
  );
  const claimableVat = sumVat.pipe(BigDecimal.sum(selfAssessedVat), roundAt(2));
  const deductibleVat = claimableVat.pipe(
    BigDecimal.multiply(BigDecimal.fromBigInt(BigInt(deductiblePercent))),
    divideRound(HUNDRED, 2),
  );

  return {
    sumBase: toNumber(sumBase),
    sumVat: toNumber(sumVat),
    sumGross: toNumber(sumGross),
    total: total === null ? null : toNumber(total),
    difference,
    deductiblePercent,
    deductibleVat: toNumber(deductibleVat),
    ...expensePreviewCzk(input, total, deductibleVat),
  };
};

// --- Report period helpers -----------------------------------------------------------------------

const lastDayOfMonth = (year: string, month: number): number => daysInMonth(Number(year), month);

const quarterPeriod = /^(\d{4})-Q([1-4])$/;
const monthPeriod = /^(\d{4})-(\d{2})$/;
const uuidSeparator = /-/g;

const pad2 = (n: number): string => Str.padStart(2, "0")(String(n));

/** Converts a Period (`2026`, `2026-Q4`, `2026-11`) into inclusive `{ from, to }` IsoDates. */
export const periodToRange = (period: ViewModels.Period): { from: IsoDate; to: IsoDate } => {
  const year = Str.slice(0, 4)(period);
  const qMatch = quarterPeriod.exec(period);
  if (qMatch !== null) {
    const q = Number(qMatch[2]);
    const startMonth = (q - 1) * 3 + 1;
    const endMonth = startMonth + 2;
    return {
      from: IsoDate.make(`${year}-${pad2(startMonth)}-01`),
      to: IsoDate.make(`${year}-${pad2(endMonth)}-${pad2(lastDayOfMonth(year, endMonth))}`),
    };
  }
  const mMatch = monthPeriod.exec(period);
  if (mMatch !== null) {
    const m = Number(mMatch[2]);
    return {
      from: IsoDate.make(`${year}-${pad2(m)}-01`),
      to: IsoDate.make(`${year}-${pad2(m)}-${pad2(lastDayOfMonth(year, m))}`),
    };
  }
  return {
    from: IsoDate.make(`${year}-01-01`),
    to: IsoDate.make(`${year}-12-31`),
  };
};

const tPeriod = copy({
  cs: {
    quarterLabel: "{q}. čtvrtletí {year}",
  },
  en: {
    quarterLabel: "Q{q} {year}",
  },
  pl: {
    quarterLabel: "{q}. kwartał {year}",
  },
  sk: {
    quarterLabel: "{q}. štvrťrok {year}",
  },
  uk: {
    quarterLabel: "{q}-й квартал {year}",
  },
  vi: {
    quarterLabel: "Quý {q}/{year}",
  },
});

export const periodOptions: {
  (
    locale: Locale,
  ): (
    currentPeriod: ViewModels.Period,
  ) => ReadonlyArray<{ readonly value: ViewModels.Period; readonly label: string }>;
  (
    currentPeriod: ViewModels.Period,
    locale: Locale,
  ): ReadonlyArray<{ readonly value: ViewModels.Period; readonly label: string }>;
} = Fn.dual(
  2,
  (
    currentPeriod: ViewModels.Period,
    locale: Locale,
  ): ReadonlyArray<{ readonly value: ViewModels.Period; readonly label: string }> => {
    const year = Str.slice(0, 4)(currentPeriod);
    const qLabel = (q: number) => tPeriod(locale, "quarterLabel", { q, year });
    const base: Array<{ readonly value: ViewModels.Period; readonly label: string }> = [
      { value: ViewModels.Period.make(year), label: year },
      { value: ViewModels.Period.make(`${year}-Q4`), label: qLabel(4) },
      { value: ViewModels.Period.make(`${year}-Q3`), label: qLabel(3) },
      { value: ViewModels.Period.make(`${year}-Q2`), label: qLabel(2) },
      { value: ViewModels.Period.make(`${year}-Q1`), label: qLabel(1) },
    ];
    if (year !== "0000") {
      const previous = Str.padStart(4, "0")(String(Number(year) - 1));
      base.push({ value: ViewModels.Period.make(previous), label: previous });
    }
    if (!Arr.some(base, (o) => o.value === currentPeriod)) {
      base.unshift({ value: currentPeriod, label: currentPeriod });
    }
    return base;
  },
);

/** Generate an opaque idempotency key (alphanumeric, 8-128 chars). */
export const newIdempotencyKey = (prefix: string): string => {
  const rand = Str.replace(uuidSeparator, "")(SecureRandom.uuidV4Unsafe());
  return Str.slice(0, 64)(`${prefix}_${rand}`);
};

export const todayIso = (): IsoDate =>
  DateTime.nowUnsafe().pipe(DateTime.toEpochMillis, pragueDate);

/** Convert `ContactDefaultsRecord` into domain `ContactDefaults` for `OverrideForm` / `resolveBilling`. */
export const toDomainContactDefaults = (defaults: ContactDefaultsRecord): ContactDefaults =>
  Option.getOrElse(Schema.decodeUnknownOption(ContactDefaults)(defaults), () => ({}));

// --- Browser side-effect Commands (zero DOM access in update/view) -------------------------------

/** `siteOk` fails a 404 as `Unexpected` carrying the status. */
const isNotFound = Schema.is(Schema.TaggedStruct("Unexpected", { status: Schema.Literal(404) }));

/** Downloads a same-origin report or expense attachment. */
export const downloadUrl = <M1, M2>({
  path,
  filename,
  onSuccess,
  onFailure,
}: {
  readonly path: `/${string}`;
  readonly filename?: string | undefined;
  readonly onSuccess: () => M1;
  readonly onFailure: (failure: Failure, missing: boolean) => M2;
}) =>
  downloadFile({ path, filename }).pipe(
    Effect.match({
      onSuccess,
      onFailure: (error) => onFailure(failureFromUnknown(error), isNotFound(error)),
    }),
  );

/** Uploads a multipart file attachment to an expense. */
export const uploadAttachment = <M1, M2>({
  workspaceId,
  expenseId,
  file,
  onSuccess,
  onFailure,
}: {
  readonly workspaceId: string;
  readonly expenseId: string;
  readonly file: File;
  readonly onSuccess: (attachment: ExpenseAttachmentRecord) => M1;
  readonly onFailure: (failure: Failure) => M2;
}) =>
  request(
    (client) => {
      const form = new FormData();
      form.append("file", file, file.name);
      return client.expenses.attach({
        params: {
          workspaceId: WorkspaceId.make(workspaceId),
          expenseId: ExpenseId.make(expenseId),
        },
        payload: form,
      });
    },
    (view): M1 | M2 => Fn.pipe(view, normalizeAttachment, onSuccess),
    (failure): M1 | M2 => onFailure(failure),
  );

/** Read an optional number from a string input for `Option.fromNullishOr`. */
export const optInt = (raw: string): Option.Option<number> => {
  const trimmed = Str.trim(raw);
  if (!unsignedInteger.test(trimmed)) return Option.none();
  return Option.some(Number(trimmed));
};
