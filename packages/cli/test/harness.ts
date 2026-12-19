/**
 * Runs the CLI in-process: real Node file system under a temporary XDG_CONFIG_HOME, an env-backed
 * ConfigProvider, a captured Console, and a scripted HttpClient that records each request.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { CredentialRevokerLive } from "../src/api";
import { run } from "../src/cli";
import { CliHost, type CliHostService } from "../src/host";
import { KeyringMemory, KeyringUnavailable } from "../src/keyring";
import { CredentialRevoker, type CredentialRevokerService } from "../src/settings";

export const WORKSPACE = "0192f0c4-1b2c-7d3e-8f40-000000000001";
export const API_KEY = "kvb_key123_secretsecretsecret";
export const id = (n: number) => `0192f0c4-1b2c-7d3e-8f40-${Str.padStart(12, "0")(String(n))}`;

/** Credentials and Workspace through the environment, as a script would set them. */
export const authedEnv = { KVITBIT_API_KEY: API_KEY, KVITBIT_WORKSPACE_ID: WORKSPACE };

const JsonText = Schema.fromJsonString(Schema.Json);
const encodeJson = Schema.encodeOption(JsonText);
const decodeJson = Schema.decodeOption(JsonText);

/** JSON text for `--input` arguments. */
export const jsonText = (value: Schema.Json) => Option.getOrElse(encodeJson(value), () => "");

export interface Reply {
  readonly status: number;
  readonly body?: Schema.Json;
  /** Fail at the transport instead of answering (connection refused, DNS, TLS). */
  readonly transportError?: boolean;
  /** Fail before sending, as the client does for a URL it cannot build. */
  readonly invalidUrl?: boolean;
}

interface Recorded {
  readonly method: string;
  readonly url: URL;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Schema.Json | undefined;
}

interface Outcome {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly requests: ReadonlyArray<Recorded>;
  readonly configDir: string;
  /** stdout parsed as JSON, when it is JSON. */
  readonly json: Schema.Json | undefined;
  /** stderr parsed as JSON, when it is JSON. */
  readonly errorJson: Schema.Json | undefined;
}

export interface Options {
  readonly env?: Readonly<Record<string, string>>;
  readonly replies?: ReadonlyArray<Reply>;
  /** Reuse a config directory from an earlier run. */
  readonly configDir?: string;
  /** Standard input; empty when absent. */
  readonly stdin?: string;
  /** In-memory platform keyring; defaults to unavailable so file-fallback tests stay isolated. */
  readonly keyring?: Map<string, string>;
  /** Optional server-side revocation hook (`"live"` wires `CredentialRevokerLive`). */
  readonly revoker?: CredentialRevokerService | "live";
}

interface Invocation extends Options {
  readonly args: ReadonlyArray<string>;
}

const makeTempDir = Effect.fn("test.tempDir")(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectory({ prefix: "kvitbit-cli-test-" });
});

const requestBody = (request: HttpClientRequest.HttpClientRequest) =>
  request.body._tag === "Uint8Array"
    ? Option.getOrUndefined(decodeJson(new TextDecoder().decode(request.body.body)))
    : undefined;

const respond = (request: HttpClientRequest.HttpClientRequest) => (reply: Reply) => {
  if (reply.transportError === true) {
    return Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request, description: "connect refused" }),
      }),
    );
  }
  if (reply.invalidUrl === true) {
    return Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.InvalidUrlError({ request, description: "bad url" }),
      }),
    );
  }
  const text = reply.body === undefined ? null : jsonText(reply.body);
  return Effect.succeed(
    HttpClientResponse.fromWeb(
      request,
      new Response(reply.status === 204 ? null : text, {
        status: reply.status,
        headers: { "content-type": "application/json" },
      }),
    ),
  );
};

const line = (args: ReadonlyArray<unknown>) => Arr.join(Arr.map(args, String), " ");

/** `log` is stdout and `error` is stderr, as in the Node console. */
const capture = (stdout: Array<string>, stderr: Array<string>): Console.Console => ({
  ...globalThis.console,
  log: (...args) => {
    stdout.push(line(args));
  },
  error: (...args) => {
    stderr.push(line(args));
  },
});

const invoke = Effect.fn("test.invoke")(function* (invocation: Invocation) {
  const configDir = invocation.configDir ?? (yield* makeTempDir());
  const replies = [...(invocation.replies ?? [])];
  const requests: Array<Recorded> = [];
  const stdout: Array<string> = [];
  const stderr: Array<string> = [];
  const client = HttpClient.make((request, url) => {
    requests.push({
      method: request.method,
      url,
      headers: request.headers,
      body: requestBody(request),
    });
    return respond(request)(replies.shift() ?? { status: 500, body: { _tag: "NoReplyScripted" } });
  });
  const env = { XDG_CONFIG_HOME: configDir, ...invocation.env };
  const keyringLayer =
    invocation.keyring === undefined ? KeyringUnavailable : KeyringMemory(invocation.keyring);
  const fakeHost: CliHostService = {
    platform: "linux",
    hostname: Effect.succeed("test-host"),
    homedir: Effect.succeedSome(configDir),
  };
  let runEffect = run(invocation.args);
  if (invocation.revoker === "live") {
    runEffect = runEffect.pipe(
      Effect.provide(
        CredentialRevokerLive.pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, client))),
      ),
    );
  } else if (invocation.revoker !== undefined) {
    runEffect = runEffect.pipe(
      Effect.provideService(CredentialRevoker, CredentialRevoker.of(invocation.revoker)),
    );
  }
  const code = yield* runEffect.pipe(
    Effect.provide(keyringLayer),
    Effect.provideService(CliHost, CliHost.of(fakeHost)),
    Effect.provideService(HttpClient.HttpClient, client),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
    Effect.provideService(Console.Console, capture(stdout, stderr)),
    Effect.provideService(
      Stdio.Stdio,
      Stdio.make({
        args: Effect.succeed([]),
        stdout: () => Sink.drain,
        stderr: () => Sink.drain,
        stdin: Stream.make(new TextEncoder().encode(invocation.stdin ?? "")),
      }),
    ),
  );
  const out = Arr.join(stdout, "\n");
  const err = Arr.join(stderr, "\n");
  return {
    code,
    stdout: out,
    stderr: err,
    requests,
    configDir,
    json: Option.getOrUndefined(decodeJson(out)),
    errorJson: Option.getOrUndefined(decodeJson(err)),
  } satisfies Outcome;
});

const withNode = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));

/** `runCli(args, options?)`: one CLI run in-process, resolved with its outcome. */
export const runCli = (...[args, options = {}]: readonly [ReadonlyArray<string>, Options?]) =>
  withNode(invoke({ ...options, args }));

const readFile = Effect.fn("test.read")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file);
});

const writeFile = Effect.fn("test.write")(function* (file: string, text: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(file, text);
});

const exists = Effect.fn("test.exists")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.exists(file);
});

const chmod = Effect.fn("test.chmod")(function* (file: string, mode: number) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.chmod(file, mode);
});

const listDir = Effect.fn("test.list")(function* (dir: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readDirectory(dir);
});

const permissions = Effect.fn("test.mode")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(file);
  return info.mode & 0o777;
});

/** File helpers for assertions, over the same file system the CLI uses. */
export const files = {
  configFile: (dir: string) => `${dir}/kvitbit/config.json`,
  tempDir: () => withNode(makeTempDir()),
  read: (file: string) => withNode(readFile(file)),
  write: (file: string, text: string) => withNode(writeFile(file, text)),
  exists: (file: string) => withNode(exists(file)),
  chmod: (file: string, mode: number) => withNode(chmod(file, mode)),
  list: (dir: string) => withNode(listDir(dir)),
  /** Permission bits, e.g. 0o600. */
  mode: (file: string) => withNode(permissions(file)),
};
