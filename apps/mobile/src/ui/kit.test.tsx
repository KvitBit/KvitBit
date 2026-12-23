import { describe, expect, test } from "bun:test";
import { brandColors, LOADER_VIEW_BOX } from "@kvitbit/brand";
import { UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import * as React from "react";
import { Platform } from "react-native";
import { allText, find, findAll, type HostProps, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { MarkLoader } from "./brand-loader";
import { Button } from "./button";
import { SegmentedChoice, SwitchRow } from "./controls";
import { TextField } from "./field";
import { MetaLine } from "./meta-line";
import { RemoteView } from "./remote-view";
import { DashboardOverviewSkeleton, ListSkeleton, ScreenSkeleton } from "./skeleton";
import { Badge, Card, ListRow, ListRowWithActions } from "./surface";

const within = (node: React.ReactElement) => <TestProviders>{node}</TestProviders>;

type ClassProps = HostProps & { readonly className?: string };

const isClassElement = (child: React.ReactNode): child is React.ReactElement<ClassProps> =>
  React.isValidElement<ClassProps>(child);

const childElements = (node: React.ReactElement<ClassProps> | undefined) =>
  Arr.filter(React.Children.toArray(node?.props.children), isClassElement);

const renderWrappedRow = ({ title }: { readonly title: string }) => (
  <ListRow testID={`row-${title}`} title={title} onPress={() => undefined} />
);

describe("ui kit", () => {
  test("segmented choices keep a touch-sized minimum even for short labels", () => {
    const tree = hostTree(
      <SegmentedChoice
        choices={[{ value: "a", label: "A" }]}
        value="a"
        onChange={() => undefined}
      />,
      within,
    );
    expect(find<ClassProps>(tree, "Pressable")?.props.className).toContain("min-h-12");
  });

  test("the PWA switch has one input inside a touch-sized label", () => {
    const os = Platform.OS;
    Object.assign(Platform, { OS: "web" });
    try {
      const tree = hostTree(
        <SwitchRow label="Show archived" value={false} onChange={() => undefined} />,
        within,
      );
      const label = find<ClassProps>(tree, "label");
      expect(label?.props.className).toContain("min-h-12");
      expect(label?.props.className).toContain("min-w-12");
      expect(findAll(label, "Switch")).toHaveLength(1);
    } finally {
      Object.assign(Platform, { OS: os });
    }
  });

  test("a list row shows title, subtitle and the amount", () => {
    const tree = hostTree(
      <ListRow title="Invoice 2026-0001" subtitle="Acme s.r.o." trailing="12 100,00 Kč" />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("Invoice 2026-0001");
    expect(text).toContain("12 100,00 Kč");
  });

  test("MetaLine keeps each segment single-line inside an overflow-clipped wrapped row", () => {
    const tree = hostTree(
      <ListRow
        title="GoodData s.r.o."
        subtitle={["1 Dec 2026", "2026-0001"]}
        trailing="CZK 217,800.00"
      />,
      within,
    );
    const text = allText(tree);
    expect(text).toContain("GoodData s.r.o.");
    expect(text).toContain("1 Dec 2026");
    expect(text).toContain("2026-0001");

    const metaTree = hostTree(<MetaLine parts={["1 Dec 2026", "2026-0001"]} />, within);
    const views = findAll<{ className?: string }>(metaTree, "View");
    expect(views[0]?.props.className).toContain("overflow-hidden");
    expect(views[1]?.props.className).toContain("-ml-3");
    const metaTexts = findAll<{ numberOfLines?: number; children?: unknown }>(metaTree, "Text");
    const dateNode = Option.getOrUndefined(
      Arr.findFirst(metaTexts, (n) => n.props.children === "1 Dec 2026"),
    );
    expect(dateNode?.props.numberOfLines).toBe(1);
  });

  test("Card omits the bottom border on its last ListRow and keeps it on earlier rows", () => {
    const tree = hostTree(
      <Card>
        <ListRow testID="row-first" title="First" onPress={() => undefined} />
        <ListRow testID="row-second" title="Second" onPress={() => undefined} />
        {React.createElement(renderWrappedRow, { title: "last" })}
        {null}
      </Card>,
      within,
    );
    const rows = findAll<{ testID?: string; className?: string }>(tree, "Pressable");
    const classOf = (id: string) =>
      Option.getOrUndefined(Arr.findFirst(rows, (r) => r.props.testID === id))?.props.className ??
      "";
    expect(classOf("row-first")).toContain("border-b");
    expect(classOf("row-second")).toContain("border-b");
    expect(classOf("row-last")).not.toContain("border-b");
  });

  test("document dividers span the menu and stop before the card bottom", () => {
    const tree = hostTree(
      <Card density="list">
        <ListRowWithActions
          title="First"
          actions={<Button label="Menu" onPress={() => undefined} />}
          onPress={() => undefined}
        />
        <ListRowWithActions title="Last" actions={null} onPress={() => undefined} />
      </Card>,
      within,
    );
    const dividers = Arr.filter(findAll<ClassProps>(tree, "View"), (view) =>
      Str.includes("border-b")(view.props.className ?? ""),
    );
    expect(dividers).toHaveLength(1);
    expect(childElements(dividers[0])).toHaveLength(2);
    expect(allText(dividers[0])).toContain("Menu");
    for (const pressable of findAll<ClassProps>(tree, "Pressable")) {
      expect(pressable.props.className ?? "").not.toContain("border-b");
    }
  });

  test("Card omits the bottom border on a single ListRow and respects explicit divider prop", () => {
    const singleTree = hostTree(
      <Card>
        <ListRow testID="only-row" title="Only" onPress={() => undefined} />
      </Card>,
      within,
    );
    const only = find<{ className?: string }>(singleTree, "Pressable");
    expect(only?.props.className ?? "").not.toContain("border-b");

    const explicitTree = hostTree(
      <Card>
        <ListRow testID="forced-row" title="Forced" divider onPress={() => undefined} />
      </Card>,
      within,
    );
    const forced = find<{ className?: string }>(explicitTree, "Pressable");
    expect(forced?.props.className ?? "").toContain("border-b");
  });

  test("Card and ListRow share consistent horizontal inset without double-padding", () => {
    const rowInnerClass = (node: React.ReactElement) => {
      const tree = hostTree(node, within);
      const pressable = find<ClassProps>(tree, "Pressable");
      const [inner] = childElements(pressable);
      return inner?.props.className ?? "";
    };

    const listCardTree = hostTree(
      <Card density="list">
        <ListRow testID="list-row" title="Settings" onPress={() => undefined} />
      </Card>,
      within,
    );
    const listCard = find<ClassProps>(listCardTree, "View");
    expect(listCard?.props.className).toContain("overflow-hidden");
    expect(listCard?.props.className).toContain("py-1");
    expect(listCard?.props.className).not.toContain("p-1");
    const [listRowInner] = childElements(find<ClassProps>(listCardTree, "Pressable"));
    expect(listRowInner?.props.className).toContain("px-4");

    expect(
      rowInnerClass(
        <Card>
          <ListRow title="Workspace" onPress={() => undefined} />
        </Card>,
      ),
    ).toContain("px-0");

    expect(rowInnerClass(<ListRow title="Standalone" onPress={() => undefined} />)).toContain(
      "px-1",
    );
    expect(
      rowInnerClass(<ListRow title="Explicit" inset="card" onPress={() => undefined} />),
    ).toContain("px-4");

    const skeletonTree = hostTree(<ListSkeleton rows={2} label="Loading" />, within);
    const skeletonViews = findAll<ClassProps>(skeletonTree, "View");
    const skeletonRow = Option.getOrUndefined(
      Arr.findFirst(skeletonViews, (v) => Str.includes("min-h-16")(v.props.className ?? "")),
    );
    expect(skeletonRow?.props.className).toContain("px-4");
  });

  test("a disclosure ListRow swaps the trailing chevron and reports its expanded state", () => {
    const row = (props: { readonly expanded?: boolean; readonly chevron?: boolean }) => {
      const tree = hostTree(
        <ListRow
          title="Workspace"
          badge={<Badge label="Read only" tone="warning" />}
          onPress={() => undefined}
          {...props}
        />,
        within,
      );
      return {
        state: find<{ accessibilityState?: { expanded?: boolean } }>(tree, "Pressable")?.props
          .accessibilityState,
        icons: Arr.map(findAll<{ className?: string }>(tree, "Svg"), (svg) => svg.props.className),
        text: allText(tree),
      };
    };

    const collapsed = row({ expanded: false });
    expect(collapsed.state).toEqual({ expanded: false });
    expect(collapsed.icons).toEqual(["lucide lucide-chevron-down"]);
    expect(collapsed.text).toBe("Workspace Read only");

    const open = row({ expanded: true });
    expect(open.state).toEqual({ expanded: true });
    expect(open.icons).toEqual(["lucide lucide-chevron-up"]);

    const plain = row({});
    expect(plain.state).toBeUndefined();
    expect(plain.icons).toEqual(["lucide lucide-chevron-right"]);

    expect(row({ expanded: true, chevron: false }).icons).toEqual([]);
  });

  test("a badge renders its label", () => {
    expect(allText(hostTree(<Badge label="Paid" tone="success" />, within))).toBe("Paid");
  });

  test("a button presses unless busy", () => {
    let pressed = 0;
    const press = (busy: boolean) => {
      const tree = hostTree(<Button label="Save" busy={busy} onPress={() => pressed++} />, within);
      const pressable = find<{ disabled: boolean; onPress: () => void }>(tree, "Pressable");
      if (pressable !== undefined && !pressable.props.disabled) pressable.props.onPress();
    };
    press(false);
    press(true);
    expect(pressed).toBe(1);
  });

  test("skeleton components expose progressbar role and shimmer placeholders", () => {
    const listTree = hostTree(<ListSkeleton rows={3} label="Loading contacts" />, within);
    const listProgress = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ accessibilityRole?: string; accessibilityLabel?: string }>(listTree, "View"),
        (node) => node.props.accessibilityRole === "progressbar",
      ),
    );
    expect(listProgress?.props.accessibilityLabel).toBe("Loading contacts");
    expect(findAll(listTree, "Animated.View").length).toBeGreaterThanOrEqual(9);

    const dashboardTree = hostTree(<DashboardOverviewSkeleton label="Loading dashboard" />, within);
    expect(
      Arr.some(
        findAll<{ accessibilityRole?: string }>(dashboardTree, "View"),
        (node) => node.props.accessibilityRole === "progressbar",
      ),
    ).toBe(true);

    const screenTree = hostTree(<ScreenSkeleton label="Loading app" />, within);
    expect(
      Arr.some(
        findAll<{ accessibilityRole?: string }>(screenTree, "SafeAreaView"),
        (node) => node.props.accessibilityRole === "progressbar",
      ),
    ).toBe(true);
  });

  test("RemoteView renders custom loading skeleton when provided", () => {
    const tree = hostTree(
      <RemoteView
        state={{ _tag: "Loading", stale: Option.none() }}
        loading={<ListSkeleton rows={2} label="Skeleton" />}
      >
        {() => null}
      </RemoteView>,
      within,
    );
    const progress = Option.getOrUndefined(
      Arr.findFirst(
        findAll<{ accessibilityRole?: string; accessibilityLabel?: string }>(tree, "View"),
        (node) => node.props.accessibilityRole === "progressbar",
      ),
    );
    expect(progress?.props.accessibilityLabel).toBe("Skeleton");
    expect(find(tree, "ActivityIndicator")).toBeUndefined();
  });

  test("RemoteView hides stale live-only data after a failed reload", () => {
    const tree = hostTree(
      <RemoteView
        state={{ _tag: "Failed", error: UiError.offline, stale: Option.some(["Old invitation"]) }}
        loading={<ListSkeleton rows={2} label="Skeleton" />}
        preserveStaleOnFailure={false}
      >
        {(invitations) => <ListRow title={invitations[0] ?? "Empty"} />}
      </RemoteView>,
      within,
    );

    expect(allText(tree)).not.toContain("Old invitation");
  });

  test("MarkLoader renders the Push-Fuse 2:1 mark with the active optical master ink", () => {
    const lightTree = hostTree(<MarkLoader master="light" height={36} label="Loading" />, within);
    const svg = find<{ viewBox: string; width: number; height: number }>(lightTree, "Svg");
    const lightGroup = find<{ fill?: string }>(lightTree, "G");
    expect(svg?.props.viewBox).toBe(LOADER_VIEW_BOX);
    expect(svg?.props.height).toBe(36);
    expect(svg?.props.width).toBe(49);
    expect(lightGroup?.props.fill).toBe(brandColors.inkOnLight);

    const darkTree = hostTree(<MarkLoader master="dark" height={48} label="Syncing" />, within);
    const darkGroup = find<{ fill?: string }>(darkTree, "G");
    expect(darkGroup?.props.fill).toBe(brandColors.inkOnDark);
  });

  test("a TextField action stretches beside the input box, above the error or supporting text", () => {
    const cases = [
      { message: { error: "Name is required" }, text: "Name is required" },
      { message: { supporting: "Shown on this device" }, text: "Shown on this device" },
    ];
    for (const { message, text } of cases) {
      const tree = hostTree(
        <TextField
          label="Passkey name"
          value=""
          onChangeText={() => undefined}
          {...message}
          action={<Button label="Add" onPress={() => undefined} testID="field-action" />}
        />,
        within,
      );
      const [label, row, messageText] = childElements(find<ClassProps>(tree, "View"));
      expect(allText(label)).toBe("Passkey name");
      expect(row?.props.className).toContain("flex-row");
      expect(row?.props.className).toContain("items-stretch");
      const [box, action] = childElements(row);
      expect(box?.props.className).toContain("min-h-14");
      expect(box?.props.className).toContain("shrink grow basis-40");
      expect(findAll(box, "TextInput")).toHaveLength(1);
      expect(action?.type).toBe("Pressable");
      expect(action?.props.testID).toBe("field-action");
      expect(allText(row)).not.toContain(text);
      expect(allText(messageText)).toBe(text);
    }
  });

  test("a TextField action can hold several buttons in the same stretch row", () => {
    const tree = hostTree(
      <TextField
        label="Passkey name"
        value="Laptop"
        onChangeText={() => undefined}
        action={
          <>
            <Button label="Save" onPress={() => undefined} testID="field-save" />
            <Button kind="text" label="Cancel" onPress={() => undefined} testID="field-cancel" />
          </>
        }
      />,
      within,
    );
    const [, row] = childElements(find<ClassProps>(tree, "View"));
    expect(row?.props.className).toContain("items-stretch");
    expect(Arr.map(findAll(row, "Pressable"), (el) => el.props.testID)).toEqual([
      "field-save",
      "field-cancel",
    ]);
  });

  test("a TextField without an action keeps the bare input box", () => {
    const tree = hostTree(
      <TextField label="Note" value="" onChangeText={() => undefined} supporting="Optional" />,
      within,
    );
    const [, box, messageText] = childElements(find<ClassProps>(tree, "View"));
    expect(box?.props.className).toContain("min-h-14");
    expect(box?.props.className).not.toContain("basis-40");
    const stretchRows = Arr.filter(findAll<ClassProps>(tree, "View"), (v) =>
      Str.includes("items-stretch")(v.props.className ?? ""),
    );
    expect(stretchRows).toHaveLength(0);
    expect(allText(messageText)).toBe("Optional");
  });

  test("Button keeps its label single-line, does not shrink, and forwards accessibilityLabel", () => {
    const tree = hostTree(
      <Button
        kind="tonal"
        label="Add"
        accessibilityLabel="Add passkey"
        onPress={() => undefined}
        testID="single-line-btn"
      />,
      within,
    );
    const pressable = find<{ className?: string; accessibilityLabel?: string }>(tree, "Pressable");
    expect(pressable?.props.className).toContain("shrink-0");
    expect(pressable?.props.accessibilityLabel).toBe("Add passkey");
    const labelNode = find<{ numberOfLines?: number; children?: unknown }>(tree, "Text");
    expect(labelNode?.props.numberOfLines).toBe(1);
    expect(labelNode?.props.children).toBe("Add");
  });
});
