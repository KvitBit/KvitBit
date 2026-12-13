import { entityTag, PreconditionFailed } from "@kvitbit/api-contract";
import { DocumentId, ExpenseId, NotFound, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { toUiError, UiError } from "../../api/errors";
import { isReadOnly, type OnlineCall, type OnlineClient, touchedAggregates } from "../online";
import type { Engine } from "./context";
import { Intents } from "./intents";
import { Sync } from "./sync";
import { Tracking } from "./tracking";

const groups = new Set(["documents", "payments", "workspace", "team", "taxProfile"]);
const dependencies = Schema.decodeUnknownOption(
  Schema.Struct({
    contact: Schema.Unknown,
    related: Schema.Array(Schema.Struct({ id: Schema.String })),
  }),
);

const field = (value: OnlineCall["request"], key: string): OnlineCall["request"] =>
  Predicate.isReadonlyObject(value) ? value[key] : undefined;

const removal = Schema.decodeUnknownOption(
  Schema.Struct({
    params: Schema.Struct({ workspaceId: WorkspaceId, paymentId: Schema.String }),
    parent: Schema.Union([
      Schema.Struct({ documentId: DocumentId }),
      Schema.Struct({ expenseId: ExpenseId }),
    ]),
  }),
);

// Read directly from the server. A cached list can still contain a removed
// payment, and a payment id alone does not establish which dependencies to guard.
const removalDocument = Effect.fn("LocalEngine.removalDocument")(function* (
  client: OnlineClient,
  call: OnlineCall,
) {
  const request = removal(call.request);
  if (Option.isNone(request)) return yield* Effect.fail(UiError.unexpected());
  const {
    params: { workspaceId, paymentId },
    parent,
  } = request.value;
  const payments = yield* (
    "documentId" in parent
      ? client.payments.listForDocument({ params: { workspaceId, documentId: parent.documentId } })
      : client.payments.listForExpense({ params: { workspaceId, expenseId: parent.expenseId } })
  ).pipe(Effect.mapError(toUiError));
  if (!Arr.some(payments, (payment) => field(payment, "id") === paymentId))
    return yield* NotFound.make({ entity: "Payment", id: paymentId });
  return "documentId" in parent ? parent.documentId : null;
});

const documentOf = (call: OnlineCall) => {
  const id =
    call.group === "payments"
      ? field(field(field(call.request, "payload"), "target"), "document")
      : field(field(call.request, "params"), "documentId");
  return Predicate.isString(id) ? id : null;
};

const refresh = Effect.fn("LocalEngine.refreshConfirmation")(function* (
  engine: Engine,
  call: OnlineCall,
  workspaceId: string,
) {
  // Read membership directly, never through an offline snapshot. The mutation still
  // authorizes its own action under the current role on the server.
  const client = engine.remote.online((read) => Intents.guard(engine, read));
  const memberships = yield* client.myWorkspaces.listMine().pipe(Effect.mapError(toUiError));
  if (!Arr.some(memberships, (workspace) => workspace.id === workspaceId))
    return yield* NotFound.make({ entity: "Workspace", id: workspaceId });
  const id =
    call.group === "payments" && call.endpoint === "remove"
      ? yield* removalDocument(client, call)
      : documentOf(call);
  if (id === null) return call;
  const current = yield* engine.remote.get(workspaceId, "documents", id);
  if (current._tag === "Gone") return yield* Effect.fail(current.error);
  // A lost response can mean this very key advanced the revision. The server
  // checks for a replay before comparing the revision under the row lock.
  const headers = field(call.request, "headers");
  const expected = field(headers, "if-match");
  if (
    field(headers, "idempotency-key") === undefined &&
    expected !== undefined &&
    expected !== entityTag(current.revision)
  )
    return yield* PreconditionFailed.make({ currentRevision: current.revision });
  const linked = dependencies(current.body);
  if (Option.isNone(linked)) return yield* Effect.fail(UiError.unexpected());
  const related = Arr.map(linked.value.related, (row) => ({ documentId: row.id }));
  return { ...call, request: { original: call.request, contact: linked.value.contact, related } };
});

export const guardConfirmation = Effect.fn("LocalEngine.guardConfirmation")(function* (
  engine: Engine,
  call: OnlineCall,
) {
  yield* Intents.guard(engine, call);
  if (isReadOnly(call) || !groups.has(call.group)) return;
  const { workspaceId } = touchedAggregates(call);
  const user = yield* Ref.get(engine.user);
  if (workspaceId === null || Option.isNone(user)) return yield* UiError.signedOut;
  const scope = { _tag: "Workspace", workspaceId, userId: user.value } as const;
  const sent = yield* Sync.dispatch(engine, scope);
  const checked = yield* refresh(engine, call, workspaceId).pipe(
    Effect.tapError((error) =>
      engine.activation.withPermits(1)(Sync.invalidateAccess(engine, sent, error)),
    ),
  );
  yield* Intents.guard(engine, checked);
  if (
    !(yield* Sync.stillCurrent(engine, sent)) ||
    (yield* Tracking.access(engine, scope)) === "denied"
  )
    return yield* UiError.signedOut;
});
