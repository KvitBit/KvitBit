import { afterEach, describe, expect, test } from "bun:test";
import {
  type CapturePushSender,
  layerCapturePush,
  makeCapturePushSender,
} from "@kvitbit/adapters/push";
import { PushDevices as PushDevicesBody, PushDeviceView } from "@kvitbit/api-contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { captureAnalytics } from "../analytics-fixture";
import { as, type Harness, makeHarness, type TestUser } from "./harness";

const decodeView = Fn.flow(Schema.decodeUnknownEffect(PushDeviceView), Effect.runSync);
const decodeList = Fn.flow(Schema.decodeUnknownEffect(PushDevicesBody), Effect.runSync);
const Json = Schema.fromJsonString(Schema.Json);
const encodeBody = (value: Schema.Json) => Effect.runSync(Schema.encodeEffect(Json)(value));
const parseJson = (text: string) => Effect.runSync(Schema.decodeEffect(Json)(text));
const HEX64 = /^[0-9a-f]{64}$/;
const MISSING = "01900000-0000-7000-8000-0000000000ff";

let h: Harness;
let olga: TestUser;
let petr: TestUser;
let capture: CapturePushSender;

// push_devices.user_id references auth.user, which the fake principal resolver never writes.
const authUser = (user: TestUser) =>
  h.run(
    SqlClient.SqlClient.pipe(
      Effect.service,
      Effect.flatMap(
        (sql) =>
          sql`INSERT INTO auth."user" (id, name, email) VALUES (${user.id}, ${user.name}, ${user.email})`,
      ),
    ),
  );

const start = async (enabled: boolean, analytics = captureAnalytics()) => {
  capture = Effect.runSync(makeCapturePushSender("BVAPIDPUBLICKEY"));
  h = enabled
    ? makeHarness({ pushSender: layerCapturePush(capture), analytics: analytics.layer })
    : makeHarness();
  olga = h.addUser("Olga");
  petr = h.addUser("Petr");
  await authUser(olga);
  await authUser(petr);
};

afterEach(async () => {
  await h.dispose();
});

const call = (
  path: string,
  init: { readonly method?: string; readonly body?: string } = {},
  user: TestUser = olga,
) =>
  h.fetch(`/api/v1${path}`, {
    ...init,
    headers: { ...as.mobile(user), "content-type": "application/json" },
  });

const register = (token: string, user: TestUser = olga, platform = "android_fcm") =>
  call(
    "/account/push-devices",
    { method: "POST", body: encodeBody({ platform, token, deviceLabel: "Pixel 9" }) },
    user,
  );

describe("push devices (session only)", () => {
  test("register returns a token-free view; re-registering the token refreshes the same row", async () => {
    await start(true);
    const res = await register("fcm-secret-token");
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain("fcm-secret-token");
    const view = decodeView(parseJson(raw));
    expect(view).toMatchObject({ platform: "android_fcm", deviceLabel: "Pixel 9" });
    const again = decodeView(await (await register("fcm-secret-token")).json());
    expect(again.id).toBe(view.id);

    const list = await call("/account/push-devices");
    const listText = await list.text();
    expect(listText).not.toContain("fcm-secret-token");
    expect(Arr.map(decodeList(parseJson(listText)).devices, (d) => d.id)).toEqual([view.id]);

    // Stored encrypted with a hash, never in clear.
    const rows = await h.run(
      SqlClient.SqlClient.pipe(
        Effect.service,
        Effect.flatMap(
          (sql) => sql<{
            token_ciphertext: string;
            token_hash: string;
          }>`
          SELECT token_ciphertext, token_hash FROM push_devices`,
        ),
      ),
    );
    expect(rows).toHaveLength(1);
    expect(Str.startsWith("v1:")(rows[0]?.token_ciphertext ?? "")).toBe(true);
    expect(rows[0]?.token_hash).toMatch(HEX64);
  });

  test("devices are per user; another user's device is 404 to revoke and test", async () => {
    await start(true);
    const view = decodeView(await (await register("olga-token")).json());
    const petrList = decodeList(await (await call("/account/push-devices", {}, petr)).json());
    expect(petrList.devices).toEqual([]);
    const del = await call(`/account/push-devices/${view.id}`, { method: "DELETE" }, petr);
    expect(del.status).toBe(404);
    const testRes = await call(`/account/push-devices/${view.id}/test`, { method: "POST" }, petr);
    expect(testRes.status).toBe(404);
    expect((await call(`/account/push-devices/${MISSING}`, { method: "DELETE" })).status).toBe(404);
  });

  test("revoke removes the device from the list; a second revoke is 404", async () => {
    await start(true);
    const view = decodeView(await (await register("tok")).json());
    const del = await call(`/account/push-devices/${view.id}`, { method: "DELETE" });
    expect(del.status).toBe(204);
    const list = decodeList(await (await call("/account/push-devices")).json());
    expect(list.devices).toEqual([]);
    const again = await call(`/account/push-devices/${view.id}`, { method: "DELETE" });
    expect(again.status).toBe(404);
  });

  test("test push sends a localized, PII-free message to the decrypted token", async () => {
    await start(true);
    const view = decodeView(await (await register("tok-123")).json());
    const res = await call(`/account/push-devices/${view.id}/test`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sent: true });
    const [sent] = await Effect.runPromise(capture.captured);
    expect(sent?.message.token).toBe("tok-123");
    expect(sent?.message.platform).toBe("android_fcm");
    expect(sent?.message.data).toMatchObject({ resourceType: null, resourceId: null });
  });

  test("VAPID key reports the transport state", async () => {
    await start(true);
    const on = await call("/push/vapid-public-key");
    expect(await on.json()).toEqual({
      enabled: true,
      publicKey: "BVAPIDPUBLICKEY",
      transports: { fcm: true, webPush: true },
    });
    await h.dispose();
    await start(false);
    const off = await call("/push/vapid-public-key");
    expect(await off.json()).toEqual({
      enabled: false,
      publicKey: null,
      transports: { fcm: false, webPush: false },
    });
  });

  test("a Web Push endpoint outside the known push services is 422", async () => {
    await start(true);
    const token = encodeBody({
      endpoint: "https://10.0.0.5/internal",
      keys: { p256dh: "x", auth: "x" },
    });
    const res = await register(token, olga, "web_push");
    expect(res.status).toBe(422);
  });

  test("register is 422 while push is disabled", async () => {
    await start(false);
    const res = await register("tok");
    expect(res.status).toBe(422);
  });

  test("API keys are refused (session only)", async () => {
    await start(true);
    const workspaceId = (await h.createWorkspace(olga)).workspaceId;
    const headers = as.apiKey(olga, workspaceId, ["documents:read"]);
    const routes = [
      "GET /account/push-devices",
      "POST /account/push-devices",
      `DELETE /account/push-devices/${MISSING}`,
      `POST /account/push-devices/${MISSING}/test`,
      "GET /push/vapid-public-key",
    ];
    const statuses = await Promise.all(
      Arr.map(routes, async (route) => {
        const [method, path] = Str.split(" ")(route);
        const res = await h.fetch(`/api/v1${path}`, { method, headers });
        return `${route} ${res.status}`;
      }),
    );
    expect(statuses).toEqual(Arr.map(routes, (route) => `${route} 401`));
  });
});

test("only explicit push enrollment and removal count, excluding restore and rotation", async () => {
  const analytics = captureAnalytics();
  await start(true, analytics);
  const headers = {
    ...as.mobile(olga),
    "content-type": "application/json",
    "x-kvitbit-push-intent": "user",
  };
  const base = "/api/v1/account/push-devices";
  const first = await h.fetch(base, {
    headers,
    method: "POST",
    body: encodeBody({ platform: "android_fcm", token: "original", deviceLabel: "Pixel 9" }),
  });
  const device = decodeView(await first.json());
  expect(decodeView(await (await register("original")).json()).id).toBe(device.id);
  const rotated = decodeView(await (await register("rotated")).json());
  expect((await call(`/account/push-devices/${device.id}`, { method: "DELETE" })).status).toBe(204);
  expect((await h.fetch(`${base}/${rotated.id}`, { method: "DELETE", headers })).status).toBe(204);
  expect(Arr.map(analytics.capture.mock.calls, ([message]) => message.event)).toEqual([
    "push_device_registered",
    "push_device_revoked",
  ]);
});
