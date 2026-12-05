#!/usr/bin/env bun
/**
 * Stale disposable preview reaper for the `kvitbit-preview` GCP project.
 * Deletes Cloud Run services, GCE runner VMs, and GCS buckets matching `kvitbit-p-*`
 * whose creation timestamp is older than `MAX_AGE_MINUTES` (default 120).
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

class GcloudError extends Schema.TaggedError<GcloudError, { readonly brand: unique symbol }>()(
  "GcloudError",
  { message: Schema.String },
) {}

const CloudRunServiceList = Schema.Array(
  Schema.Struct({
    metadata: Schema.Struct({
      name: Schema.String,
      creationTimestamp: Schema.String,
    }),
  }),
);

const ComputeInstanceList = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    creationTimestamp: Schema.String,
  }),
);

const StorageBucketList = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    creation_time: Schema.String,
  }),
);

const previewImageTagPattern = /^p-r[0-9]+-[0-9]+$/;

const DockerImageList = Schema.Array(
  Schema.Struct({
    package: Schema.String,
    updateTime: Schema.String,
    tags: Schema.Array(Schema.String).pipe(Schema.optional),
  }),
);

const runGcloud = Effect.fn("ReapGcp.runGcloud")(function* (
  projectId: string,
  args: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const result = yield* Effect.gen(function* () {
    const child = yield* spawner.spawn(
      ChildProcess.make("gcloud", [...args, "--project", projectId, "--quiet"]),
    );
    return yield* Effect.all(
      { stdout: child.stdout.pipe(Stream.decodeText, Stream.mkString), exitCode: child.exitCode },
      { concurrency: "unbounded" },
    );
  }).pipe(
    Effect.scoped,
    Effect.mapError((cause) => GcloudError.make({ message: String(cause) })),
  );
  if (result.exitCode !== 0) {
    return yield* GcloudError.make({
      message: `gcloud ${Arr.join(Arr.take(args, 3), " ")} exited with code ${result.exitCode}`,
    });
  }
  return result.stdout;
});

const gcloudJson = Effect.fn("ReapGcp.gcloudJson")(function* <A>(
  projectId: string,
  args: ReadonlyArray<string>,
  schema: Schema.Codec<A, unknown>,
) {
  const out = yield* runGcloud(projectId, [...args, "--format=json"]);
  return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(out).pipe(
    Effect.mapError((err) => GcloudError.make({ message: String(err) })),
  );
});

const reapImageTags = Effect.fn("ReapGcp.reapImageTags")(function* (
  projectId: string,
  region: string,
  cutoffMs: number,
) {
  const imagePath = `${region}-docker.pkg.dev/${projectId}/kvitbit/kvitbit`;
  const images = yield* gcloudJson(
    projectId,
    ["artifacts", "docker", "images", "list", imagePath, "--include-tags"],
    DockerImageList,
  );
  const staleImages = Arr.filter(
    images,
    (image) => image.package === imagePath && Date.parse(image.updateTime) <= cutoffMs,
  );
  const tags = Arr.flatMap(staleImages, (image) => image.tags ?? []);
  const previewTags = Arr.filter(tags, (tag) => previewImageTagPattern.test(tag));
  yield* Effect.forEach(
    previewTags,
    (tag) => runGcloud(projectId, ["artifacts", "docker", "tags", "delete", `${imagePath}:${tag}`]),
    { concurrency: 3, discard: true },
  );
});

const program = Effect.gen(function* () {
  const projectId = yield* Config.String("GCP_PROJECT_ID").pipe(
    Config.withDefault("kvitbit-preview"),
  );
  const region = yield* Config.String("GCP_REGION").pipe(Config.withDefault("europe-west3"));
  const zone = yield* Config.String("GCP_ZONE").pipe(Config.withDefault("europe-west3-a"));
  const maxAgeMinutes = yield* Config.Int("MAX_AGE_MINUTES").pipe(Config.withDefault(120));
  const nowMs = yield* Clock.currentTimeMillis;
  const cutoffMs = nowMs - maxAgeMinutes * 60_000;

  const services = yield* gcloudJson(
    projectId,
    ["run", "services", "list", "--region", region],
    CloudRunServiceList,
  );
  const staleServices = Arr.filter(
    services,
    (svc) =>
      Str.startsWith("kvitbit-p-")(svc.metadata.name) &&
      Date.parse(svc.metadata.creationTimestamp) <= cutoffMs,
  );
  yield* Effect.forEach(
    staleServices,
    (svc) =>
      Console.log(`Reaping stale Cloud Run service ${svc.metadata.name}`).pipe(
        Effect.andThen(
          runGcloud(projectId, [
            "run",
            "services",
            "delete",
            svc.metadata.name,
            "--region",
            region,
          ]),
        ),
      ),
    { concurrency: 3, discard: true },
  );

  const instances = yield* gcloudJson(
    projectId,
    ["compute", "instances", "list", "--zones", zone, "--filter=labels.env=preview"],
    ComputeInstanceList,
  );
  const staleInstances = Arr.filter(
    instances,
    (vm) => Str.startsWith("kvitbit-p-")(vm.name) && Date.parse(vm.creationTimestamp) <= cutoffMs,
  );
  yield* Effect.forEach(
    staleInstances,
    (vm) =>
      Console.log(`Reaping stale GCE preview VM ${vm.name}`).pipe(
        Effect.andThen(
          runGcloud(projectId, ["compute", "instances", "delete", vm.name, "--zone", zone]),
        ),
      ),
    { concurrency: 3, discard: true },
  );

  const buckets = yield* gcloudJson(projectId, ["storage", "buckets", "list"], StorageBucketList);
  const staleBuckets = Arr.filter(
    buckets,
    (bucket) =>
      Str.startsWith("kvitbit-p-")(bucket.name) &&
      Str.endsWith("-blobs")(bucket.name) &&
      Date.parse(bucket.creation_time) <= cutoffMs,
  );
  yield* Effect.forEach(
    staleBuckets,
    (bucket) =>
      Console.log(`Reaping stale GCS preview bucket gs://${bucket.name}`).pipe(
        Effect.andThen(
          runGcloud(projectId, ["storage", "rm", "--recursive", `gs://${bucket.name}`]),
        ),
      ),
    { concurrency: 3, discard: true },
  );

  yield* reapImageTags(projectId, region, cutoffMs);
  yield* Console.log("GCP preview reap complete.");
});

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)));
