/**
 * Expenses module (core-ports 4.7): `ExpensesLive` implements the domain `Expenses` tag;
 * `ExpensePayables` is the seam Payments uses (board #395); `ExpenseRecords` is the read seam
 * Reports uses (board #404); `ExpenseSuppliers` is the narrow Contacts port the integration
 * implements on the domain `Contacts` tag.
 */

export type {
  AttachmentViewFields,
  AttachResultFields,
  Deductibility,
  ExpenseFields,
  ExpenseFigures,
  ExpenseSettlement,
  ExpenseSummaryFields,
  ExpenseViewFields,
  SupplierRecord,
  SupplierRef,
} from "./model";
export {
  AttachmentRow,
  decodeSummary,
  decodeView,
  ExpenseRow,
  settlementOf,
} from "./model";
export type { PaidState, Payable } from "./payables";
export { ExpensePayables, ExpensePayablesLive } from "./payables";
export type { ExpenseRange, ExpenseRecord } from "./records";
export { ExpenseRecords, ExpenseRecordsLive } from "./records";
export type { ExpensePageRequest } from "./repo";
export {
  ATTACHMENT_SHA_UNIQUE,
  AttachmentsTable,
  ExpensesRepo,
  ExpensesTable,
} from "./repo";
export type { ExpensesImpl, ExpensesOptions } from "./service";
export {
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_TYPES,
  attachmentKey,
  ExpensesLive,
  makeExpenses,
  makeExpensesLive,
} from "./service";
export { matchesType, SNIFFABLE_TYPES } from "./sniff";
export { ExpenseSuppliers } from "./suppliers";
