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
  Intent,
  KeyValue,
  LocalCoordination,
  LocalPersistence,
  StorageAborted,
} from "@kvitbit/ui-port/local";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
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
import {
  layer as coordinationLayer,
  defaultLayer as nativeCoordinationLayer,
} from "./coordination";
import { defaultLayer as nativeKeyValueLayer } from "./key-value";
import { defaultLayer as nativePersistenceLayer } from "./persistence";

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
    expect(SCOPE_VERSION).toBe(5);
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

  test("native storage reopens a queued expense followed by its edit", async () => {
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
    const open = Effect.flatMap(LocalPersistence, (p) => p.open(scope));
    // Previous installations wrote a bare array of intents.
    await AsyncStorage.setItem(
      "kvitbit-native:scope:restore:records:outbox",
      await Effect.runPromise(
        Intent.pipe(Schema.Array, Schema.fromJsonString, Schema.encodeEffect)([create]),
      ),
    );
    const confirmation = {
      intentId: "earlier",
      collection: "expenses",
      id: "server",
      revision: 2,
    } as const;
    const save = Effect.flatMap(open, (storage) =>
      storage.updateOutbox((rows) => [[...rows, edit], undefined, [confirmation]]),
    );
    await Effect.runPromise(save.pipe(Effect.provide(nativePersistenceLayer)));
    const read = Effect.flatMap(open, (storage) => storage.readOutbox);
    const restored = await Effect.runPromise(read.pipe(Effect.provide(nativePersistenceLayer)));
    expect(restored).toEqual([create, edit]);
    const confirmations = Effect.flatMap(open, (storage) => storage.readConfirmations);
    expect(
      await Effect.runPromise(confirmations.pipe(Effect.provide(nativePersistenceLayer))),
    ).toEqual([confirmation]);
    await Effect.runPromise(
      LocalPersistence.pipe(
        Effect.flatMap((p) => p.drop(scope)),
        Effect.provide(nativePersistenceLayer),
      ),
    );
  });

  test("native storage reopens confirmed views and drops them with a view-only advance", async () => {
    const scope = { _tag: "Workspace", workspaceId: "ws-views", userId: "user-views" } as const;
    const value = { key: "roster", savedAt: 1, body: [] };
    const open = LocalPersistence.pipe(Effect.flatMap((persistence) => persistence.open(scope)));
    await Effect.runPromise(
      Effect.gen(function* () {
        const storage = yield* open;
        yield* storage.commitCache(CachePlanner.planCheckpoint("a", null, 0, "1"));
        yield* storage.commitCache({ ...emptyPlan, view: { cursor: "a", tag: "1", value } });
      }).pipe(Effect.provide(nativePersistenceLayer)),
    );
    await Effect.runPromise(
      Effect.gen(function* () {
        const storage = yield* open;
        const before = yield* storage.readCheckpoint;
        expect(Option.getOrThrow(before).views).toEqual([value]);
        yield* storage.commitCache(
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
        const after = yield* storage.readCheckpoint;
        expect(Option.getOrThrow(after).views).toBeUndefined();
        yield* storage.wipeCache;
      }).pipe(Effect.provide(nativePersistenceLayer)),
    );
  });

  test("native upgrades keep queued intents when appending a new intent kind", async () => {
    const scope = { _tag: "Workspace", userId: "u-upgrade", workspaceId: "w1" } as const;
    const prior: Intent = {
      id: "prior",
      kind: "contacts.create",
      scope,
      aggregate: "pending:prior",
      target: null,
      requestKey: "0190a1b2-c3d4-7e5f-8a9b-000000000001",
      expectedRevision: null,
      payload: { name: "prior" },
      attempts: 0,
      firstSentAt: null,
      createdAt: 1,
      seq: 1,
      state: { _tag: "Queued" },
    };
    const newer: Intent = {
      ...prior,
      id: "schedule",
      kind: "templates.removeSchedule",
      requestKey: "0190a1b2-c3d4-7e5f-8a9b-000000000002",
      seq: 2,
    };
    const encoded = await Effect.runPromise(
      Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))([prior]),
    );
    await AsyncStorage.setItem("kvitbit-native:scope:u-upgrade:w1:outbox", encoded);
    await Effect.runPromise(
      Effect.gen(function* () {
        const persistence = yield* LocalPersistence;
        const storage = yield* persistence.open(scope);
        yield* storage.updateOutbox((rows) => [[...rows, newer], undefined]);
        const preserved = yield* storage.readOutbox;
        expect(preserved).toEqual([prior, newer]);
        yield* persistence.drop(scope);
      }).pipe(Effect.provide(nativePersistenceLayer)),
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

        // Multi-commit: update rev 1 -> 2, reject lower rev 1, mark stale, and delete.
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

      await recordCaptureActivity(0);
      await onCaptureSessionLost(1 * 60 * 60 * 1000);
      // Ephemeral activation and ephemeral sign-out preserve earlier normal-session captures & lostAt.
      await onCaptureSessionActivate({
        userId: "user-a",
        ephemeral: true,
        now: 2 * 60 * 60 * 1000,
      });
      expect(captureSessionLostAt()).toBe(1 * 60 * 60 * 1000);
      await onCaptureSessionSignOut(3 * 60 * 60 * 1000);
      expect(captureSessionLostAt()).toBe(1 * 60 * 60 * 1000);
      expect(events).toEqual(["purgeOther:user-a", "purgeOther:user-a"]);
      // At 73h (< 168h from newest capture at t=0), capture is still retained.
      expect(await sweepCaptureRetention(73 * 60 * 60 * 1000)).toBe(false);
      // At 168h, capture expires and is purged.
      expect(await sweepCaptureRetention(168 * 60 * 60 * 1000)).toBe(true);
      expect(captureSessionLostAt()).toBeNull();
      expect(events).toEqual(["purgeOther:user-a", "purgeOther:user-a", "purgeAll"]);

      // Clock rollback: future-dated newestAt (500h) is clamped on first loss (t=0) so 192h sweeps.
      await recordCaptureActivity(500 * 60 * 60 * 1000);
      await onCaptureSessionLost(0);
      expect(await sweepCaptureRetention(192 * 60 * 60 * 1000)).toBe(true);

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
      await recordCaptureActivity(recentNow - 120_000);
      await onCaptureSessionLost(recentLostAt);
      await onCaptureSessionActivate({ userId: "user-a", ephemeral: true });
      const beforeWithStamp = events.length;
      await runMobileEffect(fromMobilePromise(onCaptureSessionSignOut));
      expect(captureSessionLostAt()).toBe(recentLostAt);
      expect(events.length).toBe(beforeWithStamp);
      expect(await sweepCaptureRetention(recentNow + 168 * 60 * 60 * 1000)).toBe(true);

      // Ephemeral sign-out via fromMobilePromise with no prior lostAt starts a finite retention clock.
      await recordCaptureActivity(recentNow - 120_000);
      await onCaptureSessionActivate({ userId: "user-a", ephemeral: true });
      await runMobileEffect(fromMobilePromise(onCaptureSessionSignOut));
      const startedLostAt = captureSessionLostAt();
      expect(Number.isFinite(startedLostAt)).toBe(true);
      expect(await sweepCaptureRetention((startedLostAt ?? 0) + 168 * 60 * 60 * 1000)).toBe(true);
    } finally {
      unregister();
    }
  });
});
