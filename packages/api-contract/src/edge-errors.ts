/**
 * The seven edge errors (http-mcp-contracts section 3.3). Core's five errors come from
 * `@kvitbit/domain/contract` and carry their own status; these exist only at the HTTP edge.
 */

import * as Schema from "effect/Schema";
import { apiErrorEnvelope, apiErrorFields } from "./error-envelope";

export const UnauthorizedReason = Schema.Literals([
  "missing",
  "invalid",
  "expired",
  "credential_not_allowed",
  "reauthentication_required",
]);
export type UnauthorizedReason = typeof UnauthorizedReason.Type;

// Keep the nominal brand outside the public error fields.
declare const edgeErrorBrand: unique symbol;
interface EdgeErrorBrand {
  readonly [edgeErrorBrand]: true;
}

export class Unauthorized extends Schema.TaggedError<Unauthorized, EdgeErrorBrand>()(
  "Unauthorized",
  {
    reason: UnauthorizedReason,
  },
) {
  static readonly schema = apiErrorEnvelope({
    tag: "Unauthorized",
    status: 401,
    schema: this,
    wire: Schema.Struct({
      ...this.fields,
      ...apiErrorFields({ tag: "Unauthorized", status: 401 }),
    }),
    decode: ({ reason }) => Unauthorized.make({ reason }),
    encode: (error, envelope) => ({ _tag: error._tag, reason: error.reason, ...envelope }),
  });
}

/** ALTCHA payload missing, for the wrong scope, expired or replayed (section 2.6, rule B3). */
export class InvalidBotProof extends Schema.TaggedError<InvalidBotProof, EdgeErrorBrand>()(
  "InvalidBotProof",
  {},
) {
  static readonly schema = apiErrorEnvelope({
    tag: "InvalidBotProof",
    status: 400,
    schema: this,
    wire: Schema.Struct({
      ...this.fields,
      ...apiErrorFields({ tag: "InvalidBotProof", status: 400 }),
    }),
    decode: () => InvalidBotProof.make({}),
    encode: (error, envelope) => ({ _tag: error._tag, ...envelope }),
  });
}

export class OriginRejected extends Schema.TaggedError<OriginRejected, EdgeErrorBrand>()(
  "OriginRejected",
  {},
) {
  static readonly schema = apiErrorEnvelope({
    tag: "OriginRejected",
    status: 403,
    schema: this,
    wire: Schema.Struct({
      ...this.fields,
      ...apiErrorFields({ tag: "OriginRejected", status: 403 }),
    }),
    decode: () => OriginRejected.make({}),
    encode: (error, envelope) => ({ _tag: error._tag, ...envelope }),
  });
}

export class PreconditionFailed extends Schema.TaggedError<PreconditionFailed, EdgeErrorBrand>()(
  "PreconditionFailed",
  { currentRevision: Schema.NullOr(Schema.Int) },
) {
  static readonly schema = apiErrorEnvelope({
    tag: "PreconditionFailed",
    status: 412,
    schema: this,
    wire: Schema.Struct({
      ...this.fields,
      ...apiErrorFields({ tag: "PreconditionFailed", status: 412 }),
    }),
    decode: ({ currentRevision }) => PreconditionFailed.make({ currentRevision }),
    encode: (error, envelope) => ({
      _tag: error._tag,
      currentRevision: error.currentRevision,
      ...envelope,
    }),
  });
}

export class PayloadTooLarge extends Schema.TaggedError<PayloadTooLarge, EdgeErrorBrand>()(
  "PayloadTooLarge",
  {
    limitBytes: Schema.Int,
  },
) {
  static readonly schema = apiErrorEnvelope({
    tag: "PayloadTooLarge",
    status: 413,
    schema: this,
    wire: Schema.Struct({
      ...this.fields,
      ...apiErrorFields({ tag: "PayloadTooLarge", status: 413 }),
    }),
    decode: ({ limitBytes }) => PayloadTooLarge.make({ limitBytes }),
    encode: (error, envelope) => ({ _tag: error._tag, limitBytes: error.limitBytes, ...envelope }),
  });
}

export class PreconditionRequired extends Schema.TaggedError<
  PreconditionRequired,
  EdgeErrorBrand
>()("PreconditionRequired", {}) {
  static readonly schema = apiErrorEnvelope({
    tag: "PreconditionRequired",
    status: 428,
    schema: this,
    wire: Schema.Struct({
      ...this.fields,
      ...apiErrorFields({ tag: "PreconditionRequired", status: 428 }),
    }),
    decode: () => PreconditionRequired.make({}),
    encode: (error, envelope) => ({ _tag: error._tag, ...envelope }),
  });
}

export class RateLimited extends Schema.TaggedError<RateLimited, EdgeErrorBrand>()("RateLimited", {
  retryAfterSeconds: Schema.Int,
}) {
  static readonly schema = apiErrorEnvelope({
    tag: "RateLimited",
    status: 429,
    schema: this,
    wire: Schema.Struct({ ...this.fields, ...apiErrorFields({ tag: "RateLimited", status: 429 }) }),
    decode: ({ retryAfterSeconds }) => RateLimited.make({ retryAfterSeconds }),
    encode: (error, envelope) => ({
      _tag: error._tag,
      retryAfterSeconds: error.retryAfterSeconds,
      ...envelope,
    }),
    description:
      "Too many requests. RateLimit and RateLimit-Policy identify the exhausted quota. Retry-After gives the wait in seconds.",
  });
}

export type EdgeError =
  | Unauthorized
  | InvalidBotProof
  | OriginRejected
  | PreconditionFailed
  | PayloadTooLarge
  | PreconditionRequired
  | RateLimited;
export const EdgeError = Schema.Union([
  Unauthorized,
  InvalidBotProof,
  OriginRejected,
  PreconditionFailed,
  PayloadTooLarge,
  PreconditionRequired,
  RateLimited,
]);

/** Errors of every endpoint that requires `If-Match`. */
export const RevisionedEdgeErrors = [
  PreconditionFailed.schema,
  PreconditionRequired.schema,
] as const;
