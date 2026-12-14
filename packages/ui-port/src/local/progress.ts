import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { CachePlan } from "./ports";
import type { CachedList } from "./schema";

// Outside the JSON query key space. A stale marker is never proof of coverage.
export const backfillKey = "backfill:v1";
const finished = Schema.is(
  Schema.Struct({
    cursor: Schema.Null,
    pending: Schema.Tuple([]),
  }),
);
const decode = Schema.decodeUnknownOption(
  Schema.Struct({
    changed: Schema.Array(Schema.String),
    generation: Schema.Int,
  }),
);

export const pendingDelta = (body: Schema.Json) => decode(body);

// A second invalidation of the same id must also invalidate an in-flight repair,
// even for a write reply that did not advance the feed cursor.
const delta = (list: CachedList, plan: CachePlan) => {
  const previous =
    list.stale === false && finished(list.body)
      ? Option.some({ changed: [], generation: 0 })
      : pendingDelta(list.body);
  if (Option.isNone(previous)) return null;
  const matches = (ref: { readonly collection: string }) => ref.collection === list.collection;
  if (Arr.some(plan.deleteRecords, matches)) return null;
  const edits = Arr.filter([...plan.staleRecords, ...plan.putRecords], matches);
  if (edits.length === 0) return null;
  const changed = Arr.dedupe([...previous.value.changed, ...Arr.map(edits, (row) => row.id)]);
  // Keep the marker bounded during a long offline catch-up.
  return changed.length > 100 ? null : { changed, generation: previous.value.generation + 1 };
};

const invalidateList = (list: CachedList, plan: CachePlan): CachedList => {
  if (list.key !== backfillKey || list.collection === "priceListItems")
    return { ...list, stale: true };
  const body = delta(list, plan);
  if (body !== null) return { ...list, stale: true, body };
  return { ...list, stale: true, body: Option.isSome(pendingDelta(list.body)) ? null : list.body };
};

export const Progress = { invalidateList };
