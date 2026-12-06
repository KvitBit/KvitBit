import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { ReleaseError, ReleaseManifest } from "./ledger";
import type { HealthProbePort } from "./orchestrator";
import { command, config, decode, failure, json, request, responseJson } from "./support";

const Traffic = Schema.Struct({
  revisionName: Schema.optionalKey(Schema.String),
  percent: Schema.optionalKey(Schema.Finite),
  tag: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  latestRevision: Schema.optionalKey(Schema.Boolean),
});
const Condition = Schema.Struct({
  type: Schema.String,
  status: Schema.String,
});
const serviceSchema = decode(
  Schema.Struct({
    metadata: Schema.optionalKey(
      Schema.Struct({
        annotations: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
      }),
    ),
    status: Schema.Struct({
      url: Schema.NonEmptyString,
      traffic: Schema.Array(Traffic),
    }),
  }),
  "Invalid Cloud Run service status",
);
const Conditions = Schema.Array(Condition);
const revisionSchema = decode(
  Schema.Struct({
    status: Schema.Struct({
      imageDigest: Schema.NonEmptyString,
      conditions: Schema.optionalKey(Conditions),
    }),
  }),
  "Invalid Cloud Run revision status",
);

export interface CloudRunTarget {
  readonly stage: string;
  readonly project: string;
  readonly region: string;
}

export function makeCloudRun(options: {
  readonly target: CloudRunTarget;
  readonly shell?: typeof command;
  readonly fetcher?: Fetcher;
}): HealthProbePort & {
  readonly check: HealthProbePort["active"];
  readonly observeActive: HealthProbePort["active"];
} {
  const { target, shell = command } = options;
  const flags = ["--project", target.project, "--region", target.region, "--format=json"] as const;
  const service = shell([
    "gcloud",
    "run",
    "services",
    "describe",
    `kvitbit-${target.stage}-server`,
    ...flags,
  ]).pipe(Effect.flatMap(json), Effect.flatMap(serviceSchema));

  const active = Effect.fn(function* (release: ReleaseManifest, pinned: boolean) {
    const { status } = yield* service;
    yield* assertServingTraffic(status.traffic, release.revision, pinned);
    yield* verifyImage(release, flags, shell, false);
    return status.url;
  });

  const candidate = Effect.fn(function* (
    release: ReleaseManifest,
    serving: ReleaseManifest,
    transport: string,
  ) {
    const { metadata, status } = yield* service;
    yield* assertServingTraffic(status.traffic, serving.revision, true);
    const tagged = Option.getOrUndefined(
      Arr.findFirst(status.traffic, (entry) => entry.tag === "candidate"),
    );
    if (
      tagged?.revisionName !== release.revision ||
      (tagged.percent ?? 0) !== 0 ||
      tagged.url === undefined
    ) {
      return yield* failure("Cloud Run candidate tag is missing or carries traffic");
    }
    const internalOnly =
      transport === "" &&
      metadata?.annotations?.["run.googleapis.com/ingress"] === "internal-and-cloud-load-balancing";
    yield* verifyImage(release, flags, shell, internalOnly);
    return internalOnly ? undefined : tagged.url;
  });

  const smokeActive = Effect.fn(function* (release: ReleaseManifest, pinned: boolean) {
    const origin =
      release.inputs["KVITBIT_APP_ORIGIN"] ??
      (yield* config(Config.String("KVITBIT_APP_ORIGIN").pipe(Config.withDefault(""))));
    yield* probe(
      active(release, pinned).pipe(Effect.map((url) => origin || url)),
      Effect.fn(function* (url) {
        yield* ready(url, "", options.fetcher);
        yield* staticMount(url, "/", "text/html", options.fetcher);
        yield* staticMount(
          url,
          "/app/manifest.webmanifest",
          "application/manifest+json",
          options.fetcher,
        );
      }),
    );
  });

  return {
    candidate: Effect.fn(function* (release, serving) {
      const transport = yield* config(
        Config.String("KVITBIT_CANDIDATE_PROBE_COMMAND").pipe(Config.withDefault("")),
      );
      yield* probe(candidate(release, serving, transport), (url) =>
        url === undefined ? Effect.void : ready(url, transport, options.fetcher),
      );
    }),
    active: (release) => smokeActive(release, true),
    observeActive: (release) => smokeActive(release, false),
    check: (release) => active(release, true).pipe(Effect.asVoid),
  };
}

const assertServingTraffic = Effect.fn(function* (
  traffic: readonly (typeof Traffic.Type)[],
  revision: string,
  pinned: boolean,
) {
  const serving = Arr.filter(traffic, (entry) => (entry.percent ?? 0) > 0);
  if (
    serving.length !== 1 ||
    serving[0]?.percent !== 100 ||
    serving[0]?.revisionName !== revision ||
    (pinned && serving[0]?.latestRevision === true)
  ) {
    return yield* failure("Cloud Run traffic differs from the active release");
  }
});

const verifyImage = Effect.fn(function* (
  release: ReleaseManifest,
  flags: readonly string[],
  shell: typeof command,
  requireReady: boolean,
) {
  const revision = yield* shell([
    "gcloud",
    "run",
    "revisions",
    "describe",
    release.revision,
    ...flags,
  ]).pipe(Effect.flatMap(json), Effect.flatMap(revisionSchema));
  if (Str.split(revision.status.imageDigest, "@").at(-1) !== release.imageDigest) {
    return yield* failure("Cloud Run image differs from the release digest");
  }
  if (requireReady && !revisionReady(revision.status.conditions ?? [])) {
    return yield* failure("Cloud Run candidate revision is not Ready");
  }
});

const revisionReady = (conditions: readonly (typeof Condition.Type)[]): boolean =>
  Arr.some(conditions, (entry) => entry.type === "Ready" && entry.status === "True");

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const ready = Effect.fn(function* (origin: string, transport: string, fetcher?: Fetcher) {
  const url = new URL("/readyz", origin).href;
  const body =
    transport !== ""
      ? command([transport, url]).pipe(Effect.flatMap(json))
      : request(url, {}, fetcher).pipe(Effect.flatMap(responseJson));
  const readiness = yield* body.pipe(
    Effect.flatMap(
      decode(Schema.Struct({ status: Schema.Literal("ok") }), "Release readiness is unhealthy"),
    ),
  );
  return readiness.status;
});

const staticMount = Effect.fn(function* (
  origin: string,
  path: string,
  mediaType: string,
  fetcher?: Fetcher,
) {
  const response = yield* request(new URL(path, origin).href, {}, fetcher);
  const [mediaTypeHeader] = Str.split(response.headers.get("content-type") ?? "", ";");
  const actual = Str.toLowerCase(Str.trim(mediaTypeHeader));
  if (response.status !== 200 || actual !== mediaType) {
    return yield* failure(`Release smoke expected HTTP 200 and ${mediaType} on ${path}`);
  }
});

const probe = <A>(
  check: Effect.Effect<A, ReleaseError>,
  smoke: (origin: A) => Effect.Effect<unknown, ReleaseError>,
) =>
  check.pipe(
    Effect.flatMap(smoke),
    Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 12 }),
    Effect.asVoid,
  );
