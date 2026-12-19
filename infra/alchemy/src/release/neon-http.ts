import * as Neon from "@distilled.cloud/neon";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { failure } from "./support";

const readErrorDetail = Schema.decodeUnknownOption(
  Schema.Struct({
    status: Schema.optionalKey(Schema.Finite),
    message: Schema.optionalKey(Schema.String),
  }),
);

export const neonRequest = ({ apiKey }: { readonly apiKey: string }) => {
  const credentials = Effect.succeed({
    apiKey: Redacted.make(apiKey),
    apiBaseUrl: Neon.DEFAULT_API_BASE_URL,
  });

  return <A, E extends { readonly _tag: string }>(
    operation: Effect.Effect<A, E, Neon.NeonOpContext>,
    label: string,
  ) =>
    Effect.gen(function* () {
      const client = (yield* HttpClient.HttpClient).pipe(HttpClient.timeout("30 seconds"));
      return yield* operation.pipe(
        // Snapshot creation has no idempotency key. Operation polling owns its own retries.
        Neon.Retry.none,
        Effect.provideService(Neon.Credentials, credentials),
        Effect.provideService(HttpClient.HttpClient, client),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.mapError((error) => {
          const decoded = readErrorDetail(error);
          const response = decoded._tag === "Some" ? decoded.value : undefined;
          const status = response?.status === undefined ? "" : ` HTTP ${response.status}`;
          const detail =
            response?.message !== undefined && response.message !== ""
              ? `: ${Str.replaceAll(response.message, apiKey, "[redacted]")}`
              : "";
          return failure(`Neon could not ${label} (${error._tag}${status})${detail}`);
        }),
      );
    });
};
