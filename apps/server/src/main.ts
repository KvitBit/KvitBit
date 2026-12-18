/**
 * Production HTTP server entrypoint (`bun apps/server/src/main.ts`).
 *
 * Per board agreements #871, #878, #908, #913 and core-ports S5/S6:
 * - Binds `$HOST:$PORT` (default `0.0.0.0:8080`).
 * - Uses `DATABASE_URL` (pooled runtime-role DML connection). Never runs migrations at boot.
 * - `KVITBIT_RUNNER_MODE=single`: runs in-process `SingleRunnerRuntimeLive` + all 7 workflows +
 *   all 6 ClusterCrons alongside the HTTP server.
 * - `KVITBIT_RUNNER_MODE=cluster`: runs `ClusterClientRuntimeLive` (client-only sharding over
 *   `SqlMessageStorage`) and serves HTTP only; workflows and crons execute on `worker.ts`.
 */

import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import {
  CoreLive,
  IdGeneratorLive,
  PersonalWebhooksLive,
  PushDevicesLive,
  WebhooksLive,
} from "@kvitbit/core";
import * as Effect from "effect/Effect";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import { AllRoutesLive, EdgeServicesLive } from "./app";
import { ServerConfig } from "./config";
import { loadBootRuntimeConfig, makeRuntimeEnvLayer } from "./config-contract";
import { withRequestLogging } from "./http/edge/requestId";
import { runServerMain } from "./logging/logger";
import { PersistenceLive, PgDatabaseLive } from "./persistence";
import { ServerDocumentProjectionsLive } from "./projections/documents";
import {
  ClusterClientRuntimeLive,
  CronsLive,
  SingleRunnerRuntimeLive,
  WorkflowHandlersLive,
} from "./runtime";
import { AnalyticsLive } from "./runtime/analytics";
import { pgSyncBroadcaster } from "./runtime/syncBroadcaster";
import { CoreExternalPortsLive } from "./wiring";

const ServerCoreLive = Layer.mergeAll(
  ServerDocumentProjectionsLive.pipe(Layer.provideMerge(CoreLive)),
  PushDevicesLive,
  WebhooksLive,
  PersonalWebhooksLive,
);

const ServerRuntimeLive = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig;

    const httpLayer = HttpRouter.serve(AllRoutesLive, {
      routerConfig: { maxParamLength: 2048 },
      disableLogger: true,
      middleware: (handle) => handle.pipe(HttpMiddleware.logger, withRequestLogging),
    }).pipe(
      Layer.provide(EdgeServicesLive),
      Layer.provide(pgSyncBroadcaster(config.listenerUrl)),
      Layer.provide(
        NodeHttpServer.layer(createServer, {
          host: config.host,
          port: config.port,
        }),
      ),
    );

    if (config.runnerMode === "cluster") {
      return httpLayer.pipe(
        Layer.provide(ServerCoreLive),
        Layer.provide(IdGeneratorLive),
        Layer.provide(CoreExternalPortsLive),
        Layer.provide(PersistenceLive),
        Layer.provide(ClusterClientRuntimeLive),
        Layer.provide(PgDatabaseLive),
      );
    }

    const singleNodeWorkers = Layer.mergeAll(WorkflowHandlersLive, CronsLive);
    return Layer.merge(httpLayer, singleNodeWorkers).pipe(
      Layer.provide(ServerCoreLive),
      Layer.provide(IdGeneratorLive),
      Layer.provide(CoreExternalPortsLive),
      Layer.provide(PersistenceLive),
      Layer.provide(SingleRunnerRuntimeLive),
      Layer.provide(PgDatabaseLive),
    );
  }),
).pipe(Layer.provide(AnalyticsLive));

export const serverProgram = Effect.gen(function* () {
  const boot = yield* loadBootRuntimeConfig("server");
  const config = yield* ServerConfig;
  yield* Effect.logInfo("Starting Kvitbit server", {
    env: boot.env,
    host: config.host,
    port: config.port,
    runnerMode: config.runnerMode,
    appOrigin: config.appOrigin,
    emailMode: boot.email.mode,
    blobDriver: boot.blob.driver,
    pushMode: boot.push.mode,
    webhookMode: boot.webhook.mode,
  });
  return yield* Layer.launch(ServerRuntimeLive);
});

// Older Node versions lack import.meta.main.
const entryPath = process.argv[1] ?? "";
const isMain =
  import.meta.main ?? (Str.endsWith("main.ts")(entryPath) || Str.endsWith("main.js")(entryPath));

if (isMain) {
  runServerMain(serverProgram.pipe(Effect.provide(makeRuntimeEnvLayer(process.env))));
}
