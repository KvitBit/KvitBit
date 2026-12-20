import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Str from "effect/String";

const parseCloudTracePattern = /^0+$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CloudTrace {
  readonly traceId: string;
  readonly spanId?: string;
  readonly sampled?: boolean;
}

type TraceProvenance = "internal" | "verified_intermediary";

export interface RequestLogContextValue {
  readonly requestId: string;
  readonly trace: CloudTrace | undefined;
  readonly traceSource?: TraceProvenance;
  route?: string;
  operation?: string;
  channel?: "http" | "mcp";
  admitted?: boolean;
}

/**
 * Incoming correlation and trace propagation headers treated as untrusted at the edge.
 * Never copy these into diagnostic fields, logs, spans, or derived references unless
 * provenance is cryptographically verified from a controlled intermediary.
 */
export const UNTRUSTED_CORRELATION_HEADERS = [
  "x-request-id",
  "x-correlation-id",
  "x-cloud-trace-context",
  "traceparent",
  "tracestate",
  "baggage",
  "b3",
  "x-b3-traceid",
  "x-b3-spanid",
  "x-b3-parentspanid",
  "x-b3-sampled",
  "x-b3-flags",
] as const;

const CLOUD_TRACE = /^([0-9a-f]{32})(?:\/(\d{1,20}))?(?:;o=([01]))?$/i;
const MAX_SPAN_ID = 0xffff_ffff_ffff_ffffn;

export const isUuid = (value: string | undefined): value is string =>
  value !== undefined && UUID_PATTERN.test(value);

export const freshRequestId = (): string => SecureRandom.uuidV4Unsafe();

// UUIDv4 sets non-zero version/variant bits in the first 16 hex chars, guaranteeing non-zero IDs.
export const freshSpanId = (): string =>
  Str.slice(0, 16)(Str.replaceAll("-", "")(SecureRandom.uuidV4Unsafe()));

export const parseCloudTrace = (header: string | undefined): CloudTrace | undefined => {
  const match = CLOUD_TRACE.exec(Str.trim(header ?? ""));
  if (match === null) return undefined;
  const [, id, decimalSpan, sampled] = match;
  if (id === undefined || parseCloudTracePattern.test(id)) return undefined;
  const span = decimalSpan === undefined ? undefined : BigInt(decimalSpan);
  const spanIdFields =
    span !== undefined && span > 0n && span <= MAX_SPAN_ID
      ? { spanId: Str.padStart(16, "0")(span.toString(16)) }
      : {};
  const sampledFields = sampled === undefined ? {} : { sampled: sampled === "1" };
  return {
    traceId: Str.toLowerCase(id),
    ...spanIdFields,
    ...sampledFields,
  };
};

export const makeRequestLogContext = ({
  requestId,
  trace,
  route,
}: {
  readonly requestId: string;
  readonly trace: CloudTrace | undefined;
  readonly route?: string | undefined;
}): RequestLogContextValue => ({
  requestId,
  trace,
  ...(route !== undefined && { route }),
});

export const RequestLogContext = Context.Reference<RequestLogContextValue | undefined>(
  "kvitbit/server/RequestLogContext",
  { defaultValue: () => undefined },
);
