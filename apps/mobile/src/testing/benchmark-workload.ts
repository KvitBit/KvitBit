/**
 * A synthetic LocalStore workload for the Android storage benchmark (#730). Everything is a pure
 * function of the config and a JSON `Progress`, so a restarted process can verify what an earlier
 * one wrote. It drives `LocalPersistenceService` directly; no engine, clock, randomness or Promise.
 */

import { WORKSPACE_LOOKUPS } from "@kvitbit/domain/contract";
import {
  type CachedCollection,
  type CachedList,
  CachedList as CachedListSchema,
  type CachedRecord,
  CachedRecord as CachedRecordSchema,
  type CachePlan,
  CachePlanner,
  emptyPlan,
  type Intent,
  Intent as IntentSchema,
  type LocalPersistenceService,
  LookupSnapshot,
  type ScopeStorage,
  type StorageScope,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const COLLECTIONS: ReadonlyArray<CachedCollection> = [
  "contacts",
  "priceListItems",
  "expenses",
  "documents",
];
/** The engine keeps every lookup in one snapshot row (`engine/lookups.ts`). */
const LOOKUP_ROW = "v1";
const FEED_TAG = "bench-feed";

export interface WorkloadConfig {
  /** Mixed records, assigned round-robin over `COLLECTIONS`. At least 1. */
  readonly records: number;
  readonly scope?: StorageScope;
  /** Records per list page; `priceListItems` is one unpaged list, as on the server. */
  readonly pageSize?: number;
  /** Outbox intents present after `seed`. */
  readonly pendingEdits?: number;
  /** Records per seeding `commitCache`. */
  readonly batchSize?: number;
  /** The fixed epoch-ms base of every stored timestamp. */
  readonly now?: number;
}

/** Operations applied since `seed`. Persist it as JSON to verify after a process restart. */
export interface Progress {
  readonly edits: number;
  readonly enqueued: number;
  readonly drained: number;
}
export const initialProgress: Progress = { edits: 0, enqueued: 0, drained: 0 };
export const ProgressSchema = Schema.Struct({
  edits: Schema.Int,
  enqueued: Schema.Int,
  drained: Schema.Int,
});

interface SeedReport {
  readonly records: number;
  readonly lists: number;
  readonly intents: number;
}

interface Verification extends SeedReport {
  readonly cursor: string;
}

/** Storage returned something other than the workload's expected state. */
export class WorkloadMismatch extends Schema.TaggedError<
  WorkloadMismatch,
  { readonly brand: unique symbol }
>()("WorkloadMismatch", {
  check: Schema.String,
  expected: Schema.Json,
  actual: Schema.Json,
}) {}
const isMismatch = Schema.is(WorkloadMismatch);

export interface RecordRef {
  readonly collection: CachedCollection;
  readonly id: string;
}
interface ListRef {
  readonly collection: CachedCollection;
  readonly key: string;
  readonly ids: ReadonlyArray<string>;
  readonly page: number;
}

/**
 * Builds the workload; an invalid config is a defect. Timed operations check one cheap invariant
 * and fail with `WorkloadMismatch`; `verify` checks every row and is meant for after a restart.
 */
export const make = Effect.fn("Workload.make")(function* (input: WorkloadConfig) {
  const config = resolve(input);
  const invalid = validate(config);
  if (invalid !== null) return yield* Effect.die(new RangeError(invalid));
  const model: Model = {
    config,
    indices: Arr.range(0, config.records - 1),
    lists: Arr.flatMap(COLLECTIONS, (collection) => listsOf(config, collection)),
  };
  return {
    config,
    ids: Arr.map(
      model.indices,
      (i): RecordRef => ({ collection: collectionOf(i), id: recordId(i) }),
    ),
    lists: model.lists,
    expectedOutbox: (p: Progress) => expectedOutbox(config, p),
    /** Drops the scope, then writes checkpoint `c0`, records, lists, lookups and pending edits. */
    seed: (persistence: LocalPersistenceService) => seed(model, persistence),
    pointRead: (storage: ScopeStorage, i: number) => pointRead(model, storage, i),
    listRead: (storage: ScopeStorage, i: number) => listRead(model, storage, i),
    lookupRead,
    feedEdit: (storage: ScopeStorage, p: Progress) => feedEdit(model, storage, p),
    enqueue: (storage: ScopeStorage, p: Progress) => enqueue(model, storage, p),
    drain: (storage: ScopeStorage, p: Progress) => drain(model, storage, p),
    verify: (storage: ScopeStorage, p: Progress) => verify(model, storage, p),
  };
});

export type Workload = Effect.Success<ReturnType<typeof make>>;

const DEFAULT_SCOPE: StorageScope = {
  _tag: "Workspace",
  userId: "bench-user",
  workspaceId: "bench-ws",
};

const pad = (n: number, width: number) => Str.padStart(width, "0")(n.toString());
const hex = (n: number) => Str.padStart(12, "0")(n.toString(16));

const resolve = (config: WorkloadConfig): Required<WorkloadConfig> => ({
  records: config.records,
  scope: config.scope ?? DEFAULT_SCOPE,
  pageSize: config.pageSize ?? 50,
  pendingEdits: config.pendingEdits ?? 1,
  batchSize: config.batchSize ?? 500,
  now: config.now ?? 1_700_000_000_000,
});

const validate = (config: Required<WorkloadConfig>) => {
  const counts = [config.records, config.pageSize, config.batchSize];
  if (!Arr.every(counts, (n) => Number.isSafeInteger(n) && n >= 1))
    return "records, pageSize and batchSize must be positive integers";
  if (!(Number.isSafeInteger(config.pendingEdits) && config.pendingEdits >= 0))
    return "pendingEdits must be a non-negative integer";
  return null;
};

const collectionOf = (i: number): CachedCollection =>
  COLLECTIONS[i % COLLECTIONS.length] ?? "contacts";
const recordId = (i: number) => `${collectionOf(i)}-${pad(i, 6)}`;

/** Bodies of a few hundred bytes to a few KB, varying with the index like real records do. */
const recordBody = (i: number, revision: number): Schema.Json => {
  const base = { id: recordId(i), revision, note: `synthetic ${i}` };
  switch (collectionOf(i)) {
    case "contacts":
      return {
        ...base,
        name: `Contact ${i}`,
        email: `contact${i}@example.invalid`,
        address: { street: `Street ${i % 97}`, city: "Praha", postalCode: pad(i % 99_999, 5) },
      };
    case "priceListItems":
      return { ...base, name: `Item ${i}`, unitPrice: `${(i % 1000) + 1}.50`, vatRate: "21" };
    case "expenses":
      return { ...base, supplier: `Supplier ${i % 50}`, amount: `${i}.00`, date: "2026-12-01" };
    default:
      return {
        ...base,
        number: `2026${pad(i, 6)}`,
        lines: Arr.makeBy((i % 5) + 1, (line) => ({
          text: `Line ${line} of ${i}`,
          quantity: `${line + 1}`,
          unitPrice: `${(i % 300) + line}.25`,
        })),
      };
  }
};

/** Contacts and price-list items list full records; expenses and documents list summaries. */
const listItem = (i: number): Schema.Json =>
  collectionOf(i) === "contacts" || collectionOf(i) === "priceListItems"
    ? recordBody(i, 1)
    : { id: recordId(i), label: `Summary ${i}` };

const pageCursor = (page: number) => (page === 0 ? null : `bench-cursor-${page}`);

/** How many of the first `edits` feed edits hit record `i`; edits walk the records in order. */
const revisionAt = (records: number, i: number, edits: number) =>
  1 + Math.floor(edits / records) + (i < edits % records ? 1 : 0);

/** `Array.makeBy` rounds a count below 1 up to 1; an empty outbox needs zero. */
const times = <A>(count: number, f: (k: number) => A): ReadonlyArray<A> =>
  Array.from({ length: Math.max(0, count) }, (_, k) => f(k));

const intentId = (q: number) => `00000000-0000-7000-8000-${hex(q + 1)}`;

/** The resolved config and the identities derived from it. */
interface Model {
  readonly config: Required<WorkloadConfig>;
  readonly indices: ReadonlyArray<number>;
  readonly lists: ReadonlyArray<ListRef>;
}

const listsOf = (config: Required<WorkloadConfig>, collection: CachedCollection) => {
  const members = Arr.filter(
    Arr.range(0, config.records - 1),
    (i) => collectionOf(i) === collection,
  );
  const pages =
    collection === "priceListItems" ? [members] : Arr.chunksOf(members, config.pageSize);
  const nonEmpty = Arr.isArrayNonEmpty(pages) ? pages : [[]];
  return Arr.map(
    nonEmpty,
    (page, p): ListRef => ({
      collection,
      page: p,
      key: CachePlanner.listKey(CachePlanner.defaultQuery(collection, pageCursor(p))),
      ids: Arr.map(page, recordId),
    }),
  );
};

const seededRecord = (config: Required<WorkloadConfig>, i: number): CachedRecord => ({
  collection: collectionOf(i),
  id: recordId(i),
  revision: 1,
  body: recordBody(i, 1),
  stale: false,
  storedAt: config.now,
});

/** The row after `edits` feed edits. Edit `k` writes record `k % records` at `now + k + 1`. */
const editedRecord = (config: Required<WorkloadConfig>, i: number, edits: number): CachedRecord => {
  const revision = revisionAt(config.records, i, edits);
  if (revision === 1) return seededRecord(config, i);
  const edit = (revision - 2) * config.records + i;
  return {
    ...seededRecord(config, i),
    revision,
    body: recordBody(i, revision),
    storedAt: config.now + edit + 1,
  };
};

const cachedList = (
  config: Required<WorkloadConfig>,
  list: ListRef,
  stale: boolean,
): CachedList => {
  const paged = list.collection !== "priceListItems" && list.ids.length === config.pageSize;
  return {
    collection: list.collection,
    key: list.key,
    tag: `bench-list-${list.collection}-${list.page}`,
    body: {
      items: Arr.map(list.ids, (id) => listItem(Number(Str.slice(-6)(id)))),
      nextCursor: paged ? pageCursor(list.page + 1) : null,
    },
    ids: list.ids,
    stale,
    storedAt: config.now,
  };
};

/** A feed edit stales every list of its collection; edits walk the records from 0. */
const listStale = (
  config: Required<WorkloadConfig>,
  collection: CachedCollection,
  edits: number,
) => {
  const first = COLLECTIONS.indexOf(collection);
  return first < config.records && edits > first;
};

const lookupEntry = (records: number) => (kind: string) =>
  [
    kind,
    {
      tag: `bench-${kind}`,
      body: Arr.makeBy(Math.ceil(records / 500), (j) => ({
        id: `${kind}-${j}`,
        name: `${kind} ${j}`,
      })),
    },
  ] as const;

const lookupRecord = (config: Required<WorkloadConfig>): LookupSnapshot => ({
  id: LOOKUP_ROW,
  generation: 1,
  stale: false,
  storedAt: config.now,
  body: Rec.fromEntries(Arr.map(WORKSPACE_LOOKUPS, lookupEntry(config.records))),
});

/** Intent `q` edits contact `q mod contacts`; seeded intents come first. */
const intent = (config: Required<WorkloadConfig>, q: number): Intent => {
  const contacts = Math.ceil(config.records / COLLECTIONS.length);
  const target = recordId((q % contacts) * COLLECTIONS.length);
  return {
    id: intentId(q),
    kind: "contacts.update",
    scope: config.scope,
    aggregate: `contact:${target}`,
    target: { _tag: "Server", id: target },
    requestKey: `00000000-0000-7000-9000-${hex(q + 1)}`,
    expectedRevision: 1,
    payload: { name: `Contact edit ${q}`, email: `edit${q}@example.invalid` },
    attempts: 0,
    firstSentAt: null,
    createdAt: config.now + q,
    seq: q,
    state: { _tag: "Queued" },
  };
};

const expectedOutbox = (config: Required<WorkloadConfig>, p: Progress) =>
  times(config.pendingEdits + p.enqueued - p.drained, (k) => intent(config, p.drained + k));

const seed = Effect.fn("Workload.seed")(function* (
  { config, indices, lists }: Model,
  persistence: LocalPersistenceService,
) {
  yield* persistence.drop(config.scope);
  const storage = yield* persistence.open(config.scope);
  yield* storage.commitCache(CachePlanner.planCheckpoint("c0", FEED_TAG, config.now));
  const read = (plan: Partial<CachePlan>) =>
    storage.commitCache(CachePlanner.readAt({ ...emptyPlan, ...plan }, "c0"));
  yield* Effect.forEach(
    Arr.chunksOf(indices, config.batchSize),
    (batch) => read({ putRecords: Arr.map(batch, (i) => seededRecord(config, i)) }),
    { discard: true, concurrency: 1 },
  );
  yield* read({ putLists: Arr.map(lists, (list) => cachedList(config, list, false)) });
  yield* storage.commitCache({ ...emptyPlan, putLookup: lookupRecord(config) });
  const seeded = times(config.pendingEdits, (q) => intent(config, q));
  yield* storage.updateOutbox(() => [seeded, undefined]);
  return {
    records: config.records,
    lists: lists.length,
    intents: seeded.length,
  } satisfies SeedReport;
});

const mismatch = (check: string, expected: Schema.Json, actual: Schema.Json) =>
  WorkloadMismatch.make({ check, expected, actual });
const expectSome =
  (check: string, expected: string) =>
  <A>(found: Option.Option<A>) =>
    Effect.fromOption(found).pipe(Effect.mapError(() => mismatch(check, expected, null)));
const at = <A>(items: Arr.NonEmptyReadonlyArray<A>, i: number): A =>
  items[((i % items.length) + items.length) % items.length] ?? items[0];

const pointRead = Effect.fn("Workload.pointRead")(function* (
  { config }: Model,
  storage: ScopeStorage,
  i: number,
) {
  const index = ((i % config.records) + config.records) % config.records;
  const id = recordId(index);
  const row = yield* storage
    .readRecord(collectionOf(index), id)
    .pipe(Effect.flatMap(expectSome("pointRead", id)));
  if (row.id !== id) return yield* mismatch("pointRead", id, row.id);
  return row;
});

const listRead = Effect.fn("Workload.listRead")(function* (
  { lists }: Model,
  storage: ScopeStorage,
  i: number,
) {
  if (!Arr.isReadonlyArrayNonEmpty(lists)) return yield* mismatch("listRead", "a list", null);
  const ref = at(lists, i);
  const list = yield* storage
    .readList(ref.collection, ref.key)
    .pipe(Effect.flatMap(expectSome("listRead", ref.key)));
  if (list.ids.length !== ref.ids.length)
    return yield* mismatch("listRead", ref.ids.length, list.ids.length);
  return list;
});

const lookupRead = Effect.fn("Workload.lookupRead")(function* (storage: ScopeStorage) {
  const row = yield* storage
    .readLookup(LOOKUP_ROW)
    .pipe(Effect.flatMap(expectSome("lookupRead", LOOKUP_ROW)));
  if (row.generation !== 1 || row.body === null)
    return yield* mismatch("lookupRead", 1, row.generation);
  return row;
});

/** One feed page carrying one upsert: the record, its lists staled, the checkpoint CAS. */
const feedEdit = Effect.fn("Workload.feedEdit")(function* (
  { config }: Model,
  storage: ScopeStorage,
  p: Progress,
) {
  const i = p.edits % config.records;
  const row = editedRecord(config, i, p.edits + 1);
  yield* storage.commitCache({
    ...emptyPlan,
    putRecords: [row],
    staleLists: [collectionOf(i)],
    checkpoint: Option.some({ cursor: `c${p.edits + 1}`, tag: FEED_TAG, syncedAt: row.storedAt }),
    checkpointAfter: Option.some(`c${p.edits}`),
  });
  return { ...p, edits: p.edits + 1 };
});

/** Runs `step` inside the outbox transaction; a mismatch leaves the rows unchanged. */
const outboxStep = (
  storage: ScopeStorage,
  step: (rows: ReadonlyArray<Intent>) => ReadonlyArray<Intent> | WorkloadMismatch,
) =>
  storage
    .updateOutbox((rows) => {
      const next = step(rows);
      return isMismatch(next) ? [rows, Option.some(next)] : [next, Option.none()];
    })
    .pipe(Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: Effect.fail })));

const enqueue = Effect.fn("Workload.enqueue")(function* (
  { config }: Model,
  storage: ScopeStorage,
  p: Progress,
) {
  const pending = config.pendingEdits + p.enqueued - p.drained;
  yield* outboxStep(storage, (rows) =>
    rows.length === pending
      ? [...rows, intent(config, config.pendingEdits + p.enqueued)]
      : mismatch("enqueue", pending, rows.length),
  );
  return { ...p, enqueued: p.enqueued + 1 };
});

const sent = (config: Required<WorkloadConfig>, p: Progress) => (rows: ReadonlyArray<Intent>) => {
  const [head, ...rest] = rows;
  if (head?.id !== intentId(p.drained))
    return mismatch("drain", intentId(p.drained), head?.id ?? null);
  const sentAt = config.now + p.drained;
  return [
    { ...head, state: { _tag: "InFlight", since: sentAt }, firstSentAt: sentAt } satisfies Intent,
    ...rest,
  ];
};

const acknowledged = (p: Progress) => (rows: ReadonlyArray<Intent>) => {
  const [head, ...rest] = rows;
  return head?.id === intentId(p.drained)
    ? rest
    : mismatch("drain", intentId(p.drained), head?.id ?? null);
};

/** Persists the head as InFlight, then removes it on a simulated 2xx, as the drainer does. */
const drain = Effect.fn("Workload.drain")(function* (
  { config }: Model,
  storage: ScopeStorage,
  p: Progress,
) {
  yield* outboxStep(storage, sent(config, p));
  yield* outboxStep(storage, acknowledged(p));
  return { ...p, drained: p.drained + 1 };
});

const compare = <A extends Schema.Json>(
  equal: (a: A, b: A) => boolean,
  check: string,
  expected: A,
  actual: A,
) => (equal(expected, actual) ? Effect.void : Effect.fail(mismatch(check, expected, actual)));

const verifyRecord =
  (config: Required<WorkloadConfig>, storage: ScopeStorage, edits: number) => (i: number) =>
    storage
      .readRecord(collectionOf(i), recordId(i))
      .pipe(
        Effect.flatMap((row) =>
          compare(
            sameRecord,
            `record ${recordId(i)}`,
            editedRecord(config, i, edits),
            normalRecord(row),
          ),
        ),
      );

const verifyList =
  (config: Required<WorkloadConfig>, storage: ScopeStorage, edits: number) => (list: ListRef) =>
    storage.readList(list.collection, list.key).pipe(
      Effect.map(Option.map((value) => ({ ...value, stale: value.stale === true }))),
      Effect.flatMap((row) =>
        compare(
          sameList,
          `list ${list.collection} ${list.page}`,
          cachedList(config, list, listStale(config, list.collection, edits)),
          Option.getOrNull(row),
        ),
      ),
    );

/** Reads every row back and compares it with the state `p` implies. Not meant to be timed. */
const verify = Effect.fn("Workload.verify")(function* (
  { config, indices, lists }: Model,
  storage: ScopeStorage,
  p: Progress,
) {
  const cursor = `c${p.edits}`;
  const checkpoint = yield* storage.readCheckpoint;
  yield* compare(
    (a, b) => a === b,
    "checkpoint",
    cursor,
    checkpoint.pipe(
      Option.map((c) => c.cursor),
      Option.getOrNull,
    ),
  );
  const sequential = { discard: true, concurrency: 1 } as const;
  yield* Effect.forEach(indices, verifyRecord(config, storage, p.edits), sequential);
  yield* Effect.forEach(lists, verifyList(config, storage, p.edits), sequential);
  const lookup = yield* storage.readLookup(LOOKUP_ROW);
  yield* compare(sameLookup, "lookups", lookupRecord(config), normalLookup(lookup));
  const outbox = expectedOutbox(config, p);
  const stored = yield* storage.readOutbox;
  yield* compare(sameOutbox, "outbox", outbox, stored);
  return {
    records: config.records,
    lists: lists.length,
    intents: outbox.length,
    cursor,
  } satisfies Verification;
});

const sameLookup = Schema.toEquivalence(Schema.NullOr(LookupSnapshot));

const normalLookup = (row: Option.Option<LookupSnapshot>): LookupSnapshot | null =>
  Option.map(row, ({ raced, ...rest }) => (raced === true ? { ...rest, raced } : rest)).pipe(
    Option.getOrNull,
  );

const normalRecord = (row: Option.Option<CachedRecord>): CachedRecord | null =>
  Option.map(row, ({ raced, ...rest }) => (raced === true ? { ...rest, raced } : rest)).pipe(
    Option.getOrNull,
  );

const sameRecord = Schema.toEquivalence(Schema.NullOr(CachedRecordSchema));
const sameList = Schema.toEquivalence(Schema.NullOr(CachedListSchema));
const sameOutbox = Schema.toEquivalence(Schema.Array(IntentSchema));
