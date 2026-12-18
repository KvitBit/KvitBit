/**
 * `BankMovementsRepo`: persistence port for `bank_mail_feeds`, `bank_mail_inbound_logs`, and
 * `bank_movements` plus its transactional in-memory implementation (`BankMovementsRepoMemory`).
 */

import type {
  BankAccountId,
  BankMailFeedId,
  BankMailInboundLogId,
  BankMovementDirection,
  BankMovementId,
  BankMovementStatus,
  Conflict,
  IsoDate,
  NotFound,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Str from "effect/String";
import type { StoreUnavailable, UniqueViolation } from "../../store/CoreStore";
import { MemoryTables } from "../../store/tables";
import type { BankMailFeedRow, BankMailInboundLogRow, BankMovementRow } from "./record";
import {
  BANK_MAIL_FEED_ACCOUNT_UNIQUE,
  BANK_MAIL_FEED_TOKEN_HASH_UNIQUE,
  BANK_MOVEMENTS_FINGERPRINT_UNIQUE,
  BankMailFeedsTable,
  BankMailInboundLogsTable,
  BankMovementsTable,
} from "./record";

export interface BankMovementListFilter {
  readonly status?: BankMovementStatus | undefined;
  readonly direction?: BankMovementDirection | undefined;
  readonly bankAccountId?: BankAccountId | undefined;
  readonly search?: string | undefined;
  readonly after?: readonly [IsoDate, BankMovementId] | undefined;
  readonly limit: number;
}

export interface BankMailInboundLogPage {
  readonly after?: readonly [string, BankMailInboundLogId] | undefined;
  readonly limit: number;
}

export class BankMovementsRepo extends Context.Service<
  BankMovementsRepo,
  {
    readonly findFeedByAccount: (
      workspaceId: WorkspaceId,
      bankAccountId: BankAccountId,
    ) => Effect.Effect<Option.Option<BankMailFeedRow>, StoreUnavailable>;
    readonly listFeeds: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<ReadonlyArray<BankMailFeedRow>, StoreUnavailable>;
    /** Global lookup across workspaces by SHA-256 token hash (webhook entry). */
    readonly findFeedByTokenHash: (
      tokenHash: string,
    ) => Effect.Effect<Option.Option<BankMailFeedRow>, StoreUnavailable>;
    readonly lockFeed: (
      workspaceId: WorkspaceId,
      id: BankMailFeedId,
    ) => Effect.Effect<BankMailFeedRow, NotFound | StoreUnavailable>;
    readonly insertFeed: (
      row: BankMailFeedRow,
    ) => Effect.Effect<BankMailFeedRow, UniqueViolation | StoreUnavailable>;
    readonly updateFeed: (
      next: BankMailFeedRow,
      expectedRevision: number,
    ) => Effect.Effect<BankMailFeedRow, NotFound | Conflict | UniqueViolation | StoreUnavailable>;

    readonly insertInboundLog: (
      row: BankMailInboundLogRow,
    ) => Effect.Effect<BankMailInboundLogRow, StoreUnavailable>;
    readonly listInboundLogs: (
      workspaceId: WorkspaceId,
      bankAccountId: BankAccountId,
      page: BankMailInboundLogPage,
    ) => Effect.Effect<
      { readonly rows: ReadonlyArray<BankMailInboundLogRow>; readonly more: boolean },
      StoreUnavailable
    >;
    readonly purgeInboundLogsBefore: (cutoffIso: string) => Effect.Effect<number, StoreUnavailable>;

    readonly get: (
      workspaceId: WorkspaceId,
      id: BankMovementId,
    ) => Effect.Effect<BankMovementRow, NotFound | StoreUnavailable>;
    readonly lock: (
      workspaceId: WorkspaceId,
      id: BankMovementId,
    ) => Effect.Effect<BankMovementRow, NotFound | StoreUnavailable>;
    readonly getForUpdate: (
      workspaceId: WorkspaceId,
      id: BankMovementId,
      expectedRevision: number,
    ) => Effect.Effect<BankMovementRow, NotFound | Conflict | StoreUnavailable>;
    readonly findByFingerprint: (
      workspaceId: WorkspaceId,
      bankAccountId: BankAccountId,
      fingerprint: string,
    ) => Effect.Effect<Option.Option<BankMovementRow>, StoreUnavailable>;
    readonly insert: (
      row: BankMovementRow,
    ) => Effect.Effect<BankMovementRow, UniqueViolation | StoreUnavailable>;
    readonly update: (
      next: BankMovementRow,
      expectedRevision: number,
    ) => Effect.Effect<BankMovementRow, NotFound | Conflict | UniqueViolation | StoreUnavailable>;
    readonly list: (
      workspaceId: WorkspaceId,
      filter: BankMovementListFilter,
    ) => Effect.Effect<
      { readonly rows: ReadonlyArray<BankMovementRow>; readonly more: boolean },
      StoreUnavailable
    >;
  }
>()("@kvitbit/core/modules/bankMovements/repo/BankMovementsRepo") {}

const byBookedDesc: Order.Order<BankMovementRow> = Order.flip(
  Order.combine(
    Order.mapInput(Order.String, (row: BankMovementRow) => row.bookedOn),
    Order.mapInput(Order.String, (row: BankMovementRow) => row.id),
  ),
);

const byReceivedDesc: Order.Order<BankMailInboundLogRow> = Order.flip(
  Order.combine(
    Order.mapInput(Order.String, (row: BankMailInboundLogRow) => row.receivedAt),
    Order.mapInput(Order.String, (row: BankMailInboundLogRow) => row.id),
  ),
);

const matchesSearch = (row: BankMovementRow, needle: string): boolean => {
  const fields = [
    row.variableSymbol,
    row.counterpartyName,
    row.counterpartyAccount,
    row.message,
    row.providerRef,
  ];
  return EffectArray.some(
    fields,
    (value) => value !== null && Str.includes(needle)(Str.toLowerCase(value)),
  );
};

const matchesFilter = (row: BankMovementRow, filter: BankMovementListFilter): boolean => {
  if (filter.status !== undefined && row.status !== filter.status) return false;
  if (filter.direction !== undefined && row.direction !== filter.direction) return false;
  if (filter.bankAccountId !== undefined && row.bankAccountId !== filter.bankAccountId) {
    return false;
  }
  if (
    filter.search !== undefined &&
    filter.search !== "" &&
    !matchesSearch(row, Str.toLowerCase(filter.search))
  ) {
    return false;
  }
  if (filter.after !== undefined) {
    const [afterDate, afterId] = filter.after;
    if (row.bookedOn > afterDate) return false;
    if (row.bookedOn === afterDate && row.id >= afterId) return false;
  }
  return true;
};

const afterLog = (
  row: BankMailInboundLogRow,
  after: readonly [string, BankMailInboundLogId] | undefined,
): boolean => {
  if (after === undefined) return true;
  const [afterAt, afterId] = after;
  if (row.receivedAt > afterAt) return false;
  if (row.receivedAt === afterAt && row.id >= afterId) return false;
  return true;
};

export const BankMovementsRepoMemory: Layer.Layer<BankMovementsRepo, never, MemoryTables> =
  MemoryTables.pipe(
    Effect.map((tables) => {
      const feeds = tables.collection(BankMailFeedsTable);
      const logs = tables.collection(BankMailInboundLogsTable);
      const movements = tables.collection(BankMovementsTable);
      return BankMovementsRepo.of({
        findFeedByAccount: Effect.fn("BankMovementsRepo.findFeedByAccount")(
          (workspaceId, bankAccountId) =>
            feeds.findUnique(BANK_MAIL_FEED_ACCOUNT_UNIQUE, [bankAccountId], workspaceId),
        ),
        listFeeds: Effect.fn("BankMovementsRepo.listFeeds")((workspaceId) =>
          feeds.list(workspaceId, {}),
        ),
        findFeedByTokenHash: Effect.fn("BankMovementsRepo.findFeedByTokenHash")((tokenHash) =>
          feeds.findUnique(BANK_MAIL_FEED_TOKEN_HASH_UNIQUE, [tokenHash]),
        ),
        lockFeed: Effect.fn("BankMovementsRepo.lockFeed")((workspaceId, id) =>
          feeds.lock(workspaceId, id),
        ),
        insertFeed: feeds.insert,
        updateFeed: feeds.update,

        insertInboundLog: Effect.fn("BankMovementsRepo.insertInboundLog")((row) =>
          logs.insert(row).pipe(Effect.catchTag("UniqueViolation", Effect.die)),
        ),
        listInboundLogs: Effect.fn("BankMovementsRepo.listInboundLogs")(
          (workspaceId, bankAccountId, page) =>
            Effect.map(logs.list(workspaceId, { where: { bankAccountId } }), (all) => {
              const filtered = EffectArray.filter(all, (r) => afterLog(r, page.after));
              const sorted = EffectArray.sort(filtered, byReceivedDesc);
              return {
                rows: EffectArray.take(sorted, page.limit),
                more: sorted.length > page.limit,
              };
            }),
        ),
        purgeInboundLogsBefore: Effect.fn("BankMovementsRepo.purgeInboundLogsBefore")(
          function* (cutoffIso) {
            const all = yield* logs.listGlobal({});
            const stale = EffectArray.filter(all, (row) => row.receivedAt < cutoffIso);
            yield* Effect.forEach(
              stale,
              (row) =>
                logs
                  .remove(row.workspaceId, row.id, row.revision)
                  .pipe(
                    Effect.catchTags({ NotFound: () => Effect.void, Conflict: () => Effect.void }),
                  ),
              { discard: true, concurrency: 1 },
            );
            return stale.length;
          },
        ),

        get: Effect.fn("BankMovementsRepo.get")((workspaceId, id) =>
          movements.get(workspaceId, id),
        ),
        lock: Effect.fn("BankMovementsRepo.lock")((workspaceId, id) =>
          movements.lock(workspaceId, id),
        ),
        getForUpdate: Effect.fn("BankMovementsRepo.getForUpdate")(
          (workspaceId, id, expectedRevision) =>
            movements.getForUpdate(workspaceId, id, expectedRevision),
        ),
        findByFingerprint: Effect.fn("BankMovementsRepo.findByFingerprint")(
          (workspaceId, bankAccountId, fingerprint) =>
            movements.findUnique(
              BANK_MOVEMENTS_FINGERPRINT_UNIQUE,
              [bankAccountId, fingerprint],
              workspaceId,
            ),
        ),
        insert: movements.insert,
        update: movements.update,
        list: Effect.fn("BankMovementsRepo.list")((workspaceId, filter) =>
          Effect.map(movements.list(workspaceId, {}), (all) => {
            const filtered = EffectArray.filter(all, (row) => matchesFilter(row, filter));
            const sorted = EffectArray.sort(filtered, byBookedDesc);
            return {
              rows: EffectArray.take(sorted, filter.limit),
              more: sorted.length > filter.limit,
            };
          }),
        ),
      });
    }),
    Layer.effect(BankMovementsRepo),
  );
