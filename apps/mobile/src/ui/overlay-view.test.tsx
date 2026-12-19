import { describe, expect, mock, spyOn, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import { act, createContext, type ReactNode, useContext, useEffect } from "react";
import { Animated } from "react-native";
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
  Arr.findFirst(
    tags("View"),
    (node) => reactProp(node, "accessibilityLiveRegion") === "polite",
  ).pipe(
    Option.map((node) => reactProp(node, "style")),
    Option.getOrUndefined,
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
      const onLayout = footer.pipe(
        Option.map((node) => reactProp(node, "onLayout")),
        Option.getOrUndefined,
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

  test("preserves confirm dialog copy throughout its exit fade until animation finishes", async () => {
    let pendingFinish: ((result: { finished: boolean }) => void) | undefined;
    const parallelSpy = spyOn(Animated, "parallel").mockImplementation(() => ({
      start: (done?: (result: { finished: boolean }) => void) => {
        pendingFinish = done;
      },
      stop: () => undefined,
      reset: () => undefined,
    }));
    try {
      await mount(<OpenConfirm onResolve={() => undefined} />);
      await act(() => {
        pendingFinish?.({ finished: true });
      });
      const backdropPressable = Option.getOrUndefined(
        Arr.findFirst(tags("Pressable"), (node) => reactProp(node, "testID") === "modal-backdrop"),
      );
      await act(() => {
        const onPress =
          backdropPressable === undefined ? undefined : reactProp(backdropPressable, "onPress");
        if (Predicate.isFunction(onPress)) onPress();
      });

      // While exit is in flight, dialog text stays visible rather than flashing blank.
      const modal = Option.getOrUndefined(Arr.head(tags("Modal")));
      expect(modal === undefined ? undefined : reactProp(modal, "visible")).toBe(true);
      expect(root.container().textContent).toContain("Sign out");
      expect(root.container().textContent).toContain("Pending changes are kept.");

      await act(() => {
        pendingFinish?.({ finished: true });
      });
      expect(modal === undefined ? undefined : reactProp(modal, "visible")).toBe(false);
    } finally {
      parallelSpy.mockRestore();
    }
  });
});

type ToastTrigger = (msg: string, action?: { label: string; onPress: () => void }) => void;

// biome-ignore lint/style/useComponentExportOnlyModules: Test-only overlay handle.
function CaptureOverlay(props: { readonly onBind: (trigger: ToastTrigger) => void }) {
  const overlay = useOverlay();
  props.onBind((msg, action) => overlay.toast(msg, action));
  return null;
}

describe("OverlayProvider toast exit animation", () => {
  test("stays mounted through exit and cancels unmount if replaced mid-exit", async () => {
    let pendingFinish: ((result: { finished: boolean }) => void) | undefined;
    const timingSpy = spyOn(Animated, "timing").mockImplementation(() => ({
      start: (done?: (result: { finished: boolean }) => void) => {
        pendingFinish = done;
      },
      stop: () => undefined,
      reset: () => undefined,
    }));

    let triggerToast: ToastTrigger | undefined;

    try {
      await root.render(
        <TestProviders locale="en">
          <SafeAreaInsetsContext.Provider value={INSETS}>
            <OverlayProvider>
              <CaptureOverlay
                onBind={(trigger) => {
                  triggerToast = trigger;
                }}
              />
            </OverlayProvider>
          </SafeAreaInsetsContext.Provider>
        </TestProviders>,
      );

      await act(() => {
        triggerToast?.("Saved", { label: "Undo", onPress: () => undefined });
      });
      await act(() => {
        pendingFinish?.({ finished: true });
      });
      expect(root.container().textContent).toContain("Saved");

      // Clicking the toast action starts exit; toast stays mounted until finish.
      const undoButton = Option.getOrUndefined(
        Arr.findFirst(tags("Pressable"), (node) => node.textContent === "Undo"),
      );
      await act(() => {
        const onPress = undoButton === undefined ? undefined : reactProp(undoButton, "onPress");
        if (Predicate.isFunction(onPress)) onPress();
      });
      expect(root.container().textContent).toContain("Saved");

      // Replacing mid-exit cancels unmount and shows the new toast.
      await act(() => {
        triggerToast?.("Second notice");
      });
      await act(() => {
        pendingFinish?.({ finished: false });
      });
      expect(root.container().textContent).toContain("Second notice");
    } finally {
      timingSpy.mockRestore();
    }
  });
});
