import { WorkspaceId } from "@kvitbit/domain/contract";
import { type Intent, LocalStore } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { apiCommand } from "../../app/commands";
import { pendingEdit } from "../../app/pending";

export const PendingRecord = Schema.Struct({
  id: Schema.String,
  revision: Schema.NullOr(Schema.Int),
  payload: Schema.Json,
  attention: Schema.Boolean,
  intentIds: Schema.Array(Schema.String),
});
export type PendingRecord = typeof PendingRecord.Type;

// The head owns the revision. Each editor writes a complete form, so the last
// payload is the draft to reopen, even when its target is still a create.
const drafts = (rows: readonly Intent[], group: "priceList" | "expenses") => {
  const result = new Map<string, PendingRecord>();
  for (const row of Arr.sort(
    rows,
    Order.mapInput(Order.Number, (intent: Intent) => intent.seq),
  )) {
    if (!Str.startsWith(row.kind, `${group}.`)) continue;
    const previous = result.get(row.aggregate);
    result.set(row.aggregate, {
      id: row.target?._tag === "Server" ? row.target.id : (row.target?.intentId ?? row.id),
      revision: previous === undefined ? row.expectedRevision : previous.revision,
      payload: row.payload,
      attention: previous?.attention === true || pendingEdit(row).attention,
      intentIds: [...(previous?.intentIds ?? []), row.id],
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
  group: "priceList" | "expenses";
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
          store.outbox(scope).pipe(
            Effect.map((rows) => drafts(rows, group)),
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

// A cache refresh could include another user's change. Only advance If-Match
// from this editor's own writes, newest first in case a chain partially drained.
const replayed = Effect.fn("Records.replayed")(function* (
  workspaceId: WorkspaceId,
  editor: RecordEditor,
) {
  const store = yield* LocalStore;
  const scope = { _tag: "Workspace" as const, workspaceId };
  for (const intentId of Arr.reverse(editor.autosave.sessionIntents)) {
    const confirmed = yield* store.confirmation(scope, intentId);
    if (confirmed === null) continue;
    if (
      editor.revision !== null &&
      (editor.id !== confirmed.id || editor.revision >= confirmed.revision)
    )
      return null;
    return { ...confirmed, intentId, editorKey: editor.idempotencyKey };
  }
  return null;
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

// A blur can beat the outbox notification or its confirmation lookup.
export const recordRef = ({
  workspaceId,
  editor,
  id,
}: {
  workspaceId: WorkspaceId;
  editor: RecordEditor;
  id: string;
}) =>
  replayed(workspaceId, editor).pipe(
    Effect.map((confirmed) => ({
      id: confirmed?.id ?? (editor.revision === null ? { pendingIntentId: id } : id),
      revision: confirmed?.revision ?? editor.revision,
      resolvedCreateId: confirmed !== null && editor.revision === null ? id : undefined,
    })),
  );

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
  editor,
  pending,
}: {
  message: Schema.Codec<M, unknown, never, never>;
  reply: (value: { replay: typeof Replay.Type | null }) => M;
  wsId: string;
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
      replayed(WorkspaceId.make(wsId), editor).pipe(Effect.map((replay) => reply({ replay }))),
    ),
  ];
};
