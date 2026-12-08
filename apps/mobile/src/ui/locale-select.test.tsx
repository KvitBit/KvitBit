import { describe, expect, test } from "bun:test";
import { LOCALES, type Locale } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import type { ReactElement } from "react";
import { allText, findAll, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { LocaleSelect } from "./locale-select";
import { type LocaleOption, localeSelectModel } from "./locale-select-model";
import { SearchableSelectView, type SearchableSelectViewProps } from "./searchable-select";

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;
const render = (node: ReactElement) => hostTree(within(node), within);

const NATIVE_NAMES = ["Čeština", "English", "Polski", "Slovenčina", "Українська", "Tiếng Việt"];

interface PressableProps {
  readonly accessibilityRole?: string;
  readonly accessibilityLabel?: string;
  readonly accessibilityState?: { readonly expanded?: boolean; readonly disabled?: boolean };
  readonly onPress: () => void;
}

const pressables = (tree: ReturnType<typeof hostTree>) =>
  findAll<PressableProps>(tree, "Pressable");
const comboboxes = (tree: ReturnType<typeof hostTree>) =>
  Arr.filter(pressables(tree), (node) => node.props.accessibilityRole === "combobox");
const modals = (tree: ReturnType<typeof hostTree>) =>
  findAll<{ readonly visible: boolean }>(tree, "Modal");

const nativeChoices = Arr.zipWith(LOCALES, NATIVE_NAMES, (value, label) => ({ value, label }));

describe("localeSelectModel", () => {
  test("offers every Locale in LOCALES order and maps a pick to onChange", () => {
    const picked: Locale[] = [];
    const model = localeSelectModel(nativeChoices)({
      value: "cs",
      onChange: (l) => picked.push(l),
    });
    expect(Arr.map(model.options, (option) => option.value)).toEqual([...LOCALES]);
    expect(model.value).toBe("cs");
    model.onChange("vi");
    expect(picked).toEqual(["vi"]);
  });

  test("puts the clear choice first and selects it for a null value", () => {
    const picked: Locale[] = [];
    let cleared = 0;
    const model = localeSelectModel(nativeChoices)({
      value: null,
      onChange: (l) => picked.push(l),
      clear: { label: "Workspace default", onSelect: () => cleared++ },
    });
    expect(model.options).toHaveLength(LOCALES.length + 1);
    const [first] = model.options;
    expect(first?.label).toBe("Workspace default");
    expect(first?.value).toBe(model.value);
    model.onChange(model.value);
    model.onChange("pl");
    expect(cleared).toBe(1);
    expect(picked).toEqual(["pl"]);
  });

  test("selects no option for a null value without a clear choice", () => {
    const model = localeSelectModel(nativeChoices)({ value: null, onChange: () => undefined });
    expect(model.options).toHaveLength(LOCALES.length);
    expect(Arr.some(model.options, (option) => option.value === model.value)).toBe(false);
  });
});

describe("LocaleSelect", () => {
  test("renders a closed combobox showing the selected language", () => {
    const tree = render(<LocaleSelect label="Language" value="cs" onChange={() => undefined} />);
    const [trigger, ...rest] = comboboxes(tree);
    expect(rest).toEqual([]);
    expect(trigger?.props.accessibilityLabel).toBe("Language");
    expect(trigger?.props.accessibilityState?.expanded).toBe(false);
    expect(allText(tree)).toContain("Čeština");
    expect(Arr.map(modals(tree), (modal) => modal.props.visible)).toEqual([false]);
  });

  test("inline mode renders no Modal", () => {
    const tree = render(
      <LocaleSelect label="Language" value="cs" onChange={() => undefined} inline />,
    );
    expect(comboboxes(tree)).toHaveLength(1);
    expect(modals(tree)).toEqual([]);
  });
});

const viewProps = (
  overrides: Partial<SearchableSelectViewProps<LocaleOption>>,
): SearchableSelectViewProps<LocaleOption> => ({
  label: "Language",
  value: "en",
  options: nativeChoices,
  onChange: () => undefined,
  open: true,
  query: "",
  onOpenChange: () => undefined,
  onQueryChange: () => undefined,
  searchable: false,
  ...overrides,
});

describe("SearchableSelectView", () => {
  test("inline and open lists every option under the field without a Modal", () => {
    const picked: LocaleOption[] = [];
    const openChanges: boolean[] = [];
    const tree = render(
      <SearchableSelectView
        {...viewProps({
          inline: true,
          onChange: (value) => picked.push(value),
          onOpenChange: (open) => openChanges.push(open),
        })}
      />,
    );
    expect(modals(tree)).toEqual([]);
    expect(findAll(tree, "TextInput")).toEqual([]);
    const [trigger, ...rows] = pressables(tree);
    expect(trigger?.props.accessibilityState?.expanded).toBe(true);
    expect(rows).toHaveLength(LOCALES.length);
    for (const name of NATIVE_NAMES) expect(allText(tree)).toContain(name);
    rows[3]?.props.onPress();
    expect(picked).toEqual(["sk"]);
    expect(openChanges).toEqual([false]);
  });

  test("the trigger toggles the inline list", () => {
    const openChanges: boolean[] = [];
    const onOpenChange = (open: boolean) => openChanges.push(open);
    const closed = render(
      <SearchableSelectView {...viewProps({ inline: true, open: false, onOpenChange })} />,
    );
    expect(pressables(closed)).toHaveLength(1);
    pressables(closed)[0]?.props.onPress();
    const opened = render(<SearchableSelectView {...viewProps({ inline: true, onOpenChange })} />);
    pressables(opened)[0]?.props.onPress();
    expect(openChanges).toEqual([true, false]);
  });

  test("modal mode shows the options and a search field in a visible Modal", () => {
    const tree = render(<SearchableSelectView {...viewProps({ searchable: true })} />);
    expect(Arr.map(modals(tree), (modal) => modal.props.visible)).toEqual([true]);
    expect(findAll(tree, "TextInput")).toHaveLength(1);
    for (const name of NATIVE_NAMES) expect(allText(tree)).toContain(name);
  });

  test("a query with no match shows the empty state", () => {
    const tree = render(
      <SearchableSelectView {...viewProps({ searchable: true, query: "zzz", inline: true })} />,
    );
    expect(pressables(tree)).toHaveLength(1);
    expect(allText(tree)).toContain("No results match your filters");
  });
});
