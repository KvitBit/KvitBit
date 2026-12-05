import { Buffer } from "node:buffer";
import type { InputProps } from "alchemy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Request from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { makeGoogleApi } from "../google-api";

class SecretVersionFailure extends Schema.TaggedError<
  SecretVersionFailure,
  { readonly brand: unique symbol }
>()("SecretVersionFailure", { message: Schema.String }) {}
const failure = (message: string) => SecretVersionFailure.make({ message });

interface Props {
  readonly secretName: string;
  readonly value: Redacted.Redacted<string>;
}

const ErrorStatus = Schema.Struct({ error: Schema.Struct({ status: Schema.String }) });
const Version = Schema.Struct({
  name: Schema.String,
  payload: Schema.optional(Schema.Struct({ data: Schema.String })),
});

export type SecretVersion = Resource<"Kvitbit.SecretVersion", Props, { readonly name: string }>;
const SecretVersion = Resource<SecretVersion>("Kvitbit.SecretVersion");
export const declareSecretVersion = (id: string) => (props: InputProps<Props>) =>
  SecretVersion(id, props);

const makeVersionApi = Effect.fn(function* (secretName: string) {
  const api = yield* makeGoogleApi();
  const url = `https://secretmanager.googleapis.com/v1/${secretName}`;
  const call = (request: Request.HttpClientRequest, retries: number) =>
    api.call({
      request,
      policy: { attemptTimeout: "15 seconds", backoff: "250 millis", retries },
      noAnswer: () => failure("Secret Manager version request returned no answer"),
      transientStatus: (status) => failure(`Secret Manager version request returned ${status}`),
      credentialsUnavailable: () => failure("Secret Manager credentials unavailable"),
      handle: (response) => {
        if (response.status === 404) return Effect.undefined;
        if (response.status === 400 && request.method === "GET") {
          return response.json.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(ErrorStatus)),
            Effect.mapError(() => failure("Invalid Secret Manager error response")),
            Effect.flatMap(({ error }) =>
              error.status === "FAILED_PRECONDITION"
                ? Effect.undefined
                : Effect.fail(failure("Secret Manager rejected the latest version lookup")),
            ),
          );
        }
        if (response.status === 200) {
          return response.json.pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(Version)),
            Effect.mapError(() => failure("Invalid Secret Manager version response")),
          );
        }
        return Effect.fail(failure(`Secret Manager version request returned ${response.status}`));
      },
    });
  return { call, url };
});

const encodedValue = (value: Props["value"]) =>
  Buffer.from(Redacted.value(value), "utf8").toString("base64");

export const SecretVersionProvider = Provider.succeed(SecretVersion, {
  diff: ({ olds, news }) => {
    if (isResolved(news) && olds !== undefined && olds.secretName !== news.secretName) {
      return Effect.succeed({ action: "replace" as const, deleteFirst: false });
    }
    return Effect.void;
  },
  read: Effect.fn(function* ({ olds }) {
    if (olds === undefined) return;
    const { call, url } = yield* makeVersionApi(olds.secretName);
    const latest = yield* call(Request.get(`${url}/versions/latest:access`), 2);
    return latest !== undefined && latest.payload?.data === encodedValue(olds.value)
      ? { name: latest.name }
      : undefined;
  }),
  reconcile: Effect.fn(function* ({ news }) {
    const { call, url } = yield* makeVersionApi(news.secretName);
    const data = encodedValue(news.value);
    const latest = yield* call(Request.get(`${url}/versions/latest:access`), 2);
    if (latest !== undefined && latest.payload?.data === data) return { name: latest.name };

    // A later apply checks latest again if this non-idempotent request loses its response.
    const added = yield* call(
      Request.post(`${url}:addVersion`).pipe(Request.bodyJsonUnsafe({ payload: { data } })),
      0,
    );
    if (added === undefined) return yield* failure("Secret Manager secret is missing");
    return { name: added.name };
  }),
  // The parent secret owns its versions. Preserve them across stack removal and rotation.
  delete: () => Effect.void,
});
