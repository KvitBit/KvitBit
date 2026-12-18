import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import type { ReactElement } from "react";
import { Keyboard } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { clientRoot } from "../testing/client-root";
import { findAll, hostTree } from "../testing/element-tree";
import { expoRouterStandIn } from "../testing/expo-router-stand-in";
import { TestProviders } from "../testing/providers";
import { Button } from "./button";
import { Section } from "./surface";
import { NO_TAB_BAR, TabBarClearance, type TabBarMetrics } from "./tab-bar-clearance";
import { Text } from "./text";

mock.module("expo-router", () => expoRouterStandIn());

const { Screen } = await import("./screen");

interface PaddedProps {
  readonly style?: { readonly paddingBottom?: number };
  readonly contentContainerStyle?: { readonly paddingBottom?: number };
  readonly edges?: ReadonlyArray<string>;
}

const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };
// iPhone home indicator and an Android 3-button navigation bar.
const HOME_INDICATOR = { top: 59, right: 0, bottom: 34, left: 0 };
const BUTTON_NAV = { top: 24, right: 0, bottom: 48, left: 0 };
const DOCKED: TabBarMetrics = { dockTop: 86, content: 110 };

const render = (tabBar: TabBarMetrics, screen: ReactElement, insets = NO_INSETS) =>
  hostTree(
    <TestProviders locale="en">
      <SafeAreaInsetsContext.Provider value={insets}>
        <TabBarClearance.Provider value={tabBar}>{screen}</TabBarClearance.Provider>
      </SafeAreaInsetsContext.Provider>
    </TestProviders>,
  );

const edges = (tree: ReturnType<typeof render>) =>
  findAll<PaddedProps>(tree, "SafeAreaView")[0]?.props.edges;
const contentPad = (tree: ReturnType<typeof render>) =>
  findAll<PaddedProps>(tree, "ScrollView")[0]?.props.contentContainerStyle?.paddingBottom;
const paddedViews = (tree: ReturnType<typeof render>, paddingBottom: number) =>
  Arr.filter(
    findAll<PaddedProps>(tree, "View"),
    (v) => v.props.style?.paddingBottom === paddingBottom,
  );

describe("Screen dock clearance", () => {
  test("pads scroll content by the dock clearance and leaves the bottom inset to it", () => {
    const tree = render(
      DOCKED,
      <Screen title="List" verticalAlign="center">
        <Text>row</Text>
      </Screen>,
    );
    const scroll = findAll<PaddedProps>(tree, "ScrollView")[0];
    expect(scroll?.props.contentContainerStyle?.paddingBottom).toBe(110);
    expect(findAll<PaddedProps>(tree, "SafeAreaView")[0]?.props.edges).toEqual([
      "top",
      "left",
      "right",
    ]);
  });

  test("pads a pinned footer by dockTop + 12 dp so its bottom gap matches its top padding", () => {
    const tree = render(
      DOCKED,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
    );
    expect(
      findAll<PaddedProps>(tree, "ScrollView")[0]?.props.contentContainerStyle,
    ).toBeUndefined();
    expect(paddedViews(tree, 86 + 12)).toHaveLength(1);
  });

  test("leaves the bottom inset to the dock instead of adding it again", () => {
    const tree = render(
      DOCKED,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
      HOME_INDICATOR,
    );
    expect(paddedViews(tree, 86 + 12)).toHaveLength(1);
    expect(paddedViews(tree, 86 + 12 + 34)).toHaveLength(0);
    expect(edges(tree)).toEqual(["top", "left", "right"]);
  });
});

describe("Screen without the dock (wide layout, keyboard up, outside the workspace tabs)", () => {
  test("keeps a top-aligned screen's pinned footer above the home indicator", () => {
    const tree = render(
      NO_TAB_BAR,
      <Screen title="Capture receipt" footer={<Text>Upload</Text>}>
        <Text>form</Text>
      </Screen>,
      HOME_INDICATOR,
    );
    // The footer's surface reaches the window bottom; its actions sit 12 dp above the inset.
    expect(paddedViews(tree, 34 + 12)).toHaveLength(1);
    expect(contentPad(tree)).toBeUndefined();
    expect(edges(tree)).toEqual(["top", "left", "right"]);
  });

  test("lets top-aligned scroll content end above a 3-button navigation bar", () => {
    const tree = render(
      NO_TAB_BAR,
      <Screen title="Account">
        <Text>last row</Text>
      </Screen>,
      BUTTON_NAV,
    );
    expect(contentPad(tree)).toBe(48 + 32);
  });

  test("pads a screen that hosts its own list by the bottom inset", () => {
    const tree = render(
      NO_TAB_BAR,
      <Screen title="Documents" scroll={false}>
        <Text>list</Text>
      </Screen>,
      BUTTON_NAV,
    );
    expect(paddedViews(tree, 48)).toHaveLength(1);
  });

  test("keeps centred content clear of the bottom inset", () => {
    const tree = render(
      NO_TAB_BAR,
      <Screen title="Sign in" verticalAlign="center">
        <Text>form</Text>
      </Screen>,
      HOME_INDICATOR,
    );
    expect(contentPad(tree)).toBe(34 + 16);
    expect(edges(tree)).toEqual(["top", "left", "right"]);
  });

  test("keeps the base padding when the system reports no bottom inset", () => {
    const tree = render(
      NO_TAB_BAR,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
    );
    expect(paddedViews(tree, 12)).toHaveLength(1);
  });
});

describe("Screen keyboard avoidance", () => {
  const spies: Array<{ mockRestore: () => void }> = [];

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  test("pads the outer SafeAreaView by the keyboard inset and drops redundant bottom inset padding", () => {
    spies.push(
      spyOn(Keyboard, "isVisible").mockReturnValue(true),
      spyOn(Keyboard, "metrics").mockReturnValue({
        screenX: 0,
        screenY: 600,
        width: 800,
        height: 320,
      }),
    );

    const tree = render(
      NO_TAB_BAR,
      <Screen title="GoodData s.r.o.">
        <Text>form</Text>
      </Screen>,
      BUTTON_NAV,
    );

    const safeArea = findAll<PaddedProps>(tree, "SafeAreaView")[0];
    expect(safeArea?.props.style?.paddingBottom).toBe(320 + 48);
    expect(contentPad(tree)).toBe(32);

    const withFooter = render(
      NO_TAB_BAR,
      <Screen title="Edit" footer={<Text>Save</Text>}>
        <Text>form</Text>
      </Screen>,
      BUTTON_NAV,
    );
    expect(findAll<PaddedProps>(withFooter, "SafeAreaView")[0]?.props.style?.paddingBottom).toBe(
      320 + 48,
    );
    expect(paddedViews(withFooter, 12)).toHaveLength(1);
    expect(paddedViews(withFooter, 48 + 12)).toHaveLength(0);
  });
});

describe("Screen header action hoisting", () => {
  const root = clientRoot();

  const reactProp = (node: Element, name: string): unknown => {
    const keys = Arr.filter(Reflect.ownKeys(node), Predicate.isString);
    return Option.match(Arr.findFirst(keys, Str.startsWith("__reactProps")), {
      onNone: () => undefined,
      onSome: (key) => {
        const props: unknown = Reflect.get(node, key);
        return props instanceof Object ? Reflect.get(props, name) : undefined;
      },
    });
  };

  const mount = (screen: ReactElement) =>
    root.render(
      <TestProviders locale="en">
        <SafeAreaInsetsContext.Provider value={NO_INSETS}>
          <TabBarClearance.Provider value={NO_TAB_BAR}>{screen}</TabBarClearance.Provider>
        </SafeAreaInsetsContext.Provider>
      </TestProviders>,
    );

  const appBar = () =>
    Option.getOrUndefined(
      Arr.findFirst(
        Arr.fromIterable(root.container().querySelectorAll("View")),
        (el) => reactProp(el, "testID") === "app-bar",
      ),
    );

  const appBarActions = () =>
    Option.getOrUndefined(
      Arr.findFirst(
        Arr.fromIterable(root.container().querySelectorAll("View")),
        (el) => reactProp(el, "testID") === "app-bar-actions",
      ),
    );

  const scrollBody = () => root.container().querySelector("ScrollView");

  const pressableByTestId = (scope: ParentNode | undefined | null, id: string) =>
    scope === undefined || scope === null
      ? undefined
      : Option.getOrUndefined(
          Arr.findFirst(
            Arr.fromIterable(scope.querySelectorAll("Pressable")),
            (el) => reactProp(el, "testID") === id,
          ),
        );

  test("hoists a matching Section action into AppBar and removes the empty inline header row", async () => {
    const onAdd = mock(() => undefined);
    await mount(
      <Screen title="Bank accounts" back>
        <Section
          title="Bank accounts"
          action={<Button testID="bank-account-add" label="Add bank account" onPress={onAdd} />}
        >
          <Text>2902502148/2010</Text>
        </Section>
      </Screen>,
    );

    const bar = appBar();
    expect(bar).toBeDefined();
    expect(String(bar !== undefined ? reactProp(bar, "className") : "")).toContain(
      "content-center",
    );

    const header = appBarActions();
    expect(header).toBeDefined();
    expect(String(header !== undefined ? reactProp(header, "className") : "")).toContain("pr-3");
    const hoistedButton = pressableByTestId(header, "bank-account-add");
    expect(hoistedButton).toBeDefined();
    expect(pressableByTestId(scrollBody(), "bank-account-add")).toBeUndefined();

    // No empty min-h-12 inline section header row remains above the content.
    const emptyHeaderRows = Arr.filter(
      Arr.fromIterable(scrollBody()?.querySelectorAll("View") ?? []),
      (el) => Str.includes("min-h-12")(String(reactProp(el, "className") ?? "")),
    );
    expect(emptyHeaderRows).toHaveLength(0);

    const onPress = hoistedButton !== undefined ? reactProp(hoistedButton, "onPress") : undefined;
    expect(Predicate.isFunction(onPress)).toBe(true);
    if (Predicate.isFunction(onPress)) onPress();
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  test("propagates updated props and callbacks to a hoisted action in AppBar", async () => {
    const firstPress = mock(() => undefined);
    const secondPress = mock(() => undefined);

    await mount(
      <Screen title="Active sessions" back>
        <Section
          title="Active sessions"
          action={
            <Button
              testID="sessions-revoke-others"
              label="Sign out other sessions"
              disabled
              onPress={firstPress}
            />
          }
        >
          <Text>This device</Text>
        </Section>
      </Screen>,
    );

    const initialBtn = pressableByTestId(appBarActions(), "sessions-revoke-others");
    expect(initialBtn).toBeDefined();
    expect(initialBtn !== undefined ? reactProp(initialBtn, "disabled") : undefined).toBe(true);

    await mount(
      <Screen title="Active sessions" back>
        <Section
          title="Active sessions"
          action={
            <Button
              testID="sessions-revoke-others"
              label="Sign out other sessions"
              disabled={false}
              onPress={secondPress}
            />
          }
        >
          <Text>This device</Text>
        </Section>
      </Screen>,
    );

    const updatedBtn = pressableByTestId(appBarActions(), "sessions-revoke-others");
    expect(updatedBtn).toBeDefined();
    expect(updatedBtn !== undefined ? reactProp(updatedBtn, "disabled") : undefined).toBe(false);
    const onPress = updatedBtn !== undefined ? reactProp(updatedBtn, "onPress") : undefined;
    expect(Predicate.isFunction(onPress)).toBe(true);
    if (Predicate.isFunction(onPress)) onPress();
    expect(firstPress).toHaveBeenCalledTimes(0);
    expect(secondPress).toHaveBeenCalledTimes(1);
  });

  test("updates and removes hoisted actions when props change or Section unmounts", async () => {
    await mount(
      <Screen title="API keys" back>
        <Section
          title="API keys"
          action={<Button testID="api-key-add" label="Create API key" onPress={() => undefined} />}
        >
          <Text>Key 1</Text>
        </Section>
      </Screen>,
    );
    expect(pressableByTestId(appBarActions(), "api-key-add")).toBeDefined();

    // Hiding the action (e.g. while a creation form is open) clears the header slot.
    await mount(
      <Screen title="API keys" back>
        <Section title="API keys" action={undefined}>
          <Text>Key 1</Text>
        </Section>
      </Screen>,
    );
    expect(appBarActions()).toBeUndefined();

    // Re-adding and then unmounting the Section removes the action from AppBar.
    await mount(
      <Screen title="API keys" back>
        <Section
          title="API keys"
          action={<Button testID="api-key-add" label="Create API key" onPress={() => undefined} />}
        >
          <Text>Key 1</Text>
        </Section>
      </Screen>,
    );
    expect(pressableByTestId(appBarActions(), "api-key-add")).toBeDefined();

    await mount(
      <Screen title="API keys" back>
        <Text>Empty</Text>
      </Screen>,
    );
    expect(appBarActions()).toBeUndefined();
  });

  test("places a hoisted Section action before static Screen actions without extra right padding", async () => {
    await mount(
      <Screen
        title="Active sessions"
        back
        actions={<Button testID="static-sign-out" label="Sign out" onPress={() => undefined} />}
      >
        <Section
          title="Active sessions"
          action={
            <Button
              testID="sessions-revoke-others"
              label="Sign out other sessions"
              onPress={() => undefined}
            />
          }
        >
          <Text>This device</Text>
        </Section>
      </Screen>,
    );

    const bar = appBar();
    expect(bar).toBeDefined();
    expect(String(bar !== undefined ? reactProp(bar, "className") : "")).toContain(
      "content-center",
    );

    const header = appBarActions();
    expect(header).toBeDefined();
    expect(String(header !== undefined ? reactProp(header, "className") : "")).not.toContain(
      "pr-3",
    );
    const ids = Arr.map(Arr.fromIterable(header?.querySelectorAll("Pressable") ?? []), (el) =>
      reactProp(el, "testID"),
    );
    expect(ids).toEqual(["sessions-revoke-others", "static-sign-out"]);
    expect(pressableByTestId(scrollBody(), "sessions-revoke-others")).toBeUndefined();
  });

  test("keeps non-matching Section titles and actions inline inside the body", async () => {
    await mount(
      <Screen title="Bank accounts" back>
        <Section
          title="Bank Mail Feed"
          action={<Button testID="feed-refresh" label="Refresh" onPress={() => undefined} />}
        >
          <Text>Feed panel</Text>
        </Section>
      </Screen>,
    );

    expect(appBarActions()).toBeUndefined();
    expect(pressableByTestId(scrollBody(), "feed-refresh")).toBeDefined();
    expect(scrollBody()?.textContent).toContain("Bank Mail Feed");
  });

  test("keeps Section actions inline when rendered without a Screen AppBar", async () => {
    await mount(
      <Screen>
        <Section
          title="Standalone"
          action={<Button testID="standalone-add" label="Add" onPress={() => undefined} />}
        >
          <Text>Body</Text>
        </Section>
      </Screen>,
    );

    expect(appBarActions()).toBeUndefined();
    expect(pressableByTestId(scrollBody(), "standalone-add")).toBeDefined();
  });
});
