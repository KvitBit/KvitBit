/**
 * Exercises KeyringLive across macOS, Linux, Windows and unsupported platforms by injecting a
 * fake CliHost and fake ChildProcessSpawner, without exporting internal platform factories.
 */
import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Predicate from "effect/Predicate";
import type * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { CliHost } from "../src/host";
import { KEYRING_SERVICE, Keyring, KeyringLive } from "../src/keyring";

interface RecordedSpawn {
  readonly cmd: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin: string | undefined;
}

interface ScriptedExit {
  readonly exitCode?: number;
  readonly stdout?: string;
  readonly failSpawn?: boolean;
}

const encoder = new TextEncoder();

const decodeWord = (word: ChildProcess.StandardCommand["args"][number]): string =>
  Predicate.isString(word) ? word : Redacted.value(word);

const readStdinConfig = (
  stdin: ChildProcess.CommandOptions["stdin"],
): Effect.Effect<string | undefined, PlatformError.PlatformError> => {
  if (stdin === undefined || Predicate.isString(stdin) || Predicate.isNumber(stdin)) {
    return Effect.undefined;
  }
  const source = "stream" in stdin ? stdin.stream : stdin;
  if (Predicate.isString(source) || Predicate.isNumber(source)) {
    return Effect.undefined;
  }
  return source.pipe(Stream.decodeText, Stream.mkString);
};

const fakeHandle = (reply: ScriptedExit): ChildProcessSpawner.ChildProcessHandle => {
  const code = ChildProcessSpawner.ExitCode(reply.exitCode ?? 0);
  const stdout =
    reply.stdout === undefined ? Stream.empty : Stream.make(encoder.encode(reply.stdout));
  const reref: ChildProcessSpawner.Reref = Effect.void;
  return ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(1),
    exitCode: Effect.succeed(code),
    exitStatus: Effect.succeed({ _tag: "Exited", code }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    stdin: Sink.drain,
    stdout,
    stderr: Stream.empty,
    all: stdout,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
    unref: Effect.succeed(reref),
  });
};

const makeSpawner = (
  replies: ReadonlyArray<ScriptedExit>,
  recorded: Array<RecordedSpawn>,
): ChildProcessSpawner.ChildProcessSpawner["Service"] => {
  const queue = [...replies];
  return ChildProcessSpawner.make(
    Effect.fn("test.keyring.spawn")(function* (command: ChildProcess.Command) {
      if (command._tag !== "StandardCommand") {
        return yield* Effect.die("expected StandardCommand");
      }
      const stdin = yield* readStdinConfig(command.options.stdin);
      recorded.push({
        cmd: command.command,
        args: Arr.map(command.args, decodeWord),
        stdin,
      });
      const reply = queue.shift() ?? {};
      if (reply.failSpawn === true) {
        return yield* PlatformError.systemError({
          _tag: "NotFound",
          module: "ChildProcess",
          method: "spawn",
          description: "command not found",
        });
      }
      return fakeHandle(reply);
    }),
  );
};

const runWithPlatform = <A>(params: {
  readonly platform: string;
  readonly replies?: ReadonlyArray<ScriptedExit>;
  readonly env?: Readonly<Record<string, string>>;
  readonly use: (keyring: Keyring["Service"]) => Effect.Effect<A>;
}) => {
  const recorded: Array<RecordedSpawn> = [];
  const hostLayer = Layer.succeed(
    CliHost,
    CliHost.of({
      platform: params.platform,
      hostname: Effect.succeed("test-host"),
      homedir: Effect.succeedSome("/home/test"),
    }),
  );
  const spawnerLayer = Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    makeSpawner(params.replies ?? [], recorded),
  );
  const keyringLayer = KeyringLive.pipe(
    Layer.provide(hostLayer),
    Layer.provide(spawnerLayer),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: params.env ?? {} }))),
  );
  return Effect.runPromise(
    Effect.gen(function* () {
      const keyring = yield* Keyring;
      const result = yield* params.use(keyring);
      return { result, spawns: recorded };
    }).pipe(Effect.provide(keyringLayer)),
  );
};

const ACCOUNT = "api-key@https://kvitbit.com#deadbeef#uuid-1";
const SECRET = "kvb_live_secret_1234";

describe("KeyringLive OS adapters", () => {
  test("darwin delegates to /usr/bin/security and passes secrets only via stdin", async () => {
    const { result, spawns } = await runWithPlatform({
      platform: "darwin",
      replies: [
        { exitCode: 0 },
        { exitCode: 0, stdout: `${SECRET}\n` },
        { exitCode: 0, stdout: "   \n" },
        { exitCode: 44 },
        { exitCode: 0 },
      ],
      use: (keyring) =>
        Effect.gen(function* () {
          const setOk = yield* keyring.set(ACCOUNT, SECRET);
          const got = yield* keyring.get(ACCOUNT);
          const blank = yield* keyring.get(ACCOUNT);
          const missing = yield* keyring.get(ACCOUNT);
          const removed = yield* keyring.remove(ACCOUNT);
          return { setOk, got, blank, missing, removed };
        }),
    });

    expect(result).toEqual({
      setOk: true,
      got: Option.some(SECRET),
      blank: Option.none(),
      missing: Option.none(),
      removed: true,
    });
    expect(spawns[0]).toEqual({
      cmd: "/usr/bin/security",
      args: ["-i"],
      stdin: `add-generic-password -U -s "${KEYRING_SERVICE}" -a "${ACCOUNT}" -w "${SECRET}"\n`,
    });
    expect(spawns[1]).toEqual({
      cmd: "/usr/bin/security",
      args: ["find-generic-password", "-s", KEYRING_SERVICE, "-a", ACCOUNT, "-w"],
      stdin: undefined,
    });
    expect(spawns[4]).toEqual({
      cmd: "/usr/bin/security",
      args: ["delete-generic-password", "-s", KEYRING_SERVICE, "-a", ACCOUNT],
      stdin: undefined,
    });
  });

  test("linux delegates to secret-tool and passes secrets only via stdin", async () => {
    const { result, spawns } = await runWithPlatform({
      platform: "linux",
      replies: [{ exitCode: 0 }, { exitCode: 0, stdout: `${SECRET}\n` }, { exitCode: 0 }],
      use: (keyring) =>
        Effect.gen(function* () {
          const setOk = yield* keyring.set(ACCOUNT, SECRET);
          const got = yield* keyring.get(ACCOUNT);
          const removed = yield* keyring.remove(ACCOUNT);
          return { setOk, got, removed };
        }),
    });

    expect(result).toEqual({ setOk: true, got: Option.some(SECRET), removed: true });
    expect(spawns[0]).toEqual({
      cmd: "secret-tool",
      args: ["store", "--label", "Kvitbit CLI", "service", KEYRING_SERVICE, "account", ACCOUNT],
      stdin: SECRET,
    });
    expect(spawns[0]?.args).not.toContain(SECRET);
    expect(spawns[1]).toEqual({
      cmd: "secret-tool",
      args: ["lookup", "service", KEYRING_SERVICE, "account", ACCOUNT],
      stdin: undefined,
    });
    expect(spawns[2]).toEqual({
      cmd: "secret-tool",
      args: ["clear", "service", KEYRING_SERVICE, "account", ACCOUNT],
      stdin: undefined,
    });
  });

  test("win32 runs encoded PowerShell scripts and passes secrets only via stdin", async () => {
    const { result, spawns } = await runWithPlatform({
      platform: "win32",
      replies: [{ exitCode: 0 }, { exitCode: 0, stdout: SECRET }, { exitCode: 0 }],
      use: (keyring) =>
        Effect.gen(function* () {
          const setOk = yield* keyring.set(ACCOUNT, SECRET);
          const got = yield* keyring.get(ACCOUNT);
          const removed = yield* keyring.remove(ACCOUNT);
          return { setOk, got, removed };
        }),
    });

    expect(result).toEqual({ setOk: true, got: Option.some(SECRET), removed: true });
    const target = `'${KEYRING_SERVICE}:${ACCOUNT}'`;
    const decodeScript = (spawn: RecordedSpawn | undefined) => {
      expect(spawn?.cmd).toBe("powershell.exe");
      expect(spawn?.args.slice(0, 3)).toEqual(["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
      return Buffer.from(spawn?.args[3] ?? "", "base64").toString("utf16le");
    };

    const setScript = decodeScript(spawns[0]);
    expect(setScript).toContain(`[KvitbitCred]::Write(${target}, '${ACCOUNT}', $s)`);
    expect(setScript).not.toContain(SECRET);
    expect(spawns[0]?.stdin).toBe(SECRET);

    const getScript = decodeScript(spawns[1]);
    expect(getScript).toContain(`[KvitbitCred]::Read(${target})`);
    expect(spawns[1]?.stdin).toBeUndefined();

    const removeScript = decodeScript(spawns[2]);
    expect(removeScript).toContain(`[KvitbitCred]::Delete(${target})`);
    expect(spawns[2]?.stdin).toBeUndefined();
  });

  test("unsupported platforms return unavailable without spawning", async () => {
    const { result, spawns } = await runWithPlatform({
      platform: "freebsd",
      use: (keyring) =>
        Effect.gen(function* () {
          const setOk = yield* keyring.set(ACCOUNT, SECRET);
          const got = yield* keyring.get(ACCOUNT);
          const removed = yield* keyring.remove(ACCOUNT);
          return { setOk, got, removed };
        }),
    });

    expect(result).toEqual({ setOk: false, got: Option.none(), removed: false });
    expect(spawns).toHaveLength(0);
  });

  test("KVITBIT_NO_KEYRING disables keyring without spawning, while 0 keeps it enabled", async () => {
    const disabled = await runWithPlatform({
      platform: "linux",
      env: { KVITBIT_NO_KEYRING: "1" },
      use: (keyring) => keyring.set(ACCOUNT, SECRET),
    });
    expect(disabled.result).toBe(false);
    expect(disabled.spawns).toHaveLength(0);

    const enabled = await runWithPlatform({
      platform: "linux",
      env: { KVITBIT_NO_KEYRING: "0" },
      replies: [{ exitCode: 0 }],
      use: (keyring) => keyring.set(ACCOUNT, SECRET),
    });
    expect(enabled.result).toBe(true);
    expect(enabled.spawns).toHaveLength(1);
  });

  test("refuses unsafe accounts or secrets before spawning and recovers from spawn errors", async () => {
    const unsafe = await runWithPlatform({
      platform: "darwin",
      use: (keyring) =>
        Effect.gen(function* () {
          const badSecret = yield* keyring.set(ACCOUNT, 'bad "secret"');
          const badAccount = yield* keyring.get("bad account");
          const badRemove = yield* keyring.remove("bad\naccount");
          return { badSecret, badAccount, badRemove };
        }),
    });
    expect(unsafe.result).toEqual({
      badSecret: false,
      badAccount: Option.none(),
      badRemove: false,
    });
    expect(unsafe.spawns).toHaveLength(0);

    const failed = await runWithPlatform({
      platform: "linux",
      replies: [{ failSpawn: true }, { failSpawn: true }, { failSpawn: true }],
      use: (keyring) =>
        Effect.gen(function* () {
          const setOk = yield* keyring.set(ACCOUNT, SECRET);
          const got = yield* keyring.get(ACCOUNT);
          const removed = yield* keyring.remove(ACCOUNT);
          return { setOk, got, removed };
        }),
    });
    expect(failed.result).toEqual({ setOk: false, got: Option.none(), removed: false });
    expect(failed.spawns).toHaveLength(3);
  });
});
