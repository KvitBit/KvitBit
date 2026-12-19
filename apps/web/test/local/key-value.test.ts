import { describe, expect, test } from "bun:test";
import {
  type KeyValueEnvironment,
  keyValueLayer,
  WEB_NAMESPACE,
} from "@kvitbit/local-adapters/browser";
import { KeyValue, type KeyValueService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { MemoryStorage } from "./fixtures";

const run = <A>(
  environment: KeyValueEnvironment,
  program: (kv: KeyValueService) => Effect.Effect<A>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const kv = yield* KeyValue;
      return yield* program(kv);
    }).pipe(Effect.provide(keyValueLayer({ namespace: WEB_NAMESPACE, environment }))),
  );

describe("browser key-value", () => {
  test("local and session areas are separate", async () => {
    const local = new MemoryStorage();
    const session = new MemoryStorage();
    const result = await run({ local: () => local, session: () => session }, (kv) =>
      Effect.gen(function* () {
        yield* kv.set("local", "theme", "dark");
        yield* kv.set("session", "theme", "light");
        const both = [yield* kv.get("local", "theme"), yield* kv.get("session", "theme")];
        yield* kv.remove("local", "theme");
        return [...both, yield* kv.get("local", "theme")];
      }),
    );
    expect(result).toEqual([Option.some("dark"), Option.some("light"), Option.none()]);
  });

  test("cleanup probes distinguish missing keys from inaccessible storage", async () => {
    const local = new MemoryStorage();
    const probe = () =>
      run({ local: () => local, session: () => undefined }, (kv) => kv.localPresence("marker"));
    expect(await probe()).toEqual(Option.some(false));
    local.setItem("marker", "pending");
    expect(await probe()).toEqual(Option.some(true));
    local.getItem = () => {
      throw new DOMException("denied", "SecurityError");
    };
    expect(await probe()).toEqual(Option.none());
  });

  test("blocked or missing storage reads as absent and drops writes", async () => {
    const blocked = () => {
      throw new DOMException("denied", "SecurityError");
    };
    const full = new MemoryStorage();
    full.setItem = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
    const result = await run({ local: blocked, session: () => full }, (kv) =>
      Effect.gen(function* () {
        yield* kv.set("local", "a", "1");
        yield* kv.set("session", "a", "1");
        return [yield* kv.get("local", "a"), yield* kv.get("session", "a")];
      }),
    );
    expect(result).toEqual([Option.none(), Option.none()]);
    const missing = await run({ local: () => undefined, session: () => undefined }, (kv) =>
      kv.get("local", "a"),
    );
    expect(missing).toEqual(Option.none());
  });
});
