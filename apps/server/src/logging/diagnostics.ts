/**
 * Structured R5 operational diagnostics, exhaustive failure classification, and strict
 * allowlist serialization. Never serializes whole errors, raw URLs, headers, export data,
 * request keys, payload hashes, RPC IDs, lookup handles, or warning text.
 */

import { EdgeError, ImportProviderIdSchema } from "@kvitbit/api-contract";
import { CoreError, type UnavailableDependency } from "@kvitbit/domain/contract";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Metric from "effect/Metric";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as Types from "effect/Types";
import { freshRequestId, RequestLogContext } from "./trace";

const DIAGNOSTIC_SCHEMA_VERSION = 1 as const;

const DiagnosticEventKind = Schema.Literals([
  "request_outcome",
  "attempt_started",
  "attempt_terminal",
  "attempt_unresolved",
  "attempt_reconciled",
  "operation_failure",
]);
export type DiagnosticEventKind = typeof DiagnosticEventKind.Type;

export const DIAGNOSTIC_SIGNAL_EVENT = "diagnostic_signal" as const;

const DiagnosticSignalKind = Schema.Literals([
  "sink_delivery_failed",
  "unknown_classification",
  "attempt_unresolved",
  "missing_terminal_evidence",
]);
type DiagnosticSignalKind = typeof DiagnosticSignalKind.Type;

const SinkFailureKind = Schema.Literals([
  "sink_error",
  "sink_defect",
  "sink_threw",
  "sink_interrupted",
]);
type SinkFailureKind = typeof SinkFailureKind.Type;

const DiagnosticPhase = Schema.Literals([
  "prepared",
  "running",
  "finalization",
  "completed",
  "stopped",
  "unresolved",
  "none",
  "unknown",
]);

const DiagnosticChannel = Schema.Literals(["web", "mobile", "api", "mcp", "http", "unknown"]);
type DiagnosticChannel = typeof DiagnosticChannel.Type;

const ObservationSource = Schema.Literals([
  "ingress",
  "http_edge",
  "mcp_transport",
  "core",
  "coordinator",
  "reconciliation",
]);
type ObservationSource = typeof ObservationSource.Type;

const CommitCertainty = Schema.Literals(["none", "confirmed", "uncertain", "unknown"]);
type CommitCertainty = typeof CommitCertainty.Type;

const RecommendedAction = Schema.Literals([
  "retry",
  "resume",
  "correct",
  "reconcile",
  "contact_support",
  "none",
]);
export type RecommendedAction = typeof RecommendedAction.Type;

const FailureClass = Schema.Literals([
  // Declared CoreError classes
  "not_found",
  "forbidden",
  "invalid",
  "conflict",
  "unavailable",
  // Declared EdgeError classes
  "unauthorized",
  "invalid_bot_proof",
  "origin_rejected",
  "precondition_failed",
  "payload_too_large",
  "precondition_required",
  "rate_limited",
  // Ingress, transport, and boundary classes
  "origin_secret_rejected",
  "upgrade_required",
  "route_not_found",
  "method_not_allowed",
  "not_acceptable",
  "bad_request",
  "unsupported_media_type",
  "confirmation_required",
  "confirmation_denied",
  "internal_error",
  "interrupted",
  "unknown",
]);
export type FailureClass = typeof FailureClass.Type;

const DeclaredFailure = Schema.Union([CoreError, EdgeError]);
export type DeclaredFailure = typeof DeclaredFailure.Type;

const DECLARED_FAILURE_TAG_MAP = {
  NotFound: true,
  Forbidden: true,
  Invalid: true,
  Conflict: true,
  Unavailable: true,
  Unauthorized: true,
  InvalidBotProof: true,
  OriginRejected: true,
  PreconditionFailed: true,
  PayloadTooLarge: true,
  PreconditionRequired: true,
  RateLimited: true,
} as const satisfies Record<DeclaredFailure["_tag"], true>;

export const DECLARED_FAILURE_TAGS = EffectRecord.keys(DECLARED_FAILURE_TAG_MAP);

export interface FailureClassification {
  readonly failureClass: FailureClass;
  readonly reason: string;
  readonly dependency?: UnavailableDependency;
  readonly status?: number;
  readonly commitCertainty: CommitCertainty;
  readonly recommendedAction: RecommendedAction;
}

const SAFE_TOKEN = /^[a-z0-9][a-z0-9._:/-]{0,95}$/i;
const SAFE_METRIC_LABEL = /^[a-z][a-z0-9._-]{0,63}$/i;
const UUID_FRAGMENT = /[0-9a-f]{8}-[0-9a-f]{4}-/i;
const LONG_HEX = /[0-9a-f]{16,}/i;
const SAFE_ROUTE = /^(?:<unmatched>|\/[a-z0-9._:/-]{0,160}\*?)$/i;
const SAFE_OPAQUE_REF = /^[a-z0-9_-]{8,128}$/i;
const SAFE_TRACE_ID = /^[0-9a-f]{32}$/;
const MAX_SKIP_REASONS = 32;

const safeToken = (value: string | undefined, fallback: string): string =>
  value !== undefined && SAFE_TOKEN.test(value) ? value : fallback;

const safeOptionalToken = (value: string | undefined): string | undefined =>
  value !== undefined && SAFE_TOKEN.test(value) ? value : undefined;

const boundedMetricLabel = (value: string | undefined, fallback: string): string =>
  value !== undefined &&
  SAFE_METRIC_LABEL.test(value) &&
  !UUID_FRAGMENT.test(value) &&
  !LONG_HEX.test(value)
    ? value
    : fallback;

const safeRoute = (value: string | undefined): string =>
  value !== undefined && SAFE_ROUTE.test(value) ? value : "<unmatched>";

const safeRef = (value: string | undefined): string | undefined =>
  value !== undefined && SAFE_OPAQUE_REF.test(value) ? value : undefined;

const safeTrace = (value: string | undefined): string | undefined =>
  value !== undefined && SAFE_TRACE_ID.test(value) ? value : undefined;

const nonNegativeInt = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isInteger(value) && value >= 0 ? value : undefined;

const safeHttpStatus = (value: number | undefined): number | undefined =>
  value !== undefined && Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : undefined;

const assertNever = (value: never): never => value;

/**
 * Exhaustive classification of every declared CoreError and EdgeError. Adding a new
 * error variant to either union forces a compile-time classification decision here.
 */
export const classifyDeclaredFailure = (error: DeclaredFailure): FailureClassification => {
  switch (error._tag) {
    case "NotFound":
      return {
        failureClass: "not_found",
        reason: "not_found",
        status: 404,
        commitCertainty: "none",
        recommendedAction: "correct",
      };
    case "Forbidden":
      return {
        failureClass: "forbidden",
        reason: "forbidden",
        status: 403,
        commitCertainty: "none",
        recommendedAction: "none",
      };
    case "Invalid":
      return {
        failureClass: "invalid",
        reason: safeToken(error.issues[0]?.code, "invalid"),
        status: 422,
        commitCertainty: "none",
        recommendedAction: "correct",
      };
    case "Conflict":
      return {
        failureClass: "conflict",
        reason: error.reason,
        status: 409,
        commitCertainty: "none",
        recommendedAction: "correct",
      };
    case "Unavailable":
      return {
        failureClass: "unavailable",
        reason: "dependency_unavailable",
        dependency: error.dependency,
        status: 503,
        commitCertainty: "unknown",
        recommendedAction: "reconcile",
      };
    case "Unauthorized":
      return {
        failureClass: "unauthorized",
        reason: error.reason,
        status: 401,
        commitCertainty: "none",
        recommendedAction: "none",
      };
    case "InvalidBotProof":
      return {
        failureClass: "invalid_bot_proof",
        reason: "invalid_bot_proof",
        status: 400,
        commitCertainty: "none",
        recommendedAction: "retry",
      };
    case "OriginRejected":
      return {
        failureClass: "origin_rejected",
        reason: "origin_rejected",
        status: 403,
        commitCertainty: "none",
        recommendedAction: "none",
      };
    case "PreconditionFailed":
      return {
        failureClass: "precondition_failed",
        reason: "revision_changed",
        status: 412,
        commitCertainty: "none",
        recommendedAction: "reconcile",
      };
    case "PayloadTooLarge":
      return {
        failureClass: "payload_too_large",
        reason: "payload_too_large",
        status: 413,
        commitCertainty: "none",
        recommendedAction: "correct",
      };
    case "PreconditionRequired":
      return {
        failureClass: "precondition_required",
        reason: "precondition_required",
        status: 428,
        commitCertainty: "none",
        recommendedAction: "correct",
      };
    case "RateLimited":
      return {
        failureClass: "rate_limited",
        reason: "rate_limited",
        status: 429,
        commitCertainty: "none",
        recommendedAction: "retry",
      };
    default:
      return assertNever(error);
  }
};

const decodeDeclaredFailure = Schema.decodeUnknownOption(DeclaredFailure);

const UNKNOWN_FAILURE_CLASSIFICATION: FailureClassification = {
  failureClass: "unknown",
  reason: "unknown",
  commitCertainty: "unknown",
  recommendedAction: "contact_support",
};

/** Safe boundary classifier: decodes declared failures and never inspects raw error text. */
export const classifyBoundaryFailure = (cause: unknown): FailureClassification => {
  const declared = decodeDeclaredFailure(cause);
  return Option.isSome(declared)
    ? classifyDeclaredFailure(declared.value)
    : UNKNOWN_FAILURE_CLASSIFICATION;
};

const SAFE_ERROR_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** A defect's class name for telemetry; never its message, stack, or fields. */
export const defectType = <D>(defect: D): string => {
  if (!Predicate.isError(defect)) return "unknown";
  return SAFE_ERROR_NAME.test(defect.name) ? defect.name : "Error";
};

const PRE_ADMISSION_BY_STATUS: Readonly<Record<number, FailureClassification>> = {
  400: {
    failureClass: "bad_request",
    reason: "bad_request",
    status: 400,
    commitCertainty: "none",
    recommendedAction: "correct",
  },
  401: {
    failureClass: "unauthorized",
    reason: "unauthorized",
    status: 401,
    commitCertainty: "none",
    recommendedAction: "none",
  },
  403: {
    failureClass: "forbidden",
    reason: "forbidden",
    status: 403,
    commitCertainty: "none",
    recommendedAction: "none",
  },
  404: {
    failureClass: "route_not_found",
    reason: "route_not_found",
    status: 404,
    commitCertainty: "none",
    recommendedAction: "correct",
  },
  405: {
    failureClass: "method_not_allowed",
    reason: "method_not_allowed",
    status: 405,
    commitCertainty: "none",
    recommendedAction: "correct",
  },
  406: {
    failureClass: "not_acceptable",
    reason: "not_acceptable",
    status: 406,
    commitCertainty: "none",
    recommendedAction: "correct",
  },
  412: {
    failureClass: "precondition_failed",
    reason: "revision_changed",
    status: 412,
    commitCertainty: "none",
    recommendedAction: "reconcile",
  },
  413: {
    failureClass: "payload_too_large",
    reason: "payload_too_large",
    status: 413,
    commitCertainty: "none",
    recommendedAction: "correct",
  },
  415: {
    failureClass: "unsupported_media_type",
    reason: "unsupported_media_type",
    status: 415,
    commitCertainty: "none",
    recommendedAction: "correct",
  },
  422: {
    failureClass: "invalid",
    reason: "request.malformed",
    status: 422,
    commitCertainty: "none",
    recommendedAction: "correct",
  },
  426: {
    failureClass: "upgrade_required",
    reason: "upgrade_required",
    status: 426,
    commitCertainty: "none",
    recommendedAction: "none",
  },
  428: {
    failureClass: "precondition_required",
    reason: "precondition_required",
    status: 428,
    commitCertainty: "none",
    recommendedAction: "correct",
  },
  429: {
    failureClass: "rate_limited",
    reason: "rate_limited",
    status: 429,
    commitCertainty: "none",
    recommendedAction: "retry",
  },
  500: {
    failureClass: "internal_error",
    reason: "internal_error",
    status: 500,
    commitCertainty: "unknown",
    recommendedAction: "contact_support",
  },
  503: {
    failureClass: "unavailable",
    reason: "dependency_unavailable",
    status: 503,
    commitCertainty: "unknown",
    recommendedAction: "reconcile",
  },
};

const classifyPreAdmissionStatus = (status: number): FailureClassification =>
  PRE_ADMISSION_BY_STATUS[status] ?? { ...UNKNOWN_FAILURE_CLASSIFICATION, status };

interface DiagnosticDispositionCounts {
  readonly pending: number;
  readonly inProgress: number;
  readonly fulfilled: number;
  readonly skipped: number;
  readonly blocked: number;
  readonly stopped: number;
}

export interface DiagnosticRecordInput {
  readonly eventId: string;
  readonly eventKind: DiagnosticEventKind;
  readonly timestamp?: string | undefined;
  readonly serviceRevision?: string | undefined;
  readonly parserVersion?: string | undefined;
  readonly channel?: DiagnosticChannel | undefined;
  readonly provider?: string | undefined;
  readonly operation: string;
  readonly route?: string | undefined;
  readonly requestId: string;
  readonly traceId?: string | undefined;
  readonly attemptId?: string | undefined;
  readonly predecessorAttemptId?: string | undefined;
  readonly phase?: string | undefined;
  readonly itemKind?: string | undefined;
  readonly operationStep?: string | undefined;
  readonly itemOrdinal?: number | undefined;
  readonly selectedCount?: number | undefined;
  readonly dispositions?: DiagnosticDispositionCounts | undefined;
  readonly confirmedEffects?: number | undefined;
  readonly unknownEffects?: number | undefined;
  readonly elapsedMs?: number | undefined;
  readonly skipReasons?: Readonly<Record<string, number>> | undefined;
  readonly failureClass?: FailureClass | undefined;
  readonly reason?: string | undefined;
  readonly dependency?: UnavailableDependency | undefined;
  readonly commitCertainty?: CommitCertainty | undefined;
  readonly recommendedAction?: RecommendedAction | undefined;
  readonly status?: number | undefined;
  readonly observationSource: ObservationSource;
}

export interface SerializedDiagnosticRecord {
  readonly schemaVersion: typeof DIAGNOSTIC_SCHEMA_VERSION;
  readonly eventId: string;
  readonly eventKind: DiagnosticEventKind;
  readonly timestamp: string;
  readonly serviceRevision: string;
  readonly channel: DiagnosticChannel;
  readonly operation: string;
  readonly route: string;
  readonly requestId: string;
  readonly observationSource: ObservationSource;
  readonly parserVersion?: string;
  readonly provider?: string;
  readonly traceId?: string;
  readonly attemptId?: string;
  readonly predecessorAttemptId?: string;
  readonly phase?: string;
  readonly itemKind?: string;
  readonly operationStep?: string;
  readonly itemOrdinal?: number;
  readonly selectedCount?: number;
  readonly dispositions?: DiagnosticDispositionCounts;
  readonly confirmedEffects?: number;
  readonly unknownEffects?: number;
  readonly elapsedMs?: number;
  readonly skipReasons?: Readonly<Record<string, number>>;
  readonly failureClass?: FailureClass;
  readonly reason?: string;
  readonly dependency?: UnavailableDependency;
  readonly commitCertainty?: CommitCertainty;
  readonly recommendedAction?: RecommendedAction;
  readonly status?: number;
}

const sanitizeDispositions = (
  input: DiagnosticDispositionCounts | undefined,
): DiagnosticDispositionCounts | undefined => {
  if (input === undefined) return undefined;
  return {
    pending: nonNegativeInt(input.pending) ?? 0,
    inProgress: nonNegativeInt(input.inProgress) ?? 0,
    fulfilled: nonNegativeInt(input.fulfilled) ?? 0,
    skipped: nonNegativeInt(input.skipped) ?? 0,
    blocked: nonNegativeInt(input.blocked) ?? 0,
    stopped: nonNegativeInt(input.stopped) ?? 0,
  };
};

const sanitizeSkipReasons = (
  input: Readonly<Record<string, number>> | undefined,
): Readonly<Record<string, number>> | undefined => {
  if (input === undefined) return undefined;
  const entries: Array<[string, number]> = [];
  for (const [key, count] of EffectRecord.toEntries(input)) {
    if (entries.length >= MAX_SKIP_REASONS) break;
    const safeKey = safeOptionalToken(key);
    const safeCount = nonNegativeInt(count);
    if (safeKey !== undefined && safeCount !== undefined) {
      entries.push([safeKey, safeCount]);
    }
  }
  return entries.length > 0 ? EffectRecord.fromEntries(entries) : undefined;
};

const isChannel = Schema.is(DiagnosticChannel);
const isEventKind = Schema.is(DiagnosticEventKind);
const isFailureClass = Schema.is(FailureClass);
const isCertainty = Schema.is(CommitCertainty);
const isAction = Schema.is(RecommendedAction);
const isSource = Schema.is(ObservationSource);
const isSignalKind = Schema.is(DiagnosticSignalKind);
const isSinkFailureKind = Schema.is(SinkFailureKind);
const isImportProvider = Schema.is(ImportProviderIdSchema);
const isDiagnosticPhase = Schema.is(DiagnosticPhase);

const boundedProvider = (value: string | undefined): string => {
  if (value === undefined) return "none";
  return isImportProvider(value) ? value : "unknown";
};

const boundedPhase = (value: string | undefined): string => {
  if (value === undefined) return "none";
  return isDiagnosticPhase(value) ? value : "unknown";
};

type MutableDiagnosticRecord = {
  -readonly [K in keyof SerializedDiagnosticRecord]: SerializedDiagnosticRecord[K];
};

const setField = <K extends keyof MutableDiagnosticRecord>(
  target: MutableDiagnosticRecord,
  key: K,
  value: MutableDiagnosticRecord[K] | undefined,
): void => {
  if (value !== undefined) target[key] = value;
};

const copyOptionalCorrelation = (
  target: MutableDiagnosticRecord,
  input: DiagnosticRecordInput,
): void => {
  setField(target, "parserVersion", safeOptionalToken(input.parserVersion));
  setField(target, "provider", safeOptionalToken(input.provider));
  setField(target, "traceId", safeTrace(input.traceId));
  setField(target, "attemptId", safeRef(input.attemptId));
  setField(target, "predecessorAttemptId", safeRef(input.predecessorAttemptId));
};

const copyOptionalProgress = (
  target: MutableDiagnosticRecord,
  input: DiagnosticRecordInput,
): void => {
  setField(target, "phase", safeOptionalToken(input.phase));
  setField(target, "itemKind", safeOptionalToken(input.itemKind));
  setField(target, "operationStep", safeOptionalToken(input.operationStep));
  setField(target, "itemOrdinal", nonNegativeInt(input.itemOrdinal));
  setField(target, "selectedCount", nonNegativeInt(input.selectedCount));
  setField(target, "dispositions", sanitizeDispositions(input.dispositions));
  setField(target, "confirmedEffects", nonNegativeInt(input.confirmedEffects));
  setField(target, "unknownEffects", nonNegativeInt(input.unknownEffects));
  setField(target, "elapsedMs", nonNegativeInt(input.elapsedMs));
  setField(target, "skipReasons", sanitizeSkipReasons(input.skipReasons));
};

const normalizeOptionalFailureClass = (
  value: FailureClass | undefined,
): FailureClass | undefined => {
  if (value === undefined) return undefined;
  return isFailureClass(value) ? value : "unknown";
};

const copyOptionalFailure = (
  target: MutableDiagnosticRecord,
  input: DiagnosticRecordInput,
): void => {
  setField(target, "failureClass", normalizeOptionalFailureClass(input.failureClass));
  setField(target, "reason", safeOptionalToken(input.reason));
  setField(target, "dependency", input.dependency);
  setField(
    target,
    "commitCertainty",
    input.commitCertainty !== undefined && isCertainty(input.commitCertainty)
      ? input.commitCertainty
      : undefined,
  );
  setField(
    target,
    "recommendedAction",
    input.recommendedAction !== undefined && isAction(input.recommendedAction)
      ? input.recommendedAction
      : undefined,
  );
  setField(target, "status", safeHttpStatus(input.status));
};

/**
 * Privacy-boundary allowlist serializer. Builds a new plain object containing ONLY
 * allowlisted diagnostic fields and drops every other property.
 */
export const serializeDiagnosticRecord = (
  input: DiagnosticRecordInput,
): SerializedDiagnosticRecord => {
  const record = {
    schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
    eventId: safeToken(input.eventId, `evt:${freshRequestId()}`),
    eventKind: isEventKind(input.eventKind) ? input.eventKind : "request_outcome",
    timestamp: input.timestamp ?? DateTime.formatIso(DateTime.nowUnsafe()),
    serviceRevision: safeToken(input.serviceRevision, "unknown"),
    channel: isChannel(input.channel) ? input.channel : "unknown",
    operation: safeToken(input.operation, "unknown"),
    route: safeRoute(input.route),
    requestId: safeRef(input.requestId) ?? freshRequestId(),
    observationSource: isSource(input.observationSource) ? input.observationSource : "http_edge",
  } satisfies MutableDiagnosticRecord;
  copyOptionalCorrelation(record, input);
  copyOptionalProgress(record, input);
  copyOptionalFailure(record, input);
  return record;
};

export interface DiagnosticMetricLabels {
  readonly eventKind: DiagnosticEventKind;
  readonly channel: DiagnosticChannel;
  readonly operation: string;
  readonly observationSource: ObservationSource;
  readonly failureClass: FailureClass | "none";
  readonly reason: string;
  readonly dependency: UnavailableDependency | "none";
  readonly statusClass: "2xx" | "3xx" | "4xx" | "5xx" | "none";
}

const statusClassOf = (status: number | undefined): DiagnosticMetricLabels["statusClass"] => {
  if (status === undefined) return "none";
  if (status >= 200 && status < 300) return "2xx";
  if (status >= 300 && status < 400) return "3xx";
  if (status >= 400 && status < 500) return "4xx";
  if (status >= 500 && status < 600) return "5xx";
  return "none";
};

/** Bounded enum labels for metrics; strictly excludes request/trace/attempt/event references. */
export const metricLabelsForDiagnostic = (
  record: SerializedDiagnosticRecord,
): DiagnosticMetricLabels => ({
  eventKind: record.eventKind,
  channel: record.channel,
  operation: boundedMetricLabel(record.operation, "unknown"),
  observationSource: record.observationSource,
  failureClass: record.failureClass ?? "none",
  reason: boundedMetricLabel(record.reason, "none"),
  dependency: record.dependency ?? "none",
  statusClass: statusClassOf(record.status),
});

interface DiagnosticSignalInput {
  readonly signal: DiagnosticSignalKind;
  readonly eventKind?: DiagnosticEventKind | undefined;
  readonly channel?: DiagnosticChannel | undefined;
  readonly operation?: string | undefined;
  readonly provider?: string | undefined;
  readonly phase?: string | undefined;
  readonly observationSource?: ObservationSource | undefined;
  readonly failureClass?: FailureClass | "none" | undefined;
  readonly reason?: string | undefined;
  readonly sinkFailure?: SinkFailureKind | undefined;
}

export interface DiagnosticSignal {
  readonly signal: DiagnosticSignalKind;
  readonly eventKind: DiagnosticEventKind;
  readonly channel: DiagnosticChannel;
  readonly operation: string;
  readonly provider: string;
  readonly phase: string;
  readonly observationSource: ObservationSource;
  readonly failureClass: FailureClass | "none";
  readonly reason: string;
  readonly sinkFailure?: SinkFailureKind;
}

const normalizeSignalFailureClass = (
  value: FailureClass | "none" | undefined,
): FailureClass | "none" => {
  if (value === undefined || value === "none") return "none";
  return isFailureClass(value) ? value : "unknown";
};

/**
 * Privacy-boundary allowlist serializer for independent operational health signals.
 * Copies only bounded low-cardinality dimensions and strips all references and extra properties.
 */
export const serializeDiagnosticSignal = (input: DiagnosticSignalInput): DiagnosticSignal => {
  const base: DiagnosticSignal = {
    signal: isSignalKind(input.signal) ? input.signal : "unknown_classification",
    eventKind:
      input.eventKind !== undefined && isEventKind(input.eventKind)
        ? input.eventKind
        : "request_outcome",
    channel: input.channel !== undefined && isChannel(input.channel) ? input.channel : "unknown",
    operation: boundedMetricLabel(input.operation, "unknown"),
    provider: boundedProvider(input.provider),
    phase: boundedPhase(input.phase),
    observationSource:
      input.observationSource !== undefined && isSource(input.observationSource)
        ? input.observationSource
        : "coordinator",
    failureClass: normalizeSignalFailureClass(input.failureClass),
    reason: boundedMetricLabel(input.reason, "none"),
  };
  return input.sinkFailure !== undefined && isSinkFailureKind(input.sinkFailure)
    ? { ...base, sinkFailure: input.sinkFailure }
    : base;
};

export const diagnosticEventsMetric = Metric.counter("kvitbit_diagnostic_events_total", {
  description: "Bounded diagnostic events emitted by kind, channel, operation, and outcome",
  incremental: true,
});

export const diagnosticSignalsMetric = Metric.counter("kvitbit_diagnostic_signals_total", {
  description: "Independent bounded operational health signals for diagnostics and imports",
  incremental: true,
});

export class DiagnosticSinkError extends Schema.TaggedError<
  DiagnosticSinkError,
  { readonly brand: unique symbol }
>()("DiagnosticSinkError", { reason: Schema.String }) {}

export interface DiagnosticSinkService {
  readonly emit: (record: SerializedDiagnosticRecord) => Effect.Effect<void, DiagnosticSinkError>;
}

interface DiagnosticSignalSinkService {
  readonly emit: (signal: DiagnosticSignal) => Effect.Effect<void, DiagnosticSinkError>;
}

const MAX_DEDUPE_IDS = 4096;

/** Frees a failed event's id so a retry is not deduplicated away. */
const releaseFailedEvent =
  (seen: Set<string>, eventId: string) =>
  <E>(cause: Cause.Cause<E>) =>
    Effect.sync(() => {
      seen.delete(eventId);
    }).pipe(
      Effect.andThen(
        Effect.logDebug("Diagnostic sink emit failed; its event id can be retried", cause),
      ),
    );

export const makeDeduplicatingSink = ({
  inner,
  maxEntries = MAX_DEDUPE_IDS,
}: {
  readonly inner: DiagnosticSinkService;
  readonly maxEntries?: number | undefined;
}): DiagnosticSinkService => {
  const seen = new Set<string>();
  return {
    emit: (record) =>
      Effect.suspend(() => {
        if (seen.has(record.eventId)) return Effect.void;
        seen.add(record.eventId);
        if (seen.size > maxEntries) {
          const oldest = seen.values().next();
          if (oldest.done !== true) seen.delete(oldest.value);
        }
        const attempt = Result.try({
          try: () => inner.emit(record),
          catch: () => "InnerSinkThrew" as const,
        });
        if (Result.isFailure(attempt)) {
          seen.delete(record.eventId);
          return Effect.die(attempt.failure);
        }
        return attempt.success.pipe(Effect.onError(releaseFailedEvent(seen, record.eventId)));
      }),
  };
};

type DiagnosticAnnotationValue =
  | string
  | number
  | boolean
  | DiagnosticDispositionCounts
  | Readonly<Record<string, number>>
  | undefined;

export interface StructuredDiagnosticLogPayload {
  readonly severity: "INFO" | "WARNING" | "ERROR";
  readonly message: string;
  readonly annotations: Readonly<Record<string, DiagnosticAnnotationValue>>;
}

export const diagnosticRecordLogPayload = ({
  record,
  correlation,
}: {
  readonly record: SerializedDiagnosticRecord;
  readonly correlation: ReturnType<typeof RequestLogContext.defaultValue>;
}): StructuredDiagnosticLogPayload => {
  const { requestId, traceId, ...rest } = record;
  const annotations = Object.assign(EffectRecord.empty<string, DiagnosticAnnotationValue>(), {
    event: `diagnostic.${record.eventKind}`,
    ...rest,
  });
  // Preserve explicit trusted requestId outside RequestLogContext or on reconciliation events.
  if (correlation === undefined) {
    annotations["requestId"] = requestId;
  } else if (correlation.requestId !== requestId) {
    annotations["attemptRequestId"] = requestId;
  }
  if (traceId !== undefined && correlation?.trace?.traceId !== traceId) {
    annotations["traceId"] = traceId;
  }
  const message =
    record.eventKind === "request_outcome"
      ? "Request outcome before admission"
      : `Diagnostic ${record.eventKind}`;
  const isNormalInfo =
    record.eventKind === "attempt_started" ||
    (record.eventKind === "attempt_terminal" && record.failureClass === undefined);
  return {
    severity: isNormalInfo ? "INFO" : "WARNING",
    message,
    annotations,
  };
};

export const emitToStructuredLog = Effect.fnUntraced(function* (
  record: SerializedDiagnosticRecord,
) {
  const correlation = yield* RequestLogContext;
  const { severity, message, annotations } = diagnosticRecordLogPayload({ record, correlation });
  yield* (severity === "INFO" ? Effect.logInfo(message) : Effect.logWarning(message)).pipe(
    Effect.annotateLogs(annotations),
  );
});

const defaultStructuredLogSink: DiagnosticSinkService = makeDeduplicatingSink({
  inner: { emit: emitToStructuredLog },
});

export const DiagnosticSink = Context.Reference<DiagnosticSinkService>(
  "kvitbit/server/DiagnosticSink",
  { defaultValue: () => defaultStructuredLogSink },
);

export const diagnosticSignalLogPayload = (
  signal: DiagnosticSignal,
): StructuredDiagnosticLogPayload => {
  const annotations = Object.assign(EffectRecord.empty<string, string>(), {
    event: DIAGNOSTIC_SIGNAL_EVENT,
    signal: signal.signal,
    eventKind: signal.eventKind,
    channel: signal.channel,
    operation: signal.operation,
    provider: signal.provider,
    phase: signal.phase,
    observationSource: signal.observationSource,
    failureClass: signal.failureClass,
    reason: signal.reason,
  });
  if (signal.sinkFailure !== undefined) {
    annotations["sinkFailure"] = signal.sinkFailure;
  }
  return {
    severity: "ERROR",
    message: `Diagnostic signal: ${signal.signal}`,
    annotations,
  };
};

export const emitSignalToLog = Effect.fnUntraced(function* (signal: DiagnosticSignal) {
  const { message, annotations } = diagnosticSignalLogPayload(signal);
  yield* Effect.logError(message).pipe(Effect.annotateLogs(annotations));
});

const defaultDiagnosticSignalSink: DiagnosticSignalSinkService = {
  emit: emitSignalToLog,
};

export const DiagnosticSignalSink = Context.Reference<DiagnosticSignalSinkService>(
  "kvitbit/server/DiagnosticSignalSink",
  { defaultValue: () => defaultDiagnosticSignalSink },
);

const recordDiagnosticMetric = (record: SerializedDiagnosticRecord) => {
  const labels = metricLabelsForDiagnostic(record);
  return diagnosticEventsMetric.pipe(
    Metric.withAttributes({
      eventKind: labels.eventKind,
      channel: labels.channel,
      operation: labels.operation,
      observationSource: labels.observationSource,
      failureClass: labels.failureClass,
      reason: labels.reason,
      dependency: labels.dependency,
      statusClass: labels.statusClass,
    }),
    Metric.update(1),
    Effect.ignoreCause,
  );
};

const recordSignalMetric = (signal: DiagnosticSignal) =>
  diagnosticSignalsMetric.pipe(
    Metric.withAttributes({
      signal: signal.signal,
      eventKind: signal.eventKind,
      channel: signal.channel,
      operation: signal.operation,
      provider: signal.provider,
      phase: signal.phase,
      observationSource: signal.observationSource,
      failureClass: signal.failureClass,
      reason: signal.reason,
      sinkFailure: signal.sinkFailure ?? "none",
    }),
    Metric.update(1),
    Effect.ignoreCause,
  );

const classifySinkCause = (cause: Cause.Cause<DiagnosticSinkError>): SinkFailureKind => {
  if (Cause.hasFails(cause)) return "sink_error";
  if (Cause.hasDies(cause)) return "sink_defect";
  if (Cause.hasInterrupts(cause)) return "sink_interrupted";
  return "sink_defect";
};

const runSinkEmit = (
  sink: DiagnosticSinkService,
  record: SerializedDiagnosticRecord,
): Effect.Effect<SinkFailureKind | undefined> =>
  Effect.suspend(() => {
    const attempt = Result.try({
      try: () =>
        sink.emit(record).pipe(
          Effect.as(undefined),
          Effect.catchCause((cause) => cause.pipe(classifySinkCause, Effect.succeed)),
        ),
      catch: () => "sink_threw" as const,
    });
    return Result.isFailure(attempt) ? Effect.succeed(attempt.failure) : attempt.success;
  });

const runSignalSinkEmit = (
  sink: DiagnosticSignalSinkService,
  signal: DiagnosticSignal,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const attempt = Result.try({
      try: () => sink.emit(signal),
      catch: () => "DiagnosticSignalSinkThrew" as const,
    });
    return Result.isFailure(attempt) ? Effect.void : attempt.success;
  }).pipe(Effect.ignoreCause);

/**
 * Emits a bounded, reference-free operational health signal independently of DiagnosticSink.
 * Never exposes private fields and never fails the caller.
 */
export const emitDiagnosticSignal = Effect.fnUntraced(function* (input: DiagnosticSignalInput) {
  const signal = serializeDiagnosticSignal(input);
  yield* recordSignalMetric(signal);
  const signalSink = yield* DiagnosticSignalSink;
  yield* runSignalSinkEmit(signalSink, signal);
  return signal;
});

interface MissingTerminalEvidenceInput {
  readonly operation: string;
  readonly provider?: string | undefined;
  readonly channel?: DiagnosticChannel | undefined;
  readonly phase?: string | undefined;
  readonly observationSource: ObservationSource;
  readonly failureClass?: FailureClass | undefined;
  readonly reason?: string | undefined;
}

/** Emits a bounded missing_terminal_evidence signal independently of DiagnosticSink. */
export const emitMissingTerminalEvidence = Effect.fnUntraced(function* (
  input: MissingTerminalEvidenceInput,
) {
  return yield* emitDiagnosticSignal({
    signal: "missing_terminal_evidence",
    eventKind: "attempt_unresolved",
    channel: input.channel,
    operation: input.operation,
    provider: input.provider,
    phase: input.phase ?? "unresolved",
    observationSource: input.observationSource,
    failureClass: input.failureClass,
    reason: input.reason ?? "missing_terminal",
  });
});

const emitDerivedSignals = Effect.fnUntraced(function* (
  record: SerializedDiagnosticRecord,
  sinkFailure: SinkFailureKind | undefined,
) {
  if (sinkFailure !== undefined) {
    yield* emitDiagnosticSignal({
      signal: "sink_delivery_failed",
      eventKind: record.eventKind,
      channel: record.channel,
      operation: record.operation,
      provider: record.provider,
      phase: record.phase,
      observationSource: record.observationSource,
      failureClass: record.failureClass,
      reason: sinkFailure,
      sinkFailure,
    });
  }
  if (record.failureClass === "unknown" || record.reason === "unknown") {
    yield* emitDiagnosticSignal({
      signal: "unknown_classification",
      eventKind: record.eventKind,
      channel: record.channel,
      operation: record.operation,
      provider: record.provider,
      phase: record.phase,
      observationSource: record.observationSource,
      failureClass: record.failureClass ?? "unknown",
      reason: record.reason ?? "unknown",
    });
  }
  if (record.eventKind === "attempt_unresolved") {
    yield* emitDiagnosticSignal({
      signal: "attempt_unresolved",
      eventKind: record.eventKind,
      channel: record.channel,
      operation: record.operation,
      provider: record.provider,
      phase: record.phase ?? "unresolved",
      observationSource: record.observationSource,
      failureClass: record.failureClass,
      reason: record.reason ?? "lease_expired",
    });
  }
});

const serviceRevisionConfig = Config.all({
  revision: Config.option(Config.String("K_REVISION")),
  version: Config.option(Config.String("KVITBIT_VERSION")),
});

const readServiceRevision = serviceRevisionConfig.pipe(
  Effect.map(({ revision, version }) => {
    const rev = Option.getOrUndefined(revision);
    if (rev !== undefined && Str.trim(rev) !== "") return Str.trim(rev);
    const ver = Option.getOrUndefined(version);
    if (ver !== undefined && Str.trim(ver) !== "") return Str.trim(ver);
    return "unknown";
  }),
  Effect.orElseSucceed(() => "unknown"),
);

/**
 * Emits an allowlist-serialized diagnostic record. Sink failures never fail the caller,
 * and instead trigger an independent bounded signal outside DiagnosticSink.
 */
export const emitDiagnostic = Effect.fnUntraced(function* (
  input: Omit<DiagnosticRecordInput, "requestId" | "traceId" | "serviceRevision"> & {
    readonly requestId?: string | undefined;
    readonly traceId?: string | undefined;
    readonly serviceRevision?: string | undefined;
  },
) {
  const correlation = yield* RequestLogContext;
  const serviceRevision = input.serviceRevision ?? (yield* readServiceRevision);
  const now = yield* DateTime.now;
  const timestamp = input.timestamp ?? DateTime.formatIso(now);
  const serialized = serializeDiagnosticRecord({
    ...input,
    timestamp,
    serviceRevision,
    requestId: input.requestId ?? correlation?.requestId ?? freshRequestId(),
    traceId: input.traceId ?? correlation?.trace?.traceId,
    route: input.route ?? correlation?.route,
    channel: input.channel ?? correlation?.channel ?? "unknown",
  });
  yield* recordDiagnosticMetric(serialized);
  const sink = yield* DiagnosticSink;
  const sinkFailure = yield* runSinkEmit(sink, serialized);
  yield* emitDerivedSignals(serialized, sinkFailure);
  return serialized;
});

export interface PreAdmissionOutcomeInput {
  readonly status: number;
  readonly failureClass?: FailureClass | undefined;
  readonly reason?: string | undefined;
  readonly dependency?: UnavailableDependency | undefined;
  readonly commitCertainty?: CommitCertainty | undefined;
  readonly recommendedAction?: RecommendedAction | undefined;
  readonly observationSource: ObservationSource;
  readonly channel?: DiagnosticChannel | undefined;
  readonly operation?: string | undefined;
  readonly route?: string | undefined;
  readonly provider?: string | undefined;
}

/** Emits a deduplicated, privacy-safe pre-admission request outcome for the current request. */
export const emitPreAdmissionOutcome = Effect.fnUntraced(function* (
  input: PreAdmissionOutcomeInput,
) {
  const correlation = yield* RequestLogContext;
  const requestId = correlation?.requestId ?? freshRequestId();
  const base = classifyPreAdmissionStatus(input.status);
  const operation = input.operation ?? correlation?.operation ?? "http.unmatched";
  const channel = input.channel ?? correlation?.channel ?? "http";
  const failureClass = input.failureClass ?? base.failureClass;
  const reason = input.reason ?? base.reason;
  const commitCertainty = input.commitCertainty ?? base.commitCertainty;
  const recommendedAction = input.recommendedAction ?? base.recommendedAction;
  return yield* emitDiagnostic({
    eventId: `request_outcome:${requestId}`,
    eventKind: "request_outcome",
    channel,
    operation,
    route: input.route ?? correlation?.route ?? "<unmatched>",
    requestId,
    traceId: correlation?.trace?.traceId,
    provider: input.provider,
    failureClass,
    reason,
    dependency: input.dependency ?? base.dependency,
    commitCertainty,
    recommendedAction,
    status: input.status,
    observationSource: input.observationSource,
  });
});

/** Pre-admission edge middleware errors (excludes handler-level 412/428 precondition errors). */
export const isPreAdmissionEdgeError = (error: DeclaredFailure | Types.unhandled): boolean => {
  if (!(Predicate.isObject(error) && Predicate.hasProperty(error, "_tag"))) return false;
  switch (error._tag) {
    case "Unauthorized":
    case "OriginRejected":
    case "InvalidBotProof":
    case "PayloadTooLarge":
    case "RateLimited":
      return true;
    default:
      return false;
  }
};
