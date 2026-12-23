/**
 * `PaymentsRepo`: the `payments` table (src/store/tables.ts conventions: Workspace-scoped,
 * another Workspace's row is NotFound{Payment}; `update` is a compare-and-set) plus the named
 * reads Payments and the ReportsSource adapter need. "Live" means `removedAt` is null.
 */
import type {
  BankMovementId,
  Conflict,
  DocumentId,
  ExpenseId,
  IsoDate,
  NotFound,
  PaymentId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Order from "effect/Order";
import type { StoreUnavailable, UniqueViolation } from "../../store/CoreStore";
import { MemoryTables } from "../../store/tables";
import type { PaymentRecord } from "./record";
import { PaymentsTable } from "./record";

export type PaymentTargetRef = { readonly document: DocumentId } | { readonly expense: ExpenseId };

export class PaymentsRepo extends Context.Service<
  PaymentsRepo,
  {
    readonly get: (
      workspaceId: WorkspaceId,
      id: PaymentId,
    ) => Effect.Effect<PaymentRecord, NotFound | StoreUnavailable>;
    /** Row-lock without a revision (C6: `remove` is idempotent by state). */
    readonly lock: (
      workspaceId: WorkspaceId,
      id: PaymentId,
    ) => Effect.Effect<PaymentRecord, NotFound | StoreUnavailable>;
    readonly insert: (
      row: PaymentRecord,
    ) => Effect.Effect<PaymentRecord, UniqueViolation | StoreUnavailable>;
    readonly update: (
      next: PaymentRecord,
      expectedRevision: number,
    ) => Effect.Effect<PaymentRecord, NotFound | Conflict | UniqueViolation | StoreUnavailable>;
    /** Live payments of one target, oldest `paidOn` first (then id). */
    readonly liveFor: (
      workspaceId: WorkspaceId,
      target: PaymentTargetRef,
    ) => Effect.Effect<ReadonlyArray<PaymentRecord>, StoreUnavailable>;
    /** Live payments linked to one Bank Movement, oldest first. */
    readonly liveForMovement: (
      workspaceId: WorkspaceId,
      movementId: BankMovementId,
    ) => Effect.Effect<ReadonlyArray<PaymentRecord>, StoreUnavailable>;
    /** Live document payments through the inclusive cutoff, newest by createdAt then id. */
    readonly latestDocumentActivity: (
      workspaceId: WorkspaceId,
      through: string,
      limit: number,
    ) => Effect.Effect<ReadonlyArray<PaymentRecord>, StoreUnavailable>;
    /** Live payments with `from <= paidOn <= to` (open bounds when omitted), both directions. */
    readonly paidBetween: (
      workspaceId: WorkspaceId,
      range: {
        readonly from?: IsoDate | undefined;
        readonly to?: IsoDate | undefined;
        readonly ids?: ReadonlyArray<string> | undefined;
      },
    ) => Effect.Effect<ReadonlyArray<PaymentRecord>, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/payments/repo/PaymentsRepo") {}

const byPaidOn: Order.Order<PaymentRecord> = Order.combine(
  Order.mapInput(Order.String, (row: PaymentRecord) => row.paidOn),
  Order.mapInput(Order.String, (row: PaymentRecord) => row.id),
);

export const PaymentsRepoMemory: Layer.Layer<PaymentsRepo, never, MemoryTables> = MemoryTables.pipe(
  Effect.map((tables) => {
    const table = tables.collection(PaymentsTable);
    return PaymentsRepo.of({
      get: Effect.fn("PaymentsRepo.get")((workspaceId, id) => table.get(workspaceId, id)),
      lock: Effect.fn("PaymentsRepo.lock")((workspaceId, id) => table.lock(workspaceId, id)),
      insert: table.insert,
      update: table.update,
      liveFor: Effect.fn("PaymentsRepo.liveFor")((workspaceId, target) =>
        Effect.map(
          table.list(workspaceId, {
            where:
              "document" in target
                ? { documentId: target.document, removedAt: null }
                : { expenseId: target.expense, removedAt: null },
          }),
          (rows) => EffectArray.sort(rows, byPaidOn),
        ),
      ),
      liveForMovement: Effect.fn("PaymentsRepo.liveForMovement")((workspaceId, movementId) =>
        Effect.map(
          table.list(workspaceId, {
            where: { bankMovementId: movementId, removedAt: null },
          }),
          (rows) => EffectArray.sort(rows, byPaidOn),
        ),
      ),
      latestDocumentActivity: Effect.fn("PaymentsRepo.latestDocumentActivity")(
        (workspaceId, through, limit) =>
          table.list(workspaceId, {
            where: { expenseId: null, removedAt: null },
            range: { createdAt: { lte: through } },
            orderBy: ["createdAt"],
            direction: "desc",
            limit,
          }),
      ),
      paidBetween: Effect.fn("PaymentsRepo.paidBetween")((workspaceId, range) =>
        Effect.map(
          table.list(workspaceId, {
            where: { removedAt: null },
          }),
          (rows) =>
            EffectArray.sort(
              EffectArray.filter(
                rows,
                (row) =>
                  (range.from === undefined || row.paidOn >= range.from) &&
                  (range.to === undefined || row.paidOn <= range.to) &&
                  (range.ids === undefined || range.ids.includes(row.id)),
              ),
              byPaidOn,
            ),
        ),
      ),
    });
  }),
  Layer.effect(PaymentsRepo),
);
