import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { releaseEdgeProvider } from "./alchemy";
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
    if (releaseEdgeProvider(serving) === "cloudflare" && releaseEdgeProvider(release) === "gcp") {
      yield* assertUntaggedCandidate(status.traffic, release.revision);
      yield* verifyImage(release, flags, shell, true);
      return;
    }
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

  return {
    candidate: Effect.fn(function* (release, serving) {
      const transport = yield* config(
        Config.String("KVITBIT_CANDIDATE_PROBE_COMMAND").pipe(Config.withDefault("")),
      );
      yield* probe(candidate(release, serving, transport), (url) =>
        smokeCandidate({ url, release, transport, fetcher: options.fetcher }),
      );
    }),
    active: (release) => smokeActive(release, active(release, true), options.fetcher),
    observeActive: (release) => smokeActive(release, active(release, false), options.fetcher),
    check: (release) => active(release, true).pipe(Effect.asVoid),
  };
}

const smokeActive = Effect.fn(function* (
  release: ReleaseManifest,
  active: Effect.Effect<string, ReleaseError>,
  fetcher?: Fetcher,
) {
  const origin =
    release.inputs["KVITBIT_APP_ORIGIN"] ??
    (yield* config(Config.String("KVITBIT_APP_ORIGIN").pipe(Config.withDefault(""))));
  const edgeCutover = yield* config(
    Config.Boolean("KVITBIT_EDGE_CUTOVER").pipe(Config.withDefault(false)),
  );
  const resolveActive = active.pipe(Effect.map((url) => (origin === "" ? url : origin)));
  const verifyPublic = Effect.fn(function* (url: string) {
    yield* ready(url, "", fetcher);
    yield* staticMount(url, "/", "text/html", fetcher);
    yield* staticMount(url, "/app/manifest.webmanifest", "application/manifest+json", fetcher);
  });
  if (!edgeCutover) return yield* probe(resolveActive, verifyPublic);
  const publicUrl = yield* resolveActive.pipe(
    Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 12 }),
  );
  // During DNS propagation, keep the retries on the public endpoint. The
  // GCP credentials used to resolve the serving revision may expire.
  return yield* probe(Effect.succeed(publicUrl), verifyPublic, 540, "10 seconds").pipe(
    Effect.timeoutOrElse({
      duration: "90 minutes",
      orElse: () => Effect.fail(failure("Public edge cutover smoke timed out")),
    }),
  );
});

const smokeCandidate = Effect.fn(function* ({
  url,
  release,
  transport,
  fetcher,
}: {
  url: string | undefined;
  release: ReleaseManifest;
  transport: string;
  fetcher: Fetcher | undefined;
}) {
  if (url === undefined) return;
  if (releaseEdgeProvider(release) !== "cloudflare" || transport !== "") {
    return yield* ready(url, transport, fetcher);
  }
  if (!isCloudRunHttpsUrl(url)) {
    return yield* failure("Cloudflare candidate readiness requires an HTTPS Cloud Run URL");
  }
  const secret = yield* config(
    Config.schema(Schema.Redacted(Schema.NonEmptyString), "KVITBIT_EDGE_ORIGIN_SECRET"),
  );
  yield* ready(url, transport, fetcher, secret);
});

const assertUntaggedCandidate = (traffic: readonly (typeof Traffic.Type)[], revision: string) =>
  Effect.fail(failure("The GCP cutback candidate must have no public traffic target")).pipe(
    Effect.when(Effect.succeed(Arr.some(traffic, (entry) => entry.revisionName === revision))),
  );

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

const isCloudRunHttpsUrl = (value: string) => {
  const url = URL.parse(value);
  return url?.protocol === "https:" && Str.endsWith(".run.app")(url.hostname);
};

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

const ready = Effect.fn(function* (
  origin: string,
  transport: string,
  fetcher?: Fetcher,
  secret?: Redacted.Redacted<string>,
) {
  const url = new URL("/readyz", origin).href;
  const body =
    transport !== ""
      ? command([transport, url]).pipe(Effect.flatMap(json))
      : request(
          url,
          secret === undefined ? {} : { headers: { "X-Origin-Secret": Redacted.value(secret) } },
          fetcher,
        ).pipe(Effect.flatMap(responseJson));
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
  times = 12,
  interval: "5 seconds" | "10 seconds" = "5 seconds",
) =>
  check.pipe(
    Effect.flatMap(smoke),
    Effect.retry({ schedule: Schedule.spaced(interval), times }),
    Effect.asVoid,
  );
