import { describe, expect, test } from "bun:test";
import type { WorkspaceId } from "@kvitbit/domain/contract";
import {
  Conflict,
  DocumentId,
  Invalid,
  IsoDate,
  NotFound,
  NumberingSeriesId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Cause from "effect/Cause";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as EffectString from "effect/String";
import type { NumberingSeriesService } from "../../../src/modules/numbering";
import {
  DEFAULT_PER_KIND,
  NumberingSeries,
  NumberingSeriesLive,
  NumberingSeriesRepo,
} from "../../../src/modules/numbering";
import type { CoreStoreService } from "../../../src/store/CoreStore";
import { CoreStore, StoreUnavailable, UniqueViolation } from "../../../src/store/CoreStore";
import { MemoryTables } from "../../../src/store/tables";
import { NumberingSeriesRepoMemory, NumberingTestLayer } from "../../../src/testing";
import { rng, SEEDS } from "../../engines/random";
import { ensureDocumentRow, member, runTest, WORKSPACE_A, WORKSPACE_B } from "../../helpers";
import { withoutStackTrace } from "../../helpers/run";

const TODAY = IsoDate.make("2026-11-23");
const doc = (n: number) =>
  DocumentId.make(`01900000-0000-7000-8000-0000000d${EffectString.padStart(4, "0")(String(n))}`);

/** Runs `body` with the service and a transaction runner on fresh in-memory ports. */
const scenario = <A, E>(
  body: (s: NumberingSeriesService, tx: CoreStoreService["transaction"]) => Effect.Effect<A, E>,
  layer:
    | Layer.Layer<NumberingSeries, never, never>
    | typeof NumberingTestLayer = NumberingTestLayer,
) =>
  runTest(
    member("owner"),
    Effect.gen(function* () {
      const series = yield* NumberingSeries;
      const store = yield* CoreStore;
      const tables = yield* MemoryTables;
      // number_reservations_document_fk: the document row exists before its number is reserved.
      const withRow = (workspaceId: WorkspaceId, documentId: DocumentId) =>
        Effect.provideService(ensureDocumentRow(workspaceId, documentId), MemoryTables, tables);
      const s: NumberingSeriesService = {
        ...series,
        allocate: (input) =>
          Effect.andThen(withRow(input.workspaceId, input.documentId), series.allocate(input)),
        override: (input) =>
          Effect.andThen(withRow(input.workspaceId, input.documentId), series.override(input)),
      };
      return yield* body(s, store.transaction);
    }).pipe(Effect.provide(layer)),
  );

type SeriesRepo = Context.Service.Shape<typeof NumberingSeriesRepo>;

/** The memory repo with hooks, to replay READ COMMITTED interleavings the memory store serializes. */
const hookedLayer = (hooks: {
  update?: SeriesRepo["update"];
  findDefault?: (
    real: ReturnType<SeriesRepo["findDefault"]>,
  ) => ReturnType<SeriesRepo["findDefault"]>;
  insert?: (
    row: Parameters<SeriesRepo["insert"]>[0],
    real: ReturnType<SeriesRepo["insert"]>,
  ) => ReturnType<SeriesRepo["insert"]>;
}) =>
  NumberingSeriesLive.pipe(
    Layer.provide(
      NumberingSeriesRepo.pipe(
        Effect.map((repo): typeof NumberingSeriesRepo.Service => ({
          ...repo,
          update: hooks.update ?? repo.update,
          findDefault: (ws, kind) => {
            const real = repo.findDefault(ws, kind);
            return hooks.findDefault?.(real) ?? real;
          },
          insert: (row) => {
            const real = repo.insert(row);
            return hooks.insert?.(row, real) ?? real;
          },
        })),
        Layer.effect(NumberingSeriesRepo),
        Layer.provide(NumberingSeriesRepoMemory),
      ),
    ),
  );

const create = (
  s: NumberingSeriesService,
  pattern: string,
  extra: Partial<Parameters<NumberingSeriesService["configure"]>[1]> = {},
) =>
  Effect.map(
    s.configure(WORKSPACE_A, { kind: "invoice", name: "Faktury", pattern, ...extra }, TODAY),
    (r) => r.view,
  );

const allocate = (
  s: NumberingSeriesService,
  seriesId: NumberingSeriesId,
  n: number,
  issuedOn = TODAY,
) =>
  Effect.map(
    s.allocate({
      workspaceId: WORKSPACE_A,
      kind: "invoice",
      seriesId,
      documentId: doc(n),
      issuedOn,
    }),
    (a) => a.number,
  );

describe("NumberingSeries.configure", () => {
  test("the first series of a kind is its default; the view shows the next number", async () => {
    const exit = await scenario((s, tx) => tx(create(s, "FV-YYYY-NNNN", { isDefault: false })));
    expect(exit).toMatchObject(
      Exit.succeed({
        kind: "invoice",
        name: "Faktury",
        isDefault: true,
        periodKey: "2026",
        nextCounter: 1,
        nextNumber: "FV-2026-0001",
      }),
    );
  });

  test("an invalid pattern or empty name is Invalid", async () => {
    expect((await scenario((s, tx) => tx(create(s, "FV-YYYY")))).pipe(withoutStackTrace)).toEqual(
      Exit.fail(
        Invalid.make({
          issues: [
            {
              path: ["pattern"],
              code: "numbering.pattern_invalid",
              params: { reason: "counter_missing" },
            },
          ],
        }),
      ),
    );
    const exit = await scenario((s, tx) =>
      tx(s.configure(WORKSPACE_A, { kind: "invoice", name: "  ", pattern: "NNN" }, TODAY)),
    );
    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("nextNumber raises the current period's counter, never lowers it below used", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const v = yield* tx(create(s, "YYYY-NNNN", { nextNumber: 41 }));
        const first = yield* tx(allocate(s, v.id, 1));
        const same = yield* tx(create(s, "YYYY-NNNN", { id: v.id, nextNumber: 42 }));
        const lower = yield* Effect.flip(tx(create(s, "YYYY-NNNN", { id: v.id, nextNumber: 41 })));
        return [first, same.nextNumber, lower];
      }),
    );
    expect(exit).toEqual(
      Exit.succeed([
        "2026-0041",
        "2026-0042",
        Invalid.make({
          issues: [
            {
              path: ["nextNumber"],
              code: "numbering.pattern_invalid",
              params: { reason: "below_used", minimum: "42" },
            },
          ],
        }),
      ]),
    );
  });

  test("a configured next number must render within 20 characters", async () => {
    const exit = await scenario((s, tx) =>
      tx(create(s, "ABCDEFGHIJ-YYYY-NNNN", { nextNumber: 10_000 })),
    );
    expect(exit.pipe(withoutStackTrace)).toEqual(
      Exit.fail(
        Invalid.make({
          issues: [
            {
              path: ["nextNumber"],
              code: "numbering.pattern_invalid",
              params: { reason: "too_long" },
            },
          ],
        }),
      ),
    );
  });

  test("isDefault: true demotes the old default; unsetting the default or changing kind is illegal", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const a = yield* tx(create(s, "YYYY-NNNN"));
        const b = yield* tx(create(s, "B-YYYY-NNNN", { isDefault: true }));
        const views = yield* s.list(WORKSPACE_A, TODAY);
        const unset = yield* Effect.flip(
          tx(create(s, "B-YYYY-NNNN", { id: b.id, isDefault: false })),
        );
        const kind = yield* Effect.flip(
          tx(
            s.configure(
              WORKSPACE_A,
              { id: a.id, kind: "proforma", name: "x", pattern: "NNN" },
              TODAY,
            ),
          ),
        );
        const back = yield* tx(
          s.configure(
            WORKSPACE_A,
            { id: a.id, kind: "invoice", name: "A", pattern: "NNN", isDefault: true },
            TODAY,
          ),
        );
        return [
          EffectArray.map(views, (v) => [v.pattern, v.isDefault]),
          unset,
          kind,
          back.before?.isDefault,
          back.view.isDefault,
          (yield* s.resolve(WORKSPACE_A, "invoice")).id === a.id,
        ];
      }),
    );
    expect(exit).toEqual(
      Exit.succeed([
        [
          ["YYYY-NNNN", false],
          ["B-YYYY-NNNN", true],
        ],
        Conflict.make({ reason: "illegal_transition" }),
        Conflict.make({ reason: "illegal_transition" }),
        false,
        true,
        true,
      ]),
    );
  });

  test("another Workspace's series is NotFound", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const v = yield* tx(create(s, "NNN"));
        return yield* tx(
          s.configure(WORKSPACE_B, { id: v.id, kind: "invoice", name: "x", pattern: "NNN" }, TODAY),
        );
      }),
    );
    const error = Exit.findErrorOption(exit).pipe(Option.getOrUndefined);
    expect(error).toBeInstanceOf(NotFound);
  });

  test("ensureDefaults creates one default per listed kind, once", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        yield* tx(s.ensureDefaults(WORKSPACE_A, ["invoice", "proforma", "credit_note"]));
        yield* tx(s.ensureDefaults(WORKSPACE_A, ["invoice", "proforma", "credit_note"]));
        const series = yield* s.list(WORKSPACE_A, TODAY);
        return EffectArray.map(series, (v) => [v.kind, v.pattern, v.isDefault, v.nextNumber]);
      }),
    );
    expect(exit).toEqual(
      Exit.succeed([
        ["credit_note", "OD-YYYY-NNNN", true, "OD-2026-0001"],
        ["invoice", "YYYY-NNNN", true, "2026-0001"],
        ["proforma", "ZF-YYYY-NNNN", true, "ZF-2026-0001"],
      ]),
    );
  });
});

describe("default-series races (READ COMMITTED replays)", () => {
  test("an implicit default never demotes an explicit default committed meanwhile", async () => {
    // The create reads "no default" first; an explicit default B is already committed.
    let stale = false;
    const layer = hookedLayer({
      findDefault: (real) => {
        if (!stale) return real;
        stale = false;
        return Effect.succeedNone;
      },
    });
    const exit = await scenario(
      (s, tx) =>
        Effect.gen(function* () {
          const b = yield* tx(create(s, "B-YYYY-NNNN"));
          stale = true;
          const c = yield* tx(create(s, "C-YYYY-NNNN", { isDefault: false }));
          const views = yield* s.list(WORKSPACE_A, TODAY);
          return [
            b.isDefault,
            c.isDefault,
            EffectArray.map(views, (v) => [v.pattern, v.isDefault]),
          ];
        }),
      layer,
    );
    expect(exit).toEqual(
      Exit.succeed([
        true,
        false,
        [
          ["B-YYYY-NNNN", true],
          ["C-YYYY-NNNN", false],
        ],
      ]),
    );
  });

  test("ensureDefaults fails instead of succeeding without the kind's default", async () => {
    const layer = hookedLayer({
      insert: () =>
        Effect.fail(
          UniqueViolation.make({ collection: "numbering_series", constraint: "primary" }),
        ),
    });
    const exit = await scenario((s, tx) => tx(s.ensureDefaults(WORKSPACE_A, ["invoice"])), layer);
    expect(Exit.isFailure(exit)).toBe(true);
  });

  test("ensureDefaults accepts a default a concurrent creator committed first", async () => {
    let raced = false;
    const layer = hookedLayer({
      findDefault: (real) => {
        if (raced) return real;
        raced = true;
        return Effect.succeedNone;
      },
      insert: (row, real) =>
        row.isDefault
          ? Effect.fail(
              UniqueViolation.make({
                collection: "numbering_series",
                constraint: DEFAULT_PER_KIND,
              }),
            )
          : real,
    });
    const exit = await scenario((s, tx) => tx(s.ensureDefaults(WORKSPACE_A, ["invoice"])), layer);
    expect(exit).toEqual(Exit.succeed(undefined));
  });
});

describe("NumberingSeries.allocate", () => {
  test("a number past 20 characters is never reserved: the series is exhausted", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const v = yield* tx(create(s, `${EffectString.repeat(18)("A")}-N`, { nextNumber: 9 }));
        const ninth = yield* tx(allocate(s, v.id, 1));
        const tenth = yield* Effect.flip(tx(allocate(s, v.id, 2)));
        return [ninth, tenth, (yield* s.list(WORKSPACE_A, TODAY))[0]?.nextCounter];
      }),
    );
    expect(exit).toEqual(
      Exit.succeed([
        `${EffectString.repeat(18)("A")}-9`,
        Conflict.make({ reason: "illegal_transition", detail: "numbering.pattern_invalid" }),
        10,
      ]),
    );
  });

  test("the last counter in range is issued; the next attempt fails before reserving", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const v = yield* tx(create(s, "N", { nextNumber: 2_147_483_646 }));
        const last = yield* tx(allocate(s, v.id, 1));
        const after = yield* Effect.flip(tx(allocate(s, v.id, 2)));
        // Nothing was reserved for doc 2: its number can still be chosen manually.
        const manual = yield* tx(
          s.override({
            workspaceId: WORKSPACE_A,
            kind: "invoice",
            documentId: doc(2),
            number: "2147483647",
          }),
        );
        return [last, after, manual];
      }),
    );
    expect(exit).toEqual(
      Exit.succeed([
        "2147483646",
        Conflict.make({ reason: "illegal_transition", detail: "numbering.pattern_invalid" }),
        "2147483647",
      ]),
    );
  });

  test("skipping a reserved number cannot push the number past 20 characters", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const v = yield* tx(create(s, `${EffectString.repeat(18)("A")}-N`, { nextNumber: 9 }));
        yield* tx(
          s.override({
            workspaceId: WORKSPACE_A,
            kind: "invoice",
            documentId: doc(9),
            number: `${EffectString.repeat(18)("A")}-9`,
          }),
        );
        return yield* Effect.flip(tx(allocate(s, v.id, 1)));
      }),
    );
    expect(exit).toEqual(
      Exit.succeed(
        Conflict.make({ reason: "illegal_transition", detail: "numbering.pattern_invalid" }),
      ),
    );
  });

  test("a pattern edit must fit the counter it inherits", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const v = yield* tx(create(s, "YYYY-NNN", { nextNumber: 100 }));
        return yield* Effect.flip(
          tx(create(s, `${EffectString.repeat(13)("A")}-YYYY-N`, { id: v.id })),
        );
      }),
    );
    expect(exit).toEqual(
      Exit.succeed(
        Invalid.make({
          issues: [
            {
              path: ["pattern"],
              code: "numbering.pattern_invalid",
              params: { reason: "too_long" },
            },
          ],
        }),
      ),
    );
  });

  test("monotonic per series and period; yearly and monthly resets", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const y = yield* tx(create(s, "YYYY-NNNN"));
        const m = yield* tx(create(s, "YYMM-NNN"));
        return [
          yield* tx(allocate(s, y.id, 1)),
          yield* tx(allocate(s, y.id, 2)),
          yield* tx(allocate(s, y.id, 3, IsoDate.make("2027-01-04"))),
          yield* tx(allocate(s, m.id, 4, IsoDate.make("2026-11-30"))),
          yield* tx(allocate(s, m.id, 5, IsoDate.make("2026-12-01"))),
          yield* tx(allocate(s, m.id, 6, IsoDate.make("2026-12-02"))),
        ];
      }),
    );
    expect(exit).toEqual(
      Exit.succeed(["2026-0001", "2026-0002", "2027-0001", "2611-001", "2612-001", "2612-002"]),
    );
  });

  test("a rolled-back issue leaves no gap", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const v = yield* tx(create(s, "YYYY-NNNN"));
        const failed = yield* Effect.flip(
          tx(Effect.andThen(allocate(s, v.id, 1), Effect.fail("issue failed later" as const))),
        );
        return [
          failed,
          yield* tx(allocate(s, v.id, 2)),
          (yield* s.list(WORKSPACE_A, TODAY))[0]?.nextNumber,
        ];
      }),
    );
    expect(exit).toEqual(Exit.succeed(["issue failed later", "2026-0001", "2026-0002"]));
  });

  test("a series of another kind or Workspace is NotFound", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const v = yield* tx(create(s, "NNN"));
        const otherKind = yield* Effect.flip(
          tx(
            s.allocate({
              workspaceId: WORKSPACE_A,
              kind: "proforma",
              seriesId: v.id,
              documentId: doc(1),
              issuedOn: TODAY,
            }),
          ),
        );
        const otherWs = yield* Effect.flip(
          tx(
            s.allocate({
              workspaceId: WORKSPACE_B,
              kind: "invoice",
              seriesId: v.id,
              documentId: doc(1),
              issuedOn: TODAY,
            }),
          ),
        );
        return [otherKind, otherWs];
      }),
    );
    expect(exit).toMatchObject(Exit.succeed([expect.any(NotFound), expect.any(NotFound)]));
  });
});

describe("NumberingSeries.override (D4)", () => {
  test("reserved numbers are skipped; taken numbers conflict; old numbers are never reused", async () => {
    const exit = await scenario((s, tx) =>
      Effect.gen(function* () {
        const v = yield* tx(create(s, "YYYY-NNNN"));
        const first = yield* tx(allocate(s, v.id, 1)); // 2026-0001 for doc 1
        // Doc 1 moves to a manual number ahead of the counter.
        const manual = yield* tx(
          s.override({
            workspaceId: WORKSPACE_A,
            kind: "invoice",
            documentId: doc(1),
            number: " 2026-0002 ",
          }),
        );
        const second = yield* tx(allocate(s, v.id, 2)); // skips the reserved 2026-0002
        const taken = yield* Effect.flip(
          tx(
            s.override({
              workspaceId: WORKSPACE_A,
              kind: "invoice",
              documentId: doc(3),
              number: first,
            }),
          ),
        );
        // Same number is free for another kind.
        const otherKind = yield* tx(
          s.override({
            workspaceId: WORKSPACE_A,
            kind: "proforma",
            documentId: doc(4),
            number: first,
          }),
        );
        return [first, manual, second, taken, otherKind];
      }),
    );
    expect(exit).toEqual(
      Exit.succeed([
        "2026-0001",
        "2026-0002",
        "2026-0003",
        Conflict.make({ reason: "duplicate" }),
        "2026-0001",
      ]),
    );
  });

  test.each(SEEDS.slice(0, 40))(
    "property: allocations strictly increase and never collide with reservations (seed %i)",
    async (seed) => {
      const r = rng(seed);
      const exit = await scenario((s, tx) =>
        Effect.gen(function* () {
          const v = yield* tx(create(s, "NNNN"));
          const reserved = new Set<string>();
          const sequences: Array<number> = [];
          let documents = 0;
          for (let step = 0; step < 30; step++) {
            const roll = r.next();
            documents++;
            if (roll < 0.3) {
              const number = EffectString.padStart(4, "0")(String(r.int(1, 60)));
              const result = yield* Effect.result(
                tx(
                  s.override({
                    workspaceId: WORKSPACE_A,
                    kind: "invoice",
                    documentId: doc(documents),
                    number,
                  }),
                ),
              );
              if (result._tag === "Success") reserved.add(number);
              else if (!reserved.has(number))
                return `seed ${seed}: override of free ${number} failed`;
            } else if (roll < 0.4) {
              // An issue that rolls back must not consume a number.
              yield* Effect.flip(
                tx(Effect.andThen(allocate(s, v.id, documents), Effect.fail("rollback"))),
              );
            } else {
              const a = yield* tx(
                s.allocate({
                  workspaceId: WORKSPACE_A,
                  kind: "invoice",
                  seriesId: v.id,
                  documentId: doc(documents),
                  issuedOn: TODAY,
                }),
              );
              if (reserved.has(a.number)) return `seed ${seed}: ${a.number} reused`;
              const last = sequences.at(-1);
              if (last !== undefined && a.sequence <= last)
                return `seed ${seed}: ${a.sequence} after ${last}`;
              sequences.push(a.sequence);
              reserved.add(a.number);
            }
          }
          // Every counter value below the next one was issued or reserved (no gaps from rollbacks).
          const next = (yield* s.list(WORKSPACE_A, TODAY))[0]?.nextCounter ?? 0;
          for (let c = 1; c < next; c++) {
            if (!reserved.has(EffectString.padStart(4, "0")(String(c))))
              return `seed ${seed}: gap at ${c}`;
          }
          return "ok";
        }),
      );
      expect(exit).toEqual(Exit.succeed("ok"));
    },
  );
});

describe("NumberingSeries typed error propagation", () => {
  const storeDown = StoreUnavailable.make({ cause: "db_down" });

  const outage = () => Effect.fail(storeDown);

  test("the memory repository preserves table outages on reads and locks", async () => {
    const exit = await runTest(
      member("owner"),
      Effect.gen(function* () {
        const tables = yield* MemoryTables;
        const store = yield* CoreStore;
        const broken = MemoryTables.of({
          collection: (def) => ({
            ...tables.collection(def),
            get: outage,
            lock: outage,
            findUnique: outage,
            list: outage,
          }),
        });
        const id = NumberingSeriesId.make("01900000-0000-7000-8000-000000000099");
        return yield* Effect.gen(function* () {
          const repo = yield* NumberingSeriesRepo;
          return {
            get: yield* Effect.flip(repo.get(WORKSPACE_A, id)),
            lock: yield* Effect.flip(store.transaction(repo.lock(WORKSPACE_A, id))),
            findDefault: yield* Effect.flip(repo.findDefault(WORKSPACE_A, "invoice")),
            list: yield* Effect.flip(repo.list(WORKSPACE_A)),
          };
        }).pipe(
          Effect.provide(NumberingSeriesRepoMemory),
          Effect.provideService(MemoryTables, broken),
        );
      }),
    );
    expect(exit).toEqual(
      Exit.succeed({ get: storeDown, lock: storeDown, findDefault: storeDown, list: storeDown }),
    );
  });

  test("failed default demotion and series edits leave the original series intact", async () => {
    const exit = await scenario(
      (s, tx) =>
        Effect.gen(function* () {
          const original = yield* tx(create(s, "A-YYYY-NNNN"));
          const demote = yield* Effect.flip(tx(create(s, "B-YYYY-NNNN", { isDefault: true })));
          const edit = yield* Effect.flip(tx(create(s, "C-YYYY-NNNN", { id: original.id })));
          return { original, demote, edit, rows: yield* s.list(WORKSPACE_A, TODAY) };
        }),
      hookedLayer({ update: outage }),
    );
    if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
    expect(exit.value.demote).toEqual(storeDown);
    expect(exit.value.edit).toEqual(storeDown);
    expect(exit.value.rows).toEqual([exit.value.original]);
  });

  test("a store outage on retry after a default index race remains a typed failure", async () => {
    let attempts = 0;
    const layer = hookedLayer({
      insert: () =>
        ++attempts === 1
          ? Effect.fail(
              UniqueViolation.make({
                collection: "numbering_series",
                constraint: DEFAULT_PER_KIND,
              }),
            )
          : outage(),
    });
    const exit = await scenario((s, tx) => Effect.flip(tx(create(s, "YYYY-NNNN"))), layer);
    expect(exit).toEqual(Exit.succeed(storeDown));
    expect(attempts).toBe(2);
  });

  test("unavailable counters and reservations abort configuration, allocation and override", async () => {
    const exit = await runTest(
      member("owner"),
      Effect.gen(function* () {
        const store = yield* CoreStore;
        const real = yield* NumberingSeries;
        const tx = store.transaction;
        const original = yield* tx(create(real, "A-YYYY-NNNN"));
        const withStore = (overrides: Partial<CoreStoreService>) =>
          NumberingSeries.pipe(
            Effect.provide(Layer.fresh(NumberingSeriesLive)),
            Effect.provideService(CoreStore, { ...store, ...overrides }),
          );
        const reads = yield* withStore({ counters: { ...store.counters, peek: outage } });
        const list = yield* Effect.flip(reads.list(WORKSPACE_A, TODAY));
        const writes = yield* withStore({ counters: { ...store.counters, set: outage } });
        const configure = yield* create(writes, "B-YYYY-NNNN", { nextNumber: 9 }).pipe(
          tx,
          Effect.flip,
        );
        yield* tx(ensureDocumentRow(WORKSPACE_A, doc(1)));
        const reservations = yield* withStore({
          reservations: { ...store.reservations, tryReserve: outage },
        });
        const automatic = yield* allocate(reservations, original.id, 1).pipe(tx, Effect.flip);
        const manual = yield* reservations
          .override({
            workspaceId: WORKSPACE_A,
            kind: "invoice",
            documentId: doc(1),
            number: "MANUAL-1",
          })
          .pipe(tx, Effect.flip);
        const rows = yield* real.list(WORKSPACE_A, TODAY);
        const retry = yield* tx(allocate(real, original.id, 1));
        return { list, configure, automatic, manual, original, rows, retry };
      }).pipe(
        Effect.provide(NumberingSeriesLive.pipe(Layer.provideMerge(NumberingSeriesRepoMemory))),
      ),
    );
    if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
    const { rows, original, retry, ...errors } = exit.value;
    expect(errors).toEqual({
      list: storeDown,
      configure: storeDown,
      automatic: storeDown,
      manual: storeDown,
    });
    expect(rows).toEqual([original]);
    expect(retry).toBe(original.nextNumber);
  });

  test("override rejects invalid number strings with Invalid", async () => {
    const exit = await scenario((s, tx) =>
      Effect.flip(
        tx(
          s.override({
            workspaceId: WORKSPACE_A,
            kind: "invoice",
            documentId: doc(1),
            number: "",
          }),
        ),
      ),
    );
    expect(Exit.isSuccess(exit) && exit.value).toBeInstanceOf(Invalid);
  });

  test("NumberingSeriesRepoMemory.get fails with NotFound for an unknown series id", async () => {
    const exit = await runTest(
      member("owner"),
      Effect.gen(function* () {
        const repo = yield* NumberingSeriesRepo;
        const missingId = NumberingSeriesId.make("01900000-0000-7000-8000-000000000099");
        return yield* Effect.flip(repo.get(WORKSPACE_A, missingId));
      }).pipe(Effect.provide(NumberingSeriesRepoMemory)),
    );
    expect(Exit.isSuccess(exit) && exit.value).toBeInstanceOf(NotFound);
  });

  test("service operations propagate StoreUnavailable as typed StoreUnavailable", async () => {
    const exit = await runTest(
      member("owner"),
      Effect.gen(function* () {
        const failingRepo = {
          get: () => Effect.fail(storeDown),
          lock: () => Effect.fail(storeDown),
          findDefault: () => Effect.fail(storeDown),
          list: () => Effect.fail(storeDown),
          insert: () => Effect.fail(storeDown),
          update: () => Effect.fail(storeDown),
        };
        const withFailingRepo = <A, E>(eff: Effect.Effect<A, E, NumberingSeries>) =>
          eff.pipe(
            Effect.provide(Layer.fresh(NumberingSeriesLive)),
            Effect.provideService(NumberingSeriesRepo, failingRepo),
            Effect.flip,
          );

        const listErr = yield* NumberingSeries.pipe(
          Effect.flatMap((s) => s.list(WORKSPACE_A, TODAY)),
          withFailingRepo,
        );
        const ensureErr = yield* NumberingSeries.pipe(
          Effect.flatMap((s) => s.ensureDefaults(WORKSPACE_A, ["invoice"])),
          withFailingRepo,
        );
        const resolveErr = yield* NumberingSeries.pipe(
          Effect.flatMap((s) => s.resolve(WORKSPACE_A, "invoice")),
          withFailingRepo,
        );
        const configureErr = yield* NumberingSeries.pipe(
          Effect.flatMap((s) =>
            s.configure(
              WORKSPACE_A,
              {
                kind: "invoice",
                name: "Main",
                pattern: "YYYY-NNNN",
                isDefault: true,
                nextNumber: 1,
              },
              TODAY,
            ),
          ),
          withFailingRepo,
        );
        return [listErr, ensureErr, resolveErr, configureErr] as const;
      }).pipe(Effect.provide(NumberingTestLayer)),
    );
    expect(exit).toEqual(Exit.succeed([storeDown, storeDown, storeDown, storeDown]));
  });
});
