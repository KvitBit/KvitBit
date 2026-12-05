import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { ReleaseError, type ReleaseLedger, type ReleaseManifest } from "../src/release/ledger";
import { makeReleaseOrchestrator, type ReleasePorts } from "../src/release/orchestrator";

const manifest = (releaseId: string): ReleaseManifest => ({
  releaseId,
  imageDigest: releaseId,
  revision: releaseId,
  inputs: {},
});

const stable = manifest("stable");
const candidate = manifest("candidate");

function harness(initial?: ReleaseLedger) {
  let ledger: ReleaseLedger = initial ?? {
    generation: "1",
    phase: "idle",
    lkgManifest: stable,
    candidateManifest: null,
    history: [],
  };
  const events: string[] = [];
  const record = (event: string) =>
    Effect.sync(() => {
      events.push(event);
    });
  const ports: ReleasePorts = {
    ledger: {
      read: Effect.sync(() => ledger),
      write: (generation, state) =>
        Effect.suspend(() => {
          if (generation !== ledger.generation)
            return Effect.fail(ReleaseError.make({ message: "CAS conflict" }));
          events.push(state.phase);
          ledger = { ...state, generation: String(Number(generation) + 1) };
          return Effect.succeed(ledger);
        }),
    },
    snapshots: { create: () => record("snapshot") },
    migrations: { pending: () => Effect.succeed(1), migrate: () => record("migrate") },
    alchemy: {
      stage: () => record("stage"),
      activate: (release) => record(`activate:${release.releaseId}`),
    },
    convergence: { verify: () => record("converge") },
    health: { candidate: () => record("candidate-smoke"), active: () => record("active-smoke") },
    drift: { check: () => record("drift") },
  };
  return { events, ports, ledger: () => ledger };
}

test("deploys through a candidate and saves the previous release for rollback", async () => {
  const { events, ports } = harness();
  const orchestrator = makeReleaseOrchestrator(ports);
  const deployed = await orchestrator.deploy(candidate).pipe(Effect.runPromise);
  expect(deployed.lkgManifest).toEqual(candidate);
  expect(events).toEqual([
    "drift",
    "rolling_out",
    "snapshot",
    "migrate",
    "stage",
    "converge",
    "candidate-smoke",
    "activate:candidate",
    "promoted",
    "active-smoke",
    "idle",
  ]);
  const restored = await Effect.runPromise(orchestrator.rollback());
  expect(restored.lkgManifest).toEqual(stable);
  expect(restored.history).toEqual([candidate]);
});

test("restores the last known good release when post-shift smoke fails", async () => {
  const fixture = harness();
  const orchestrator = makeReleaseOrchestrator({
    ...fixture.ports,
    health: {
      ...fixture.ports.health,
      active: (release) =>
        release === candidate
          ? Effect.fail(ReleaseError.make({ message: "smoke failed" }))
          : Effect.void,
    },
  });
  await expect(orchestrator.deploy(candidate).pipe(Effect.runPromise)).rejects.toThrow(
    "smoke failed",
  );
  expect(fixture.ledger()).toMatchObject({ phase: "idle", lkgManifest: stable });
  expect(fixture.events).toContain("activate:stable");
});

test("resumes a crashed manual rollback before checking a new deployment", async () => {
  const fixture = harness({
    generation: "1",
    phase: "rolling_back",
    lkgManifest: candidate,
    candidateManifest: stable,
    history: [stable],
  });
  const orchestrator = makeReleaseOrchestrator(fixture.ports);
  await Effect.runPromise(orchestrator.deploy(stable));
  expect(fixture.events).toEqual(["activate:stable", "converge", "active-smoke", "idle", "drift"]);
});

test("keeps the recovery target when automatic rollback also fails", async () => {
  const fixture = harness();
  const orchestrator = makeReleaseOrchestrator({
    ...fixture.ports,
    alchemy: {
      stage: () => Effect.fail(ReleaseError.make({ message: "stage failed" })),
      activate: () => Effect.fail(ReleaseError.make({ message: "restore failed" })),
    },
  });
  await expect(orchestrator.deploy(candidate).pipe(Effect.runPromise)).rejects.toThrow(
    "Release and recovery failed",
  );
  expect(fixture.ledger()).toMatchObject({
    phase: "rolling_back",
    candidateManifest: stable,
    lkgManifest: stable,
  });
  const recovered = await makeReleaseOrchestrator(fixture.ports)
    .deploy(candidate)
    .pipe(Effect.runPromise);
  expect(fixture.events.indexOf("activate:stable")).toBeLessThan(
    fixture.events.lastIndexOf("stage"),
  );
  expect(recovered.lkgManifest).toEqual(candidate);
});

test("skips the snapshot and migration when no migrations are pending", async () => {
  const fixture = harness();
  await makeReleaseOrchestrator({
    ...fixture.ports,
    migrations: { ...fixture.ports.migrations, pending: () => Effect.succeed(0) },
  })
    .deploy(candidate)
    .pipe(Effect.runPromise);
  expect(fixture.events).not.toContain("snapshot");
  expect(fixture.events).not.toContain("migrate");
});

test("leaves the ledger idle when candidate preflight fails", async () => {
  const fixture = harness();
  const orchestrator = makeReleaseOrchestrator({
    ...fixture.ports,
    drift: {
      check: (active, proposed) =>
        Effect.sync(() => {
          expect(active).toEqual(stable);
          expect(proposed).toEqual(candidate);
        }).pipe(Effect.andThen(ReleaseError.make({ message: "unsafe Alchemy plan" }))),
    },
  });
  await expect(orchestrator.deploy(candidate).pipe(Effect.runPromise)).rejects.toThrow(
    "unsafe Alchemy plan",
  );
  expect(fixture.ledger()).toMatchObject({ generation: "1", phase: "idle" });
  expect(fixture.events).toEqual([]);
});

test("finishes an interrupted rollback without immediately changing the target again", async () => {
  const fixture = harness({
    generation: "1",
    phase: "rolling_back",
    lkgManifest: candidate,
    candidateManifest: stable,
    history: [stable],
  });
  const result = await makeReleaseOrchestrator(fixture.ports).rollback().pipe(Effect.runPromise);
  expect(result.lkgManifest).toEqual(stable);
  expect(fixture.events).toEqual(["activate:stable", "converge", "active-smoke", "idle"]);
});
