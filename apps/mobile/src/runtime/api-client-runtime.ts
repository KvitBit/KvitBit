/**
 * One Effect runtime per signed-in session over ui-port's typed client (ui-port-contracts 7.2,
 * `MobileUiServices`). Screens reach the API only through `useApi`/`useRemote`.
 */
import type { Locale } from "@kvitbit/domain/contract";
import {
  type ApiResult,
  attempt,
  err,
  fromCause,
  type Remote,
  Remote as RemoteOps,
  UiError,
} from "@kvitbit/ui-port/api";
import {
  bearer,
  type Credentials,
  KvitbitApi,
  type KvitbitApiClient,
  layerFetch,
  sessionCookie,
} from "@kvitbit/ui-port/api/transport";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { mobileApiFetch } from "../updates/app-version";
import { forkMobileEffect, fromMobilePromise } from "./request-intent";

type ApiCall<A, E> = (api: KvitbitApiClient) => Effect.Effect<A, E, never>;

export interface ApiRunner {
  /** Runs one call: timeout, typed errors and transport failures folded into an ApiResult. */
  readonly run: <A, E>(call: ApiCall<A, E>) => Promise<ApiResult<A>>;
  readonly origin: string;
  readonly credentials: Credentials;
}

export const ApiContext = createContext<ApiRunner | null>(null);

export const credentialsFor = (token: string | null): Credentials =>
  token === null ? sessionCookie : bearer(token);

type SessionApiRunner = ApiRunner & { readonly dispose: () => Promise<void> };

export const makeApiRunner: {
  (credentials: Credentials, acceptLanguage: () => Locale): (origin: string) => SessionApiRunner;
  (origin: string, credentials: Credentials, acceptLanguage: () => Locale): SessionApiRunner;
} = Fn.dual(
  3,
  (origin: string, credentials: Credentials, acceptLanguage: () => Locale): SessionApiRunner => {
    const runtime = ManagedRuntime.make(
      layerFetch({ baseUrl: origin, credentials, acceptLanguage }),
    );
    return {
      origin,
      credentials,
      run: (call) =>
        runtime
          .runPromiseExit(
            attempt(
              Effect.gen(function* () {
                const api = yield* KvitbitApi;
                return yield* call(api);
              }).pipe(Effect.provideServiceEffect(FetchHttpClient.Fetch, mobileApiFetch)),
            ),
          )
          .then((exit) => (Exit.isSuccess(exit) ? exit.value : exit.cause.pipe(fromCause, err))),
      dispose: () => runtime.dispose(),
    };
  },
);

export const useApi = (): ApiRunner => {
  const value = Option.fromNullOr(useContext(ApiContext));
  return Option.getOrThrowWith(value, () => new Error("useApi needs an ApiProvider"));
};

export interface RemoteHandle<A> {
  readonly state: Remote<A>;
  readonly reload: () => void;
  /** Replaces the loaded value locally (after a save returned the new view). */
  readonly set: (value: A) => void;
}

export function useReloadSignal() {
  const [controller, setController] = useState(() => new AbortController());
  const latest = useRef(controller);
  const reload = useCallback(() => {
    latest.current.abort();
    const next = new AbortController();
    latest.current = next;
    setController(next);
  }, []);
  return [controller.signal, reload] as const;
}

/**
 * Loads a stable `call` on mount and when it changes, keeping the stale value while reloading.
 * Pass `null` to stay idle (a missing parameter).
 */
export function useRemote<A, E>(call: ApiCall<A, E> | null): RemoteHandle<A> {
  const { run } = useApi();
  const [state, setState] = useState<Remote<A>>(RemoteOps.idle);
  const [signal, reload] = useReloadSignal();
  useEffect(() => {
    if (call === null || signal.aborted) return;
    let live = true;
    setState((s) => RemoteOps.load(s));
    forkMobileEffect(
      fromMobilePromise(() => run(call)).pipe(
        Effect.orElseSucceed(() => err(UiError.offline)),
        Effect.tap((result) =>
          Effect.sync(() => {
            if (live && !signal.aborted) setState((s) => RemoteOps.fromResult(s, result));
          }),
        ),
      ),
    );
    return () => {
      live = false;
    };
  }, [call, run, signal]);
  const set = useCallback((value: A) => setState(RemoteOps.ready(value)), []);
  return { state, reload, set };
}
