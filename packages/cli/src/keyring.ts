/**
 * Platform secrets storage for the CLI API key with zero native dependencies:
 * - macOS: Keychain via `/usr/bin/security` (stdin interactive mode so secrets stay out of argv)
 * - Linux: Secret Service (GNOME Keyring / KWallet) via `secret-tool` (reads secret from stdin)
 * - Windows: Credential Manager via PowerShell `advapi32.dll` (reads secret from stdin)
 * Falls back cleanly when unavailable (e.g. headless containers or SSH without a keyring daemon).
 */
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { CliHost } from "./host";

export const KEYRING_SERVICE = "com.kvitbit.cli";

const KEYRING_TIMEOUT = Duration.seconds(5);
const encoder = new TextEncoder();

/**
 * Accounts and secrets reach `security -i` inside double quotes and PowerShell inside single
 * quotes, so anything outside this set (quotes, backslashes, whitespace, newlines) is refused.
 */
const SAFE_VALUE = /^[A-Za-z0-9_.~+/=:#@[\]-]+$/;
const isSafeKeyringValue = (value: string): boolean => SAFE_VALUE.test(value);

export interface KeyringService {
  readonly get: (account: string) => Effect.Effect<Option.Option<string>>;
  readonly set: (account: string, secret: string) => Effect.Effect<boolean>;
  readonly remove: (account: string) => Effect.Effect<boolean>;
}

export class Keyring extends Context.Service<Keyring, KeyringService>()("@kvitbit/cli/keyring") {}

interface CommandResult {
  readonly ok: boolean;
  readonly stdout: string;
}

const runTool = Effect.fn("cli.keyring.runTool")(function* (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  cmd: string,
  args: ReadonlyArray<string>,
  stdinText?: string,
) {
  const command = ChildProcess.make(cmd, [...args], {
    stdin: stdinText === undefined ? "ignore" : { stream: Stream.make(encoder.encode(stdinText)) },
    stdout: "pipe",
    stderr: "ignore",
  });
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(command);
      const stdout = yield* handle.stdout.pipe(Stream.decodeText, Stream.mkString);
      const exitCode = yield* handle.exitCode;
      return { ok: exitCode === 0, stdout } satisfies CommandResult;
    }),
  ).pipe(
    Effect.timeoutOption(KEYRING_TIMEOUT),
    Effect.map(Option.getOrElse((): CommandResult => ({ ok: false, stdout: "" }))),
    Effect.orElseSucceed((): CommandResult => ({ ok: false, stdout: "" })),
  );
});

const nonEmpty = (raw: string): Option.Option<string> => {
  const trimmed = Str.trim(raw);
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
};

const guarded = (inner: KeyringService): KeyringService => ({
  get: (account) => (isSafeKeyringValue(account) ? inner.get(account) : Effect.succeedNone),
  set: (account, secret) =>
    isSafeKeyringValue(account) && isSafeKeyringValue(secret)
      ? inner.set(account, secret)
      : Effect.succeed(false),
  remove: (account) =>
    isSafeKeyringValue(account) ? inner.remove(account) : Effect.succeed(false),
});

// `security -i` reads commands from stdin, keeping the secret out of argv.
const darwinAddCommand = (account: string, secret: string): string =>
  `add-generic-password -U -s "${KEYRING_SERVICE}" -a "${account}" -w "${secret}"\n`;

const makeDarwinKeyring = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): KeyringService => ({
  get: (account) =>
    runTool(spawner, "/usr/bin/security", [
      "find-generic-password",
      "-s",
      KEYRING_SERVICE,
      "-a",
      account,
      "-w",
    ]).pipe(Effect.map((res) => (res.ok ? nonEmpty(res.stdout) : Option.none()))),
  set: (account, secret) =>
    runTool(spawner, "/usr/bin/security", ["-i"], darwinAddCommand(account, secret)).pipe(
      Effect.map((res) => res.ok),
    ),
  remove: (account) =>
    runTool(spawner, "/usr/bin/security", [
      "delete-generic-password",
      "-s",
      KEYRING_SERVICE,
      "-a",
      account,
    ]).pipe(Effect.map((res) => res.ok)),
});

const makeLinuxKeyring = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): KeyringService => ({
  get: (account) =>
    runTool(spawner, "secret-tool", [
      "lookup",
      "service",
      KEYRING_SERVICE,
      "account",
      account,
    ]).pipe(Effect.map((res) => (res.ok ? nonEmpty(res.stdout) : Option.none()))),
  set: (account, secret) =>
    runTool(
      spawner,
      "secret-tool",
      ["store", "--label", "Kvitbit CLI", "service", KEYRING_SERVICE, "account", account],
      secret,
    ).pipe(Effect.map((res) => res.ok)),
  remove: (account) =>
    runTool(spawner, "secret-tool", ["clear", "service", KEYRING_SERVICE, "account", account]).pipe(
      Effect.map((res) => res.ok),
    ),
});

const WIN_CRED_HELPER = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class KvitbitCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public long LastWritten; public uint CredentialBlobSize; public IntPtr CredentialBlob;
    public uint Persist; public uint AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWrite(ref CREDENTIAL cred, uint flags);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern void CredFree(IntPtr cred);
  public static string Read(string target) {
    IntPtr ptr; if (!CredRead(target, 1, 0, out ptr)) return null;
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
      if (c.CredentialBlob == IntPtr.Zero || c.CredentialBlobSize == 0) return null;
      return Marshal.PtrToStringUni(c.CredentialBlob, (int)c.CredentialBlobSize / 2);
    } finally { CredFree(ptr); }
  }
  public static bool Write(string target, string user, string secret) {
    var bytes = Encoding.Unicode.GetBytes(secret);
    var ptr = Marshal.AllocCoTaskMem(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, ptr, bytes.Length);
      var c = new CREDENTIAL { Type = 1, TargetName = target, UserName = user, CredentialBlobSize = (uint)bytes.Length, CredentialBlob = ptr, Persist = 2 };
      return CredWrite(ref c, 0);
    } finally { Marshal.FreeCoTaskMem(ptr); }
  }
  public static bool Delete(string target) { return CredDelete(target, 1, 0); }
}
"@
`;

// -EncodedCommand (base64 UTF-16LE) avoids Windows argv quoting rules mangling the script.
const runPowerShell = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  script: string,
  stdinText?: string,
) =>
  runTool(
    spawner,
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(`${WIN_CRED_HELPER}\n${script}`, "utf16le").toString("base64"),
    ],
    stdinText,
  );

const winTarget = (account: string): string => `'${KEYRING_SERVICE}:${account}'`;

const makeWindowsKeyring = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): KeyringService => ({
  get: (account) =>
    runPowerShell(
      spawner,
      `$v = [KvitbitCred]::Read(${winTarget(account)}); if ($null -eq $v) { exit 1 }; [Console]::Out.Write($v)`,
    ).pipe(Effect.map((res) => (res.ok ? nonEmpty(res.stdout) : Option.none()))),
  set: (account, secret) =>
    runPowerShell(
      spawner,
      `$s = [Console]::In.ReadToEnd(); if (-not [KvitbitCred]::Write(${winTarget(account)}, '${account}', $s)) { exit 1 }`,
      secret,
    ).pipe(Effect.map((res) => res.ok)),
  remove: (account) =>
    runPowerShell(
      spawner,
      `if (-not [KvitbitCred]::Delete(${winTarget(account)})) { exit 1 }`,
    ).pipe(Effect.map((res) => res.ok)),
});

const unavailableKeyring: KeyringService = {
  get: () => Effect.succeedNone,
  set: () => Effect.succeed(false),
  remove: () => Effect.succeed(false),
};

export const KeyringUnavailable: Layer.Layer<Keyring> = Layer.succeed(
  Keyring,
  Keyring.of(unavailableKeyring),
);

/** Test double keyed by account. */
export const KeyringMemory = (store: Map<string, string>): Layer.Layer<Keyring> =>
  Layer.succeed(
    Keyring,
    Keyring.of(
      guarded({
        get: (account) => Effect.sync(() => Option.fromUndefinedOr(store.get(account))),
        set: Effect.fn("Keyring.set")(function* (account: string, secret: string) {
          store.set(account, secret);
          return yield* Effect.succeed(true);
        }),
        remove: (account) => Effect.sync(() => store.delete(account)),
      }),
    ),
  );

const disabledByEnv = Config.String("KVITBIT_NO_KEYRING").pipe(
  Config.option,
  Config.map((v) => Option.isSome(v) && Str.trim(v.value) !== "" && Str.trim(v.value) !== "0"),
);

const platformKeyring = (
  platform: string,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): KeyringService => {
  if (platform === "darwin") return guarded(makeDarwinKeyring(spawner));
  if (platform === "linux") return guarded(makeLinuxKeyring(spawner));
  if (platform === "win32") return guarded(makeWindowsKeyring(spawner));
  return unavailableKeyring;
};

export const KeyringLive: Layer.Layer<
  Keyring,
  never,
  ChildProcessSpawner.ChildProcessSpawner | CliHost
> = Layer.effect(
  Keyring,
  Effect.gen(function* () {
    const disabled = yield* disabledByEnv.pipe(Effect.orElseSucceed(() => false));
    if (disabled) return Keyring.of(unavailableKeyring);
    const host = yield* CliHost;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    return Keyring.of(platformKeyring(host.platform, spawner));
  }),
);

/**
 * Writes the key and reads it back. On any failure the entry is removed, so a stale key never
 * outlives a login that fell back to the config file. `account` must belong to this login alone:
 * on a shared account the removal deletes the entry a concurrent login's pointer names.
 */
export const storeInKeyring = Effect.fn("cli.keyring.store")(function* (
  account: string,
  secret: string,
) {
  const keyring = yield* Keyring;
  const written = yield* keyring.set(account, secret);
  const readBack = written ? yield* keyring.get(account) : Option.none<string>();
  if (Option.contains(readBack, secret)) return true;
  yield* keyring.remove(account);
  return false;
});
