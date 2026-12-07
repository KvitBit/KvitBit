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
import { Keyring } from "../keyring";
import { printJson } from "../output";
import { root } from "../root";
import {
  configPath,
  DEFAULT_BASE_URL,
  readStored,
  removeStored,
  type StoredConfig,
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

const openBrowserBestEffort = Effect.fn("cli.login.openBrowser")(function* (url: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const [cmd, args]: readonly [string, ReadonlyArray<string>] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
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
  const keyring = yield* Keyring;
  const storedInKeyring = yield* keyring.set(params.apiKey);
  const previous = yield* readStored(params.path);
  const { apiKey: _legacyKey, ...rest } = previous;
  const base: StoredConfig =
    params.baseUrl !== DEFAULT_BASE_URL
      ? { ...rest, workspaceId: params.workspaceId, baseUrl: params.baseUrl }
      : { ...rest, workspaceId: params.workspaceId };
  const stored: StoredConfig = storedInKeyring ? base : { ...base, apiKey: params.apiKey };
  yield* writeStored({ file: params.path, stored });
  return storedInKeyring ? ("keychain" as const) : ("config" as const);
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

const pollUntilDone = Effect.fn("cli.login.pollUntilDone")(function* (
  client: Effect.Success<ReturnType<typeof connectPublic>>,
  pollToken: string,
  pollIntervalMs: number,
) {
  const interval = Duration.millis(Math.max(1, Math.min(pollIntervalMs, 10_000)));
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
    const reply = yield* client.cliAuth.poll({ payload: { pollToken } });
    if (reply._tag === "Approved") return reply;
    if (reply._tag === "Denied") {
      return yield* authFailure("login_denied", "Sign-in was denied in the browser.");
    }
    if (reply._tag === "Expired") {
      return yield* authFailure(
        "login_expired",
        "The sign-in link expired. Run `kvitbit login` again.",
      );
    }
    yield* Effect.sleep(interval);
  }
  return yield* authFailure(
    "login_expired",
    "The sign-in link expired. Run `kvitbit login` again.",
  );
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
  const writeStatus = params.json ? Console.error : Console.log;
  yield* writeStatus("Open this secret URL in your browser to authorize Kvitbit CLI:");
  yield* writeStatus(`  ${started.authorizeUrl}`);
  if (!params.noBrowser && process.stdout.isTTY === true) {
    yield* openBrowserBestEffort(started.authorizeUrl);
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
    const keyring = yield* Keyring;
    const path = yield* configPath();
    const removedKeyring = yield* keyring.remove;
    const removedFile = yield* removeStored(path);
    const removed = removedKeyring || removedFile;
    if (json) return yield* printJson({ path, removed });
    yield* Console.log(
      removed
        ? "Signed out. Revoke the key in Workspace Settings → API keys if you no longer need it."
        : `Already signed out (no credentials found at ${path}).`,
    );
  }),
).pipe(
  Command.withDescription(
    "Sign out by removing credentials from the system keyring and config file.",
  ),
);
