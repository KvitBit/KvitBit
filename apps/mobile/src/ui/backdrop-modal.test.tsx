import { describe, expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { ReactElement, ReactNode } from "react";
import { Pressable, View } from "react-native";
import { find, findAll, hostTree } from "../testing/element-tree";
import { TestProviders } from "../testing/providers";
import { BackdropModal } from "./backdrop-modal";
import { SearchableSelectView } from "./searchable-select";
import { Text } from "./text";

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

interface ModalProps {
  readonly visible?: boolean;
  readonly animationType?: string;
  readonly onRequestClose?: () => void;
  readonly statusBarTranslucent?: boolean;
  readonly navigationBarTranslucent?: boolean;
}

interface PressableProps {
  readonly testID?: string;
  readonly accessible?: boolean;
  readonly importantForAccessibility?: string;
  readonly className?: string;
  readonly disabled?: boolean;
  readonly onPress?: () => void;
  readonly children?: ReactNode;
}

interface ViewProps {
  readonly testID?: string;
  readonly className?: string;
  readonly style?: object;
}

describe("BackdropModal", () => {
  test("closes when the backdrop is tapped and keeps content as a sibling above it", () => {
    const onClose = mock(() => undefined);
    const onContentPress = mock(() => undefined);
    const tree = hostTree(
      <BackdropModal visible onClose={onClose}>
        <View testID="modal-content">
          <Pressable testID="inner-action" onPress={onContentPress}>
            <Text>Inside</Text>
          </Pressable>
        </View>
      </BackdropModal>,
      within,
    );

    const modal = find<ModalProps>(tree, "Modal");
    expect(modal?.props.visible).toBe(true);
    expect(modal?.props.animationType).toBe("fade");
    expect(modal?.props.statusBarTranslucent).toBe(true);
    expect(modal?.props.navigationBarTranslucent).toBe(true);

    const pressables = findAll<PressableProps>(tree, "Pressable");
    const backdrop = Option.getOrUndefined(
      Arr.findFirst(pressables, (node) => node.props.testID === "modal-backdrop"),
    );
    expect(backdrop?.props.accessible).toBe(false);
    expect(backdrop?.props.importantForAccessibility).toBe("no");
    expect(backdrop?.props.className).toBe("absolute inset-0");
    expect(backdrop?.props.disabled).toBe(false);
    // Backdrop is a sibling behind the content, not a wrapper around it.
    expect(backdrop?.props.children).toBeUndefined();

    const inner = Option.getOrUndefined(
      Arr.findFirst(pressables, (node) => node.props.testID === "inner-action"),
    );
    inner?.props.onPress?.();
    expect(onContentPress).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(0);

    backdrop?.props.onPress?.();
    expect(onClose).toHaveBeenCalledTimes(1);

    modal?.props.onRequestClose?.();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  test("prevents backdrop and hardware-back dismissal when dismissible is false", () => {
    const onClose = mock(() => undefined);
    const tree = hostTree(
      <BackdropModal visible dismissible={false} onClose={onClose}>
        <View testID="modal-content">
          <Text>Busy</Text>
        </View>
      </BackdropModal>,
      within,
    );

    const modal = find<ModalProps>(tree, "Modal");
    expect(modal?.props.onRequestClose).toBeUndefined();

    const backdrop = Option.getOrUndefined(
      Arr.findFirst(
        findAll<PressableProps>(tree, "Pressable"),
        (node) => node.props.testID === "modal-backdrop",
      ),
    );
    expect(backdrop?.props.disabled).toBe(true);
    expect(backdrop?.props.onPress).toBeUndefined();
    backdrop?.props.onPress?.();
    expect(onClose).toHaveBeenCalledTimes(0);
  });

  test("forwards animationType, backdropClassName, backdropStyle, and backdropTestID", () => {
    const tree = hostTree(
      <BackdropModal
        visible
        animationType="slide"
        backdropClassName="justify-end"
        backdropStyle={{ paddingTop: 24 }}
        backdropTestID="custom-backdrop"
        onClose={() => undefined}
      >
        <View />
      </BackdropModal>,
      within,
    );

    expect(find<ModalProps>(tree, "Modal")?.props.animationType).toBe("slide");
    const scrim = find<ViewProps>(tree, "View");
    expect(scrim?.props.className).toContain("justify-end");
    expect(scrim?.props.style).toMatchObject({ paddingTop: 24 });
    const backdrop = find<PressableProps>(tree, "Pressable");
    expect(backdrop?.props.testID).toBe("custom-backdrop");
  });

  test("SearchableSelectView closes when its modal backdrop is tapped", () => {
    const onOpenChange = mock((_open: boolean) => undefined);
    const tree = hostTree(
      <SearchableSelectView
        label="Currency"
        value="CZK"
        options={[{ value: "CZK", label: "CZK" }]}
        onChange={() => undefined}
        open
        query=""
        onOpenChange={onOpenChange}
        onQueryChange={() => undefined}
      />,
      within,
    );

    const backdrop = Option.getOrUndefined(
      Arr.findFirst(
        findAll<PressableProps>(tree, "Pressable"),
        (node) => node.props.testID === "modal-backdrop",
      ),
    );
    expect(backdrop).toBeDefined();
    backdrop?.props.onPress?.();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
