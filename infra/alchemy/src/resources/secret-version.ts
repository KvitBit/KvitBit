import { Buffer } from "node:buffer";
import type { InputProps } from "alchemy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { StackName } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { State } from "alchemy/State";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Request from "effect/http/HttpClientRequest";
import type * as Response from "effect/http/HttpClientResponse";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { makeGoogleApi } from "../google-api";

class SecretVersionFailure extends Schema.TaggedError<
  SecretVersionFailure,
  { readonly brand: unique symbol }
>()("SecretVersionFailure", {
  message: Schema.String,
  rejected: Schema.optionalKey(Schema.Boolean),
}) {}
const failure = (message: string) => SecretVersionFailure.make({ message });
const rejection = (message: string) => SecretVersionFailure.make({ message, rejected: true });

interface Props {
  readonly secretName: string;
  readonly value: Redacted.Redacted<string>;
}

const ErrorStatus = Schema.Struct({ error: Schema.Struct({ status: Schema.String }) });
const Version = Schema.Struct({
  name: Schema.String,
  payload: Schema.optional(Schema.Struct({ data: Schema.String })),
});

interface Attributes {
  readonly name: string;
  readonly pendingAppend?: string;
}

export type SecretVersion = Resource<"Kvitbit.SecretVersion", Props, Attributes>;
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
      noAnswer: (cause) =>
        (cause === "credentials-stalled" ? rejection : failure)(
          "Secret Manager version request returned no answer",
        ),
      transientStatus: (status) =>
        (status === 429 ? rejection : failure)(`Secret Manager version request returned ${status}`),
      credentialsUnavailable: () => rejection("Secret Manager credentials unavailable"),
      handle: versionResponse(request.method),
    });
  return { call, url };
});

const versionResponse =
  (method: Request.HttpClientRequest["method"]) => (response: Response.HttpClientResponse) => {
    if (method === "POST" && Arr.contains([400, 401, 403, 404], response.status)) {
      return Effect.fail(
        rejection(`Secret Manager rejected the version write (${response.status})`),
      );
    }

    if (response.status === 404) return Effect.undefined;
    if (response.status === 400 && method === "GET") {
      return response.json.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(ErrorStatus)),
        Effect.mapError((error) =>
          failure(`Invalid Secret Manager error response: ${error.message}`),
        ),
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
        // Name only the failure kind: a decode message could quote the secret payload.
        Effect.mapError((error) =>
          failure(`Invalid Secret Manager version response (${error._tag})`),
        ),
      );
    }
    return Effect.fail(failure(`Secret Manager version request returned ${response.status}`));
  };

const encodedValue = (value: Props["value"]) =>
  Buffer.from(Redacted.value(value), "utf8").toString("base64");

const checkpointAppend = Effect.fn(function* (
  fqn: string,
  instanceId: string,
  fingerprint: string,
) {
  const state = yield* yield* State;
  const stack = yield* StackName;
  const stage = yield* Stage;
  const key = { stack, stage, fqn };
  const row = yield* state.get(key);
  if (row === undefined || row.kind === "action" || row.instanceId !== instanceId) {
    return yield* failure("Secret version checkpoint is missing");
  }
  if (row.attr?.["pendingAppend"] !== undefined) {
    return yield* failure("Awaiting visibility of a previous Secret Manager version write");
  }
  // Apply replaces the marker with the successful output. Preserve it across lost replies.
  yield* state.set({
    ...key,
    value: {
      ...row,
      attr: { ...row.attr, pendingAppend: fingerprint },
    },
  });
  return { clear: state.set({ ...key, value: row }).pipe(Effect.asVoid) };
});

const fingerprintValue = (data: string) =>
  Effect.tryPromise({
    try: () => globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(data)),
    catch: () => failure("Could not fingerprint the Secret Manager version"),
  }).pipe(Effect.map((digest) => Buffer.from(digest).toString("hex")));

const reconcileVersion = Effect.fn(function* ({
  news,
  fqn,
  instanceId,
  output,
}: {
  readonly news: Props;
  readonly fqn: string;
  readonly instanceId: string;
  readonly output: Attributes | undefined;
}) {
  const { call, url } = yield* makeVersionApi(news.secretName);
  const data = encodedValue(news.value);
  const fingerprint = yield* fingerprintValue(data);
  if (output?.pendingAppend !== undefined && output.pendingAppend !== fingerprint) {
    return yield* failure("Secret value changed while a previous version write is pending");
  }
  const latest = yield* call(Request.get(`${url}/versions/latest:access`), 2);
  if (latest !== undefined && latest.payload?.data === data) return { name: latest.name };

  const { clear } = yield* checkpointAppend(fqn, instanceId, fingerprint);
  const added = yield* call(
    Request.post(`${url}:addVersion`).pipe(Request.bodyJsonUnsafe({ payload: { data } })),
    0,
  ).pipe(
    Effect.tapError((error) => {
      if (error.rejected === true) return clear;
      return Effect.void;
    }),
  );
  if (added === undefined) return yield* failure("Secret Manager secret is missing");
  return { name: added.name };
});

export const SecretVersionProvider = Provider.succeed(SecretVersion, {
  diff: ({ olds, news, output }) => {
    if (isResolved(news) && olds !== undefined && olds.secretName !== news.secretName) {
      return Effect.succeed({ action: "replace" as const, deleteFirst: false });
    }
    if (output?.pendingAppend !== undefined) return Effect.succeed({ action: "update" as const });
    return Effect.void;
  },
  read: Effect.fn(function* ({ olds, output }) {
    if (output?.pendingAppend !== undefined) return output;
    if (olds === undefined) return;
    const { call, url } = yield* makeVersionApi(olds.secretName);
    const latest = yield* call(Request.get(`${url}/versions/latest:access`), 2);
    return latest !== undefined && latest.payload?.data === encodedValue(olds.value)
      ? { name: latest.name }
      : undefined;
  }),
  reconcile: reconcileVersion,
  // The parent secret owns its versions. Preserve them across stack removal and rotation.
  delete: () => Effect.void,
});
