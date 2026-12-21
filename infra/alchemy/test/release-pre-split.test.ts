import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { makeAlchemyRelease, withPreSplitRollback } from "../src/release/alchemy";
import { makeCloudRun } from "../src/release/cloud-run";
import { ReleaseError, type ReleaseLedger, type ReleaseManifest } from "../src/release/ledger";
import { makeReleaseOrchestrator } from "../src/release/orchestrator";

const fingerprint = `sha256:${Str.repeat(64)("b")}`;
const sealed = (releaseId: string, digit: string, extra: Record<string, string> = {}) => ({
  releaseId,
  revision: `kvitbit-prod-server-${releaseId}`,
  imageDigest: `sha256:${Str.repeat(64)(digit)}`,
  inputs: { KVITBIT_APP_ORIGIN: "https://example.test", configSha256: fingerprint, ...extra },
});
const preSplit = sealed("serving", "a", { replayInputsVersion: "2" });
const first = sealed("first", "c");
const second = sealed("second", "d");

const noopHttp = HttpClient.make((request) =>
  Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }))),
);

// Answers native-release commands with the sealed fingerprint and records each invocation.
const recordingSpawner = (spawned: string[]) =>
  ChildProcessSpawner.make((command) =>
    Effect.sync(() => {
      if (command._tag === "StandardCommand") {
        spawned.push(Arr.join([command.command, ...Arr.map(command.args, String)], " "));
      }
      const code = ChildProcessSpawner.ExitCode(0);
      const stdout = Stream.make(new TextEncoder().encode(`${fingerprint}\n`));
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(1),
        exitCode: Effect.succeed(code),
        exitStatus: Effect.succeed({ _tag: "Exited", code }),
        isRunning: Effect.succeed(false),
        kill: () => Effect.void,
        stdin: Sink.drain,
        stdout,
        stderr: Stream.empty,
        all: stdout,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      });
    }),
  );

interface Scenario {
  readonly failCandidateSmoke?: boolean;
  // Activation moved traffic to the candidate before its active smoke failed.
  readonly failActiveSmoke?: boolean;
  readonly revisionDigest?: string;
}

const runFirstPostSplitDeploys = (scenario: Scenario) => {
  let ledger: ReleaseLedger = {
    generation: "1",
    phase: "idle",
    lkgManifest: preSplit,
    candidateManifest: null,
    history: [],
  };
  let serving = preSplit.revision;
  let failing = true;
  const spawned: string[] = [];
  const gcloud: string[] = [];
  const converged: string[] = [];
  const cloudShell = (args: readonly [string, ...string[]]) =>
    Effect.sync(() => {
      gcloud.push(Arr.join(args, " "));
      if (args[3] === "update-traffic") {
        const target = Arr.findFirst(args, Str.startsWith("--to-revisions="));
        serving = target._tag === "Some" ? Str.slice(15, -4)(target.value) : serving;
        return "";
      }
      if (args[2] === "revisions") {
        const digest = scenario.revisionDigest ?? preSplit.imageDigest;
        return JSON.stringify({
          status: {
            imageDigest: `europe-docker.pkg.dev/p/r/kvitbit@${digest}`,
            conditions: [{ type: "Ready", status: "True" }],
          },
        });
      }
      return JSON.stringify({
        status: {
          url: "https://service.test",
          traffic: [{ revisionName: serving, percent: 100 }],
        },
      });
    });
  const program = Effect.gen(function* () {
    const alchemy = yield* makeAlchemyRelease("prod");
    const cloudRun = yield* makeCloudRun({
      target: { stage: "prod", project: "project", region: "region" },
      shell: cloudShell,
    });
    const recovery = withPreSplitRollback({
      alchemy,
      convergence: {
        verify: (release: ReleaseManifest) => Effect.sync(() => converged.push(release.releaseId)),
      },
      restoreTraffic: cloudRun.restoreTraffic,
    });
    const orchestrator = makeReleaseOrchestrator({
      ledger: {
        read: Effect.sync(() => ledger),
        write: (generation, state) =>
          Effect.suspend(() => {
            if (generation !== ledger.generation) {
              return Effect.fail(ReleaseError.make({ message: "CAS conflict" }));
            }
            ledger = { ...state, generation: String(Number(generation) + 1) };
            return Effect.succeed(ledger);
          }),
      },
      alchemy: recovery.alchemy,
      snapshots: { create: () => Effect.void },
      migrations: { pending: () => Effect.succeed(0), migrate: () => Effect.void },
      convergence: recovery.convergence,
      health: {
        candidate: () =>
          failing && scenario.failCandidateSmoke === true
            ? Effect.fail(ReleaseError.make({ message: "candidate smoke failed" }))
            : Effect.void,
        active: (release) =>
          Effect.suspend(() => {
            if (!(failing && scenario.failActiveSmoke === true && release === first)) {
              return Effect.void;
            }
            serving = first.revision;
            return Effect.fail(ReleaseError.make({ message: "active smoke failed" }));
          }),
      },
      drift: { check: () => Effect.void },
    });
    const firstDeploy = yield* Effect.isFailure(orchestrator.deploy(first));
    const afterFirst = {
      phase: ledger.phase,
      lkg: ledger.lkgManifest.releaseId,
      serving,
      gcloud: [...gcloud],
    };
    failing = false;
    const secondDeploy = yield* Effect.isSuccess(orchestrator.deploy(second));
    return {
      firstDeploy,
      afterFirst,
      secondDeploy,
      final: { phase: ledger.phase, lkg: ledger.lkgManifest.releaseId },
      spawned,
      converged,
    };
  });
  return program.pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, recordingSpawner(spawned)),
    Effect.provideService(HttpClient.HttpClient, noopHttp),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: {} })),
    Effect.runPromise,
  );
};

const updateTraffic = `gcloud run services update-traffic kvitbit-prod-server --project project --region region --format=json --to-revisions=${preSplit.revision}=100 --quiet`;

test("a failed first post-split rollout before activation returns the ledger to the pre-split release", async () => {
  const out = await runFirstPostSplitDeploys({ failCandidateSmoke: true });
  expect(out.firstDeploy).toBe(true);
  expect(out.afterFirst.phase).toBe("idle");
  expect(out.afterFirst.lkg).toBe("serving");
  expect(out.afterFirst.serving).toBe(preSplit.revision);
  // Traffic never moved, so recovery only confirms it.
  expect(out.afterFirst.gcloud).not.toContain(updateTraffic);
  expect(out.converged).not.toContain("serving");
  expect(out.secondDeploy).toBe(true);
  expect(out.final).toEqual({ phase: "idle", lkg: "second" });
});

test("a failed first post-split rollout after activation routes traffic back to the pre-split revision", async () => {
  const out = await runFirstPostSplitDeploys({ failActiveSmoke: true });
  expect(out.firstDeploy).toBe(true);
  expect(out.afterFirst.gcloud).toContain(updateTraffic);
  expect(out.afterFirst).toMatchObject({
    phase: "idle",
    lkg: "serving",
    serving: preSplit.revision,
  });
  expect(out.converged).not.toContain("serving");
  expect(out.secondDeploy).toBe(true);
  expect(out.final).toEqual({ phase: "idle", lkg: "second" });
});

test("pre-split recovery refuses a revision whose image differs from the release", async () => {
  const out = await runFirstPostSplitDeploys({
    failActiveSmoke: true,
    revisionDigest: `sha256:${Str.repeat(64)("e")}`,
  });
  expect(out.firstDeploy).toBe(true);
  expect(out.afterFirst.phase).toBe("rolling_back");
  expect(out.afterFirst.serving).toBe(first.revision);
  expect(out.afterFirst.gcloud).not.toContain(updateTraffic);
  expect(out.secondDeploy).toBe(false);
});
