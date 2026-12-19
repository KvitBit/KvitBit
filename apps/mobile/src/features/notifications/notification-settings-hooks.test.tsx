import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
  NotificationPreferences,
  WebhookView,
  WorkspaceNotificationPreferences,
} from "@kvitbit/api-contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import { NOTIFICATION_CHANNELS, overrideRows } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { ReactNode } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { SignedInTestSession, TestProviders } from "../../testing/providers";

mock.module("expo-router", () => expoRouterStandIn());

const { OverridesProbe, TimingProbe, WebhooksProbe } = await import(
  "../../testing/notification-probes"
);
type Probed<P> = P extends { readonly sink: (value: infer V) => void } ? V : never;

const WS = WorkspaceId.make("0193a0b0-0000-7000-8000-0000000000bb");
const HOOK_ID = "0193a0b0-0000-7000-8000-0000000000d1";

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

const hookJson = (enabled: boolean) =>
  ({
    id: HOOK_ID,
    name: "CI",
    url: "https://example.test/hook",
    topics: ["member.joined"],
    enabled,
    lastDeliveredAt: null,
    lastError: null,
    createdAt: "2026-11-30T10:00:00Z",
  }) as const;

const requests: Array<{ readonly line: string; readonly body: string }> = [];
let failNext = false;

const respond = (req: Request, path: string, body: string): Response => {
  if (failNext) {
    failNext = false;
    return Response.json({ _tag: "Unavailable" }, { status: 503 });
  }
  if (Str.endsWith("/account/notification-preferences")(path))
    return Response.json(prefsJson("UTC"));
  if (Str.endsWith("/notification-preferences")(path))
    return Response.json(workspacePrefsJson(Str.includes("inherit")(body)));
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
    current().toggle({ topic: "member.joined", channel: "email" }, true);
    await waitForRender({
      check: () => requests.length > 0 && emailCell()?.inherited === false,
      attempts: 50,
    });
    expect(sent(`PATCH /api/v1/workspaces/${WS}/notification-preferences`)).toBe(true);

    current().reset({ topic: "member.joined", channel: "email" });
    await waitForRender({ check: () => emailCell()?.inherited === true, attempts: 50 });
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
});
