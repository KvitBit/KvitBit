/**
 * One Effect runtime per signed-in session over `@kvitbit/ui-port/local` (`LocalStore` +
 * `LocalSession`, ADR-0014). Composition root only — features import `api-context` / `api-runtime`.
 */

import type { Locale } from "@kvitbit/domain/contract";
import { LocalRemoteLive, SiteOrigin, withIfNoneMatch } from "@kvitbit/local-adapters/remote";
import { type ApiResult, attempt, err, fromCause } from "@kvitbit/ui-port/api";
import {
  bearer,
  type Credentials,
  layerFetch,
  sessionCookie,
} from "@kvitbit/ui-port/api/transport";
import {
  ClockLive,
  LocalEngine,
  LocalMemory,
  LocalSession,
  LocalStore,
} from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Stream from "effect/Stream";
import { makeMobileLocalLayer } from "../local";
import { streamFetch } from "../local/remote/stream-fetch";
import { mobileApiFetch } from "../updates/app-version";
import type { ApiRunner } from "./api-context";

export const credentialsFor = (token: string | null): Credentials =>
  token === null ? sessionCookie : bearer(token);

export type SessionApiRunner = ApiRunner & { readonly dispose: () => Promise<void> };

export interface ApiRunnerOptions {
  /** Signed-in user id when known at construction time (activates synchronously before first call). */
  readonly userId?: string | null;
  /** Shared-device ephemeral mode (ADR-0014). */
  readonly ephemeral?: boolean;
}

export interface SessionApiRunnerInput extends ApiRunnerOptions {
  readonly origin: string;
  readonly credentials: Credentials;
  readonly acceptLanguage: () => Locale;
}

export const makeSessionApiRunner = (input: SessionApiRunnerInput): SessionApiRunner => {
  const { origin, credentials, acceptLanguage } = input;
  const runtime = buildRuntime(input);
  const ensureActivated = makeEnsureActivated(input);
  const runEffect = <A, E>(
    effect: Effect.Effect<A, E, LocalStore | LocalSession>,
    activate = true,
  ): Promise<ApiResult<A>> => executeInRuntime(runtime, ensureActivated, effect, activate);

  return {
    origin,
    credentials,
    run: (call) => runEffect(LocalStore.pipe(Effect.flatMap((store) => store.online(call)))),
    store: (call) => runEffect(LocalStore.pipe(Effect.flatMap(call))),
    session: (call) => runEffect(LocalSession.pipe(Effect.flatMap(call)), false),
    subscribe: (listener) => {
      let active = true;
      const fiber = runtime.runFork(
        LocalStore.pipe(
          Effect.flatMap((store) =>
            Stream.runForEach(store.changes, (change) =>
              Effect.sync(() => {
                if (active) listener(change);
              }),
            ),
          ),
        ),
      );
      return () => {
        active = false;
        runtime.runFork(Fiber.interrupt(fiber));
      };
    },
    subscribeStatus: (listener) => {
      let active = true;
      const fiber = runtime.runFork(
        LocalSession.pipe(
          Effect.flatMap((session) =>
            Stream.runForEach(session.status, (status) =>
              Effect.sync(() => {
                if (active) listener(status);
              }),
            ),
          ),
        ),
      );
      return () => {
        active = false;
        runtime.runFork(Fiber.interrupt(fiber));
      };
    },
    withToken: (token) =>
      makeSessionApiRunner({ origin, credentials: credentialsFor(token), acceptLanguage }),
    dispose: () => runtime.dispose(),
  };
};

export const runPersistedSessionLost = (input: {
  readonly origin: string;
  readonly credentials: Credentials;
  readonly acceptLanguage: () => Locale;
}): Promise<void> => {
  const transportLayer = layerFetch({
    baseUrl: input.origin,
    credentials: input.credentials,
    acceptLanguage: input.acceptLanguage,
  }).pipe(Layer.provideMerge(FetchHttpClient.layer));
  const runtime = ManagedRuntime.make(
    makeMobileLocalLayer(input.origin).pipe(Layer.provideMerge(transportLayer)),
  );
  return runtime
    .runPromise(
      LocalSession.pipe(
        Effect.flatMap((s) => s.onSessionLost),
        Effect.provideServiceEffect(FetchHttpClient.Fetch, mobileApiFetch),
        Effect.ignore,
      ),
    )
    .finally(() => runtime.dispose());
};

export const makeApiRunner: {
  (credentials: Credentials, acceptLanguage: () => Locale): (origin: string) => SessionApiRunner;
  (origin: string, credentials: Credentials, acceptLanguage: () => Locale): SessionApiRunner;
} = Fn.dual(
  3,
  (origin: string, credentials: Credentials, acceptLanguage: () => Locale): SessionApiRunner =>
    makeSessionApiRunner({ origin, credentials, acceptLanguage }),
);

function buildRuntime(input: SessionApiRunnerInput) {
  const { origin, credentials, acceptLanguage } = input;
  const transportLayer = layerFetch({
    baseUrl: origin,
    credentials,
    acceptLanguage,
    transformClient: withIfNoneMatch,
  }).pipe(Layer.provideMerge(FetchHttpClient.layer));
  const localLayer =
    (input.userId ?? null) !== null
      ? makeMobileLocalLayer(origin)
      : makeIsolatedMemoryLayer(origin);
  return ManagedRuntime.make(localLayer.pipe(Layer.provideMerge(transportLayer)));
}

function executeInRuntime<A, E>(
  runtime: ReturnType<typeof buildRuntime>,
  ensureActivated: Effect.Effect<void, never, LocalSession>,
  effect: Effect.Effect<A, E, LocalStore | LocalSession>,
  activate: boolean,
): Promise<ApiResult<A>> {
  const program = activate ? ensureActivated.pipe(Effect.andThen(effect)) : effect;
  return runtime
    .runPromiseExit(
      attempt(program.pipe(Effect.provideServiceEffect(FetchHttpClient.Fetch, mobileApiFetch))),
    )
    .then(foldExit);
}

/**
 * Isolated in-memory layer for unauthenticated/public/test runners without a `userId`.
 * Never touches AsyncStorage or IndexedDB, so it can never drop a real user's persisted scopes.
 */
function makeIsolatedMemoryLayer(origin: string) {
  return LocalMemory.makeOrigin.pipe(
    Effect.flatMap((memOrigin) => LocalMemory.tab(memOrigin, { locksAvailable: false })),
    Effect.map((ports) =>
      LocalEngine.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ports,
            LocalRemoteLive({ streamFetch }).pipe(Layer.provide(Layer.succeed(SiteOrigin)(origin))),
            ClockLive,
          ),
        ),
      ),
    ),
    Layer.unwrap,
  );
}

function makeEnsureActivated(options?: ApiRunnerOptions): Effect.Effect<void, never, LocalSession> {
  const userId = options?.userId ?? null;
  let activated = false;
  const targetUser = userId ?? "isolated-memory-runner";
  const isEphemeral = userId === null ? true : (options?.ephemeral ?? false);
  return Effect.suspend(() => {
    if (activated) return Effect.void;
    activated = true;
    return LocalSession.pipe(
      Effect.flatMap((s) => s.activate(targetUser, { ephemeral: isEphemeral })),
      Effect.ignore,
    );
  });
}

function foldExit<A>(exit: Exit.Exit<ApiResult<A>, never>): ApiResult<A> {
  return Exit.isSuccess(exit) ? exit.value : exit.cause.pipe(fromCause, err);
}
