/** `kvitbit login` (secret-URL browser approval or non-interactive API key) and `kvitbit logout`. */
import * as os from "node:os";
import * as Console from "effect/Console";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { connectPublic, connectWithKey, session } from "../api";
import { CliFailure, ExitCode, usageError } from "../errors";
import { printJson } from "../output";
import { root } from "../root";
import {
  configPath,
  DEFAULT_BASE_URL,
  dropPreviousEntry,
  isLoopback,
  persistApiKey,
  readStored,
  type StoredConfig,
  signOut,
  writeStored,
} from "../settings";

const authFailure = (code: string, message: string) =>
  CliFailure.make({ code, message, exitCode: ExitCode.auth });

const readStdinKey = Effect.fn("cli.login.readStdinKey")(function* () {
  const stdio = yield* Stdio.Stdio;
  const text = yield* stdio.stdin.pipe(Stream.decodeText, Stream.mkString);
  return Str.trim(text);
});

const defaultDeviceName = (): string => {
  const host = Str.trim(os.hostname());
  return host.length > 0 ? host : "Kvitbit CLI";
};

const invalidAuthorizeUrl = authFailure(
  "invalid_authorize_url",
  "The server returned an unexpected sign-in URL. Check --base-url.",
);

/**
 * The server's authorize URL is handed to an OS opener, so only an http(s) URL to the approval
 * page is accepted (plain http only for loopback, matching `checkBaseUrl`).
 */
const checkAuthorizeUrl = (candidate: string) => {
  if (!URL.canParse(candidate)) return Effect.fail(invalidAuthorizeUrl);
  const url = new URL(candidate);
  const secureScheme =
    url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname));
  const plain = url.username === "" && url.password === "" && url.hash === "";
  return secureScheme && plain && url.pathname === "/cli/authorize"
    ? Effect.succeed(url.href)
    : Effect.fail(invalidAuthorizeUrl);
};

const openBrowserBestEffort = Effect.fn("cli.login.openBrowser")(function* (url: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  // No shell on Windows: `cmd /c start` would interpret metacharacters in the URL.
  const [cmd, args]: readonly [string, ReadonlyArray<string>] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  yield* spawner
    .exitCode(ChildProcess.make(cmd, [...args], { stdout: "ignore", stderr: "ignore" }))
    .pipe(Effect.ignore, Effect.forkDetach);
});

const saveCredentials = Effect.fn("cli.login.saveCredentials")(function* (params: {
  readonly path: string;
  readonly apiKey: string;
  readonly workspaceId: string;
  readonly baseUrl: string;
}) {
  const { baseUrl: _baseUrl, ...previous } = yield* readStored(params.path);
  const saved = yield* persistApiKey(params.path, previous, params.apiKey, params.baseUrl);
  // The base URL is always rewritten, so a login to the default never keeps an older custom one.
  const stored: StoredConfig =
    params.baseUrl !== DEFAULT_BASE_URL
      ? { ...saved.stored, workspaceId: params.workspaceId, baseUrl: params.baseUrl }
      : { ...saved.stored, workspaceId: params.workspaceId };
  yield* writeStored({ file: params.path, stored });
  yield* dropPreviousEntry(previous, stored);
  return saved.storage;
});

const reportLoginSuccess = Effect.fn("cli.login.reportSuccess")(function* (params: {
  readonly json: boolean;
  readonly path: string;
  readonly storage: "keychain" | "config";
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly keyName: string;
  readonly baseUrl: string;
}) {
  if (params.json) {
    return yield* printJson({
      path: params.path,
      storage: params.storage,
      workspaceId: params.workspaceId,
      workspaceName: params.workspaceName,
      keyName: params.keyName,
      baseUrl: params.baseUrl,
    });
  }
  const where =
    params.storage === "keychain"
      ? `API key stored in system keyring; settings saved to ${params.path}.`
      : `System keyring unavailable; saved to ${params.path} (mode 0600).`;
  yield* Console.log(
    `Signed in to ${params.workspaceName} (${params.workspaceId}) as "${params.keyName}". ${where}`,
  );
});

const loginWithApiKey = Effect.fn("cli.login.withApiKey")(function* (params: {
  readonly apiKey: string;
  readonly workspaceFlag: Option.Option<string>;
  readonly baseUrl: string;
  readonly path: string;
  readonly json: boolean;
}) {
  const trimmed = Str.trim(params.apiKey);
  if (trimmed.length === 0) return yield* usageError("The API key is empty.");
  const client = yield* connectWithKey(params.baseUrl, trimmed);
  const whoami = yield* client.cliAuth.whoami();
  if (
    Option.isSome(params.workspaceFlag) &&
    Str.trim(params.workspaceFlag.value) !== whoami.workspaceId
  ) {
    return yield* usageError(
      `The API key belongs to workspace ${whoami.workspaceId}, not ${params.workspaceFlag.value}.`,
    );
  }
  const storage = yield* saveCredentials({
    path: params.path,
    apiKey: trimmed,
    workspaceId: whoami.workspaceId,
    baseUrl: params.baseUrl,
  });
  yield* reportLoginSuccess({
    json: params.json,
    path: params.path,
    storage,
    workspaceId: whoami.workspaceId,
    workspaceName: whoami.workspaceName,
    keyName: whoami.keyName,
    baseUrl: params.baseUrl,
  });
});

const MAX_POLL_ATTEMPTS = 600;
const MAX_TRANSIENT_FAILURES = 5;
const MAX_RETRY_WAIT_MS = 60_000;

type PublicClient = Effect.Success<ReturnType<typeof connectPublic>>;

/** Rate limits, 503s and network errors are retried with backoff instead of ending the login. */
const pollOnce = (client: PublicClient, pollToken: string) =>
  client.cliAuth.poll({ payload: { pollToken } }).pipe(
    Effect.map((reply) => ({ _tag: "Reply" as const, reply })),
    Effect.catchTags({
      RateLimited: (error) =>
        Effect.succeed({ _tag: "Retry" as const, error, waitMs: error.retryAfterSeconds * 1000 }),
      Unavailable: (error) => Effect.succeed({ _tag: "Retry" as const, error, waitMs: 0 }),
    }),
    Effect.catchReason("HttpClientError", "TransportError", (error) =>
      Effect.succeed({ _tag: "Retry" as const, error, waitMs: 0 }),
    ),
  );

const loginExpired = () =>
  authFailure("login_expired", "The sign-in link expired. Run `kvitbit login` again.");

const pollUntilDone = Effect.fn("cli.login.pollUntilDone")(function* (
  client: PublicClient,
  pollToken: string,
  pollIntervalMs: number,
) {
  const intervalMs = Math.max(1, Math.min(pollIntervalMs, 10_000));
  let failures = 0;
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
    const step = yield* pollOnce(client, pollToken);
    if (step._tag === "Retry") {
      failures += 1;
      if (failures > MAX_TRANSIENT_FAILURES) return yield* step.error;
      const backoffMs = Math.max(step.waitMs, intervalMs * 2 ** failures);
      yield* Effect.sleep(Duration.millis(Math.min(backoffMs, MAX_RETRY_WAIT_MS)));
      continue;
    }
    failures = 0;
    if (step.reply._tag === "Approved") return step.reply;
    if (step.reply._tag === "Denied") {
      return yield* authFailure("login_denied", "Sign-in was denied in the browser.");
    }
    if (step.reply._tag === "Expired") return yield* loginExpired();
    yield* Effect.sleep(Duration.millis(intervalMs));
  }
  return yield* loginExpired();
});

const loginWithBrowser = Effect.fn("cli.login.withBrowser")(function* (params: {
  readonly deviceName: string;
  readonly noBrowser: boolean;
  readonly baseUrl: string;
  readonly path: string;
  readonly json: boolean;
}) {
  const client = yield* connectPublic(params.baseUrl);
  const started = yield* client.cliAuth.start({ payload: { deviceName: params.deviceName } });
  const authorizeUrl = yield* checkAuthorizeUrl(started.authorizeUrl);
  const writeStatus = params.json ? Console.error : Console.log;
  yield* writeStatus("Open this secret URL in your browser to authorize Kvitbit CLI:");
  yield* writeStatus(`  ${authorizeUrl}`);
  yield* writeStatus("Never share it: anyone who opens it while signed in can approve this CLI.");
  if (!params.noBrowser && process.stdout.isTTY === true) {
    yield* openBrowserBestEffort(authorizeUrl);
  }
  yield* writeStatus("Waiting for approval...");
  const approved = yield* pollUntilDone(client, started.pollToken, started.pollIntervalMs);
  const storage = yield* saveCredentials({
    path: params.path,
    apiKey: approved.apiKey,
    workspaceId: approved.workspaceId,
    baseUrl: params.baseUrl,
  });
  yield* reportLoginSuccess({
    json: params.json,
    path: params.path,
    storage,
    workspaceId: approved.workspaceId,
    workspaceName: approved.workspaceName,
    keyName: approved.keyName,
    baseUrl: params.baseUrl,
  });
});

export const login = Command.make(
  "login",
  {
    name: Flag.String("name").pipe(
      Flag.withDescription("Device label shown on the approval page (default: hostname)"),
      Flag.optional,
    ),
    noBrowser: Flag.Boolean("no-browser").pipe(
      Flag.withDescription("Print the secret sign-in URL without opening a browser"),
      Flag.withDefault(false),
    ),
    apiKeyStdin: Flag.Boolean("api-key-stdin").pipe(
      Flag.withDescription("Non-interactive: read an API key from stdin and auto-detect workspace"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn("cli.login")(function* ({ name, noBrowser, apiKeyStdin }) {
    const flags = yield* root;
    const { json, settings } = yield* session();
    if (apiKeyStdin && Option.isSome(flags.apiKey)) {
      return yield* usageError("Pass --api-key or --api-key-stdin, not both.");
    }
    const baseUrl = Option.getOrElse(settings.baseUrl.value, () => DEFAULT_BASE_URL);
    if (Option.contains(settings.apiKey.source, "env")) {
      yield* Console.error("Warning: KVITBIT_API_KEY is set and overrides the key saved by login.");
    }
    if (apiKeyStdin || Option.isSome(flags.apiKey)) {
      const apiKey = apiKeyStdin ? yield* readStdinKey() : Option.getOrElse(flags.apiKey, () => "");
      return yield* loginWithApiKey({
        apiKey,
        workspaceFlag: flags.workspace,
        baseUrl,
        path: settings.path,
        json,
      });
    }
    const deviceName = Option.getOrElse(name, defaultDeviceName);
    return yield* loginWithBrowser({
      deviceName,
      noBrowser,
      baseUrl,
      path: settings.path,
      json,
    });
  }),
).pipe(
  Command.withDescription(
    "Sign in via a secret browser URL, or non-interactively with --api-key / --api-key-stdin.",
  ),
);

export const logout = Command.make(
  "logout",
  {},
  Effect.fn("cli.logout")(function* () {
    const { json } = yield* root;
    const path = yield* configPath();
    const removed = yield* signOut(path);
    if (json) return yield* printJson({ path, removed });
    yield* Console.log(
      removed
        ? "Signed out. Revoke the key in Workspace Settings → API keys if you no longer need it."
        : `Already signed out (no credentials found at ${path}).`,
    );
  }),
).pipe(
  Command.withDescription(
    "Sign out by removing the API key and workspace from the system keyring and config file.",
  ),
);
