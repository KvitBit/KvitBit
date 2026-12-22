import { roleCan } from "@kvitbit/core/contract";
import { ContactView, DocumentView, Forbidden, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import { toUiError, UiError } from "../api/errors";
import { editBase } from "./editBase";
import { choose, compareEdit, EditReview, validEdit } from "./editComparison";
import { OutboxReducer } from "./outbox";
import type { Intent } from "./schema";
import type { LocalStoreService } from "./store";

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
  store: LocalStoreService,
  workspaceId: WorkspaceId,
  kind: EditReview["kind"],
) {
  const memberships = yield* store
    .online((client) => client.myWorkspaces.listMine())
    .pipe(Effect.mapError(toUiError));
  const action = kind === "contacts.update" ? "contact.write" : "document.edit";
  const allowed = Arr.some(
    memberships,
    (ws) => ws.id === workspaceId && !ws.closed && roleCan(ws.role, action),
  );
  if (!allowed) return yield* Forbidden.make({ action });
});

export const UnavailableEdit = Schema.Struct({
  intentId: Schema.String,
  requestKey: Schema.String,
  workspaceId: WorkspaceId,
  userId: Schema.String,
  kind: EditReview.fields.kind,
  id: Schema.String,
  reason: Schema.Literals([
    "error.notFound",
    "error.review.archived",
    "error.review.issued",
    "error.conflict.document_locked",
  ]),
});
export type UnavailableEdit = typeof UnavailableEdit.Type;

const lifecycle = (value: ContactView | DocumentView) => {
  if (!Schema.is(DocumentView)(value))
    return value["archived"] === true ? "error.review.archived" : null;
  if (value.locked) return "error.conflict.document_locked";
  return value.status === "draft" ? null : "error.review.issued";
};

const sameDecision = (current: Intent | null, head: Intent): current is Intent =>
  current !== null && current.id === head.id && current.requestKey === head.requestKey;

const sameScope = (row: Intent, workspaceId: WorkspaceId, userId: string) =>
  row.scope._tag === "Workspace" &&
  row.scope.workspaceId === workspaceId &&
  row.scope.userId === userId;

const fetchLatest = Effect.fn("EditConflicts.fetchLatest")(function* (
  store: LocalStoreService,
  workspaceId: WorkspaceId,
  kind: EditReview["kind"],
  id: string,
) {
  const collection = kind === "contacts.update" ? "contacts" : "documents";
  return yield* store
    .get({
      collection,
      workspaceId,
      id,
      policy: "serverOnly",
    })
    .pipe(Effect.result);
});

const inspect = Effect.fn("EditConflicts.inspect")(function* (
  store: LocalStoreService,
  workspaceId: WorkspaceId,
  kind: EditReview["kind"],
  id: string,
) {
  const rows = yield* store.outbox({ _tag: "Workspace", workspaceId });
  const head = staleHead(rows, kind, id);
  if (head === null) return null;
  yield* authorize(store, workspaceId, kind);
  const unavailable = (reason: UnavailableEdit["reason"], error: UiError) => ({
    unavailable: {
      reason,
      workspaceId,
      kind,
      id,
      userId: head.scope.userId,
      intentId: head.id,
      requestKey: head.requestKey,
    },
    error,
  });
  const result = yield* fetchLatest(store, workspaceId, kind, id);
  if (result._tag === "Failure") {
    if (result.failure._tag === "NotFound") return unavailable("error.notFound", result.failure);
    return yield* Effect.fail(result.failure);
  }
  const { value, pending } = result.success;
  const current = staleHead(pending, kind, id);
  if (!sameDecision(current, head)) return null;
  if (!sameScope(current, workspaceId, head.scope.userId) || value.id !== id)
    return yield* Effect.fail(UiError.pendingSync);
  const blocked = lifecycle(value);
  if (blocked !== null) return unavailable(blocked, UiError.pendingSync);
  const review = compareEdit(current, workspaceId, value);
  if (review === null) return yield* Effect.fail(UiError.pendingSync);
  return { review, value };
});

const read = Effect.fn("EditConflicts.read")(function* (
  store: LocalStoreService,
  workspaceId: WorkspaceId,
  kind: EditReview["kind"],
  id: string,
) {
  const found = yield* inspect(store, workspaceId, kind, id);
  if (found !== null && "unavailable" in found) return yield* Effect.fail(found.error);
  return found?.review ?? null;
});

const forEditor = Effect.fn("EditConflicts.forEditor")(function* (
  store: LocalStoreService,
  workspaceId: WorkspaceId,
  kind: EditReview["kind"],
  id: string,
) {
  const found = yield* inspect(store, workspaceId, kind, id);
  if (found !== null && "unavailable" in found)
    return { review: null, unavailable: found.unavailable };
  return { review: found?.review ?? null, unavailable: null };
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
  store: LocalStoreService,
  review: EditReview,
  payload: Schema.Json,
) {
  const { workspaceId, userId, kind, id, revision, requestKey, intentId } = review;
  if (!validEdit(kind, payload)) return yield* Effect.fail(UiError.pendingSync);
  const latest = yield* inspect(store, workspaceId, kind, id);
  if (latest !== null && "unavailable" in latest) return yield* Effect.fail(latest.error);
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
    Effect.catch((error) =>
      Effect.logWarning("Edit conflict's latest value did not encode", error).pipe(
        Effect.andThen(Effect.fail(UiError.pendingSync)),
      ),
    ),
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

export const EditConflicts = { read, forEditor, choose, submit } as const;
