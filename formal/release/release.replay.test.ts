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
  return { releaseId, imageDigest: releaseId, revision: releaseId, inputs: {} };
}

const stable = manifest("stable");
const candidate = manifest("candidate");
const newer = manifest("newer");
const requiredSchema = new Map([
  [stable, 0],
  [candidate, 1],
  [newer, 1],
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
