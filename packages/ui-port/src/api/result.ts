/**
 * Running KvitbitApi calls as data (ui-port-contracts section 2.3): every call ends in an
 * `ApiResult`, never a failure, so `update` handles errors as ordinary Messages.
 */

import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";

import { fromCause, type UiError } from "./errors";

const STRONG_ETAG = /^"(0|[1-9]\d{0,9})"$/;

/** What a response said beyond its decoded body (ui-port-contracts 2.3). */
export interface ObservedResponse {
  readonly status: number;
  readonly requestId: string | null;
  /** Parsed from a strong `ETag: "<revision>"`. */
  readonly etag: number | null;
  /**
   * The raw `ETag` header (collection tags are opaque, http-mcp-contracts 3.2): compare it for
   * equality and send it back in `If-None-Match`, never in `If-Match`.
   */
  readonly tag: string | null;
  /** `Idempotent-Replayed: true`: the server returned the stored result of this key. */
  readonly replayed: boolean;
}

interface HttpResponseLike {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | undefined>>;
}

const parseEtag = (value: string | undefined): number | null => {
  const match = value === undefined ? null : STRONG_ETAG.exec(value);
  return match?.[1] === undefined ? null : Number(match[1]);
};

/** Extracts status and response metadata from a raw `HttpClientResponse`. */
export const observedResponseOf = (response: HttpResponseLike): ObservedResponse => ({
  status: response.status,
  requestId: response.headers["x-request-id"] ?? null,
  etag: parseEtag(response.headers["etag"]),
  tag: response.headers["etag"] ?? null,
  replayed: response.headers["idempotent-replayed"] === "true",
});

export interface ResponseMeta {
  /** Parsed from `ETag: "<revision>"`. */
  readonly etag: number | null;
  /** `Idempotent-Replayed: true`. */
  readonly replayed: boolean;
}

/** Extracts `ResponseMeta` (`etag` revision and `replayed`) from a raw `HttpClientResponse`. */
export const responseMetaOf = (response: Pick<HttpResponseLike, "headers">): ResponseMeta => ({
  etag: parseEtag(response.headers["etag"]),
  replayed: response.headers["idempotent-replayed"] === "true",
});

const noMeta: ResponseMeta = { etag: null, replayed: false };

export type ApiResult<A> =
  | { readonly _tag: "Ok"; readonly value: A; readonly meta: ResponseMeta }
  | { readonly _tag: "Err"; readonly error: UiError };

export const ok = <A>({
  value,
  meta = noMeta,
}: {
  readonly value: A;
  readonly meta?: ResponseMeta;
}): ApiResult<A> => ({
  _tag: "Ok",
  value,
  meta,
});
export const err = <A = never>(error: UiError): ApiResult<A> => ({ _tag: "Err", error });

export const DEFAULT_TIMEOUT: Duration.Input = "20 seconds";

export interface CallOptions {
  /** Request key: a newer command with the same key supersedes the older one (T3). */
  readonly key?: string;
  readonly timeout?: Duration.Input;
}

/** Any effect to an ApiResult: timeout, typed errors, transport failures and interruption. */
export const attempt: {
  (options?: {
    readonly timeout?: Duration.Input;
  }): <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<ApiResult<A>, never, R>;
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    options?: { readonly timeout?: Duration.Input },
  ): Effect.Effect<ApiResult<A>, never, R>;
} = Fn.dual(
  (args) => Effect.isEffect(args[0]),
  <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    options?: { readonly timeout?: Duration.Input },
  ): Effect.Effect<ApiResult<A>, never, R> =>
    effect.pipe(
      Effect.timeout(options?.timeout ?? DEFAULT_TIMEOUT),
      Effect.matchCause({
        onSuccess: (value) => ok({ value }),
        onFailure: (cause) => cause.pipe(fromCause, err),
      }),
    ),
);

/** Match the outcome of an API call. */
export const matchResult: {
  <A, B>(cases: {
    readonly onOk: (value: A) => B;
    readonly onErr: (error: UiError) => B;
  }): (result: ApiResult<A>) => B;
  <A, B>(
    result: ApiResult<A>,
    cases: { readonly onOk: (value: A) => B; readonly onErr: (error: UiError) => B },
  ): B;
} = Fn.dual(
  2,
  <A, B>(
    result: ApiResult<A>,
    cases: { readonly onOk: (value: A) => B; readonly onErr: (error: UiError) => B },
  ): B => (result._tag === "Ok" ? cases.onOk(result.value) : cases.onErr(result.error)),
);
