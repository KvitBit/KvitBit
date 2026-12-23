import { describe, expect, spyOn, test } from "bun:test";
import {
  CurrencyCode,
  PriceListItemId,
  PriceListItemInput,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { Remote as RemoteOps } from "@kvitbit/ui-port/api";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import { Autosave } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Network from "expo-network";
import { act, type ReactElement } from "react";
import { makeApiRunner, makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { ApiProvider } from "../../runtime/api-provider-view";
import { ApiContext } from "../../runtime/api-runtime";
import { SessionProvider } from "../../session/session-provider";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import {
  layoutSignature,
  scenarioSyncState,
  TRANSPORT_SCENARIOS,
} from "../../testing/layout-signature";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { reactEventHandler } from "../documents/react-event.test-utils";
import { reconnectNetwork } from "../shared/reconnect.test-utils";
import {
  buildPriceListInput,
  emptyPriceListForm,
  normalizeDecimalInput,
  type PriceListItemRecord,
  parsePriceListItem,
  pendingPriceListForm,
  priceListFormFromItem,
  reloadPriceListItem,
  validatePriceListForm,
} from "./model";

installExpoRouterStandIn();

const { allText, findAll, hostTree } = await import("../../testing/element-tree");
const { TestProviders } = await import("../../testing/providers");
const { backButtonsAt } = await import("../../testing/back-buttons");
const { PriceListContent, PriceListScreen } = await import("./price-list-screen");
const { PriceListProbe } = await import("./price-list.test-probe");
const { SyncScreen } = await import("../sync/sync-screen");

import type { usePriceList } from "./use-price-list";

const CZK = CurrencyCode.make("CZK");

const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("01937c7a-0000-7000-8000-000000000001"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const sampleItem: PriceListItemRecord = {
  id: PriceListItemId.make("01937c7a-0000-7000-8000-8f761e425cb5"),
  name: "Senior Consulting",
  description: "Architecture & code review",
  unit: "h",
  unitPrice: BigDecimal.fromNumberUnsafe(2400),
  currency: CZK,
  vat: "standard",
  archived: false,
  revision: 2,
};

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

describe("price list model", () => {
  test("stale editor reload searches the unfiltered list for the latest active revision", async () => {
    const changed = {
      ...sampleItem,
      unitPrice: "2400",
      name: "Renamed elsewhere",
      revision: sampleItem.revision + 1,
    };
    const requested: URL[] = [];
    let archived = false;
    const server = Bun.serve({
      port: 0,
      fetch: (req) => {
        requested.push(new URL(req.url));
        return Response.json([{ ...changed, archived }]);
      },
    });

    const api = makeApiRunner(server.url.origin, sessionCookie, () => "en");
    const reload = () =>
      api.store((store) =>
        reloadPriceListItem({
          store,
          workspaceId: workspace.id,
          editingId: sampleItem.id,
        }),
      );
    try {
      const current = await reload();
      if (current._tag !== "Ok" || current.value === undefined) {
        throw new Error("Expected the renamed item");
      }
      expect(priceListFormFromItem(current.value)).toMatchObject({
        name: changed.name,
        editingRevision: changed.revision,
      });
      expect(requested[0]?.pathname).toBe(`/api/v1/workspaces/${workspace.id}/price-list-items`);
      expect(requested[0]?.search).toBe("");

      archived = true;
      const removed = await reload();
      expect(removed).toMatchObject({ _tag: "Ok", value: undefined });
    } finally {
      await api.dispose();
      server.stop(true);
    }
  });

  test("parses PriceListItemView and normalizes Czech decimal inputs", () => {
    const parsed = parsePriceListItem({
      id: "01937c7a-0000-7000-8000-8f761e425cb5",
      name: "Hosting",
      description: "Monthly plan",
      unit: "month",
      unitPrice: "499.50",
      currency: "CZK",
      vat: "reduced",
      archived: false,
      revision: 1,
    });
    expect(parsed?.name).toBe("Hosting");
    expect(parsed?.vat).toBe("reduced");
    expect(parsePriceListItem({ bad: true })).toBeNull();

    expect(normalizeDecimalInput("1 250,50")).toBe("1250.50");
    expect(normalizeDecimalInput(" 49.90 ")).toBe("49.90");
  });

  test("validates price list form and builds wire payload", () => {
    const emptyErrors = validatePriceListForm(emptyPriceListForm());
    expect(emptyErrors["name"]).toBe("name_required");
    expect(emptyErrors["unitPrice"]).toBe("price_invalid");

    const form = priceListFormFromItem(sampleItem);
    expect(validatePriceListForm(form)).toEqual({});

    const payload = buildPriceListInput({
      ...form,
      unitPrice: "2 500,50",
      description: "  ",
    });
    expect(payload).toEqual(
      PriceListItemInput.make({
        name: "Senior Consulting",
        description: null,
        unit: "h",
        unitPrice: BigDecimal.fromStringUnsafe("2500.50"),
        currency: CurrencyCode.make("CZK"),
        vat: "standard",
      }),
    );
  });
});

describe("PriceListContent", () => {
  test("renders items with formatted price, unit, VAT treatment and edit/archive actions", () => {
    const edited: PriceListItemRecord[] = [];
    const archived: PriceListItemRecord[] = [];
    const tree = hostTree(
      <PriceListContent
        workspace={workspace}
        searchText=""
        onChangeSearchText={() => undefined}
        includeArchived={false}
        onChangeIncludeArchived={() => undefined}
        itemsRemote={RemoteOps.ready([sampleItem])}
        rows={[{ id: sampleItem.id, item: sampleItem, sync: "synced", pendingForm: null }]}
        onContinuePending={() => undefined}
        onRetry={() => undefined}
        editor={null}
        onStartCreate={() => undefined}
        onStartEdit={(item) => {
          edited.push(item);
        }}
        onArchive={(item) => {
          archived.push(item);
        }}
        onClearFilters={() => undefined}
      />,
      within,
    );

    const text = allText(tree);
    expect(text).toContain("Senior Consulting");
    expect(text).toContain("/ h");
    expect(text).toContain("Architecture & code review");

    const pressables = findAll<{ onPress?: () => void }>(tree, "Pressable");
    Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => allText(p) === "Edit"),
    )?.props.onPress?.();
    Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => allText(p) === "Archive"),
    )?.props.onPress?.();
    expect(edited[0]?.id).toBe(PriceListItemId.make("01937c7a-0000-7000-8000-8f761e425cb5"));
    expect(archived[0]?.id).toBe(PriceListItemId.make("01937c7a-0000-7000-8000-8f761e425cb5"));
  });

  test("a pending edit decorates its row in place at every network latency", () => {
    const edit = {
      id: "01937c7a-0000-7000-8000-8f761e425cc0",
      kind: "priceList.update",
      scope: { _tag: "Workspace", workspaceId: workspace.id, userId: "u" },
      aggregate: `priceList:${sampleItem.id}`,
      target: { _tag: "Server", id: sampleItem.id },
      requestKey: "k",
      expectedRevision: 2,
      payload: null,
      attempts: 0,
      firstSentAt: null,
      createdAt: 0,
      seq: 1,
      state: { _tag: "Queued" },
    } as const;
    const signatures = Arr.map(TRANSPORT_SCENARIOS, (scenario) => {
      const sync = scenarioSyncState({ intent: edit, scenario });
      const tree = hostTree(
        <PriceListContent
          workspace={workspace}
          searchText=""
          onChangeSearchText={() => undefined}
          includeArchived={false}
          onChangeIncludeArchived={() => undefined}
          itemsRemote={RemoteOps.ready([sampleItem])}
          rows={[
            {
              id: sampleItem.id,
              item: sampleItem,
              sync,
              pendingForm: scenario.state === null ? null : priceListFormFromItem(sampleItem),
            },
          ]}
          onContinuePending={() => undefined}
          onRetry={() => undefined}
          editor={null}
          onStartCreate={() => undefined}
          onStartEdit={() => undefined}
          onArchive={() => undefined}
          onClearFilters={() => undefined}
        />,
        within,
      );
      return {
        label: scenario.label,
        sync,
        layout: layoutSignature({
          node: tree,
          isSlot: (id) => Str.startsWith("price-list-sync-")(id),
        }),
      };
    });
    expect(Arr.map(signatures, ({ label, sync }) => [label, sync])).toEqual([
      ["idle", "synced"],
      ["offline", "deferred"],
      ["50ms", "sending"],
      ["700ms", "sending"],
      ["3s", "sending"],
      [">10s", "deferred"],
    ]);
    for (const { layout } of signatures) expect(layout).toBe(signatures[0]?.layout ?? "");
  });

  test("renders inline editor with stale revision reload and saves", () => {
    let reloaded = 0;
    const noop = () => undefined;
    const tree = hostTree(
      <PriceListContent
        workspace={workspace}
        searchText=""
        onChangeSearchText={noop}
        includeArchived={false}
        onChangeIncludeArchived={noop}
        itemsRemote={RemoteOps.ready([sampleItem])}
        rows={[{ id: sampleItem.id, item: sampleItem, sync: "synced", pendingForm: null }]}
        onContinuePending={() => undefined}
        onRetry={noop}
        editor={{
          form: priceListFormFromItem(sampleItem),
          onChangeForm: noop,
          onBlur: noop,
          autosave: {
            state: Autosave.init(),
            markDirty: noop,
            commitNow: noop,
            flush: noop,
            retry: noop,
            markReloaded: noop,
            recordIntent: noop,
            needsLeaveGuard: false,
          },
          clientErrors: {},
          serverIssues: [],
          bannerError: null,
          staleRevision: true,
          onReload: () => reloaded++,
          onSave: noop,
          onClose: noop,
          saving: false,
        }}
        onStartCreate={noop}
        onStartEdit={noop}
        onArchive={noop}
        onClearFilters={noop}
      />,
      within,
    );

    const text = allText(tree);
    expect(text).toContain("Edit: Senior Consulting");
    expect(text).toContain("Reload");

    const pressables = findAll<{ testID?: string; onPress?: () => void }>(tree, "Pressable");
    expect(
      Arr.findFirst(pressables, (p) => p.props.testID === "price-list-save-button").pipe(
        Option.getOrUndefined,
      ),
    ).toBeUndefined();
    Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => Str.includes("Reload")(allText(p))),
    )?.props.onPress?.();
    expect(reloaded).toBe(1);
  });

  test("renders explicit Add button without Cancel for new price list items", () => {
    let added = 0;
    const noop = () => undefined;
    const tree = hostTree(
      <PriceListContent
        workspace={workspace}
        searchText=""
        onChangeSearchText={noop}
        includeArchived={false}
        onChangeIncludeArchived={noop}
        itemsRemote={RemoteOps.ready([sampleItem])}
        rows={[{ id: sampleItem.id, item: sampleItem, sync: "synced", pendingForm: null }]}
        onContinuePending={() => undefined}
        onRetry={noop}
        editor={{
          form: emptyPriceListForm(),
          onChangeForm: noop,
          onBlur: noop,
          autosave: {
            state: Autosave.init(),
            markDirty: noop,
            commitNow: noop,
            flush: noop,
            retry: noop,
            markReloaded: noop,
            recordIntent: noop,
            needsLeaveGuard: false,
          },
          clientErrors: {},
          serverIssues: [],
          bannerError: null,
          staleRevision: false,
          onReload: noop,
          onSave: () => added++,
          onClose: noop,
          saving: false,
        }}
        onStartCreate={noop}
        onStartEdit={noop}
        onArchive={noop}
        onClearFilters={noop}
      />,
      within,
    );

    const pressables = findAll<{ testID?: string; onPress?: () => void }>(tree, "Pressable");
    Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => p.props.testID === "price-list-add-button"),
    )?.props.onPress?.();
    expect(added).toBe(1);
    expect(allText(tree)).not.toContain("Cancel");
  });

  test("shows empty state and hides write actions when workspace is closed", () => {
    const tree = hostTree(
      <PriceListContent
        workspace={{ ...workspace, closed: true }}
        searchText=""
        onChangeSearchText={() => undefined}
        includeArchived={false}
        onChangeIncludeArchived={() => undefined}
        itemsRemote={RemoteOps.ready([])}
        rows={[]}
        onContinuePending={() => undefined}
        onRetry={() => undefined}
        editor={null}
        onStartCreate={() => undefined}
        onStartEdit={() => undefined}
        onArchive={() => undefined}
        onClearFilters={() => undefined}
      />,
      within,
    );

    const text = allText(tree);
    expect(text).toContain("No items yet");
    expect(text).not.toContain("Add your first item");
  });
});

describe("usePriceList autosave", () => {
  const root = clientRoot();

  test.each(["existing", "created"])(
    "reconnect advances only the %s item’s own revision and preserves newer input",
    async (source) => {
      const network = reconnectNetwork();
      const writes: Array<string | null> = [];
      let revision = sampleItem.revision;
      let itemId: PriceListItemId = sampleItem.id;
      const item = () => ({ ...sampleItem, id: itemId, revision, unitPrice: "2400" });
      const server = Bun.serve({
        port: 0,
        fetch: async (req) => {
          if (Str.endsWith("/changes")(new URL(req.url).pathname))
            return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
          if (req.method === "GET") return Response.json([item()]);
          if (req.method === "POST") {
            const decoded = Schema.decodeUnknownOption(Schema.Struct({ id: PriceListItemId }))(
              await req.json(),
            );
            if (Option.isSome(decoded)) {
              itemId = decoded.value.id;
            }
            return Response.json(item(), { status: 201 });
          }
          const match = req.headers.get("if-match");
          writes.push(match);
          if (match !== `"${revision}"`)
            return Response.json(
              { _tag: "PreconditionFailed", currentRevision: revision },
              { status: 412 },
            );
          revision += 1;
          return Response.json(item());
        },
      });
      const api = makeSessionApiRunner({
        origin: server.url.origin,
        credentials: sessionCookie,
        acceptLanguage: () => "en",
        userId: `price-reconnect-${source}`,
      });
      let hook: ReturnType<typeof usePriceList> | undefined;
      const current = () => {
        if (hook === undefined) throw new Error("Missing price list");
        return hook;
      };
      const edit = (name: string, flush: boolean) =>
        act(() => {
          current().draft.handleChangeForm((prev) => ({ ...prev, name }));
          if (flush) current().autosave.flush();
        });
      try {
        await root.render(
          within(
            <ApiContext.Provider value={api}>
              <PriceListProbe
                api={api}
                workspaceId={workspace.id}
                sink={(value) => {
                  hook = value;
                }}
              />
            </ApiContext.Provider>,
          ),
        );
        await waitForRender({
          check: () => current().itemsRemote.state._tag === "Ready",
          attempts: 150,
          label: "initial list",
        });
        network.disconnect();
        if (source === "created") {
          await act(() => current().draft.openCreate());
          await act(() => {
            current().draft.handleChangeForm((form) => ({
              ...form,
              name: "Local item",
              unitPrice: "2400",
            }));
          });
          await act(async () => {
            await current().handleSave();
          });
          await waitForRender({
            check: () => current().pending.length === 1,
            attempts: 150,
            label: "pending create",
          });
          const [record] = current().pending;
          const draft = record === undefined ? null : pendingPriceListForm(record);
          if (draft === null) throw new Error("Missing pending draft");
          await act(() => current().openForm(draft));
        } else {
          await act(() => current().draft.openEdit(sampleItem));
        }
        await edit("Offline", true);
        await waitForRender({
          check: () =>
            current().pending.length === 1 &&
            current().autosave.state.status._tag === "WaitingToSync",
          attempts: 150,
          label: "queued offline edit",
        });
        expect(writes).toEqual([]);
        await edit("Still typing", false);
        await network.reconnect();
        await waitForRender({
          check: () => current().draft.form?.editingRevision === 3,
          attempts: 150,
          label: "reconnected revision 3",
        });
        expect(current().draft.form?.name).toBe("Still typing");
        expect(current().draft.form?.editingId).toBe(itemId);
        await act(() => current().autosave.flush());
        await waitForRender({
          check: () => current().draft.form?.editingRevision === 4,
          attempts: 150,
          label: "flushed revision 4",
        });
        revision += 1;
        await edit("Concurrent change", true);
        await waitForRender({
          check: () => current().autosave.state.status._tag === "Stale",
          attempts: 150,
          label: "stale conflict",
        });
        expect(writes).toEqual(['"2"', '"3"', '"4"']);
      } finally {
        await root.render(null);
        await api.session((session) => session.signOut("discardUnsynced"));
        await api.dispose();
        network.restore();
        server.stop(true);
      }
    },
  );

  test("a queued catalog create reopens with the latest edit and keeps the original target", async () => {
    const offline = spyOn(Network, "getNetworkStateAsync").mockResolvedValue({
      isConnected: false,
    });
    const server = Bun.serve({
      port: 0,
      fetch: (req) =>
        req.method === "GET"
          ? Response.json([])
          : Response.json({ _tag: "Unavailable" }, { status: 503 }),
    });
    const start = () =>
      makeSessionApiRunner({
        origin: server.url.origin,
        credentials: sessionCookie,
        acceptLanguage: () => "en",
        userId: "price-offline",
      });
    let api = start();
    let hook: ReturnType<typeof usePriceList> | undefined;
    const current = () => {
      if (hook === undefined) throw new Error("Missing price list");
      return hook;
    };
    const mount = () =>
      root.render(
        within(
          <ApiContext.Provider value={api}>
            <PriceListProbe
              api={api}
              workspaceId={workspace.id}
              sink={(value) => {
                hook = value;
              }}
            />
          </ApiContext.Provider>,
        ),
      );
    try {
      await mount();
      await act(() => current().draft.openCreate());
      await act(() => {
        current().draft.handleChangeForm((form) => ({
          ...form,
          name: "Local item",
          unitPrice: "25.5",
        }));
      });
      await act(async () => {
        await current().handleSave();
      });
      expect(current().draft.bannerError).toBeNull();
      expect(current().draft.form).toBeNull();
      await waitForRender({
        check: () => current().pending.length === 1,
        attempts: 100,
        label: "pending create",
      });
      const [initial] = current().pending;
      if (initial === undefined) throw new Error("Missing queued item");
      const draft = pendingPriceListForm(initial);
      if (draft === null) throw new Error("Missing draft");
      await act(() => current().openForm(draft));
      await act(() => {
        current().draft.handleChangeForm((form) => ({ ...form, name: "Edited locally" }));
        current().autosave.flush();
      });
      await waitForRender({
        check: () => current().pending[0]?.latest.kind === "priceList.update",
        label: "pending edit",
        attempts: 100,
      });
      await root.render(null);
      await api.dispose();
      api = start();
      await mount();
      await waitForRender({
        check: () =>
          current().pending.length === 1 && current().pending[0]?.head.state._tag !== "InFlight",
        attempts: 100,
        label: "restored pending create available for discard",
      });
      const [restored] = current().pending;
      if (restored === undefined) throw new Error("Missing restored item");
      expect(pendingPriceListForm(restored)).toMatchObject({
        name: "Edited locally",
        unitPrice: "25.5",
        editingId: draft.editingId,
        editingRevision: null,
      });
      expect(restored.latest.target).toEqual({ _tag: "Pending", intentId: initial.head.id });
      const overlay = recordedOverlay();
      await root.render(
        <TestProviders overlay={overlay}>
          <ApiContext.Provider value={api}>
            <WorkspaceProvider
              workspace={workspace}
              workspaces={[workspace]}
              reload={() => undefined}
            >
              <PriceListProbe
                api={api}
                workspaceId={workspace.id}
                sink={(value) => {
                  hook = value;
                }}
              />
              <SyncScreen />
            </WorkspaceProvider>
          </ApiContext.Provider>
        </TestProviders>,
      );
      const discardButton = () =>
        Option.getOrNull(
          Arr.findFirst(
            root.container().querySelectorAll("*"),
            (node) => node.getAttribute("testID") === `sync-discard-${restored.head.id}`,
          ),
        );
      await waitForRender({
        check: () => discardButton() !== null,
        attempts: 100,
        label: "Sync screen row for the restored create",
      });
      const pressDiscard = () => act(async () => reactEventHandler(discardButton(), "onPress")());
      overlay.answer = false;
      await pressDiscard();
      expect(current().pending[0]?.head.id).toBe(initial.head.id);
      overlay.answer = true;
      await pressDiscard();
      await waitForRender({
        check: () => current().pending[0]?.head.state._tag === "Stale",
        label: "discarded create leaves its follow-up for review",
        attempts: 100,
      });
      expect(current().pending[0]?.head.id).toBe(restored.latest.id);
    } finally {
      await root.render(null);
      await api.session((session) => session.signOut("discardUnsynced"));
      await api.dispose();
      offline.mockRestore();
      server.stop(true);
    }
  });

  test("a warm price list preserves conflicts and intervening edits until validation", async () => {
    let reads = 0;
    let mode: "warm" | "offline" | "held" | "online" = "warm";
    const pending = Promise.withResolvers<Response>();
    const latest = { ...sampleItem, revision: 3, name: "Server name", unitPrice: "2400" };
    const server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        if (Str.endsWith("/changes")(path))
          return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
        if (req.method !== "GET")
          return Response.json({ _tag: "PreconditionFailed", currentRevision: 3 }, { status: 412 });
        if (!Str.endsWith("/price-list-items")(path))
          return Response.json({ items: [], nextCursor: null });
        reads += 1;
        if (mode === "offline") return new Response(null, { status: 503 });
        if (mode === "held") return pending.promise;
        return Response.json([mode === "warm" ? { ...sampleItem, unitPrice: "2400" } : latest]);
      },
    });
    const api = makeSessionApiRunner({
      origin: server.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "price-conflict",
    });
    let hook: ReturnType<typeof usePriceList> | undefined;
    const current = () => {
      if (hook === undefined) throw new Error("Missing price list");
      return hook;
    };
    try {
      await api.store((store) =>
        store.list({ collection: "priceListItems", workspaceId: workspace.id, query: {} }),
      );
      await api.session((session) => session.sync(workspace.id));
      const warm = await api.store((store) =>
        store.list({ collection: "priceListItems", workspaceId: workspace.id, query: {} }),
      );
      expect(warm._tag === "Ok" && warm.value.source).toBe("cache");
      await root.render(
        within(
          <ApiContext.Provider value={api}>
            <PriceListProbe
              api={api}
              workspaceId={workspace.id}
              sink={(value) => {
                hook = value;
              }}
            />
          </ApiContext.Provider>,
        ),
      );
      await waitForRender({
        check: () => current().itemsRemote.state._tag === "Ready",
        attempts: 100,
      });
      await act(() => current().draft.openEdit(sampleItem));
      await act(() => {
        current().draft.handleChangeForm((prev) => ({ ...prev, name: "Typed" }), "text");
        current().autosave.flush();
      });
      await waitForRender({
        check: () => current().autosave.state.status._tag === "Stale",
        attempts: 150,
      });
      mode = "offline";
      const before = reads;
      await act(() => current().handleReload());
      await waitForRender({ check: () => reads > before, attempts: 100 });
      expect(current().draft.form?.name).toBe("Typed");
      expect(current().autosave.state.status._tag).toBe("Stale");
      mode = "held";
      const previous = reads;
      await act(() => current().handleReload());
      await waitForRender({ check: () => reads > previous, attempts: 100 });
      await act(() =>
        current().draft.handleChangeForm((prev) => ({ ...prev, name: "Newer edit" }), "text"),
      );
      await act(async () => {
        pending.resolve(Response.json([latest]));
        await Bun.sleep(100);
      });
      expect(current().draft.form?.name).toBe("Newer edit");
      mode = "online";
      await act(() => current().handleReload());
      await waitForRender({
        check: () => current().draft.form?.name === latest.name,
        attempts: 100,
      });
      expect(current().draft.form?.editingRevision).toBe(3);
      expect(current().autosave.state.status._tag).not.toBe("Stale");
    } finally {
      await root.render(null);
      await api.dispose();
      server.stop(true);
    }
  });

  test("uses updated revision for trailing edit and keeps editor open when close flush fails", async () => {
    const ifMatches: Array<string | null> = [];
    let releaseFirst: (() => void) | null = null;
    let failNext = false;
    let rev = sampleItem.revision;

    const server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        if (req.method === "GET") {
          return Response.json([{ ...sampleItem, unitPrice: "2400", revision: rev }]);
        }
        if (req.method === "PUT" || req.method === "PATCH") {
          ifMatches.push(req.headers.get("if-match"));
          if (ifMatches.length === 1) {
            const gate = Promise.withResolvers<void>();
            releaseFirst = gate.resolve;
            await gate.promise;
          }
          if (failNext) {
            failNext = false;
            return Response.json({ _tag: "Unavailable" }, { status: 503 });
          }
          rev += 1;
          return Response.json({ ...sampleItem, unitPrice: "2400", revision: rev });
        }
        return Response.json({ _tag: "NotFound" }, { status: 404 });
      },
    });

    const api = makeSessionApiRunner({
      origin: server.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "price-list-test-user",
      ephemeral: true,
    });
    let hook: ReturnType<typeof usePriceList> | undefined;
    const current = () => {
      if (hook === undefined) throw new Error("hook not rendered");
      return hook;
    };

    try {
      await root.render(
        within(
          <ApiProvider token="tok" origin={server.url.origin}>
            <PriceListProbe
              api={api}
              workspaceId={workspace.id}
              sink={(v) => {
                hook = v;
              }}
            />
          </ApiProvider>,
        ),
      );
      await act(() => {
        current().draft.openEdit(sampleItem);
      });
      await act(() => {
        current().draft.handleChangeForm((prev) => ({ ...prev, name: "First Edit" }), "text");
        current().autosave.flush();
      });
      await waitForRender({ check: () => releaseFirst !== null, attempts: 50 });

      // Trailing edit while first PATCH is in-flight.
      await act(() => {
        current().draft.handleChangeForm((prev) => ({ ...prev, name: "Second Edit" }), "text");
      });
      await act(() => {
        releaseFirst?.();
      });
      await waitForRender({
        check: () => ifMatches.length === 2 && current().autosave.state.status._tag === "Saved",
        attempts: 50,
      });
      expect(ifMatches).toEqual(['"2"', '"3"']);

      // Close while dirty when flush fails -> editor stays open.
      failNext = true;
      await act(() => {
        current().draft.handleChangeForm((prev) => ({ ...prev, name: "Third Edit" }), "text");
        current().draft.closeEditor();
      });
      await waitForRender({
        check: () => current().autosave.state.status._tag === "Failed",
        attempts: 50,
      });
      expect(current().draft.form).not.toBeNull();

      // Retry succeeds, then close closes immediately.
      await act(() => {
        current().autosave.retry();
      });
      await waitForRender({
        check: () => current().autosave.state.status._tag === "Saved",
        attempts: 50,
      });
      await act(() => {
        current().draft.closeEditor();
      });
      await waitForRender({ check: () => current().draft.form === null, attempts: 50 });
      expect(current().draft.form).toBeNull();
    } finally {
      await api.dispose();
      server.stop(true);
    }
  });
});

describe("PriceListScreen", () => {
  const inWorkspace = (node: ReactElement) => (
    <TestProviders>
      <SessionProvider>
        <ApiProvider token={null}>
          <WorkspaceProvider
            workspace={workspace}
            workspaces={[workspace]}
            reload={() => undefined}
          >
            {node}
          </WorkspaceProvider>
        </ApiProvider>
      </SessionProvider>
    </TestProviders>
  );

  test("phones reach the price list from More, so it offers Back; the wide rail lists it", () => {
    expect(backButtonsAt(390, <PriceListScreen />, inWorkspace)).toBe(1);
    expect(backButtonsAt(600, <PriceListScreen />, inWorkspace)).toBe(0);
    expect(backButtonsAt(1280, <PriceListScreen />, inWorkspace)).toBe(0);
  });
});
