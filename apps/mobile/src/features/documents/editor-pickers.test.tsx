import { expect, mock, test } from "bun:test";
import type { ReactElement } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { find, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";

mock.module("expo-router", () => expoRouterStandIn({}));

const { parseWorkspaceDefaults } = await import("./codecs");
const { EditorContactPicker } = await import("./editor-pickers");

// Landscape iPhone with the Dynamic Island on one side; every edge differs to catch swaps.
const INSETS = { top: 47, right: 59, bottom: 34, left: 44 };

const withInsets = (node: ReactElement) => (
  <TestProviders>
    <SafeAreaInsetsContext.Provider value={INSETS}>{node}</SafeAreaInsetsContext.Provider>
  </TestProviders>
);

interface ModalProps {
  readonly visible?: boolean;
  readonly statusBarTranslucent?: boolean;
  readonly navigationBarTranslucent?: boolean;
}

interface ViewProps {
  readonly style?: object;
}

test("editor pickers draw edge to edge and keep 16dp inside every safe-area inset", () => {
  const tree = hostTree(
    <EditorContactPicker
      references={{
        contacts: [],
        bankAccounts: [],
        seriesList: [],
        workspaceDefaults: parseWorkspaceDefaults(null, "vat_payer"),
      }}
      setDraft={() => undefined}
      controls={{ contactPickerOpen: true, setContactPickerOpen: () => undefined }}
    />,
    withInsets,
  );
  const modal = find<ModalProps>(tree, "Modal");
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
