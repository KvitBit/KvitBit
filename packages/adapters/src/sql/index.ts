/**
 * SQL concurrency primitives over Effect `SqlClient` (core-ports.md section 8): counters and
 * insert-only number reservations, the request-key log, and deadlock-retrying transactions.
 * They run inside the caller's transaction and follow the shape of core's `CoreStore` port.
 */
export { lockCounter, peekCounter, setCounter, tryReserveNumber } from "./numbering";
export { claimRequest, completeRequest, lookupRequest } from "./request-log";
export { transactionWithRetry } from "./transaction";
