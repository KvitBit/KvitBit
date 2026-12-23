import { expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { makeConvergence, remediateRunnerInstance } from "../src/release/convergence";
import { failure } from "../src/release/support";

const cloud = { stage: "prod", project: "project", region: "region" };
const release = {
  releaseId: "candidate",
  revision: "candidate",
  imageDigest: "sha256:fixture",
  inputs: { KVITBIT_MAIL_DOMAIN: "example.test", KVITBIT_MAIL_ZONE: "mail-zone" },
};
const config = ConfigProvider.layer(
  ConfigProvider.fromEnv({ env: { KVITBIT_GCP_ZONE: "runner-zone", KVITBIT_RUNNER_COUNT: "1" } }),
);
const metadata = {
  runner: [
    { key: "kvitbit-image-digest", value: release.imageDigest },
    { key: "kvitbit-worker-config-sha", value: "runner-config" },
  ],
  mail: [
    { key: "kvitbit-mail-image-digest", value: "mail-image" },
    { key: "kvitbit-mail-config-sha", value: "mail-config" },
    { key: "kvitbit-mail-script-sha", value: "mail-script" },
  ],
};

test("waits for the declared runner and mail instance to become ready", async () => {
  let starts = 0;
  const probes: string[] = [];
  const convergence = await makeConvergence({
    ...cloud,
    shell: (args) =>
      Effect.sync(() => {
        const action = args[3];
        const name = args[4];
        const isMail = name === "kvitbit-prod-mail-ingress";
        if (action === "list") return "kvitbit-prod-runner-0";
        if (action === "describe") {
          if (!isMail) starts++;
          const status = !isMail && starts === 1 ? "STAGING" : "RUNNING";
          const items = isMail ? metadata.mail : metadata.runner;
          return JSON.stringify({ status, metadata: { items } });
        }
        probes.push(name ?? "");
        return isMail ? "mail-image|mail-config|mail-script" : "sha256:fixture|runner-config";
      }),
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
  await Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(convergence.verify(release));
    yield* TestClock.adjust("10 seconds");
    yield* Fiber.join(fiber);
  }).pipe(Effect.provide(Layer.merge(config, TestClock.layer())), Effect.runPromise);
  expect(starts).toBe(2);
  expect(probes).toEqual(["kvitbit-prod-runner-0", "kvitbit-prod-mail-ingress"]);
});

test("rejects a runner fleet missing its configured instance", async () => {
  const convergence = await makeConvergence({
    ...cloud,
    shell: () => Effect.succeed("kvitbit-prod-runner-2"),
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
  await expect(
    convergence.verify(release).pipe(Effect.provide(config), Effect.runPromise),
  ).rejects.toThrow("Deployed Kvitbit runners differ");
});

test("verify is strictly read-only on stale runner acknowledgement and reads runner count from release.inputs", async () => {
  let resets = 0;
  let probes = 0;
  const convergence = await makeConvergence({
    ...cloud,
    shell: (args) =>
      Effect.sync(() => {
        switch (args[3]) {
          case "list":
            return "kvitbit-prod-runner-0 kvitbit-prod-runner-1";
          case "describe":
            return JSON.stringify({ status: "RUNNING", metadata: { items: metadata.runner } });
          case "reset":
            resets++;
            return "";
          default:
            probes++;
            return "";
        }
      }),
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
  const result = await Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      convergence
        .verify({
          ...release,
          inputs: { KVITBIT_MAIL_DOMAIN: "", KVITBIT_RUNNER_COUNT: "2" },
        })
        .pipe(Effect.result),
    );
    yield* TestClock.adjust("7 minutes");
    return yield* Fiber.join(fiber);
  }).pipe(Effect.provide(Layer.merge(config, TestClock.layer())), Effect.runPromise);
  expect(result._tag).toBe("Failure");
  expect(resets).toBe(0);
  // Two runners run concurrently; as soon as the first hits 36 probes, the sibling is interrupted.
  expect(probes).toBeGreaterThanOrEqual(36);
  expect(probes).toBeLessThanOrEqual(72);
});

test.each([true, false])(
  "explicit remediateRunnerInstance resets the runner once and rechecks acknowledgement (converges=%s)",
  async (converges) => {
    const resets: string[] = [];
    let probes = 0;
    const target = {
      ...cloud,
      shell: (args: ReadonlyArray<string>) =>
        Effect.sync(() => {
          switch (args[3]) {
            case "describe":
              return JSON.stringify({ status: "RUNNING", metadata: { items: metadata.runner } });
            case "reset":
              resets.push(args[4] ?? "");
              return "";
            default:
              probes++;
              return converges ? "sha256:fixture|runner-config" : "";
          }
        }),
    };
    const result = await Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        remediateRunnerInstance(target, {
          instanceName: "kvitbit-prod-runner-0",
          zone: "runner-zone",
          imageDigest: release.imageDigest,
        }).pipe(Effect.result),
      );
      yield* TestClock.adjust("7 minutes");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(Layer.merge(TestClock.layer(), BunServices.layer)), Effect.runPromise);
    expect(result._tag).toBe(converges ? "Success" : "Failure");
    expect(resets).toEqual(["kvitbit-prod-runner-0"]);
    expect(probes).toBe(converges ? 1 : 36);
  },
);
test("does not reset after repeated guest-attribute command failures", async () => {
  let resets = 0;
  const convergence = await makeConvergence({
    ...cloud,
    shell: (args) => {
      switch (args[3]) {
        case "list":
          return Effect.succeed("kvitbit-prod-runner-0");
        case "describe":
          return Effect.sync(() =>
            JSON.stringify({ status: "RUNNING", metadata: { items: metadata.runner } }),
          );
        case "reset":
          return Effect.sync(() => {
            resets++;
            return "";
          });
        default:
          return Effect.fail(failure("gcloud failed"));
      }
    },
  }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);
  const result = await Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      convergence.verify({ ...release, inputs: { KVITBIT_MAIL_DOMAIN: "" } }).pipe(Effect.result),
    );
    yield* TestClock.adjust("7 minutes");
    return yield* Fiber.join(fiber);
  }).pipe(Effect.provide(Layer.merge(config, TestClock.layer())), Effect.runPromise);
  expect(result).toMatchObject({ _tag: "Failure", failure: { message: "gcloud failed" } });
  expect(resets).toBe(0);
});
