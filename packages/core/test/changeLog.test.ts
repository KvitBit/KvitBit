/** The in-memory change log (rule S8): what a committing transaction records, and the reads. */
import { describe, expect, test } from "bun:test";
import type { ChangeEntry, SyncCollection } from "@kvitbit/domain/contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import { CoreStore } from "../src/store/CoreStore";
import type { Collection } from "../src/store/tables";
import { defineCollection, MemoryTables } from "../src/store/tables";
import { member, runTest, WORKSPACE_A, WORKSPACE_B } from "./helpers";
import { successOf } from "./modules/contacts/harness";

const Parent = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  title: Schema.String,
  gone: Schema.Boolean,
});
type Parent = typeof Parent.Type;

const Child = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Finite,
  parentId: Schema.NullOr(Schema.String),
  otherId: Schema.NullOr(Schema.String),
});
type Child = typeof Child.Type;

/** Entity table of `contacts`; `gone` is a soft delete. */
const Parents = defineCollection<Parent>({
  name: "sync_parents",
  entity: "Contact",
  schema: Parent,
  sync: [{ collection: "contacts", removed: (p) => p.gone }],
});

/** Entity table of `documents`, without a soft delete. */
const Others = defineCollection<Parent>({
  name: "sync_others",
  entity: "Document",
  schema: Parent,
  sync: [{ collection: "documents" }],
});

/** Child rows of either entity, like `payments`. */
const Children = defineCollection<Child>({
  name: "sync_children",
  entity: "Payment",
  schema: Child,
  sync: [
    { collection: "contacts", entityId: (c) => c.parentId },
    { collection: "documents", entityId: (c) => c.otherId },
  ],
});

/** A table without `sync`: its writes record nothing. */
const Plain = defineCollection<Parent>({ name: "sync_plain", entity: "Contact", schema: Parent });

interface Env {
  readonly store: CoreStore["Service"];
  readonly parents: Collection<Parent>;
  readonly others: Collection<Parent>;
  readonly children: Collection<Child>;
  readonly plain: Collection<Parent>;
}

const run = <A, E>(f: (env: Env) => Effect.Effect<A, E, CoreStore | MemoryTables>) =>
  runTest(
    member("owner"),
    Effect.gen(function* () {
      const store = yield* CoreStore;
      const tables = yield* MemoryTables;
      // Children first: the entity tables may be registered after their child tables.
      const children = tables.collection(Children);
      return yield* f({
        store,
        children,
        parents: tables.collection(Parents),
        others: tables.collection(Others),
        plain: tables.collection(Plain),
      });
    }),
  );

const parent = (id: string, fields: Partial<Parent> = {}): Parent => ({
  id,
  workspaceId: WORKSPACE_A,
  revision: 0,
  title: id,
  gone: false,
  ...fields,
});

const child = (id: string, fields: Partial<Child> = {}): Child => ({
  id,
  workspaceId: WORKSPACE_A,
  revision: 0,
  parentId: null,
  otherId: null,
  ...fields,
});

const ALL: ReadonlyArray<SyncCollection> = ["contacts", "priceListItems", "expenses", "documents"];

const log = (store: CoreStore["Service"], workspaceId: WorkspaceId = WORKSPACE_A) =>
  Effect.flatMap(store.changes.watermark(workspaceId, ALL), (upTo) =>
    store.changes.read(workspaceId, { after: 0, upTo, collections: ALL, limit: 1000 }),
  );

const entry = (
  seq: number,
  id: string,
  op: ChangeEntry["op"],
  revision: number,
  collection: SyncCollection = "contacts",
): ChangeEntry => ({ seq, collection, id, op, revision });

const boom = Effect.fail("boom" as const);

describe("in-memory change log: recording (rule S8)", () => {
  test("equal ids in different collections produce separate changes in one transaction", async () => {
    const exit = await run(({ store, parents, others }) =>
      Effect.gen(function* () {
        yield* store.transaction(
          Effect.gen(function* () {
            yield* parents.insert(parent("shared"));
            yield* others.insert(parent("shared"));
          }),
        );
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toHaveLength(2);
    expect(result).toContainEqual(entry(1, "shared", "upsert", 1, "contacts"));
    expect(result).toContainEqual(entry(2, "shared", "upsert", 1, "documents"));
  });

  test("a transaction records one entry per entity, from its state at commit", async () => {
    const exit = await run(({ store, parents }) =>
      Effect.gen(function* () {
        yield* store.transaction(
          Effect.gen(function* () {
            const p = yield* parents.insert(parent("p1"));
            const q = yield* parents.update({ ...p, title: "edited" }, p.revision);
            yield* parents.overwrite({ ...q, title: "bookkeeping" });
          }),
        );
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "p1", "upsert", 2)]);
  });

  test("an overwrite without a revision bump records an entry", async () => {
    const exit = await run(({ store, parents }) =>
      Effect.gen(function* () {
        const p = yield* store.transaction(parents.insert(parent("p1")));
        yield* store.transaction(parents.overwrite({ ...p, title: "bookkeeping" }));
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "p1", "upsert", 1), entry(2, "p1", "upsert", 1)]);
  });

  test("a child-only write records its entity; a child of a missing entity records nothing", async () => {
    const exit = await run(({ store, parents, others, children }) =>
      Effect.gen(function* () {
        yield* store.transaction(
          Effect.all([parents.insert(parent("p1")), others.insert(parent("o1"))], {
            concurrency: 1,
          }),
        );
        yield* store.transaction(children.insert(child("c1", { parentId: "p1", otherId: "o1" })));
        yield* store.transaction(children.insert(child("c2", { parentId: "missing" })));
        yield* store.transaction(children.insert(child("c3")));
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([
      entry(1, "p1", "upsert", 1),
      entry(2, "o1", "upsert", 1, "documents"),
      entry(3, "p1", "upsert", 1),
      entry(4, "o1", "upsert", 1, "documents"),
    ]);
  });

  test("a child removal records its entity", async () => {
    const exit = await run(({ store, parents, children }) =>
      Effect.gen(function* () {
        yield* store.transaction(
          Effect.andThen(
            parents.insert(parent("p1")),
            children.insert(child("c1", { parentId: "p1" })),
          ),
        );
        yield* store.transaction(children.remove(WORKSPACE_A, "c1", 1));
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "p1", "upsert", 1), entry(2, "p1", "upsert", 1)]);
  });

  test("a delete after an update in one transaction is one tombstone with the last revision", async () => {
    const exit = await run(({ store, parents, children }) =>
      Effect.gen(function* () {
        yield* store.transaction(parents.insert(parent("p1")));
        yield* store.transaction(
          Effect.gen(function* () {
            const p = yield* parents.getForUpdate(WORKSPACE_A, "p1", 1);
            yield* parents.update({ ...p, title: "edited" }, p.revision);
            yield* parents.remove(WORKSPACE_A, "p1", 2);
            // A child write after the delete keeps the tombstone.
            yield* children.insert(child("c1", { parentId: "p1" }));
          }),
        );
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "p1", "upsert", 1), entry(2, "p1", "delete", 2)]);
  });

  test("an insert removed in the same transaction is a tombstone; a re-insert is an upsert", async () => {
    const exit = await run(({ store, parents }) =>
      Effect.gen(function* () {
        yield* store.transaction(
          Effect.andThen(parents.insert(parent("p1")), parents.remove(WORKSPACE_A, "p1", 1)),
        );
        yield* store.transaction(
          Effect.gen(function* () {
            yield* parents.insert(parent("p2"));
            yield* parents.remove(WORKSPACE_A, "p2", 1);
            yield* parents.insert(parent("p2", { title: "again" }));
          }),
        );
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "p1", "delete", 1), entry(2, "p2", "upsert", 1)]);
  });

  test("a soft-deleted row is a tombstone with its current revision", async () => {
    const exit = await run(({ store, parents }) =>
      Effect.gen(function* () {
        const p = yield* store.transaction(parents.insert(parent("p1")));
        yield* store.transaction(parents.update({ ...p, gone: true }, p.revision));
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "p1", "upsert", 1), entry(2, "p1", "delete", 2)]);
  });

  test("writes to a table without sync and failed writes record nothing", async () => {
    const exit = await run(({ store, parents, plain }) =>
      Effect.gen(function* () {
        yield* store.transaction(plain.insert(parent("x1")));
        yield* store.transaction(Effect.exit(parents.update(parent("p1"), 1)));
        yield* store.transaction(Effect.exit(parents.remove(WORKSPACE_A, "p1", 1)));
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([]);
  });
});

describe("in-memory change log: rollback (rule S8)", () => {
  test("a rolled-back transaction records nothing", async () => {
    const exit = await run(({ store, parents }) =>
      Effect.gen(function* () {
        const failed = yield* Effect.exit(
          store.transaction(Effect.andThen(parents.insert(parent("p1")), boom)),
        );
        expect(Exit.isFailure(failed)).toBe(true);
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([]);
  });

  test("a rolled-back savepoint records nothing; a committed sibling's touches survive", async () => {
    const exit = await run(({ store, parents }) =>
      Effect.gen(function* () {
        yield* store.transaction(
          Effect.gen(function* () {
            yield* store.transaction(parents.insert(parent("kept")));
            const failed = yield* Effect.exit(
              store.transaction(Effect.andThen(parents.insert(parent("dropped")), boom)),
            );
            expect(Exit.isFailure(failed)).toBe(true);
            yield* store.transaction(
              store.transaction(parents.insert(parent("nested", { title: "two levels" }))),
            );
          }),
        );
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "kept", "upsert", 1), entry(2, "nested", "upsert", 1)]);
  });

  test("a savepoint's delete wins over its parent's earlier write; an outer rollback drops both", async () => {
    const exit = await run(({ store, parents }) =>
      Effect.gen(function* () {
        yield* store.transaction(parents.insert(parent("p1")));
        yield* store.transaction(
          Effect.gen(function* () {
            const p = yield* parents.getForUpdate(WORKSPACE_A, "p1", 1);
            yield* parents.update({ ...p, title: "edited" }, 1);
            yield* store.transaction(parents.remove(WORKSPACE_A, "p1", 2));
          }),
        );
        yield* Effect.exit(
          store.transaction(Effect.andThen(store.transaction(parents.insert(parent("p2"))), boom)),
        );
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "p1", "upsert", 1), entry(2, "p1", "delete", 2)]);
  });
});

describe("in-memory change log: reads (rule S8)", () => {
  test("seq is per Workspace and one Workspace never reads another's entries", async () => {
    const exit = await run(({ store, parents }) =>
      Effect.gen(function* () {
        yield* store.transaction(parents.insert(parent("a1")));
        yield* store.transaction(parents.insert(parent("b1", { workspaceId: WORKSPACE_B })));
        yield* store.transaction(
          Effect.all(
            [
              parents.insert(parent("a2")),
              parents.insert(parent("b2", { workspaceId: WORKSPACE_B })),
            ],
            { concurrency: 1 },
          ),
        );
        return {
          a: yield* log(store, WORKSPACE_A),
          b: yield* log(store, WORKSPACE_B),
          empty: yield* store.changes.watermark(
            WorkspaceId.make("01900000-0000-7000-8000-00000000e001"),
            ALL,
          ),
        };
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual({
      a: [entry(1, "a1", "upsert", 1), entry(2, "a2", "upsert", 1)],
      b: [entry(1, "b1", "upsert", 1), entry(2, "b2", "upsert", 1)],
      empty: 0,
    });
  });

  test("watermark and read honour the collections, the range and the limit", async () => {
    const exit = await run(({ store, parents, others }) =>
      Effect.gen(function* () {
        // contacts: seq 1, 3, 5; documents: seq 2, 4.
        for (const i of [1, 2, 3]) {
          yield* store.transaction(parents.insert(parent(`p${i}`)));
          if (i < 3) yield* store.transaction(others.insert(parent(`o${i}`)));
        }
        const contacts: ReadonlyArray<SyncCollection> = ["contacts"];
        const documents: ReadonlyArray<SyncCollection> = ["documents"];
        const read = (after: number, upTo: number, cs: ReadonlyArray<SyncCollection>, limit = 10) =>
          Effect.map(
            store.changes.read(WORKSPACE_A, { after, upTo, collections: cs, limit }),
            (rows) => EffectArray.map(rows, (r) => r.seq),
          );
        return {
          watermarks: [
            yield* store.changes.watermark(WORKSPACE_A, contacts),
            yield* store.changes.watermark(WORKSPACE_A, documents),
            yield* store.changes.watermark(WORKSPACE_A, ["expenses"]),
            yield* store.changes.watermark(WORKSPACE_A, ALL),
          ],
          contacts: yield* read(0, 5, contacts),
          documents: yield* read(0, 5, documents),
          range: yield* read(1, 4, ALL),
          limited: yield* read(0, 5, ALL, 2),
          upToBelow: yield* read(0, 3, contacts),
          none: yield* read(5, 5, ALL),
          zeroLimit: yield* read(0, 5, ALL, 0),
        };
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual({
      watermarks: [5, 4, 0, 5],
      contacts: [1, 3, 5],
      documents: [2, 4],
      range: [2, 3, 4],
      limited: [1, 2],
      upToBelow: [1, 3],
      none: [],
      zeroLimit: [],
    });
  });
});

describe("in-memory change log: edge cases (rule S8)", () => {
  test("a child moved to another entity records both entities", async () => {
    const exit = await run(({ store, parents, children }) =>
      Effect.gen(function* () {
        yield* store.transaction(
          Effect.all(
            [
              parents.insert(parent("p1")),
              parents.insert(parent("p2")),
              children.insert(child("c1", { parentId: "p1" })),
            ],
            { concurrency: 1 },
          ),
        );
        const c = yield* store.transaction(children.getForUpdate(WORKSPACE_A, "c1", 1));
        yield* store.transaction(children.update({ ...c, parentId: "p2" }, c.revision));
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([
      entry(1, "p1", "upsert", 1),
      entry(2, "p2", "upsert", 1),
      entry(3, "p1", "upsert", 1),
      entry(4, "p2", "upsert", 1),
    ]);
  });

  test("a parent's delete survives a later child-only savepoint", async () => {
    const exit = await run(({ store, parents, children }) =>
      Effect.gen(function* () {
        yield* store.transaction(parents.insert(parent("p1")));
        yield* store.transaction(
          Effect.andThen(
            parents.remove(WORKSPACE_A, "p1", 1),
            store.transaction(children.insert(child("c1", { parentId: "p1" }))),
          ),
        );
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "p1", "upsert", 1), entry(2, "p1", "delete", 1)]);
  });

  test("a rolled-back savepoint's delete leaves the parent's earlier write", async () => {
    const exit = await run(({ store, parents }) =>
      Effect.gen(function* () {
        yield* store.transaction(parents.insert(parent("p1")));
        yield* store.transaction(
          Effect.gen(function* () {
            const p = yield* parents.getForUpdate(WORKSPACE_A, "p1", 1);
            yield* parents.update({ ...p, title: "edited" }, 1);
            yield* Effect.exit(
              store.transaction(Effect.andThen(parents.remove(WORKSPACE_A, "p1", 2), boom)),
            );
          }),
        );
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "p1", "upsert", 1), entry(2, "p1", "upsert", 2)]);
  });

  test("a caught UniqueViolation or Conflict in a committing transaction records nothing", async () => {
    const exit = await run(({ store, parents }) =>
      Effect.gen(function* () {
        yield* store.transaction(parents.insert(parent("p1")));
        const failures = yield* store.transaction(
          Effect.all(
            [
              Effect.exit(parents.insert(parent("p1", { title: "duplicate" }))),
              Effect.exit(parents.update(parent("p1", { title: "stale" }), 7)),
            ],
            { concurrency: 1 },
          ),
        );
        expect(EffectArray.every(failures, Exit.isFailure)).toBe(true);
        return yield* log(store);
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual([entry(1, "p1", "upsert", 1)]);
  });

  test("a second entity table for one collection is a defect; the same table again is not", async () => {
    const Rival = defineCollection<Parent>({
      name: "sync_rivals",
      entity: "Contact",
      schema: Parent,
      sync: [{ collection: "contacts" }],
    });
    const exit = await runTest(
      member("owner"),
      Effect.gen(function* () {
        const tables = yield* MemoryTables;
        const again = yield* Effect.exit(
          Effect.sync(() => [tables.collection(Parents), tables.collection(Parents)]),
        );
        const rival = yield* Effect.exit(Effect.sync(() => tables.collection(Rival)));
        return { again: Exit.isSuccess(again), rivalDies: Exit.hasDies(rival) };
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual({ again: true, rivalDies: true });
  });
});
