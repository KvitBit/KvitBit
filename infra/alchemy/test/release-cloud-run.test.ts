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

test.each([
  { path: "/", status: 204, mediaType: "text/html" },
  { path: "/", status: 200, mediaType: "application/json" },
  { path: "/app/manifest.webmanifest", status: 204, mediaType: "application/manifest+json" },
  { path: "/app/manifest.webmanifest", status: 200, mediaType: "text/html" },
])(
  "active smoke rejects an invalid static response at $path ($status, $mediaType)",
  async (invalid) => {
    const cloud = fixtureCloud(invalid);
    const smoke = Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(cloud.active(active));
      yield* TestClock.adjust("65 seconds");
      yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer()));
    await expect(smoke.pipe(Effect.runPromise)).rejects.toThrow(`on ${invalid.path}`);
  },
);

function fixtureCloud(invalid?: { path: string; status: number; mediaType: string }) {
  return makeCloudRun({
    target: project,
    shell: (args) =>
      Effect.succeed(
        args[2] === "revisions"
          ? '{"status":{"imageDigest":"sha256:stable"}}'
          : '{"status":{"url":"https://service.test","traffic":[{"revisionName":"stable","percent":100}]}}',
      ),
    fetcher: (url) => {
      const path = new URL(url).pathname;
      if (path === "/readyz") return Promise.resolve(Response.json({ status: "ok" }));
      const mediaType = path === "/" ? "text/html; charset=utf-8" : "application/manifest+json";
      const response = invalid?.path === path ? invalid : { status: 200, mediaType };
      return Promise.resolve(
        new Response(null, {
          status: response.status,
          headers: { "content-type": response.mediaType },
        }),
      );
    },
  });
}

test("active smoke accepts readiness and both static mounts", async () => {
  await expect(fixtureCloud().active(active).pipe(Effect.runPromise)).resolves.toBeUndefined();
});

test("candidate smoke rejects unhealthy readiness after validating candidate traffic and digest", async () => {
  const paths: string[] = [];
  const cloud = makeCloudRun({
    target: project,
    shell: (args) =>
      Effect.succeed(
        args[2] === "revisions"
          ? '{"status":{"imageDigest":"sha256:candidate"}}'
          : '{"status":{"url":"https://service.test","traffic":[{"revisionName":"stable","percent":100},{"revisionName":"candidate","tag":"candidate","url":"https://candidate.test"}]}}',
      ),
    fetcher: (url) => {
      paths.push(url);
      return Promise.resolve(Response.json({ status: "unhealthy" }));
    },
  });
  const smoke = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(cloud.candidate(candidate, active));
    yield* TestClock.adjust("65 seconds");
    yield* Fiber.join(fiber);
  }).pipe(Effect.provide(TestClock.layer()));
  await expect(smoke.pipe(Effect.runPromise)).rejects.toThrow("Release readiness is unhealthy");
  expect(paths).toEqual(Array.from({ length: 13 }, () => "https://candidate.test/readyz"));
});

test.each([
  { readyStatus: "True", passes: true },
  { readyStatus: "False", passes: false },
])(
  "internal-LB candidate smoke verifies revision Ready=$readyStatus without direct *.run.app HTTP",
  async ({ readyStatus, passes }) => {
    let fetched = 0;
    const cloud = makeCloudRun({
      target: project,
      shell: (args) =>
        Effect.succeed(
          args[2] === "revisions"
            ? `{"status":{"imageDigest":"sha256:candidate","conditions":[{"type":"Ready","status":"${readyStatus}"}]}}`
            : '{"metadata":{"annotations":{"run.googleapis.com/ingress":"internal-and-cloud-load-balancing"}},"status":{"url":"https://service.test","traffic":[{"revisionName":"stable","percent":100},{"revisionName":"candidate","tag":"candidate","url":"https://candidate.test"}]}}',
        ),
      fetcher: () => {
        fetched++;
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });
    const result = await Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(cloud.candidate(candidate, active).pipe(Effect.result));
      yield* TestClock.adjust("65 seconds");
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
    expect(result._tag).toBe(passes ? "Success" : "Failure");
    expect(fetched).toBe(0);
  },
);

test("GCP cutback checks the untagged revision while Cloudflare still serves", async () => {
  const commands: string[][] = [];
  const cloud = makeCloudRun({
    target: project,
    shell: (args) => {
      commands.push([...args]);
      return Effect.succeed(
        args[2] === "revisions"
          ? '{"status":{"imageDigest":"sha256:cutback","conditions":[{"type":"Ready","status":"True"}]}}'
          : '{"status":{"url":"https://service.test","traffic":[{"revisionName":"stable","percent":100}]}}',
      );
    },
    fetcher: () => Promise.reject(new Error("An untagged revision has no public URL")),
  });
  const serving = { ...active, inputs: { KVITBIT_EDGE_PROVIDER: "cloudflare" } };
  const cutback = { ...active, revision: "cutback", imageDigest: "sha256:cutback" };
  await expect(cloud.candidate(cutback, serving).pipe(Effect.runPromise)).resolves.toBeUndefined();
  expect(commands).toHaveLength(2);
  expect(commands[1]?.slice(0, 5)).toEqual(["gcloud", "run", "revisions", "describe", "cutback"]);
});
