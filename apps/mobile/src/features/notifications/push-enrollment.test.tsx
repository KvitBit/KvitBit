import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import type { PushDeviceView } from "@kvitbit/api-contract";
import { PushDeviceId, type PushPlatform } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ApiProvider } from "../../runtime/api-provider-view";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { SignedInTestSession, TestProviders } from "../../testing/providers";
import type { NativePush, PushPermission } from "./native-push";
import type { usePushEnrollment } from "./push-enrollment-context";
import { PushEnrollmentProvider } from "./push-enrollment-provider";
import type { usePushDevices } from "./use-push-devices";

mock.module("expo-router", () => expoRouterStandIn());

const { PushDevicesProbe, PushEnrollmentProbe } = await import("../../testing/notification-probes");
type Devices = ReturnType<typeof usePushDevices>;

const PUSH_PATH = "/api/v1/account/push-devices";
const VAPID_PATH = "/api/v1/push/vapid-public-key";
const EXISTING_ID = PushDeviceId.make("0193a0b0-0000-7000-8000-0000000000c1");
const ANDROID_ID = PushDeviceId.make("0193a0b0-0000-7000-8000-0000000000d1");
const ROTATED_ID = PushDeviceId.make("0193a0b0-0000-7000-8000-0000000000d2");
const existing = {
  id: EXISTING_ID,
  platform: "ios_apns",
  deviceLabel: "iPhone",
  lastSeenAt: "2026-11-30T10:00:00Z",
} as const;
const TOKEN_1 = "fcm-token-1";
const TOKEN_2 = "fcm-token-2";

// The server upserts by token: the same token returns the same row, a rotated token a new one.
const idForToken = (token: string) => (token === TOKEN_2 ? ROTATED_ID : ANDROID_ID);
const androidView = (id: typeof ANDROID_ID): PushDeviceView => ({
  id,
  platform: "android_fcm",
  deviceLabel: "Android",
  lastSeenAt: "2026-12-04T10:00:00Z",
});

interface FakePush {
  readonly push: NativePush;
  readonly calls: { token: number; opened: number; unsubscribed: number; prompted: number };
  /** Delivers a token to the listener the provider subscribed with. */
  readonly emit: (token: string) => void;
  readonly watched: () => boolean;
}

// A NativePush with a fixed permission and token. It records calls and captures the token
// listener so a test can emit a rotated token.
const fakePush = (
  permission: PushPermission,
  token: string,
  meta: { readonly platform?: PushPlatform; readonly deviceLabel?: string } = {},
): FakePush => {
  const calls = { token: 0, opened: 0, unsubscribed: 0, prompted: 0 };
  let receive: ((next: string) => void) | null = null;
  const push: NativePush = {
    supported: true,
    platform: meta.platform ?? "android_fcm",
    deviceLabel: meta.deviceLabel ?? "Android",
    requestPermission: Effect.sync(() => {
      calls.prompted++;
      return permission;
    }),
    hasPermission: Effect.succeed(permission === "granted"),
    getToken: Effect.sync(() => {
      calls.token++;
      return token;
    }),
    watchToken: (callback) =>
      Effect.sync(() => {
        receive = callback;
        return () => {
          calls.unsubscribed++;
          receive = null;
        };
      }),
    openSettings: Effect.sync(() => {
      calls.opened++;
    }),
  };
  return {
    push,
    calls,
    emit: (next) => receive?.(next),
    watched: () => receive !== null,
  };
};

// One request the stub received. `token` is decoded from the registration body at the I/O
// boundary, so the rest of the test never handles raw JSON.
interface Hit {
  readonly method: string;
  readonly intent: string | null;
  readonly path: string;
  readonly body: unknown;
  readonly token: string | null;
}
const hits: Hit[] = [];
const Registration = Schema.Struct({ token: Schema.String });
const decodeRegistration = Schema.decodeUnknownOption(Registration);
const registrations = () =>
  Arr.filter(hits, (hit) => hit.method === "POST" && hit.path === PUSH_PATH);
const postedTokens = () => Arr.map(registrations(), (hit) => hit.token ?? "");

describe("push enrollment against a stub API", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  let latest: Devices | undefined;
  let latestEnrollment: ReturnType<typeof usePushEnrollment> | undefined;
  let deviceIds = new Set<PushDeviceId>();
  let fcmEnabled = true;
  let revokeFails = false;
  let accountId = 0;
  const current = (): Devices => {
    if (latest === undefined) throw new Error("push devices not rendered");
    return latest;
  };
  const currentEnrollment = () => {
    if (latestEnrollment === undefined) throw new Error("push enrollment not rendered");
    return latestEnrollment;
  };

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        const body: unknown = req.method === "POST" ? await req.json() : null;
        const token = decodeRegistration(body).pipe(
          Option.map((decoded) => decoded.token),
          Option.getOrNull,
        );
        hits.push({
          method: req.method,
          path,
          body,
          token,
          intent: req.headers.get("x-kvitbit-push-intent"),
        });
        if (req.method === "GET" && path === VAPID_PATH) {
          return Response.json({
            enabled: true,
            publicKey: "BVAPIDPUBLICKEY",
            transports: { fcm: fcmEnabled, webPush: true },
          });
        }
        if (req.method === "POST" && path === PUSH_PATH) {
          const id = idForToken(token ?? "");
          deviceIds.add(id);
          return Response.json(androidView(id));
        }
        if (req.method === "GET" && path === PUSH_PATH) {
          return Response.json({ devices: Arr.map([...deviceIds], androidView) });
        }
        if (req.method === "DELETE") {
          if (revokeFails) return Response.json({ _tag: "Unavailable" }, { status: 503 });
          const id = Arr.findFirst(
            [ANDROID_ID, ROTATED_ID, EXISTING_ID],
            (key) => path === `${PUSH_PATH}/${key}`,
          );
          if (Option.isSome(id)) {
            deviceIds.delete(id.value);
            return new Response(null, { status: 204 });
          }
        }
        return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
      },
    });
  });
  beforeEach(() => {
    hits.length = 0;
    deviceIds = new Set();
    fcmEnabled = true;
    revokeFails = false;
    accountId++;
    latest = undefined;
    latestEnrollment = undefined;
  });
  afterEach(async () => {
    // Unmount between tests so enrollment state from one test cannot leak into the next.
    await root.render(null);
  });
  afterAll(() => {
    server.stop(true);
  });

  const render = (
    push: NativePush,
    screenKey = 0,
    loaded: ReadonlyArray<PushDeviceView> = [existing],
  ) =>
    root.render(
      <TestProviders>
        <SignedInTestSession origin={server.url.origin} userId={String(accountId)}>
          <ApiProvider token="tok" origin={server.url.origin}>
            <PushEnrollmentProvider push={push} accountId={String(accountId)}>
              <PushEnrollmentProbe
                sink={(enrollment) => {
                  latestEnrollment = enrollment;
                }}
              />
              <PushDevicesProbe
                key={screenKey}
                loaded={loaded}
                sink={(devices: Devices) => {
                  latest = devices;
                }}
              />
            </PushEnrollmentProvider>
          </ApiProvider>
        </SignedInTestSession>
      </TestProviders>,
    );

  test.each<PushPermission>(["denied", "blocked"])(
    "%s permission reads no token, registers nothing and opens settings on request",
    async (permission) => {
      const fake = fakePush(permission, TOKEN_1);
      await render(fake.push);

      current().enroll();
      await waitForRender({
        check: () => current().permission === permission && !current().enrolling,
        attempts: 50,
        label: "permission",
      });
      expect(fake.calls.token).toBe(0);
      expect(postedTokens()).toEqual([]);
      expect(current().registered).toEqual([]);
      expect(fake.watched()).toBe(false);

      current().openSettings();
      await waitForRender({
        check: () => fake.calls.opened === 1,
        attempts: 50,
        label: "settings",
      });
    },
  );

  test("granted permission posts the android_fcm token and keeps one row per returned id", async () => {
    const fake = fakePush("granted", TOKEN_1);
    await render(fake.push);

    current().enroll();
    await waitForRender({
      check: () => current().registered.length === 1,
      attempts: 50,
      label: "enroll",
    });
    expect(current().registered).toEqual([androidView(ANDROID_ID)]);
    expect(Arr.map(current().devices, (device) => device.id)).toEqual([ANDROID_ID, EXISTING_ID]);
    expect(Arr.map(registrations(), (hit) => hit.body)).toEqual([
      { platform: "android_fcm", token: TOKEN_1, deviceLabel: "Android" },
    ]);

    // The server returns the same id for the same token, so a repeat enroll adds no row.
    current().enroll();
    await waitForRender({
      check: () => postedTokens().length === 2 && !current().enrolling,
      attempts: 50,
      label: "repeat enroll",
    });
    expect(Arr.map(current().registered, (device) => device.id)).toEqual([ANDROID_ID]);
    expect(Arr.map(current().devices, (device) => device.id)).toEqual([ANDROID_ID, EXISTING_ID]);
  });

  test("rotation replaces the previous row and an unchanged token does nothing", async () => {
    const fake = fakePush("granted", TOKEN_1);
    await render(fake.push);

    current().enroll();
    await waitForRender({
      check: () => current().registered.length === 1,
      attempts: 50,
      label: "enroll",
    });
    await waitForRender({ check: fake.watched, attempts: 50, label: "token listener" });

    fake.emit(TOKEN_1);
    fake.emit(TOKEN_2);
    await waitForRender({
      check: () => postedTokens().length === 2,
      attempts: 50,
      label: "rotation",
    });
    // The unchanged token was dropped before posting, so the second POST carries only the new token.
    expect(postedTokens()).toEqual([TOKEN_1, TOKEN_2]);
    await waitForRender({
      check: () => current().registered.length === 1 && current().registered[0]?.id === ROTATED_ID,
      attempts: 50,
      label: "rotated row",
    });
    expect(current().registered[0]).toEqual(androidView(ROTATED_ID));
    expect([...deviceIds]).toEqual([ROTATED_ID]);
    expect(Arr.map(registrations(), (hit) => hit.intent)).toEqual(["user", null]);
    expect(Arr.some(hits, (hit) => hit.method === "DELETE" && hit.intent !== null)).toBe(false);
  });

  test("rotation removes the old device from an already loaded settings list", async () => {
    const fake = fakePush("granted", TOKEN_1);
    await render(fake.push);
    current().enroll();
    await waitForRender({
      check: () => current().registered.length === 1 && fake.watched(),
      attempts: 50,
      label: "enroll and watch",
    });

    await render(fake.push, 1, [androidView(ANDROID_ID)]);
    expect(Arr.map(current().devices, (device) => device.id)).toEqual([ANDROID_ID]);

    fake.emit(TOKEN_2);
    await waitForRender({
      check: () => current().removed.has(ANDROID_ID) && current().registered[0]?.id === ROTATED_ID,
      attempts: 50,
      label: "rotated row after remount",
    });
    expect([...deviceIds]).toEqual([ROTATED_ID]);
    expect(Arr.map(registrations(), (hit) => hit.intent)).toEqual(["user", null]);
    expect(Arr.some(hits, (hit) => hit.method === "DELETE" && hit.intent !== null)).toBe(false);
    expect(Arr.map(current().devices, (device) => device.id)).toEqual([ROTATED_ID]);
  });

  test("restores a validated enrollment when the same account restarts", async () => {
    const original = fakePush("granted", TOKEN_1);
    await render(original.push);
    current().enroll();
    await waitForRender({ check: original.watched, attempts: 50 });

    await root.render(null);
    const restarted = fakePush("granted", TOKEN_2);
    await render(restarted.push);
    await waitForRender({ check: restarted.watched, attempts: 50 });
    // Rotation registers the new token before it deletes the old device.
    await waitForRender({
      check: () => postedTokens().length === 2 && deviceIds.size === 1,
      attempts: 50,
    });
    expect(postedTokens()).toEqual([TOKEN_1, TOKEN_2]);
    expect(restarted.calls.token).toBe(1);
    expect(restarted.calls.prompted).toBe(0);
    expect([...deviceIds]).toEqual([ROTATED_ID]);
    expect(Arr.map(registrations(), (hit) => hit.intent)).toEqual(["user", null]);
    expect(Arr.some(hits, (hit) => hit.method === "DELETE" && hit.intent !== null)).toBe(false);
  });

  test("a remotely revoked enrollment cannot refresh its token", async () => {
    const fake = fakePush("granted", TOKEN_1);
    await render(fake.push);
    current().enroll();
    await waitForRender({ check: fake.watched, attempts: 50 });

    deviceIds.clear();
    await render(fake.push, 1);
    expect(Arr.map(current().devices, (device) => device.id)).toEqual([EXISTING_ID]);
    current().remove(EXISTING_ID);
    await waitForRender({
      check: () => Arr.some(hits, (hit) => hit.method === "DELETE") && current().busyId === null,
      attempts: 50,
      label: "remove other device",
    });
    expect(Arr.some(hits, (hit) => hit.method === "DELETE" && hit.intent === "user")).toBe(true);
    expect(current().devices).toEqual([]);
    fake.emit(TOKEN_2);
    await waitForRender({ check: () => !fake.watched(), attempts: 50 });
    expect(postedTokens()).toEqual([TOKEN_1]);
    expect(current().devices).toEqual([]);
  });

  test("revoking the current device removes its row and stops the token listener", async () => {
    const fake = fakePush("granted", TOKEN_1);
    await render(fake.push);

    current().enroll();
    await waitForRender({
      check: () => current().registered.length === 1,
      attempts: 50,
      label: "enroll",
    });
    await waitForRender({ check: fake.watched, attempts: 50, label: "token listener" });

    current().remove(ANDROID_ID);
    await waitForRender({
      check: () => fake.calls.unsubscribed === 1,
      attempts: 50,
      label: "unsubscribe on revoke",
    });
    const revoked = Arr.filter(
      hits,
      (hit) => hit.method === "DELETE" && hit.path === `${PUSH_PATH}/${ANDROID_ID}`,
    );
    expect(revoked.length).toBe(1);
    expect(current().registered).toEqual([]);
    expect(Arr.map(current().devices, (device) => device.id)).toEqual([EXISTING_ID]);
    expect(fake.watched()).toBe(false);
  });

  test("leaving the account interrupts a pending enrollment", async () => {
    const fake = fakePush("granted", TOKEN_1);
    const permission = Deferred.makeUnsafe<PushPermission>();
    let requested = false;
    const pending: NativePush = {
      ...fake.push,
      requestPermission: Effect.sync(() => {
        requested = true;
      }).pipe(Effect.andThen(Deferred.await(permission))),
    };
    await render(pending);
    current().enroll();
    await waitForRender({ check: () => requested, attempts: 50 });

    accountId++;
    await render(pending);
    permission.pipe(Deferred.succeed<PushPermission>("granted"), Effect.runSync);
    await waitForRender({ check: () => !current().enrolling, attempts: 50 });
    expect(fake.calls.token).toBe(0);
    expect(postedTokens()).toEqual([]);
  });

  test("unmounting the provider unsubscribes the token listener", async () => {
    const fake = fakePush("granted", TOKEN_1);
    await render(fake.push);

    current().enroll();
    await waitForRender({
      check: () => current().registered.length === 1,
      attempts: 50,
      label: "enroll",
    });
    await waitForRender({ check: fake.watched, attempts: 50, label: "token listener" });
    expect(fake.calls.unsubscribed).toBe(0);

    await root.render(null);
    await waitForRender({
      check: () => fake.calls.unsubscribed === 1,
      attempts: 50,
      label: "unsubscribe",
    });
    expect(fake.watched()).toBe(false);
  });

  test("skips enrollment when the server exposes web-push only (transports.fcm is false)", async () => {
    fcmEnabled = false;
    const fake = fakePush("granted", TOKEN_1);
    await render(fake.push);

    current().enroll();
    await waitForRender({
      check: () => !current().enrolling && Arr.some(hits, (h) => h.path === VAPID_PATH),
      attempts: 50,
      label: "vapid check",
    });
    expect(fake.calls.prompted).toBe(0);
    expect(postedTokens()).toEqual([]);
  });

  test("revokeCurrent revokes the enrolled device on sign-out and tolerates server failure", async () => {
    const fake = fakePush("granted", TOKEN_1);
    await render(fake.push);

    current().enroll();
    await waitForRender({
      check: () => current().registered.length === 1,
      attempts: 50,
      label: "enroll",
    });

    await Effect.runPromise(currentEnrollment().revokeCurrent());
    await waitForRender({
      check: () => current().registered.length === 0,
      attempts: 50,
      label: "cleared after revoke",
    });
    const revoked = Arr.filter(
      hits,
      (hit) => hit.method === "DELETE" && hit.path === `${PUSH_PATH}/${ANDROID_ID}`,
    );
    expect(revoked).toHaveLength(1);
    expect(deviceIds.has(ANDROID_ID)).toBe(false);

    // Re-enroll, fail DELETE with 503, and verify revokeCurrent still resolves cleanly.
    current().enroll();
    await waitForRender({
      check: () => current().registered.length === 1,
      attempts: 50,
      label: "re-enroll",
    });
    revokeFails = true;
    await Effect.runPromise(currentEnrollment().revokeCurrent());
    await waitForRender({
      check: () => current().registered.length === 0,
      attempts: 50,
      label: "cleared after failed revoke",
    });
    expect(current().registered).toEqual([]);
  });

  test("reads platform and deviceLabel from NativePush and stays unsupported when accountId is null", async () => {
    const custom = fakePush("granted", TOKEN_1, {
      platform: "ios_apns",
      deviceLabel: "iPad Pro",
    });
    await render(custom.push);

    current().enroll();
    await waitForRender({
      check: () => current().registered.length === 1,
      attempts: 50,
      label: "custom enroll",
    });
    expect(Arr.map(registrations(), (hit) => hit.body)).toEqual([
      { platform: "ios_apns", token: TOKEN_1, deviceLabel: "iPad Pro" },
    ]);

    await root.render(
      <TestProviders>
        <SignedInTestSession origin={server.url.origin} userId={String(accountId)}>
          <ApiProvider token="tok" origin={server.url.origin}>
            <PushEnrollmentProvider push={custom.push} accountId={null}>
              <PushEnrollmentProbe
                sink={(enrollment) => {
                  latestEnrollment = enrollment;
                }}
              />
            </PushEnrollmentProvider>
          </ApiProvider>
        </SignedInTestSession>
      </TestProviders>,
    );
    expect(currentEnrollment().permission).toBe("unsupported");
  });
});
