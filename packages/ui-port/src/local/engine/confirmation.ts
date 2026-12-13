import { entityTag, PreconditionFailed } from "@kvitbit/api-contract";
import { NotFound } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import { toUiError, UiError } from "../../api/errors";
import { isReadOnly, type OnlineCall, touchedAggregates } from "../online";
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

const documentOf = (call: OnlineCall) => {
  const id =
    call.group === "payments"
      ? field(
          field(
            call.endpoint === "remove" ? call.request : field(call.request, "payload"),
            "target",
          ),
          "document",
        )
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
  if (
    call.group === "payments" &&
    call.endpoint === "remove" &&
    field(call.request, "target") === undefined
  )
    return yield* Effect.fail(UiError.unexpected());
  const id = documentOf(call);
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
