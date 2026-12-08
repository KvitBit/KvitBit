/**
 * The typed Kvitbit client for one invocation: flags and settings resolved, API key attached.
 * API keys are bound to one Workspace, so the Workspace id must be the key's own.
 */
import { Api, CLI_DEFAULT_BASE_URL } from "@kvitbit/api-contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import packageJson from "../package.json" with { type: "json" };
import { usageFailure } from "./errors";
import { type Printer, printer } from "./output";
import { root } from "./root";
import { checkBaseUrl, resolveSettings, type Settings } from "./settings";

export const VERSION = packageJson.version;

export interface Session {
  readonly json: boolean;
  readonly print: Printer;
  readonly settings: Settings;
}

/** The global flags, resolved against the environment and the config file. */
export const session = Effect.fn("cli.session")(function* () {
  const flags = yield* root;
  const settings = yield* resolveSettings(flags);
  return { json: flags.json, print: printer(flags.json), settings } satisfies Session;
});

const missingKey = usageFailure("missing_api_key")(
  "Not signed in. Run `kvitbit login`, pass --api-key, or set KVITBIT_API_KEY.",
);
const missingWorkspace = usageFailure("missing_workspace")(
  "No workspace. Run `kvitbit login`, pass --workspace, or set KVITBIT_WORKSPACE_ID.",
);
const invalidId = usageFailure("invalid_id");

export const connectPublic = Effect.fn("cli.connectPublic")(function* (baseUrlCandidate: string) {
  const baseUrl = yield* checkBaseUrl(baseUrlCandidate);
  return yield* HttpApiClient.make(Api, {
    baseUrl,
    transformClient: HttpClient.mapRequest(
      HttpClientRequest.setHeader("user-agent", `kvitbit-cli/${VERSION}`),
    ),
  });
});

export const connectWithKey = Effect.fn("cli.connectWithKey")(function* (
  baseUrlCandidate: string,
  apiKey: string,
) {
  const baseUrl = yield* checkBaseUrl(baseUrlCandidate);
  return yield* HttpApiClient.make(Api, {
    baseUrl,
    transformClient: HttpClient.mapRequest(
      Fn.flow(
        HttpClientRequest.bearerToken(apiKey),
        HttpClientRequest.setHeader("user-agent", `kvitbit-cli/${VERSION}`),
      ),
    ),
  });
});

export const connect = Effect.fn("cli.connect")(function* (settings: Settings) {
  if (Option.isNone(settings.apiKey.value)) return yield* missingKey;
  const apiKey = settings.apiKey.value.value;
  const baseUrl = Option.getOrElse(settings.baseUrl.value, () => CLI_DEFAULT_BASE_URL);
  return yield* connectWithKey(baseUrl, apiKey);
});

/** Decodes an id argument with its contract schema, so a typo fails before any request. */
export const decodeId =
  <S extends Schema.Top & { readonly DecodingServices: never; readonly Encoded: string }>(
    schema: S,
  ) =>
  (id: string) =>
    Schema.decodeEffect(schema)(id).pipe(
      Effect.mapError(() => invalidId(`"${id}" is not a valid id (a UUID).`)),
    );

const decodeWorkspaceId = decodeId(WorkspaceId);

/** The Workspace id to act on: the given one, else none (the caller reports it missing). */
export const requireWorkspace = (candidate: Option.Option<string>) =>
  Option.match(candidate, {
    onNone: () => Effect.fail(missingWorkspace),
    onSome: decodeWorkspaceId,
  });
