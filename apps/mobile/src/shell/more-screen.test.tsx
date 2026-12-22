import { describe, expect, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import { SettingsSection } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { Href } from "expo-router";
import { act, type ReactElement } from "react";
import { reactEventHandler } from "../features/documents/react-event.test-utils";
import { NotificationsContext } from "../features/notifications/notifications-context";
import { ApiProvider } from "../runtime/api-provider-view";
import { SessionProvider } from "../session/session-provider";
import { clientRoot } from "../testing/client-root";
import { allText, findAll, hostTree } from "../testing/element-tree";
import { expoRouterStandIn, installExpoRouterStandIn } from "../testing/expo-router-stand-in";
import { TestProviders } from "../testing/providers";
import { TestWindowDimensions } from "../testing/window-dimensions";
import { WorkspaceProvider } from "../workspace/workspace-provider";
import type { DockNavigator } from "./floating-tab-bar";
import {
  filterWorkspaces,
  hiddenTabItems,
  SETTINGS_NAV_GROUPS,
  SETTINGS_NAV_ITEMS,
  WEB_ONLY_SETTINGS,
} from "./more-model";

const TEXT_ARROW = /[▲▼]/u;

const navigated: Href[] = [];
const pushed: Href[] = [];
let currentPathname = "/w/acme";
installExpoRouterStandIn(() => ({
  ...expoRouterStandIn(),
  usePathname: () => currentPathname,
  router: {
    back: () => undefined,
    canGoBack: () => false,
    dismissAll: () => undefined,
    navigate: (href: Href) => navigated.push(href),
    push: (href: Href) => pushed.push(href),
    replace: (href: string) => pushed.push(href),
  },
}));

const { WorkspaceTabs } = await import("../../app/w/[ws]/_layout");
const { MoreScreen } = await import("./more-screen");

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

describe("more-model", () => {
  test("lists every SettingsSection in SETTINGS_NAV_ITEMS except the web-only ones", () => {
    const listed = new Set(Arr.map(SETTINGS_NAV_ITEMS, (i) => i.section));
    for (const literal of SettingsSection.literals) {
      expect(listed.has(literal)).toBe(!WEB_ONLY_SETTINGS.includes(literal));
    }
  });

  test("hiddenTabItems builds workspace-scoped routes for Bank Movements, Contacts, Templates, Price List, and Reports", () => {
    const items = hiddenTabItems({
      ws: WorkspaceSlug.make("acme"),
      now: DateTime.toDateUtc(DateTime.makeUnsafe("2026-06-01T12:00:00Z")),
    });
    expect(Arr.map(items, (i) => i.id)).toEqual([
      "bankMovements",
      "contacts",
      "templates",
      "priceList",
      "reports",
    ]);
    expect(items[0]?.route).toEqual({
      _tag: "BankMovements",
      ws: WorkspaceSlug.make("acme"),
      query: {},
    });
    expect(items[1]?.route).toEqual({
      _tag: "Contacts",
      ws: WorkspaceSlug.make("acme"),
      query: {},
    });
    expect(items[4]?.route).toEqual({
      _tag: "Reports",
      ws: WorkspaceSlug.make("acme"),
      report: "revenue",
      period: "2026",
    });
  });

  test("filterWorkspaces filters by name and slug case-insensitively", () => {
    const all = [
      ws({
        id: WorkspaceId.make("01937c7a-0000-7000-8000-769446044ae9"),
        slug: WorkspaceSlug.make("acme"),
        name: "Acme s.r.o.",
      }),
      ws({
        id: WorkspaceId.make("01937c7a-0000-7000-8000-3af0fdc94528"),
        slug: WorkspaceSlug.make("beta-studio"),
        name: "Beta Studio",
      }),
    ];
    expect(filterWorkspaces(all, "")).toHaveLength(2);
    expect(filterWorkspaces(all, "BETA")).toHaveLength(1);
    expect(filterWorkspaces(all, "acme")).toHaveLength(1);
    expect(filterWorkspaces(all, "zzz")).toHaveLength(0);
  });
});

const withMoreProviders =
  (active: WorkspaceSummary, all: ReadonlyArray<WorkspaceSummary>) => (node: ReactElement) => (
    <TestProviders locale="en">
      <SessionProvider origin="http://localhost">
        <WorkspaceProvider workspace={active} workspaces={all} reload={() => undefined}>
          <ApiProvider token={null} origin="http://localhost">
            {node}
          </ApiProvider>
        </WorkspaceProvider>
      </SessionProvider>
    </TestProviders>
  );

const root = clientRoot();

describe("MoreScreen", () => {
  const renderMore = (
    active: WorkspaceSummary,
    all: ReadonlyArray<WorkspaceSummary> = [active],
    content = <MoreScreen />,
  ) => hostTree(content, withMoreProviders(active, all));

  test("renders workspace switcher, hidden tabs, all settings sections, and account links", () => {
    const tree = renderMore(ws());
    const text = allText(tree);
    expect(text).toContain("Acme s.r.o.");
    expect(text).toContain("Bank movements");
    expect(text).toContain("Templates");
    expect(text).toContain("Price list");
    expect(text).toContain("Reports");
    expect(text).toContain("Issuing entity");
    expect(text).toContain("Tax regime");
    expect(text).toContain("Bank accounts");
    expect(text).toContain("Branding");
    expect(text).toContain("Numbering");
    expect(text).toContain("Document defaults");
    expect(text).toContain("Reminders");
    expect(text).toContain("Team");
    expect(text).toContain("API keys");
    expect(text).toContain("Connected apps");
    expect(text).toContain("Danger zone");
    expect(text).toContain("Profile");
    expect(text).toContain("Appearance");
    expect(text).toContain("Security");
    expect(text).toContain("Active sessions");
    expect(text).toContain("Notifications");
    expect(text).not.toContain("Delete account");
  });

  test("links Webhooks from Team & integrations only for managers", () => {
    pushed.length = 0;
    for (const role of ["member", "accountant", "admin", "owner"] as const) {
      const tree = renderMore(ws({ role }));
      const [team] = Arr.filter(
        findAll<{ testID?: string }>(tree, "View"),
        (node) => node.props.testID === "more-settings-group-team",
      );
      const [link] = Arr.filter(
        findAll<{ testID?: string; onPress: () => void }>(team, "Pressable"),
        (node) => node.props.testID === "more-settings-webhooks",
      );
      expect(link !== undefined).toBe(role === "admin" || role === "owner");
      link?.props.onPress();
    }
    expect(pushed).toEqual(
      Arr.map(["admin", "owner"], () => ({
        pathname: "/w/[ws]/settings/[section]",
        params: { ws: "acme", section: "webhooks" },
      })),
    );
  });

  test("shows the Sign out icon immediately before the bell on both layouts", () => {
    const notifications = {
      signedIn: true,
      unread: 0,
      refreshUnread: () => undefined,
      dismissed: new Set<string>(),
      dismiss: () => undefined,
    };
    for (const width of [390, 1024]) {
      const tree = renderMore(
        ws(),
        [ws()],
        <TestWindowDimensions.Provider value={{ width, height: 844, scale: 2, fontScale: 1 }}>
          <NotificationsContext.Provider value={notifications}>
            <MoreScreen />
          </NotificationsContext.Provider>
        </TestWindowDimensions.Provider>,
      );
      const buttons = findAll<{ testID?: string; accessibilityLabel?: string }>(tree, "Pressable");
      const signOut = Arr.filter(buttons, (button) => button.props.testID === "more-sign-out");
      expect(signOut).toHaveLength(1);
      expect(signOut[0]).toBe(buttons[0]);
      expect(signOut[0]?.props.accessibilityLabel).toBe("Sign out");
      expect(buttons[1]?.props.accessibilityLabel).toBe("Notifications");
      expect(allText(tree)).not.toContain("Sign out");
    }
  });

  test("navigates to hidden tab and settings section when rows are pressed", () => {
    navigated.length = 0;
    pushed.length = 0;
    const tree = renderMore(ws());
    const pressables = findAll<{ testID?: string; onPress?: () => void }>(tree, "Pressable");
    const templatesRow = Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => p.props.testID === "more-nav-templates"),
    );
    const brandingRow = Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => p.props.testID === "more-settings-branding"),
    );
    const movementsRow = Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => p.props.testID === "more-nav-bankMovements"),
    );
    const contactsRow = Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => p.props.testID === "more-nav-contacts"),
    );
    expect(movementsRow).toBeDefined();
    movementsRow?.props.onPress?.();
    expect(navigated).toContain("/w/acme/bank-movements");
    expect(templatesRow).toBeDefined();
    contactsRow?.props.onPress?.();
    expect(navigated).toContain("/w/acme/contacts");
    expect(brandingRow).toBeDefined();
    templatesRow?.props.onPress?.();
    brandingRow?.props.onPress?.();
    expect(navigated).toContain("/w/acme/templates");
    expect(navigated).toContain("/w/acme/settings/branding");
  });

  test("renders the floating dock only on top-level tab routes", () => {
    const active = ws();
    const tabBarOutput = (pathname: string) => {
      currentPathname = pathname;
      const tree = renderMore(active, [active], <WorkspaceTabs />);
      const tabsNode = findAll<{ tabBar?: (props: DockNavigator) => ReactElement | null }>(
        tree,
        "Tabs",
      )[0];
      return tabsNode?.props.tabBar?.({
        state: { index: 0, routes: [{ key: "index-key", name: "index" }] },
        emitter: { emit: () => ({ defaultPrevented: false }) },
        navigateToTab: () => undefined,
      });
    };
    for (const topLevel of ["/w/acme", "/w/acme/documents", "/w/acme/expenses", "/w/acme/more"]) {
      expect(tabBarOutput(topLevel)).not.toBeNull();
    }
    for (const deep of [
      "/w/acme/documents/new/invoice",
      "/w/acme/documents/doc-1",
      "/w/acme/documents/doc-1/edit",
      "/w/acme/expenses/capture",
      "/w/acme/contacts/new",
      "/w/acme/templates/tpl-1",
      "/w/acme/settings/branding",
      "/w/acme/settings/team",
      "/w/acme/settings/notifications",
    ]) {
      expect(tabBarOutput(deep)).toBeNull();
    }
    currentPathname = "/w/acme";
  });

  test("secondary workspace routes stay navigable without tab bar buttons", () => {
    const active = ws();
    const tree = renderMore(active, [active], <WorkspaceTabs />);
    const tabs = findAll<{
      name: string;
      options: {
        href?: unknown;
        hidden?: boolean;
        tabBarButton?: () => unknown;
        popToTopOnBlur?: boolean;
      };
    }>(tree, "TabScreen");

    expect(
      Arr.map(
        Arr.filter(tabs, (screen) => screen.props.options.tabBarButton === undefined),
        (screen) => screen.props.name,
      ),
    ).toEqual(["index", "documents", "expenses", "more"]);
    for (const name of [
      "bank-movements",
      "contacts",
      "templates",
      "price-list",
      "reports",
      "settings",
      "account",
    ]) {
      const tab = Option.getOrUndefined(
        Arr.findFirst(tabs, (screen) => screen.props.name === name),
      );
      expect(tab).toBeDefined();
      expect(tab?.props.options.href).toBeUndefined();
      expect(tab?.props.options.hidden).toBeUndefined();
      expect(tab?.props.options.tabBarButton?.()).toBeNull();
    }
  });

  test("keeps Reports in the scrollable rail on short landscape screens", () => {
    navigated.length = 0;
    const active = ws();
    const tree = renderMore(
      active,
      [active],
      <TestWindowDimensions.Provider value={{ width: 844, height: 432, scale: 1, fontScale: 1 }}>
        <WorkspaceTabs />
      </TestWindowDimensions.Provider>,
    );
    const rail = findAll(tree, "ScrollView")[0];
    const buttons = findAll<{ accessibilityLabel?: string; onPress?: () => void }>(
      rail,
      "Pressable",
    );
    const reports = Option.getOrUndefined(
      Arr.findFirst(buttons, (button) => button.props.accessibilityLabel === "Reports"),
    );
    expect(reports).toBeDefined();
    reports?.props.onPress?.();
    expect(navigated).toEqual(["/w/acme/reports/cashflow?period=this_month"]);
  });

  test("opens every Account screen inside the active workspace", () => {
    navigated.length = 0;
    pushed.length = 0;
    const tree = renderMore(ws());
    const rows = findAll<{ testID?: string; onPress?: () => void }>(tree, "Pressable");
    for (const tab of ["profile", "appearance", "security", "sessions", "notifications"] as const) {
      const row = Option.getOrUndefined(
        Arr.findFirst(rows, (r) => r.props.testID === `more-account-${tab}`),
      );
      expect(row).toBeDefined();
      row?.props.onPress?.();
    }
    expect(navigated).toEqual([
      { pathname: "/w/[ws]/account/[tab]", params: { ws: "acme", tab: "profile" } },
      { pathname: "/w/[ws]/account/[tab]", params: { ws: "acme", tab: "appearance" } },
      { pathname: "/w/[ws]/account/[tab]", params: { ws: "acme", tab: "security" } },
      { pathname: "/w/[ws]/account/[tab]", params: { ws: "acme", tab: "sessions" } },
      { pathname: "/w/[ws]/account/[tab]", params: { ws: "acme", tab: "notifications" } },
    ]);
  });

  const switcherToggle = (tree: ReturnType<typeof renderMore>) =>
    Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ testID?: string; accessibilityState?: { expanded?: boolean } }>(
          tree,
          "Pressable",
        ),
        (row) => row.props.testID === "workspace-switcher-toggle",
      ),
    );
  const iconsOf = (node: ReactElement | undefined) =>
    Arr.map(findAll<{ className?: string }>(node, "Svg"), (svg) => svg.props.className);

  test("workspace switcher shows the role once and a collapsed chevron instead of a text arrow", () => {
    const tree = renderMore(ws());
    const toggle = switcherToggle(tree);
    expect(toggle?.props.accessibilityState).toEqual({ expanded: false });
    expect(allText(toggle)).toBe("Acme s.r.o. acme · Your role: Owner");
    expect(iconsOf(toggle)).toContain("lucide lucide-chevron-down");
    expect(allText(tree)).not.toMatch(TEXT_ARROW);

    const closed = switcherToggle(renderMore(ws({ closed: true })));
    expect(allText(closed)).toBe("Acme s.r.o. acme · Your role: Owner Read only");
  });

  test("pressing the workspace switcher expands and collapses the workspace list", async () => {
    const active = ws();
    const other = ws({
      id: WorkspaceId.make("01937c7a-0000-7000-8000-000000000002"),
      slug: WorkspaceSlug.make("beta"),
      name: "Beta",
    });
    await root.render(withMoreProviders(active, [active, other])(<MoreScreen />));
    const toggle = () => root.container().querySelector('[testid="workspace-switcher-toggle"]');
    const press = () => act(async () => reactEventHandler(toggle(), "onPress")());
    // The leading Building2 icon is the first svg; the disclosure chevron is the last.
    const chevron = () =>
      Arr.last([...(toggle()?.querySelectorAll("svg") ?? [])]).pipe(
        Option.map((svg) => svg.getAttribute("class")),
        Option.getOrUndefined,
      );
    const optionShown = () =>
      root.container().querySelector('[testid="workspace-option-beta"]') !== null;

    expect(chevron()).toBe("lucide lucide-chevron-down");
    expect(optionShown()).toBe(false);
    await press();
    expect(chevron()).toBe("lucide lucide-chevron-up");
    expect(optionShown()).toBe(true);
    await press();
    expect(chevron()).toBe("lucide lucide-chevron-down");
    expect(optionShown()).toBe(false);
  });

  test("shows closed workspace warning and read-only badge for member role", () => {
    const closedTree = renderMore(ws({ closed: true }));
    expect(allText(closedTree)).toContain("This workspace is closed");

    const memberTree = renderMore(ws({ role: "member" }));
    expect(allText(memberTree)).toContain("Read only");
    const memberPressables = findAll<{ testID?: string }>(memberTree, "Pressable");
    expect(Arr.some(memberPressables, (p) => p.props.testID === "more-settings-importData")).toBe(
      false,
    );
  });

  test("groups settings into four balanced cards on both compact and wide layouts", () => {
    expect(Arr.map(SETTINGS_NAV_GROUPS, (g) => g.id)).toEqual([
      "business",
      "documents",
      "team",
      "system",
    ]);

    const compactTree = renderMore(
      ws(),
      [ws()],
      <TestWindowDimensions.Provider value={{ width: 390, height: 844, scale: 2, fontScale: 1 }}>
        <MoreScreen />
      </TestWindowDimensions.Provider>,
    );
    const compactViews = findAll<{ testID?: string }>(compactTree, "View");
    const groupIds = Arr.map(
      Arr.filter(
        compactViews,
        (v) =>
          v.props.testID !== undefined && Str.startsWith("more-settings-group-")(v.props.testID),
      ),
      (v) => Str.replace("more-settings-group-", "")(v.props.testID ?? ""),
    );
    expect(groupIds).toEqual(["account", "business", "documents", "team", "system"]);
    const compactPressables = findAll<{ testID?: string }>(compactTree, "Pressable");
    const ids = Arr.map(compactPressables, (node) => node.props.testID);
    for (const id of ["more-language", "more-sign-out"]) {
      expect(ids).toContain(id);
      expect(ids.indexOf(id)).toBeLessThan(ids.indexOf("more-account-profile"));
    }
    expect(Arr.some(compactPressables, (p) => p.props.testID === "more-nav-contacts")).toBe(true);
    expect(Arr.some(compactPressables, (p) => p.props.testID === "more-nav-reports")).toBe(true);
  });

  test("omits redundant sidebar shortcuts and account on wide screens while keeping workspace switcher, settings, language, and sign out", () => {
    const wideTree = renderMore(
      ws(),
      [ws()],
      <TestWindowDimensions.Provider value={{ width: 1024, height: 768, scale: 2, fontScale: 1 }}>
        <MoreScreen />
      </TestWindowDimensions.Provider>,
    );
    const pressables = findAll<{ testID?: string }>(wideTree, "Pressable");
    expect(Arr.some(pressables, (p) => p.props.testID === "more-nav-contacts")).toBe(false);
    expect(Arr.some(pressables, (p) => p.props.testID === "more-nav-templates")).toBe(false);
    expect(Arr.some(pressables, (p) => p.props.testID === "more-nav-priceList")).toBe(false);
    expect(Arr.some(pressables, (p) => p.props.testID === "more-nav-reports")).toBe(false);

    expect(Arr.some(pressables, (p) => p.props.testID === "workspace-switcher-toggle")).toBe(true);
    expect(Arr.some(pressables, (p) => p.props.testID === "more-settings-issuingEntity")).toBe(
      true,
    );
    expect(Arr.some(pressables, (p) => p.props.testID === "more-settings-importData")).toBe(true);
    expect(Arr.some(pressables, (p) => p.props.testID === "more-account-profile")).toBe(false);
    expect(Arr.some(pressables, (p) => p.props.testID === "more-language")).toBe(true);
    expect(Arr.some(pressables, (p) => p.props.testID === "more-sign-out")).toBe(true);

    const views = findAll<{ testID?: string }>(wideTree, "View");
    expect(Arr.some(views, (v) => v.props.testID === "more-settings-group-account")).toBe(false);
    for (const id of ["business", "documents", "team", "system"] as const) {
      expect(Arr.some(views, (v) => v.props.testID === `more-settings-group-${id}`)).toBe(true);
    }

    const mediumBoundaryTree = renderMore(
      ws(),
      [ws()],
      <TestWindowDimensions.Provider value={{ width: 600, height: 800, scale: 2, fontScale: 1 }}>
        <MoreScreen />
      </TestWindowDimensions.Provider>,
    );
    const mediumPressables = findAll<{ testID?: string }>(mediumBoundaryTree, "Pressable");
    expect(Arr.some(mediumPressables, (p) => p.props.testID === "more-nav-contacts")).toBe(false);

    const compactBoundaryTree = renderMore(
      ws(),
      [ws()],
      <TestWindowDimensions.Provider value={{ width: 599, height: 800, scale: 2, fontScale: 1 }}>
        <MoreScreen />
      </TestWindowDimensions.Provider>,
    );
    const compactBoundaryPressables = findAll<{ testID?: string }>(
      compactBoundaryTree,
      "Pressable",
    );
    expect(Arr.some(compactBoundaryPressables, (p) => p.props.testID === "more-nav-contacts")).toBe(
      true,
    );
  });

  test("compact More lists a Sync row that opens the Sync screen; wide layouts use the nav entry", () => {
    navigated.length = 0;
    const compact = renderMore(ws());
    const sync = Arr.findFirst(
      findAll<{ testID?: string; onPress?: () => void }>(compact, "Pressable"),
      (p) => p.props.testID === "more-sync",
    ).pipe(Option.getOrUndefined);
    expect(sync).toBeDefined();
    expect(allText(compact)).toContain("Sync");
    sync?.props.onPress?.();
    expect(navigated).toEqual([{ pathname: "/w/[ws]/sync", params: { ws: "acme" } }]);

    const wide = renderMore(
      ws(),
      [ws()],
      <TestWindowDimensions.Provider value={{ width: 1024, height: 768, scale: 2, fontScale: 1 }}>
        <MoreScreen />
      </TestWindowDimensions.Provider>,
    );
    expect(
      Arr.some(
        findAll<{ testID?: string }>(wide, "Pressable"),
        (p) => p.props.testID === "more-sync",
      ),
    ).toBe(false);
  });
});
