import { describe, expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { Funnel } from "lucide-react-native";
import type { ReactElement } from "react";
import { allText, find, findAll, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import {
  ChoiceList,
  FilterChip,
  FilterChipRow,
  FilterMenuButton,
  FilterSheet,
  SearchField,
} from "./filters";

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

interface PressableProps {
  readonly accessibilityRole?: string;
  readonly accessibilityLabel?: string;
  readonly accessibilityState?: Record<string, boolean>;
  readonly accessible?: boolean;
  readonly className?: string;
  readonly onPress: () => void;
}

const pressables = (tree: ReturnType<typeof hostTree>) =>
  findAll<PressableProps>(tree, "Pressable");

describe("filter kit", () => {
  test("SearchField shows a labelled input and a clear action only while it has text", () => {
    const changes: string[] = [];
    const empty = hostTree(
      <SearchField
        label="Search documents"
        clearLabel="Clear"
        placeholder="Search"
        value=""
        onChangeText={(next) => changes.push(next)}
        testID="search"
      />,
      within,
    );
    const input = find<{ accessibilityLabel: string; placeholder: string; testID: string }>(
      empty,
      "TextInput",
    );
    expect(input?.props.accessibilityLabel).toBe("Search documents");
    expect(input?.props.placeholder).toBe("Search");
    expect(input?.props.testID).toBe("search");
    expect(pressables(empty)).toEqual([]);

    const filled = hostTree(
      <SearchField
        label="Search documents"
        clearLabel="Clear"
        value="Beta"
        onChangeText={(next) => changes.push(next)}
      />,
      within,
    );
    const clear = find<PressableProps>(filled, "Pressable");
    expect(clear?.props.accessibilityLabel).toBe("Clear");
    clear?.props.onPress();
    expect(changes).toEqual([""]);
  });

  test("FilterChip announces toggles as selected, pickers as comboboxes and removals as actions", () => {
    const chip = (node: ReactElement) => find<PressableProps>(hostTree(node, within), "Pressable");
    const toggle = chip(<FilterChip label="Unpaid" selected onPress={() => undefined} />);
    expect(toggle?.props.accessibilityRole).toBe("button");
    expect(toggle?.props.accessibilityState).toEqual({ selected: true });
    expect(toggle?.props.className).toContain("bg-secondary-container");

    const picker = chip(
      <FilterChip
        label="Type: All"
        selected={false}
        kind="picker"
        expanded
        onPress={() => undefined}
      />,
    );
    expect(picker?.props.accessibilityRole).toBe("combobox");
    expect(picker?.props.accessibilityState).toEqual({ expanded: true });
    expect(picker?.props.className).toContain("border-outline");

    const remove = chip(
      <FilterChip
        label="Invoices"
        selected
        kind="remove"
        accessibilityLabel="Remove filter Invoices"
        onPress={() => undefined}
      />,
    );
    expect(remove?.props.accessibilityRole).toBe("button");
    expect(remove?.props.accessibilityState).toEqual({});
    expect(remove?.props.accessibilityLabel).toBe("Remove filter Invoices");

    const overdue = hostTree(
      <FilterChip
        label="Overdue"
        tone="overdue"
        icon={Funnel}
        selected
        onPress={() => undefined}
      />,
      within,
    );
    expect(find<PressableProps>(overdue, "Pressable")?.props.className).toContain(
      "bg-overdue-container",
    );
    expect(find<{ className: string }>(overdue, "Text")?.props.className).toBe(
      "text-on-overdue-container",
    );
  });

  test("FilterSheet renders a titled modal whose close button and scrim both dismiss it", () => {
    const onClose = mock(() => undefined);
    const tree = hostTree(
      <FilterSheet
        visible
        title="Filters"
        closeLabel="Close"
        onClose={onClose}
        headerAction={<FilterChip label="Reset" selected={false} onPress={() => undefined} />}
        footer={<FilterChip label="Apply" selected={false} onPress={() => undefined} />}
      >
        <FilterChip label="Body" selected={false} onPress={() => undefined} />
      </FilterSheet>,
      within,
    );
    const modal = find<{ visible: boolean; animationType: string }>(tree, "Modal");
    expect(modal?.props.visible).toBe(true);
    expect(modal?.props.animationType).toBe("slide");
    const title = find<{ accessibilityRole: string }>(tree, "Text");
    expect(title?.props.accessibilityRole).toBe("header");
    expect(allText(tree)).toContain("Filters");
    expect(allText(tree)).toContain("Body");
    expect(allText(tree)).toContain("Apply");

    const all = pressables(tree);
    const scrim = all[0];
    expect(scrim?.props.accessible).toBe(false);
    scrim?.props.onPress();
    const close = Arr.findFirst(all, (p) => p.props.accessibilityLabel === "Close");
    Option.getOrUndefined(close)?.props.onPress();
    expect(onClose).toHaveBeenCalledTimes(2);

    const centred = hostTree(
      <FilterSheet
        visible={false}
        placement="center"
        title="Type"
        closeLabel="Close"
        onClose={onClose}
      >
        <FilterChip label="Body" selected={false} onPress={() => undefined} />
      </FilterSheet>,
      within,
    );
    const centredModal = find<{ visible: boolean; animationType: string }>(centred, "Modal");
    expect(centredModal?.props.visible).toBe(false);
    expect(centredModal?.props.animationType).toBe("fade");
  });

  test("ChoiceList marks the current option checked and reports a new choice", () => {
    const picked: string[] = [];
    const tree = hostTree(
      <ChoiceList
        value="paid"
        choices={[
          { value: "all", label: "All" },
          { value: "paid", label: "Paid" },
        ]}
        onChange={(next) => picked.push(next)}
      />,
      within,
    );
    const rows = pressables(tree);
    expect(Arr.map(rows, (row) => row.props.accessibilityState)).toEqual([
      { checked: false },
      { checked: true },
    ]);
    rows[0]?.props.onPress();
    expect(picked).toEqual(["all"]);
  });

  test("FilterMenuButton shows an active-count badge and folds the count into its label", () => {
    const idle = hostTree(
      <FilterMenuButton icon={Funnel} label="Filters" count={0} onPress={() => undefined} />,
      within,
    );
    expect(find<PressableProps>(idle, "Pressable")?.props.accessibilityLabel).toBe("Filters");
    expect(allText(idle)).toBe("");

    const active = hostTree(
      <FilterMenuButton icon={Funnel} label="Filters" count={3} onPress={() => undefined} />,
      within,
    );
    const button = find<PressableProps>(active, "Pressable");
    expect(button?.props.accessibilityLabel).toBe("Filters (3)");
    expect(button?.props.className).toContain("bg-secondary-container");
    expect(allText(active)).toBe("3");
  });

  test("FilterChipRow scrolls its chips horizontally without an indicator", () => {
    const tree = hostTree(
      <FilterChipRow testID="strip">
        <FilterChip label="Unpaid" selected={false} onPress={() => undefined} />
      </FilterChipRow>,
      within,
    );
    const row = find<{ horizontal: boolean; showsHorizontalScrollIndicator: boolean }>(
      tree,
      "ScrollView",
    );
    expect(row?.props.horizontal).toBe(true);
    expect(row?.props.showsHorizontalScrollIndicator).toBe(false);
    expect(allText(tree)).toBe("Unpaid");
  });
});
