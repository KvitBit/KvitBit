import { pragueDate } from "@kvitbit/domain/engines";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import { isCursorMismatch, UiError } from "../../api/errors";
import { CachePlanner, emptyPlan } from "../cache";
import type { CachePlan, ListReply, ScopeStorage, StorageError } from "../ports";
import { Progress } from "../progress";
import {
  CachedCollection,
  type CollectionProgress,
  type PendingDetail,
  type StorageScope,
} from "../schema";
import type { BackfillStatus } from "../store";
import { type Engine, EngineContext } from "./context";
import { repairDelta } from "./delta";
import { Tracking } from "./tracking";

type Workspace = StorageScope & { readonly _tag: "Workspace" };
type Summary = "documents" | "expenses";

export interface Backfill {
  readonly engine: Engine;
  readonly scope: Workspace;
  readonly storage: ScopeStorage;
  readonly generation: number;
  readonly request: <A>(remote: Effect.Effect<A, UiError>) => Effect.Effect<A, UiError>;
}

const page = Schema.decodeUnknownOption(
  Schema.Struct({ nextCursor: Schema.NullOr(Schema.String) }),
);

const current = Effect.fn("Backfill.current")(function* ({ engine, scope, generation }: Backfill) {
  return (
    generation === (yield* Ref.get(engine.push.sessionGeneration)) &&
    (yield* EngineContext.mayCache(engine, scope))
  );
});

const commit = Effect.fn("Backfill.commit")(function* (
  job: Backfill,
  head: string,
  plan: CachePlan,
  progress: CollectionProgress,
  previous: CollectionProgress | null,
) {
  if (!(yield* current(job))) return yield* UiError.signedOut;
  yield* job.storage.commitCache(
    CachePlanner.readAt(
      {
        ...plan,
        backfill: plan.putLists.length > 0 ? "page" : "batch",
        progressAfter: { collection: progress.collection, previous },
        putProgress: progress,
      },
      head,
    ),
  );
  const after = yield* job.storage.readCheckpoint;
  if (!Option.exists(after, (value) => value.cursor === head))
    return yield* Effect.fail(UiError.offline);
  const saved = yield* job.storage.readProgress(progress.collection);
  if (Option.isNone(saved)) return yield* Effect.fail(UiError.offline);
  // A concurrent edit can invalidate progress without moving the feed head.
  // Retry from the new marker without announcing the rejected page or going offline.
  if (saved.value.stale) return "retry" as const;
  yield* EngineContext.publish(job.engine, {
    _tag: "Cache",
    scope: job.scope,
    collections: [progress.collection],
  });
  return "saved" as const;
});

const details = Effect.fn("Backfill.details")(function* (
  job: Backfill,
  head: string,
  progress: CollectionProgress,
  collection: Summary,
  pending: ReadonlyArray<PendingDetail>,
  cursor: string | null,
) {
  const ids = Arr.take(pending, 8);
  const records = yield* Effect.forEach(
    ids,
    Effect.fn("Backfill.detail")(function* ({ id, revision }: PendingDetail) {
      // A collection invalidation restarts pagination, but previously confirmed
      // details remain usable unless the feed marked that record stale.
      const cached = yield* job.storage.readRecord(collection, id);
      if (Option.exists(cached, (row) => !row.stale && row.revision >= revision))
        return Option.none();
      if (!(yield* current(job))) return yield* UiError.signedOut;
      const reply = yield* job.request(
        job.engine.remote.get(job.scope.workspaceId, collection, id),
      );
      if (reply._tag === "Gone") {
        yield* job.storage.commitCache(
          CachePlanner.readAt(
            { ...CachePlanner.planRemove(collection, id), backfill: "batch" },
            head,
          ),
        );
        return yield* Effect.fail(reply.error);
      }
      if (reply.revision < revision) return yield* Effect.fail(UiError.unexpected());
      return Option.some({
        collection,
        id,
        body: reply.body,
        revision: reply.revision,
        stale: false,
        storedAt: yield* job.engine.clock.now,
      });
    }),
    { concurrency: 2 },
  );
  const rest = Arr.drop(pending, ids.length);
  const result = yield* commit(
    job,
    head,
    { ...emptyPlan, putRecords: Arr.getSomes(records) },
    { ...progress, cursor, pending: rest, delta: null },
    progress,
  );
  return result === "retry" || rest.length > 0 || cursor !== null;
});

const readPage = Effect.fn("Backfill.readPage")(function* (
  job: Backfill,
  head: string,
  collection: CachedCollection,
  cursor: string | null,
  previous: CollectionProgress | null,
) {
  const { engine, scope, storage } = job;
  const query = CachePlanner.defaultQuery(collection, cursor);
  const reply = yield* job
    .request(engine.remote.list(scope.workspaceId, collection, query, null))
    .pipe(
      Effect.tapError((error) =>
        Effect.when(
          invalidatePage(storage, collection, head),
          Effect.succeed(isCursorMismatch(error)),
        ),
      ),
    );
  if (reply._tag !== "Fresh") return yield* Effect.fail(UiError.unexpected());
  const now = yield* engine.clock.now;
  const progress = pageProgress(collection, cursor, reply);
  if (Option.isNone(progress)) return yield* Effect.fail(UiError.unexpected());
  const { pending, next } = progress.value;
  const plan = CachePlanner.planList(collection, CachePlanner.listKey(query), reply, now);
  const result = yield* commit(
    job,
    head,
    plan,
    {
      collection,
      tag: reply.tag,
      validForDate: collection === "documents" ? pragueDate(now) : null,
      cursor: next,
      pending,
      delta: null,
      stale: false,
      storedAt: now,
    },
    previous,
  );
  if (result === "retry") return true;
  if (cursor === null && collection !== "priceListItems")
    yield* warm(job, head, collection, reply.ids.length);
  return pending.length > 0 || next !== null;
});

const pageProgress = (
  collection: CachedCollection,
  cursor: string | null,
  reply: Extract<ListReply, { _tag: "Fresh" }>,
) => {
  const next =
    collection === "priceListItems" ? null : Option.getOrUndefined(decodeCursor(reply.body));
  if (next === undefined || (next !== null && next === cursor)) return Option.none();
  if (reply.ids.length !== reply.revisions.length) return Option.none();
  const pending =
    collection === "documents" || collection === "expenses"
      ? Arr.zipWith(reply.ids, reply.revisions, (id, revision) => ({ id, revision }))
      : [];
  return Option.some({ next, pending });
};

const invalidatePage = (storage: ScopeStorage, collection: CachedCollection, head: string) =>
  storage.commitCache(
    CachePlanner.readAt({ ...emptyPlan, backfill: "batch", staleLists: [collection] }, head),
  );

const decodeCursor = (body: Schema.Json) => Option.map(page(body), (value) => value.nextCursor);

const warm = Effect.fn("Backfill.warm")(function* (
  job: Backfill,
  head: string,
  collection: CachedCollection,
  size: number,
) {
  for (const limit of [25, 50]) {
    if (size <= limit) continue;
    const reply = yield* job.request(
      job.engine.remote.list(job.scope.workspaceId, collection, { limit }, null),
    );
    if (reply._tag !== "Fresh") continue;
    const now = yield* job.engine.clock.now;
    const plan = CachePlanner.planList(collection, CachePlanner.listKey({ limit }), reply, now);
    yield* job.storage.commitCache(CachePlanner.readAt({ ...plan, backfill: "batch" }, head));
  }
});

const advance = Effect.fn("Backfill.advance")(function* (
  job: Backfill,
  head: string,
  collection: CachedCollection,
) {
  if (!(yield* current(job))) return yield* UiError.signedOut;
  const row = yield* job.storage.readProgress(collection);
  const now = yield* job.engine.clock.now;
  if (Option.isNone(row)) return yield* readPage(job, head, collection, null, null);
  if (!CachePlanner.isProgressFresh(row.value, now)) {
    const pages = yield* repairDelta(job.storage, row.value, now);
    if (pages === undefined) return yield* readPage(job, head, collection, null, row.value);
    const next: CollectionProgress = {
      ...row.value,
      validForDate: collection === "documents" ? pragueDate(now) : null,
      cursor: null,
      pending: [],
      delta: null,
      stale: false,
      storedAt: Math.max(now, row.value.storedAt + 1),
    };
    const result = yield* commit(job, head, { ...emptyPlan, putLists: pages }, next, row.value);
    return result === "retry";
  }
  const { pending, cursor } = row.value;
  if (pending.length > 0 && (collection === "documents" || collection === "expenses"))
    return yield* details(job, head, row.value, collection, pending, cursor);
  return cursor === null ? false : yield* readPage(job, head, collection, cursor, row.value);
});

const failure = (error: StorageError | UiError): BackfillStatus => {
  if (error._tag === "StorageQuota") return "quota";
  if (
    error._tag === "Forbidden" ||
    error._tag === "Unauthorized" ||
    (error._tag === "NotFound" && error.entity === "Workspace")
  )
    return "denied";
  return "interrupted";
};

const finished = (row: CollectionProgress, now: number) =>
  CachePlanner.isProgressFresh(row, now) && Progress.isFinished(row);

// Rehydrating an unchanged feed restores the same cursor before any pages.
// Only current, finished markers for every collection establish readiness.
const complete = Effect.fn("Backfill.complete")(function* (
  engine: Engine,
  storage: ScopeStorage,
  scope: Workspace,
  head?: string,
) {
  const now = yield* engine.clock.now;
  if (!(yield* Tracking.snapshotsAllowed(engine, scope))) return false;
  const snapshot = yield* Effect.option(storage.readCoverage);
  if (Option.isNone(snapshot)) return false;
  const { checkpoint, progress } = snapshot.value;
  return (
    Option.exists(checkpoint, (value) => head === undefined || value.cursor === head) &&
    Arr.every(CachedCollection.literals, (collection) =>
      Arr.some(progress, (row) => row.collection === collection && finished(row, now)),
    )
  );
});

const batch = Effect.fn("Backfill.batch")(function* (job: Backfill, head: string) {
  let more = false;
  let error: BackfillStatus | undefined;
  for (const collection of CachedCollection.literals) {
    const result = yield* Effect.result(advance(job, head, collection));
    if (result._tag === "Success") more ||= result.success;
    else {
      error = failure(result.failure);
      if (error === "quota" || !(yield* current(job))) break;
    }
  }
  if (!(yield* current(job))) return false;
  yield* EngineContext.report(
    job.engine,
    job.scope.workspaceId,
    error ?? (more ? "incomplete" : "complete"),
    !more && error === undefined
      ? complete(job.engine, job.storage, job.scope, head)
      : job.storage.readCheckpoint.pipe(
          Effect.map((stored) => Option.exists(stored, (checkpoint) => checkpoint.cursor === head)),
          Effect.orElseSucceed(() => error !== undefined),
        ),
  );
  return more && error === undefined;
});

export const Backfill = { batch, complete, current, failure } as const;
