import { ExpenseId, WorkspaceId } from "@kvitbit/domain/contract";
import {
  aggregateKey,
  type Intent,
  LocalStore,
  type LocalStoreService,
  type RecordRef,
  recordIdOf,
  recordSyncState,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { apiCommand } from "../../app/commands";
import { pendingEdit, pendingIntents } from "../../app/pending";

export type RecordGroup = "priceList" | "expenses";

export const PendingRecord = Schema.Struct({
  id: Schema.String,
  revision: Schema.NullOr(Schema.Int),
  payload: Schema.Json,
  attention: Schema.Boolean,
  intentIds: Schema.Array(Schema.String),
  /** Exact phase of the record's intents (ADR-0018): drives the row's reserved sync glyph. */
  sync: Schema.Literals(["sending", "deferred", "attention"]),
});
export type PendingRecord = typeof PendingRecord.Type;

/** One identity-stable list row: a confirmed record, its pending overlay, or a pending create. */
export interface OverlaidRow<R> {
  readonly id: string;
  readonly record: R | null;
  readonly pending: PendingRecord | null;
}

/**
 * The page-model counterpart of `overlayRecords` (ADR-0018 L2): a pending edit decorates its
 * confirmed row in place, and a pending create is a row keyed by its permanent UUIDv7 id, so a
 * record keeps one row and one key from optimistic create through confirmation.
 */
const overlayRowsImpl = <R extends { readonly id: string }>(
  records: ReadonlyArray<R>,
  pending: ReadonlyArray<PendingRecord>,
): ReadonlyArray<OverlaidRow<R>> => {
  const byId = new Map(Arr.map(pending, (row) => [row.id, row] as const));
  const confirmed = new Set(Arr.map(records, (record) => record.id));
  return [
    ...Arr.map(
      Arr.filter(pending, (row) => !confirmed.has(row.id)),
      (row): OverlaidRow<R> => ({ id: row.id, record: null, pending: row }),
    ),
    ...Arr.map(records, (record) => ({
      id: record.id,
      record,
      pending: byId.get(record.id) ?? null,
    })),
  ];
};

export const overlayRows: {
  (
    pending: ReadonlyArray<PendingRecord>,
  ): <R extends { readonly id: string }>(
    records: ReadonlyArray<R>,
  ) => ReadonlyArray<OverlaidRow<R>>;
  <R extends { readonly id: string }>(
    records: ReadonlyArray<R>,
    pending: ReadonlyArray<PendingRecord>,
  ): ReadonlyArray<OverlaidRow<R>>;
} = Fn.dual(2, overlayRowsImpl);

// The head owns the revision. Each editor writes a complete form, so the last
// payload is the draft to reopen, even when its target is still a create.
const drafts = (rows: readonly Intent[], group: RecordGroup, awaited: ReadonlySet<string>) => {
  const result = new Map<string, PendingRecord>();
  const intents = new Map<string, Intent[]>();
  for (const row of Arr.sort(
    rows,
    Order.mapInput(Order.Number, (intent: Intent) => intent.seq),
  )) {
    if (!Str.startsWith(row.kind, `${group}.`)) continue;
    const previous = result.get(row.aggregate);
    const own = [...(intents.get(row.aggregate) ?? []), row];
    intents.set(row.aggregate, own);
    const sync = recordSyncState(own, awaited);
    const id =
      recordIdOf(row) ??
      (row.target?._tag === "Server" ? row.target.id : (row.target?.intentId ?? row.id));
    result.set(row.aggregate, {
      id,
      revision: previous === undefined ? row.expectedRevision : previous.revision,
      payload: row.payload,
      attention: previous?.attention === true || pendingEdit(row).attention,
      intentIds: [...(previous?.intentIds ?? []), row.id],
      sync: sync === "synced" ? "sending" : sync,
    });
  }
  return [...result.values()];
};

// Read independently of the cache so a first offline create is visible even
// when this device has never loaded a list page.
export const pendingRecords = ({
  workspaceId,
  group,
}: {
  workspaceId: string;
  group: RecordGroup;
}) =>
  LocalStore.pipe(
    Effect.map((store) => {
      const scope = { _tag: "Workspace" as const, workspaceId: WorkspaceId.make(workspaceId) };
      const changes = Stream.filter(
        store.changes,
        (change) =>
          change._tag === "Outbox" &&
          change.scope._tag === "Workspace" &&
          change.scope.workspaceId === workspaceId,
      );
      return Stream.concat(Stream.make(undefined), changes).pipe(
        Stream.mapEffect(() =>
          Effect.zip(pendingIntents(scope), store.awaited).pipe(
            Effect.map(([rows, awaited]) => drafts(rows, group, awaited)),
            Effect.orElseSucceed(() => []),
          ),
        ),
      );
    }),
    Stream.unwrap,
  );

interface RecordEditor {
  readonly id: string | null;
  readonly revision: number | null;
  readonly idempotencyKey: string;
  readonly autosave: { readonly sessionIntents: readonly string[] };
}

export const Replay = Schema.Struct({
  editorKey: Schema.String,
  intentId: Schema.String,
  id: Schema.String,
  revision: Schema.Int,
});

const readConfirmed = Effect.fnUntraced(function* (
  store: LocalStoreService,
  workspaceId: WorkspaceId,
  group: RecordGroup,
  id: string,
): Effect.fn.Return<{ readonly id: string; readonly revision: number } | null> {
  if (group === "expenses") {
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
    .list({ collection: "priceListItems", workspaceId, query: {}, policy: "cacheFirst" })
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

const recordAggregate = (group: RecordGroup, id: string): string =>
  group === "expenses"
    ? aggregateKey.expense({ _tag: "Server", id })
    : aggregateKey.item({ _tag: "Server", id });

// With client-minted UUIDv7 ids, a drained create or edit is already cached under its
// permanent record id. Only adopt when this editor's own session intent has left the outbox.
const replayed = Effect.fn("Records.replayed")(function* (
  workspaceId: WorkspaceId,
  group: RecordGroup,
  editor: RecordEditor,
) {
  const latestIntent = editor.autosave.sessionIntents.at(-1);
  if (editor.id === null || latestIntent === undefined) return null;
  const store = yield* LocalStore;
  const scope = { _tag: "Workspace" as const, workspaceId };
  const rows = yield* pendingIntents(scope).pipe(Effect.orElseSucceed((): readonly Intent[] => []));
  if (Arr.some(rows, (row) => row.id === latestIntent)) return null;
  const confirmed = yield* readConfirmed(store, workspaceId, group, editor.id);
  if (confirmed === null) return null;
  if (editor.revision !== null && editor.revision >= confirmed.revision) return null;
  return { ...confirmed, intentId: latestIntent, editorKey: editor.idempotencyKey };
});

export const adoptReplay = <E extends RecordEditor>({
  editor,
  replay,
}: {
  editor: E | null;
  replay: typeof Replay.Type | null;
}) => {
  if (editor === null || replay === null || editor.idempotencyKey !== replay.editorKey)
    return editor;
  const index = editor.autosave.sessionIntents.indexOf(replay.intentId);
  if (index < 0 || (editor.revision !== null && editor.revision >= replay.revision)) return editor;
  return {
    ...editor,
    id: replay.id,
    revision: replay.revision,
    autosave: {
      ...editor.autosave,
      sessionIntents: editor.autosave.sessionIntents.slice(index + 1),
    },
  };
};

// A blur can beat the outbox notification or its cache adoption.
export const recordRef = Effect.fn("Records.recordRef")(function* ({
  workspaceId,
  group,
  editor,
  id,
}: {
  workspaceId: WorkspaceId;
  group: RecordGroup;
  editor: RecordEditor;
  id: string;
}): Effect.fn.Return<
  { readonly id: RecordRef<string>; readonly revision: number | null },
  never,
  LocalStore
> {
  const scope = { _tag: "Workspace" as const, workspaceId };
  const rows = yield* pendingIntents(scope).pipe(Effect.orElseSucceed((): readonly Intent[] => []));
  const aggregate = recordAggregate(group, id);
  if (Arr.some(rows, (row) => row.aggregate === aggregate)) {
    return { id, revision: editor.revision };
  }
  if (editor.revision === null && Arr.some(rows, (row) => row.id === id)) {
    return { id: { pendingIntentId: id }, revision: null };
  }
  const confirmed = yield* replayed(workspaceId, group, editor);
  if (confirmed !== null) return { id: confirmed.id, revision: confirmed.revision };
  return {
    id: editor.revision === null ? { pendingIntentId: id } : id,
    revision: editor.revision,
  };
});

export const pendingRows = ({
  pending,
  id,
}: {
  pending: readonly PendingRecord[];
  id: string | null;
}) =>
  Arr.flatMap(pending, (row) =>
    row.id === id
      ? Arr.map(row.intentIds, (intentId) => ({ intentId, attention: row.attention }))
      : [],
  );

export const replayCommands = <M>({
  message,
  reply,
  wsId,
  group,
  editor,
  pending,
}: {
  message: Schema.Codec<M, unknown, never, never>;
  reply: (value: { replay: typeof Replay.Type | null }) => M;
  wsId: string;
  group: RecordGroup;
  editor: RecordEditor;
  pending: readonly PendingRecord[];
}) => {
  const missing = Arr.some(
    editor.autosave.sessionIntents,
    (id) => !Arr.some(pending, (row) => row.intentIds.includes(id)),
  );
  if (!missing) return [];
  return [
    apiCommand(
      message,
      "Records.Replay",
      replayed(WorkspaceId.make(wsId), group, editor).pipe(
        Effect.map((replay) => reply({ replay })),
      ),
    ),
  ];
};
