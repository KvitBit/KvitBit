import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act } from "react";
import { Keyboard, type KeyboardEvent } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { clientRoot } from "../testing/client-root";
import { TestProviders } from "../testing/providers";
import { TextField } from "./field";
import { FilterSheet } from "./filters";
import {
  FIELD_KEYBOARD_GAP,
  keyboardInsetFromMetrics,
  scrollTargetForField,
  withKeyboardBottomPadding,
} from "./keyboard";
import { KeyboardAwareScrollView } from "./keyboard-scroll-view";

type KeyboardListener = Parameters<typeof Keyboard.addListener>[1];

const stubKeyboard = () => {
  const listeners = new Map<string, Set<KeyboardListener>>();
  const spy = spyOn(Keyboard, "addListener").mockImplementation((event, callback) => {
    const set = listeners.get(event) ?? new Set<KeyboardListener>();
    set.add(callback);
    listeners.set(event, set);
    return {
      remove: () => {
        set.delete(callback);
      },
    };
  });
  const emit = (event: string, height: number) =>
    act(() => {
      const payload: KeyboardEvent = {
        duration: 0,
        easing: "keyboard",
        startCoordinates: { screenX: 0, screenY: 0, width: 800, height: 0 },
        endCoordinates: { screenX: 0, screenY: 600, width: 800, height },
      };
      for (const listener of listeners.get(event) ?? []) {
        listener(payload);
      }
    });
  return { spy, emit };
};

describe("keyboardInsetFromMetrics", () => {
  test("adds the system bottom inset on Android edge-to-edge windows", () => {
    expect(
      keyboardInsetFromMetrics({ platform: "android", keyboardHeight: 326, bottomInset: 24 }),
    ).toBe(350);
  });

  test("uses the reported height directly on iOS", () => {
    expect(
      keyboardInsetFromMetrics({ platform: "ios", keyboardHeight: 336, bottomInset: 34 }),
    ).toBe(336);
  });

  test("returns 0 on web or when the keyboard is hidden", () => {
    expect(keyboardInsetFromMetrics({ platform: "web", keyboardHeight: 300, bottomInset: 0 })).toBe(
      0,
    );
    expect(
      keyboardInsetFromMetrics({ platform: "android", keyboardHeight: 0, bottomInset: 24 }),
    ).toBe(0);
    expect(
      keyboardInsetFromMetrics({ platform: "ios", keyboardHeight: -10, bottomInset: 34 }),
    ).toBe(0);
  });
});

describe("withKeyboardBottomPadding", () => {
  const base = { paddingTop: 16, paddingRight: 16, paddingBottom: 40, paddingLeft: 16 };

  test("leaves padding untouched when the keyboard is hidden", () => {
    expect(withKeyboardBottomPadding({ padding: base, keyboardInset: 0, base: 16 })).toBe(base);
  });

  test("raises bottom padding above the keyboard while preserving the other sides", () => {
    expect(withKeyboardBottomPadding({ padding: base, keyboardInset: 350, base: 16 })).toEqual({
      paddingTop: 16,
      paddingRight: 16,
      paddingBottom: 366,
      paddingLeft: 16,
    });
  });
});

describe("scrollTargetForField", () => {
  test("returns null when the field is already clear of the viewport edges", () => {
    expect(
      scrollTargetForField({
        scrollY: 100,
        viewportTop: 80,
        viewportHeight: 400,
        fieldTop: 160,
        fieldHeight: 72,
      }),
    ).toBeNull();
  });

  test("scrolls down when the field extends below the visible viewport", () => {
    expect(
      scrollTargetForField({
        scrollY: 120,
        viewportTop: 80,
        viewportHeight: 400,
        fieldTop: 440,
        fieldHeight: 72,
      }),
    ).toBe(120 + (440 + 72 + FIELD_KEYBOARD_GAP - (80 + 400)));
  });

  test("scrolls up when the field is clipped above the viewport top, clamped at 0", () => {
    expect(
      scrollTargetForField({
        scrollY: 200,
        viewportTop: 80,
        viewportHeight: 400,
        fieldTop: 50,
        fieldHeight: 72,
      }),
    ).toBe(200 - (80 + FIELD_KEYBOARD_GAP - 50));

    expect(
      scrollTargetForField({
        scrollY: 10,
        viewportTop: 80,
        viewportHeight: 400,
        fieldTop: 20,
        fieldHeight: 72,
      }),
    ).toBe(0);
  });

  test("returns null when the viewport has not been measured yet", () => {
    expect(
      scrollTargetForField({
        scrollY: 0,
        viewportTop: 0,
        viewportHeight: 0,
        fieldTop: 500,
        fieldHeight: 60,
      }),
    ).toBeNull();
  });
});

describe("useKeyboardInset", () => {
  const root = clientRoot();
  const spies: Array<{ mockRestore: () => void }> = [];

  afterEach(() => {
    for (const spy of spies.splice(0)) spy.mockRestore();
  });

  test("tracks Android keyboard show and hide events with the window bottom inset", async () => {
    const kb = stubKeyboard();
    spies.push(kb.spy);

    await root.render(
      <TestProviders locale="en">
        <SafeAreaInsetsContext.Provider value={{ top: 24, right: 0, bottom: 24, left: 0 }}>
          <FilterSheet visible title="Filters" closeLabel="Close" onClose={() => undefined}>
            <TextField label="Query" value="" onChangeText={() => undefined} />
          </FilterSheet>
        </SafeAreaInsetsContext.Provider>
      </TestProviders>,
    );

    const backdrop = () => root.container().querySelector("modal > view");
    const bottomPad = () => {
      const style = readProp(backdrop(), "style");
      return Schema.decodeUnknownOption(Schema.Struct({ paddingBottom: Schema.Finite }))(
        style,
      ).pipe(
        Option.map((s) => s.paddingBottom),
        Option.getOrNull,
      );
    };

    expect(bottomPad()).toBe(0);

    await kb.emit("keyboardDidShow", 326);
    expect(bottomPad()).toBe(350);

    await kb.emit("keyboardDidHide", 0);
    expect(bottomPad()).toBe(0);
  });
});

const readProps = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));

const readProp = (element: Element | null, name: string) => {
  const host = Option.getOrThrow(Option.fromNullishOr(element));
  const key = Arr.findFirst(Rec.keys(host), (k) => Str.startsWith("__reactProps$")(k));
  return Option.flatMap(key, (k) => readProps(Reflect.get(host, k))).pipe(
    Option.map((props) => props[name]),
    Option.getOrThrow,
  );
};

const callProp = (element: Element | null, handler: string, ...args: ReadonlyArray<unknown>) =>
  act(() => {
    const fn = Option.some(readProp(element, handler)).pipe(
      Option.filter(Predicate.isFunction),
      Option.getOrThrow,
    );
    Reflect.apply(fn, undefined, args);
  });

describe("KeyboardAwareScrollView", () => {
  const root = clientRoot();

  test("scrolls a focused TextField into view when the keyboard is open", async () => {
    const scrolledTo: Array<{ readonly y: number; readonly animated: boolean }> = [];

    await root.render(
      <TestProviders locale="en">
        <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 0, left: 0 }}>
          <KeyboardAwareScrollView keyboardInset={320}>
            <TextField label="Due in (days)" value="19" onChangeText={() => undefined} />
          </KeyboardAwareScrollView>
        </SafeAreaInsetsContext.Provider>
      </TestProviders>,
    );

    const scrollNode = root.container().querySelector("scrollview");
    const fieldNode = root.container().querySelector("view");
    const inputNode = root.container().querySelector("textinput");
    expect(scrollNode).not.toBeNull();
    expect(fieldNode).not.toBeNull();
    expect(inputNode).not.toBeNull();

    Object.assign(scrollNode ?? {}, {
      measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) =>
        cb(0, 100, 800, 400),
      scrollTo: (opts: { readonly y: number; readonly animated: boolean }) => scrolledTo.push(opts),
    });
    Object.assign(fieldNode ?? {}, {
      measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) =>
        cb(0, 520, 760, 76),
    });

    await callProp(inputNode, "onFocus", {});

    expect(scrolledTo).toEqual([
      { y: 520 + 76 + FIELD_KEYBOARD_GAP - (100 + 400), animated: true },
    ]);
  });

  test("scrolls a focused TextField into view when the viewport shrinks after the keyboard opens", async () => {
    const scrolledTo: Array<{ readonly y: number; readonly animated: boolean }> = [];

    const renderWith = (keyboardInset: number) =>
      root.render(
        <TestProviders locale="en">
          <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 0, left: 0 }}>
            <KeyboardAwareScrollView keyboardInset={keyboardInset}>
              <TextField label="Due in (days)" value="19" onChangeText={() => undefined} />
            </KeyboardAwareScrollView>
          </SafeAreaInsetsContext.Provider>
        </TestProviders>,
      );

    await renderWith(0);
    const scrollNode = root.container().querySelector("scrollview");
    const fieldNode = root.container().querySelector("view");
    const inputNode = root.container().querySelector("textinput");

    let viewportHeight = 800;
    Object.assign(scrollNode ?? {}, {
      measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) =>
        cb(0, 100, 800, viewportHeight),
      scrollTo: (opts: { readonly y: number; readonly animated: boolean }) => scrolledTo.push(opts),
    });
    Object.assign(fieldNode ?? {}, {
      measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) =>
        cb(0, 560, 760, 76),
    });

    await callProp(scrollNode, "onLayout", { nativeEvent: { layout: { height: 800 } } });
    await callProp(scrollNode, "onScroll", { nativeEvent: { contentOffset: { y: 40 } } });
    await callProp(inputNode, "onFocus", {});
    expect(scrolledTo).toEqual([]);

    viewportHeight = 450;
    await renderWith(350);
    await callProp(scrollNode, "onLayout", { nativeEvent: { layout: { height: 450 } } });

    expect(scrolledTo).toContainEqual({
      y: 40 + (560 + 76 + FIELD_KEYBOARD_GAP - (100 + 450)),
      animated: true,
    });
  });
});
