import { expect, test } from "bun:test";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Str from "effect/String";
import * as TestClock from "effect/testing/TestClock";
import { makeConvergence } from "../src/release/convergence";
import { ReleaseError, type ReleaseLedger, type ReleaseManifest } from "../src/release/ledger";
import { contractionSourceRefs, discoverMigrationFiles } from "../src/release/migration-contracts";
import {
  isSourceAncestor,
  migrationHash,
  migrationTimestamp,
  pendingDrizzleFiles,
  resolveSourceSha,
} from "../src/release/migrations";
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
      restorable: () => Effect.void,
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
    "converge",
    "active-smoke",
    "idle",
  ]);
  const restored = await orchestrator.rollback().pipe(Effect.runPromise);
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
      restorable: () => Effect.void,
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

test("confirms successful CAS transitions after their acknowledgements are lost", async () => {
  const fixture = harness();
  const orchestrator = makeReleaseOrchestrator({
    ...fixture.ports,
    ledger: {
      ...fixture.ports.ledger,
      write: (generation, state) =>
        fixture.ports.ledger
          .write(generation, state)
          .pipe(Effect.andThen(ReleaseError.make({ message: "CAS reply lost" }))),
    },
  });
  const result = await orchestrator.deploy(candidate).pipe(Effect.runPromise);
  expect(result.phase).toBe("idle");
  expect(result.lkgManifest).toEqual(candidate);
  expect(fixture.events).not.toContain("rolling_back");
});

test("rolls back after a defect during staging", async () => {
  const fixture = harness();
  const orchestrator = makeReleaseOrchestrator({
    ...fixture.ports,
    alchemy: { ...fixture.ports.alchemy, stage: () => Effect.die("staging defect") },
  });
  await expect(orchestrator.deploy(candidate).pipe(Effect.runPromise)).rejects.toThrow(
    "staging defect",
  );
  expect(fixture.ledger()).toMatchObject({ phase: "idle", lkgManifest: stable });
});

test("default rollback steps through older healthy releases without reactivating a rejected release", async () => {
  const fixture = harness({
    generation: "1",
    phase: "idle",
    lkgManifest: manifest("newest"),
    candidateManifest: null,
    history: [candidate, stable],
  });
  const orchestrator = makeReleaseOrchestrator(fixture.ports);
  expect((await orchestrator.rollback().pipe(Effect.runPromise)).lkgManifest).toEqual(candidate);
  expect((await orchestrator.rollback().pipe(Effect.runPromise)).lkgManifest).toEqual(stable);
  await expect(orchestrator.rollback().pipe(Effect.runPromise)).rejects.toThrow("absent");
  expect(
    (await orchestrator.rollback("newest").pipe(Effect.runPromise)).lkgManifest.releaseId,
  ).toBe("newest");
});

const newestRefusal = /^pre-split-newer is not restorable$/;

test("rollback refuses a release the current graph cannot restore before claiming the ledger", async () => {
  const legacy = manifest("pre-split-newer");
  const fixture = harness({
    generation: "1",
    phase: "idle",
    lkgManifest: manifest("newest"),
    candidateManifest: null,
    history: [legacy, candidate, manifest("pre-split-older")],
  });
  const orchestrator = makeReleaseOrchestrator({
    ...fixture.ports,
    alchemy: {
      ...fixture.ports.alchemy,
      restorable: (release) =>
        Str.startsWith("pre-split")(release.releaseId)
          ? Effect.fail(ReleaseError.make({ message: `${release.releaseId} is not restorable` }))
          : Effect.void,
    },
  });

  await expect(orchestrator.rollback(legacy.releaseId).pipe(Effect.runPromise)).rejects.toThrow(
    newestRefusal,
  );
  expect(fixture.events).toEqual([]);
  expect(fixture.ledger().generation).toBe("1");

  // A default rollback passes over the newest history entry when it cannot be restored.
  expect((await orchestrator.rollback().pipe(Effect.runPromise)).lkgManifest).toEqual(candidate);
  expect(fixture.events).toEqual([
    "rolling_back",
    "activate:candidate",
    "converge",
    "active-smoke",
    "idle",
  ]);

  // With only unrestorable releases left, the refusal names the newest one.
  fixture.events.length = 0;
  await expect(orchestrator.rollback().pipe(Effect.runPromise)).rejects.toThrow(newestRefusal);
  expect(fixture.events).toEqual([]);
});

test.each(["rolling_out", "promoted"] as const)(
  "recovers %s before starting a new deployment",
  async (phase) => {
    const fixture = harness({
      generation: "1",
      phase,
      lkgManifest: stable,
      candidateManifest: candidate,
      history: [],
    });
    const next = manifest("next");
    await makeReleaseOrchestrator(fixture.ports).deploy(next).pipe(Effect.runPromise);
    expect(fixture.events.slice(0, 6)).toEqual([
      "rolling_back",
      "activate:stable",
      "converge",
      "active-smoke",
      "idle",
      "drift",
    ]);
    expect(fixture.ledger().lkgManifest).toEqual(next);
  },
);

test("never rolls back a transition owned by another operation", async () => {
  const fixture = harness();
  const orchestrator = makeReleaseOrchestrator({
    ...fixture.ports,
    alchemy: {
      ...fixture.ports.alchemy,
      stage: () =>
        fixture.ports.ledger.read.pipe(
          Effect.flatMap((ledger) =>
            fixture.ports.ledger.write(ledger.generation, {
              ...ledger,
              operationId: "foreign-operation",
            }),
          ),
          Effect.andThen(ReleaseError.make({ message: "stage lost ownership" })),
        ),
    },
  });
  await expect(orchestrator.deploy(candidate).pipe(Effect.runPromise)).rejects.toThrow(
    "changed ownership",
  );
  expect(fixture.events).not.toContain("activate:stable");
  expect(fixture.ledger().operationId).toBe("foreign-operation");
});

test("binds a release ID to its first accepted manifest even after rollback", async () => {
  const fixture = harness();
  const failStaging = makeReleaseOrchestrator({
    ...fixture.ports,
    alchemy: { ...fixture.ports.alchemy, stage: () => Effect.die("staging defect") },
  });
  await expect(failStaging.deploy(candidate).pipe(Effect.runPromise)).rejects.toThrow(
    "staging defect",
  );
  const release = makeReleaseOrchestrator(fixture.ports);
  await expect(
    release.deploy({ ...candidate, imageDigest: "changed" }).pipe(Effect.runPromise),
  ).rejects.toThrow("Release ID already identifies a different manifest");
  const retried = await release.deploy(candidate).pipe(Effect.runPromise);
  expect(retried.lkgManifest).toEqual(candidate);
});

test("explicit adopt() finishes a seeded adopting ledger via strict adoption and commits idle", async () => {
  const fixture = harness({
    generation: "1",
    phase: "adopting",
    lkgManifest: stable,
    candidateManifest: stable,
    history: [],
  });
  const result = await makeReleaseOrchestrator({
    ...fixture.ports,
    alchemy: {
      ...fixture.ports.alchemy,
      adopt: () =>
        Effect.sync(() => {
          expect(fixture.ledger().phase).toBe("adopting");
          fixture.events.push("strict-adoption");
        }),
    },
  })
    .adopt(stable)
    .pipe(Effect.runPromise);
  expect(fixture.events).toEqual(["strict-adoption", "converge", "active-smoke", "idle"]);
  expect(result.phase).toBe("idle");
  expect(result.candidateManifest).toBeNull();
});

test.each(["rolling_out", "promoted"] as const)(
  "preserves the candidate identity of a legacy %s release before recovery",
  async (phase) => {
    const fixture = harness({
      generation: "1",
      phase,
      lkgManifest: stable,
      candidateManifest: candidate,
      history: [],
    });
    const orchestrator = makeReleaseOrchestrator(fixture.ports);
    await expect(
      orchestrator.deploy({ ...candidate, imageDigest: "changed" }).pipe(Effect.runPromise),
    ).rejects.toThrow("Release ID already identifies a different manifest");
    expect(fixture.ledger()).toMatchObject({
      phase: "idle",
      lkgManifest: stable,
      attemptedReleases: [candidate],
    });
  },
);

test("recovery finishes an interrupted adopting ledger via strict adoption until convergence", async () => {
  const fixture = harness({
    generation: "1",
    phase: "adopting",
    lkgManifest: stable,
    candidateManifest: stable,
    history: [],
  });
  const result = await makeReleaseOrchestrator({
    ...fixture.ports,
    alchemy: {
      ...fixture.ports.alchemy,
      adopt: () =>
        Effect.sync(() => {
          fixture.events.push("strict-adoption");
        }),
    },
  })
    .rollback(stable.releaseId)
    .pipe(Effect.runPromise);
  expect(fixture.events).toEqual(["strict-adoption", "converge", "active-smoke", "idle"]);
  expect(result.phase).toBe("idle");
});

test("an incomplete declared runner fleet blocks promotion and the LKG commit", async () => {
  const fixture = harness();
  const actualConvergence = await makeConvergence({
    stage: "prod",
    project: "fixture",
    region: "fixture",
    shell: () => Effect.succeed("kvitbit-prod-runner-0"),
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
  const twoRunners = { ...candidate, inputs: { KVITBIT_RUNNER_COUNT: "2" } };
  const orchestrator = makeReleaseOrchestrator({
    ...fixture.ports,
    convergence: {
      verify: (selected) =>
        selected.releaseId === candidate.releaseId
          ? actualConvergence.verify(selected).pipe(
              Effect.provideService(
                ConfigProvider.ConfigProvider,
                ConfigProvider.fromEnv({
                  env: { ...selected.inputs, KVITBIT_GCP_ZONE: "fixture" },
                }),
              ),
            )
          : Effect.void,
    },
  });
  await expect(orchestrator.deploy(twoRunners).pipe(Effect.runPromise)).rejects.toThrow(
    "Deployed Kvitbit runners differ",
  );
  expect(fixture.events).not.toContain("activate:candidate");
  expect(fixture.ledger()).toMatchObject({ phase: "idle", lkgManifest: stable });
});

const prerequisiteSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const candidateSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const descendantSha = "dddddddddddddddddddddddddddddddddddddddd";
const unknownSha = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const compatible = { ...stable, sourceSha: prerequisiteSha };
const contraction = { ...candidate, sourceSha: candidateSha };
const old = manifest("old");
const oneDay = 24 * 60 * 60 * 1000;

function contractionHarness(
  promotedAt: number,
  active: ReleaseManifest = compatible,
  history: readonly ReleaseManifest[] = [old],
  earlier: Readonly<Record<string, number>> = {},
) {
  const fixture = harness({
    generation: "1",
    phase: "idle",
    lkgManifest: active,
    candidateManifest: null,
    history,
    promotedAt: { ...earlier, [active.releaseId]: promotedAt },
  });
  const ancestry: [string, string][] = [];
  const ports: ReleasePorts = {
    ...fixture.ports,
    isAncestor: (ancestor, descendant) => {
      ancestry.push([ancestor, descendant]);
      if (descendant === unknownSha)
        return Effect.fail(ReleaseError.make({ message: "Not a valid commit" }));
      return Effect.succeed(
        ancestor === prerequisiteSha && [candidateSha, descendantSha].includes(descendant),
      );
    },
    migrations: {
      ...fixture.ports.migrations,
      preflight: () => Effect.succeed({ pending: 1, contractionPrerequisites: [prerequisiteSha] }),
    },
  };
  return { ...fixture, ports, ancestry };
}

const deployAt = (now: number, ports: ReleasePorts) =>
  Effect.andThen(TestClock.setTime(now), makeReleaseOrchestrator(ports).deploy(contraction)).pipe(
    Effect.provide(TestClock.layer()),
    Effect.runPromise,
  );

test("contraction is blocked before the exact soak boundary without claiming the ledger", async () => {
  const { events, ports, ledger } = contractionHarness(1);
  const orchestrator = makeReleaseOrchestrator(ports);
  await expect(
    Effect.andThen(TestClock.setTime(oneDay), orchestrator.deploy(contraction)).pipe(
      Effect.provide(TestClock.layer()),
      Effect.runPromise,
    ),
  ).rejects.toThrow("needs 24 hours");
  expect(events).toEqual(["drift"]);
  expect(ledger().generation).toBe("1");
});

test("contraction allows the exact soak boundary and excludes older rollback targets", async () => {
  const { ports } = contractionHarness(0);
  const orchestrator = makeReleaseOrchestrator(ports);
  const deployed = await Effect.andThen(
    TestClock.setTime(oneDay),
    orchestrator.deploy(contraction),
  ).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  expect(deployed.minRollbackSourceSha).toBe(prerequisiteSha);
  expect(deployed.promotedAt?.[contraction.releaseId]).toBe(oneDay);
  await expect(orchestrator.rollback(old.releaseId).pipe(Effect.runPromise)).rejects.toThrow(
    "eligible release history",
  );
  const restored = await orchestrator.rollback().pipe(Effect.runPromise);
  expect(restored.lkgManifest).toEqual(compatible);
  expect(restored.promotedAt).toEqual({});
  await expect(orchestrator.rollback().pipe(Effect.runPromise)).rejects.toThrow(
    "eligible release history",
  );
});

test("exact prerequisite match soaks without an ancestry lookup", async () => {
  const { ports, ancestry } = contractionHarness(0);
  await deployAt(oneDay, ports);
  // Only the candidate floor check needs ancestry; the LKG matches the prerequisite exactly.
  expect(ancestry).toEqual([[prerequisiteSha, candidateSha]]);
});

test("a promoted descendant of the prerequisite soaks after exactly 24 hours", async () => {
  const descendant = { ...stable, sourceSha: descendantSha };
  const early = contractionHarness(1, descendant);
  await expect(deployAt(oneDay, early.ports)).rejects.toThrow("needs 24 hours");
  expect(early.events).toEqual(["drift"]);

  const soaked = contractionHarness(0, descendant);
  const deployed = await deployAt(oneDay, soaked.ports);
  expect(deployed.minRollbackSourceSha).toBe(prerequisiteSha);
  expect(soaked.ancestry).toContainEqual([prerequisiteSha, descendantSha]);
});

test("a soaked history release satisfies the soak while a newer LKG is still soaking", async () => {
  const prior = { ...manifest("prior"), sourceSha: prerequisiteSha };
  const descendant = { ...stable, sourceSha: descendantSha };
  const { ports } = contractionHarness(1, descendant, [prior, old], { [prior.releaseId]: 0 });
  const deployed = await deployAt(oneDay, ports);
  expect(deployed.minRollbackSourceSha).toBe(prerequisiteSha);
});

test("soak skips adopt manifests and releases whose ancestry is unknown", async () => {
  const adopted = contractionHarness(0, stable);
  await expect(deployAt(oneDay, adopted.ports)).rejects.toThrow("needs 24 hours");
  expect(adopted.ancestry).toEqual([]);

  const missing = { ...stable, sourceSha: unknownSha };
  const unknown = contractionHarness(0, missing);
  await expect(deployAt(oneDay, unknown.ports)).rejects.toThrow("needs 24 hours");
  expect(unknown.ancestry).toEqual([[prerequisiteSha, unknownSha]]);
});

test("force bypasses soak but still requires serving code at or above the floor", async () => {
  const tooEarly = contractionHarness(1);
  const orchestrator = makeReleaseOrchestrator(tooEarly.ports);
  const deployed = await Effect.andThen(
    TestClock.setTime(oneDay),
    orchestrator.deploy(contraction, { forceContract: true }),
  ).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  expect(deployed.minRollbackSourceSha).toBe(prerequisiteSha);

  const unsafe = contractionHarness(1, {
    ...old,
    sourceSha: "cccccccccccccccccccccccccccccccccccccccc",
  });
  await expect(
    makeReleaseOrchestrator(unsafe.ports)
      .deploy(contraction, { forceContract: true })
      .pipe(Effect.runPromise),
  ).rejects.toThrow("before the schema rollback horizon");
  expect(unsafe.events).toEqual(["drift"]);
});

test("release discovery follows bare Drizzle timestamps and same-line contracts", () => {
  expect(migrationTimestamp("/db/drizzle/20260101000000/migration.sql")).toBe(
    Date.parse("2026-01-01T00:00:00Z"),
  );
  const laterSql = `CREATE TABLE "later" ("id" int);\n`;
  const earlierSql = `CREATE TABLE "earlier" ("id" int);\n`;
  expect(
    pendingDrizzleFiles({
      migrations: [
        { file: "/db/drizzle/20261208010000_earlier/migration.sql", sql: earlierSql },
        { file: "/db/drizzle/20261208100000_later/migration.sql", sql: laterSql },
      ],
      appliedHashes: new Set([migrationHash(laterSql)]),
    }),
  ).toEqual(["/db/drizzle/20261208010000_earlier/migration.sql"]);
  expect(
    contractionSourceRefs(`SELECT 1; -- kvitbit:contract-after=${prerequisiteSha} reason=no readers
    DROP TABLE legacy_table;`),
  ).toEqual([prerequisiteSha]);
  expect(
    contractionSourceRefs(`SELECT $$
-- kvitbit:contract-after=${prerequisiteSha} reason=data
DROP TABLE legacy_table;
$$;`),
  ).toEqual([]);
});

test("release discovery keeps bare-timestamp migrations and rejects linked paths", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped();
    const prefix = `${directory}/`;
    const discover = discoverMigrationFiles(prefix);
    const absent = yield* discover;
    expect(absent).toEqual({ candidates: [], links: [] });

    const root = `${prefix}packages/db/drizzle`;
    const bare = `${root}/20260101000000`;
    const linked = `${root}/20260102000000_linked`;
    const linkedFile = `${root}/20260103000000_linked_file`;
    yield* fs.makeDirectory(bare, { recursive: true });
    yield* fs.makeDirectory(linkedFile);
    yield* fs.writeFileString(`${bare}/migration.sql`, "SELECT 1;");
    yield* fs.writeFileString(`${root}/README.md`, "Migration fixtures");
    yield* fs.symlink(bare, linked);
    yield* fs.symlink(`${bare}/migration.sql`, `${linkedFile}/migration.sql`);
    const discovered = yield* discover;
    expect(discovered.candidates).toEqual([`${bare}/migration.sql`]);
    expect(discovered.links).toHaveLength(2);
    expect(discovered.links).toContain(linked);
    expect(discovered.links).toContain(`${linkedFile}/migration.sql`);
  }).pipe(Effect.scoped, Effect.provide(BunFileSystem.layer), Effect.runPromise));

test("release ancestry distinguishes a known commit from an unresolved commit", () =>
  Effect.gen(function* () {
    const head = yield* resolveSourceSha("HEAD");
    const same = yield* isSourceAncestor(head, head);
    expect(same).toBe(true);
    const unknown = yield* isSourceAncestor("0000000000000000000000000000000000000000", head).pipe(
      Effect.result,
    );
    expect(unknown._tag).toBe("Failure");
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise));

test("automatic traffic restoration invalidates the soak of the restored LKG", () =>
  Effect.gen(function* () {
    const { ports, events, ledger } = contractionHarness(0);
    const interrupted = { ...manifest("interrupted"), sourceSha: candidateSha };
    const release = makeReleaseOrchestrator({
      ...ports,
      migrations: {
        ...ports.migrations,
        preflight: (target) =>
          Effect.succeed(
            target === interrupted
              ? { pending: 0, contractionPrerequisites: [] }
              : { pending: 1, contractionPrerequisites: [prerequisiteSha] },
          ),
      },
      health: {
        ...ports.health,
        active: (target) =>
          target === interrupted
            ? Effect.fail(ReleaseError.make({ message: "active smoke failed" }))
            : Effect.void,
      },
    });
    yield* TestClock.setTime(oneDay);
    const rollout = yield* release.deploy(interrupted).pipe(Effect.result);
    expect(rollout._tag).toBe("Failure");
    expect(events).toContain("activate:interrupted");
    expect(events).toContain("activate:stable");
    expect(ledger().lkgManifest).toEqual(compatible);
    expect(ledger().promotedAt).toEqual({});

    const preflight = yield* release.deploy(contraction).pipe(Effect.result);
    expect(preflight._tag).toBe("Failure");
    expect(events).not.toContain("migrate");
  }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise));

test("recovery clears soak even before an activation acknowledgement was recorded", () =>
  Effect.gen(function* () {
    const interrupted = { ...manifest("interrupted"), sourceSha: candidateSha };
    const { ports, events, ledger } = harness({
      generation: "5",
      phase: "rolling_out",
      operationId: "interrupted-activation",
      lkgManifest: compatible,
      candidateManifest: interrupted,
      history: [],
      promotedAt: { [compatible.releaseId]: 0, [interrupted.releaseId]: 0 },
    });
    const recovered = yield* makeReleaseOrchestrator(ports).rollback();
    expect(recovered.lkgManifest).toEqual(compatible);
    expect(ledger().promotedAt).toEqual({});
    expect(events).toContain("activate:stable");
  }).pipe(Effect.runPromise));

test("the CLI checkout SHA stamps new manifests while preserving legacy active and attempted retries", () =>
  Effect.gen(function* () {
    const fixture = harness({
      generation: "1",
      phase: "idle",
      lkgManifest: stable,
      candidateManifest: null,
      history: [],
      attemptedReleases: [candidate],
    });
    const release = makeReleaseOrchestrator(fixture.ports);
    const checkout = { checkoutSourceSha: candidateSha };
    const activeRetry = yield* release.deploy(stable, checkout);
    expect(activeRetry.lkgManifest).toEqual(stable);
    const attemptRetry = yield* release.deploy(candidate, checkout);
    expect(attemptRetry.lkgManifest).toEqual(candidate);
    const firstDeploy = yield* release.deploy(manifest("new"), checkout);
    expect(firstDeploy.lkgManifest.sourceSha).toBe(candidateSha);
  }).pipe(Effect.runPromise));
