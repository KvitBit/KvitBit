import { expect, mock, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import type { ReactElement } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { find, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";

mock.module("expo-router", expoRouterStandIn);

const { ImportDetailsSheet } = await import("./import-preview");

// Landscape iPhone with the Dynamic Island on one side; every edge differs to catch swaps.
const INSETS = { top: 47, right: 59, bottom: 34, left: 44 };

const withInsets = (node: ReactElement) => (
  <TestProviders locale="en">
    <SafeAreaInsetsContext.Provider value={INSETS}>{node}</SafeAreaInsetsContext.Provider>
  </TestProviders>
);

interface ModalProps {
  readonly statusBarTranslucent?: boolean;
  readonly navigationBarTranslucent?: boolean;
}

interface ViewProps {
  readonly accessibilityViewIsModal?: boolean;
  readonly style?: object;
}

test("the import details sheet keeps its content inside the safe area", () => {
  const tree = hostTree(<ImportDetailsSheet warnings={[]} onClose={() => undefined} />, withInsets);
  expect(find<ModalProps>(tree, "Modal")?.props).toMatchObject({
    statusBarTranslucent: true,
    navigationBarTranslucent: true,
  });
  const views = findAll<ViewProps>(tree, "View");
  // The backdrop keeps a tall sheet below the status bar.
  expect(views[0]?.props.style).toMatchObject({
    paddingTop: 47,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
  });
  const sheet = Arr.findFirst(views, (view) => view.props.accessibilityViewIsModal === true);
  expect(Option.getOrUndefined(sheet)?.props.style).toEqual({
    paddingTop: 16,
    paddingRight: 75,
    paddingBottom: 50,
    paddingLeft: 60,
  });
});
