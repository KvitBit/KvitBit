import { describe, expect, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import type { Intent, SyncStatus } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { ApiContext, type ApiRunner } from "../../runtime/api-runtime";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { syncBadge } from "./sync-model";

installExpoRouterStandIn(() => ({
  ...expoRouterStandIn(),
  router: {
    back: () => undefined,
    canGoBack: () => true,
    push: () => undefined,
    replace: () => undefined,
  },
}));

const { SyncScreen } = await import("./sync-screen");
const { SyncAttentionAnnouncer } = await import("./sync-announcer");

const WS_ID = WorkspaceId.make("01937c7a-0000-7000-8000-000000000001");
const WORKSPACE: WorkspaceSummary = {
  id: WS_ID,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};
const USER = "sync-surface";

const intent = (
  id: string,
  kind: Intent["kind"],
  state: Intent["state"],
  payload: Intent["payload"],
): Intent => ({
  id,
  kind,
  scope:
    kind === "notifications.markRead"
      ? { _tag: "Account", userId: USER }
      : { _tag: "Workspace", workspaceId: WS_ID, userId: USER },
  aggregate: `${kind}:${id}`,
  target: null,
  requestKey: id,
  expectedRevision: null,
  payload,
  attempts: 1,
  firstSentAt: 1,
  createdAt: 1,
  seq: 1,
  state,
});

const status = (counts: Pick<SyncStatus, "deferred" | "attention">): SyncStatus => ({
  mode: "queueing",
  unsynced: counts.deferred + counts.attention,
  updatePending: false,
  needsSession: false,
  ...counts,
});

const readDisabled = Schema.decodeUnknownOption(
  Schema.Struct({ disabled: Schema.optional(Schema.Boolean) }),
);
/** The `disabled` prop React holds for a host element (Pressable keeps it off the DOM). */
const isDisabled = (element: Element | null): boolean | undefined => {
  if (element === null) throw new Error("Element not found");
  const key = Arr.findFirst(Rec.keys(element), (name) => Str.startsWith("__reactProps$")(name));
  if (Option.isNone(key)) throw new Error("React props not found on element");
  return Option.getOrUndefined(readDisabled(Reflect.get(element, key.value)))?.disabled;
};
const byTestId = (id: string) =>
  Arr.findFirst(
    Arr.fromIterable(document.querySelectorAll("[testID]")),
    (node) => node.getAttribute("testID") === id,
  ).pipe(Option.getOrNull);

describe("sync surface", () => {
  const root = clientRoot();

  test("the shell badge shows attention in error tone, else deferred, else nothing", () => {
    expect(syncBadge(null)).toBeUndefined();
    expect(syncBadge(status({ deferred: 0, attention: 0 }))).toBeUndefined();
    expect(syncBadge(status({ deferred: 3, attention: 0 }))).toEqual({ count: 3, blocked: false });
    expect(syncBadge(status({ deferred: 3, attention: 1 }))).toEqual({ count: 1, blocked: true });
  });

  test("lists deferred and attention intents with Discard mounted but disabled while sending", async () => {
    const api = makeSessionApiRunner({
      origin: "http://127.0.0.1:1",
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: USER,
    });
    const workspaceRows = [
      intent("queued", "priceList.create", { _tag: "Queued" }, { name: "Consulting" }),
      intent("sending", "priceList.update", { _tag: "InFlight", since: 1 }, { name: "Hosting" }),
    ];
    const accountRows = [
      // A routine ack stays out of the Sync screen; a stuck one surfaces there.
      intent("ack", "notifications.markRead", { _tag: "Queued" }, "n1"),
      intent(
        "stuck",
        "notifications.markRead",
        { _tag: "Blocked", reason: "rejected", status: 422, code: null },
        "n2",
      ),
    ];
    const stubbed: ApiRunner = {
      ...api,
      store: (call) =>
        api.store((store) =>
          call({
            ...store,
            outbox: (scope) =>
              Effect.succeed(scope._tag === "Account" ? accountRows : workspaceRows),
            awaited: Effect.succeed(new Set<string>()),
          }),
        ),
    };
    try {
      await root.render(
        <ApiContext.Provider value={stubbed}>
          <TestProviders overlay={recordedOverlay()}>
            <WorkspaceProvider
              workspace={WORKSPACE}
              workspaces={[WORKSPACE]}
              reload={() => undefined}
            >
              <SyncScreen />
            </WorkspaceProvider>
          </TestProviders>
        </ApiContext.Provider>,
      );
      await waitForRender({
        check: () => byTestId("sync-row-sending") !== null,
        attempts: 100,
        label: "sync rows",
      });
      expect(byTestId("sync-row-queued")).not.toBeNull();
      expect(byTestId("sync-row-stuck")).not.toBeNull();
      expect(byTestId("sync-row-ack")).toBeNull();
      expect(isDisabled(byTestId("sync-discard-sending"))).toBe(true);
      expect(isDisabled(byTestId("sync-discard-queued"))).toBe(false);
      // Rows carry human labels, never raw intent kinds.
      const text = root.container().textContent ?? "";
      expect(text).toContain("Consulting");
      expect(text).not.toContain("priceList.update");
    } finally {
      await root.render(null);
      await api.dispose();
    }
  });

  test("a new attention intent is announced once, out of flow, with Review", async () => {
    const overlay = recordedOverlay();
    const api = makeSessionApiRunner({
      origin: "http://127.0.0.1:1",
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: USER,
    });
    const view = (current: SyncStatus) => (
      <ApiContext.Provider value={api}>
        <TestProviders overlay={overlay}>
          <WorkspaceProvider
            workspace={WORKSPACE}
            workspaces={[WORKSPACE]}
            reload={() => undefined}
          >
            <SyncAttentionAnnouncer status={current} />
          </WorkspaceProvider>
        </TestProviders>
      </ApiContext.Provider>
    );
    try {
      await root.render(view(status({ deferred: 2, attention: 0 })));
      expect(overlay.toasts).toEqual([]);
      await root.render(view(status({ deferred: 2, attention: 1 })));
      expect(overlay.toasts).toEqual(["A change needs your attention."]);
      // Unchanged or falling attention stays quiet; a further rise announces again.
      await root.render(view(status({ deferred: 2, attention: 1 })));
      await root.render(view(status({ deferred: 2, attention: 0 })));
      expect(overlay.toasts).toHaveLength(1);
      await root.render(view(status({ deferred: 2, attention: 1 })));
      expect(overlay.toasts).toHaveLength(2);
    } finally {
      await root.render(null);
      await api.dispose();
    }
  });

  test("a sync row keeps its layout while it waits, sends in the background, or backs off", async () => {
    const api = makeSessionApiRunner({
      origin: "http://127.0.0.1:1",
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: USER,
    });
    let rows: ReadonlyArray<Intent> = [];
    const stubbed: ApiRunner = {
      ...api,
      store: (call) =>
        api.store((store) =>
          call({
            ...store,
            outbox: (scope) => Effect.succeed(scope._tag === "Account" ? [] : rows),
            awaited: Effect.succeed(new Set<string>()),
          }),
        ),
    };
    // Element types, layout classes and test ids; text and opacity may change.
    const layoutOf = (node: Element): string =>
      `<${node.tagName} ${Arr.join(
        Arr.filter(
          Str.split(node.getAttribute("class") ?? "", " "),
          (c) => !Str.startsWith("opacity-")(c),
        ),
        " ",
      )} ${node.getAttribute("testID") ?? ""}>${Arr.join(Arr.map(Arr.fromIterable(node.children), layoutOf), "")}</>`;
    const layoutFor = async (state: Intent["state"]) => {
      rows = [intent("row", "priceList.update", state, { name: "Hosting" })];
      await root.render(
        <ApiContext.Provider value={stubbed}>
          <TestProviders overlay={recordedOverlay()}>
            <WorkspaceProvider
              workspace={WORKSPACE}
              workspaces={[WORKSPACE]}
              reload={() => undefined}
            >
              <SyncScreen key={state._tag} />
            </WorkspaceProvider>
          </TestProviders>
        </ApiContext.Provider>,
      );
      await waitForRender({
        check: () => byTestId("sync-discard-row") !== null,
        attempts: 100,
        label: `sync row (${state._tag})`,
      });
      const row = byTestId("sync-row-row");
      if (row === null) throw new Error("Missing sync row");
      return layoutOf(row);
    };
    try {
      const layouts = [
        await layoutFor({ _tag: "Queued" }),
        await layoutFor({ _tag: "InFlight", since: 1 }),
        await layoutFor({ _tag: "Backoff", until: 2 }),
      ];
      expect(layouts[1]).toBe(layouts[0]);
      expect(layouts[2]).toBe(layouts[0]);
    } finally {
      await root.render(null);
      await api.dispose();
    }
  });
});
