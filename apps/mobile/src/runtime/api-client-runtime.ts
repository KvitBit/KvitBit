/**
 * One Effect runtime per signed-in session over `@kvitbit/ui-port/local` (`LocalStore` +
 * `LocalSession`, ADR-0014). Composition root only — features import `api-context` / `api-runtime`.
 */
import type { Locale } from "@kvitbit/domain/contract";
import { type ApiResult, attempt, err, fromCause } from "@kvitbit/ui-port/api";
import {
  bearer,
  type Credentials,
  layerFetch,
  sessionCookie,
} from "@kvitbit/ui-port/api/transport";
import { LocalSession, LocalStore } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fn from "effect/Function";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { makeMobileLocalLayer } from "../local";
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
  /** When true and `userId` is null, caller owns `LocalSession.activate` / `signOut`. */
  readonly deferActivation?: boolean;
}

function makeEnsureActivated(options?: ApiRunnerOptions): Effect.Effect<void, never, LocalSession> {
  const initialUserId = options?.userId ?? null;
  let autoActivated = options?.deferActivation === true && initialUserId === null;
  const targetUser = initialUserId ?? "ephemeral-runner";
  const isEphemeral = initialUserId === null ? true : (options?.ephemeral ?? false);
  return Effect.suspend(() => {
    if (autoActivated) return Effect.void;
    autoActivated = true;
    return LocalSession.pipe(
      Effect.flatMap((s) => s.activate(targetUser, { ephemeral: isEphemeral })),
      Effect.ignore,
    );
  });
}

const foldExit = <A>(exit: Exit.Exit<ApiResult<A>, never>): ApiResult<A> =>
  Exit.isSuccess(exit) ? exit.value : exit.cause.pipe(fromCause, err);

export interface SessionApiRunnerInput extends ApiRunnerOptions {
  readonly origin: string;
  readonly credentials: Credentials;
  readonly acceptLanguage: () => Locale;
}

export const makeSessionApiRunner = (input: SessionApiRunnerInput): SessionApiRunner => {
  const { origin, credentials, acceptLanguage } = input;
  const transportLayer = layerFetch({ baseUrl: origin, credentials, acceptLanguage }).pipe(
    Layer.provideMerge(FetchHttpClient.layer),
  );
  const runtime = ManagedRuntime.make(
    makeMobileLocalLayer(origin).pipe(Layer.provideMerge(transportLayer)),
  );
  const ensureActivated = makeEnsureActivated(input);
  const runEffect = <A, E>(
    effect: Effect.Effect<A, E, LocalStore | LocalSession>,
    activate = true,
  ): Promise<ApiResult<A>> => {
    const program = activate ? ensureActivated.pipe(Effect.andThen(effect)) : effect;
    return runtime
      .runPromiseExit(
        attempt(program.pipe(Effect.provideServiceEffect(FetchHttpClient.Fetch, mobileApiFetch))),
      )
      .then(foldExit);
  };

  return {
    origin,
    credentials,
    run: (call) => runEffect(LocalStore.pipe(Effect.flatMap((store) => store.online(call)))),
    store: (call) => runEffect(LocalStore.pipe(Effect.flatMap(call))),
    session: (call) => runEffect(LocalSession.pipe(Effect.flatMap(call)), false),
    withToken: (token) =>
      makeSessionApiRunner({ origin, credentials: credentialsFor(token), acceptLanguage }),
    dispose: () => runtime.dispose(),
  };
};

export const makeApiRunner: {
  (credentials: Credentials, acceptLanguage: () => Locale): (origin: string) => SessionApiRunner;
  (origin: string, credentials: Credentials, acceptLanguage: () => Locale): SessionApiRunner;
} = Fn.dual(
  3,
  (origin: string, credentials: Credentials, acceptLanguage: () => Locale): SessionApiRunner =>
    makeSessionApiRunner({ origin, credentials, acceptLanguage }),
);
