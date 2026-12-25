/**
 * Ships structured diagnostic events and signals from Compute Engine workers directly to Cloud
 * Logging (`entries:write`) through the generated `@distilled.cloud/gcp/logging_v2` client so
 * log-based alert policies observe worker-originated signals (such as `attempt_unresolved` from
 * `ImportLeaseExpiryWorkflow`) without a COS logging agent.
 */
import { fromMetadataServer } from "@distilled.cloud/gcp/Credentials";
import { type WriteEntriesRequest, writeEntries } from "@distilled.cloud/gcp/logging_v2";
import {
  WORKER_DIAGNOSTIC_LOG_ID_ENV,
  WORKER_DIAGNOSTIC_RESOURCE_TYPE,
  workerDiagnosticLogName,
} from "@kvitbit/config-contract";
import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import {
  type DiagnosticSignal,
  DiagnosticSignalSink,
  DiagnosticSink,
  DiagnosticSinkError,
  diagnosticRecordLogPayload,
  diagnosticSignalLogPayload,
  emitSignalToLog,
  emitToStructuredLog,
  makeDeduplicatingSink,
  type SerializedDiagnosticRecord,
  type StructuredDiagnosticLogPayload,
} from "./diagnostics";
import { RequestLogContext } from "./trace";

const writeTimeout = Duration.seconds(10);

const buildCloudLoggingWriteRequest = ({
  projectId,
  logId,
  payload,
}: {
  readonly projectId: string;
  readonly logId: string;
  readonly payload: StructuredDiagnosticLogPayload;
}): WriteEntriesRequest => ({
  logName: workerDiagnosticLogName({ projectId, logId }),
  resource: {
    type: WORKER_DIAGNOSTIC_RESOURCE_TYPE,
    labels: { project_id: projectId },
  },
  entries: [
    {
      severity: payload.severity,
      jsonPayload: {
        message: payload.message,
        annotations: payload.annotations,
      },
    },
  ],
});

type CloudLoggingServices = Effect.Services<ReturnType<typeof writeEntries>>;

/**
 * Provides both `DiagnosticSink` and `DiagnosticSignalSink` that emit to local structured logs
 * and forward the identical payload to Cloud Logging `entries:write`.
 */
export const makeCloudLoggingDiagnosticLayers = ({
  projectId,
  logId,
}: {
  readonly projectId: string;
  readonly logId: string;
}): Layer.Layer<never, never, CloudLoggingServices> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const services = yield* Effect.context<CloudLoggingServices>();

      const sendPayload = (
        payload: StructuredDiagnosticLogPayload,
      ): Effect.Effect<void, DiagnosticSinkError> =>
        writeEntries(buildCloudLoggingWriteRequest({ projectId, logId, payload })).pipe(
          Effect.catch((error) =>
            Effect.logError("Worker Cloud Logging diagnostic write failed", {
              logId,
              reason: error._tag,
            }).pipe(Effect.andThen(Effect.fail(DiagnosticSinkError.make({ reason: error._tag })))),
          ),
          Effect.timeoutOption(writeTimeout),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.logError("Worker Cloud Logging diagnostic write timed out", { logId }).pipe(
                  Effect.andThen(Effect.fail(DiagnosticSinkError.make({ reason: "timeout" }))),
                ),
              onSome: () => Effect.void,
            }),
          ),
          Effect.provide(services),
        );

      const diagnosticSink = makeDeduplicatingSink({
        inner: {
          emit: Effect.fnUntraced(function* (record: SerializedDiagnosticRecord) {
            yield* emitToStructuredLog(record);
            const correlation = yield* RequestLogContext;
            yield* sendPayload(diagnosticRecordLogPayload({ record, correlation }));
          }),
        },
      });

      const signalSink = {
        emit: Effect.fnUntraced(function* (signal: DiagnosticSignal) {
          yield* emitSignalToLog(signal);
          yield* sendPayload(diagnosticSignalLogPayload(signal)).pipe(
            Effect.catch((error) =>
              Effect.logDebug("Worker Cloud Logging signal delivery failed", {
                logId,
                reason: error.reason,
              }),
            ),
          );
        }),
      };

      return Layer.mergeAll(
        Layer.succeed(DiagnosticSink, diagnosticSink),
        Layer.succeed(DiagnosticSignalSink, signalSink),
      );
    }),
  );

const firstNonEmpty = (values: ReadonlyArray<Option.Option<string>>): string | undefined =>
  Option.getOrUndefined(
    Arr.findFirst(
      Arr.map(values, (value) =>
        value.pipe(
          Option.getOrElse(() => ""),
          Str.trim,
        ),
      ),
      (value) => value !== "",
    ),
  );

/**
 * Enables worker Cloud Logging delivery whenever `KVITBIT_WORKER_DIAGNOSTIC_LOG_ID` and a GCP
 * project ID are set (GCP cluster runners). Falls back to stdout-only defaults in local dev/tests.
 */
export const WorkerCloudLoggingDiagnosticsLive: Layer.Layer<never> = Layer.unwrap(
  Effect.gen(function* () {
    const optional = (name: string) => Config.option(Config.String(name));
    const env = yield* Config.all({
      logId: optional(WORKER_DIAGNOSTIC_LOG_ID_ENV),
      googleProject: optional("GOOGLE_CLOUD_PROJECT"),
      gcpProject: optional("GCP_PROJECT"),
      kvitbitProject: optional("KVITBIT_GCP_PROJECT_ID"),
      storageProject: optional("KVITBIT_GCS_PROJECT"),
    });
    const logId = firstNonEmpty([env.logId]);
    const projectId = firstNonEmpty([
      env.googleProject,
      env.gcpProject,
      env.kvitbitProject,
      env.storageProject,
    ]);
    if (logId === undefined || projectId === undefined) {
      return Layer.empty;
    }
    return makeCloudLoggingDiagnosticLayers({ projectId, logId }).pipe(
      Layer.provide(fromMetadataServer({ project: projectId })),
      Layer.provide(FetchHttpClient.layer),
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("Unable to read worker Cloud Logging configuration", error).pipe(
        Effect.as(Layer.empty),
      ),
    ),
  ),
);
