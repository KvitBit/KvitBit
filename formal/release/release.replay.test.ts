// biome-ignore-all lint/suspicious/noMisplacedAssertion: The replay checks invariants at provider boundaries.
// biome-ignore-all lint/suspicious/noConditionalExpect: Model invariants apply in their specified phases.
import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  ReleaseError,
  type ReleaseLedger,
  type ReleaseManifest,
} from "../../infra/alchemy/src/release/ledger";
import {
  makeReleaseOrchestrator,
  type ReleasePorts,
} from "../../infra/alchemy/src/release/orchestrator";

function manifest(releaseId: string): ReleaseManifest {
  return {
    releaseId,
    imageDigest: releaseId,
    revision: releaseId,
    inputs: {},
    sourceSha: releaseId,
  };
}

const stable = manifest("stable");
const candidate = manifest("candidate");
const newer = manifest("newer");
const contracted = manifest("contracted");
// The model's Legacy: a history release the current graph cannot replay.
const legacy = manifest("legacy");
const requiredSchema = new Map([
  [stable, 0],
  [candidate, 1],
  [newer, 1],
  [contracted, 2],
  [legacy, 0],
]);

function idle(): ReleaseLedger {
  return {
    generation: "0",
    phase: "idle",
    lkgManifest: stable,
    candidateManifest: null,
    history: [],
  };
}

function fixture(initial = idle(), staged = initial.lkgManifest) {
  let ledger = initial;
  const smoke = new Map<"candidate" | "active", ReleaseManifest>();
  const state = {
    traffic: initial.lkgManifest,
    runners: staged,
    mail: staged,
    alchemy: staged,
    schema: requiredSchema.get(staged) ?? 0,
    snapshot: -1,
  };
  const events: string[] = [];

  function check() {
    expect(requiredSchema.get(state.traffic)).toBeLessThanOrEqual(state.schema);
    if (ledger.phase === "idle") {
      for (const service of [state.traffic, state.runners, state.mail, state.alchemy]) {
        expect(service).toEqual(ledger.lkgManifest);
      }
    }
    if (ledger.phase === "promoted") {
      expect(smoke.get("candidate")?.releaseId).toBe(ledger.candidateManifest?.releaseId);
      expect(ledger.candidateManifest).toEqual(state.runners);
    }
  }

  function step(event: string, update: () => void) {
    return Effect.sync(() => {
      const schema = state.schema;
      update();
      events.push(event);
      if (ledger.phase === "rolling_back" || event === "idle") expect(state.schema).toBe(schema);
      check();
    });
  }

  function converge(target: ReleaseManifest) {
    state.runners = target;
    state.mail = target;
    state.alchemy = target;
  }

  const ports: ReleasePorts = {
    ledger: {
      read: Effect.sync(() => ledger),
      write: (generation, next) =>
        Effect.suspend(() => {
          if (generation !== ledger.generation) {
            events.push("stale claim rejected");
            return ReleaseError.make({ message: "CAS conflict" });
          }
          return step(next.phase, () => {
            if (next.lkgManifest !== ledger.lkgManifest) {
              expect(smoke.get("active")).toEqual(next.lkgManifest);
            }
            ledger = { ...next, generation: String(Number(generation) + 1) };
          }).pipe(Effect.map(() => ledger));
        }),
    },
    snapshots: {
      create: () =>
        step("snapshot", () => {
          state.snapshot = state.schema;
        }),
    },
    migrations: {
      pending: (target) => Effect.succeed((requiredSchema.get(target) ?? 0) - state.schema),
      migrate: (target) =>
        step("migrate", () => {
          expect(state.snapshot).toBe(state.schema);
          state.schema = requiredSchema.get(target) ?? 0;
        }),
    },
    alchemy: {
      restorable: (target) =>
        target === legacy
          ? Effect.fail(ReleaseError.make({ message: "legacy cannot be replayed" }))
          : Effect.void,
      stage: (target, active) =>
        step("stage", () => {
          expect(state.traffic).toEqual(active);
          converge(target);
        }),
      activate: (target) =>
        step(`activate ${target.releaseId}`, () => {
          expect(ledger.candidateManifest).toEqual(target);
          if (ledger.phase === "rolling_out") expect(smoke.get("candidate")).toEqual(target);
          state.traffic = target;
          converge(target);
          smoke.delete("active");
        }),
    },
    convergence: {
      verify: (target) =>
        step("converge", () => {
          expect(state.runners).toEqual(target);
        }),
    },
    health: {
      candidate: (target) =>
        step("candidate smoke", () => {
          smoke.set("candidate", target);
        }),
      active: (target) =>
        step("active smoke", () => {
          expect(state.traffic).toEqual(target);
          smoke.set("active", target);
        }),
    },
    drift: { check: () => Effect.void },
  };
  check();
  return { ports, events, state, ledger: () => ledger };
}

test("Start → Snapshot → Migrate → Stage → Smoke → Promote → PostSmoke → Commit", async () => {
  const { ports, events, ledger } = fixture();
  await Effect.runPromise(makeReleaseOrchestrator(ports).deploy(candidate));
  expect(ledger()).toMatchObject({ phase: "idle", lkgManifest: candidate, history: [stable] });
  expect(events).toEqual([
    "rolling_out",
    "snapshot",
    "migrate",
    "stage",
    "converge",
    "candidate smoke",
    "activate candidate",
    "promoted",
    "converge",
    "active smoke",
    "idle",
  ]);
});

test("candidate smoke failure → Fail → Restore → FinishRollback preserves expanded schema", async () => {
  const { ports, events, ledger, state } = fixture();
  const orchestrator = makeReleaseOrchestrator({
    ...ports,
    health: {
      ...ports.health,
      candidate: () => ReleaseError.make({ message: "candidate unhealthy" }),
    },
  });
  await expect(orchestrator.deploy(candidate).pipe(Effect.runPromise)).rejects.toThrow(
    "candidate unhealthy",
  );
  expect(events).toEqual([
    "rolling_out",
    "snapshot",
    "migrate",
    "stage",
    "converge",
    "rolling_back",
    "activate stable",
    "converge",
    "active smoke",
    "idle",
  ]);
  expect(ledger().lkgManifest).toEqual(stable);
  expect(state.schema).toBe(1);
});

test("Crash before Promote → Heal → Restore → FinishRollback", async () => {
  const { ports, events, state } = fixture(
    {
      ...idle(),
      phase: "rolling_out",
      generation: "1",
      candidateManifest: candidate,
    },
    candidate,
  );
  const result = await Effect.runPromise(makeReleaseOrchestrator(ports).rollback());
  expect(events).toEqual(["rolling_back", "activate stable", "converge", "active smoke", "idle"]);
  expect(result.lkgManifest).toEqual(stable);
  expect(state.schema).toBe(1);
});

test("ManualRollback → Restore → Crash → Heal repeats the persisted historical target", async () => {
  const { ports, events, ledger, state } = fixture({
    ...idle(),
    lkgManifest: newer,
    history: [candidate, stable],
  });
  const interrupted = makeReleaseOrchestrator({
    ...ports,
    health: {
      ...ports.health,
      active: () => ReleaseError.make({ message: "cleanup interrupted before active smoke" }),
    },
  });
  await expect(interrupted.rollback(stable.releaseId).pipe(Effect.runPromise)).rejects.toThrow(
    "cleanup interrupted before active smoke",
  );
  expect(ledger()).toMatchObject({
    phase: "rolling_back",
    candidateManifest: stable,
    lkgManifest: newer,
  });
  const result = await Effect.runPromise(makeReleaseOrchestrator(ports).rollback());
  expect(events).toEqual([
    "rolling_back",
    "activate stable",
    "converge",
    "activate stable",
    "converge",
    "active smoke",
    "idle",
  ]);
  expect(result.history).toEqual([newer, candidate]);
  expect(result.rollbackExclusions).toEqual([newer.releaseId]);
  expect(state.schema).toBe(1);
});

test("idle ManualRollback selects the first eligible historical release", async () => {
  const { ports, events, state } = fixture({
    ...idle(),
    lkgManifest: candidate,
    history: [newer, stable],
    rollbackExclusions: [newer.releaseId],
  });
  const result = await Effect.runPromise(makeReleaseOrchestrator(ports).rollback());
  expect(result.lkgManifest).toEqual(stable);
  expect(result.history).toEqual([candidate, newer]);
  expect(events).toEqual(["rolling_back", "activate stable", "converge", "active smoke", "idle"]);
  expect(state.schema).toBe(1);
});

test("ManualRollback never selects Legacy: explicit is refused, default takes the next eligible", async () => {
  const { ports, events, ledger } = fixture({
    ...idle(),
    lkgManifest: candidate,
    history: [legacy, stable],
  });
  const orchestrator = makeReleaseOrchestrator(ports);
  await expect(orchestrator.rollback(legacy.releaseId).pipe(Effect.runPromise)).rejects.toThrow(
    "legacy cannot be replayed",
  );
  expect(events).toEqual([]);
  expect(ledger()).toMatchObject({ phase: "idle", generation: "0", lkgManifest: candidate });

  const result = await Effect.runPromise(orchestrator.rollback());
  expect(result.lkgManifest).toEqual(stable);
  expect(events).toEqual(["rolling_back", "activate stable", "converge", "active smoke", "idle"]);
  await expect(orchestrator.rollback().pipe(Effect.runPromise)).rejects.toThrow(
    "legacy cannot be replayed",
  );
});

test("Observe → competing generation advances → stale Start is rejected", async () => {
  const { ports, ledger, events } = fixture();
  const orchestrator = makeReleaseOrchestrator({
    ...ports,
    drift: {
      check: () => ports.ledger.write(ledger().generation, ledger()).pipe(Effect.asVoid),
    },
  });
  await expect(orchestrator.deploy(candidate).pipe(Effect.runPromise)).rejects.toThrow(
    "CAS conflict",
  );
  expect(ledger()).toEqual({ ...idle(), generation: "1" });
  expect(events).toEqual(["idle", "stale claim rejected"]);
});

function contractionFixture() {
  const replay = fixture({
    ...idle(),
    lkgManifest: candidate,
    history: [stable],
    promotedAt: { [candidate.releaseId]: 0 },
  });
  const lineage = [stable.releaseId, candidate.releaseId, contracted.releaseId];
  const ports: ReleasePorts = {
    ...replay.ports,
    isAncestor: (ancestor, descendant) =>
      Effect.succeed(
        lineage.includes(ancestor) && lineage.indexOf(ancestor) <= lineage.indexOf(descendant),
      ),
    migrations: {
      ...replay.ports.migrations,
      preflight: () =>
        Effect.succeed({ pending: 1, contractionPrerequisites: [candidate.releaseId] }),
    },
  };
  return { ...replay, ports };
}

test("contraction claim persists the floor before migration and keeps the compatible historical target", async () => {
  const { ports, ledger } = contractionFixture();
  const orchestrator = makeReleaseOrchestrator({
    ...ports,
    migrations: {
      ...ports.migrations,
      migrate: (target) =>
        Effect.sync(() => {
          expect(ledger().minRollbackSourceSha).toBe(candidate.sourceSha);
        }).pipe(Effect.andThen(ports.migrations.migrate(target))),
    },
  });

  await orchestrator.deploy(contracted).pipe(Effect.runPromise);
  await expect(orchestrator.rollback(stable.releaseId).pipe(Effect.runPromise)).rejects.toThrow(
    "absent from eligible release history",
  );
  expect((await orchestrator.rollback().pipe(Effect.runPromise)).lkgManifest).toEqual(candidate);
  expect(ledger().minRollbackSourceSha).toBe(candidate.sourceSha);
});

test("migration failure after applying the contraction preserves the schema and floor", async () => {
  const { ports, ledger, state } = contractionFixture();
  const orchestrator = makeReleaseOrchestrator({
    ...ports,
    migrations: {
      ...ports.migrations,
      migrate: (target) =>
        ports.migrations
          .migrate(target)
          .pipe(
            Effect.andThen(Effect.fail(ReleaseError.make({ message: "lost migration response" }))),
          ),
    },
  });

  await expect(orchestrator.deploy(contracted).pipe(Effect.runPromise)).rejects.toThrow(
    "lost migration response",
  );
  expect(ledger()).toMatchObject({
    phase: "idle",
    lkgManifest: candidate,
    minRollbackSourceSha: candidate.sourceSha,
  });
  expect(state.schema).toBe(2);
  await expect(orchestrator.rollback().pipe(Effect.runPromise)).rejects.toThrow(
    "absent from eligible release history",
  );
  await expect(orchestrator.rollback(stable.releaseId).pipe(Effect.runPromise)).rejects.toThrow(
    "absent from eligible release history",
  );
});
