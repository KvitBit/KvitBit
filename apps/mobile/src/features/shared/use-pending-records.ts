import { ExpenseId, type WorkspaceId } from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
import {
  aggregateKey,
  type Intent,
  type LocalStoreService,
  type OverlaidRecord,
  overlayRecords,
  type RecordRef,
  recordIdOf,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { useCallback, useEffect, useEffectEvent } from "react";
import { editorWrite } from "../../runtime/api-context";
import { useApi, useScopedStoreRemote } from "../../runtime/api-runtime";
import { runFeatureCallback } from "./ui-effect";
import type { UseAutosaveResult } from "./use-autosave";

export type PendingCollection = "expenses" | "priceListItems";

export interface PendingRecord {
  readonly head: Intent;
  readonly latest: Intent;
}

// A chained edit is a full form. Show the newest input, but resolve the blocker first.
function pendingRecords({
  rows,
  collection,
}: {
  readonly rows: readonly Intent[];
  readonly collection: PendingCollection;
}) {
  const groups = new Map<string, PendingRecord>();
  for (const row of rows) {
    if (!matchesCollection(row, collection)) continue;
    groups.set(row.aggregate, { head: groups.get(row.aggregate)?.head ?? row, latest: row });
  }
  return Arr.fromIterable(groups.values());
}

const matchesCollection = (row: Intent, collection: PendingCollection): boolean =>
  collection === "expenses"
    ? row.kind === "expenses.record" || row.kind === "expenses.edit"
    : row.kind === "priceList.create" || row.kind === "priceList.update";

export interface PendingRecordsState {
  readonly ready: boolean;
  /** Chained intents per aggregate, oldest blocker first. */
  readonly records: ReadonlyArray<PendingRecord>;
  /** The collection's raw intents, for the identity-stable row overlay. */
  readonly intents: ReadonlyArray<Intent>;
  /** Intents inside this tab's interactive wait: their rows show "sending", not "deferred". */
  readonly awaited: ReadonlySet<string>;
}

const NOT_READY: PendingRecordsState = {
  ready: false,
  records: [],
  intents: [],
  awaited: new Set(),
};

/** The workspace outbox read, shared by editors that must see queued intents. */
export const workspaceOutbox = ({
  store,
  workspaceId,
}: {
  readonly store: LocalStoreService;
  readonly workspaceId: WorkspaceId;
}) => store.outbox({ _tag: "Workspace", workspaceId });

/**
 * The shared overlay read (ADR-0018 L2): the one place list screens read the raw outbox. It
 * re-reads only on changes to its own collection and stays quiet when nothing changed.
 */
export function usePendingRecords({
  workspaceId,
  collection,
}: {
  readonly workspaceId: WorkspaceId;
  readonly collection: PendingCollection;
}): PendingRecordsState {
  const api = useApi();
  const remote = useScopedStoreRemote({
    workspaceId,
    collections: [collection],
    call: useCallback(
      (store: LocalStoreService) =>
        Effect.all([workspaceOutbox({ store, workspaceId }), store.awaited], {
          concurrency: 1,
        }).pipe(
          Effect.map(([outbox, inWait]) => {
            const intents = Arr.filter(outbox, (intent) => matchesCollection(intent, collection));
            return {
              api,
              workspaceId,
              records: pendingRecords({ rows: intents, collection }),
              intents,
              awaited: inWait,
            };
          }),
        ),
      [api, workspaceId, collection],
    ),
  });
  const state = remote.state;
  if (state._tag !== "Ready" || state.value.workspaceId !== workspaceId || state.value.api !== api)
    return NOT_READY;
  const { records, intents, awaited } = state.value;
  return { ready: true, records, intents, awaited };
}

/** One list row: a confirmed record, a pending create, or a confirmed record with pending edits. */
export interface OverlaidRow<R> extends OverlaidRecord<R> {
  readonly pendingRecord: PendingRecord | null;
}

const pendingRecordKey = (record: PendingRecord): string =>
  recordIdOf(record.head) ?? record.head.id;

// An edit whose record this list does not show (filtered out, another page) adds no row.
const isShownRow = <R>(row: OverlaidRow<R>): boolean =>
  row.record !== null || (row.pendingRecord !== null && row.pendingRecord.head.target === null);

/**
 * Identity-stable rows (ADR-0018 L2): an edit decorates its confirmed row in place, and a create
 * is a row keyed by its permanent UUIDv7 id from the first render through confirmation.
 */
export function overlayRows<R extends { readonly id: string }>({
  records,
  pending,
}: {
  readonly records: ReadonlyArray<R>;
  readonly pending: PendingRecordsState;
}): ReadonlyArray<OverlaidRow<R>> {
  const byRecord = new Map(
    Arr.map(pending.records, (record) => [pendingRecordKey(record), record]),
  );
  return Arr.filter(
    Arr.map(
      overlayRecords({ records, pending: pending.intents, awaited: pending.awaited }),
      (row) => ({ ...row, pendingRecord: byRecord.get(row.id) ?? null }),
    ),
    isShownRow,
  );
}

// The editor retains a synchronously rejected draft. Leave conflicts and all
// asynchronous failures in the outbox for explicit resolution.
export const acceptEditorWrite = ({
  store,
  workspaceId,
}: {
  readonly store: LocalStoreService;
  readonly workspaceId: WorkspaceId;
}) => editorWrite({ store, scope: { _tag: "Workspace", workspaceId } });

// A queued write is durable, while PendingSync still has unsent input.
export const closeStatus = (status: UseAutosaveResult["state"]["status"]) =>
  status._tag === "WaitingToSync" && status.reason === "Queued" ? "Saved" : status._tag;

export interface EditorTarget {
  readonly id: RecordRef<string>;
  readonly revision: number | null;
  readonly queuedIntentId?: string | undefined;
}

interface Confirmation {
  readonly id: string;
  readonly revision: number;
}

const readCachedConfirmation = Effect.fnUntraced(function* (
  store: LocalStoreService,
  workspaceId: WorkspaceId,
  collection: PendingCollection,
  id: string,
): Effect.fn.Return<Confirmation | null> {
  if (collection === "expenses") {
    if (!Schema.is(ExpenseId)(id)) return null;
    return yield* store.get({ collection: "expenses", workspaceId, id, policy: "cacheFirst" }).pipe(
      Effect.map(({ value }) => ({
        id: Predicate.isString(value["id"]) ? value["id"] : id,
        revision: value.revision,
      })),
      Effect.orElseSucceed(() => null),
    );
  }
  return yield* store
    .list({ collection: "priceListItems", workspaceId, query: {}, policy: "networkFirst" })
    .pipe(
      Effect.map(({ value }) => {
        const found = Arr.findFirst(
          value,
          (item) => Predicate.isString(item["id"]) && item["id"] === id,
        );
        return Option.match(found, {
          onNone: () => null,
          onSome: (item) => ({ id, revision: item.revision }),
        });
      }),
      Effect.orElseSucceed(() => null),
    );
});

const recordAggregate = (collection: PendingCollection, id: string): string =>
  collection === "expenses"
    ? aggregateKey.expense({ _tag: "Server", id })
    : aggregateKey.item({ _tag: "Server", id });

// A save can race the React subscription. Check the outbox first; if the queued intent already
// drained, adopt its confirmed revision from the cache under the permanent UUIDv7 record id.
export const resolveEditorTarget = Effect.fn("Editor.resolveTarget")(function* (
  store: LocalStoreService,
  workspaceId: WorkspaceId,
  collection: PendingCollection,
  target: EditorTarget,
) {
  const intentId = target.queuedIntentId;
  if (intentId === undefined) return target;
  const rows = yield* workspaceOutbox({ store, workspaceId });
  if (Arr.some(rows, (row) => row.id === intentId)) return target;
  if (Predicate.isString(target.id)) {
    const aggregate = recordAggregate(collection, target.id);
    if (Arr.some(rows, (row) => row.aggregate === aggregate)) return target;
    const confirmed = yield* readCachedConfirmation(store, workspaceId, collection, target.id);
    if (confirmed !== null) return confirmed;
  }
  return yield* Effect.fail(UiError.pendingSync);
});

export function usePendingCompletion({
  workspaceId,
  collection,
  recordId,
  intentId,
  ready,
  records,
  autosave,
  accept,
}: {
  readonly workspaceId: WorkspaceId;
  readonly collection: PendingCollection;
  readonly recordId: RecordRef<string> | null | undefined;
  readonly intentId: string | undefined;
  readonly ready: boolean;
  readonly records: readonly PendingRecord[];
  readonly autosave: UseAutosaveResult;
  readonly accept: (id: string, value: Confirmation) => void;
}) {
  const api = useApi();
  const publish = useEffectEvent((id: string, value: Confirmation) => {
    if (id !== intentId || autosave.state.status._tag === "Saving") return;
    accept(id, value);
    const status = autosave.state.status;
    if (status._tag === "WaitingToSync" && status.reason === "Queued") autosave.markReloaded();
  });
  const canonicalId = Predicate.isString(recordId) ? recordId : undefined;
  useEffect(() => {
    if (
      !ready ||
      intentId === undefined ||
      canonicalId === undefined ||
      Arr.some(records, ({ latest }) => latest.id === intentId)
    )
      return;
    return runFeatureCallback({
      effect: Effect.promise(() =>
        api.store((store) =>
          readDrainedConfirmation(store, workspaceId, collection, canonicalId, intentId),
        ),
      ),
      onExit: (exit) => {
        if (Exit.isFailure(exit)) return;
        const result = exit.value;
        if (result._tag === "Ok" && result.value !== null) publish(intentId, result.value);
      },
    });
  }, [api, workspaceId, collection, canonicalId, ready, records, intentId]);
}

const readDrainedConfirmation = Effect.fnUntraced(function* (
  store: LocalStoreService,
  workspaceId: WorkspaceId,
  collection: PendingCollection,
  id: string,
  intentId: string,
) {
  const rows = yield* workspaceOutbox({ store, workspaceId });
  if (Arr.some(rows, (row) => row.id === intentId)) return null;
  return yield* readCachedConfirmation(store, workspaceId, collection, id);
});
