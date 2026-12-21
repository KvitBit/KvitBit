import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { NotificationPreferences } from "@kvitbit/api-contract";
import {
  PushDeviceId,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import { preferenceRows } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { ReactNode } from "react";
import { AppState } from "react-native";
import { makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { ApiProvider } from "../../runtime/api-provider-view";
import { ApiContext, type ApiRunner } from "../../runtime/api-runtime";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { SignedInTestSession, TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { PendingWrites } from "../shared/pending-writes";
import { NotificationsContext, type NotificationsState } from "./notifications-context";

const navigated: Array<string> = [];
installExpoRouterStandIn({
  router: {
    navigate: (target: string) => {
      navigated.push(target);
    },
    push: (target: string) => {
      navigated.push(target);
    },
  },
});

const { InboxProbe, PreferencesProbe, PushDevicesProbe, SystemNoticesProbe, UnreadPollProbe } =
  await import("../../testing/notification-probes");
type Probed<P> = P extends { readonly sink: (value: infer V) => void } ? V : never;

interface Seen {
  poll?: Probed<Parameters<typeof UnreadPollProbe>[0]>;
  inbox?: Probed<Parameters<typeof InboxProbe>[0]>;
  prefs?: Probed<Parameters<typeof PreferencesProbe>[0]>;
  notices?: Probed<Parameters<typeof SystemNoticesProbe>[0]>;
  push?: Probed<Parameters<typeof PushDevicesProbe>[0]>;
}
const seen: Seen = {};
const rendered = <K extends keyof Seen>(key: K): NonNullable<Seen[K]> => {
  const value = seen[key];
  if (value === undefined) throw new Error(`${key} not rendered`);
  return value;
};

const WS = "0193a0b0-0000-7000-8000-0000000000bb";
const WORKSPACE: WorkspaceSummary = {
  id: WorkspaceId.make(WS),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const view = (n: number) => ({
  id: `0193a0b0-0000-7000-8000-0000000000a${n}`,
  workspaceId: WS,
  topic: "member.joined",
  severity: "info",
  params: { topic: "member.joined", version: 1, userId: "u", role: "admin" },
  resource: null,
  readAt: null,
  createdAt: "2026-11-30T10:00:00Z",
});

const preferences = (enabled: boolean) => ({
  preferences: [
    { topic: "member.joined", channel: "email", enabled, mandatory: false, digestMode: "instant" },
  ],
  timeZone: "Europe/Prague",
  quietHours: { enabled: false, start: "22:00", end: "07:00" },
});

const requests: string[] = [];
let failNext = false;
let unavailableRead: string | null = null;

const respond = (req: Request, path: string): Response => {
  if (unavailableRead !== null && Str.endsWith(path, unavailableRead)) {
    return Response.json({ _tag: "Unavailable" }, { status: 503 });
  }
  if (failNext) {
    failNext = false;
    return Response.json({ _tag: "Unavailable" }, { status: 503 });
  }
  if (Str.endsWith("/notifications/unread-count")(path)) {
    return req.headers.get("if-none-match") === '"e1"'
      ? new Response(null, { status: 304 })
      : Response.json({ count: 3 }, { headers: { etag: '"e1"' } });
  }
  if (Str.endsWith("/notifications/read-all")(path)) return Response.json({ updated: 2 });
  if (Str.endsWith("/read")(path)) return new Response(null, { status: 204 });
  if (Str.endsWith("/notifications")(path)) {
    const cursor = new URL(req.url).searchParams.get("cursor");
    return cursor === null
      ? Response.json({ items: [view(1), view(2)], nextCursor: "c2" })
      : Response.json({ items: [view(3)], nextCursor: null });
  }
  if (Str.endsWith("/system-notices")(path)) {
    return Response.json({
      notices: [
        {
          id: WS,
          version: "0123456789abcdef",
          severity: "warning",
          dismissible: true,
          text: { cs: "Údržba", en: "Maintenance" },
        },
      ],
    });
  }
  if (Str.endsWith("/test")(path)) return Response.json({ sent: false });
  if (Str.includes("/push-devices/")(path)) return new Response(null, { status: 204 });
  if (Str.endsWith("/notification-preferences")(path)) return Response.json(preferences(false));
  return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
};

describe("notification hooks against a stub API", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        requests.push(`${req.method} ${path}`);
        return respond(req, path);
      },
    });
  });
  afterAll(() => {
    server.stop(true);
  });

  const within = (node: ReactNode, refreshUnread: () => void = () => undefined) => {
    const state: NotificationsState = {
      signedIn: true,
      unread: 0,
      refreshUnread,
      dismissed: new Set(),
      dismiss: () => undefined,
    };
    return (
      <TestProviders>
        <SignedInTestSession origin={server.url.origin}>
          <ApiProvider token="tok" origin={server.url.origin}>
            <NotificationsContext.Provider value={state}>{node}</NotificationsContext.Provider>
          </ApiProvider>
        </SignedInTestSession>
      </TestProviders>
    );
  };

  test("useUnreadPoll counts, keeps the count on 304 and an error, and resets on sign-out", async () => {
    const latest = () => rendered("poll");
    await root.render(
      within(
        <UnreadPollProbe
          signedIn={true}
          sink={(v) => {
            seen.poll = v;
          }}
        />,
      ),
    );
    await waitForRender({ check: () => latest().unread === 3, attempts: 50, label: "count" });
    latest().refreshUnread();
    await waitForRender({
      check: () => Arr.filter(requests, Str.endsWith("unread-count")).length === 2,
      attempts: 50,
    });
    failNext = true;
    latest().refreshUnread();
    await waitForRender({ check: () => !failNext, attempts: 50 });
    expect(latest().unread).toBe(3);
    await root.render(
      within(
        <UnreadPollProbe
          signedIn={false}
          sink={(v) => {
            seen.poll = v;
          }}
        />,
      ),
    );
    await waitForRender({ check: () => latest().unread === 0, attempts: 50, label: "reset" });
    latest().refreshUnread();
  });

  test("useSystemNotices retries a failed load, refetches on foreground and clears on sign-out", async () => {
    const original = AppState.addEventListener;
    const listeners: Array<(state: string) => void> = [];
    AppState.addEventListener = (_type, listener) => {
      listeners.push((state) => Reflect.apply(listener, undefined, [state]));
      return { remove: () => undefined };
    };
    const loads = () => Arr.filter(requests, Str.endsWith("/system-notices")).length;
    const probe = (signedIn: boolean) =>
      within(
        <SystemNoticesProbe
          signedIn={signedIn}
          sink={(v) => {
            seen.notices = v;
          }}
        />,
      );
    failNext = true;
    await root.render(probe(true));
    await waitForRender({
      check: () => rendered("notices").length === 1,
      attempts: 50,
      label: "retry",
    });
    expect(loads()).toBe(2);
    for (const listener of listeners) listener("background");
    for (const listener of listeners) listener("active");
    await waitForRender({ check: () => loads() === 3, attempts: 50, label: "foreground" });
    await root.render(probe(false));
    await waitForRender({ check: () => rendered("notices").length === 0, attempts: 50 });
    AppState.addEventListener = original;
  });

  test("useInbox pages, switches tab, marks rows read and reports errors", async () => {
    let refreshed = 0;
    const current = () => rendered("inbox");
    await root.render(
      within(
        <InboxProbe
          workspaces={[WORKSPACE]}
          sink={(v) => {
            seen.inbox = v;
          }}
        />,
        () => refreshed++,
      ),
    );
    await waitForRender({ check: () => current().page.items.length === 2, attempts: 50 });
    expect(current().page.nextCursor).toBe("c2");

    current().loadMore();
    await waitForRender({ check: () => current().page.items.length === 3, attempts: 50 });
    current().loadMore();

    const [first] = current().page.items;
    if (first === undefined) throw new Error("no first item");
    current().open(first);
    await waitForRender({
      check: () => current().page.items.length === 2 && refreshed === 1,
      attempts: 50,
    });
    expect(refreshed).toBe(1);

    current().setTab("all");
    await waitForRender({ check: () => current().tab === "all", attempts: 50 });
    await waitForRender({ check: () => current().page.items.length === 2, attempts: 50 });
    current().markAllRead();
    await waitForRender({
      check: () => Arr.every(current().page.items, (item) => !item.unread),
      attempts: 50,
    });
    const [read] = current().page.items;
    if (read !== undefined) current().open(read);

    failNext = true;
    const [second] = current().page.items;
    if (second === undefined) throw new Error("no second item");
    current().open({ ...second, unread: true });
    await waitForRender({ check: () => current().error !== null, attempts: 50, label: "error" });

    current().reload();
    await waitForRender({ check: () => current().error === null, attempts: 50 });
    failNext = true;
    current().reload();
    await waitForRender({ check: () => current().error !== null, attempts: 50 });
    expect(current().loading).toBe(false);
  });

  test("a queued read updates the inbox without refreshing the server count", async () => {
    const api = makeSessionApiRunner({
      origin: server.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "inbox-test",
    });
    const overlay = recordedOverlay();
    let refreshed = 0;
    const state: NotificationsState = {
      signedIn: true,
      unread: 2,
      refreshUnread: () => refreshed++,
      dismissed: new Set(),
      dismiss: () => undefined,
    };
    try {
      await root.render(
        <TestProviders overlay={overlay}>
          <ApiContext.Provider value={api}>
            <NotificationsContext.Provider value={state}>
              <InboxProbe
                workspaces={[WORKSPACE]}
                sink={(v) => {
                  seen.inbox = v;
                }}
              />
            </NotificationsContext.Provider>
          </ApiContext.Provider>
        </TestProviders>,
      );
      const current = () => rendered("inbox");
      await waitForRender({ check: () => current().page.items.length === 2, attempts: 100 });
      const [first] = current().page.items;
      if (first === undefined) throw new Error("Missing notification");
      // Refetches may overlap the write. Keep only this read acknowledgement unavailable
      // until discard, including retries from the background drainer.
      unavailableRead = `/notifications/${first.id}/read`;
      current().open(first);
      await waitForRender({
        label: "pending read to leave the unread tab",
        check: () => current().page.items.length === 1 && overlay.toasts.length > 0,
        attempts: 100,
      });
      expect(overlay.toasts).toEqual(["Waiting to sync"]);
      expect(refreshed).toBe(0);
      current().setTab("all");
      await waitForRender({
        label: "all notifications with pending overlay",
        check: () => current().tab === "all" && current().page.items.length === 2,
        attempts: 100,
      });
      expect(current().page.items[0]?.unread).toBe(false);
      const rows = await api.store((store) => store.outbox({ _tag: "Account" }));
      if (rows._tag === "Err") throw new Error(rows.error._tag);
      expect(Arr.map(rows.value, (row) => [row.kind, row.payload])).toEqual([
        ["notifications.markRead", first.id],
      ]);
      const [queued] = rows.value;
      if (queued === undefined) throw new Error("Missing queued read");
      await api.store((store) => store.discard({ _tag: "Account" }, queued.id));
      await waitForRender({
        label: "discard to restore unread state",
        check: () => current().page.items[0]?.unread === true,
        attempts: 100,
      });
    } finally {
      unavailableRead = null;
      await root.render(null);
      await api.dispose();
    }
  });

  test("opening an unread notification online does not flash Waiting to sync, Discard, or restore the read row", async () => {
    const readStarted = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    let readDone = false;
    let listCalls = 0;
    const delayedServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const path = new URL(req.url).pathname;
        if (Str.endsWith("/read")(path)) {
          readStarted.resolve();
          await releaseRead.promise;
          readDone = true;
          return new Response(null, { status: 204 });
        }
        if (Str.endsWith("/notifications")(path)) {
          listCalls += 1;
          return Response.json({ items: readDone ? [] : [view(1)], nextCursor: null });
        }
        return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
      },
    });
    const api = makeSessionApiRunner({
      origin: delayedServer.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "inbox-no-flash",
    });
    const overlay = recordedOverlay();
    let refreshed = 0;
    const itemCounts: Array<number> = [];
    const seenPendingText: Array<string> = [];
    const state: NotificationsState = {
      signedIn: true,
      unread: 1,
      refreshUnread: () => refreshed++,
      dismissed: new Set(),
      dismiss: () => undefined,
    };
    const observer = new MutationObserver(() => {
      const content = root.container().textContent ?? "";
      if (Str.includes("Waiting to sync")(content) || Str.includes("Discard")(content)) {
        seenPendingText.push(content);
      }
    });
    observer.observe(root.container(), { childList: true, subtree: true, characterData: true });
    try {
      await root.render(
        <TestProviders overlay={overlay}>
          <ApiContext.Provider value={api}>
            <NotificationsContext.Provider value={state}>
              <PendingWrites />
              <InboxProbe
                workspaces={[WORKSPACE]}
                sink={(v) => {
                  seen.inbox = v;
                  itemCounts.push(v.page.items.length);
                }}
              />
            </NotificationsContext.Provider>
          </ApiContext.Provider>
        </TestProviders>,
      );
      const current = () => rendered("inbox");
      await waitForRender({ check: () => current().page.items.length === 1, attempts: 100 });
      const [first] = current().page.items;
      if (first === undefined) throw new Error("Missing notification");
      itemCounts.length = 0;
      seenPendingText.length = 0;
      navigated.length = 0;

      current().open(first);
      await readStarted.promise;
      await waitForRender({
        label: "optimistic removal and immediate navigation before read confirms",
        check: () => current().page.items.length === 0 && navigated.length === 1,
        attempts: 100,
      });
      expect(refreshed).toBe(0);
      await Effect.runPromise(Effect.sleep("40 millis"));
      releaseRead.resolve();
      await waitForRender({
        label: "online markRead confirmed",
        check: () => refreshed === 1 && current().page.items.length === 0,
        attempts: 100,
      });
      await Effect.runPromise(Effect.sleep("40 millis"));

      expect(seenPendingText).toEqual([]);
      expect(listCalls).toBe(1);
      // Once removed from the unread tab, the row must never jump back to length 1.
      const firstZero = itemCounts.indexOf(0);
      expect(firstZero).toBeGreaterThanOrEqual(0);
      expect(itemCounts.slice(firstZero)).not.toContain(1);
    } finally {
      observer.disconnect();
      releaseRead.resolve();
      await root.render(null);
      await api.dispose();
      delayedServer.stop(true);
    }
  });

  test("PendingWrites hides brand-new offline intents until 600ms then reveals them", async () => {
    const base = makeSessionApiRunner({
      origin: server.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "pending-writes-delay",
    });
    const now = Effect.runSync(Clock.currentTimeMillis);
    const freshQueued = {
      id: "fresh-1",
      kind: "notifications.markRead" as const,
      scope: { _tag: "Account" as const, userId: "pending-writes-delay" },
      aggregate: "notification:fresh",
      target: null,
      requestKey: "rk-fresh",
      expectedRevision: null,
      payload: "n-fresh",
      attempts: 0,
      firstSentAt: null,
      createdAt: now,
      seq: 1,
      state: { _tag: "Queued" as const },
    };
    const stubApi: ApiRunner = {
      ...base,
      store: (call) =>
        base.store((store) =>
          call({
            ...store,
            outbox: () => Effect.succeed([freshQueued]),
          }),
        ),
    };
    try {
      await root.render(
        <TestProviders overlay={recordedOverlay()}>
          <ApiContext.Provider value={stubApi}>
            <PendingWrites />
          </ApiContext.Provider>
        </TestProviders>,
      );
      await Effect.runPromise(Effect.sleep("100 millis"));
      expect(root.container().textContent ?? "").not.toContain("Waiting to sync");

      // Revealed by the internal 600ms timer with no external re-render or store event.
      await waitForRender({
        label: "delayed pending row revealed after 600ms",
        check: () =>
          Str.includes("Notifications · Waiting to sync")(root.container().textContent ?? ""),
        attempts: 100,
      });
      const discardButtons = Arr.filter(
        Array.from(root.container().querySelectorAll("Pressable")),
        (el) => el.textContent === "Discard",
      );
      expect(discardButtons).toHaveLength(1);
      expect(discardButtons[0]?.hasAttribute("disabled")).toBe(false);
    } finally {
      await root.render(null);
      await base.dispose();
    }
  });

  test("PendingWrites shows Backoff, Blocked, and retried InFlight rows with Discard disabled only while in flight", async () => {
    const base = makeSessionApiRunner({
      origin: server.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "pending-writes-test",
    });
    const now = Effect.runSync(Clock.currentTimeMillis);
    const retryInFlight = {
      id: "retry-1",
      kind: "notifications.markRead" as const,
      scope: { _tag: "Account" as const, userId: "pending-writes-test" },
      aggregate: "notification:1",
      target: null,
      requestKey: "rk-1",
      expectedRevision: null,
      payload: "n1",
      attempts: 2,
      firstSentAt: now - 5_000,
      createdAt: now - 5_000,
      seq: 1,
      state: { _tag: "InFlight" as const, since: now },
    };
    const backoffRow = {
      id: "backoff-1",
      kind: "account.updatePreferences" as const,
      scope: { _tag: "Account" as const, userId: "pending-writes-test" },
      aggregate: "account:prefs",
      target: null,
      requestKey: "rk-2",
      expectedRevision: null,
      payload: {},
      attempts: 1,
      firstSentAt: now,
      createdAt: now,
      seq: 2,
      state: { _tag: "Backoff" as const, until: now + 5_000 },
    };
    const blockedRow = {
      id: "blocked-1",
      kind: "notifications.updatePreferences" as const,
      scope: { _tag: "Account" as const, userId: "pending-writes-test" },
      aggregate: "notifications:prefs",
      target: null,
      requestKey: "rk-3",
      expectedRevision: null,
      payload: {},
      attempts: 1,
      firstSentAt: now,
      createdAt: now,
      seq: 3,
      state: { _tag: "Blocked" as const, reason: "rejected" as const, status: 422, code: null },
    };
    const stubApi: ApiRunner = {
      ...base,
      store: (call) =>
        base.store((store) =>
          call({
            ...store,
            outbox: () => Effect.succeed([retryInFlight, backoffRow, blockedRow]),
          }),
        ),
    };
    try {
      await root.render(
        <TestProviders overlay={recordedOverlay()}>
          <ApiContext.Provider value={stubApi}>
            <PendingWrites />
          </ApiContext.Provider>
        </TestProviders>,
      );
      await waitForRender({
        label: "immediate Backoff, Blocked, and retried InFlight rows",
        check: () => Str.includes("Could not save")(root.container().textContent ?? ""),
        attempts: 100,
      });
      const text = root.container().textContent ?? "";
      expect(text).toContain("Notifications · Waiting to sync");
      expect(text).toContain("Appearance · Waiting to sync");
      expect(text).toContain("Notifications · Could not save");
      const buttons = Array.from(root.container().querySelectorAll("Pressable"));
      const retryButtons = Arr.filter(buttons, (el) => el.textContent === "Try again");
      const discardButtons = Arr.filter(buttons, (el) => el.textContent === "Discard");
      expect(retryButtons).toHaveLength(1);
      expect(retryButtons[0]?.hasAttribute("disabled")).toBe(false);
      expect(Arr.map(discardButtons, (el) => el.hasAttribute("disabled"))).toEqual([
        true,
        false,
        false,
      ]);
    } finally {
      await root.render(null);
      await base.dispose();
    }
  });

  test("useNotificationPreferences applies a toggle and reverts it when the save fails", async () => {
    const current = () => rendered("prefs");
    const emailEnabled = () =>
      Arr.findFirst(current().rows, (row) => row.topic === "member.joined").pipe(
        Option.flatMap((row) => Arr.findFirst(row.cells, (cell) => cell.channel === "email")),
        Option.map((cell) => cell.enabled),
        Option.getOrUndefined,
      );
    await root.render(
      within(
        <PreferencesProbe
          loaded={null}
          sink={(v) => {
            seen.prefs = v;
          }}
        />,
      ),
    );
    expect(current().rows).toEqual([]);
    const loaded = preferenceRows(
      Schema.decodeUnknownEffect(NotificationPreferences)(preferences(true)).pipe(Effect.runSync),
    );
    await root.render(
      within(
        <PreferencesProbe
          loaded={loaded}
          sink={(v) => {
            seen.prefs = v;
          }}
        />,
      ),
    );
    await waitForRender({ check: () => current().rows.length > 0, attempts: 50 });

    current().toggle({ topic: "member.joined", channel: "email", enabled: false });
    await waitForRender({
      check: () => Arr.some(requests, Str.endsWith("/notification-preferences")),
      attempts: 50,
    });
    expect(emailEnabled()).toBe(false);

    failNext = true;
    current().toggle({ topic: "member.joined", channel: "email", enabled: true });
    await waitForRender({ check: () => current().error !== null, attempts: 50, label: "revert" });
    expect(emailEnabled()).toBe(false);
    current().toggle({ topic: "member.joined", channel: "email", enabled: false });
  });

  test("useNotificationPreferences keeps optimistic toggle when queued offline without setting an error", async () => {
    const api = makeSessionApiRunner({
      origin: server.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "prefs-offline-test",
    });
    let writesSettled = 0;
    const trackedApi: typeof api = {
      ...api,
      store: async (call) => {
        const result = await api.store(call);
        writesSettled += 1;
        return result;
      },
    };
    const current = () => rendered("prefs");
    const emailEnabled = () =>
      Arr.findFirst(current().rows, (row) => row.topic === "member.joined").pipe(
        Option.flatMap((row) => Arr.findFirst(row.cells, (cell) => cell.channel === "email")),
        Option.map((cell) => cell.enabled),
        Option.getOrUndefined,
      );
    const loaded = preferenceRows(
      Schema.decodeUnknownEffect(NotificationPreferences)(preferences(true)).pipe(Effect.runSync),
    );
    try {
      await root.render(
        <TestProviders>
          <ApiContext.Provider value={trackedApi}>
            <PreferencesProbe
              key="prefs-offline"
              loaded={loaded}
              sink={(v) => {
                seen.prefs = v;
              }}
            />
          </ApiContext.Provider>
        </TestProviders>,
      );
      await waitForRender({ check: () => emailEnabled() === true, attempts: 50 });

      unavailableRead = "/notification-preferences";
      current().toggle({ topic: "member.joined", channel: "email", enabled: false });
      await waitForRender({
        check: () => emailEnabled() === false && writesSettled === 1,
        attempts: 100,
        label: "queued preference write settled",
      });
      const outbox = await api.store((store) => store.outbox({ _tag: "Account" }));
      if (outbox._tag === "Err") throw new Error(outbox.error._tag);
      expect(Arr.map(outbox.value, (row) => row.kind)).toContain("notifications.updatePreferences");
      expect(emailEnabled()).toBe(false);
      expect(current().error).toBeNull();
    } finally {
      unavailableRead = null;
      await root.render(null);
      await api.dispose();
    }
  });

  test("usePushDevices sends a test push, reports the result and removes a device", async () => {
    const id = PushDeviceId.make("0193a0b0-0000-7000-8000-0000000000c1");
    const current = () => rendered("push");
    await root.render(
      within(
        <PushDevicesProbe
          loaded={[
            { id, platform: "ios_apns", deviceLabel: "iPhone", lastSeenAt: "2026-11-30T10:00:00Z" },
          ]}
          sink={(v) => {
            seen.push = v;
          }}
        />,
      ),
    );
    current().test(id);
    await waitForRender({ check: () => current().notice !== null, attempts: 50, label: "test" });
    expect(current().notice).toEqual({ id, sent: false });
    expect(current().busyId).toBeNull();
    current().remove(id);
    await waitForRender({ check: () => current().devices.length === 0, attempts: 50 });
    expect(Arr.some(requests, (r) => r === `DELETE /api/v1/account/push-devices/${id}`)).toBe(true);
  });
});
