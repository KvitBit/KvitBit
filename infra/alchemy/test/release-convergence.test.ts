import { expect, test } from "bun:test";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { makeConvergence } from "../src/release/convergence";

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
  const convergence = makeConvergence({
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
  });
  await Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(convergence.verify(release));
    yield* TestClock.adjust("10 seconds");
    yield* Fiber.join(fiber);
  }).pipe(Effect.provide(Layer.merge(config, TestClock.layer())), Effect.runPromise);
  expect(starts).toBe(2);
  expect(probes).toEqual(["kvitbit-prod-runner-0", "kvitbit-prod-mail-ingress"]);
});

test("rejects a runner fleet missing its configured instance", async () => {
  const convergence = makeConvergence({
    ...cloud,
    shell: () => Effect.succeed("kvitbit-prod-runner-2"),
  });
  await expect(
    convergence.verify(release).pipe(Effect.provide(config), Effect.runPromise),
  ).rejects.toThrow("Deployed Kvitbit runners differ");
});
