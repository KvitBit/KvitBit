/** Shared projections from closed `@kvitbit/domain/contract` expense summaries and details. */
import type {
  AttachmentId,
  ContactId,
  CurrencyCode,
  Deductibility,
  ExpenseSettlement as DomainExpenseSettlement,
  ExpenseId,
  ExpenseStatus,
  ExpenseSummary,
  ExpenseSupplierRef,
  ExpenseView,
  IsoDate,
  Money,
  VatTreatment,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";

export type ExpenseSettlement = DomainExpenseSettlement;

export interface ExpenseSupplierData {
  readonly country: string | null;
  readonly contactId: ContactId | null;
  readonly name: string | null;
  readonly ico: string | null;
  readonly dic: string | null;
}

export interface ExpenseVatLineData {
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

export interface ExpenseMoneyData {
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

export const formatDecimal = (value: BigDecimal.BigDecimal): string => BigDecimal.format(value);
const formatNullableDecimal = (value: BigDecimal.BigDecimal | null): string | null =>
  value === null ? null : formatDecimal(value);
export const formatExpenseMoney = (money: Money): ExpenseMoneyData => ({
  amount: formatDecimal(money.amount),
  currency: money.currency,
});
const formatNullableMoney = (money: Money | null): ExpenseMoneyData | null =>
  money === null ? null : formatExpenseMoney(money);

export const deductibilityPercent = (d: ExpenseDeductibility): number => {
  if (d === "full") return 100;
  if (d === "none") return 0;
  return d.partial;
};

export const supplierFromRef = (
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
