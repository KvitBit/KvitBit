import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Str from "effect/String";
import {
  formatReleaseFailure,
  preflightDeploy,
  runReleaseCli,
  seedAdoption,
} from "../src/release/cli";
import { ReleaseError, type ReleaseLedger, type ReleaseLedgerPort } from "../src/release/ledger";
import { contracts, tableActions } from "../src/release/migration-contracts";

const manifest = {
  releaseId: "fixture",
  revision: "fixture-revision",
  imageDigest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  inputs: {},
};

test("CLI dispatch reads a plan and builds the release adapters for drift-check", async () => {
  const fixture = FileSystem.makeNoop({
    readFileString: () => Effect.succeed("Plan: 1 to create"),
  });
  const config = ConfigProvider.fromEnv({
    env: {
      KVITBIT_STAGE: "staging",
      KVITBIT_GCP_PROJECT_ID: "fixture-project",
      KVITBIT_GCP_REGION: "fixture-region",
      KVITBIT_ALCHEMY_STATE_BUCKET: "fixture-bucket",
      GOOGLE_ACCESS_TOKEN: "fixture-token",
    },
  });
  const urls: string[] = [];
  const fakeHttp = HttpClient.make((request, url) =>
    Effect.sync(() => {
      urls.push(url.href);
      return HttpClientResponse.fromWeb(
        request,
        Str.includes(url.href, "alt=media")
          ? Response.json({
              phase: "rolling_back",
              lkgManifest: manifest,
              candidateManifest: manifest,
              history: [],
            })
          : Response.json({ generation: "7" }),
      );
    }),
  );
  const run = (args: readonly string[]) =>
    runReleaseCli(args).pipe(
      Effect.provideService(FileSystem.FileSystem, fixture),
      Effect.provideService(ConfigProvider.ConfigProvider, config),
      Effect.provideService(HttpClient.HttpClient, fakeHttp),
      Effect.provide(BunServices.layer),
      Effect.runPromise,
    );
  await run(["plan-adopt-gate", "plan.txt"]);
  await expect(run(["drift-check"])).rejects.toThrow(
    "Cannot check drift during a release operation",
  );
  expect(urls[0]).toContain("fixture-bucket/o/release%2Fstaging.json");
  await expect(run(["drift-check", "extra"])).rejects.toThrow("Usage");
  await expect(run(["deploy", "manifest.json"])).rejects.toThrow();
});

test("adoption resumes after a lost create acknowledgement and refuses a different manifest", async () => {
  let stored: ReleaseLedger | undefined;
  let observations = 0;
  let creates = 0;
  const ledger: ReleaseLedgerPort = {
    read: Effect.suspend(() =>
      stored === undefined
        ? ReleaseError.make({ message: "GCS release ledger request returned 404" })
        : Effect.succeed(stored),
    ),
    write: (generation, state) =>
      Effect.suspend(() => {
        expect(generation).toBe("0");
        creates++;
        stored = { ...structuredClone(state), generation: "1" };
        return ReleaseError.make({ message: "Synthetic lost acknowledgement" });
      }),
  };
  const observe = Effect.sync(() => {
    observations++;
  });
  await Effect.runPromise(seedAdoption(ledger, manifest, observe));
  expect(stored).toMatchObject({ phase: "rolling_back", adopting: true });
  await Effect.runPromise(seedAdoption(ledger, structuredClone(manifest), observe));
  stored = {
    generation: "1",
    phase: "rolling_back",
    candidateManifest: manifest,
    lkgManifest: manifest,
    history: [],
  };
  await Effect.runPromise(seedAdoption(ledger, manifest, observe));
  const different = { ...manifest, inputs: { different: "true" } };
  const retry = seedAdoption(ledger, different, observe).pipe(Effect.runPromise);
  await expect(retry).rejects.toThrow("different operation");
  stored = {
    generation: "2",
    phase: "idle",
    lkgManifest: manifest,
    candidateManifest: null,
    history: [],
  };
  await Effect.runPromise(seedAdoption(ledger, structuredClone(manifest), observe));
  expect(creates).toBe(1);
  expect(observations).toBe(1);
});

test("migration contract parser splits multi-action ALTER TABLE statements across nested brackets", () => {
  const sql =
    "-- kvitbit:contract-after=abcd123 reason=readers moved\nALTER TABLE customer ADD total numeric(10, 2), ADD tags text[], DROP COLUMN phone;";
  const found = [...contracts(sql)];
  expect(Arr.map(found, ({ sha, unsafe }) => ({ sha, unsafe }))).toEqual([
    {
      sha: "abcd123",
      unsafe: "DROP COLUMN",
    },
  ]);
  expect([...tableActions(found[0]?.statement.tokens ?? [])]).toHaveLength(3);
});

test("preflightDeploy runs read-only drift and migration checks only while idle", async () => {
  const candidate = { ...manifest, releaseId: "next-release", revision: "next-revision" };
  let ledgerState: ReleaseLedger = {
    generation: "5",
    phase: "idle",
    lkgManifest: manifest,
    candidateManifest: null,
    history: [],
  };
  const calls: string[] = [];
  const ledger = { read: Effect.suspend(() => Effect.succeed(ledgerState)) };
  const driftCheck = (active: typeof manifest, next?: typeof manifest) =>
    Effect.sync(() => {
      calls.push(`drift:${active.releaseId}:${next?.releaseId ?? "none"}`);
    });
  const migrationPreflight = (next: typeof manifest) =>
    Effect.sync(() => {
      calls.push(`migrations:${next.releaseId}`);
    });

  await Effect.runPromise(preflightDeploy({ ledger, candidate, driftCheck, migrationPreflight }));
  expect(calls).toEqual(["drift:fixture:next-release", "migrations:next-release"]);

  calls.length = 0;
  await Effect.runPromise(
    preflightDeploy({ ledger, candidate: manifest, driftCheck, migrationPreflight }),
  );
  expect(calls).toEqual(["drift:fixture:none"]);

  calls.length = 0;
  ledgerState = { ...ledgerState, phase: "rolling_out", candidateManifest: candidate };
  await Effect.runPromise(preflightDeploy({ ledger, candidate, driftCheck, migrationPreflight }));
  expect(calls).toEqual([]);

  ledgerState = { ...ledgerState, phase: "idle", candidateManifest: null };
  await expect(
    preflightDeploy({
      ledger,
      candidate,
      driftCheck: () =>
        Effect.sync(() => {
          ledgerState = { ...ledgerState, generation: "6" };
        }),
      migrationPreflight,
    }).pipe(Effect.runPromise),
  ).rejects.toThrow("Release ledger changed during deploy preflight");
});

test("a release and recovery failure reports both failures with their causes, redacted", async () => {
  const token = "cf-token-value-1234";
  const primary = ReleaseError.make({
    message: `Alchemy release activate apply failed with exit code 1\nlast stdout lines:\nError: token=${token}`,
  });
  const recovery = ReleaseError.make({
    message: "Release ledger write failed",
    cause: new Error("GCS returned 503"),
  });
  const error = ReleaseError.make({
    message: "Release and recovery failed",
    cause: [primary.pipe(Cause.fail, Cause.combine(Cause.die("worker defect"))), recovery],
  });

  const report = await formatReleaseFailure(error).pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromEnv({ env: { CF_API_TOKEN: token } }),
    ),
    Effect.runPromise,
  );

  expect(report).toBe(
    Arr.join(
      [
        "Release and recovery failed",
        "  caused by: Alchemy release activate apply failed with exit code 1",
        "  last stdout lines:",
        "  Error: token=[redacted]",
        "  caused by: worker defect",
        "  caused by: Release ledger write failed",
        "    caused by: GCS returned 503",
      ],
      "\n",
    ),
  );
});

test("a failure report survives interruption and self-referential causes", async () => {
  const looped = ReleaseError.make({ message: "loop", cause: Cause.interrupt() });
  const cyclic = new Error("cycle");
  cyclic.cause = cyclic;
  const report = await formatReleaseFailure([looped, cyclic]).pipe(Effect.runPromise);

  expect(report).toStartWith("loop\n  caused by: interrupted\ncycle\n  caused by: cycle\n");
  expect(report).toEndWith("caused by: (further causes omitted)");
});

test("a failure report bounds self-containing arrays and skips null causes", async () => {
  const loop: unknown[] = [];
  loop.push(loop);
  const report = await formatReleaseFailure([
    loop,
    ReleaseError.make({ message: "no cause", cause: null }),
  ]).pipe(Effect.runPromise);

  expect(report).toBe("(further causes omitted)\nno cause");
});
