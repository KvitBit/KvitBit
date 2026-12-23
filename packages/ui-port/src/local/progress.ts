import * as Arr from "effect/Array";
import type { CachePlan } from "./ports";
import type { CollectionProgress, ProgressDelta } from "./schema";

const isFinished = (progress: CollectionProgress): boolean =>
  !progress.stale &&
  progress.cursor === null &&
  progress.pending.length === 0 &&
  progress.delta === null;

// A second invalidation of the same id must also invalidate an in-flight repair,
// even for a write reply that did not advance the feed cursor.
const nextDelta = (progress: CollectionProgress, plan: CachePlan): ProgressDelta | null => {
  const previous: ProgressDelta | null = isFinished(progress)
    ? { changed: [], generation: 0 }
    : progress.delta;
  if (previous === null) return null;
  const matches = (ref: { readonly collection: string }) => ref.collection === progress.collection;
  if (Arr.some(plan.deleteRecords, matches)) return null;
  const edits = Arr.filter([...plan.staleRecords, ...plan.putRecords], matches);
  if (edits.length === 0) return null;
  const changed = Arr.dedupe([...previous.changed, ...Arr.map(edits, (row) => row.id)]);
  // Keep the marker bounded during a long offline catch-up.
  return changed.length > 100 ? null : { changed, generation: previous.generation + 1 };
};

const invalidate = (progress: CollectionProgress, plan: CachePlan): CollectionProgress => {
  if (progress.collection === "priceListItems") {
    return { ...progress, stale: true, delta: null };
  }
  return { ...progress, stale: true, delta: nextDelta(progress, plan) };
};

const sameDelta = (a: ProgressDelta | null, b: ProgressDelta | null): boolean => {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.generation === b.generation &&
    a.changed.length === b.changed.length &&
    Arr.every(a.changed, (id, index) => id === b.changed[index])
  );
};

const sameProgress = (a: CollectionProgress | null, b: CollectionProgress | null): boolean => {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.collection === b.collection &&
    a.tag === b.tag &&
    (a.validForDate ?? null) === (b.validForDate ?? null) &&
    a.cursor === b.cursor &&
    a.stale === b.stale &&
    a.storedAt === b.storedAt &&
    a.pending.length === b.pending.length &&
    Arr.every(
      a.pending,
      (item, index) =>
        item.id === b.pending[index]?.id && item.revision === b.pending[index]?.revision,
    ) &&
    sameDelta(a.delta, b.delta)
  );
};

export const Progress = { invalidate, isFinished, sameProgress } as const;
