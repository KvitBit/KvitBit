import { describe, expect, test } from "bun:test";
import {
  CachePlanner,
  KeyValue,
  LocalCoordination,
  LocalPersistence,
  StorageAborted,
} from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  activeCaptureUserId,
  captureSessionLostAt,
  isCaptureEphemeral,
  onCaptureSessionActivate,
  onCaptureSessionLost,
  onCaptureSessionSignOut,
  registerCapturePurgeHook,
} from "../platform/capture/capture-session";
import { defaultLayer as nativeCoordinationLayer } from "./coordination";
import { NOTICE_CHANNEL } from "./coordination.web";
import { parseScope } from "./idb/persistence.web";
import { PWA_DATABASE_PREFIX, pwaDatabaseName, REGISTRY_NAME } from "./idb/schema";
import { defaultLayer as nativeKeyValueLayer } from "./key-value";
import { defaultLayer as nativePersistenceLayer } from "./persistence";

describe("mobile local adapters", () => {
  test("PWA IndexedDB names are isolated from kvitbit-web:*", () => {
    expect(PWA_DATABASE_PREFIX).toBe("kvitbit-pwa:");
    expect(REGISTRY_NAME).toBe("kvitbit-pwa-registry");
    expect(NOTICE_CHANNEL).toBe("kvitbit-pwa:store-notices");

    const wsScope = { _tag: "Workspace" as const, userId: "u1", workspaceId: "w1" };
    const accScope = { _tag: "Account" as const, userId: "u1" };
    expect(pwaDatabaseName(wsScope)).toBe("kvitbit-pwa:u1:w1");
    expect(pwaDatabaseName(accScope)).toBe("kvitbit-pwa:u1:account");
    expect(parseScope("kvitbit-pwa:u1:w1")).toEqual(Option.some(wsScope));
    expect(parseScope("kvitbit-pwa:u1:account")).toEqual(Option.some(accScope));
    expect(parseScope("kvitbit-web:u1:w1")).toEqual(Option.none());
    expect(parseScope("kvitbit-expense-capture")).toEqual(Option.none());
  });

  test("native coordination acquires exclusive in-process locks", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const coord = yield* LocalCoordination;
        expect(coord.locksAvailable).toBe(true);
        return yield* coord.withLock("kvitbit-native:u1:w1", { wait: true }, Effect.succeed(42));
      }).pipe(Effect.provide(nativeCoordinationLayer)),
    );
    expect(result).toEqual({ _tag: "Acquired", value: 42 });
  });

  test("native KeyValue isolates (area, key) pairs cleanly", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const kv = yield* KeyValue;
        yield* kv.set("local", "alpha", "123");
        yield* kv.set("local", "beta", "456");
        yield* kv.set("session", "alpha", "789");
        const a1 = yield* kv.get("local", "alpha");
        const b1 = yield* kv.get("local", "beta");
        const s1 = yield* kv.get("session", "alpha");
        expect(a1).toEqual(Option.some("123"));
        expect(b1).toEqual(Option.some("456"));
        expect(s1).toEqual(Option.some("789"));
        yield* kv.remove("local", "alpha");
        const a2 = yield* kv.get("local", "alpha");
        const s2 = yield* kv.get("session", "alpha");
        expect(a2).toEqual(Option.none());
        expect(s2).toEqual(Option.some("789"));
      }).pipe(Effect.provide(nativeKeyValueLayer)),
    );
  });

  test("native LocalPersistence enforces CacheCovered and fails closed on corrupt outbox", async () => {
    const scope = { _tag: "Workspace" as const, userId: "u-persist", workspaceId: "w-persist" };
    await Effect.runPromise(
      Effect.gen(function* () {
        const persistence = yield* LocalPersistence;
        const storage = yield* persistence.open(scope);
        const plan = CachePlanner.readAt(
          {
            putRecords: [
              {
                collection: "contacts",
                id: "c1",
                revision: 1,
                stale: false,
                body: { id: "c1" },
                storedAt: 1000,
              },
            ],
            deleteRecords: [],
            staleRecords: [],
            putLists: [],
            dropListsWith: [],
            checkpoint: Option.none(),
            readAtCursor: Option.none(),
            checkpointAfter: Option.none(),
          },
          null,
        );
        yield* storage.commitCache(plan);
        const stored = yield* storage.readRecord("contacts", "c1");
        expect(Option.isSome(stored) && stored.value.stale).toBe(true);
      }).pipe(Effect.provide(nativePersistenceLayer)),
    );

    await AsyncStorage.setItem("kvitbit-native:scope:u-persist:w-persist:outbox", "{not-json");
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const persistence = yield* LocalPersistence;
        const storage = yield* persistence.open(scope);
        return yield* storage.readOutbox;
      }).pipe(Effect.provide(nativePersistenceLayer)),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    const reason = Exit.isFailure(exit) ? exit.cause.reasons[0] : undefined;
    expect(reason?._tag === "Fail" && Schema.is(StorageAborted)(reason.error)).toBe(true);
  });

  test("capture session lifecycle enforces ephemeral mode, different-user retirement, sign-out wipe, and lost-at stamp", async () => {
    const events: Array<string> = [];
    const unregister = registerCapturePurgeHook({
      purgeAll: () => {
        events.push("purgeAll");
        return Promise.resolve();
      },
      purgeOtherUsers: (userId) => {
        events.push(`purgeOther:${userId}`);
        return Promise.resolve();
      },
    });
    try {
      await onCaptureSessionActivate({ userId: "user-a", ephemeral: true });
      expect(activeCaptureUserId()).toBe("user-a");
      expect(isCaptureEphemeral()).toBe(true);
      expect(events).toEqual(["purgeOther:user-a"]);

      await onCaptureSessionLost(1_000);
      await onCaptureSessionLost(2_000);
      expect(captureSessionLostAt()).toBe(1_000);

      await onCaptureSessionActivate({ userId: "user-b", ephemeral: false });
      expect(activeCaptureUserId()).toBe("user-b");
      expect(isCaptureEphemeral()).toBe(false);
      expect(captureSessionLostAt()).toBeNull();
      expect(events).toEqual(["purgeOther:user-a", "purgeOther:user-b"]);

      await onCaptureSessionSignOut();
      expect(activeCaptureUserId()).toBeNull();
      expect(isCaptureEphemeral()).toBe(false);
      expect(events).toEqual(["purgeOther:user-a", "purgeOther:user-b", "purgeAll"]);
    } finally {
      unregister();
    }
  });
});
