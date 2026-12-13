/**
 * The in-memory change log (rule S8). Each transaction frame buffers the synced entities its
 * writes touched; a committing savepoint hands its buffer to the parent, a rolled-back one drops
 * it, and the outermost commit turns each touched entity into one entry read from the entity's
 * state at commit.
 */

import type { ChangeEntry, SyncCollection, WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Option from "effect/Option";
import type { ChangeRange, ChangeSnapshot } from "./CoreStore";
import type { CollectionDef, Row } from "./tables";

/** One synced entity a frame wrote, through its own row or a child row. */
interface Touch {
  readonly workspaceId: WorkspaceId;
  readonly collection: SyncCollection;
  readonly id: string;
  /** The revision the entity row had when the frame last deleted it; null if it did not. */
  readonly deletedRevision: number | null;
}

/** Keyed by Workspace, collection and entity id; iteration order is first-touch order. */
export type TouchBuffer = Map<string, Touch>;

/** Where an entity's own row lives, and whether a row is soft-deleted. */
interface EntityTable {
  readonly name: string;
  readonly removed: (row: Row) => boolean;
}

/** The entity table of each collection, filled as the store's collections are created. */
type EntityTables = Map<SyncCollection, EntityTable>;

/**
 * Entries per Workspace, appended at commit and never changed. The entry at index `i` has
 * `seq` `i + 1`, which `readChanges` relies on.
 */
type ChangeLog = Map<WorkspaceId, Array<ChangeEntry>>;

const touchKey = (workspaceId: WorkspaceId, collection: SyncCollection, id: string) =>
  `${workspaceId}\u0000${collection}\u0000${id}`;

/**
 * Registers `definition` as the entity table of the collections whose `sync` names no parent.
 * Registering the same table again is a no-op; a second table for one collection is a defect.
 */
const registerEntityTables = <A extends Row>(
  tables: EntityTables,
  definition: CollectionDef<A>,
  checkedRow: (row: Row) => A,
): void => {
  for (const spec of definition.sync ?? []) {
    if (spec.entityId !== undefined) continue;
    const claimed = tables.get(spec.collection)?.name ?? definition.name;
    if (claimed !== definition.name) {
      Option.getOrThrowWith(
        Option.none(),
        () =>
          new Error(
            `CoreStore: ${definition.name} and ${claimed} both claim the ${spec.collection} entity table`,
          ),
      );
    }
    const removed = spec.removed;
    tables.set(spec.collection, {
      name: definition.name,
      removed: removed === undefined ? () => false : (row) => removed(checkedRow(row)),
    });
  }
};

/**
 * Records that the frame wrote `row` of `definition`. `deletedRevision` is the revision of a
 * row the write deleted, null for an insert or update.
 */
const touchRow = <A extends Row>(
  buffer: TouchBuffer,
  definition: CollectionDef<A>,
  row: A,
  deletedRevision: number | null,
): void => {
  for (const spec of definition.sync ?? []) {
    const ownRow = spec.entityId === undefined;
    const id = ownRow ? row.id : spec.entityId(row);
    if (id === null) continue;
    const key = touchKey(row.workspaceId, spec.collection, id);
    const deleted = ownRow ? deletedRevision : null;
    const prior = buffer.get(key);
    if (prior === undefined) {
      buffer.set(key, {
        workspaceId: row.workspaceId,
        collection: spec.collection,
        id,
        deletedRevision: deleted,
      });
    } else if (deleted !== null) {
      buffer.set(key, { ...prior, deletedRevision: deleted });
    }
  }
};

/** A committed savepoint's touches become its parent's; a later deletion wins. */
const promoteTouches = (child: TouchBuffer, parent: TouchBuffer): void => {
  for (const [key, touch] of child) {
    const prior = parent.get(key);
    if (prior === undefined || touch.deletedRevision !== null) parent.set(key, touch);
  }
};

type PendingEntry = Omit<ChangeEntry, "seq">;

/** The entry for one touched entity, from its state at commit; none for a child-only write to a missing entity. */
const entryAtCommit = (
  touch: Touch,
  entityTables: EntityTables,
  table: (name: string) => ReadonlyMap<string, Row> | undefined,
): PendingEntry | undefined => {
  const { collection, id } = touch;
  const entity = entityTables.get(collection);
  const row = entity === undefined ? undefined : table(entity.name)?.get(id);
  if (entity !== undefined && row !== undefined && row.workspaceId === touch.workspaceId) {
    return {
      collection,
      id,
      op: entity.removed(row) ? "delete" : "upsert",
      revision: row.revision,
    };
  }
  if (touch.deletedRevision === null) return undefined;
  return { collection, id, op: "delete", revision: touch.deletedRevision };
};

/**
 * Appends one entry per touched entity, each Workspace's `seq` increasing by one per entry. Every
 * entry is resolved before the first append, so a defect leaves the log unchanged.
 */
const flushTouches = (
  log: ChangeLog,
  buffer: TouchBuffer,
  entityTables: EntityTables,
  table: (name: string) => ReadonlyMap<string, Row> | undefined,
): void => {
  const resolved = EffectArray.map([...buffer.values()], (touch) => ({
    workspaceId: touch.workspaceId,
    entry: entryAtCommit(touch, entityTables, table),
  }));
  for (const { workspaceId, entry } of resolved) {
    if (entry === undefined) continue;
    let entries = log.get(workspaceId);
    if (entries === undefined) {
      entries = [];
      log.set(workspaceId, entries);
    }
    entries.push({ seq: entries.length + 1, ...entry });
  }
};

/** The highest `seq` among `collections` in the Workspace, 0 when none. */
const changeWatermark = (
  log: ChangeLog,
  workspaceId: WorkspaceId,
  collections: ReadonlyArray<SyncCollection>,
): number =>
  Option.match(
    EffectArray.findLast(log.get(workspaceId) ?? [], (e) => collections.includes(e.collection)),
    { onNone: () => 0, onSome: (e) => e.seq },
  );

/** Entries with `after < seq <= upTo` in `collections`, ascending, at most `limit`. */
const readChanges = (
  log: ChangeLog,
  workspaceId: WorkspaceId,
  range: ChangeRange,
): ReadonlyArray<ChangeEntry> =>
  EffectArray.take(
    EffectArray.filter(
      (log.get(workspaceId) ?? []).slice(Math.max(range.after, 0), Math.max(range.upTo, 0)),
      (e) => range.collections.includes(e.collection),
    ),
    Math.max(range.limit, 0),
  );

/** One store's change log and the entity tables it reads at commit. */
export interface MemoryChangeLog {
  /** Call for every collection the store creates, in any order. */
  readonly register: <A extends Row>(
    definition: CollectionDef<A>,
    checkedRow: (row: Row) => A,
  ) => void;
  /** Records a write of `row` on a frame's buffer; `deletedRevision` is set for a removal. */
  readonly touch: <A extends Row>(
    buffer: TouchBuffer,
    definition: CollectionDef<A>,
    row: A,
    deletedRevision: number | null,
  ) => void;
  readonly promote: (child: TouchBuffer, parent: TouchBuffer) => void;
  /** At the outermost commit: `table` gives the committed rows of a table by name. */
  readonly flush: (
    buffer: TouchBuffer,
    table: (name: string) => ReadonlyMap<string, Row> | undefined,
  ) => void;
  readonly watermark: (
    workspaceId: WorkspaceId,
    collections: ReadonlyArray<SyncCollection>,
  ) => number;
  readonly snapshot: (
    workspaceId: WorkspaceId,
    collections: ReadonlyArray<SyncCollection>,
  ) => ChangeSnapshot;
  readonly bumpView: (workspaceId: WorkspaceId) => void;
  readonly read: (workspaceId: WorkspaceId, range: ChangeRange) => ReadonlyArray<ChangeEntry>;
}

export const makeChangeLog = (): MemoryChangeLog => {
  const log: ChangeLog = new Map();
  const viewSeqs = new Map<WorkspaceId, number>();
  const entityTables: EntityTables = new Map();
  return {
    register: (definition, checkedRow) =>
      registerEntityTables(entityTables, definition, checkedRow),
    touch: touchRow,
    promote: promoteTouches,
    flush: (buffer, table) => flushTouches(log, buffer, entityTables, table),
    watermark: (workspaceId, collections) => changeWatermark(log, workspaceId, collections),
    snapshot: (workspaceId, collections) => ({
      watermark: changeWatermark(log, workspaceId, collections),
      viewTag: `${viewSeqs.get(workspaceId) ?? 0}`,
    }),
    bumpView: (workspaceId) => viewSeqs.set(workspaceId, (viewSeqs.get(workspaceId) ?? 0) + 1),
    read: (workspaceId, range) => readChanges(log, workspaceId, range),
  };
};
