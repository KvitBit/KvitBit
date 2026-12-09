import { describe, expect, test } from "bun:test";
import { LocalCoordination } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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
