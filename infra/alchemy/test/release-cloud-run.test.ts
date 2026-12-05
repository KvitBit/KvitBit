import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { makeCloudRun } from "../src/release/cloud-run";

const project = { stage: "prod", project: "project", region: "region" };
const active = {
  releaseId: "stable",
  revision: "stable",
  imageDigest: "sha256:stable",
  inputs: {},
};
const candidate = {
  releaseId: "candidate",
  revision: "candidate",
  imageDigest: "sha256:candidate",
  inputs: {},
};

test("managed release drift rejects traffic following an unpinned latest revision", async () => {
  const cloud = makeCloudRun({
    target: project,
    shell: () =>
      Effect.succeed(
        '{"status":{"url":"https://service.test","traffic":[{"revisionName":"stable","latestRevision":true,"percent":100}]}}',
      ),
  });
  await expect(cloud.check(active).pipe(Effect.runPromise)).rejects.toThrow(
    "Cloud Run traffic differs",
  );
});

test("candidate smoke requires the declared LKG revision to carry all serving traffic", async () => {
  const cloud = makeCloudRun({
    target: project,
    shell: () =>
      Effect.succeed(
        '{"status":{"url":"https://service.test","traffic":[{"revisionName":"unrelated","percent":100},{"revisionName":"candidate","tag":"candidate","url":"https://candidate.test"}]}}',
      ),
  });
  const failedProbe = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(cloud.candidate(candidate, active));
    yield* TestClock.adjust("65 seconds");
    yield* Fiber.join(fiber);
  }).pipe(Effect.provide(TestClock.layer()));
  await expect(failedProbe.pipe(Effect.runPromise)).rejects.toThrow("Cloud Run traffic differs");
});
