/**
 * Request plumbing shared by the remote's reads and writes: the request-scoped `If-None-Match`,
 * the observed response of one typed-client call, and JSON encoding of decoded values.
 */

import { NotModified } from "@kvitbit/api-contract";
import {
  emptyResponseCell,
  type ObservedResponse,
  ResponseObserver,
  toUiError,
  type UiError,
} from "@kvitbit/ui-port/api";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schema from "effect/Schema";

import { PayloadUndecodable, UnexpectedBody } from "./reply";

/**
 * The `If-None-Match` of the current call. The list endpoints declare a 304 but no header, so the
 * transport adds it from here (`withIfNoneMatch`); a client without it simply gets 200s.
 */
export const IfNoneMatch = Context.Reference<string | null>(
  "@kvitbit/local-adapters/remote/IfNoneMatch",
  { defaultValue: () => null },
);

/** `transformClient` for any KvitbitApi builder whose list reads should be conditional. */
export const withIfNoneMatch = (client: HttpClient.HttpClient): HttpClient.HttpClient =>
  client.pipe(
    HttpClient.mapRequestEffect((request) =>
      IfNoneMatch.useSync((tag) =>
        tag === null || request.headers["if-none-match"] !== undefined
          ? request
          : HttpClientRequest.setHeader(request, "if-none-match", tag),
      ),
    ),
  );

const isNotModified = Schema.is(NotModified);

/** A typed-client failure as the store sees it; a 304 stays distinguishable. */
export const callFailure = <E>(failure: E): NotModified | UiError =>
  isNotModified(failure) ? failure : toUiError(failure);

/** Runs one typed-client call and returns its value with the response it observed. */
export const observed = <A, E, R>(
  call: Effect.Effect<A, E, R>,
): Effect.Effect<readonly [A, ObservedResponse | null], E, R> =>
  Effect.suspend(() => {
    const cell = emptyResponseCell();
    return call.pipe(
      Effect.provideService(ResponseObserver, cell),
      Effect.map((value) => [value, cell.current] as const),
    );
  });

/** Decodes a stored string or JSON value; a mismatch means the intent cannot be sent as stored. */
export const decodeStored =
  <T, E>(schema: Schema.Codec<T, E>) =>
  (input: Schema.Json): Effect.Effect<T, PayloadUndecodable> =>
    Effect.mapError(Schema.decodeUnknownEffect(schema)(input), () => PayloadUndecodable.make());

/** Encodes a decoded response value as JSON for storage. */
export const encodeBody =
  <T>(schema: Schema.Codec<T, unknown>) =>
  (value: T): Effect.Effect<Schema.Json, UnexpectedBody> =>
    Effect.mapError(Schema.encodeEffect(Schema.toCodecJson(schema))(value), () =>
      UnexpectedBody.make(),
    );
