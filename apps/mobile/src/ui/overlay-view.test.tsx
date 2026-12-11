import { describe, expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import { act, createContext, type ReactNode, useContext, useEffect } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { clientRoot } from "../testing/client-root";
import { expoRouterStandIn } from "../testing/expo-router-stand-in";
import { TestProviders } from "../testing/providers";

// Focus effects run while `Focused` is true (the default) and clean up on blur or unmount.
const Focused = createContext<boolean>(true);
mock.module("expo-router", () => ({
  ...expoRouterStandIn(),
  useFocusEffect: (effect: () => undefined | (() => void)) => {
    const focused = useContext(Focused);
    useEffect(() => (focused === true ? effect() : undefined), [effect, focused]);
  },
}));

const { OverlayProvider } = await import("./overlay-view");
const { useOverlay } = await import("./overlay-context");
const { useOverlayObstruction } = await import("./overlay-obstruction");
const { Screen } = await import("./screen");
const { Text } = await import("./text");

const root = clientRoot();
// iPhone in landscape: Dynamic Island on the right, a narrower cutout margin on the left.
const INSETS = { top: 47, right: 59, bottom: 34, left: 44 };

/** Reads a prop React passed to a host element; Happy DOM keeps it on the node. */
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

const tags = (name: string) => Arr.fromIterable(root.container().querySelectorAll(name));

const toastStyle = () =>
  Option.getOrUndefined(
    Option.map(
      Arr.findFirst(
        tags("View"),
        (node) => reactProp(node, "accessibilityLiveRegion") === "polite",
      ),
      (node) => reactProp(node, "style"),
    ),
  );

// biome-ignore lint/style/useComponentExportOnlyModules: Test-only hook fixture.
function ShowToast() {
  const overlay = useOverlay();
  useEffect(() => overlay.toast("Receipt uploaded"), [overlay]);
  return null;
}

// biome-ignore lint/style/useComponentExportOnlyModules: Test-only hook fixture.
function Chrome(props: { readonly bottom: number; readonly left: number }) {
  useOverlayObstruction(props);
  return null;
}

// biome-ignore lint/style/useComponentExportOnlyModules: Test-only hook fixture.
function OpenConfirm(props: { readonly onResolve: (confirmed: boolean) => void }) {
  const overlay = useOverlay();
  useEffect(() => {
    overlay
      .confirm({
        title: "Sign out",
        body: "Pending changes are kept.",
        confirmLabel: "Sign out",
        cancelLabel: "Cancel",
        destructive: true,
      })
      .then(props.onResolve);
  }, [overlay, props.onResolve]);
  return null;
}

const mount = (children: ReactNode) =>
  root.render(
    <TestProviders locale="en">
      <SafeAreaInsetsContext.Provider value={INSETS}>
        <OverlayProvider>
          {children}
          <ShowToast />
        </OverlayProvider>
      </SafeAreaInsetsContext.Provider>
    </TestProviders>,
  );

describe("OverlayProvider toast placement", () => {
  test("keeps the toast above the system bar and inside both side insets", async () => {
    await mount(null);
    expect(toastStyle()).toEqual({ bottom: 50, left: 60, right: 75 });
  });

  test("lifts the toast above the dock and moves it right of the navigation pane", async () => {
    await mount(<Chrome bottom={102} left={124} />);
    expect(toastStyle()).toEqual({ bottom: 118, left: 140, right: 75 });
    await mount(null);
    expect(toastStyle()).toEqual({ bottom: 50, left: 60, right: 75 });
  });

  test("stops counting chrome whose screen loses focus while it stays mounted", async () => {
    const chrome = (focused: boolean) => (
      <Focused.Provider value={focused}>
        <Chrome bottom={102} left={124} />
      </Focused.Provider>
    );
    await mount(chrome(true));
    expect(toastStyle()).toEqual({ bottom: 118, left: 140, right: 75 });
    await mount(chrome(false));
    expect(toastStyle()).toEqual({ bottom: 50, left: 60, right: 75 });
    await mount(chrome(true));
    expect(toastStyle()).toEqual({ bottom: 118, left: 140, right: 75 });
    await mount(null);
  });

  test("lifts the toast above the focused screen's pinned footer until the screen goes", async () => {
    await mount(
      <Screen title="Capture receipt" footer={<Text>Upload</Text>}>
        <Text>form</Text>
      </Screen>,
    );
    const footer = Arr.findFirst(tags("View"), (node) =>
      Predicate.isFunction(reactProp(node, "onLayout")),
    );
    expect(Option.map(footer, (node) => reactProp(node, "style"))).toEqual(
      Option.some({ paddingBottom: 46 }),
    );
    await act(() => {
      const onLayout = Option.getOrUndefined(
        Option.map(footer, (node) => reactProp(node, "onLayout")),
      );
      if (Predicate.isFunction(onLayout)) {
        onLayout({ nativeEvent: { layout: { x: 0, y: 700, width: 900, height: 106 } } });
      }
    });
    expect(toastStyle()).toEqual({ bottom: 122, left: 60, right: 75 });
    await mount(null);
    expect(toastStyle()).toEqual({ bottom: 50, left: 60, right: 75 });
  });
});

describe("OverlayProvider confirm dialog", () => {
  test("draws edge to edge and keeps the dialog inside every inset", async () => {
    await mount(null);
    const modal = Option.getOrUndefined(Arr.head(tags("Modal")));
    expect(modal === undefined ? undefined : reactProp(modal, "statusBarTranslucent")).toBe(true);
    expect(modal === undefined ? undefined : reactProp(modal, "navigationBarTranslucent")).toBe(
      true,
    );
    // iOS would otherwise rotate a dialog opened in landscape back to portrait.
    expect(modal === undefined ? undefined : reactProp(modal, "supportedOrientations")).toContain(
      "landscape-left",
    );
    const backdrop = Option.getOrUndefined(Arr.head(Arr.fromIterable(modal?.children ?? [])));
    expect(backdrop === undefined ? undefined : reactProp(backdrop, "style")).toMatchObject({
      paddingTop: 71,
      paddingRight: 83,
      paddingBottom: 58,
      paddingLeft: 68,
    });
  });

  test("dismisses the confirm dialog as false when the backdrop is tapped", async () => {
    const outcomes: boolean[] = [];
    await mount(<OpenConfirm onResolve={(result) => outcomes.push(result)} />);
    const modal = Option.getOrUndefined(Arr.head(tags("Modal")));
    expect(modal === undefined ? undefined : reactProp(modal, "visible")).toBe(true);

    const backdropPressable = Option.getOrUndefined(
      Arr.findFirst(tags("Pressable"), (node) => reactProp(node, "testID") === "modal-backdrop"),
    );
    expect(backdropPressable).toBeDefined();
    await act(() => {
      const onPress =
        backdropPressable === undefined ? undefined : reactProp(backdropPressable, "onPress");
      if (Predicate.isFunction(onPress)) {
        onPress();
      }
    });

    expect(outcomes).toEqual([false]);
    expect(modal === undefined ? undefined : reactProp(modal, "visible")).toBe(false);
  });
});
