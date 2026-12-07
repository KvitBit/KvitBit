import { afterEach, describe, expect, it as test } from "bun:test";
import { PushDeviceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import {
  enrollWebPush,
  PUSH_WORKER_URL,
  vapidKeyBytes,
  webPushDeviceLabel,
} from "../../src/app/notifications";
import * as Remote from "../../src/app/remote";
import * as Account from "../../src/page/settings/account.etsx";
import { mockWire, run } from "../public/wire";
import { ctxFor } from "../support";

const SUBSCRIPTION = { endpoint: "https://push.example/abc", keys: { p256dh: "p", auth: "a" } };
const TOKEN = '{"endpoint":"https://push.example/abc","keys":{"p256dh":"p","auth":"a"}}';

interface BrowserStub {
  readonly permission: NotificationPermission;
  readonly existing?: boolean;
}

const registered: string[] = [];
const calls = { register: registered, subscribe: 0 };
const restores: Array<() => void> = [];

const define = <V>(target: typeof globalThis | Navigator, key: string, value: V) => {
  const previous = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value, configurable: true, writable: true });
  restores.push(() =>
    previous === undefined
      ? Reflect.deleteProperty(target, key)
      : Object.defineProperty(target, key, previous),
  );
};

const stubBrowser = ({ permission, existing = false }: BrowserStub) => {
  let current = existing === true ? SUBSCRIPTION : null;
  const subscription = () => ({ toJSON: () => SUBSCRIPTION });
  const registration = {
    pushManager: {
      getSubscription: () => Promise.resolve(current === null ? null : subscription()),
      subscribe: () => {
        calls.subscribe += 1;
        current = SUBSCRIPTION;
        return Promise.resolve(subscription());
      },
    },
  };
  define(globalThis.navigator, "serviceWorker", {
    register: (url: string) => {
      calls.register.push(url);
      return Promise.resolve(registration);
    },
    ready: Promise.resolve(registration),
  });
  define(globalThis, "Notification", { requestPermission: () => Promise.resolve(permission) });
  define(globalThis, "PushManager", class {});
};

afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
  registered.length = 0;
  calls.subscribe = 0;
});

describe("web push enrollment", () => {
  test("labels the browser and decodes the base64url VAPID key", () => {
    expect(
      webPushDeviceLabel("Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"),
    ).toBe("Firefox · Linux");
    expect(
      webPushDeviceLabel(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0",
      ),
    ).toBe("Edge · Windows");
    expect(webPushDeviceLabel("curl/8")).toBe("Browser");
    expect(Array.from(vapidKeyBytes("-_8"))).toEqual([251, 255]);
  });

  test("reports unsupported browsers and denied permission without subscribing", async () => {
    expect(await Effect.runPromise(enrollWebPush("BPk"))).toEqual({ _tag: "Unsupported" });
    stubBrowser({ permission: "denied" });
    expect(await Effect.runPromise(enrollWebPush("BPk"))).toEqual({ _tag: "Denied" });
    expect(calls.register).toEqual([]);
  });

  test("registers the worker, subscribes once and reuses the subscription on retry", async () => {
    stubBrowser({ permission: "granted" });
    const first = await Effect.runPromise(enrollWebPush("BPk"));
    const second = await Effect.runPromise(enrollWebPush("BPk"));
    expect(first).toMatchObject({ _tag: "Subscribed", token: TOKEN });
    expect(second).toEqual(first);
    expect(calls.register).toEqual([PUSH_WORKER_URL, PUSH_WORKER_URL]);
    expect(calls.subscribe).toBe(1);
  });

  test("account settings enroll this browser through registerPushDevice without duplicates", async () => {
    stubBrowser({ permission: "granted", existing: true });
    const route: Account.Route = { _tag: "Account", tab: "notifications" };
    const ctx = ctxFor({ route, locale: "en" });
    const started = Account.init(route, ctx).model;
    const seqOf = (r: Remote.Remote<unknown>) => (r._tag === "Idle" ? 0 : r.seq);
    const enabled = Arr.reduce(
      [
        Account.Message.GotPushStatus({
          seq: seqOf(started.push.status),
          data: { enabled: true, publicKey: "BPk", transports: { fcm: false, webPush: true } },
        }),
        Account.Message.GotPushDevices({ seq: seqOf(started.push.devices), data: { devices: [] } }),
      ],
      started,
      (model, message) => Account.update(model, message, ctx).model,
    );

    const device = {
      id: PushDeviceId.make("0190a0a0-0000-7000-8000-000000000002"),
      platform: "web_push" as const,
      deviceLabel: "Browser",
      lastSeenAt: "2026-12-04T10:00:00Z",
    };
    const bodies: unknown[] = [];
    const fetch = mockWire(async (request) => {
      bodies.push(await request.json());
      return Response.json(device);
    });
    try {
      const enroll = async (from: Account.Model) => {
        const clicked = Account.update(from, Account.Message.ClickedEnrollPush(), ctx);
        expect(clicked.model.push.enrolling).toBe(true);
        expect(
          Account.update(clicked.model, Account.Message.ClickedEnrollPush(), ctx).commands,
        ).toBeUndefined();
        const reply = await run(clicked.commands?.[0]);
        expect(reply._tag).toBe("EnrolledPushDevice");
        return Account.update(clicked.model, reply, ctx).model;
      };
      const model = await enroll(await enroll(enabled));
      expect(model.push.enrolling).toBe(false);
      expect(Remote.dataOf(model.push.devices)?.devices).toEqual([device]);
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).toMatchObject({
        platform: "web_push",
        token: TOKEN,
      });
    } finally {
      fetch.mockRestore();
    }

    for (const restore of restores.splice(0).reverse()) restore();
    stubBrowser({ permission: "denied" });
    const clicked = Account.update(enabled, Account.Message.ClickedEnrollPush(), ctx);
    const reply = await run(clicked.commands?.[0]);
    const denied = Account.update(clicked.model, reply, ctx).model;
    expect(denied.push.enrollIssue).toBe("denied");
    expect(denied.push.enrolling).toBe(false);
  });
});
