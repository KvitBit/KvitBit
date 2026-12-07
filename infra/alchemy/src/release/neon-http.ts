import * as Neon from "@distilled.cloud/neon";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { failure } from "./support";

export type NeonFetch = (url: string, init: RequestInit) => Promise<Response>;

export const neonRequest = ({
  apiKey,
  fetch: fetcher,
}: {
  readonly apiKey: string;
  readonly fetch?: NeonFetch | undefined;
}) => {
  const layer = Layer.merge(
    Neon.fromApiKey({ apiKey: Redacted.make(apiKey) }),
    FetchHttpClient.layer,
  );

  return <A, E extends { readonly _tag: string }>(
    operation: Effect.Effect<A, E, Neon.NeonOpContext>,
    label: string,
  ) =>
    Effect.gen(function* () {
      const currentFetch = yield* FetchHttpClient.Fetch;
      const fetchWithTimeout: typeof currentFetch = Object.assign(
        (input: Parameters<typeof currentFetch>[0], init?: RequestInit) => {
          const timeout = AbortSignal.timeout(30_000);
          const originalSignal = init?.signal ?? timeout;
          const signal = AbortSignal.any([originalSignal, timeout]);
          const options: RequestInit = { ...init, signal, redirect: "error" };
          return fetcher === undefined
            ? currentFetch(input, options)
            : fetcher(String(input), options);
        },
        { preconnect: currentFetch.preconnect },
      );

      return yield* operation.pipe(
        // Snapshot creation has no idempotency key. Operation polling owns its own retries.
        Neon.Retry.none,
        // @effect-diagnostics-next-line strictEffectProvide:off -- This adapter owns the Neon HTTP boundary.
        Effect.provide(layer),
        Effect.provideService(FetchHttpClient.Fetch, fetchWithTimeout),
        Effect.mapError((error) => failure(`Neon could not ${label} (${error._tag})`)),
      );
    });
};
