import { describe, expect, test } from "bun:test";
import {
  databaseNameFor,
  PWA_NAMESPACE,
  parseScope,
  SCOPE_VERSION,
} from "@kvitbit/local-adapters/browser";
import {
  CachePlanner,
  emptyPlan,
  INTENT_KINDS,
  type Intent,
  KeyValue,
  LocalCoordination,
} from "@kvitbit/ui-port/local";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  activeCaptureUserId,
  captureSessionLostAt,
  isCaptureEphemeral,
  onCaptureSessionActivate,
  onCaptureSessionLost,
  onCaptureSessionSignOut,
  recordCaptureActivity,
  registerCapturePurgeHook,
  sweepCaptureRetention,
} from "../platform/capture/capture-session";
import { fromMobilePromise, runMobileEffect, runMobileSync } from "../runtime/request-intent";
import { database } from "../testing/sqlite";
import {
  layer as coordinationLayer,
  defaultLayer as nativeCoordinationLayer,
} from "./coordination";
import { defaultLayer as nativeKeyValueLayer } from "./key-value";
import { sqlitePersistence } from "./sqlite-persistence";

describe("mobile local adapters", () => {
  test("PWA IndexedDB names are isolated from kvitbit-web:*", () => {
    expect(PWA_NAMESPACE.databasePrefix).toBe("kvitbit-pwa:");
    expect(PWA_NAMESPACE.registryName).toBe("kvitbit-pwa-registry");
    expect(PWA_NAMESPACE.noticeChannel).toBe("kvitbit-pwa:store-notices");

    const wsScope = { _tag: "Workspace" as const, userId: "u1", workspaceId: "w1" };
    const accScope = { _tag: "Account" as const, userId: "u1" };
    expect(databaseNameFor(PWA_NAMESPACE, wsScope)).toBe("kvitbit-pwa:u1:w1");
    expect(databaseNameFor(PWA_NAMESPACE, accScope)).toBe("kvitbit-pwa:u1:account");
    expect(parseScope(PWA_NAMESPACE, "kvitbit-pwa:u1:w1")).toEqual(Option.some(wsScope));
    expect(parseScope(PWA_NAMESPACE, "kvitbit-pwa:u1:account")).toEqual(Option.some(accScope));
    expect(parseScope(PWA_NAMESPACE, "kvitbit-web:u1:w1")).toEqual(Option.none());
    expect(parseScope(PWA_NAMESPACE, "kvitbit-expense-capture")).toEqual(Option.none());
  });

  test("PWA SCOPE_VERSION matches the known INTENT_KINDS vocabulary (ADR-0014 invariant 2)", () => {
    // Adding an IntentKind must bump SCOPE_VERSION in both apps/web and apps/mobile so older tabs
    // receive versionchange instead of failing to decode the new outbox row.
    expect(SCOPE_VERSION).toBe(6);
    expect([...INTENT_KINDS]).toEqual([
      "priceList.create",
      "priceList.update",
      "expenses.record",
      "expenses.edit",
      "templates.create",
      "templates.update",
      "templates.removeSchedule",
      "notifications.markRead",
      "notifications.updatePreferences",
      "workspaceNotifications.updatePreferences",
      "workspaceWebhooks.updateWebhook",
      "bankMovements.updateFeed",
      "contacts.create",
      "contacts.update",
      "documents.createDraft",
      "documents.editDraft",
      "documents.discardDraft",
      "workspace.updateSettings",
      "branding.updateBranding",
      "account.updatePreferences",
    ]);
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

  test("native reconnects emit once per recovery and release the listener", async () => {
    let removed = false;
    const connectivity = coordinationLayer({
      getNetworkStateAsync: () =>
        Promise.resolve({ isConnected: true, isInternetReachable: false }),
      addNetworkStateListener: (changed) => {
        changed({ isConnected: true });
        changed({ isConnected: false });
        changed({ isConnected: true, isInternetReachable: false });
        changed({});
        changed({ isConnected: true, isInternetReachable: true });
        changed({ isConnected: true });
        changed({ isConnected: false });
        changed({ isConnected: true });
        return {
          remove: () => {
            removed = true;
          },
        };
      },
    });
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const coord = yield* LocalCoordination;
        const online = yield* coord.online;
        const signals = yield* coord.reconnects.pipe(Stream.take(2), Stream.runCollect);
        return { online, signals };
      }).pipe(Effect.provide(connectivity), Effect.timeout("2 seconds")),
    );
    expect(result).toEqual({ online: false, signals: [undefined, undefined] });
    expect(removed).toBe(true);
  });

  test("native KeyValue isolates (area, key) pairs cleanly", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const kv = yield* KeyValue;
        yield* kv.set("local", "alpha", "123");
        yield* kv.set("local", "beta", "456");
        yield* kv.set("session", "alpha", "789");
        const present = yield* kv.localPresence("alpha");
        expect(present).toEqual(Option.some(true));
        const a1 = yield* kv.get("local", "alpha");
        const b1 = yield* kv.get("local", "beta");
        const s1 = yield* kv.get("session", "alpha");
        expect(a1).toEqual(Option.some("123"));
        expect(b1).toEqual(Option.some("456"));
        expect(s1).toEqual(Option.some("789"));
        yield* kv.remove("local", "alpha");
        const absent = yield* kv.localPresence("alpha");
        expect(absent).toEqual(Option.some(false));
        const a2 = yield* kv.get("local", "alpha");
        const s2 = yield* kv.get("session", "alpha");
        expect(a2).toEqual(Option.none());
        expect(s2).toEqual(Option.some("789"));
      }).pipe(Effect.provide(nativeKeyValueLayer)),
    );
  });

  test("SQLite storage reopens a queued expense followed by its edit", () =>
    database((a, b) =>
      Effect.gen(function* () {
        const scope = { _tag: "Workspace", userId: "restore", workspaceId: "records" } as const;
        const create: Intent = {
          id: "record",
          kind: "expenses.record",
          scope,
          aggregate: "pending:record",
          target: null,
          requestKey: "original",
          expectedRevision: null,
          payload: { status: "incomplete" },
          attempts: 0,
          firstSentAt: null,
          createdAt: 1,
          seq: 1,
          state: { _tag: "Queued" },
        };
        const edit: Intent = {
          ...create,
          kind: "expenses.edit",
          id: "edit",
          requestKey: "next",
          seq: 2,
          target: { _tag: "Pending", intentId: create.id },
          payload: { note: "Second" },
        };
        const first = yield* sqlitePersistence(a);
        const writer = yield* first.open(scope);
        yield* writer.updateOutbox(() => [[create], undefined]);
        yield* writer.updateOutbox((rows) => [[...rows, edit], undefined]);

        const second = yield* sqlitePersistence(b);
        const reader = yield* second.open(scope);
        const restored = yield* reader.readOutbox;
        expect(restored).toEqual([create, edit]);
        yield* second.drop(scope);
      }),
    ));

  test("SQLite storage reopens confirmed views and drops them with a view-only advance", () =>
    database((a, b) =>
      Effect.gen(function* () {
        const scope = { _tag: "Workspace", workspaceId: "ws-views", userId: "user-views" } as const;
        const value = { key: "roster", savedAt: 1, body: [] };
        const first = yield* sqlitePersistence(a);
        const writer = yield* first.open(scope);
        yield* writer.commitCache(CachePlanner.planCheckpoint("a", null, 0, "1"));
        yield* writer.commitCache({ ...emptyPlan, view: { cursor: "a", tag: "1", value } });

        const second = yield* sqlitePersistence(b);
        const reader = yield* second.open(scope);
        const before = yield* reader.readView("roster");
        expect(before).toEqual(Option.some(value));
        yield* reader.commitCache(
          CachePlanner.planChanges(
            {
              _tag: "Page",
              changes: [],
              nextCursor: "b",
              tag: "b",
              viewTag: "2",
              hasMore: false,
            },
            "a",
            2,
          ),
        );
        const after = yield* reader.readView("roster");
        expect(after).toEqual(Option.none());
        yield* reader.wipeCache;
      }),
    ));

  test("SQLite LocalPersistence enforces CacheCovered and revision ordering", () =>
    database((a) =>
      Effect.gen(function* () {
        const scope = { _tag: "Workspace" as const, userId: "u-persist", workspaceId: "w-persist" };
        const persistence = yield* sqlitePersistence(a);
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
            staleLists: [],
            dropListsWith: [],
            checkpoint: Option.none(),
            readAtCursor: Option.none(),
            checkpointAfter: Option.none(),
          },
          null,
        );
        yield* storage.commitCache(plan);
        const stored = yield* storage.readRecord("contacts", "c1");
        expect(Option.isNone(stored)).toBe(true);
        yield* storage.commitCache({ ...plan, readAtCursor: Option.none() });

        yield* storage.commitCache({
          ...plan,
          readAtCursor: Option.none(),
          putRecords: [
            {
              collection: "contacts",
              id: "c1",
              revision: 2,
              stale: false,
              body: { id: "c1", v: 2 },
              storedAt: 2000,
            },
          ],
        });
        const rev2 = yield* storage.readRecord("contacts", "c1");
        expect(Option.isSome(rev2) && rev2.value.revision).toBe(2);

        yield* storage.commitCache({
          ...plan,
          readAtCursor: Option.none(),
          putRecords: [],
          staleRecords: [{ collection: "contacts", id: "c1" }],
        });
        const staled = yield* storage.readRecord("contacts", "c1");
        expect(Option.isSome(staled) && staled.value.stale).toBe(true);

        yield* storage.commitCache({
          ...plan,
          readAtCursor: Option.none(),
          putRecords: [],
          deleteRecords: [{ collection: "contacts", id: "c1" }],
        });
        const deleted = yield* storage.readRecord("contacts", "c1");
        expect(deleted).toEqual(Option.none());
      }),
    ));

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

      await recordCaptureActivity({ now: 0 });
      await onCaptureSessionLost({ now: 1 * 60 * 60 * 1000 });
      // Ephemeral activation and ephemeral sign-out preserve earlier normal-session captures & lostAt.
      await onCaptureSessionActivate({
        userId: "user-a",
        ephemeral: true,
        now: 2 * 60 * 60 * 1000,
      });
      expect(captureSessionLostAt()).toBe(1 * 60 * 60 * 1000);
      await onCaptureSessionSignOut({ now: 3 * 60 * 60 * 1000 });
      expect(captureSessionLostAt()).toBe(1 * 60 * 60 * 1000);
      expect(events).toEqual(["purgeOther:user-a", "purgeOther:user-a"]);
      // At 73h (< 168h from newest capture at t=0), capture is still retained.
      expect(await sweepCaptureRetention({ now: 73 * 60 * 60 * 1000 })).toBe(false);
      // At 168h, capture expires and is purged.
      expect(await sweepCaptureRetention({ now: 168 * 60 * 60 * 1000 })).toBe(true);
      expect(captureSessionLostAt()).toBeNull();
      expect(events).toEqual(["purgeOther:user-a", "purgeOther:user-a", "purgeAll"]);

      // Clock rollback: future-dated newestAt (500h) is clamped on first loss (t=0) so 192h sweeps.
      await recordCaptureActivity({ now: 500 * 60 * 60 * 1000 });
      await onCaptureSessionLost({ now: 0 });
      expect(await sweepCaptureRetention({ now: 192 * 60 * 60 * 1000 })).toBe(true);

      await onCaptureSessionActivate({
        userId: "user-b",
        ephemeral: false,
        now: 193 * 60 * 60 * 1000,
      });
      expect(activeCaptureUserId()).toBe("user-b");
      expect(isCaptureEphemeral()).toBe(false);
      expect(captureSessionLostAt()).toBeNull();

      await onCaptureSessionSignOut();
      expect(activeCaptureUserId()).toBeNull();
      expect(isCaptureEphemeral()).toBe(false);
      expect(events).toEqual([
        "purgeOther:user-a",
        "purgeOther:user-a",
        "purgeAll",
        "purgeAll",
        "purgeOther:user-b",
        "purgeAll",
      ]);

      // Ephemeral sign-out via fromMobilePromise must not leak AbortSignal as `now`.
      const recentNow = runMobileSync(Clock.currentTimeMillis);
      const recentLostAt = recentNow - 60_000;
      await recordCaptureActivity({ now: recentNow - 120_000 });
      await onCaptureSessionLost({ now: recentLostAt });
      await onCaptureSessionActivate({ userId: "user-a", ephemeral: true });
      const beforeWithStamp = events.length;
      await runMobileEffect(fromMobilePromise(() => onCaptureSessionSignOut()));
      expect(captureSessionLostAt()).toBe(recentLostAt);
      expect(events.length).toBe(beforeWithStamp);
      expect(await sweepCaptureRetention({ now: recentNow + 168 * 60 * 60 * 1000 })).toBe(true);

      // Ephemeral sign-out via fromMobilePromise with no prior lostAt starts a finite retention clock.
      await recordCaptureActivity({ now: recentNow - 120_000 });
      await onCaptureSessionActivate({ userId: "user-a", ephemeral: true });
      await runMobileEffect(fromMobilePromise(() => onCaptureSessionSignOut()));
      const startedLostAt = captureSessionLostAt();
      expect(Number.isFinite(startedLostAt)).toBe(true);
      expect(
        await sweepCaptureRetention({ now: (startedLostAt ?? 0) + 168 * 60 * 60 * 1000 }),
      ).toBe(true);
    } finally {
      unregister();
    }
  });
});
