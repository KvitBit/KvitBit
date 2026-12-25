/**
 * Payments module (core-ports 4.5). `PaymentsLive` implements the domain `Payments` tag.
 */

export { PaymentDocuments, PaymentDocumentsLive } from "./documentReads";
export type { ExpensePayable, ExpensePayableCandidate, ExpenseSettlement } from "./ports";
export { BankMovementPayments, ExpensePayables, PaymentSettings } from "./ports";
export type { RecordResult, ReportPayment } from "./record";
export {
  PaymentRecord,
  PaymentsTable,
  PaymentTargetSchema,
  PaymentViewCodec,
  PaymentViewData,
  RecordPaymentInputSchema,
  RecordResultCodec,
  reportPayment,
  targetOf,
  toView,
} from "./record";
export type { PaymentTargetRef } from "./repo";
export { PaymentsRepo } from "./repo";
export type { PaymentsDeps } from "./service";
export { listFor, PaymentsLive, record, recordForBankMovement, remove } from "./service";
