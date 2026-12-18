/**
 * SQL concurrency primitives over Effect `SqlClient` (core-ports.md section 8): counters and
 * insert-only number reservations, the request-key log, and deadlock-retrying transactions.
 * They run inside the caller's transaction and follow the shape of core's `CoreStore` port.
 */
export { RowNotFound } from "./errors";
export {
  type CounterKey,
  type DocumentKind,
  lockCounter,
  peekCounter,
  type Reservation,
  setCounter,
  tryReserveNumber,
} from "./numbering";
export {
  type ClaimOptions,
  type ClaimOutcome,
  claimRequest,
  completeRequest,
  type RequestCompletion,
  type RequestLogEntry,
  type RequestScope,
} from "./request-log";
export { transactionWithRetry } from "./transaction";
