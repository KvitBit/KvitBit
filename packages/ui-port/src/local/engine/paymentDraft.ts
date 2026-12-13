import { type DocumentId, PaymentMethod, type WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { UiError } from "../../api/errors";
import { CachePlanner } from "../cache";
import type { StorageScope } from "../schema";
import { type Engine, EngineContext } from "./context";
import { Sync } from "./sync";

// Never serialize a request, even one whose static type omits notes and headers.
const fields = Schema.Struct({
  amount: Schema.String.check(Schema.isPattern(/^[\d ,.\u00a0\u202f]{0,40}$/)),
  paidOn: Schema.String.check(Schema.isPattern(/^[\d-]{0,10}$/)),
  method: PaymentMethod,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type PaymentDraft = typeof fields.Type;
export type PaymentDraftRequest = {
  readonly workspaceId: WorkspaceId;
  readonly documentId: DocumentId;
} & (
  | { readonly action: "save"; readonly draft: PaymentDraft }
  | { readonly action: "read" | "clear" }
);

const decode = Schema.decodeUnknownOption(fields);
const access = Effect.fn("LocalEngine.accessPaymentDraft")(function* (
  engine: Engine,
  scope: StorageScope,
  request: PaymentDraftRequest,
) {
  if (!(yield* EngineContext.mayCache(engine, scope))) return null;
  const storage = yield* EngineContext.cacheStorage(engine, scope);
  const key = request.documentId;
  const previous = yield* storage.readRecord("paymentDraft", key);
  if (request.action === "read")
    return previous.pipe(
      Option.flatMap((row) => (row.stale ? Option.none() : decode(row.body))),
      Option.getOrNull,
    );
  const body = request.action === "save" ? Option.getOrNull(decode(request.draft)) : null;
  if (request.action === "save" && body === null) return yield* Effect.fail(UiError.unexpected());
  const revision = Option.match(previous, { onNone: () => 1, onSome: (row) => row.revision + 1 });
  const now = yield* engine.clock.now;
  yield* storage.commitCache(CachePlanner.planRecord("paymentDraft", key, revision, body, now));
  const saved = yield* storage.readRecord("paymentDraft", key);
  if (!Option.exists(saved, (row) => row.revision === revision && !row.stale))
    return yield* Effect.fail(UiError.unexpected());
  return body;
});

export const paymentDraft = Effect.fn("LocalEngine.paymentDraft")(function* (
  engine: Engine,
  request: PaymentDraftRequest,
) {
  // A screen may mount while its runner is still activating. A temporary pause
  // must not look like a missing draft and replace the saved amount with the full balance.
  yield* EngineContext.settled(engine);
  const scope = yield* EngineContext.workspaceScope(engine, request.workspaceId);
  if (Option.isNone(scope) || !engine.coordination.locksAvailable) return null;
  const sent = yield* Sync.dispatch(engine, scope.value);
  const result = yield* EngineContext.withAdmission(
    engine,
    [scope.value],
    access(engine, scope.value, request).pipe(Effect.mapError(() => UiError.unexpected())),
  );
  if (
    !(
      (yield* Sync.stillCurrent(engine, sent)) &&
      (yield* EngineContext.mayCache(engine, scope.value))
    )
  )
    return null;
  return result;
});
