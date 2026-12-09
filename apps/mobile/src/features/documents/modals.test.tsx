import { expect, mock, test } from "bun:test";
import type { ReactElement } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { find, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";

mock.module("expo-router", () => expoRouterStandIn({}));

const { UnlockDocumentModal } = await import("./modals");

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
  readonly style?: object;
}

test("document dialogs draw edge to edge and keep 16dp inside every safe-area inset", () => {
  const tree = hostTree(
    <UnlockDocumentModal
      visible
      busy={false}
      onClose={() => undefined}
      onSubmit={() => undefined}
    />,
    withInsets,
  );
  const modal = find<ModalProps>(tree, "Modal");
  expect(modal?.props).toMatchObject({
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
