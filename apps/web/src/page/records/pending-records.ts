import { WorkspaceId } from "@kvitbit/domain/contract";
import { type Intent, LocalStore } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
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

export const recordRef = ({ id, revision }: { id: string; revision: number | null }) =>
  revision === null ? { pendingIntentId: id } : id;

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
