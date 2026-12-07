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

export const KEYRING_SERVICE = "com.kvitbit.cli";
export const KEYRING_ACCOUNT = "api-key";

const KEYRING_TIMEOUT = Duration.seconds(5);
const encoder = new TextEncoder();

export interface KeyringShape {
  readonly get: Effect.Effect<Option.Option<string>>;
  readonly set: (secret: string) => Effect.Effect<boolean>;
  readonly remove: Effect.Effect<boolean>;
}

export class Keyring extends Context.Service<Keyring, KeyringShape>()("@kvitbit/cli/keyring") {}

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

const escapeSecurityArg = (value: string): string =>
  Str.replace(/"/g, '\\"')(Str.replace(/\\/g, "\\\\")(value));

// `security -i` reads commands from stdin, keeping the secret out of argv.
const darwinAddCommand = (secret: string): string =>
  `add-generic-password -U -s "${KEYRING_SERVICE}" -a "${KEYRING_ACCOUNT}" -w "${escapeSecurityArg(secret)}"\n`;

const makeDarwinKeyring = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): KeyringShape => ({
  get: runTool(spawner, "/usr/bin/security", [
    "find-generic-password",
    "-s",
    KEYRING_SERVICE,
    "-a",
    KEYRING_ACCOUNT,
    "-w",
  ]).pipe(Effect.map((res) => (res.ok ? nonEmpty(res.stdout) : Option.none()))),
  set: (secret) =>
    runTool(spawner, "/usr/bin/security", ["-i"], darwinAddCommand(secret)).pipe(
      Effect.map((res) => res.ok),
    ),
  remove: runTool(spawner, "/usr/bin/security", [
    "delete-generic-password",
    "-s",
    KEYRING_SERVICE,
    "-a",
    KEYRING_ACCOUNT,
  ]).pipe(Effect.map((res) => res.ok)),
});

const makeLinuxKeyring = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): KeyringShape => ({
  get: runTool(spawner, "secret-tool", [
    "lookup",
    "service",
    KEYRING_SERVICE,
    "account",
    KEYRING_ACCOUNT,
  ]).pipe(Effect.map((res) => (res.ok ? nonEmpty(res.stdout) : Option.none()))),
  set: (secret) =>
    runTool(
      spawner,
      "secret-tool",
      ["store", "--label", "Kvitbit CLI", "service", KEYRING_SERVICE, "account", KEYRING_ACCOUNT],
      secret,
    ).pipe(Effect.map((res) => res.ok)),
  remove: runTool(spawner, "secret-tool", [
    "clear",
    "service",
    KEYRING_SERVICE,
    "account",
    KEYRING_ACCOUNT,
  ]).pipe(Effect.map((res) => res.ok)),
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

const WIN_TARGET = `${KEYRING_SERVICE}:${KEYRING_ACCOUNT}`;

const makeWindowsKeyring = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): KeyringShape => ({
  get: runTool(spawner, "powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `${WIN_CRED_HELPER}; $v = [KvitbitCred]::Read("${WIN_TARGET}"); if ($null -eq $v) { exit 1 }; [Console]::Out.Write($v)`,
  ]).pipe(Effect.map((res) => (res.ok ? nonEmpty(res.stdout) : Option.none()))),
  set: (secret) =>
    runTool(
      spawner,
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `${WIN_CRED_HELPER}; $s = [Console]::In.ReadToEnd(); if (-not [KvitbitCred]::Write("${WIN_TARGET}", "${KEYRING_ACCOUNT}", $s)) { exit 1 }`,
      ],
      secret,
    ).pipe(Effect.map((res) => res.ok)),
  remove: runTool(spawner, "powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `${WIN_CRED_HELPER}; if (-not [KvitbitCred]::Delete("${WIN_TARGET}")) { exit 1 }`,
  ]).pipe(Effect.map((res) => res.ok)),
});

const unavailableKeyring: KeyringShape = {
  get: Effect.succeedNone,
  set: () => Effect.succeed(false),
  remove: Effect.succeed(false),
};

export const KeyringUnavailable: Layer.Layer<Keyring> = Layer.succeed(
  Keyring,
  Keyring.of(unavailableKeyring),
);

export const KeyringMemory = (store: Map<string, string>): Layer.Layer<Keyring> =>
  Layer.succeed(
    Keyring,
    Keyring.of({
      get: Effect.sync(() => Option.fromUndefinedOr(store.get(KEYRING_ACCOUNT))),
      set: Effect.fn("Keyring.set")(function* (secret: string) {
        store.set(KEYRING_ACCOUNT, secret);
        return yield* Effect.succeed(true);
      }),
      remove: Effect.sync(() => store.delete(KEYRING_ACCOUNT)),
    }),
  );

const disabledByEnv = Config.String("KVITBIT_NO_KEYRING").pipe(
  Config.option,
  Config.map((v) => Option.isSome(v) && Str.trim(v.value) !== "" && Str.trim(v.value) !== "0"),
);

export const KeyringLive: Layer.Layer<Keyring, never, ChildProcessSpawner.ChildProcessSpawner> =
  Layer.effect(
    Keyring,
    Effect.gen(function* () {
      const disabled = yield* disabledByEnv.pipe(Effect.orElseSucceed(() => false));
      if (disabled) {
        return Keyring.of(unavailableKeyring);
      }
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      if (process.platform === "darwin") return Keyring.of(makeDarwinKeyring(spawner));
      if (process.platform === "linux") return Keyring.of(makeLinuxKeyring(spawner));
      if (process.platform === "win32") return Keyring.of(makeWindowsKeyring(spawner));
      return Keyring.of(unavailableKeyring);
    }),
  );
