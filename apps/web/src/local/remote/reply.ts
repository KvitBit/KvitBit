/**
 * Reply classification for queued intents (ADR-0014 "Replies"): every outcome of one send becomes
 * `Ok`, `Http` (the engine decides from status and code) or `Network` (back off and retry).
 */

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
>()("UnexpectedBody", {}) {}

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

export const replyOf = (error: UiError): Reply => {
  const status = statusOf(error);
  if (status === null || status === 429 || status >= 500) return network;
  if (status >= 200 && status < 300) return http(status, "unexpected_body");
  return http(status, codeOf(error), error._tag === "NotFound" && error.entity === "Workspace");
};

/** Why a send produced no value. */
export type SendFailure = UiError | PayloadUndecodable | UnexpectedBody;

/** A failed send; `okStatus` is the status of a 2xx whose body could not be encoded. */
export const failedSend =
  (okStatus: number) =>
  (failure: SendFailure): SendResult => {
    switch (failure._tag) {
      case "PayloadUndecodable":
        return { reply: http(422, "local.payload_undecodable"), error: UiError.unexpected(422) };
      case "UnexpectedBody":
        return { reply: http(okStatus, "unexpected_body"), error: UiError.unexpected(okStatus) };
      default:
        return { reply: replyOf(failure), error: failure };
    }
  };

/** `id` and `revision` read off an encoded body, when it has them. */
const Stamp = Schema.Struct({
  id: Schema.optional(Schema.String),
  revision: Schema.optional(Schema.Int),
});
export type Stamp = typeof Stamp.Type;
const decodeStamp = Schema.decodeUnknownOption(Stamp);

export const stampOf = (body: Schema.Json): Stamp =>
  Option.getOrElse(decodeStamp(body), () => ({}));
