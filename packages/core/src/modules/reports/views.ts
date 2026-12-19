/**
 * Re-exports of the concrete report view schemas from `@kvitbit/domain/contract` (core-ports 4.9),
 * plus core's typed `AmountRowGroup` key discriminator (L-06).
 */
import {
  AgingBucket,
  AmountTotals,
  CashflowView,
  ContactId,
  CurrencyCode,
  Money,
  ReportPeriod as Period,
  ProfitRow,
  ProfitView,
  ReceivablesView,
  VatLine,
  VatSource,
  VatSummaryView,
} from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";

export {
  AgingBucket,
  AmountTotals,
  CashflowView,
  Period,
  ProfitRow,
  ProfitView,
  ReceivablesView,
  VatLine,
  VatSource,
  VatSummaryView,
};

/** Discriminated group key of an `AmountRow` in revenue or expenses reports. */
export const AmountRowGroup = Schema.Union([
  Schema.TaggedStruct("Month", { month: Schema.String }),
  Schema.TaggedStruct("Contact", { id: ContactId, name: Schema.String }),
  Schema.TaggedStruct("ContactName", { name: Schema.String }),
  Schema.TaggedStruct("UnassignedContact", {}),
  Schema.TaggedStruct("Currency", { currency: CurrencyCode }),
  Schema.TaggedStruct("Category", { category: Schema.String }),
  Schema.TaggedStruct("Uncategorized", {}),
]);
export type AmountRowGroup = typeof AmountRowGroup.Type;

export const amountRowGroupKey = (group: AmountRowGroup): string => {
  switch (group._tag) {
    case "Month":
      return group.month;
    case "Contact":
      return group.id;
    case "ContactName":
      return `name:${group.name}`;
    case "UnassignedContact":
    case "Uncategorized":
      return "";
    case "Currency":
      return group.currency;
    case "Category":
      return group.category;
  }
};

/** One group of the revenue or expenses report. */
export const AmountRow = Schema.Struct({
  /** Stable serialized key derived from `group` (wire and CSV compatibility). */
  key: Schema.String,
  group: AmountRowGroup,
  label: Schema.NullOr(Schema.String),
  count: Schema.Int,
  net: Money,
  vat: Money,
  gross: Money,
  /** `currency` grouping only: the gross in the original currency. */
  original: Schema.NullOr(Money),
});
export type AmountRow = typeof AmountRow.Type;

export const RevenueView = Schema.Struct({
  report: Schema.Literal("revenue"),
  period: Period,
  groupBy: Schema.Literals(["month", "contact", "currency"]),
  rows: Schema.Array(AmountRow),
  totals: AmountTotals,
});
export type RevenueView = typeof RevenueView.Type;

export const ExpensesView = Schema.Struct({
  report: Schema.Literal("expenses"),
  period: Period,
  groupBy: Schema.Literals(["month", "contact", "currency", "category"]),
  rows: Schema.Array(AmountRow),
  totals: AmountTotals,
  /** Incomplete Expenses left out of the figures. */
  incomplete: Schema.Int,
});
export type ExpensesView = typeof ExpensesView.Type;

export const ReportViewData = Schema.Union([
  RevenueView,
  ExpensesView,
  ProfitView,
  CashflowView,
  ReceivablesView,
  VatSummaryView,
]);
export type ReportViewData = typeof ReportViewData.Type;
