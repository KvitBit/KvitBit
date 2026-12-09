import { expect, mock, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import type { ImportInspection } from "@kvitbit/ui-port/view-models";
import type { ReactElement } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { ApiProvider } from "../../runtime/api-provider-view";
import { find, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { WorkspaceProvider } from "../../workspace/workspace-provider";

mock.module("expo-router", expoRouterStandIn);

const { ImportLossyDialog } = await import("./import-upload");
const { useImportWizard } = await import("./use-import");

// Landscape iPhone with the Dynamic Island on one side; every edge differs to catch swaps.
const INSETS = { top: 47, right: 59, bottom: 34, left: 44 };

const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ab"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme",
  role: "admin",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const inspection: ImportInspection = {
  detectedFiles: [],
  lossyWarnings: [],
  preview: {
    provider: "fakturoid",
    contactsTotal: 0,
    contactsNew: 0,
    contactsMatchedByIco: 0,
    invoicesCount: 0,
    proformasCount: 0,
    paymentsCount: 0,
    expensesCount: 0,
    warnings: [],
  },
};

const withInsets = (node: ReactElement) => (
  <TestProviders locale="en">
    <ApiProvider token={null} origin="http://127.0.0.1:9">
      <WorkspaceProvider workspace={workspace} workspaces={[workspace]} reload={() => undefined}>
        <SafeAreaInsetsContext.Provider value={INSETS}>{node}</SafeAreaInsetsContext.Provider>
      </WorkspaceProvider>
    </ApiProvider>
  </TestProviders>
);

// biome-ignore lint/style/useComponentExportOnlyModules: This test fixture is never hot-reloaded.
function LossyDialog() {
  const wizard = useImportWizard();
  return <ImportLossyDialog provider="fakturoid" inspection={inspection} wizard={wizard} />;
}

interface ModalProps {
  readonly statusBarTranslucent?: boolean;
  readonly navigationBarTranslucent?: boolean;
}

interface ViewProps {
  readonly style?: object;
}

test("the lossy-import dialog draws edge to edge and keeps 16dp inside every safe-area inset", () => {
  const tree = hostTree(<LossyDialog />, withInsets);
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
