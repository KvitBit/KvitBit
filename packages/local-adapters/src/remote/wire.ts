/**
 * Request plumbing shared by the remote's reads and writes: conditional `If-None-Match` headers,
 * failure mapping, and JSON encoding/decoding of stored payloads and responses.
 */

import { NotModified } from "@kvitbit/api-contract";
import {
  type ObservedResponse,
  observedResponseOf,
  toUiError,
  type UiError,
} from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Schema from "effect/Schema";

import { PayloadUndecodable, UnexpectedBody } from "./reply";

/** Builds the `If-None-Match` header record for conditional list and change-feed reads. */
export const ifNoneMatchHeaders = (tag: string | null) =>
  tag === null ? {} : { "if-none-match": tag };

const isNotModified = Schema.is(NotModified);

/** A typed-client failure as the store sees it; a 304 stays distinguishable. */
export const callFailure = <E>(failure: E): NotModified | UiError =>
  isNotModified(failure) ? failure : toUiError(failure);

/** Decodes a stored string or JSON value; a mismatch means the intent cannot be sent as stored. */
export const decodeStored =
  <T, E>(schema: Schema.Codec<T, E>) =>
  (input: Schema.Json): Effect.Effect<T, PayloadUndecodable> =>
    Effect.catch(Schema.decodeUnknownEffect(schema)(input), (error) =>
      Effect.logWarning("Stored payload did not decode", error).pipe(
        Effect.andThen(Effect.fail(PayloadUndecodable.make())),
      ),
    );

/** Encodes a decoded response value as JSON for storage, keeping the response status on failure. */
const encodeBody =
  <T>(schema: Schema.Codec<T, unknown>, status?: number) =>
  (value: T): Effect.Effect<Schema.Json, UnexpectedBody> =>
    Effect.catch(Schema.encodeEffect(Schema.toCodecJson(schema))(value), (error) =>
      Effect.logWarning("Response body did not encode as JSON", error).pipe(
        Effect.andThen(Effect.fail(UnexpectedBody.make(status === undefined ? {} : { status }))),
      ),
    );

/** Encodes a `decoded-and-response` tuple as `[encodedJson, ObservedResponse]`. */
export const encodeResponse =
  <T>(schema: Schema.Codec<T, unknown>) =>
  ([value, response]: readonly [T, HttpClientResponse.HttpClientResponse]): Effect.Effect<
    readonly [Schema.Json, ObservedResponse],
    UnexpectedBody
  > =>
    Effect.map(
      encodeBody(schema, response.status)(value),
      (body) => [body, observedResponseOf(response)] as const,
    );
