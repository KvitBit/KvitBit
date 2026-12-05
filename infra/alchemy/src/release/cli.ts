import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { expectedNeonDatabase, productionNeonIdentity } from "../resources/neon";
import { makeAlchemyRelease, releaseReplayConfig, validateManifest } from "./alchemy";
import { makeCloudRun } from "./cloud-run";
import { makeConvergence } from "./convergence";
import { checkConsoleDrift, checkMigrationEndpoint, checkNeon } from "./drift";
import { makeGcsLedger, ReleaseManifest } from "./ledger";
import { makeMigrations } from "./migrations";
import { makeNeonSnapshots } from "./neon-snapshot";
import { makeReleaseOrchestrator } from "./orchestrator";
import { gateAdoptionPlan } from "./plan-gate";
import { command, config, decode, failure, json } from "./support";

const usage = `Usage: bun infra/alchemy/src/release/cli.ts <command>
  seal-manifest <draft.json>
  adopt-active <manifest.json>
  deploy <manifest.json>
  rollback [release-id]
  drift-check
  plan-adopt-gate <plan-output-file>

The existing release ledger defaults to release/<stage>.json in
KVITBIT_ALCHEMY_STATE_BUCKET. Override its path with KVITBIT_RELEASE_LEDGER_OBJECT.
For initial adoption, adopt-active verifies the serving revision and creates
the ledger if absent, then reconciles the already-serving release with pinned traffic.
Seal with the intended Alchemy environment and save stdout as the release manifest.
Use the normal Alchemy stack settings. The ledger uses GOOGLE_ACCESS_TOKEN when
provided, or obtains an access token from gcloud for each request. Deploy and
drift-check also use NEON_PROJECT_ID, NEON_BRANCH_ID, and NEON_API_KEY.
Deploy reads DATABASE_URL_UNPOOLED for migration detection and execution.
KVITBIT_NEON_SNAPSHOT_RETENTION defaults to 5.
For managed Resend parity, set KVITBIT_MANAGE_RESEND_DOMAIN and KVITBIT_MAIL_DOMAIN.
Managed production Neon requires KVITBIT_NEON_DATABASE_NAME, KVITBIT_NEON_OWNER_ROLE,
and KVITBIT_NEON_RUNTIME_DATABASE_URL for the separate DML login.

Adopt-active, deploy and rollback must share an external lock, such as a CI concurrency group.
Set KVITBIT_CANDIDATE_PROBE_COMMAND when this runner cannot reach the tagged
Cloud Run URL. The executable receives the tagged /readyz URL as its only
argument and must return the actual response JSON on stdout.`;

const loadRelease = Effect.fn(function* (fs: FileSystem.FileSystem) {
  const stage = yield* config(Config.String("KVITBIT_STAGE"));
  const project = yield* config(Config.String("KVITBIT_GCP_PROJECT_ID"));
  const region = yield* config(Config.String("KVITBIT_GCP_REGION"));
  const bucket = yield* config(Config.String("KVITBIT_ALCHEMY_STATE_BUCKET"));
  const object = yield* config(
    Config.String("KVITBIT_RELEASE_LEDGER_OBJECT").pipe(
      Config.withDefault(`release/${stage}.json`),
    ),
  );
  const target = { stage, project, region };
  const ledger = makeGcsLedger({
    bucket,
    object,
    accessToken: config(Config.String("GOOGLE_ACCESS_TOKEN").pipe(Config.withDefault(""))).pipe(
      Effect.filterOrElse(
        (token) => token !== "",
        () => command(["gcloud", "auth", "print-access-token"]),
      ),
    ),
  });
  const alchemy = makeAlchemyRelease(stage);
  const cloudRun = makeCloudRun({ target });
  const http = yield* HttpClient.HttpClient;
  const convergence = makeConvergence(target);
  const neon = Effect.gen(function* () {
    return {
      project: yield* config(Config.String("NEON_PROJECT_ID")),
      branch: yield* config(Config.String("NEON_BRANCH_ID")),
      apiKey: yield* config(Config.String("NEON_API_KEY")),
    };
  });

  const release = makeReleaseOrchestrator({
    ledger,
    alchemy,
    snapshots: {
      create: Effect.fn(function* (candidate) {
        const credentials = yield* neon;
        const retention = yield* config(
          Config.Int("KVITBIT_NEON_SNAPSHOT_RETENTION").pipe(Config.withDefault(5)),
        );
        yield* makeNeonSnapshots({ ...credentials, retention }).create(candidate);
      }),
    },
    migrations: makeMigrations(fs),
    convergence: {
      verify: (manifest) => convergence.verify(manifest).pipe(withReleaseConfig(manifest)),
    },
    health: {
      candidate: cloudRun.candidate,
      active: (manifest) => cloudRun.active(manifest).pipe(withReleaseConfig(manifest)),
    },
    drift: {
      check: Effect.fn(function* (active, candidate?: ReleaseManifest) {
        yield* alchemy.verify(active);
        const zones = active.inputs["KVITBIT_DNS_ZONES"] ?? "";
        yield* cloudRun.check(active);
        yield* checkConsoleDrift(target, zones).pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          withReleaseConfig(active),
        );
        const credentials = yield* neon;
        const identity = yield* productionDatabaseIdentity(target.stage, credentials);
        yield* checkNeon(credentials.project, credentials.branch, credentials.apiKey);
        if (candidate !== undefined && candidate.releaseId !== active.releaseId) {
          const database = yield* config(Config.Redacted("DATABASE_URL_UNPOOLED"));
          yield* checkMigrationEndpoint({ ...credentials, database, identity });
          yield* alchemy.preflight(candidate, active);
        }
      }),
    },
  });
  const adoptActive = Effect.fn(function* (manifest: ReleaseManifest) {
    yield* alchemy.verify(manifest);
    yield* cloudRun.observeActive(manifest).pipe(withReleaseConfig(manifest));
    yield* ledger.write("0", {
      phase: "rolling_back",
      lkgManifest: manifest,
      history: [],
      candidateManifest: manifest,
    });
    yield* release.rollback(manifest.releaseId);
  });
  return { release, adoptActive };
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

const run = Effect.fn(function* (args: readonly string[]) {
  const [action, operand, ...extra] = args;
  const fs = yield* FileSystem.FileSystem;
  const read = (file: string) =>
    fs
      .readFileString(file)
      .pipe(Effect.mapError(() => failure("Could not read the release CLI input file")));
  if (action === "--help" || action === "-h") {
    process.stdout.write(`${usage}\n`);
    return;
  }
  if (extra.length > 0) return yield* failure(usage);

  switch (action) {
    case "plan-adopt-gate":
      if (operand === undefined) return yield* failure(usage);
      yield* read(operand).pipe(Effect.flatMap(gateAdoptionPlan));
      return;
    case "seal-manifest":
    case "adopt-active":
    case "deploy": {
      if (operand === undefined) return yield* failure(usage);
      const manifest = yield* read(operand).pipe(
        Effect.flatMap(json),
        Effect.flatMap(decode(ReleaseManifest, "Invalid release manifest")),
      );
      if (action === "seal-manifest") {
        yield* printSealedManifest(manifest);
        return;
      }
      yield* validateManifest(manifest);
      const { release, adoptActive } = yield* loadRelease(fs);
      if (action === "adopt-active") yield* adoptActive(manifest);
      else yield* release.deploy(manifest);
      return;
    }
    case "rollback": {
      const { release } = yield* loadRelease(fs);
      yield* release.rollback(operand);
      return;
    }
    case "drift-check": {
      if (operand !== undefined) return yield* failure(usage);
      const { release } = yield* loadRelease(fs);
      yield* release.driftCheck;
      return;
    }
    default:
      return yield* failure(usage);
  }
});

const printSealedManifest = Effect.fn(function* (draft: ReleaseManifest) {
  const stage = yield* config(Config.String("KVITBIT_STAGE"));
  const sealed = yield* makeAlchemyRelease(stage).seal(draft);
  const output = yield* Schema.encodeEffect(Schema.fromJsonString(ReleaseManifest))(sealed).pipe(
    Effect.mapError(() => failure("Could not encode the sealed release manifest")),
  );
  process.stdout.write(`${output}\n`);
});

if (import.meta.main) {
  BunRuntime.runMain(
    run(process.argv.slice(2)).pipe(
      // @effect-diagnostics-next-line strictEffectProvide:off -- CLI entry point.
      Effect.provide(Layer.merge(BunFileSystem.layer, FetchHttpClient.layer)),
      Effect.catch((error) =>
        Effect.sync(() => {
          process.stderr.write(`${error.message}\n`);
          process.exitCode = 1;
        }),
      ),
    ),
  );
}
