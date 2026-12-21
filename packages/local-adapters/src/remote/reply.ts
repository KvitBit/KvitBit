/**
 * Reply classification for queued intents (ADR-0014 "Replies"): every outcome of one send becomes
 * `Ok`, `Http` (the engine decides from status and code) or `Network` (back off and retry).
 */

import { PreconditionRequired } from "@kvitbit/api-contract";
import { UiError } from "@kvitbit/ui-port/api";
import type { Reply, SendResult } from "@kvitbit/ui-port/local";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** A stored payload, target id or request key that no longer decodes for its kind. */
export class PayloadUndecodable extends Schema.TaggedError<
  PayloadUndecodable,
  { readonly brand: unique symbol }
>()("PayloadUndecodable", {}) {}

/** A 2xx whose body does not encode back to JSON (it may have applied: the user decides). */
export class UnexpectedBody extends Schema.TaggedError<
  UnexpectedBody,
  { readonly brand: unique symbol }
>()("UnexpectedBody", { status: Schema.optional(Schema.Int) }) {}

/** An update with no revision to send in `If-Match`: refused locally, as the server would (428). */
export class RevisionMissing extends Schema.TaggedError<
  RevisionMissing,
  { readonly brand: unique symbol }
>()("RevisionMissing", {}) {}

/** Statuses of the contract's wire errors (declared on the error schemas). */
const WIRE_STATUS: ReadonlyMap<string, number> = new Map([
  ["InvalidBotProof", 400],
  ["Unauthorized", 401],
  ["Forbidden", 403],
  ["OriginRejected", 403],
  ["NotFound", 404],
  ["Conflict", 409],
  ["PreconditionFailed", 412],
  ["PayloadTooLarge", 413],
  ["Invalid", 422],
  ["PreconditionRequired", 428],
  ["RateLimited", 429],
  ["Unavailable", 503],
]);

const network: Reply = { _tag: "Network" };

const http = (status: number, code: string | null, lostWorkspace = false): Reply => ({
  _tag: "Http",
  status,
  code,
  lostWorkspace,
});

const codeOf = (error: UiError): string | null => {
  switch (error._tag) {
    case "Conflict":
    case "Unauthorized":
      return error.reason;
    case "Invalid":
      return error.issues[0].code;
    default:
      return null;
  }
};

/** The HTTP status behind a failure; `null` when no response arrived (offline, timeout). */
const statusOf = (error: UiError): number | null =>
  error._tag === "Unexpected" ? error.status : (WIRE_STATUS.get(error._tag) ?? null);

/** No response arrived: retry later. */
const NO_RESPONSE: ReadonlySet<string> = new Set(["Offline", "Timeout", "Cancelled"]);

export const replyOf = (error: UiError): Reply => {
  if (NO_RESPONSE.has(error._tag)) return network;
  const status = statusOf(error);
  // A request the client could not build never reaches the server: retrying cannot help.
  if (status === null) return http(422, "local.request_unsendable");
  if (status === 429 || status >= 500) return network;
  if (status >= 200 && status < 300) return http(status, "unexpected_body");
  return http(status, codeOf(error), error._tag === "NotFound" && error.entity === "Workspace");
};

/** Why a send produced no value. */
export type SendFailure = UiError | PayloadUndecodable | UnexpectedBody | RevisionMissing;

/** A failed send; an `UnexpectedBody` carries the 2xx status whose body failed to encode. */
export const failedSend = (failure: SendFailure): SendResult => {
  switch (failure._tag) {
    case "PayloadUndecodable":
      return { reply: http(422, "local.payload_undecodable"), error: UiError.unexpected(422) };
    case "RevisionMissing":
      return {
        reply: http(428, "local.revision_missing"),
        error: PreconditionRequired.make(),
      };
    case "UnexpectedBody": {
      const status = failure.status ?? 200;
      return { reply: http(status, "unexpected_body"), error: UiError.unexpected(status) };
    }
    default:
      return { reply: replyOf(failure), error: failure };
  }
};

/** `id` and `revision` read off an encoded body, when it has them. */
const NonEmptyString = Schema.String.pipe(Schema.check(Schema.isNonEmpty()));
const NonNegativeInt = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

/** A list item's or record's identity as the cache keys it. */
export const ItemStamp = Schema.Struct({ id: NonEmptyString, revision: NonNegativeInt });

const Stamp = Schema.Struct({
  id: Schema.optional(NonEmptyString),
  revision: Schema.optional(NonNegativeInt),
});
export type Stamp = typeof Stamp.Type;
const decodeStamp = Schema.decodeUnknownOption(Stamp);

export const stampOf = (body: Schema.Json): Stamp =>
  Option.getOrElse(decodeStamp(body), () => ({}));
