import { expect, mock, test } from "bun:test";
import { CurrencyCode } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import type { ReactElement } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { find, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";

mock.module("expo-router", () => expoRouterStandIn({}));

const { RecordPaymentModal, UnlockDocumentModal } = await import("./modals");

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

interface TextInputProps {
  readonly placeholder?: string;
}

interface ComboboxProps {
  readonly testID?: string;
  readonly accessibilityRole?: string;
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

test("RecordPaymentModal uses an inline DateField combobox instead of a plain YYYY-MM-DD text input", () => {
  const tree = hostTree(
    <RecordPaymentModal
      visible
      currency={CurrencyCode.make("CZK")}
      defaultAmount={BigDecimal.fromBigInt(217800n)}
      defaultMethod="bank_transfer"
      showPtdNotice={false}
      busy={false}
      onClose={() => undefined}
      onSubmit={() => undefined}
    />,
    withInsets,
  );
  expect(findAll<ModalProps>(tree, "Modal")).toHaveLength(1);
  const trigger = Option.getOrUndefined(
    Arr.findFirst(
      findAll<ComboboxProps>(tree, "Pressable"),
      (node) => node.props.testID === "payment-date-input",
    ),
  );
  expect(trigger?.props.accessibilityRole).toBe("combobox");
  const rawDateInputs = Arr.filter(
    findAll<TextInputProps>(tree, "TextInput"),
    (node) => node.props.placeholder === "YYYY-MM-DD",
  );
  expect(rawDateInputs).toHaveLength(0);
});
