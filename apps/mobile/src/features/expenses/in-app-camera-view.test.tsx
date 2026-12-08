import { expect, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Deferred from "effect/Deferred";
import type { ReactElement } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { find, findAll, hostTree } from "../../testing/element-tree";
import { TestProviders } from "../../testing/providers";
import { InAppCameraModal } from "./in-app-camera-view";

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

test("the camera draws edge to edge and lifts its controls clear of the home indicator and cutouts", () => {
  const tree = hostTree(
    <InAppCameraModal request={Deferred.makeUnsafe<string | null>()} />,
    withInsets,
  );
  expect(find<ModalProps>(tree, "Modal")?.props).toMatchObject({
    statusBarTranslucent: true,
    navigationBarTranslucent: true,
  });
  const [root, preview, ...rest] = findAll<ViewProps>(tree, "View");
  // The preview stays full-bleed: neither the screen nor the preview box is padded.
  expect(root?.props.style).toBeUndefined();
  expect(preview?.props.style).toBeUndefined();
  expect(Arr.map(rest, (view) => view.props.style)).toContainEqual({
    paddingTop: 16,
    paddingRight: 75,
    paddingBottom: 50,
    paddingLeft: 60,
  });
});
