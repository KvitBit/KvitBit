/**
 * Narrow ports Payments consumes from other modules. All run inside the caller's CoreStore
 * transaction and never authorize or audit.
 *
 * - `ExpensePayables`: canonical tag owned by expenses (`modules/expenses/payables.ts`).
 * - `PaymentSettings`: the Workspace setting `autoSendPaymentTaxDocument` (P2; board #581 to
 *   core-identity, bound from its Workspace snapshot).
 */
import type { BankMovementId, Caller, NotFound, WorkspaceId } from "@kvitbit/domain/contract";
import type * as BigDecimal from "effect/BigDecimal";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { StoreUnavailable } from "../../store/CoreStore";

export type { ExpenseSettlement } from "../expenses/model";
export type { ExpensePayableCandidate, Payable as ExpensePayable } from "../expenses/payables";
export { ExpensePayables } from "../expenses/payables";

export class PaymentSettings extends Context.Service<
  PaymentSettings,
  {
    /** P2: whether a new Payment Tax Document is sent in the recording transaction. */
    readonly autoSendPaymentTaxDocument: (
      caller: Caller,
      workspaceId: WorkspaceId,
    ) => Effect.Effect<boolean, NotFound | StoreUnavailable>;
  }
>()("@kvitbit/core/modules/payments/ports/PaymentSettings") {}

/**
 * Narrow seam from `Payments.remove` into `bankMovements` (ADR-0015, L-01).
 * Keeps S4 lock order (`bank_movements` locked BEFORE Document/Expense) without circular module imports.
 */
export class BankMovementPayments extends Context.Service<
  BankMovementPayments,
  {
    readonly lock: (
      workspaceId: WorkspaceId,
      movementId: BankMovementId,
    ) => Effect.Effect<void, StoreUnavailable>;
    readonly onPaymentRemoved: (
      caller: Caller,
      workspaceId: WorkspaceId,
      movementId: BankMovementId,
      removedAmount: BigDecimal.BigDecimal,
    ) => Effect.Effect<void, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/payments/ports/BankMovementPayments") {}
