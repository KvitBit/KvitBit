import { expect, mock, spyOn, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import type { ImportInspection } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import { act, type ReactElement } from "react";
import { Animated } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { ApiProvider } from "../../runtime/api-provider-view";
import { makeAuthFetch } from "../../session/auth-http";
import { type Session, SessionContext } from "../../session/session-context";
import { clientRoot } from "../../testing/client-root";
import { find, findAll, hostTree } from "../../testing/element-tree";
import { installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { WorkspaceProvider } from "../../workspace/workspace-provider";

installExpoRouterStandIn();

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

const testSession: Session = {
  state: {
    status: "signed-in",
    user: { id: "user-upload-1", email: "owner@acme.test", name: "Owner", emailVerified: true },
    token: null,
  },
  origin: "http://127.0.0.1:9",
  auth: makeAuthFetch("http://127.0.0.1:9", () => null),
  signedIn: () => Promise.resolve(true),
  refresh: () => Promise.resolve(),
  clear: () => Promise.resolve(),
};

const withInsets = (node: ReactElement) => (
  <TestProviders locale="en">
    <SessionContext.Provider value={testSession}>
      <ApiProvider token={null} origin="http://127.0.0.1:9">
        <WorkspaceProvider workspace={workspace} workspaces={[workspace]} reload={() => undefined}>
          <SafeAreaInsetsContext.Provider value={INSETS}>{node}</SafeAreaInsetsContext.Provider>
        </WorkspaceProvider>
      </ApiProvider>
    </SessionContext.Provider>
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

const root = clientRoot();

const reactProp = (node: Element, name: string): unknown => {
  const keys = Arr.filter(Reflect.ownKeys(node), Predicate.isString);
  return Option.match(Arr.findFirst(keys, Str.startsWith("__reactProps")), {
    onNone: () => undefined,
    onSome: (key) => {
      const props: unknown = Reflect.get(node, key);
      return props instanceof Object ? Reflect.get(props, name) : undefined;
    },
  });
};

// biome-ignore lint/style/useComponentExportOnlyModules: Test-only lossy dialog wrapper.
function ControlledLossyDialog(props: {
  readonly visible: boolean;
  readonly onDismissed: () => void;
}) {
  const wizard = useImportWizard();
  return (
    <ImportLossyDialog
      visible={props.visible}
      onDismissed={props.onDismissed}
      provider="fakturoid"
      inspection={inspection}
      wizard={wizard}
    />
  );
}

test("ImportLossyDialog animates exit before calling onDismissed", async () => {
  const toValues: number[] = [];
  let pendingFinish: ((result: { finished: boolean }) => void) | undefined;
  const timingSpy = spyOn(Animated, "timing").mockImplementation((_value, config) => {
    if (Predicate.isNumber(config.toValue)) toValues.push(config.toValue);
    return {
      start: (done?: (result: { finished: boolean }) => void) => {
        pendingFinish = done;
      },
      stop: () => undefined,
      reset: () => undefined,
    };
  });
  const parallelSpy = spyOn(Animated, "parallel").mockImplementation(() => ({
    start: (done?: (result: { finished: boolean }) => void) => {
      pendingFinish = done;
    },
    stop: () => undefined,
    reset: () => undefined,
  }));

  try {
    const onDismissed = mock(() => undefined);
    await root.render(withInsets(<ControlledLossyDialog visible onDismissed={onDismissed} />));
    await act(() => {
      pendingFinish?.({ finished: true });
    });

    toValues.length = 0;
    await root.render(
      withInsets(<ControlledLossyDialog visible={false} onDismissed={onDismissed} />),
    );
    expect(toValues).toEqual([0, 0]);
    const modal = root.container().querySelector("modal");
    expect(modal === null ? undefined : reactProp(modal, "visible")).toBe(true);
    expect(onDismissed).toHaveBeenCalledTimes(0);

    await act(() => {
      pendingFinish?.({ finished: true });
    });
    expect(modal === null ? undefined : reactProp(modal, "visible")).toBe(false);
    expect(onDismissed).toHaveBeenCalledTimes(1);
  } finally {
    timingSpy.mockRestore();
    parallelSpy.mockRestore();
  }
});
