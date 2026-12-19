import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
  NotificationPreferences,
  PersonalWebhookView,
  WebhookView,
  WorkspaceNotificationPreferences,
} from "@kvitbit/api-contract";
import { WebhookDeliveryId, WorkspaceId } from "@kvitbit/domain/contract";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import { NOTIFICATION_CHANNELS, overrideRows } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { ReactNode } from "react";
import { makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { ApiProvider } from "../../runtime/api-provider-view";
import { ApiContext } from "../../runtime/api-runtime";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { SignedInTestSession, TestProviders } from "../../testing/providers";

mock.module("expo-router", () => expoRouterStandIn());

const { OverridesProbe, PersonalWebhooksProbe, TimingProbe, WebhooksProbe } = await import(
  "../../testing/notification-probes"
);
type Probed<P> = P extends { readonly sink: (value: infer V) => void } ? V : never;

const WS = WorkspaceId.make("0193a0b0-0000-7000-8000-0000000000bb");
const HOOK_ID = "0193a0b0-0000-7000-8000-0000000000d1";
const PERSONAL_HOOK_ID = "0193a0b0-0000-7000-8000-0000000000f1";
const DELIVERY_ID_1 = "0193a0b0-0000-7000-8000-0000000000e1";
const DELIVERY_ID_2 = "0193a0b0-0000-7000-8000-0000000000e2";
const DELIVERY_ID_3 = "0193a0b0-0000-7000-8000-0000000000e3";
const GRACE_UNTIL = "2026-12-01T10:00:00Z";

const prefsJson = (timeZone: string) =>
  ({
    preferences: [
      {
        topic: "member.joined",
        channel: "email",
        enabled: true,
        mandatory: false,
        digestMode: "instant",
      },
    ],
    timeZone,
    quietHours: { enabled: false, start: "22:00", end: "07:00" },
  }) as const;

const workspacePrefsJson = (inherited: boolean) =>
  ({
    preferences: [
      {
        topic: "member.joined",
        channel: "email",
        enabled: false,
        mandatory: false,
        digestMode: "instant",
        inherited,
      },
    ],
  }) as const;

const hookJson = (enabled: boolean, previousSecretExpiresAt: string | null = null) =>
  ({
    id: HOOK_ID,
    name: "CI",
    url: "https://example.test/hook",
    topics: ["member.joined"],
    enabled,
    previousSecretExpiresAt,
    lastDeliveredAt: null,
    lastError: null,
    createdAt: "2026-11-30T10:00:00Z",
  }) as const;

const personalHookJson = (
  opts: {
    readonly enabled?: boolean;
    readonly name?: string;
    readonly previousSecretExpiresAt?: string | null;
    readonly workspaceFilterIds?: ReadonlyArray<string> | null;
  } = {},
) =>
  ({
    id: PERSONAL_HOOK_ID,
    name: opts.name ?? "Personal",
    url: "https://example.test/personal",
    workspaceFilterIds: opts.workspaceFilterIds ?? null,
    topics: ["member.joined"],
    enabled: opts.enabled ?? true,
    previousSecretExpiresAt: opts.previousSecretExpiresAt ?? null,
    lastDeliveredAt: null,
    lastError: null,
    createdAt: "2026-11-30T10:00:00Z",
    updatedAt: "2026-11-30T10:00:00Z",
  }) as const;

const deliveryJson = (id: string, redeliveredFromId: string | null = null) =>
  ({
    id,
    eventId: "evt_1",
    topic: "member.joined",
    status: "delivered",
    httpStatus: 200,
    attempt: 1,
    durationMs: 42,
    error: null,
    redeliveredFromId,
    deliveredAt: "2026-11-30T10:00:00Z",
    createdAt: "2026-11-30T10:00:00Z",
  }) as const;

const requests: Array<{ readonly line: string; readonly body: string }> = [];
let failNext = false;
let unavailable = false;
let holdPatch: Deferred.Deferred<void> | null = null;

const respondPersonalWebhook = (req: Request, path: string): Response => {
  if (Str.endsWith("/rotate-secret")(path))
    return Response.json({
      webhook: personalHookJson({ previousSecretExpiresAt: GRACE_UNTIL }),
      secret: "pwhsec_2",
      previousSecretExpiresAt: GRACE_UNTIL,
    });
  if (Str.endsWith("/expire-previous-secret")(path))
    return Response.json(personalHookJson({ previousSecretExpiresAt: null }));
  if (Str.endsWith("/redeliver")(path))
    return Response.json({ delivery: deliveryJson(DELIVERY_ID_3, DELIVERY_ID_1) });
  if (Str.endsWith("/deliveries")(path)) {
    const cursor = new URL(req.url).searchParams.get("cursor");
    return cursor === null
      ? Response.json({ items: [deliveryJson(DELIVERY_ID_1)], nextCursor: "p2" })
      : Response.json({ items: [deliveryJson(DELIVERY_ID_2)], nextCursor: null });
  }
  if (Str.endsWith("/test")(path))
    return Response.json({ delivered: true, status: 204, error: null });
  if (req.method === "POST")
    return Response.json({ webhook: personalHookJson(), secret: "pwhsec_1" });
  if (req.method === "PATCH")
    return Response.json(personalHookJson({ name: "Renamed", enabled: false }));
  if (req.method === "DELETE") return new Response(null, { status: 204 });
  return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
};

const respond = async (req: Request, path: string, body: string): Promise<Response> => {
  if (holdPatch !== null && req.method === "PATCH") {
    await Deferred.await(holdPatch).pipe(Effect.runPromise);
  }
  if (unavailable) {
    return Response.json({ _tag: "Unavailable" }, { status: 503 });
  }
  if (failNext) {
    failNext = false;
    return Response.json({ _tag: "Unavailable" }, { status: 503 });
  }
  if (Str.includes("/notifications/webhooks")(path)) return respondPersonalWebhook(req, path);
  if (Str.endsWith("/account/notification-preferences")(path))
    return Response.json(prefsJson("UTC"));
  if (Str.endsWith("/notification-preferences")(path))
    return Response.json(workspacePrefsJson(Str.includes("inherit")(body)));
  if (Str.endsWith("/rotate-secret")(path))
    return Response.json({
      webhook: hookJson(true, GRACE_UNTIL),
      secret: "whsec_2",
      previousSecretExpiresAt: GRACE_UNTIL,
    });
  if (Str.endsWith("/expire-previous-secret")(path)) return Response.json(hookJson(true, null));
  if (Str.endsWith("/redeliver")(path))
    return Response.json({ delivery: deliveryJson(DELIVERY_ID_3, DELIVERY_ID_1) });
  if (Str.endsWith("/deliveries")(path)) {
    const cursor = new URL(req.url).searchParams.get("cursor");
    return cursor === null
      ? Response.json({ items: [deliveryJson(DELIVERY_ID_1)], nextCursor: "c2" })
      : Response.json({ items: [deliveryJson(DELIVERY_ID_2)], nextCursor: null });
  }
  if (Str.endsWith("/test")(path))
    return Response.json({ delivered: false, status: 500, error: "boom" });
  if (req.method === "POST") return Response.json({ webhook: hookJson(true), secret: "whsec_1" });
  if (req.method === "PATCH") return Response.json(hookJson(false));
  if (req.method === "DELETE") return new Response(null, { status: 204 });
  return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
};

const decode = <S extends Schema.Decoder<unknown>>(schema: S, input: S["Encoded"]): S["Type"] =>
  Schema.decodeEffect(schema)(input).pipe(Effect.runSync);

describe("notification settings hooks against a stub API", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        const body = await req.text();
        requests.push({ line: `${req.method} ${path}`, body });
        return respond(req, path, body);
      },
    });
  });
  afterAll(() => {
    server.stop(true);
  });
  const within = (node: ReactNode) => (
    <TestProviders>
      <SignedInTestSession origin={server.url.origin}>
        <ApiProvider token="tok" origin={server.url.origin}>
          {node}
        </ApiProvider>
      </SignedInTestSession>
    </TestProviders>
  );
  const sent = (fragment: string) => Arr.some(requests, (r) => Str.includes(fragment)(r.line));

  test("useNotificationTiming saves a zone, reverts on failure and rejects a bad quiet time", async () => {
    let timing: Probed<Parameters<typeof TimingProbe>[0]> | undefined;
    const current = () => {
      if (timing === undefined) throw new Error("timing not rendered");
      return timing;
    };
    const loaded = decode(NotificationPreferences, prefsJson("Europe/Prague"));
    await root.render(
      within(
        <TimingProbe
          loaded={loaded}
          sink={(v) => {
            timing = v;
          }}
        />,
      ),
    );

    current().setTimeZone("UTC");
    await waitForRender({ check: () => current().prefs.timeZone === "UTC", attempts: 50 });
    await waitForRender({ check: () => sent("/account/notification-preferences"), attempts: 50 });
    expect(requests.at(-1)?.body).toContain('"timeZone":"UTC"');

    failNext = true;
    current().setDigest("member.joined", "daily");
    await waitForRender({ check: () => current().error !== null, attempts: 50, label: "revert" });
    expect(current().prefs.preferences[0]?.digestMode).toBe("instant");
    // The failed digest reverts only itself; the saved zone stays.
    expect(current().prefs.timeZone).toBe("UTC");
    // The probe's email toggle is off, so the digest PATCH must not switch email back on.
    current().setDigest("member.joined", "weekly");
    await waitForRender({
      check: () => Str.includes("weekly")(requests.at(-1)?.body ?? ""),
      attempts: 50,
    });
    expect(requests.at(-1)?.body).toContain('"enabled":false');

    const before = requests.length;
    current().commitQuiet({ enabled: true, start: "25:00", end: "07:00" });
    await waitForRender({ check: () => current().quietError !== null, attempts: 50 });
    expect(requests.length).toBe(before);
    current().commitQuiet({ enabled: true, start: "22:00", end: "07:00" });
    await waitForRender({ check: () => requests.length > before, attempts: 50 });
    expect(current().quietError).toBeNull();
    expect(requests.at(-1)?.body).toContain('"quietHours"');
  });

  test("useNotificationTiming keeps edited quiet hours on failure for retry and turns off despite a bad draft", async () => {
    let timing: Probed<Parameters<typeof TimingProbe>[0]> | undefined;
    const current = () => {
      if (timing === undefined) throw new Error("timing not rendered");
      return timing;
    };
    const loaded = decode(NotificationPreferences, prefsJson("Europe/Prague"));
    await root.render(
      within(
        <TimingProbe
          key="quiet"
          loaded={loaded}
          sink={(v) => {
            timing = v;
          }}
        />,
      ),
    );
    failNext = true;
    current().commitQuiet({ enabled: true, start: "22:00", end: "07:00" });
    await waitForRender({ check: () => current().error !== null, attempts: 50 });
    expect(current().quiet).toEqual({ enabled: true, start: "22:00", end: "07:00" });
    expect(current().prefs.quietHours.enabled).toBe(false);
    expect(current().quietAutosave.state.status._tag).toBe("Failed");

    const beforeRetry = requests.length;
    current().quietAutosave.retry();
    await waitForRender({ check: () => requests.length > beforeRetry, attempts: 50 });
    await waitForRender({
      check: () => current().quietAutosave.state.status._tag === "Saved",
      attempts: 50,
    });
    expect(requests.at(-1)?.body).toContain(
      '"quietHours":{"enabled":true,"start":"22:00","end":"07:00"}',
    );

    current().commitQuiet({ enabled: true, start: "21:00", end: "06:00" });
    await waitForRender({ check: () => current().error === null, attempts: 50 });
    current().editQuiet({ enabled: true, start: "2", end: "06:00" });
    await waitForRender({ check: () => current().quiet.start === "2", attempts: 50 });
    const before = requests.length;
    current().commitQuiet({ enabled: false, start: "2", end: "06:00" });
    await waitForRender({ check: () => requests.length > before, attempts: 50 });
    expect(requests.at(-1)?.body).toContain(
      '"quietHours":{"enabled":false,"start":"21:00","end":"06:00"}',
    );
    expect(current().quietError).toBeNull();
  });

  test("useWorkspaceOverrides overrides a cell and resets it to inherit", async () => {
    let overrides: Probed<Parameters<typeof OverridesProbe>[0]> | undefined;
    const current = () => {
      if (overrides === undefined) throw new Error("overrides not rendered");
      return overrides;
    };
    const loaded = overrideRows({
      prefs: decode(WorkspaceNotificationPreferences, workspacePrefsJson(true)),
      channels: NOTIFICATION_CHANNELS,
    });
    await root.render(
      within(
        <OverridesProbe
          workspaceId={WS}
          loaded={loaded}
          sink={(v) => {
            overrides = v;
          }}
        />,
      ),
    );
    const emailCell = () =>
      Arr.findFirst(current().rows, (r) => r.topic === "member.joined").pipe(
        Option.flatMap((row) => Arr.findFirst(row.cells, (c) => c.channel === "email")),
        Option.getOrUndefined,
      );
    const beforeToggle = requests.length;
    current().toggle({ topic: "member.joined", channel: "email" }, true);
    await waitForRender({
      check: () => requests.length > beforeToggle && emailCell()?.inherited === false,
      attempts: 50,
    });
    expect(sent(`PATCH /api/v1/workspaces/${WS}/notification-preferences`)).toBe(true);

    const beforeReset = requests.length;
    current().reset({ topic: "member.joined", channel: "email" });
    await waitForRender({
      check: () => requests.length > beforeReset && emailCell()?.inherited === true,
      attempts: 50,
    });
    expect(requests.at(-1)?.body).toContain('"inherit":true');
  });

  test("useWebhooks creates with a one-time secret, toggles, tests and deletes", async () => {
    let hooks: Probed<Parameters<typeof WebhooksProbe>[0]> | undefined;
    const current = () => {
      if (hooks === undefined) throw new Error("webhooks not rendered");
      return hooks;
    };
    await root.render(
      within(
        <WebhooksProbe
          workspaceId={WS}
          loaded={[]}
          sink={(v) => {
            hooks = v;
          }}
        />,
      ),
    );
    current().openDraft();
    await waitForRender({ check: () => current().draft !== null, attempts: 50 });
    current().editDraft({
      name: "CI",
      url: "https://example.test/hook",
      topics: ["member.joined"],
    });
    await waitForRender({ check: () => current().draft?.name === "CI", attempts: 50 });
    current().create();
    await waitForRender({ check: () => current().secret === "whsec_1", attempts: 50 });
    expect(current().webhooks.length).toBe(1);
    expect(current().draft).toBeNull();
    current().dismissSecret();

    const id = decode(WebhookView, hookJson(true)).id;
    current().setEnabled(id, false);
    await waitForRender({ check: () => current().webhooks[0]?.enabled === false, attempts: 50 });

    current().test(id);
    await waitForRender({ check: () => current().notice !== null, attempts: 50 });
    expect(current().notice).toEqual({ id, delivered: false, status: 500, error: "boom" });

    current().remove(id);
    await waitForRender({ check: () => current().webhooks.length === 0, attempts: 50 });
    expect(current().secret).toBeNull();

    failNext = true;
    current().test(id);
    await waitForRender({ check: () => current().error !== null, attempts: 50 });
  });

  test("useWebhooks rotates secret, expires previous secret, pages deliveries and redelivers", async () => {
    let hooks: Probed<Parameters<typeof WebhooksProbe>[0]> | undefined;
    const current = () => {
      if (hooks === undefined) throw new Error("webhooks not rendered");
      return hooks;
    };
    const loaded = decode(WebhookView, hookJson(true));
    await root.render(
      within(
        <WebhooksProbe
          key="rotate-deliveries"
          workspaceId={WS}
          loaded={[loaded]}
          sink={(v) => {
            hooks = v;
          }}
        />,
      ),
    );

    current().openRotate(loaded.id);
    await waitForRender({ check: () => current().rotatingId === loaded.id, attempts: 50 });
    current().setRotateGraceSeconds(3600);
    await waitForRender({ check: () => current().rotateGraceSeconds === 3600, attempts: 50 });
    current().rotateSecret(loaded.id);
    await waitForRender({ check: () => current().secret === "whsec_2", attempts: 50 });
    expect(current().rotatingId).toBeNull();
    expect(current().webhooks[0]?.previousSecretExpiresAt).toBe(GRACE_UNTIL);
    expect(requests.at(-1)?.body).toContain('"gracePeriodSeconds":3600');

    current().expirePreviousSecret(loaded.id);
    await waitForRender({
      check: () => current().webhooks[0]?.previousSecretExpiresAt === null,
      attempts: 50,
    });

    current().toggleDeliveries(loaded.id);
    await waitForRender({ check: () => current().deliveries.items.length === 1, attempts: 50 });
    expect(current().deliveries.nextCursor).toBe("c2");
    current().loadMoreDeliveries();
    await waitForRender({ check: () => current().deliveries.items.length === 2, attempts: 50 });
    expect(current().deliveries.nextCursor).toBeNull();

    current().redeliver(loaded.id, WebhookDeliveryId.make(DELIVERY_ID_1));
    await waitForRender({ check: () => current().deliveries.items.length === 3, attempts: 50 });
    expect(current().deliveries.items[0]?.id).toBe(WebhookDeliveryId.make(DELIVERY_ID_3));
    expect(current().deliveries.notice?.delivered).toBe(true);
  });

  test("usePersonalWebhooks creates, edits, toggles, tests, rotates, expires, redelivers and deletes", async () => {
    let hooks: Probed<Parameters<typeof PersonalWebhooksProbe>[0]> | undefined;
    const current = () => {
      if (hooks === undefined) throw new Error("personal webhooks not rendered");
      return hooks;
    };
    await root.render(
      within(
        <PersonalWebhooksProbe
          loaded={[]}
          sink={(v) => {
            hooks = v;
          }}
        />,
      ),
    );
    current().openDraft();
    await waitForRender({ check: () => current().draft !== null, attempts: 50 });
    current().editDraft({
      name: "Personal",
      url: "https://example.test/personal",
      topics: ["member.joined"],
      workspaceFilterIds: [WS],
      enabled: true,
    });
    await waitForRender({ check: () => current().draft?.name === "Personal", attempts: 50 });
    current().create();
    await waitForRender({ check: () => current().secret === "pwhsec_1", attempts: 50 });
    expect(current().webhooks.length).toBe(1);
    current().dismissSecret();

    const loaded = decode(PersonalWebhookView, personalHookJson());
    current().openEdit(loaded);
    await waitForRender({ check: () => current().editingId === loaded.id, attempts: 50 });
    current().saveEdit();
    await waitForRender({ check: () => current().webhooks[0]?.name === "Renamed", attempts: 50 });

    current().test(loaded.id);
    await waitForRender({ check: () => current().notice?.delivered === true, attempts: 50 });

    current().rotateSecret(loaded.id, 0);
    await waitForRender({ check: () => current().secret === "pwhsec_2", attempts: 50 });
    expect(current().webhooks[0]?.previousSecretExpiresAt).toBe(GRACE_UNTIL);

    current().expirePreviousSecret(loaded.id);
    await waitForRender({
      check: () => current().webhooks[0]?.previousSecretExpiresAt === null,
      attempts: 50,
    });

    current().toggleDeliveries(loaded.id);
    await waitForRender({ check: () => current().deliveries.items.length === 1, attempts: 50 });
    current().loadMoreDeliveries();
    await waitForRender({ check: () => current().deliveries.items.length === 2, attempts: 50 });
    current().redeliver(loaded.id, WebhookDeliveryId.make(DELIVERY_ID_1));
    await waitForRender({ check: () => current().deliveries.items.length === 3, attempts: 50 });

    current().remove(loaded.id);
    await waitForRender({ check: () => current().webhooks.length === 0, attempts: 50 });
    expect(current().deliveries.openId).toBeNull();
  });

  test("useNotificationTiming keeps optimistic timezone and quiet hours when queued offline", async () => {
    const api = makeSessionApiRunner({
      origin: server.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "timing-offline-test",
    });
    let timing: Probed<Parameters<typeof TimingProbe>[0]> | undefined;
    const current = () => {
      if (timing === undefined) throw new Error("timing not rendered");
      return timing;
    };
    const loaded = decode(NotificationPreferences, prefsJson("Europe/Prague"));
    try {
      unavailable = true;
      await root.render(
        <TestProviders>
          <ApiContext.Provider value={api}>
            <TimingProbe
              key="timing-offline"
              loaded={loaded}
              sink={(v) => {
                timing = v;
              }}
            />
          </ApiContext.Provider>
        </TestProviders>,
      );

      current().setTimeZone("UTC");
      current().commitQuiet({ enabled: true, start: "22:00", end: "07:00" });
      await waitForRender({
        check: () => current().quietAutosave.state.status._tag === "WaitingToSync",
        attempts: 100,
        label: "quiet hours queued",
      });
      expect(current().prefs.timeZone).toBe("UTC");
      expect(current().prefs.quietHours).toEqual({ enabled: true, start: "22:00", end: "07:00" });
      expect(current().error).toBeNull();
      const outbox = await api.store((store) => store.outbox({ _tag: "Account" }));
      if (outbox._tag === "Err") throw new Error(outbox.error._tag);
      expect(Arr.map(outbox.value, (row) => row.kind)).toContain("notifications.updatePreferences");
    } finally {
      unavailable = false;
      await root.render(null);
      await api.dispose();
    }
  });

  test("useWorkspaceOverrides updates optimistically, rolls back on failure, and keeps queued edits offline", async () => {
    let overrides: Probed<Parameters<typeof OverridesProbe>[0]> | undefined;
    const current = () => {
      if (overrides === undefined) throw new Error("overrides not rendered");
      return overrides;
    };
    const emailCell = () =>
      Arr.findFirst(current().rows, (r) => r.topic === "member.joined").pipe(
        Option.flatMap((row) => Arr.findFirst(row.cells, (c) => c.channel === "email")),
        Option.getOrUndefined,
      );
    const loaded = overrideRows({
      prefs: decode(WorkspaceNotificationPreferences, workspacePrefsJson(true)),
      channels: NOTIFICATION_CHANNELS,
    });

    // 1. Optimistic flip while PATCH is in flight, then rollback on failure.
    const gate = Deferred.makeUnsafe<void>();
    holdPatch = gate;
    failNext = true;
    try {
      await root.render(
        within(
          <OverridesProbe
            key="overrides-optimistic"
            workspaceId={WS}
            loaded={loaded}
            sink={(v) => {
              overrides = v;
            }}
          />,
        ),
      );
      expect(emailCell()?.enabled).toBe(false);
      expect(emailCell()?.inherited).toBe(true);

      current().toggle({ topic: "member.joined", channel: "email" }, true);
      await waitForRender({
        check: () => emailCell()?.enabled === true && emailCell()?.inherited === false,
        attempts: 50,
        label: "optimistic override while PATCH in flight",
      });

      Deferred.succeed(gate, undefined).pipe(Effect.runSync);
      await waitForRender({
        check: () => current().error !== null && emailCell()?.enabled === false,
        attempts: 100,
        label: "failed override rolled back",
      });
      expect(emailCell()?.inherited).toBe(true);
    } finally {
      holdPatch = null;
      Deferred.succeed(gate, undefined).pipe(Effect.runSync);
    }

    // 2. Offline queued override keeps optimistic cell without error.
    const api = makeSessionApiRunner({
      origin: server.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "overrides-offline-test",
    });
    try {
      unavailable = true;
      await root.render(
        <TestProviders>
          <ApiContext.Provider value={api}>
            <OverridesProbe
              key="overrides-offline"
              workspaceId={WS}
              loaded={loaded}
              sink={(v) => {
                overrides = v;
              }}
            />
          </ApiContext.Provider>
        </TestProviders>,
      );
      const beforeRequests = requests.length;
      current().toggle({ topic: "member.joined", channel: "email" }, true);
      await waitForRender({
        check: () => requests.length > beforeRequests,
        attempts: 100,
        label: "queued workspace override sent",
      });
      const outbox = await api.store((store) =>
        store.outbox({ _tag: "Workspace", workspaceId: WS }),
      );
      if (outbox._tag === "Err") throw new Error(outbox.error._tag);
      expect(Arr.map(outbox.value, (row) => row.kind)).toContain(
        "workspaceNotifications.updatePreferences",
      );
      expect(emailCell()?.enabled).toBe(true);
      expect(emailCell()?.inherited).toBe(false);
      expect(current().error).toBeNull();
    } finally {
      unavailable = false;
      await root.render(null);
      await api.dispose();
    }
  });

  test("useWebhooks toggles enabled optimistically without busy lock, rolls back on failure, and keeps queued state offline", async () => {
    let hooks: Probed<Parameters<typeof WebhooksProbe>[0]> | undefined;
    const current = () => {
      if (hooks === undefined) throw new Error("webhooks not rendered");
      return hooks;
    };
    const loadedHook = decode(WebhookView, hookJson(true));

    // 1. Optimistic flip without busy lock while PATCH is in flight, then rollback on failure.
    const gate = Deferred.makeUnsafe<void>();
    holdPatch = gate;
    failNext = true;
    try {
      await root.render(
        within(
          <WebhooksProbe
            key="webhooks-optimistic"
            workspaceId={WS}
            loaded={[loadedHook]}
            sink={(v) => {
              hooks = v;
            }}
          />,
        ),
      );
      current().setEnabled(loadedHook.id, false);
      await waitForRender({
        check: () => current().webhooks[0]?.enabled === false,
        attempts: 50,
        label: "optimistic webhook disable while PATCH in flight",
      });
      expect(current().busy).toBeNull();

      Deferred.succeed(gate, undefined).pipe(Effect.runSync);
      await waitForRender({
        check: () => current().error !== null && current().webhooks[0]?.enabled === true,
        attempts: 100,
        label: "failed webhook toggle rolled back",
      });
    } finally {
      holdPatch = null;
      Deferred.succeed(gate, undefined).pipe(Effect.runSync);
    }

    // 2. Offline queued toggle keeps optimistic state without error.
    const api = makeSessionApiRunner({
      origin: server.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "webhooks-offline-test",
    });
    try {
      unavailable = true;
      await root.render(
        <TestProviders>
          <ApiContext.Provider value={api}>
            <WebhooksProbe
              key="webhooks-offline"
              workspaceId={WS}
              loaded={[loadedHook]}
              sink={(v) => {
                hooks = v;
              }}
            />
          </ApiContext.Provider>
        </TestProviders>,
      );
      const beforeRequests = requests.length;
      current().setEnabled(loadedHook.id, false);
      await waitForRender({
        check: () => requests.length > beforeRequests,
        attempts: 100,
        label: "queued webhook toggle sent",
      });
      const outbox = await api.store((store) =>
        store.outbox({ _tag: "Workspace", workspaceId: WS }),
      );
      if (outbox._tag === "Err") throw new Error(outbox.error._tag);
      expect(Arr.map(outbox.value, (row) => row.kind)).toContain("workspaceWebhooks.updateWebhook");
      expect(current().webhooks[0]?.enabled).toBe(false);
      expect(current().busy).toBeNull();
      expect(current().error).toBeNull();
    } finally {
      unavailable = false;
      await root.render(null);
      await api.dispose();
    }
  });
});
