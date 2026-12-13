import { describe, expect, test } from "bun:test";
import type { Locale } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act, type ReactElement } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { clientRoot } from "../testing/client-root";
import { find, findAll, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { LocaleSelect } from "./locale-select";
import { SearchableSelect, SearchableSelectView } from "./searchable-select";

const root = clientRoot();

const readProps = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown));

/** A prop React last rendered onto a host element. */
const hostProp = (element: Element | null, name: string) => {
  const host = Option.getOrThrow(Option.fromNullishOr(element));
  const key = Arr.findFirst(Rec.keys(host), (k) => Str.startsWith("__reactProps$")(k));
  return Option.flatMap(key, (k) => readProps(Reflect.get(host, k))).pipe(
    Option.map((props) => props[name]),
    Option.getOrThrow,
  );
};

const query = (selector: string) => root.container().querySelector(selector);
const call = (element: Element | null, handler: string, ...args: ReadonlyArray<unknown>) =>
  act(() => {
    const fn = Option.some(hostProp(element, handler)).pipe(
      Option.filter(Predicate.isFunction),
      Option.getOrThrow,
    );
    Reflect.apply(fn, undefined, args);
  });
const rowWithText = (scope: string, text: string) =>
  Arr.findFirst(Arr.fromIterable(root.container().querySelectorAll(`${scope} Pressable`)), (node) =>
    Str.startsWith(text)(node.textContent ?? ""),
  ).pipe(Option.getOrNull);
const readExpanded = Schema.decodeUnknownOption(Schema.Struct({ expanded: Schema.Boolean }));
const expanded = (testID: string) =>
  Option.getOrThrow(readExpanded(hostProp(query(`[testid="${testID}"]`), "accessibilityState")))
    .expanded;

const FRUIT = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "cherry", label: "Cherry" },
] as const;

const fruitSelect = (value: string, picks: string[]) => (
  <TestProviders>
    <SearchableSelect
      label="Fruit"
      value={value}
      options={FRUIT}
      testID="fruit"
      onChange={(next) => picks.push(next)}
    />
  </TestProviders>
);

const languageSelect = (value: Locale | null, log: string[], disabled = false) => (
  <TestProviders>
    <LocaleSelect
      label="Language"
      value={value}
      inline
      testID="language"
      disabled={disabled}
      onChange={(next) => log.push(next)}
      clear={{ label: "Workspace default", onSelect: () => log.push("cleared") }}
    />
  </TestProviders>
);

// Landscape iPhone with the Dynamic Island on one side; every edge differs to catch swaps.
const INSETS = { top: 47, right: 59, bottom: 34, left: 44 };

const withInsets = (node: ReactElement) => (
  <TestProviders>
    <SafeAreaInsetsContext.Provider value={INSETS}>{node}</SafeAreaInsetsContext.Provider>
  </TestProviders>
);

interface ModalProps {
  readonly statusBarTranslucent?: boolean;
  readonly navigationBarTranslucent?: boolean;
}

interface ViewProps {
  readonly testID?: string;
  readonly style?: object;
}

describe("SearchableSelect interaction", () => {
  test("opens a Modal, filters, picks, and resets the filter on close", async () => {
    const picks: string[] = [];
    await root.render(fruitSelect("apple", picks));
    const modalVisible = () => hostProp(query("Modal"), "visible");
    expect(modalVisible()).toBe(false);
    expect(expanded("fruit")).toBe(false);

    await call(query('[testid="fruit"]'), "onPress");
    expect(modalVisible()).toBe(true);
    expect(expanded("fruit")).toBe(true);
    expect(rowWithText("Modal", "Apple")).not.toBeNull();

    await call(query("Modal TextInput"), "onChangeText", "ban");
    expect(rowWithText("Modal", "Apple")).toBeNull();
    await call(rowWithText("Modal", "Banana"), "onPress");
    expect(picks).toEqual(["banana"]);
    expect(modalVisible()).toBe(false);

    await root.render(fruitSelect("banana", picks));
    expect(query('[testid="fruit"]')?.textContent).toBe("Banana");
    await call(query('[testid="fruit"]'), "onPress");
    expect(hostProp(query("Modal TextInput"), "value")).toBe("");
    expect(rowWithText("Modal", "Apple")).not.toBeNull();
    await root.render(null);
  });
});

describe("LocaleSelect interaction", () => {
  test("inline list shows the clear choice and every locale, then collapses on a pick", async () => {
    const log: string[] = [];
    await root.render(languageSelect(null, log));
    expect(query("Modal")).toBeNull();
    expect(query("TextInput")).toBeNull();
    expect(query('[testid="language"]')?.textContent).toBe("Workspace default");

    await call(query('[testid="language"]'), "onPress");
    expect(expanded("language")).toBe(true);
    for (const name of ["Workspace default", "Čeština", "English", "Polski", "Slovenčina"]) {
      expect(rowWithText("View", name)).not.toBeNull();
    }
    await call(rowWithText("View", "Polski"), "onPress");
    expect(log).toEqual(["pl"]);
    expect(expanded("language")).toBe(false);
    expect(rowWithText("View", "Čeština")).toBeNull();

    await root.render(languageSelect("pl", log));
    expect(query('[testid="language"]')?.textContent).toBe("Polski");
    await call(query('[testid="language"]'), "onPress");
    await call(rowWithText("View", "Workspace default"), "onPress");
    expect(log).toEqual(["pl", "cleared"]);
    await root.render(null);
  });

  test("the trigger pads its label and pushes the chevron to the far edge", async () => {
    await root.render(fruitSelect("banana", []));
    // The field box has no padding of its own, so the row inside must grow and pad itself.
    const row = query('[testid="fruit"] > View');
    const classes = (element: Element | null) =>
      Str.split(" ")(String(hostProp(element, "className")));
    expect(classes(row)).toEqual(expect.arrayContaining(["flex-1", "px-4"]));
    expect(classes(row?.querySelector(":scope > Text") ?? null)).toContain("flex-1");
    expect(row?.textContent).toBe("Banana");
    await root.render(null);
  });

  test("a disabled select marks its trigger disabled", async () => {
    await root.render(languageSelect("cs", [], true));
    expect(hostProp(query('[testid="language"]'), "disabled")).toBe(true);
    await root.render(null);
  });
});

describe("SearchableSelect safe area", () => {
  test("the options dialog draws edge to edge and keeps 16dp inside every inset", () => {
    const tree = hostTree(
      <SearchableSelectView
        label="Fruit"
        value={null}
        options={[{ value: "apple", label: "Apple" }]}
        onChange={() => undefined}
        open
        query=""
        onOpenChange={() => undefined}
        onQueryChange={() => undefined}
      />,
      withInsets,
    );
    const modal = find<ModalProps & { readonly visible?: boolean }>(tree, "Modal");
    expect(modal?.props).toMatchObject({
      visible: true,
      statusBarTranslucent: true,
      navigationBarTranslucent: true,
    });
    expect(findAll<ViewProps>(modal, "View")[0]?.props.style).toMatchObject({
      paddingTop: 63,
      paddingRight: 75,
      paddingBottom: 50,
      paddingLeft: 60,
    });
  });
});
