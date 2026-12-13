import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { fetch as expoFetch } from "expo/fetch";
import { fromMobilePromise, runMobileEffect } from "../../runtime/request-intent";
import { mobileApiFetch } from "../../updates/app-version";

// Native fetch buffers responses. Adapt Expo's live body to the Bun-augmented fetch type.
const adaptResponse = (response: Awaited<ReturnType<typeof expoFetch>>): Response => {
  const clone = response.clone.bind(response);
  return Object.assign(response, {
    clone: (): Response => adaptResponse(clone()),
    textStream: () => (response.body ?? new Blob([]).stream()).pipeThrough(new TextDecoderStream()),
  });
};

const streamingFetch: typeof globalThis.fetch = Object.assign(
  (input: RequestInfo | URL, init?: RequestInit) =>
    runMobileEffect(
      fromMobilePromise(() => expoFetch(input, init)).pipe(Effect.map(adaptResponse)),
    ),
  { preconnect: () => undefined },
);

export const streamFetch = mobileApiFetch.pipe(
  Effect.provideService(FetchHttpClient.Fetch, streamingFetch),
);
