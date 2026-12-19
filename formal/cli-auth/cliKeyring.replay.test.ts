/**
 * Replays CliKeyring.tla traces on the real CLI save path: readStored, persistApiKey
 * (storeInKeyring over the Keyring service) and writeStored against a temp config file. The
 * steps of saveCredentials (commands/login.ts) are repeated here because it is not exported.
 *
 * Each login gets a Keyring that wraps one shared in-memory store and waits for the driver
 * before every call, and the driver also releases each readStored and writeStored. So each test
 * runs one model interleaving step by step: Begin (read), Drop (remove), Write (set),
 * Check (get, then remove on fallback), Save (write). Assertions are the model's invariants
 * PointerResolves and FallbackLeavesNoEntry on the real file and store.
 */

import { describe, expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import { Keyring, type KeyringService } from "../../packages/cli/src/keyring";
import {
  dropPreviousEntry,
  keyringAccountOf,
  persistApiKey,
  readStored,
  type StoredConfig,
  writeStored,
} from "../../packages/cli/src/settings";
import { WorkspaceId } from "../../packages/domain/src/ids";

const BASE_URL = "https://kvitbit.com";
type Op = "read" | "remove" | "set" | "get" | "write";
/** The model's Write outcomes: the key is stored and read back, stored but not read back, or not stored. */
type Outcome = "ok" | "readfail" | "setfail";
type LoginId = 1 | 2;

/** A config write that fails (for example a full disk), typed like the real one. */
const failedWrite: ReturnType<typeof writeStored> = Effect.die("config write failed");

const keyOf = (login: LoginId) => `kvb_key_${login}`;
const workspaceOf = (login: LoginId): WorkspaceId =>
  WorkspaceId.make(`0192f0c4-1b2c-7d3e-8f40-00000000000${login}`);

const makeWorld = Effect.fn("replay.makeWorld")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const dir = yield* fs.makeTempDirectoryScoped();
  const file = path.join(dir, "config.json");
  const store = new Map<string, string>();
  const done = yield* Queue.unbounded<{ readonly login: LoginId; readonly op: Op }>();
  const turns = new Map<LoginId, Queue.Queue<void>>([
    [1, yield* Queue.unbounded<void>()],
    [2, yield* Queue.unbounded<void>()],
  ]);
  const turnOf = (login: LoginId) => {
    const turn = turns.get(login);
    if (turn === undefined) throw new Error(`no turn queue for login ${login}`);
    return turn;
  };

  const gated = <A, E, R>(login: LoginId, op: Op, effect: Effect.Effect<A, E, R>) =>
    Queue.take(turnOf(login)).pipe(
      Effect.andThen(effect),
      Effect.onExit(() => Queue.offer(done, { login, op })),
    );

  const keyringFor = (login: LoginId, outcome: Outcome): KeyringService => ({
    get: (account) =>
      gated(
        login,
        "get",
        Effect.sync(() =>
          outcome === "readfail" ? Option.none() : Option.fromUndefinedOr(store.get(account)),
        ),
      ),
    set: (account, secret) =>
      gated(
        login,
        "set",
        Effect.sync(() => {
          if (outcome === "setfail") return false;
          store.set(account, secret);
          return true;
        }),
      ),
    remove: (account) =>
      gated(
        login,
        "remove",
        Effect.sync(() => store.delete(account)),
      ),
  });

  /** saveCredentials (commands/login.ts) for the default base URL, with gated file steps. */
  const saveAs = (id: LoginId, outcome: Outcome = "ok", writeFails = false) =>
    Effect.gen(function* () {
      const { baseUrl: _baseUrl, ...previous } = yield* gated(id, "read", readStored(file));
      const saved = yield* persistApiKey({
        file,
        previous,
        apiKey: keyOf(id),
        workspaceId: workspaceOf(id),
        baseUrl: BASE_URL,
      });
      const stored: StoredConfig = saved.stored;
      const write = writeFails ? failedWrite : writeStored({ file, stored });
      yield* gated(id, "write", write);
      yield* dropPreviousEntry(previous, stored);
      return saved.storage;
    }).pipe(Effect.provide(Layer.succeed(Keyring, Keyring.of(keyringFor(id, outcome)))));

  /** Releases one gated call of `id` and checks that it was `op`. */
  const step = Effect.fn("replay.step")(function* (id: LoginId, op: Op) {
    yield* Queue.offer(turnOf(id), undefined);
    const event = yield* Queue.take(done);
    if (event.login !== id || event.op !== op) {
      return yield* Effect.die(new Error(`expected ${id}:${op}, got ${event.login}:${event.op}`));
    }
  });

  const steps = Effect.fn("replay.steps")(function* (trace: ReadonlyArray<readonly [LoginId, Op]>) {
    for (const [id, op] of trace) yield* step(id, op);
  });

  const config = readStored(file);
  return { file, store, saveAs, steps, config };
});

type World = Effect.Success<ReturnType<typeof makeWorld>>;

const run = <A, E>(
  body: (world: World) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.runPromise(
    makeWorld().pipe(Effect.flatMap(body), Effect.scoped, Effect.provide(BunServices.layer)),
  );

/** PointerResolves: the entry the config points to, and the key of the login that wrote it. */
const pointed = (world: World, stored: StoredConfig) => {
  const account = keyringAccountOf(stored);
  return {
    entry: account === undefined ? undefined : world.store.get(account),
    key: keyOf(stored.credential?.workspaceId === workspaceOf(1) ? 1 : 2),
  };
};

describe("CliKeyring replay", () => {
  test("K1 one login: Begin Write Check Save stores a pointer that resolves", () =>
    run((world) =>
      Effect.gen(function* () {
        const l1 = yield* Effect.forkChild(world.saveAs(1));
        yield* world.steps([
          [1, "read"],
          [1, "set"],
          [1, "get"],
          [1, "write"],
        ]);
        const l1Storage = yield* Fiber.join(l1);
        expect(l1Storage).toBe("keychain");
        const stored = yield* world.config;
        expect(stored.credential?._tag).toBe("Keychain");
        const resolved = pointed(world, stored);
        expect(resolved.entry).toBe(resolved.key);
        expect(world.store.size).toBe(1);
      }),
    ));

  test("K2 relogin: Drop after Save removes the previous login's entry and the new pointer resolves", () =>
    run((world) =>
      Effect.gen(function* () {
        const l1 = yield* Effect.forkChild(world.saveAs(1));
        yield* world.steps([
          [1, "read"],
          [1, "set"],
          [1, "get"],
          [1, "write"],
        ]);
        yield* Fiber.join(l1);
        const first = yield* world.config;
        const l2 = yield* Effect.forkChild(world.saveAs(2));
        yield* world.steps([
          [2, "read"],
          [2, "set"],
          [2, "get"],
          [2, "write"],
          [2, "remove"],
        ]);
        const l2Storage = yield* Fiber.join(l2);
        expect(l2Storage).toBe("keychain");
        const second = yield* world.config;
        expect(keyringAccountOf(second)).not.toBe(keyringAccountOf(first));
        const resolved = pointed(world, second);
        expect(resolved.entry).toBe(resolved.key);
        expect(world.store.size).toBe(1);
      }),
    ));

  for (const outcome of ["setfail", "readfail"] as const) {
    test(`K3 ${outcome}: Check falls back to the config file and leaves no entry (FallbackLeavesNoEntry)`, () =>
      run((world) =>
        Effect.gen(function* () {
          const l1 = yield* Effect.forkChild(world.saveAs(1, outcome));
          // A failed set skips the readback (storeInKeyring).
          const check: ReadonlyArray<readonly [LoginId, Op]> =
            outcome === "setfail" ? [] : [[1, "get"]];
          yield* world.steps([[1, "read"], [1, "set"], ...check, [1, "remove"], [1, "write"]]);
          const l1Storage = yield* Fiber.join(l1);
          expect(l1Storage).toBe("config");
          const stored = yield* world.config;
          expect(stored).toEqual({
            credential: { _tag: "Config", apiKey: keyOf(1), workspaceId: workspaceOf(1) },
          });
          expect([...world.store.values()]).not.toContain(keyOf(1));
        }),
      ));
  }

  test("K4 the shared_account counterexample: overlapping logins whose readbacks cross keep a resolving pointer", () =>
    run((world) =>
      Effect.gen(function* () {
        const l1 = yield* Effect.forkChild(world.saveAs(1));
        const l2 = yield* Effect.forkChild(world.saveAs(2));
        yield* world.steps([
          [1, "read"],
          [2, "read"],
          [1, "set"],
          [2, "set"],
          [2, "get"],
          [1, "get"],
          [1, "write"],
          [2, "write"],
        ]);
        // On one shared account L1 would read L2's key, fall back and remove L2's entry.
        const l1Storage = yield* Fiber.join(l1);
        expect(l1Storage).toBe("keychain");
        const l2Storage = yield* Fiber.join(l2);
        expect(l2Storage).toBe("keychain");
        const stored = yield* world.config;
        expect(stored.credential?.workspaceId).toBe(workspaceOf(2));
        const resolved = pointed(world, stored);
        expect(resolved.entry).toBe(resolved.key);
      }),
    ));

  test("K5 a failed login overlapping a good one never removes the good login's entry", () =>
    run((world) =>
      Effect.gen(function* () {
        const l1 = yield* Effect.forkChild(world.saveAs(1, "readfail"));
        const l2 = yield* Effect.forkChild(world.saveAs(2));
        yield* world.steps([
          [1, "read"],
          [2, "read"],
          [2, "set"],
          [1, "set"],
          [2, "get"],
          [1, "get"],
          [1, "remove"],
          [1, "write"],
          [2, "write"],
        ]);
        const l1Storage = yield* Fiber.join(l1);
        expect(l1Storage).toBe("config");
        const l2Storage = yield* Fiber.join(l2);
        expect(l2Storage).toBe("keychain");
        const stored = yield* world.config;
        const resolved = pointed(world, stored);
        expect(resolved.entry).toBe(resolved.key);
        expect([...world.store.values()]).toEqual([keyOf(2)]);
      }),
    ));

  test("K6 Begin before the other login's Save: the later Save wins and its pointer resolves", () =>
    run((world) =>
      Effect.gen(function* () {
        const l1 = yield* Effect.forkChild(world.saveAs(1));
        const l2 = yield* Effect.forkChild(world.saveAs(2));
        yield* world.steps([
          [2, "read"],
          [1, "read"],
          [1, "set"],
          [1, "get"],
          [1, "write"],
          [2, "set"],
          [2, "get"],
          [2, "write"],
        ]);
        yield* Fiber.join(l1);
        yield* Fiber.join(l2);
        const stored = yield* world.config;
        const resolved = pointed(world, stored);
        expect(resolved.entry).toBe(resolved.key);
        // Known limit (not an invariant): L2 never saw L1's pointer, so L1's entry stays behind.
        expect(world.store.size).toBe(2);
      }),
    ));

  test("K7 a failed config write keeps the previous login's entry and pointer", () =>
    run((world) =>
      Effect.gen(function* () {
        const l1 = yield* Effect.forkChild(world.saveAs(1));
        yield* world.steps([
          [1, "read"],
          [1, "set"],
          [1, "get"],
          [1, "write"],
        ]);
        yield* Fiber.join(l1);
        const l2 = yield* Effect.forkChild(world.saveAs(2, "ok", true));
        yield* world.steps([
          [2, "read"],
          [2, "set"],
          [2, "get"],
          [2, "write"],
        ]);
        const l2Exit = yield* Fiber.await(l2);
        expect(Exit.isFailure(l2Exit)).toBe(true);
        const stored = yield* world.config;
        expect(stored.credential?.workspaceId).toBe(workspaceOf(1));
        const resolved = pointed(world, stored);
        expect(resolved.entry).toBe(resolved.key);
        // Known limit: the failed login's own entry stays behind.
        expect(world.store.size).toBe(2);
      }),
    ));
});
