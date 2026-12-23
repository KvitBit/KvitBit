import { describe, expect, spyOn, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { Href } from "expo-router";
import FileText from "lucide-react-native/icons/file-text";
import House from "lucide-react-native/icons/house";
import Menu from "lucide-react-native/icons/menu";
import Receipt from "lucide-react-native/icons/receipt";
import { act, type ReactElement, useEffect } from "react";
import { BackHandler, Platform } from "react-native";
import { reactEventHandler } from "../features/documents/react-event.test-utils";
import { hrefOf } from "../navigation/routes";
import { clientRoot } from "../testing/client-root";
import { allText, findAll, hostTree } from "../testing/element-tree";
import { expoRouterStandIn, installExpoRouterStandIn } from "../testing/expo-router-stand-in";
import { TestProviders } from "../testing/providers";
import { type OverlayObstruction, ReportObstructionContext } from "../ui/overlay-context";
import { WorkspaceProvider } from "../workspace/workspace-provider";
import {
  activeDockRoute,
  createMenuActions,
  DOCK_HEIGHT,
  dockBadge,
  dockGeometry,
  dockLabelKey,
  isTopLevelDockRoute,
} from "./floating-tab-bar-model";

const pushed: Href[] = [];
installExpoRouterStandIn(() => ({
  ...expoRouterStandIn(),
  // The dock renders on a focused workspace screen.
  useFocusEffect: (effect: () => undefined | (() => void)) => useEffect(effect, [effect]),
  router: {
    back: () => undefined,
    canGoBack: () => false,
    push: (href: Href) => pushed.push(href),
    replace: (href: string) => pushed.push(href),
  },
}));

const { FloatingTabBar, FloatingTabBarView } = await import("./floating-tab-bar");

const ws = (overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary => ({
  id: WorkspaceId.make("01937c7a-0000-7000-8000-769446044ae9"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
  ...overrides,
});

const TABS = [
  { route: "index", label: "Home", icon: House },
  { route: "documents", label: "Documents", icon: FileText },
  { route: "expenses", label: "Expenses", icon: Receipt, badge: { count: 3, blocked: false } },
  { route: "more", label: "More", icon: Menu },
] as const;

const ROUTES = Arr.map(["index", "documents", "expenses", "more", "contacts"], (name) => ({
  key: `${name}-key`,
  name,
}));

const geometry = dockGeometry({ bottom: 34, left: 0, right: 0 });

const withProviders = (workspace: WorkspaceSummary) => (node: ReactElement) => (
  <TestProviders locale="en">
    <WorkspaceProvider workspace={workspace} workspaces={[workspace]} reload={() => undefined}>
      {node}
    </WorkspaceProvider>
  </TestProviders>
);

describe("floating-tab-bar-model", () => {
  test("lifts the dock 8 dp above the bottom inset and never onto a bare edge", () => {
    expect(dockGeometry({ bottom: 34, left: 0, right: 0 })).toEqual({
      bottom: 42,
      top: 42 + DOCK_HEIGHT,
      side: 12,
      clearance: 42 + DOCK_HEIGHT + 24,
    });
    expect(dockGeometry({ bottom: 24, left: 0, right: 0 }).bottom).toBe(32);
    expect(dockGeometry({ bottom: 48, left: 0, right: 0 }).bottom).toBe(56);
    expect(dockGeometry({ bottom: 0, left: 0, right: 0 }).bottom).toBe(16);
    expect(dockGeometry({ bottom: 21, left: 47, right: 47 }).side).toBe(47);
  });

  test("labels the Dashboard destination Home", () => {
    expect(dockLabelKey("dashboard")).toBe("shell.nav.home");
    expect(dockLabelKey("expenses")).toBe("shell.nav.expenses");
  });

  test("highlights More for routes without a dock button", () => {
    const dockRoutes = ["index", "documents", "expenses", "more"];
    expect(activeDockRoute({ focused: "documents", dockRoutes })).toBe("documents");
    expect(activeDockRoute({ focused: "contacts", dockRoutes })).toBe("more");
    expect(activeDockRoute({ focused: "settings", dockRoutes })).toBe("more");
  });

  test("shows the dock only on top-level tab routes and hides it on deep routes", () => {
    for (const path of [
      "/w/acme",
      "/w/acme/",
      "/w/acme/documents",
      "/w/acme/documents/",
      "/w/acme/expenses",
      "/w/acme/more",
      "/app/w/acme",
      "/app/w/acme/documents",
      "/app/w/acme/more/",
    ]) {
      expect(isTopLevelDockRoute({ pathname: path, ws: "acme" })).toBe(true);
    }
    for (const path of [
      "/w/acme/documents/new/invoice",
      "/w/acme/documents/doc-1",
      "/w/acme/documents/doc-1/edit",
      "/w/acme/expenses/capture",
      "/w/acme/expenses/exp-1",
      "/w/acme/contacts",
      "/w/acme/contacts/new",
      "/w/acme/templates",
      "/w/acme/templates/tpl-1",
      "/w/acme/price-list",
      "/w/acme/reports/cashflow",
      "/w/acme/settings",
      "/w/acme/settings/branding",
      "/w/acme/settings/document-defaults",
      "/w/acme/settings/team",
      "/w/acme/settings/notifications",
      "/w/acme/account",
      "/w/acme/account/profile",
      "/notifications",
      "/app/notifications",
      "/w/other/documents",
    ]) {
      expect(isTopLevelDockRoute({ pathname: path, ws: "acme" })).toBe(false);
    }
  });

  test("offers every Create action to writers, each on an existing route", () => {
    const actions = createMenuActions(ws());
    expect(Arr.map(actions, (a) => [a.id, hrefOf(a.route)])).toEqual([
      ["newInvoice", "/w/acme/documents/new/invoice"],
      ["fromTemplate", "/w/acme/templates"],
      ["snapReceipt", "/w/acme/expenses/capture"],
      ["recordPayment", "/w/acme/documents?status=issued&settlement=unpaid"],
      ["addContact", "/w/acme/contacts/new"],
    ]);
  });

  test("offers nothing to accountants or in closed Workspaces", () => {
    expect(createMenuActions(ws({ role: "accountant" }))).toEqual([]);
    expect(createMenuActions(ws({ closed: true }))).toEqual([]);
    expect(createMenuActions(ws({ role: "member" }))).toHaveLength(5);
  });
});

describe("FloatingTabBarView", () => {
  const view = (menuOpen: boolean, calls: Array<string> = [], workspace = ws()) =>
    hostTree(
      <FloatingTabBarView
        tabs={TABS}
        active="more"
        geometry={geometry}
        actions={createMenuActions(workspace)}
        menuOpen={menuOpen}
        onPressTab={(route) => calls.push(`tab:${route}`)}
        onToggleMenu={() => calls.push("toggle")}
        onCloseMenu={() => calls.push("close")}
        onPressAction={(action) => calls.push(`action:${action.id}`)}
      />,
      withProviders(workspace),
    );
  const pressables = (tree: ReturnType<typeof view>) =>
    findAll<{
      testID?: string;
      accessibilityLabel?: string;
      accessibilityState?: { selected?: boolean; expanded?: boolean };
      onPress?: () => void;
    }>(tree, "Pressable");
  const byId = (tree: ReturnType<typeof view>, id: string) =>
    Option.getOrUndefined(Arr.findFirst(pressables(tree), (p) => p.props.testID === id));

  test("renders four tabs, marks the active one and shows the Expenses badge", () => {
    const calls: Array<string> = [];
    const tree = view(false, calls);
    const tabs = Arr.filter(pressables(tree), (p) =>
      Str.startsWith("dock-tab-")(p.props.testID ?? ""),
    );
    expect(Arr.map(tabs, (p) => p.props.testID)).toEqual([
      "dock-tab-index",
      "dock-tab-documents",
      "dock-tab-expenses",
      "dock-tab-more",
    ]);
    expect(byId(tree, "dock-tab-more")?.props.accessibilityState?.selected).toBe(true);
    expect(byId(tree, "dock-tab-index")?.props.accessibilityState?.selected).toBe(false);
    const tablist = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ accessibilityRole?: string; className?: string }>(tree, "View"),
        (v) => v.props.accessibilityRole === "tablist",
      ),
    );
    expect(tablist?.props.className).toContain("pt-1");
    expect(
      Arr.filter(findAll(tree, "View"), (v) => v.props.testID === "tab-bit-active"),
    ).toHaveLength(1);
    expect(
      Arr.filter(findAll(tree, "View"), (v) => v.props.testID === "tab-bit-inactive"),
    ).toHaveLength(3);
    expect(byId(tree, "dock-tab-expenses")?.props.accessibilityLabel).toBe(
      "Expenses, 3 uploads pending",
    );
    expect(Arr.some(findAll(tree, "View"), (v) => v.props.testID === "dock-badge")).toBe(true);
    byId(tree, "dock-tab-documents")?.props.onPress?.();
    expect(calls).toEqual(["tab:documents"]);
  });

  test("tints the Expenses badge with the error role while an upload is blocked", () => {
    const badgeColor = (blocked: boolean) => {
      const tree = hostTree(
        <FloatingTabBarView
          tabs={[
            { route: "expenses", label: "Expenses", icon: Receipt, badge: { count: 1, blocked } },
          ]}
          active="expenses"
          geometry={geometry}
          actions={[]}
          menuOpen={false}
          onPressTab={() => undefined}
          onToggleMenu={() => undefined}
          onCloseMenu={() => undefined}
          onPressAction={() => undefined}
        />,
        withProviders(ws()),
      );
      return Arr.findFirst(
        findAll<{ testID?: string; style?: { backgroundColor?: string } }>(tree, "View"),
        (v) => v.props.testID === "dock-badge",
      ).pipe(
        Option.flatMap((v) => Option.fromUndefinedOr(v.props.style?.backgroundColor)),
        Option.getOrUndefined,
      );
    };
    expect(badgeColor(true)).toBeDefined();
    expect(badgeColor(false)).toBeDefined();
    expect(badgeColor(true)).not.toBe(badgeColor(false));
  });

  test("the More tab carries the sync badge in its reserved slot, labelled for assistive tech", () => {
    const capture = { count: 0, blocked: false };
    const sync = { count: 2, blocked: true };
    expect(dockBadge({ section: "more", capture, sync, syncLabel: "Sync" })).toEqual({
      count: 2,
      blocked: true,
      label: "Sync",
    });
    expect(dockBadge({ section: "more", capture, sync: undefined, syncLabel: "Sync" })).toBe(
      undefined,
    );
    expect(dockBadge({ section: "expenses", capture, sync, syncLabel: "Sync" })).toBe(capture);
    expect(dockBadge({ section: "documents", capture, sync, syncLabel: "Sync" })).toBe(undefined);

    const tabsWith = (badge: { count: number; blocked: boolean; label: string } | undefined) =>
      hostTree(
        <FloatingTabBarView
          tabs={[{ route: "more", label: "More", icon: Menu, badge }]}
          active="more"
          geometry={geometry}
          actions={[]}
          menuOpen={false}
          onPressTab={() => undefined}
          onToggleMenu={() => undefined}
          onCloseMenu={() => undefined}
          onPressAction={() => undefined}
        />,
        withProviders(ws()),
      );
    const more = (tree: ReturnType<typeof tabsWith>) =>
      Arr.findFirst(
        findAll<{ testID?: string; accessibilityLabel?: string }>(tree, "Pressable"),
        (p) => p.props.testID === "dock-tab-more",
      ).pipe(Option.getOrUndefined);
    const badged = tabsWith({ count: 2, blocked: true, label: "Sync" });
    expect(more(badged)?.props.accessibilityLabel).toBe("More, Sync 2");
    expect(Arr.some(findAll(badged, "View"), (v) => v.props.testID === "dock-badge")).toBe(true);
    expect(more(tabsWith(undefined))?.props.accessibilityLabel).toBe("More");
  });

  test("closed: shows the Create button but neither the menu nor the scrim", () => {
    const tree = view(false);
    expect(byId(tree, "create-menu-toggle")?.props.accessibilityLabel).toBe("Create");
    expect(byId(tree, "create-menu-scrim")).toBeUndefined();
    expect(Arr.some(findAll(tree, "View"), (v) => v.props.testID === "create-menu")).toBe(false);
  });

  test("open: lists the Create actions above a scrim and turns + into close", () => {
    const calls: Array<string> = [];
    const tree = view(true, calls);
    const text = allText(tree);
    for (const label of [
      "New invoice",
      "From template",
      "Snap receipt",
      "Record payment",
      "Add a contact",
    ]) {
      expect(text).toContain(label);
    }
    expect(byId(tree, "create-menu-toggle")?.props.accessibilityLabel).toBe("Close");
    expect(byId(tree, "create-menu-toggle")?.props.accessibilityState?.expanded).toBe(true);
    byId(tree, "create-menu-recordPayment")?.props.onPress?.();
    byId(tree, "create-menu-scrim")?.props.onPress?.();
    byId(tree, "create-menu-toggle")?.props.onPress?.();
    expect(calls).toEqual(["action:recordPayment", "close", "toggle"]);
  });

  test("hides the Create button when no action is permitted", () => {
    const tree = view(false, [], ws({ role: "accountant" }));
    expect(byId(tree, "create-menu-toggle")).toBeUndefined();
    expect(byId(tree, "dock-tab-index")).toBeDefined();
  });
});

describe("FloatingTabBar", () => {
  const root = clientRoot();

  const harness = (workspace = ws()) => {
    const emitted: Array<string> = [];
    const navigated: Array<string> = [];
    const element = (at: number) =>
      withProviders(workspace)(
        <FloatingTabBar
          state={{ index: at, routes: ROUTES }}
          emitter={{
            emit: (event) => {
              emitted.push(event.target);
              return { defaultPrevented: false };
            },
          }}
          navigateToTab={(key) => navigated.push(key)}
          tabs={TABS}
          geometry={geometry}
        />,
      );
    return { emitted, navigated, element };
  };
  const query = (id: string) => root.container().querySelector(`[testid="${id}"]`);
  const press = (id: string) => act(async () => reactEventHandler(query(id), "onPress")());

  test("reports the dock's top edge so bottom toasts and banners clear it", async () => {
    const reports: Array<OverlayObstruction | undefined> = [];
    const report = (_id: string, obstruction: OverlayObstruction | undefined) => {
      reports.push(obstruction);
    };
    await root.render(
      <ReportObstructionContext.Provider value={report}>
        {harness().element(0)}
      </ReportObstructionContext.Provider>,
    );
    expect(Arr.last(reports)).toEqual(
      Option.some({ bottom: geometry.bottom + DOCK_HEIGHT, left: 0 }),
    );
    await root.render(null);
    expect(Arr.last(reports)).toEqual(Option.some(undefined));
  });

  test("tab presses emit tabPress and switch only to another tab", async () => {
    const h = harness();
    await root.render(h.element(0));
    await press("dock-tab-documents");
    await press("dock-tab-index");
    expect(h.emitted).toEqual(["documents-key", "index-key"]);
    expect(h.navigated).toEqual(["documents-key"]);
  });

  test("+ toggles the menu; an action navigates and closes it", async () => {
    pushed.length = 0;
    const h = harness();
    await root.render(h.element(0));
    expect(query("create-menu")).toBeNull();
    await press("create-menu-toggle");
    expect(query("create-menu")).not.toBeNull();
    await press("create-menu-toggle");
    expect(query("create-menu")).toBeNull();
    await press("create-menu-toggle");
    await press("create-menu-snapReceipt");
    expect(pushed).toEqual(["/w/acme/expenses/capture"]);
    expect(query("create-menu")).toBeNull();
  });

  test("opening Create on web never subscribes to hardware back", async () => {
    const os = Platform.OS;
    const add = spyOn(BackHandler, "addEventListener");
    try {
      Object.assign(Platform, { OS: "web" });
      await root.render(harness().element(0));
      await press("create-menu-toggle");
      expect(query("create-menu")).not.toBeNull();
      expect(add).not.toHaveBeenCalled();
      await press("create-menu-toggle");
    } finally {
      Object.assign(Platform, { OS: os });
      add.mockRestore();
    }
  });

  test("the scrim, Android back and a tab switch close the menu", async () => {
    const backHandlers: Array<() => boolean> = [];
    const original = BackHandler.addEventListener;
    BackHandler.addEventListener = (_event, handler) => {
      backHandlers.push(() => handler({ type: "hardwareBackPress", timeStamp: 0 }) === true);
      return { remove: () => undefined };
    };
    const h = harness();
    await root.render(h.element(0));
    await press("create-menu-toggle");
    await press("create-menu-scrim");
    expect(query("create-menu")).toBeNull();

    await press("create-menu-toggle");
    const consumed = await act(async () => Arr.last(backHandlers).pipe(Option.getOrThrow)());
    expect(consumed).toBe(true);
    expect(query("create-menu")).toBeNull();

    await press("create-menu-toggle");
    await root.render(h.element(1));
    expect(query("create-menu")).toBeNull();
    await root.render(h.element(0));
    expect(query("create-menu")).toBeNull();
    BackHandler.addEventListener = original;
  });

  test("accountants get the dock without a Create button", async () => {
    const h = harness(ws({ role: "accountant" }));
    await root.render(h.element(4));
    expect(query("create-menu-toggle")).toBeNull();
    expect(query("dock-tab-more")).not.toBeNull();
  });
});
