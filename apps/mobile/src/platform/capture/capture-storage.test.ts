import { expect, test } from "bun:test";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { captureStorage } from "./capture-storage";

test("native capture locks serialize work per scope and release after a failure", async () => {
  const gate = Deferred.makeUnsafe<void>();
  const started: string[] = [];

  const first = captureStorage.lock("workspace-a", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        started.push("first");
        yield* Deferred.await(gate);
        return yield* Effect.fail("write failed");
      }),
    ),
  );
  const firstSettled = first.then(
    () => "fulfilled",
    () => "rejected",
  );
  const second = captureStorage.lock("workspace-a", () =>
    Effect.runPromise(Effect.sync(() => started.push("second"))),
  );

  const other = await captureStorage.lock("workspace-b", () =>
    Effect.runPromise(Effect.succeed("other scope")),
  );
  const whileLocked = [...started];
  await gate.pipe(Deferred.succeed<void>(undefined), Effect.runPromise);
  const firstResult = await firstSettled;
  await second;

  expect(firstResult).toBe("rejected");
  expect(other).toBe("other scope");
  expect(whileLocked).toEqual(["first"]);
  expect(started).toEqual(["first", "second"]);
});

test("the native fence takes the receipt lock before checking the cutover marker", async () => {
  const { guardLegacyCapture } = await import("./capture-legacy.native");
  const { makeSqliteLocks } = await import("../../local/sqlite-lock-factory");
  const { default: source } = await import("@react-native-async-storage/async-storage");
  const marker = "kvitbit-native:sqlite-import";
  const before = await source.getItem(marker);
  let held = false;
  const guard = guardLegacyCapture(
    makeSqliteLocks({
      tryAcquire: (name) => {
        if (held || name !== "receipt-capture") return Promise.reject(new Error("Unexpected lock"));
        held = true;
        return Promise.resolve(true);
      },
      release: () => {
        held = false;
        return Promise.resolve();
      },
    }),
  );
  const probe = Effect.sync(() => held).pipe(guard);
  try {
    await source.removeItem(marker);
    expect(await Effect.runPromise(probe)).toBe(true);
    expect(held).toBe(false);
    await source.setItem(marker, "sealed");
    const refusal = await probe.pipe(Effect.flip, Effect.runPromise);
    expect(refusal._tag).toBe("StorageVersionChanged");
    expect(held).toBe(false);
  } finally {
    if (before === null) await source.removeItem(marker);
    else await source.setItem(marker, before);
  }
});
