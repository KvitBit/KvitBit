/**
 * Browser and React Native safe surface (`@kvitbit/core/contract`): the domain contract plus the
 * pure policy. Nothing here reaches the store, modules or ports.
 */

export {
  AgingBucket,
  CashflowView,
  PaymentRounding,
  PushDevices,
  ReceivablesView,
  VatSummaryView,
} from "@kvitbit/domain/contract";
export { actionScope, can, roleCan, roleScopeCeiling } from "./policy/can";
export { type CoreOperationId, userOperationPort } from "./policy/capabilities";
