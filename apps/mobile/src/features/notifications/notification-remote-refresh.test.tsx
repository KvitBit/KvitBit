import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import type { WebhookView, WorkspaceNotificationPreferences } from "@kvitbit/api-contract";
import {
  WebhookId,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import type { LocalChange } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { act, type ReactNode } from "react";
import { makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { ApiContext, type ApiRunner } from "../../runtime/api-context";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { uiShim } from "../documents/test-ui-shim";

mock.module("expo-router", () => expoRouterStandIn());
const overlay = recordedOverlay();
const realUi = { ...(await import("../../ui")) };
const { WorkspaceNotifications } = await import("./workspace-notifications");
const { WebhooksPanel } = await import("./webhooks");
describe("mounted notifications refresh", () => {
  beforeAll(() => {
    mock.module("../../ui", () => ({
      ...realUi,
      SwitchRow: uiShim.SwitchRow,
      TextField: uiShim.TextField,
      Button: uiShim.Button,
    }));
  });
  afterAll(() => {
    mock.module("../../ui", () => realUi);
  });

  const WORKSPACE: WorkspaceSummary = {
    id: WorkspaceId.make("0193a0b0-0000-7000-8000-0000000000bb"),
    slug: WorkspaceSlug.make("acme"),
    name: "Acme s.r.o.",
    role: "owner",
    memberCount: 1,
    taxRegime: "vat_payer",
    closed: false,
  };

  const HOOK_ID = "0193a0b0-0000-7000-8000-0000000000d1";
  const webhook: WebhookView = {
    id: WebhookId.make(HOOK_ID),
    name: "Remote hook",
    url: "https://example.test/hook",
    topics: ["member.joined"],
    enabled: true,
    previousSecretExpiresAt: null,
    lastDeliveredAt: null,
    lastError: null,
    createdAt: "2026-11-30T10:00:00Z",
  };
  const secondWebhook: WebhookView = {
    ...webhook,
    id: WebhookId.make("0193a0b0-0000-7000-8000-0000000000d2"),
    name: "New remote hook",
  };

  const workspacePreferences = (
    inherited: boolean,
  ): typeof WorkspaceNotificationPreferences.Type => ({
    preferences: [
      {
        topic: "document.delivery_failed",
        channel: "email",
        enabled: inherited,
        mandatory: false,
        digestMode: "instant",
        inherited,
      },
    ],
  });

  const root = clientRoot();
  const text = () => root.container().textContent ?? "";
  const hasText = (part: string) => Str.includes(part)(text());
  const mount = (runner: ApiRunner, node: ReactNode) => (
    <TestProviders overlay={overlay}>
      <ApiContext.Provider value={runner}>
        <WorkspaceProvider workspace={WORKSPACE} workspaces={[WORKSPACE]} reload={() => undefined}>
          {node}
        </WorkspaceProvider>
      </ApiContext.Provider>
    </TestProviders>
  );

  const watchedRunner = (origin: string) => {
    const base = makeSessionApiRunner({
      origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "test-user",
      ephemeral: true,
    });
    const listeners = new Set<Parameters<ApiRunner["subscribe"]>[0]>();
    let completed = 0;
    const runner: ApiRunner = {
      ...base,
      run: async (call) => {
        const result = await base.run(call);
        completed += 1;
        return result;
      },
      store: async (call) => {
        const result = await base.store(call);
        completed += 1;
        return result;
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    const notifyCache = () => {
      const change: LocalChange = {
        _tag: "Cache",
        scope: { _tag: "Workspace", userId: "test-user", workspaceId: WORKSPACE.id },
        collections: [],
      };
      return act(() => {
        for (const listener of listeners) listener(change);
      });
    };
    return { runner, dispose: base.dispose, notifyCache, completed: () => completed };
  };

  const pushStatus = {
    enabled: false,
    publicKey: null,
    transports: { fcm: false, webPush: false },
  } as const;

  test("workspace notification rows update after a mounted cache refresh", async () => {
    let preferences = workspacePreferences(true);
    let preferenceReads = 0;
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (Str.endsWith("/push/vapid-public-key")(path)) return Response.json(pushStatus);
        if (Str.endsWith("/notification-preferences")(path)) {
          preferenceReads += 1;
          return Response.json(preferences);
        }
        return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
      },
    });
    const api = watchedRunner(server.url.origin);

    try {
      await root.render(mount(api.runner, <WorkspaceNotifications />));
      await waitForRender({
        check: () => preferenceReads === 1 && hasText("Account default"),
        attempts: 100,
        label: "initial workspace notification rows",
      });
      expect(hasText("Account default")).toBe(true);

      preferences = workspacePreferences(false);
      await api.notifyCache();
      await waitForRender({
        check: () => preferenceReads === 2 && hasText("Custom for this workspace"),
        attempts: 100,
        label: "refreshed workspace notification rows",
      });
      expect(hasText("Custom for this workspace")).toBe(true);
    } finally {
      await root.render(null);
      await api.dispose();
      server.stop(true);
    }
  });

  test("a cache refresh does not replace notification rows during a pending edit", async () => {
    let preferences: typeof WorkspaceNotificationPreferences.Type = { preferences: [] };
    let preferenceReads = 0;
    const patchGate = Deferred.makeUnsafe<void>();
    const patchStarted = Deferred.makeUnsafe<void>();
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (Str.endsWith("/push/vapid-public-key")(path)) return Response.json(pushStatus);
        if (Str.endsWith("/notification-preferences")(path) && request.method === "PATCH") {
          Deferred.succeed(patchStarted, undefined).pipe(Effect.runSync);
          await Deferred.await(patchGate).pipe(Effect.runPromise);
          return Response.json({
            preferences: [
              {
                topic: "document.delivery_failed",
                channel: "email",
                enabled: false,
                mandatory: false,
                digestMode: "instant",
                inherited: false,
              },
            ],
          });
        }
        if (Str.endsWith("/notification-preferences")(path)) {
          preferenceReads += 1;
          return Response.json(preferences);
        }
        return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
      },
    });
    const api = watchedRunner(server.url.origin);

    try {
      await root.render(mount(api.runner, <WorkspaceNotifications />));
      await waitForRender({
        check: () =>
          preferenceReads === 1 &&
          root.container().querySelectorAll('input[type="checkbox"]').length > 0,
        attempts: 100,
        label: "initial workspace notification controls",
      });

      const firstToggle = () =>
        root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(firstToggle()).not.toBeNull();
      expect(firstToggle()?.checked).toBe(true);
      await act(() => firstToggle()?.click());
      expect(firstToggle()?.checked).toBe(false);
      expect(firstToggle()?.disabled).toBe(false);
      await Deferred.await(patchStarted).pipe(Effect.runPromise);

      preferences = {
        preferences: [
          {
            topic: "member.joined",
            channel: "email",
            enabled: false,
            mandatory: false,
            digestMode: "instant",
            inherited: false,
          },
        ],
      };
      await api.notifyCache();
      await waitForRender({
        check: () => preferenceReads === 2 && api.completed() === 2,
        attempts: 100,
        label: "cache refresh during pending preference edit",
      });
      expect(firstToggle()?.checked).toBe(false);
      expect(Str.split("Custom for this workspace")(text()).length - 1).toBe(1);

      Deferred.succeed(patchGate, undefined).pipe(Effect.runSync);
      await waitForRender({
        check: () => api.completed() === 3,
        attempts: 100,
        label: "saved preference edit",
      });
      expect(firstToggle()?.checked).toBe(false);
      expect(hasText("Custom for this workspace")).toBe(true);
    } finally {
      Deferred.succeed(patchGate, undefined).pipe(Effect.runSync);
      await root.render(null);
      await api.dispose();
      server.stop(true);
    }
  });

  test("webhook rows follow mounted refreshes without losing a draft", async () => {
    let webhooks: ReadonlyArray<WebhookView> = [webhook];
    let listReads = 0;
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (Str.endsWith("/webhooks")(path)) {
          listReads += 1;
          return Response.json({ webhooks });
        }
        return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
      },
    });
    const api = watchedRunner(server.url.origin);

    try {
      await root.render(mount(api.runner, <WebhooksPanel workspaceId={WORKSPACE.id} />));
      await waitForRender({
        check: () => listReads === 1 && hasText("Remote hook"),
        attempts: 100,
        label: "initial webhook row",
      });

      const addButton = Option.getOrUndefined(
        Arr.findFirst(
          Array.from(root.container().querySelectorAll("button")),
          (button) => Str.trim(button.textContent ?? "") === "Add webhook",
        ),
      );
      expect(addButton).not.toBeUndefined();
      await act(() => addButton?.click());
      const nameInput = root.container().querySelector<HTMLInputElement>("input");
      expect(nameInput).not.toBeNull();
      await act(() => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        setValue?.call(nameInput, "Unsaved draft");
        nameInput?.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(nameInput?.value).toBe("Unsaved draft");

      webhooks = [secondWebhook];
      await api.notifyCache();
      await waitForRender({
        check: () => listReads === 2 && hasText("New remote hook"),
        attempts: 100,
        label: "new webhook row after refresh",
      });
      expect(hasText("Remote hook")).toBe(false);
      expect(root.container().querySelector<HTMLInputElement>("input")?.value).toBe(
        "Unsaved draft",
      );
    } finally {
      await root.render(null);
      await api.dispose();
      server.stop(true);
    }
  });

  test("a stale webhook refresh does not restore a successfully deleted row", async () => {
    const webhooks: ReadonlyArray<WebhookView> = [webhook];
    let listReads = 0;
    let deletes = 0;
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const path = new URL(request.url).pathname;
        if (Str.endsWith("/webhooks")(path) && request.method === "GET") {
          listReads += 1;
          return Response.json({ webhooks });
        }
        if (Str.endsWith(`/webhooks/${HOOK_ID}`)(path) && request.method === "DELETE") {
          deletes += 1;
          return new Response(null, { status: 204 });
        }
        return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
      },
    });
    const api = watchedRunner(server.url.origin);

    try {
      await root.render(mount(api.runner, <WebhooksPanel workspaceId={WORKSPACE.id} />));
      await waitForRender({
        check: () => listReads === 1 && hasText("Remote hook"),
        attempts: 100,
        label: "initial webhook row before deletion",
      });

      const deleteButton = Option.getOrUndefined(
        Arr.findFirst(
          Array.from(root.container().querySelectorAll("button")),
          (button) => Str.trim(button.textContent ?? "") === "Delete",
        ),
      );
      expect(deleteButton).not.toBeUndefined();
      await act(() => deleteButton?.click());
      await waitForRender({
        check: () => deletes === 1 && !hasText("Remote hook"),
        attempts: 100,
        label: "deleted webhook row",
      });

      await api.notifyCache();
      await waitForRender({
        check: () => listReads === 2,
        attempts: 100,
        label: "stale webhook cache response",
      });
      expect(hasText("Remote hook")).toBe(false);
    } finally {
      await root.render(null);
      await api.dispose();
      server.stop(true);
    }
  });
  test("a GET started before the toggle write does not revert the confirmed switch", async () => {
    let listReads = 0;
    let patch: unknown;
    let patches = 0;
    const listStarted = Deferred.makeUnsafe<void>();
    const listGate = Deferred.makeUnsafe<void>();
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (Str.endsWith("/webhooks")(path) && request.method === "GET") {
          listReads += 1;
          if (listReads === 1) return Response.json({ webhooks: [webhook] });
          Deferred.succeed(listStarted, undefined).pipe(Effect.runSync);
          await Deferred.await(listGate).pipe(Effect.runPromise);
          return Response.json({ webhooks: [webhook, secondWebhook] });
        }
        if (Str.endsWith(`/webhooks/${HOOK_ID}`)(path) && request.method === "PATCH") {
          patches += 1;
          patch = await request.json();
          return Response.json({ ...webhook, enabled: false });
        }
        return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
      },
    });
    const api = watchedRunner(server.url.origin);

    try {
      await root.render(mount(api.runner, <WebhooksPanel workspaceId={WORKSPACE.id} />));
      await waitForRender({
        check: () => listReads === 1 && hasText("Remote hook"),
        attempts: 100,
        label: "initial webhook row",
      });
      const toggle = () =>
        root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(toggle()?.checked).toBe(true);
      await api.notifyCache();
      await Deferred.await(listStarted).pipe(Effect.runPromise);

      await act(() => toggle()?.click());
      await waitForRender({
        check: () =>
          patches === 1 &&
          api.completed() === 2 &&
          toggle()?.checked === false &&
          toggle()?.disabled === false,
        attempts: 100,
        label: "confirmed webhook toggle",
      });

      Deferred.succeed(listGate, undefined).pipe(Effect.runSync);
      await waitForRender({ check: () => api.completed() === 3, attempts: 100 });
      expect(patch).toMatchObject({ enabled: false });
      expect(toggle()?.checked).toBe(false);
      await api.notifyCache();
      await waitForRender({ check: () => hasText("New remote hook"), attempts: 100 });
      expect(toggle()?.checked).toBe(true);
    } finally {
      Deferred.succeed(listGate, undefined).pipe(Effect.runSync);
      await root.render(null);
      await api.dispose();
      server.stop(true);
    }
  });

  test("a GET started before the override write does not revert confirmed preferences", async () => {
    let reads = 0;
    let patches = 0;
    const listStarted = Deferred.makeUnsafe<void>();
    const listGate = Deferred.makeUnsafe<void>();
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname;
        if (Str.endsWith("/push/vapid-public-key")(path)) return Response.json(pushStatus);
        if (Str.endsWith("/notification-preferences")(path) && request.method === "PATCH") {
          patches += 1;
          return Response.json(workspacePreferences(false));
        }
        if (Str.endsWith("/notification-preferences")(path) && request.method === "GET") {
          reads += 1;
          if (reads > 1) {
            Deferred.succeed(listStarted, undefined).pipe(Effect.runSync);
            await Deferred.await(listGate).pipe(Effect.runPromise);
          }
          return Response.json(workspacePreferences(true));
        }
        return Response.json({ _tag: "NotFound", entity: "Route" }, { status: 404 });
      },
    });
    const api = watchedRunner(server.url.origin);

    try {
      await root.render(mount(api.runner, <WorkspaceNotifications />));
      await waitForRender({
        check: () => reads === 1 && hasText("Account default"),
        attempts: 100,
        label: "initial notification override row",
      });
      const toggle = () =>
        root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(toggle()).not.toBeNull();
      await api.notifyCache();
      await Deferred.await(listStarted).pipe(Effect.runPromise);

      await act(() => toggle()?.click());
      await waitForRender({
        check: () => patches === 1 && api.completed() === 2 && hasText("Custom for this workspace"),
        attempts: 100,
        label: "confirmed preferences",
      });

      Deferred.succeed(listGate, undefined).pipe(Effect.runSync);
      await waitForRender({ check: () => api.completed() === 3, attempts: 100 });
      expect(hasText("Custom for this workspace")).toBe(true);
      await api.notifyCache();
      await waitForRender({ check: () => hasText("Account default"), attempts: 100 });
    } finally {
      Deferred.succeed(listGate, undefined).pipe(Effect.runSync);
      await root.render(null);
      await api.dispose();
      server.stop(true);
    }
  });
});
