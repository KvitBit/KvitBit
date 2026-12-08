/**
 * Running KvitbitApi calls as data (ui-port-contracts section 2.3): every call ends in an
 * `ApiResult`, never a failure, so `update` handles errors as ordinary Messages.
 */

import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";

import { fromCause, type UiError } from "./errors";
import { emptyResponseCell, ResponseObserver } from "./observer";

export interface ResponseMeta {
  /** Parsed from `ETag: "<revision>"`. */
  readonly etag: number | null;
  /** `Idempotent-Replayed: true`. */
  readonly replayed: boolean;
}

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
    Effect.suspend(() => {
      const observed = emptyResponseCell();
      return effect.pipe(
        Effect.timeout(options?.timeout ?? DEFAULT_TIMEOUT),
        Effect.provideService(ResponseObserver, observed),
        Effect.matchCause({
          onSuccess: (value) =>
            ok({
              value,
              meta:
                observed.current === null
                  ? noMeta
                  : { etag: observed.current.etag, replayed: observed.current.replayed },
            }),
          onFailure: (cause) => cause.pipe(fromCause, err),
        }),
      );
    }),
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
