/**
 * Standalone Effect Cluster worker entrypoint (`bun apps/server/src/worker.ts`).
 *
 * Per board agreements #908 and #913:
 * - Plain Effect Cluster runner over HTTP with DML-only SQL storage.
 * - Uses `RUNNER_DIRECT` (`KVITBIT_DB_RUNNER_DIRECT_URL` / `DATABASE_URL_UNPOOLED`, falling back
 *   to `APP_POOL` in dev/single-role setups).
 * - Advertises `RunnerAddress = HOST:PORT` (default `PORT = 34431`), listens on `0.0.0.0:PORT`.
 * - Composes `PersistenceLive`, `CoreExternalPortsLive`, `CoreLive`, all 7 workflows, and all
 *   6 ClusterCrons. No `KvitbitRunner` entity or `entities.ts`.
 */
import { CoreLive, IdGeneratorLive } from "@kvitbit/core";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import {
  BootRuntimeConfig,
  loadBootRuntimeConfig,
  makeRuntimeEnvLayer,
  optionalDatabaseRoleUrl,
} from "./config-contract";
import { WorkerCloudLoggingDiagnosticsLive } from "./logging/cloudLogging";
import { runServerMain } from "./logging/logger";
import { PersistenceLive, PgWorkerDatabaseLive } from "./persistence";
import { ServerDocumentProjectionsLive } from "./projections/documents";
import { ClusterWorkerRuntimeLive, CronsLive, WorkflowHandlersLive } from "./runtime";
import { AnalyticsLive } from "./runtime/analytics";
import { CoreExternalPortsLive } from "./wiring";

const ServerCoreLive = ServerDocumentProjectionsLive.pipe(Layer.provideMerge(CoreLive));

const WorkerDatabaseLive = Layer.unwrap(
  Effect.gen(function* () {
    const ambient = yield* ConfigProvider.ConfigProvider;
    const direct = yield* optionalDatabaseRoleUrl("RUNNER_DIRECT");
    const pooled = yield* optionalDatabaseRoleUrl("APP_POOL");
    const env: Record<string, string> = {};
    if (Option.isSome(direct)) env["DATABASE_URL_UNPOOLED"] = Redacted.value(direct.value);
    if (Option.isSome(pooled)) env["DATABASE_URL"] = Redacted.value(pooled.value);
    return PgWorkerDatabaseLive.pipe(
      Layer.provide(
        ConfigProvider.fromEnv({ env }).pipe(ConfigProvider.orElse(ambient), ConfigProvider.layer),
      ),
    );
  }),
);

/**
 * Complete worker composition:
 * 1. `WorkerDatabaseLive` provides `SqlClient` via `RUNNER_DIRECT` (`KVITBIT_DB_RUNNER_DIRECT_URL` /
 *    `DATABASE_URL_UNPOOLED`), falling back to `APP_POOL` (`KVITBIT_DB_APP_POOL_URL` / `DATABASE_URL`).
 * 2. `ClusterWorkerRuntimeLive` starts the HTTP runner (`Sharding`, `WorkflowEngine`).
 * 3. `PersistenceLive` + `CoreExternalPortsLive` + `IdGeneratorLive` provide all persistence and external ports.
 * 4. `CoreLive` + `ServerDocumentProjectionsLive` provide all 9 domain modules + job services + server read projections.
 * 5. `WorkflowHandlersLive` and `CronsLive` register the 7 workflows and 6 ClusterCrons.
 */
export const WorkerLive = Layer.mergeAll(WorkflowHandlersLive, CronsLive).pipe(
  Layer.provideMerge(ServerCoreLive),
  Layer.provideMerge(IdGeneratorLive),
  Layer.provideMerge(CoreExternalPortsLive),
  Layer.provideMerge(PersistenceLive),
  Layer.provideMerge(ClusterWorkerRuntimeLive),
  Layer.provide(WorkerDatabaseLive),
  Layer.provide(AnalyticsLive),
  Layer.provide(WorkerCloudLoggingDiagnosticsLive),
);

export const workerProgram = Effect.gen(function* () {
  const boot = yield* loadBootRuntimeConfig("worker");
  yield* Effect.logInfo("Starting Kvitbit cluster worker", {
    env: boot.env,
    appOrigin: boot.appOrigin,
    emailMode: boot.email.mode,
    blobDriver: boot.blob.driver,
    pushMode: boot.push.mode,
    webhookMode: boot.webhook.mode,
  });
  return yield* Layer.launch(
    WorkerLive.pipe(Layer.provide(Layer.succeed(BootRuntimeConfig, boot))),
  );
});

// Older Node versions lack import.meta.main.
const entryPath = process.argv[1] ?? "";
const isMain =
  import.meta.main ??
  (Str.endsWith("worker.ts")(entryPath) || Str.endsWith("worker.js")(entryPath));

if (isMain) {
  runServerMain(workerProgram.pipe(Effect.provide(makeRuntimeEnvLayer(process.env))));
}
