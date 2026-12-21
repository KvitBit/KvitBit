import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as BunServices from "@effect/platform-bun/BunServices";
import { requireDatabaseRoleUrl } from "@kvitbit/config-contract";
import * as Arr from "effect/Array";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Predicate from "effect/Predicate";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { expectedNeonDatabase, productionNeonIdentity } from "../resources/neon";
import {
  isPreSplitManifest,
  makeAlchemyRelease,
  releaseEdgeProvider,
  releaseReplayConfig,
  validateManifest,
  withPreSplitRollback,
} from "./alchemy";
import { makeCloudRun } from "./cloud-run";
import { makeConvergence } from "./convergence";
import { checkConsoleDrift, checkMigrationEndpoint, checkNeon } from "./drift";
import {
  makeGcsLedger,
  type ReleaseError,
  type ReleaseLedger,
  type ReleaseLedgerPort,
  ReleaseManifest,
  sameReleaseManifest,
} from "./ledger";
import { isSourceAncestor, makeMigrations, resolveSourceSha } from "./migrations";
import { makeNeonSnapshots } from "./neon-snapshot";
import { makeReleaseOrchestrator } from "./orchestrator";
import {
  type CommandRunner,
  config,
  decode,
  failure,
  json,
  makeCommand,
  makeRedactor,
} from "./support";

const usage = `Usage: bun infra/alchemy/src/release/cli.ts <command>
  seal-manifest <draft.json>
  preflight <manifest.json>
  adopt-active <manifest.json>
  deploy <manifest.json> [--force-contract]
  rollback [release-id]
  drift-check

The existing release ledger defaults to release/<stage>.json in
KVITBIT_ALCHEMY_STATE_BUCKET. Override its path with KVITBIT_RELEASE_LEDGER_OBJECT.
For initial adoption, adopt-active verifies the serving revision and creates
the ledger in phase="adopting" if absent, then reconciles the already-serving
release with pinned traffic via orchestrator.adopt().
Seal with the intended Alchemy environment and save stdout as the release manifest.
Use the normal Alchemy stack settings. The ledger uses GOOGLE_ACCESS_TOKEN when
provided, or obtains an access token from gcloud for each request. Deploy and
drift-check also use NEON_PROJECT_ID, NEON_BRANCH_ID, and NEON_API_KEY.
Deploy reads KVITBIT_DB_MIGRATION_OWNER_URL (or DATABASE_URL_UNPOOLED) for migration
detection and execution.
--force-contract bypasses the production promotion and soak requirement.
KVITBIT_NEON_SNAPSHOT_RETENTION defaults to 1 for Neon's free plan.
Set it higher on projects with room to create a snapshot before pruning.
For managed Resend parity, set KVITBIT_MANAGE_RESEND_DOMAIN and KVITBIT_MAIL_DOMAIN.
Managed production Neon requires KVITBIT_NEON_DATABASE_NAME, KVITBIT_NEON_OWNER_ROLE,
and KVITBIT_NEON_RUNTIME_DATABASE_URL for the separate DML login.

Adopt-active, deploy and rollback must share an external lock, such as a CI concurrency group.
Set KVITBIT_CANDIDATE_PROBE_COMMAND when this runner cannot reach the tagged
Cloud Run URL. The executable receives the tagged /readyz URL as its only
argument and must return the actual response JSON on stdout.`;

const loadTarget = Config.all({
  stage: Config.String("KVITBIT_STAGE"),
  project: Config.String("KVITBIT_GCP_PROJECT_ID"),
  region: Config.String("KVITBIT_GCP_REGION"),
});

const makeAccessToken = Effect.fn("makeAccessToken")(function* (shell: CommandRunner) {
  const cutover = yield* config(
    Config.Boolean("KVITBIT_EDGE_CUTOVER").pipe(Config.withDefault(false)),
  );
  const token = yield* config(Config.String("GOOGLE_ACCESS_TOKEN").pipe(Config.withDefault("")));
  return !cutover && token !== "" ? token : yield* shell(["gcloud", "auth", "print-access-token"]);
});

const loadLedger = Effect.fn(function* (stage: string) {
  const bucket = yield* config(Config.String("KVITBIT_ALCHEMY_STATE_BUCKET"));
  const object = yield* config(
    Config.String("KVITBIT_RELEASE_LEDGER_OBJECT").pipe(
      Config.withDefault(`release/${stage}.json`),
    ),
  );
  const shell = yield* makeCommand();
  return yield* makeGcsLedger({ bucket, object, accessToken: makeAccessToken(shell) });
});

const neonCredentials = config(
  Config.all({
    project: Config.String("NEON_PROJECT_ID"),
    branch: Config.String("NEON_BRANCH_ID"),
    apiKey: Config.String("NEON_API_KEY"),
  }),
);

const createSnapshot = Effect.fn(function* (candidate: ReleaseManifest) {
  const credentials = yield* neonCredentials;
  const retention = yield* config(
    Config.Int("KVITBIT_NEON_SNAPSHOT_RETENTION").pipe(Config.withDefault(1)),
  );
  const snapshots = yield* makeNeonSnapshots({ ...credentials, retention });
  yield* snapshots.create(candidate);
});

type AlchemyReleaseAdapter = Effect.Success<ReturnType<typeof makeAlchemyRelease>>;
type CloudRunAdapter = Effect.Success<ReturnType<typeof makeCloudRun>>;
type MigrationsAdapter = Effect.Success<ReturnType<typeof makeMigrations>>;

const loadRelease = Effect.fn(function* (fs: FileSystem.FileSystem) {
  const target = yield* config(loadTarget);
  const ledger = yield* loadLedger(target.stage);
  const alchemy = yield* makeAlchemyRelease(target.stage);
  const cloudRun = yield* makeCloudRun({ target });
  const http = yield* HttpClient.HttpClient;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const convergence = yield* makeConvergence(target);
  const migrations = yield* makeMigrations(fs);
  const driftCheck = makeDriftCheck({ target, alchemy, cloudRun, http, spawner });
  const recovery = withPreSplitRollback({
    alchemy,
    convergence: {
      verify: (manifest) => convergence.verify(manifest).pipe(withReleaseConfig(manifest)),
    },
    restoreTraffic: cloudRun.restoreTraffic,
  });
  const release = makeReleaseOrchestrator({
    ledger,
    alchemy: recovery.alchemy,
    snapshots: {
      create: (candidate) =>
        createSnapshot(candidate).pipe(Effect.provideService(HttpClient.HttpClient, http)),
    },
    migrations,
    isAncestor: (ancestor, descendant) =>
      isSourceAncestor(ancestor, descendant).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
    convergence: recovery.convergence,
    health: {
      candidate: cloudRun.candidate,
      active: (manifest) => cloudRun.active(manifest).pipe(withReleaseConfig(manifest)),
    },
    drift: { check: driftCheck },
  });
  const adoptActive = Effect.fn(function* (manifest: ReleaseManifest) {
    // Verification skips pre-split manifests, and seeding the ledger before adopt fails would strand it.
    if (isPreSplitManifest(manifest)) {
      return yield* failure("Adopt the serving release with a manifest sealed by current code");
    }
    yield* alchemy.verify(manifest);
    yield* seedAdoption(
      ledger,
      manifest,
      Effect.asVoid(cloudRun.observeActive(manifest).pipe(withReleaseConfig(manifest))),
    );
    yield* release.adopt(manifest);
  });
  const preflight = (manifest: ReleaseManifest) =>
    preflightDeploy({
      ledger,
      candidate: manifest,
      driftCheck,
      migrationPreflight: (candidate) => runMigrationPreflight(migrations, candidate),
    });
  return { release, adoptActive, preflight };
});

const checkCandidateDrift = Effect.fn(function* ({
  active,
  candidate,
  credentials,
  identity,
  alchemy,
}: {
  readonly active: ReleaseManifest;
  readonly candidate: ReleaseManifest | undefined;
  readonly credentials: {
    readonly project: string;
    readonly branch: string;
    readonly apiKey: string;
  };
  readonly identity: Effect.Success<ReturnType<typeof productionDatabaseIdentity>>;
  readonly alchemy: AlchemyReleaseAdapter;
}) {
  if (candidate === undefined || candidate.releaseId === active.releaseId) return;
  const database = yield* requireDatabaseRoleUrl("MIGRATION_OWNER").pipe(
    Effect.mapError(() => failure("Missing or invalid release migration database URL")),
  );
  yield* checkMigrationEndpoint({ ...credentials, database, identity });
  yield* alchemy.preflight(candidate, active);
});

const makeDriftCheck = ({
  target,
  alchemy,
  cloudRun,
  http,
  spawner,
}: {
  readonly target: { readonly stage: string; readonly project: string; readonly region: string };
  readonly alchemy: AlchemyReleaseAdapter;
  readonly cloudRun: CloudRunAdapter;
  readonly http: HttpClient.HttpClient;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
}) =>
  Effect.fn(function* (active: ReleaseManifest, candidate?: ReleaseManifest) {
    yield* alchemy.verify(active);
    const zones = driftDnsZones(active, candidate);
    yield* cloudRun.check(active);
    yield* checkConsoleDrift(target, zones).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      withReleaseConfig(active),
    );
    const credentials = yield* neonCredentials;
    const identity = yield* productionDatabaseIdentity(target.stage, credentials);
    yield* checkNeon(credentials.project, credentials.branch, credentials.apiKey).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    yield* checkCandidateDrift({ active, candidate, credentials, identity, alchemy }).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
  });

const runMigrationPreflight = (migrations: MigrationsAdapter, candidate: ReleaseManifest) =>
  migrations.preflight !== undefined
    ? Effect.asVoid(migrations.preflight(candidate))
    : Effect.asVoid(migrations.pending(candidate));

const driftDnsZones = (active: ReleaseManifest, candidate: ReleaseManifest | undefined) => {
  const cloudflare =
    releaseEdgeProvider(active) === "cloudflare" ||
    (candidate !== undefined && releaseEdgeProvider(candidate) === "cloudflare");
  return cloudflare ? "" : (active.inputs["KVITBIT_DNS_ZONES"] ?? "");
};

const checkAdoption = Effect.fn(function* (state: ReleaseLedger, manifest: ReleaseManifest) {
  if (!sameReleaseManifest(state.lkgManifest, manifest)) {
    return yield* failure("Release ledger already belongs to a different operation");
  }
  if (state.phase === "idle") return;
  if (state.phase === "adopting" && sameReleaseManifest(state.candidateManifest, manifest)) {
    return;
  }
  return yield* failure("Release ledger already belongs to a different operation");
});

export const seedAdoption = Effect.fn(function* (
  ledger: ReleaseLedgerPort,
  manifest: ReleaseManifest,
  observeActive: Effect.Effect<void, ReleaseError>,
) {
  const current = yield* ledger.read.pipe(
    Effect.catchIf(
      (error) => error.message === "GCS release ledger request returned 404",
      () => Effect.undefined,
    ),
  );
  if (current !== undefined) return yield* checkAdoption(current, manifest);

  yield* observeActive;
  yield* ledger
    .write("0", {
      phase: "adopting",
      lkgManifest: manifest,
      history: [],
      candidateManifest: manifest,
    })
    .pipe(
      Effect.catch((error) =>
        ledger.read.pipe(
          Effect.mapError(() => error),
          Effect.tap((state) => checkAdoption(state, manifest)),
        ),
      ),
    );
});

const withReleaseConfig = (manifest: ReleaseManifest) =>
  Effect.provideServiceEffect(ConfigProvider.ConfigProvider, releaseReplayConfig(manifest));

const productionDatabaseIdentity = Effect.fn(function* (
  stage: string,
  neon: { readonly project: string; readonly branch: string },
) {
  const managed = yield* config(
    Config.Boolean("KVITBIT_MANAGE_NEON_PROJECT").pipe(Config.withDefault(false)),
  );
  if (stage !== "prod" || !managed) return;
  if (
    neon.project !== productionNeonIdentity.projectId ||
    neon.branch !== productionNeonIdentity.branchId
  ) {
    return yield* failure("Neon release settings differ from the managed production project");
  }
  return yield* config(expectedNeonDatabase);
});

const readInput = (fs: FileSystem.FileSystem, file: string) =>
  fs
    .readFileString(file)
    .pipe(Effect.mapError(() => failure("Could not read the release CLI input file")));

export const preflightDeploy = Effect.fn(function* ({
  ledger,
  candidate,
  driftCheck,
  migrationPreflight,
}: {
  readonly ledger: Pick<ReleaseLedgerPort, "read">;
  readonly candidate: ReleaseManifest;
  readonly driftCheck: (
    active: ReleaseManifest,
    candidate?: ReleaseManifest,
  ) => Effect.Effect<void, ReleaseError>;
  readonly migrationPreflight: (candidate: ReleaseManifest) => Effect.Effect<void, ReleaseError>;
}) {
  const before = yield* ledger.read;
  if (before.phase !== "idle") return;
  if (before.lkgManifest.releaseId === candidate.releaseId) {
    yield* driftCheck(before.lkgManifest);
  } else {
    yield* driftCheck(before.lkgManifest, candidate);
    yield* migrationPreflight(candidate);
  }
  const after = yield* ledger.read;
  if (after.generation !== before.generation) {
    return yield* failure("Release ledger changed during deploy preflight");
  }
});

const runManifestCommand = Effect.fn(function* (
  fs: FileSystem.FileSystem,
  action: "seal-manifest" | "preflight" | "adopt-active" | "deploy",
  operand: string | undefined,
  forceContract: boolean,
) {
  if (operand === undefined) return yield* failure(usage);
  const manifest = yield* readInput(fs, operand).pipe(
    Effect.flatMap(json),
    Effect.flatMap(decode(ReleaseManifest, "Invalid release manifest")),
  );
  if (action === "seal-manifest") return yield* printSealedManifest(manifest);

  yield* validateManifest(manifest);
  const { release, adoptActive, preflight } = yield* loadRelease(fs);
  if (action === "adopt-active") return yield* adoptActive(manifest);

  const sourceSha = yield* resolveSourceSha("HEAD");
  if (manifest.sourceSha !== undefined && manifest.sourceSha !== sourceSha) {
    return yield* failure("Release manifest source SHA does not match the migration checkout");
  }
  if (action === "preflight") return yield* preflight(manifest);
  yield* release.deploy(manifest, { forceContract, checkoutSourceSha: sourceSha });
});

const runLedgerCommand = Effect.fn(function* (
  fs: FileSystem.FileSystem,
  action: "rollback" | "drift-check",
  operand: string | undefined,
) {
  if (action === "drift-check" && operand !== undefined) return yield* failure(usage);
  const { release } = yield* loadRelease(fs);
  if (action === "rollback") yield* release.rollback(operand);
  else yield* release.driftCheck;
});

export const runReleaseCli = Effect.fn(function* (args: readonly string[]) {
  const [action, operand, ...extra] = args;
  if (action === "--help" || action === "-h") {
    yield* Console.log(usage);
    return;
  }
  const forceContract =
    action === "deploy" && extra.length === 1 && extra[0] === "--force-contract";
  if (extra.length > 0 && !forceContract) return yield* failure(usage);
  const fs = yield* FileSystem.FileSystem;
  switch (action) {
    case "seal-manifest":
    case "preflight":
    case "adopt-active":
    case "deploy":
      return yield* runManifestCommand(fs, action, operand, forceContract);
    case "rollback":
    case "drift-check":
      return yield* runLedgerCommand(fs, action, operand);
    default:
      return yield* failure(usage);
  }
});

const printSealedManifest = Effect.fn(function* (draft: ReleaseManifest) {
  const stage = yield* config(Config.String("KVITBIT_STAGE"));
  const alchemy = yield* makeAlchemyRelease(stage);
  const sealed = yield* alchemy.seal(draft);
  const output = yield* Schema.encodeEffect(Schema.fromJsonString(ReleaseManifest))(sealed).pipe(
    Effect.mapError(() => failure("Could not encode the sealed release manifest")),
  );
  yield* Console.log(output);
});

// Recovery wraps both failures as `cause: [releaseCause, recoveryError]`; print the whole chain.
const maxCauseDepth = 8;

const causedBy = (entry: string) =>
  Arr.join(
    Arr.map(Str.split(`caused by: ${entry}`, "\n"), (line) => `  ${line}`),
    "\n",
  );

const isFailure = Schema.is(
  Schema.Struct({ message: Schema.String, cause: Schema.optionalKey(Schema.Unknown) }),
);

const describeReason = (reason: Cause.Reason<unknown>, depth: number) => {
  if (Cause.isFailReason(reason)) return describeCause(reason.error, depth);
  return Cause.isDieReason(reason) ? describeCause(reason.defect, depth) : ["interrupted"];
};

const describeCause = (cause: unknown, depth: number): ReadonlyArray<string> => {
  if (depth > maxCauseDepth) return ["(further causes omitted)"];
  if (Cause.isCause(cause)) {
    return Arr.flatMap(cause.reasons, (reason) => describeReason(reason, depth + 1));
  }
  if (Arr.isArray(cause)) return Arr.flatMap(cause, (item) => describeCause(item, depth + 1));
  if (!isFailure(cause)) return [String(cause)];
  const nested = Predicate.isNullish(cause.cause) ? [] : describeCause(cause.cause, depth + 1);
  return [Arr.join([cause.message, ...Arr.map(nested, causedBy)], "\n")];
};

/** Formats a release failure with every nested cause, redacting secrets as subprocess output is. */
export const formatReleaseFailure = Effect.fn(function* (cause: unknown) {
  const redact = yield* makeRedactor([]);
  const lines = Str.split(Arr.join(describeCause(cause, 0), "\n"), "\n");
  return Arr.join(Arr.map(lines, redact), "\n");
});

if (import.meta.main) {
  BunRuntime.runMain(
    runReleaseCli(process.argv.slice(2)).pipe(
      Effect.provide([BunServices.layer, FetchHttpClient.layer]),
      // Defects get the redacting report too; interrupt-only causes keep the runtime's teardown.
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          formatReleaseFailure(cause).pipe(
            Effect.flatMap((report) => Console.error(report)),
            Effect.tap(() =>
              Effect.sync(() => {
                process.exitCode = 1;
              }),
            ),
          ),
      ),
    ),
  );
}
