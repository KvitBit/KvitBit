import { describe, expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import type { StackRouter, TabRouter } from "expo-router";
import {
  accountTabRootStackRouterOverride,
  tabRootStackRouterOverride,
} from "./tab-root-stack-router";

const routers: {
  readonly StackRouter: typeof StackRouter;
  readonly TabRouter: typeof TabRouter;
} = await import("expo-router/build/react-navigation/routers/index.js");

type StackRouterInstance = ReturnType<typeof StackRouter>;
type TabRouterInstance = ReturnType<typeof TabRouter>;
type StackState = Parameters<StackRouterInstance["getStateForAction"]>[0];
type TabState = Parameters<TabRouterInstance["getStateForAction"]>[0];

const STACK_ROUTES = ["index", "[id]", "new"] as const;
const WORKSPACE_TAB_ROUTES = ["index", "more", "contacts", "documents", "settings"] as const;
const SETTINGS_TAB_ROUTES = ["index", "danger-zone", "tax-regime"] as const;

const routerOptions = (routeNames: readonly string[]) => ({
  routeNames: [...routeNames],
  routeParamList: Rec.fromEntries(Arr.map(routeNames, (n) => [n, undefined] as const)),
  routeGetIdList: {},
});

const createTabRootStackRouter = () => {
  const base = routers.StackRouter({ initialRouteName: "index" });
  return {
    ...base,
    ...tabRootStackRouterOverride(base),
  };
};

const makeStackState = (
  key: string,
  routeNames: readonly string[],
  initialName = routeNames[0] ?? "index",
): StackState => ({
  type: "stack",
  key,
  routeKeySeq: 0,
  index: 0,
  routeNames: [...routeNames],
  routes: [{ key: `${initialName}-0`, name: initialName }],
  stale: false,
});

const makeTabState = (
  key: string,
  routeNames: readonly string[],
  initialName = routeNames[0] ?? "index",
): TabState => {
  const routes = Arr.map(routeNames, (name, i) => ({ key: `${name}-${i}`, name }));
  const index = Math.max(0, routeNames.indexOf(initialName));
  return {
    type: "tab",
    key,
    routeKeySeq: 0,
    index,
    routeNames: [...routeNames],
    routes,
    history: [{ type: "route", key: routes[index]?.key ?? `${initialName}-0` }],
    stale: false,
  };
};

describe("tabRootStackRouterOverride (real expo-router reducers)", () => {
  test("unmounted stack tab (first visit) from More with root depth > 1 leaves root untouched and Back returns to More", () => {
    const rootRouter = routers.StackRouter({ initialRouteName: "index" });
    const tabsRouter = routers.TabRouter({ backBehavior: "history", initialRouteName: "index" });
    const contactsRouter = createTabRootStackRouter();

    // Root stack has depth > 1 (e.g. onboarding -> workspace)
    let rootState = makeStackState("root", ["onboarding", "w/[ws]"], "onboarding");
    const pushWs = rootRouter.getStateForAction(
      rootState,
      { type: "PUSH", payload: { name: "w/[ws]" } },
      routerOptions(["onboarding", "w/[ws]"]),
    );
    expect(Predicate.isObject(pushWs)).toBe(true);
    if (!Predicate.isObject(pushWs)) return;
    rootState = pushWs.state;
    expect(rootState.routes).toHaveLength(2);
    expect(rootState.index).toBe(1);

    // WorkspaceTabs starts at Dashboard (index), navigates to More
    let tabsState = makeTabState("workspace-tabs", WORKSPACE_TAB_ROUTES, "index");
    const toMore = tabsRouter.getStateForAction(
      tabsState,
      { type: "NAVIGATE", payload: { name: "more" } },
      routerOptions(WORKSPACE_TAB_ROUTES),
    );
    expect(Predicate.isObject(toMore)).toBe(true);
    if (!Predicate.isObject(toMore)) return;
    tabsState = toMore.state;
    expect(tabsState.routes[tabsState.index]?.name).toBe("more");

    // First visit to unmounted contacts tab via NAVIGATE (no POP_TO_TOP)
    const toContacts = tabsRouter.getStateForAction(
      tabsState,
      { type: "NAVIGATE", payload: { name: "contacts", params: { screen: "index" } } },
      routerOptions(WORKSPACE_TAB_ROUTES),
    );
    expect(Predicate.isObject(toContacts)).toBe(true);
    if (!Predicate.isObject(toContacts)) return;
    tabsState = toContacts.state;

    // Contacts stack mounts at [index]
    const contactsState = makeStackState("contacts-stack", STACK_ROUTES, "index");
    expect(Arr.map(contactsState.routes, (r) => r.name)).toEqual(["index"]);
    expect(contactsState.index).toBe(0);

    // Root stack was never touched
    expect(rootState.routes).toHaveLength(2);
    expect(rootState.index).toBe(1);

    // Back in contacts is unhandled (at index 0), so WorkspaceTabs handles GO_BACK -> More
    const contactsBack = contactsRouter.getStateForAction(
      contactsState,
      { type: "GO_BACK" },
      routerOptions(STACK_ROUTES),
    );
    expect(Predicate.isObject(contactsBack)).toBe(false);

    const tabsBack = tabsRouter.getStateForAction(
      tabsState,
      { type: "GO_BACK" },
      routerOptions(WORKSPACE_TAB_ROUTES),
    );
    expect(Predicate.isObject(tabsBack)).toBe(true);
    if (!Predicate.isObject(tabsBack)) return;
    expect(tabsBack.state.routes[tabsBack.state.index]?.name).toBe("more");
  });

  test("already at index === 0 with root depth > 1 keeps stack at [index] and leaves root untouched", () => {
    const contactsRouter = createTabRootStackRouter();
    const initial = makeStackState("contacts-stack", STACK_ROUTES, "index");
    const action = {
      type: "NAVIGATE",
      payload: { name: "index", params: { status: "issued" } },
    } as const;

    const result = contactsRouter.getStateForAction(initial, action, routerOptions(STACK_ROUTES));
    expect(Predicate.isObject(result)).toBe(true);
    if (!Predicate.isObject(result)) return;

    expect(result.state.index).toBe(0);
    expect(Arr.map(result.state.routes, (r) => r.name)).toEqual(["index"]);
    expect(result.state.routes[0]?.params).toEqual({ status: "issued" });

    // No browser history pop
    const historyAction = contactsRouter.getBrowserHistoryForAction?.(
      initial,
      result.state,
      action,
    );
    expect(historyAction?.type).not.toBe("pop");
  });

  test("deep stack ([index, [id]]) resets atomically to [index] on NAVIGATE without web history pop rewind", () => {
    const tabsRouter = routers.TabRouter({ backBehavior: "history", initialRouteName: "index" });
    const contactsRouter = createTabRootStackRouter();

    // Build deep contacts stack: [index, [id]]
    let contactsState = makeStackState("contacts-stack", STACK_ROUTES, "index");
    const pushDetail = contactsRouter.getStateForAction(
      contactsState,
      { type: "PUSH", payload: { name: "[id]", params: { id: "c-1" } } },
      routerOptions(STACK_ROUTES),
    );
    expect(Predicate.isObject(pushDetail)).toBe(true);
    if (!Predicate.isObject(pushDetail)) return;
    contactsState = pushDetail.state;
    expect(Arr.map(contactsState.routes, (r) => r.name)).toEqual(["index", "[id]"]);
    expect(contactsState.index).toBe(1);

    // Switch WorkspaceTabs: index -> contacts -> more -> contacts
    let tabsState = makeTabState("workspace-tabs", WORKSPACE_TAB_ROUTES, "index");
    for (const name of ["contacts", "more", "contacts"] as const) {
      const next = tabsRouter.getStateForAction(
        tabsState,
        { type: "NAVIGATE", payload: { name } },
        routerOptions(WORKSPACE_TAB_ROUTES),
      );
      expect(Predicate.isObject(next)).toBe(true);
      if (!Predicate.isObject(next)) return;
      tabsState = next.state;
    }

    // Re-entering contacts root via NAVIGATE resets deep stack to [index]
    const navToRoot = { type: "NAVIGATE", payload: { name: "index" } } as const;
    const resetResult = contactsRouter.getStateForAction(
      contactsState,
      navToRoot,
      routerOptions(STACK_ROUTES),
    );
    expect(Predicate.isObject(resetResult)).toBe(true);
    if (!Predicate.isObject(resetResult)) return;

    expect(resetResult.state.index).toBe(0);
    expect(Arr.map(resetResult.state.routes, (r) => r.name)).toEqual(["index"]);

    // Web browserHistory must push (never pop/rewind past More)
    const historyAction = contactsRouter.getBrowserHistoryForAction?.(
      contactsState,
      resetResult.state,
      navToRoot,
    );
    expect(historyAction).toEqual({ type: "push" });

    // Back from contacts root bubbles to WorkspaceTabs and returns to More (not [id])
    const contactsBack = contactsRouter.getStateForAction(
      resetResult.state,
      { type: "GO_BACK" },
      routerOptions(STACK_ROUTES),
    );
    expect(Predicate.isObject(contactsBack)).toBe(false);

    const tabsBack = tabsRouter.getStateForAction(
      tabsState,
      { type: "GO_BACK" },
      routerOptions(WORKSPACE_TAB_ROUTES),
    );
    expect(Predicate.isObject(tabsBack)).toBe(true);
    if (!Predicate.isObject(tabsBack)) return;
    expect(tabsBack.state.routes[tabsBack.state.index]?.name).toBe("more");
  });

  test("stranded non-index root ([[id]] or [new]) resets atomically to [index] on NAVIGATE", () => {
    const contactsRouter = createTabRootStackRouter();
    const initial = makeStackState("contacts-stack", STACK_ROUTES, "index");

    // Replace root with stranded non-index route "new"
    const replaced = contactsRouter.getStateForAction(
      initial,
      { type: "REPLACE", payload: { name: "new" } },
      routerOptions(STACK_ROUTES),
    );
    expect(Predicate.isObject(replaced)).toBe(true);
    if (!Predicate.isObject(replaced)) return;
    expect(Arr.map(replaced.state.routes, (r) => r.name)).toEqual(["new"]);
    expect(replaced.state.index).toBe(0);

    // NAVIGATE to index collapses [new, index] -> [index] at index 0
    const navToRoot = { type: "NAVIGATE", payload: { name: "index" } } as const;
    const resetResult = contactsRouter.getStateForAction(
      replaced.state,
      navToRoot,
      routerOptions(STACK_ROUTES),
    );
    expect(Predicate.isObject(resetResult)).toBe(true);
    if (!Predicate.isObject(resetResult)) return;

    expect(resetResult.state.index).toBe(0);
    expect(Arr.map(resetResult.state.routes, (r) => r.name)).toEqual(["index"]);

    const historyAction = contactsRouter.getBrowserHistoryForAction?.(
      replaced.state,
      resetResult.state,
      navToRoot,
    );
    expect(historyAction).toEqual({ type: "push" });
  });

  test("reported bug: More -> Danger zone -> Back -> More -> Tax regime -> Back -> More", () => {
    const tabsRouter = routers.TabRouter({ backBehavior: "history", initialRouteName: "index" });
    const settingsRouter = routers.TabRouter({ backBehavior: "none", initialRouteName: "index" });

    let tabsState = makeTabState("workspace-tabs", WORKSPACE_TAB_ROUTES, "index");
    let settingsState = makeTabState("settings-tabs", SETTINGS_TAB_ROUTES, "index");

    const navTab = (name: (typeof WORKSPACE_TAB_ROUTES)[number]) => {
      const res = tabsRouter.getStateForAction(
        tabsState,
        { type: "NAVIGATE", payload: { name } },
        routerOptions(WORKSPACE_TAB_ROUTES),
      );
      expect(Predicate.isObject(res)).toBe(true);
      if (Predicate.isObject(res)) tabsState = res.state;
    };

    const navSetting = (name: (typeof SETTINGS_TAB_ROUTES)[number]) => {
      const res = settingsRouter.getStateForAction(
        settingsState,
        { type: "NAVIGATE", payload: { name } },
        routerOptions(SETTINGS_TAB_ROUTES),
      );
      expect(Predicate.isObject(res)).toBe(true);
      if (Predicate.isObject(res)) settingsState = res.state;
    };

    // More -> Danger zone
    navTab("more");
    navTab("settings");
    navSetting("danger-zone");
    expect(settingsState.routes[settingsState.index]?.name).toBe("danger-zone");

    // Back: settingsRouter has backBehavior="none", so GO_BACK bubbles to WorkspaceTabs -> More
    const back1Settings = settingsRouter.getStateForAction(
      settingsState,
      { type: "GO_BACK" },
      routerOptions(SETTINGS_TAB_ROUTES),
    );
    expect(Predicate.isObject(back1Settings)).toBe(false);
    const back1Tabs = tabsRouter.getStateForAction(
      tabsState,
      { type: "GO_BACK" },
      routerOptions(WORKSPACE_TAB_ROUTES),
    );
    expect(Predicate.isObject(back1Tabs)).toBe(true);
    if (!Predicate.isObject(back1Tabs)) return;
    tabsState = back1Tabs.state;
    expect(tabsState.routes[tabsState.index]?.name).toBe("more");

    // More -> Tax regime
    navTab("settings");
    navSetting("tax-regime");
    expect(settingsState.routes[settingsState.index]?.name).toBe("tax-regime");

    // Back: again bubbles to WorkspaceTabs -> More (never Danger zone)
    const back2Settings = settingsRouter.getStateForAction(
      settingsState,
      { type: "GO_BACK" },
      routerOptions(SETTINGS_TAB_ROUTES),
    );
    expect(Predicate.isObject(back2Settings)).toBe(false);
    const back2Tabs = tabsRouter.getStateForAction(
      tabsState,
      { type: "GO_BACK" },
      routerOptions(WORKSPACE_TAB_ROUTES),
    );
    expect(Predicate.isObject(back2Tabs)).toBe(true);
    if (!Predicate.isObject(back2Tabs)) return;
    tabsState = back2Tabs.state;
    expect(tabsState.routes[tabsState.index]?.name).toBe("more");
  });

  test("accountTabRootStackRouterOverride replaces [tab] on NAVIGATE without breaking wide-screen Back or index reset", () => {
    const accountRoutes = ["index", "[tab]"] as const;
    const baseRouter = routers.StackRouter({});
    // Simulate expo-router's StackRouter creating a new [tab] route when params change.
    const expoStackLike = {
      getStateForAction: (
        state: StackState,
        action: Parameters<StackRouterInstance["getStateForAction"]>[1],
        options: Parameters<StackRouterInstance["getStateForAction"]>[2],
      ) => {
        if (
          action.type === "NAVIGATE" &&
          Predicate.isObject(action.payload) &&
          "name" in action.payload &&
          action.payload.name === "[tab]"
        ) {
          const params =
            "params" in action.payload && Predicate.isObject(action.payload.params)
              ? action.payload.params
              : undefined;
          const nextRoute = {
            key: `[tab]-${String(params?.tab ?? "")}`,
            name: "[tab]",
            params,
          };
          return {
            state: {
              ...state,
              index: state.routes.length,
              routes: [...state.routes, nextRoute],
            },
          };
        }
        return baseRouter.getStateForAction(state, action, options);
      },
    };
    const accountRouter = accountTabRootStackRouterOverride(expoStackLike);
    const opts = routerOptions(accountRoutes);

    // Narrow-screen: mounted at [[tab]{security}], NAVIGATE to [tab]{profile} -> [[tab]{profile}] (index: 0)
    const narrowState: StackState = {
      stale: false,
      type: "stack",
      key: "stack-account",
      index: 0,
      routeNames: [...accountRoutes],
      routes: [{ key: "[tab]-security", name: "[tab]", params: { ws: "acme", tab: "security" } }],
    };
    const narrowNext = accountRouter.getStateForAction(
      narrowState,
      { type: "NAVIGATE", payload: { name: "[tab]", params: { ws: "acme", tab: "profile" } } },
      opts,
    );
    expect(Predicate.isObject(narrowNext)).toBe(true);
    if (!Predicate.isObject(narrowNext)) return;
    expect(narrowNext.state.index).toBe(0);
    expect(narrowNext.state.routes.map((r) => [r.name, r.params])).toEqual([
      ["[tab]", { ws: "acme", tab: "profile" }],
    ]);
    // GO_BACK from [[tab]{profile}] bubbles (returns null / non-object)
    expect(Predicate.isObject(baseRouter.getStateForAction(narrowNext.state, { type: "GO_BACK" }, opts))).toBe(false);

    // Wide-screen: [index, [tab]{security}] + NAVIGATE [tab]{profile} -> [index, [tab]{profile}] (index: 1)
    const wideState: StackState = {
      stale: false,
      type: "stack",
      key: "stack-account",
      index: 1,
      routeNames: [...accountRoutes],
      routes: [
        { key: "index-1", name: "index", params: { ws: "acme" } },
        { key: "[tab]-security", name: "[tab]", params: { ws: "acme", tab: "security" } },
      ],
    };
    const wideNext = accountRouter.getStateForAction(
      wideState,
      { type: "NAVIGATE", payload: { name: "[tab]", params: { ws: "acme", tab: "profile" } } },
      opts,
    );
    expect(Predicate.isObject(wideNext)).toBe(true);
    if (!Predicate.isObject(wideNext)) return;
    expect(wideNext.state.index).toBe(1);
    expect(wideNext.state.routes.map((r) => r.name)).toEqual(["index", "[tab]"]);

    // Wide-screen Back pops back to [index]
    const wideBack = baseRouter.getStateForAction(wideNext.state, { type: "GO_BACK" }, opts);
    expect(Predicate.isObject(wideBack)).toBe(true);
    if (!Predicate.isObject(wideBack)) return;
    expect(wideBack.state.index).toBe(0);
    expect(wideBack.state.routes.map((r) => r.name)).toEqual(["index"]);

    // NAVIGATE index from [index, [tab]{profile}] collapses to [index] (index: 0)
    const resetToIndex = accountRouter.getStateForAction(
      wideNext.state,
      { type: "NAVIGATE", payload: { name: "index", params: { ws: "acme" } } },
      opts,
    );
    expect(Predicate.isObject(resetToIndex)).toBe(true);
    if (!Predicate.isObject(resetToIndex)) return;
    expect(resetToIndex.state.index).toBe(0);
    expect(resetToIndex.state.routes.map((r) => r.name)).toEqual(["index"]);
  });
});
