import { PageQueryFields, ReportGroupBy } from "@kvitbit/api-contract";
import {
  BankAccountId,
  ContactId,
  DocumentId,
  ExpenseId,
  IsoDate,
  ReportKind,
  TemplateId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { toUiError } from "../../api/errors";
import { stringifyJson } from "../../json";
import { emptyPlan } from "../cache";
import type { OnlineCall } from "../online";
import { type ViewCodec as Codec, policyFor } from "../policy";
import type { ScopeStorage } from "../ports";
import type { Checkpoint, SavedView } from "../schema";
import { type Engine, EngineContext } from "./context";
import { type Dispatch, Sync } from "./sync";
import { Tracking } from "./tracking";

const times = new WeakMap<object, number>();

/** When this offline reply was received from the server. Live replies have no marker. */
export const snapshotTime = <A>(value: A): number | undefined =>
  Predicate.isObjectOrArray(value) ? times.get(value) : undefined;

// Enumerate every key dimension. New filters require an explicit choice before they can
// share a snapshot. Ignore headers and reject extra parameters, including credentials.
const requestKey = Schema.decodeUnknownOption(
  Schema.Struct({
    params: Schema.Struct({
      workspaceId: WorkspaceId,
      bankAccountId: Schema.optional(BankAccountId),
      bookId: Schema.optional(Schema.String),
      templateId: Schema.optional(TemplateId),
      documentId: Schema.optional(DocumentId),
      expenseId: Schema.optional(ExpenseId),
      report: Schema.optional(ReportKind),
    }),
    query: Schema.optional(
      Schema.Struct({
        ...PageQueryFields,
        from: Schema.optional(IsoDate),
        to: Schema.optional(IsoDate),
        groupBy: Schema.optional(ReportGroupBy),
        contactId: Schema.optional(ContactId),
      }),
    ),
  }),
  { onExcessProperty: "error" },
);

const identify = ({ group, endpoint, method, request }: OnlineCall) => {
  if (method !== "GET" || !Predicate.isObject(request) || request["responseMode"] !== undefined)
    return null;
  const policy = policyFor({ group, endpoint });
  if (policy === undefined || !("view" in policy)) return null;
  const dimensions = requestKey({ params: request["params"], query: request["query"] });
  if (Option.isNone(dimensions)) return null;
  const { params, query } = dimensions.value;
  return {
    key: stringifyJson([group, endpoint, params, query]),
    workspaceId: params.workspaceId,
    schema: policy.view,
  };
};

interface Anchor {
  readonly sent: Dispatch;
  readonly storage: ScopeStorage;
  readonly cursor: string;
  readonly tag: string;
}

const anchor = Effect.fn("LocalEngine.viewAnchor")(
  function* (engine: Engine, sent: Dispatch, id: string, key: string) {
    if (!(yield* EngineContext.mayCache(engine, sent.scope))) return null;
    yield* Tracking.track(engine, id);
    if (!(yield* Tracking.snapshotsAllowed(engine, sent.scope))) return null;
    const storage = yield* EngineContext.cacheStorage(engine, sent.scope);
    let current = yield* storage.readCheckpoint;
    if (Option.isNone(current)) {
      yield* Sync.pull(engine, id);
      current = yield* storage.readCheckpoint;
    }
    if (Option.isNone(current) || current.value.viewTag === undefined) return null;
    const saved = yield* storage.readView(key);
    return {
      sent,
      storage,
      cursor: current.value.cursor,
      tag: current.value.viewTag,
      warm: Option.isSome(saved),
    };
  },
  (effect) => Effect.orElseSucceed(effect, () => null),
);

const commit = Effect.fn("LocalEngine.commitView")(
  function* (engine: Engine, at: Anchor, value: SavedView | null) {
    if (value !== null && !(yield* Sync.stillCurrent(engine, at.sent))) return;
    const saved = yield* Effect.result(
      at.storage.commitCache({
        ...emptyPlan,
        view: { cursor: at.cursor, tag: at.tag, value },
      }),
    );
    if (saved._tag === "Success") return;
    const { scope } = at.sent;
    if (scope._tag !== "Workspace") return;
    const reason = saved.failure._tag === "StorageQuota" ? "quota" : "interrupted";
    // A failed warm-up must leave collections intact. A failed permission
    // redaction cannot leave the old saved view available offline.
    if (value === null) return yield* Sync.evictSnapshots(engine, at.sent, at.storage, reason);
    if (yield* Sync.stillCurrent(engine, at.sent))
      yield* EngineContext.report(engine, scope.workspaceId, reason);
  },
  (effect) => Effect.ignore(effect),
);

const save = Effect.fn("LocalEngine.saveView")(
  function* <A>(engine: Engine, at: Anchor, key: string, schema: Codec, reply: A) {
    const encoded = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(reply);
    const body = yield* Schema.decodeEffect(Schema.Json)(encoded);
    const savedAt = yield* engine.clock.now;
    yield* commit(engine, at, { key, savedAt, body });
  },
  (effect) => Effect.ignore(effect),
);

const matchesAnchor = (checkpoint: Option.Option<Checkpoint>, at: Anchor) =>
  Option.exists(checkpoint, (cp) => cp.cursor === at.cursor && cp.viewTag === at.tag);

const restore = Effect.fn("LocalEngine.restoreView")(
  function* (engine: Engine, at: Anchor, key: string, schema: Codec) {
    const before = yield* at.storage.readCheckpoint;
    if (!matchesAnchor(before, at)) return null;
    const row = yield* at.storage.readView(key);
    if (Option.isNone(row)) return null;
    const after = yield* at.storage.readCheckpoint;
    if (!matchesAnchor(after, at)) return null;
    const reply = yield* Schema.decodeEffect(Schema.toCodecJson(schema))(row.value.body);
    if (!(Predicate.isObjectOrArray(reply) && (yield* Sync.stillCurrent(engine, at.sent))))
      return null;
    if (!(yield* EngineContext.mayCache(engine, at.sent.scope))) return null;
    if (!(yield* Tracking.snapshotsAllowed(engine, at.sent.scope))) return null;
    times.set(reply, row.value.savedAt);
    if (Arr.isArray(reply)) {
      for (const record of reply) {
        if (Predicate.isObject(record)) times.set(record, row.value.savedAt);
      }
    }
    return reply;
  },
  (effect) => Effect.orElseSucceed(effect, () => null),
);

const recover = Effect.fn("LocalEngine.recoverView")(function* <E>(
  engine: Engine,
  sent: Dispatch,
  at: Anchor | null,
  spec: NonNullable<ReturnType<typeof identify>>,
  error: E,
) {
  const failure = toUiError(error);
  yield* engine.activation.withPermits(1)(Sync.invalidateAccess(engine, sent, failure));
  if (at === null) return yield* Effect.fail(error);
  if (failure._tag === "Forbidden" || failure._tag === "NotFound") yield* commit(engine, at, null);
  if (failure._tag !== "Offline" && failure._tag !== "Timeout") return yield* Effect.fail(error);
  const reply = yield* restore(engine, at, spec.key, spec.schema);
  return reply ?? (yield* Effect.fail(error));
});

export const readView =
  (engine: Engine) =>
  <A, E>(
    call: OnlineCall,
    remote: Effect.Effect<A, E>,
  ): Effect.Effect<unknown, E | Cause.TimeoutError> =>
    Effect.gen(function* () {
      const spec = identify(call);
      if (spec === null) return yield* remote;
      const owner = yield* EngineContext.requestScope(engine, spec.workspaceId);
      if (Option.isNone(owner)) return yield* remote;
      const sent = yield* Sync.dispatch(engine, owner.value);
      const at = yield* anchor(engine, sent, spec.workspaceId, spec.key);
      // A mobile operation can contain multiple sequential reads inside a 20s deadline.
      // Give each warmed request its own deadline so recovery can still read storage.
      const response: Effect.Effect<unknown, E | Cause.TimeoutError> =
        at?.warm === true ? Effect.timeout(remote, "5 seconds") : remote;
      return yield* response.pipe(
        Effect.tap((value) =>
          at === null ? Effect.void : save(engine, at, spec.key, spec.schema, value),
        ),
        Effect.catch((error) => recover(engine, sent, at, spec, error)),
      );
    });
