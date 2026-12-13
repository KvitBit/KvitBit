import { ContactView, DocumentView, Forbidden, type WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { toUiError, UiError } from "../api/errors";
import { editBase } from "./editBase";
import { choose, compareEdit, type EditReview, validEdit } from "./editComparison";
import { OutboxReducer } from "./outbox";
import type { Intent } from "./schema";
import type { LocalStoreShape } from "./store";

const staleHead = (rows: readonly Intent[], kind: EditReview["kind"], id: string) =>
  Option.getOrNull(
    Arr.findFirst(
      OutboxReducer.heads(rows),
      (row) =>
        row.kind === kind &&
        row.state._tag === "Stale" &&
        row.target?._tag === "Server" &&
        row.target.id === id,
    ),
  );

// An accountant can still read a record after losing write access.
const authorize = Effect.fn("EditConflicts.authorize")(function* (
  store: LocalStoreShape,
  workspaceId: WorkspaceId,
  kind: EditReview["kind"],
) {
  const memberships = yield* store
    .online((client) => client.myWorkspaces.listMine())
    .pipe(Effect.mapError(toUiError));
  const allowed = Arr.some(
    memberships,
    (ws) => ws.id === workspaceId && !ws.closed && ws.role !== "accountant",
  );
  if (!allowed)
    return yield* Forbidden.make({
      action: kind === "contacts.update" ? "contact.write" : "document.edit",
    });
});

const inspect = Effect.fn("EditConflicts.inspect")(function* (
  store: LocalStoreShape,
  workspaceId: WorkspaceId,
  kind: EditReview["kind"],
  id: string,
) {
  const rows = yield* store.outbox({ _tag: "Workspace", workspaceId });
  const head = staleHead(rows, kind, id);
  if (head === null) return null;
  yield* authorize(store, workspaceId, kind);
  const collection = kind === "contacts.update" ? "contacts" : "documents";
  const { value, pending } = yield* store.get({
    collection,
    workspaceId,
    id,
    policy: "serverOnly",
  });
  const current = staleHead(pending, kind, id);
  if (current === null || current.id !== head.id || current.requestKey !== head.requestKey)
    return null;
  if (
    current.scope._tag !== "Workspace" ||
    current.scope.workspaceId !== workspaceId ||
    current.scope.userId !== head.scope.userId ||
    value.id !== id
  )
    return yield* Effect.fail(UiError.pendingSync);
  const review = compareEdit(current, workspaceId, value);
  if (review === null) return yield* Effect.fail(UiError.pendingSync);
  return { review, value };
});

const read = Effect.fn("EditConflicts.read")(function* (
  store: LocalStoreShape,
  workspaceId: WorkspaceId,
  kind: EditReview["kind"],
  id: string,
) {
  const found = yield* inspect(store, workspaceId, kind, id);
  return found?.review ?? null;
});

const fields = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json));

// Views contain resolved defaults. Sending them back unchanged would turn inherited
// values into explicit overrides. A changed defaults object remains a full replacement.
const diff = (payload: Schema.Json, current: Schema.Json) => {
  const proposed = fields(payload);
  const latest = fields(current);
  if (Option.isNone(proposed) || Option.isNone(latest)) return null;
  return Rec.filter(proposed.value, (value, key) => !Equal.equals(value, latest.value[key]));
};

const submit = Effect.fn("EditConflicts.submit")(function* (
  store: LocalStoreShape,
  review: EditReview,
  payload: Schema.Json,
) {
  const { workspaceId, userId, kind, id, revision, requestKey, intentId } = review;
  if (!validEdit(kind, payload)) return yield* Effect.fail(UiError.pendingSync);
  const latest = yield* inspect(store, workspaceId, kind, id);
  if (
    latest === null ||
    latest.review.userId !== userId ||
    latest.review.intentId !== intentId ||
    latest.review.requestKey !== requestKey ||
    latest.review.revision !== revision
  )
    return yield* Effect.fail(UiError.pendingSync);
  const patch = diff(payload, latest.review.latest);
  if (patch === null || !validEdit(kind, patch)) return yield* Effect.fail(UiError.pendingSync);
  const schema = kind === "contacts.update" ? ContactView : DocumentView;
  const body = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(latest.value).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json)),
    Effect.mapError(() => UiError.pendingSync),
  );
  yield* store.resolve({ _tag: "Workspace", workspaceId }, intentId, revision, {
    scope: { _tag: "Workspace", workspaceId, userId },
    kind,
    id,
    previousKey: requestKey,
    payload: patch,
    base: editBase(kind)(body),
  });
});

export const EditConflicts = { read, choose, submit } as const;
