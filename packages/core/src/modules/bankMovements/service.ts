/**
 * `BankMovementsLive`: implements the domain `BankMovements` service tag (ADR-0015).
 *
 * - Read (`list`, `get`): `payment.read`
 * - Manual resolution (`allocate`, `ignore`, `ignoreRemainder`, `reopen`): `payment.write`
 * - Feed management (`listFeeds`, `getFeed`, `updateFeed`, `rotateFeed`, `listInboundLogs`):
 *   `workspace.settings`
 * - Internal webhook ingestion (`ingestEmail`): HMAC-verified edge entry, runs auto-matching
 *   under sealed `SystemJob.BankMailFeed`.
 */

import {
  type AllocateBankMovementInput,
  AllocateBankMovementInput as AllocateBankMovementInputSchema,
  type BankMovementAllocationInput,
  type BankMovementId,
  type BankMovementQuery,
  BankMovements,
  BankMovementView,
  type Caller,
  Conflict,
  type IgnoreBankMovementInput,
  Invalid,
  type Page,
  type ReopenBankMovementInput,
  type RequestOptions,
} from "@kvitbit/domain/contract";
import { BankMailTokens } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import { authorizeInWorkspace } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { canonicalJson } from "../../shared/canonicalJson";
import { orUnavailable } from "../../shared/errors";
import { withIdempotency } from "../../shared/idempotency";
import { IdGenerator } from "../../shared/ids";
import { CoreStore } from "../../store/CoreStore";
import { DocumentPayments, DocumentSender } from "../documents";
import { DocumentsRepo } from "../documents/repo";
import { ExpensesRepo } from "../expenses/repo";
import { Alerts } from "../notifications/emit";
import { PaymentDocuments } from "../payments/documentReads";
import { BankMovementPayments, ExpensePayables, PaymentSettings } from "../payments/ports";
import { PaymentsRepo } from "../payments/repo";
import { type PaymentsDeps, recordForBankMovement } from "../payments/service";
import { WorkspacesRepo } from "../workspaces/repo";
import { getFeed, listFeeds, listInboundLogs, rotateFeed, updateFeed } from "./feeds";
import { ingestEmail } from "./ingest";
import type { BankMovementRow } from "./record";
import { BankMovementsRepo } from "./repo";
import {
  decodeMovementCursor,
  encodeMovementCursor,
  hydrateMovementSummary,
  hydrateMovementView,
  remainingOf,
} from "./views";

const ZERO = BigDecimal.fromBigInt(0n);
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const invalid = (
  path: ReadonlyArray<string | number>,
  code: Invalid["issues"][number]["code"],
  params?: Readonly<Record<string, string>>,
) => Invalid.make({ issues: [params === undefined ? { path, code } : { path, code, params }] });

const targetSortKey = (a: BankMovementAllocationInput): string =>
  "document" in a.target ? `0:${a.target.document}` : `1:${a.target.expense}`;

const byCanonicalTarget: Order.Order<BankMovementAllocationInput> = Order.mapInput(
  Order.String,
  targetSortKey,
);

const validateAllocations = Effect.fn("validateAllocations")(function* (
  row: BankMovementRow,
  allocations: ReadonlyArray<BankMovementAllocationInput>,
) {
  if (allocations.length === 0) {
    return yield* invalid(["allocations"], "bank_movement.allocations_required");
  }
  const seen = new Set<string>();
  let total = ZERO;
  for (let i = 0; i < allocations.length; i++) {
    const item = allocations[i];
    if (item === undefined) continue;
    const isDoc = "document" in item.target;
    if ((row.direction === "in" && !isDoc) || (row.direction === "out" && isDoc)) {
      return yield* invalid(["allocations", i, "target"], "bank_movement.direction_mismatch");
    }
    if (item.amount.currency !== row.currency) {
      return yield* invalid(["allocations", i, "amount"], "bank_movement.currency_mismatch", {
        expected: row.currency,
      });
    }
    const amt = BigDecimal.normalize(item.amount.amount);
    if (!BigDecimal.isPositive(amt)) {
      return yield* invalid(["allocations", i, "amount"], "request.malformed", {
        reason: "out_of_range",
      });
    }
    const key = targetSortKey(item);
    if (seen.has(key)) {
      return yield* invalid(["allocations", i, "target"], "bank_movement.duplicate_target");
    }
    seen.add(key);
    total = BigDecimal.sum(total, amt);
  }
  const remaining = remainingOf(row);
  if (BigDecimal.isGreaterThan(total, remaining)) {
    return yield* invalid(["allocations"], "bank_movement.amount_exceeds_remaining");
  }
  return total;
});

const resolveMovementCursor = Effect.fn("resolveMovementCursor")(function* (
  cursor: string | undefined,
  filterHash: string,
) {
  if (cursor === undefined) return;
  const decoded = decodeMovementCursor(cursor);
  if (decoded === null || decoded[0] !== filterHash) {
    return yield* invalid(["cursor"], "page.cursor_mismatch");
  }
  return [decoded[1], decoded[2]] as const;
});

const encodeNextCursor = Effect.fn("encodeNextCursor")(function* (
  rows: ReadonlyArray<BankMovementRow>,
  more: boolean,
  filterHash: string,
) {
  if (!more) return null;
  const last = EffectArray.last(rows);
  if (Option.isNone(last)) return null;
  return yield* encodeMovementCursor([filterHash, last.value.bookedOn, last.value.id]).pipe(
    Effect.orDie,
  );
});

const list = Effect.fn("BankMovements.list")(
  function* (caller: Caller, q?: BankMovementQuery) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "payment.read");
    const limit =
      q?.limit === undefined ? DEFAULT_LIMIT : Math.min(Math.max(q.limit, 1), MAX_LIMIT);
    const filterHash = canonicalJson({
      status: q?.status ?? null,
      direction: q?.direction ?? null,
      bankAccountId: q?.bankAccountId ?? null,
      search: q?.search ?? null,
    });
    const after = yield* resolveMovementCursor(q?.cursor, filterHash);
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    return yield* store.transaction(
      Effect.gen(function* () {
        const result = yield* repo.list(workspaceId, {
          status: q?.status,
          direction: q?.direction,
          bankAccountId: q?.bankAccountId,
          search: q?.search === undefined ? undefined : Str.trim(q.search),
          after,
          limit,
        });
        const items = yield* Effect.forEach(result.rows, hydrateMovementSummary, {
          concurrency: 1,
        });
        const nextCursor = yield* encodeNextCursor(result.rows, result.more, filterHash);
        return { items, nextCursor } satisfies Page<BankMovementView | (typeof items)[number]>;
      }),
    );
  },
  (_) => orUnavailable(_),
);

const get = Effect.fn("BankMovements.get")(
  function* (caller: Caller, id: BankMovementId) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "payment.read");
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    return yield* store.transaction(Effect.flatMap(repo.get(workspaceId, id), hydrateMovementView));
  },
  (_) => orUnavailable(_),
);

const allocate = Effect.fn("BankMovements.allocate")(
  function* (
    caller: Caller,
    id: BankMovementId,
    input: AllocateBankMovementInput,
    opts?: RequestOptions,
  ) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "payment.write",
    );
    const repo = yield* BankMovementsRepo;
    return yield* withIdempotency(
      {
        scope: { _tag: "Workspace", workspaceId },
        key: opts?.requestKey,
        onClaim: opts?.onClaim,
        method: "BankMovements.allocate",
        payload: {
          schema: AllocateBankMovementInputSchema,
          value: input,
        },
        result: BankMovementView,
      },
      Effect.gen(function* () {
        // S4 lock order: lock bank_movements FIRST, then targets in deterministic order.
        const row = yield* repo.getForUpdate(workspaceId, id, input.expectedRevision);
        if (row.status === "ignored" || row.status === "matched") {
          return yield* Conflict.make({ reason: "illegal_transition" });
        }
        const delta = yield* validateAllocations(row, input.allocations);
        const sorted = EffectArray.sort(input.allocations, byCanonicalTarget);
        for (const item of sorted) {
          const paymentBase = {
            target: item.target,
            amount: item.amount,
            paidOn: row.bookedOn,
            method: "bank_transfer" as const,
          };
          let paymentInput: typeof paymentBase & { readonly note?: string } = paymentBase;
          if (item.note !== undefined) paymentInput = { ...paymentBase, note: item.note };
          else if (row.message !== null) paymentInput = { ...paymentBase, note: row.message };
          yield* recordForBankMovement(workspaceCaller, workspaceId, paymentInput, row.id);
        }
        const nextAllocated = row.allocatedAmount.pipe(BigDecimal.sum(delta), BigDecimal.normalize);
        const nextRemaining = row.amount.pipe(
          BigDecimal.subtract(BigDecimal.sum(nextAllocated, row.ignoredAmount)),
          BigDecimal.normalize,
        );
        const nextStatus = BigDecimal.isPositive(nextRemaining) ? "partially_matched" : "matched";
        const now = yield* nowIso;
        const updated = yield* repo
          .update(
            {
              ...row,
              allocatedAmount: nextAllocated,
              status: nextStatus,
              reviewReason: nextStatus === "matched" ? null : row.reviewReason,
              updatedAt: now,
            },
            row.revision,
          )
          .pipe(Effect.catchTags({ Conflict: Effect.die, UniqueViolation: Effect.die }));
        yield* appendAudit(workspaceCaller, {
          workspaceId,
          subject: { entity: "BankMovement", id: updated.id },
          action: "bankMovement.allocate",
          revision: updated.revision,
          changes: [
            {
              path: "allocatedAmount",
              before: row.allocatedAmount.pipe(BigDecimal.normalize, BigDecimal.format),
              after: BigDecimal.format(nextAllocated),
            },
            { path: "status", before: row.status, after: updated.status },
          ],
          reason: null,
        });
        return yield* hydrateMovementView(updated);
      }),
    );
  },
  (_) => orUnavailable(_),
);

const ignore = Effect.fn("BankMovements.ignore")(
  function* (caller: Caller, id: BankMovementId, input: IgnoreBankMovementInput) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "payment.write",
    );
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    return yield* store.transaction(
      Effect.gen(function* () {
        const row = yield* repo.getForUpdate(workspaceId, id, input.expectedRevision);
        if (BigDecimal.isPositive(row.allocatedAmount)) {
          return yield* Conflict.make({
            reason: "illegal_transition",
            detail: "bank_movement.cannot_ignore_allocated",
          });
        }
        if (row.status !== "unmatched") {
          return yield* Conflict.make({ reason: "illegal_transition" });
        }
        const reason =
          input.reason === undefined || Str.trim(input.reason) === ""
            ? null
            : Str.trim(input.reason);
        const now = yield* nowIso;
        const updated = yield* repo
          .update(
            {
              ...row,
              ignoredAmount: row.amount,
              ignoreReason: reason,
              status: "ignored",
              reviewReason: null,
              updatedAt: now,
            },
            row.revision,
          )
          .pipe(Effect.catchTags({ Conflict: Effect.die, UniqueViolation: Effect.die }));
        yield* appendAudit(workspaceCaller, {
          workspaceId,
          subject: { entity: "BankMovement", id: updated.id },
          action: "bankMovement.ignore",
          revision: updated.revision,
          changes: [{ path: "status", before: row.status, after: "ignored" }],
          reason,
        });
        return yield* hydrateMovementView(updated);
      }),
    );
  },
  (_) => orUnavailable(_),
);

const ignoreRemainder = Effect.fn("BankMovements.ignoreRemainder")(
  function* (caller: Caller, id: BankMovementId, input: IgnoreBankMovementInput) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "payment.write",
    );
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    return yield* store.transaction(
      Effect.gen(function* () {
        const row = yield* repo.getForUpdate(workspaceId, id, input.expectedRevision);
        const remaining = remainingOf(row);
        if (row.status !== "partially_matched" || !BigDecimal.isPositive(remaining)) {
          return yield* Conflict.make({
            reason: "illegal_transition",
            detail: "bank_movement.no_remainder",
          });
        }
        const reason =
          input.reason === undefined || Str.trim(input.reason) === ""
            ? null
            : Str.trim(input.reason);
        const now = yield* nowIso;
        const updated = yield* repo
          .update(
            {
              ...row,
              ignoredAmount: row.ignoredAmount.pipe(
                BigDecimal.sum(remaining),
                BigDecimal.normalize,
              ),
              ignoreReason: reason,
              status: "matched",
              reviewReason: null,
              updatedAt: now,
            },
            row.revision,
          )
          .pipe(Effect.catchTags({ Conflict: Effect.die, UniqueViolation: Effect.die }));
        yield* appendAudit(workspaceCaller, {
          workspaceId,
          subject: { entity: "BankMovement", id: updated.id },
          action: "bankMovement.ignoreRemainder",
          revision: updated.revision,
          changes: [
            { path: "status", before: row.status, after: "matched" },
            {
              path: "ignoredAmount",
              before: row.ignoredAmount.pipe(BigDecimal.normalize, BigDecimal.format),
              after: updated.ignoredAmount.pipe(BigDecimal.normalize, BigDecimal.format),
            },
          ],
          reason,
        });
        return yield* hydrateMovementView(updated);
      }),
    );
  },
  (_) => orUnavailable(_),
);

const reopen = Effect.fn("BankMovements.reopen")(
  function* (caller: Caller, id: BankMovementId, input: ReopenBankMovementInput) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "payment.write",
    );
    const store = yield* CoreStore;
    const repo = yield* BankMovementsRepo;
    return yield* store.transaction(
      Effect.gen(function* () {
        const row = yield* repo.getForUpdate(workspaceId, id, input.expectedRevision);
        const canReopen =
          row.status === "ignored" ||
          (row.status === "matched" && BigDecimal.isPositive(row.ignoredAmount));
        if (!canReopen) {
          return yield* Conflict.make({
            reason: "illegal_transition",
            detail: "bank_movement.cannot_reopen",
          });
        }
        const nextStatus = BigDecimal.isPositive(row.allocatedAmount)
          ? "partially_matched"
          : "unmatched";
        const now = yield* nowIso;
        const updated = yield* repo
          .update(
            {
              ...row,
              ignoredAmount: ZERO,
              ignoreReason: null,
              status: nextStatus,
              reviewReason: "manual_reopen",
              updatedAt: now,
            },
            row.revision,
          )
          .pipe(Effect.catchTags({ Conflict: Effect.die, UniqueViolation: Effect.die }));
        yield* appendAudit(workspaceCaller, {
          workspaceId,
          subject: { entity: "BankMovement", id: updated.id },
          action: "bankMovement.reopen",
          revision: updated.revision,
          changes: [{ path: "status", before: row.status, after: updated.status }],
          reason: null,
        });
        return yield* hydrateMovementView(updated);
      }),
    );
  },
  (_) => orUnavailable(_),
);

export type BankMovementsDeps =
  | CoreStore
  | IdGenerator
  | BankMovementsRepo
  | WorkspacesRepo
  | DocumentsRepo
  | ExpensesRepo
  | Alerts
  | BankMailTokens
  | PaymentsDeps;

const make = Effect.gen(function* () {
  const buildContext = yield* Effect.context<BankMovementsDeps>();
  const context = Context.pick(
    CoreStore,
    IdGenerator,
    BankMovementsRepo,
    WorkspacesRepo,
    DocumentsRepo,
    ExpensesRepo,
    Alerts,
    BankMailTokens,
    PaymentsRepo,
    DocumentPayments,
    PaymentDocuments,
    DocumentSender,
    ExpensePayables,
    PaymentSettings,
    BankMovementPayments,
  )(buildContext);
  const run = <A, E>(effect: Effect.Effect<A, E, BankMovementsDeps>) =>
    Effect.flatMap(Effect.context<never>(), (callSite) =>
      Effect.provideContext(effect, Context.merge(context, callSite)),
    );
  return BankMovements.of({
    listFeeds: Effect.fn("BankMovements.listFeeds")((caller) => run(listFeeds(caller))),
    getFeed: Effect.fn("BankMovements.getFeed")((caller, id) => run(getFeed(caller, id))),
    updateFeed: Effect.fn("BankMovements.updateFeed")((caller, id, input) =>
      run(updateFeed(caller, id, input)),
    ),
    rotateFeed: Effect.fn("BankMovements.rotateFeed")((caller, id) => run(rotateFeed(caller, id))),
    listInboundLogs: Effect.fn("BankMovements.listInboundLogs")((caller, id, page) =>
      run(listInboundLogs(caller, id, page)),
    ),
    list: Effect.fn("BankMovements.list")((caller, q) => run(list(caller, q))),
    get: Effect.fn("BankMovements.get")((caller, id) => run(get(caller, id))),
    allocate: Effect.fn("BankMovements.allocate")((caller, id, input, opts) =>
      run(allocate(caller, id, input, opts)),
    ),
    ignore: Effect.fn("BankMovements.ignore")((caller, id, input) =>
      run(ignore(caller, id, input)),
    ),
    ignoreRemainder: Effect.fn("BankMovements.ignoreRemainder")((caller, id, input) =>
      run(ignoreRemainder(caller, id, input)),
    ),
    reopen: Effect.fn("BankMovements.reopen")((caller, id, input) =>
      run(reopen(caller, id, input)),
    ),
    ingestEmail: Effect.fn("BankMovements.ingestEmail")((envelope) => run(ingestEmail(envelope))),
  });
});

export const BankMovementsLive: Layer.Layer<BankMovements, never, BankMovementsDeps> = Layer.effect(
  BankMovements,
  make,
);
