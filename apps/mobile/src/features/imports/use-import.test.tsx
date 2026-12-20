import { afterAll, expect, spyOn, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import {
  decodePendingImport,
  encodePendingImport,
  type ImportStatusView,
  importCopy,
  importOutcomeCopy,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import { act } from "react";
import { Animated } from "react-native";
import { KeyValueStorageContext, makeKeyValueStorage } from "../../platform/key-value-storage";
import { ApiProvider } from "../../runtime/api-provider-view";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { installImportFilesStandIn } from "../../testing/expo-modules-stand-in";
import { installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { importRecoverySlot } from "./import-recovery";

installExpoRouterStandIn();

const file = { name: "export.xml", content: "<export/>" };
const summary = { name: "summary.csv", content: "number,total" };
let nextFile = summary;

installImportFilesStandIn({
  pickImportFiles: () => Effect.succeed([{ ...nextFile, uri: `file:///cache/${nextFile.name}` }]),
  shareImportReport: () => Effect.void,
});

const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ab"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme",
  role: "admin",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const inspectResult = {
  detectedFiles: [],
  lossyWarnings: [],
  preview: {
    provider: "fakturoid",
    contactsTotal: 1,
    contactsNew: 0,
    contactsMatchedByIco: 1,
    invoicesCount: 1,
    proformasCount: 0,
    paymentsCount: 1,
    expensesCount: 0,
    warnings: [],
  },
};

const lossyResult = {
  ...inspectResult,
  detectedFiles: [
    {
      name: summary.name,
      format: "fakturoid_invoices_csv",
      category: "invoices",
      lossy: true,
    },
  ],
  lossyWarnings: [
    {
      fileName: summary.name,
      format: "fakturoid_invoices_csv",
      title: "Incomplete format",
      summary: "Use XML for line items",
      missing: ["Line items"],
      recommendation: "Use XML",
    },
  ],
  preview: {
    ...inspectResult.preview,
    contactsTotal: 0,
    contactsMatchedByIco: 0,
    invoicesCount: 0,
    paymentsCount: 0,
  },
};

const emptyCounts = {
  selected: 0,
  fulfilled: 0,
  skipped: 0,
  blocked: 0,
  stopped: 0,
  pending: 0,
  inProgress: 0,
};

const makeStatus = (overrides: Partial<ImportStatusView> = {}): ImportStatusView => ({
  selected: 2,
  fulfilled: 2,
  skipped: 0,
  blocked: 0,
  stopped: 0,
  pending: 0,
  inProgress: 0,
  state: "completed",
  reference: "req-mobile-1",
  attemptId: "att-mobile-1",
  action: "done",
  committed: 2,
  created: 2,
  skipReasons: [],
  unknown: 0,
  replayed: 0,
  matched: 0,
  byKind: {
    contact: { ...emptyCounts, selected: 1, fulfilled: 1 },
    document: { ...emptyCounts, selected: 1, fulfilled: 1 },
    expense: emptyCounts,
    payment: emptyCounts,
  },
  updatedAt: "2026-12-20T12:00:00.000Z",
  ...overrides,
});

const makeMemoryStorage = () => {
  const data = new Map<string, string>();
  const storage = makeKeyValueStorage({
    getItem: (key) => Promise.resolve(data.get(key) ?? null),
    setItem: (key, value) => {
      data.set(key, value);
      return Promise.resolve();
    },
    removeItem: (key) => {
      data.delete(key);
      return Promise.resolve();
    },
  });
  return { data, storage };
};

const root = clientRoot();
const requests: Array<{ readonly endpoint: string; readonly body: unknown }> = [];
let onPrepare: (() => Response) | null = null;
let onExecute: (() => Response) | null = null;
let onStatus: (() => Response) | null = null;

const server = Bun.serve({
  port: 0,
  routes: {
    [`/api/v1/workspaces/${workspace.id}/imports/inspect`]: {
      POST: async (req: Request) => {
        const body = await req.json();
        requests.push({ endpoint: "inspect", body });
        const inspectCount = Arr.filter(requests, (r) => r.endpoint === "inspect").length;
        return Response.json(inspectCount === 1 ? lossyResult : inspectResult);
      },
    },
    [`/api/v1/workspaces/${workspace.id}/imports/prepare`]: {
      POST: async (req: Request) => {
        const body = await req.json();
        requests.push({ endpoint: "prepare", body });
        return onPrepare !== null ? onPrepare() : Response.json({ handle: "handle-mobile-1" });
      },
    },
    [`/api/v1/workspaces/${workspace.id}/imports/execute`]: {
      POST: async (req: Request) => {
        const body = await req.json();
        requests.push({ endpoint: "execute", body });
        if (onExecute !== null) return onExecute();
        return Response.json({
          outcome: makeStatus(),
          provider: "fakturoid",
          contactsImported: 1,
          documentsImported: 1,
          paymentsImported: 0,
          expensesImported: 0,
          warnings: [],
        });
      },
    },
    [`/api/v1/workspaces/${workspace.id}/imports/status`]: {
      POST: async (req: Request) => {
        const body = await req.json();
        requests.push({ endpoint: "status", body });
        return onStatus !== null ? onStatus() : Response.json(makeStatus());
      },
    },
  },
});
afterAll(() => server.stop(true));

const { ImportPreview } = await import("./import-preview");
const { ImportLossyDialog, ImportUpload } = await import("./import-upload");
const { ImportWizard } = await import("./import-wizard");
const { useImportWizard } = await import("./use-import");

// biome-ignore lint/style/useComponentExportOnlyModules: This test fixture is never hot-reloaded.
function WizardControls() {
  const wizard = useImportWizard();
  const step = wizard.step;
  return (
    <div>
      <output>{step.tag}</output>
      <button type="button" aria-label="provider" onClick={() => wizard.choose("fakturoid")} />
      {step.tag === "upload" && (
        <>
          <ImportUpload provider={step.provider} wizard={wizard} />
          <button type="button" aria-label="picker" onClick={wizard.addFiles} />
          <button
            type="button"
            aria-label="inspect"
            disabled={wizard.files.length === 0 || wizard.busy !== null}
            onClick={() => wizard.inspect(step.provider)}
          />
        </>
      )}
      {step.tag === "lossy" && (
        <>
          <ImportLossyDialog
            provider={step.provider}
            inspection={step.inspection}
            wizard={wizard}
          />
          <button type="button" aria-label="replace" onClick={() => wizard.replaceLossy(step)} />
        </>
      )}
      {step.tag === "preview" && (
        <>
          <ImportPreview provider={step.provider} inspection={step.inspection} wizard={wizard} />
          <button type="button" aria-label="exclude" onClick={() => wizard.toggle("payments")} />
          <button type="button" aria-label="execute" onClick={() => wizard.execute(step)} />
        </>
      )}
    </div>
  );
}

test("native wizard prepares and persists handle before execute, then clears storage on completion", async () => {
  requests.length = 0;
  onPrepare = null;
  onStatus = null;
  nextFile = summary;
  const mem = makeMemoryStorage();
  const slot = importRecoverySlot(workspace.id);
  let persistedDuringExecute: string | undefined;
  onExecute = () => {
    persistedDuringExecute = mem.data.get(slot);
    return Response.json({
      outcome: makeStatus(),
      provider: "fakturoid",
      contactsImported: 1,
      documentsImported: 1,
      paymentsImported: 0,
      expensesImported: 0,
      warnings: [],
    });
  };

  await root.render(
    <TestProviders locale="en">
      <KeyValueStorageContext.Provider value={mem.storage}>
        <ApiProvider token={null} origin={server.url.origin}>
          <WorkspaceProvider
            workspace={workspace}
            workspaces={[workspace]}
            reload={() => undefined}
          >
            <WizardControls />
          </WorkspaceProvider>
        </ApiProvider>
      </KeyValueStorageContext.Provider>
    </TestProviders>,
  );
  const button = (id: string) =>
    root.container().querySelector<HTMLButtonElement>(`button[aria-label="${id}"]`);
  const press = async (id: string) => {
    await waitForRender({ check: () => button(id)?.disabled === false, attempts: 200, label: id });
    await act(() => button(id)?.click());
  };
  await press("provider");
  await press("picker");
  await press("inspect");
  await waitForRender({ check: () => button("replace") !== null, attempts: 200 });
  expect(root.container().textContent).toContain("Choose XML instead");
  expect(root.container().textContent).not.toContain("Continue with other files");
  nextFile = file;
  await press("replace");
  await press("inspect");
  await press("exclude");
  expect(root.container().textContent).toContain("Matched by IČO: 1");
  await press("execute");
  await waitForRender({
    check: () => root.container().querySelector("output")?.textContent === "done",
    attempts: 200,
  });

  expect(persistedDuringExecute).toBeDefined();
  const decoded = decodePendingImport(persistedDuringExecute ?? "");
  expect(Option.isSome(decoded) && decoded.value.handle).toBe("handle-mobile-1");
  expect(mem.data.has(slot)).toBe(false);

  expect(requests).toEqual([
    { endpoint: "inspect", body: { provider: "fakturoid", files: [summary] } },
    { endpoint: "inspect", body: { provider: "fakturoid", files: [file] } },
    {
      endpoint: "prepare",
      body: {
        provider: "fakturoid",
        files: [file],
        include: { contacts: true, documents: true, payments: false, expenses: false },
      },
    },
    {
      endpoint: "execute",
      body: {
        provider: "fakturoid",
        files: [file],
        include: { contacts: true, documents: true, payments: false, expenses: false },
        handle: "handle-mobile-1",
      },
    },
  ]);
});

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

const pressWithText = (container: Element, label: string) =>
  Option.getOrUndefined(
    Arr.findFirst(Arr.fromIterable(container.querySelectorAll("pressable")), (el) =>
      Str.includes(label)(el.textContent ?? ""),
    ),
  );

const tapText = async (label: string) => {
  await waitForRender({
    check: () => pressWithText(root.container(), label) !== undefined,
    attempts: 200,
    label,
  });
  const node = pressWithText(root.container(), label);
  await act(() => {
    const onPress = node === undefined ? undefined : reactProp(node, "onPress");
    if (Predicate.isFunction(onPress)) onPress();
  });
};

test("native wizard stops without auto-retry on 503, queries status once, and renders localized Czech guidance", async () => {
  requests.length = 0;
  nextFile = file;
  const mem = makeMemoryStorage();
  onPrepare = () => Response.json({ handle: "handle-503" });
  onExecute = () =>
    Response.json(
      { _tag: "Unavailable", dependency: "database", retryAfterSeconds: 10 },
      { status: 503, headers: { "x-request-id": "req-503-cs" } },
    );
  onStatus = () =>
    Response.json(
      makeStatus({
        state: "stopped",
        action: "support",
        reference: "req-503-cs",
        committed: 1,
        created: 1,
        fulfilled: 1,
        stopped: 1,
        skipped: 0,
        operation: "document.edit",
        reason: "duplicate_number",
      }),
    );

  await root.render(null);
  await root.render(
    <TestProviders locale="cs">
      <KeyValueStorageContext.Provider value={mem.storage}>
        <ApiProvider token={null} origin={server.url.origin}>
          <WorkspaceProvider
            workspace={workspace}
            workspaces={[workspace]}
            reload={() => undefined}
          >
            <ImportWizard />
          </WorkspaceProvider>
        </ApiProvider>
      </KeyValueStorageContext.Provider>
    </TestProviders>,
  );

  const copy = importCopy("cs");
  const outcomeCopy = importOutcomeCopy("cs");
  await tapText("Fakturoid");
  await tapText(copy.addFiles);
  await tapText(copy.continue);
  // First inspect returns lossyResult only when inspectCount===1, so run inspect again after replace or prime requests.
  await waitForRender({
    check: () => {
      const content = root.container().textContent ?? "";
      return Str.includes(copy.useXml)(content) || Str.includes(copy.start)(content);
    },
    attempts: 200,
  });
  if (Str.includes(copy.useXml)(root.container().textContent ?? "")) {
    await tapText(copy.useXml);
    await tapText(copy.continue);
  }
  await tapText(copy.start);

  await waitForRender({
    check: () => Str.includes(outcomeCopy.headlines.stopped)(root.container().textContent ?? ""),
    attempts: 200,
    label: "stopped outcome",
  });
  const text = root.container().textContent ?? "";
  expect(text).toContain("Import zastaven");
  expect(text).toContain("Duplicitní číslo dokladu");
  expect(text).toContain("req-503-cs");
  expect(text).toContain("Neposílejte ani nenahrávejte svůj exportní soubor");
  expect(Arr.filter(requests, (r) => r.endpoint === "execute")).toHaveLength(1);
  expect(Arr.filter(requests, (r) => r.endpoint === "status")).toEqual([
    { endpoint: "status", body: { reference: "handle-503" } },
  ]);
});

test("native wizard recovers persisted handle after restart, supports manual status check and dismiss", async () => {
  requests.length = 0;
  onPrepare = null;
  onExecute = null;
  const mem = makeMemoryStorage();
  const slot = importRecoverySlot(workspace.id);
  const encoded = encodePendingImport({
    handle: "handle-restart-mob",
    provider: "fakturoid",
    include: { contacts: true, documents: true, payments: false, expenses: false },
    phase: "submitted",
    updatedAt: "2026-12-20T12:00:00.000Z",
    delivery: "transport_failure",
  });
  if (Option.isNone(encoded)) throw new Error("Expected encoded pending import");
  mem.data.set(slot, encoded.value);

  let checks = 0;
  onStatus = () => {
    checks += 1;
    return Response.json(
      checks === 1
        ? makeStatus({
            state: "unresolved",
            action: "reconcile",
            reference: "req-mob-unres",
            committed: 1,
            unknown: 1,
            fulfilled: 1,
            inProgress: 1,
            reason: "database",
          })
        : makeStatus({
            state: "completed",
            action: "done",
            reference: "req-mob-unres",
            committed: 2,
            unknown: 0,
            fulfilled: 2,
          }),
    );
  };

  await root.render(null);
  await root.render(
    <TestProviders locale="en">
      <KeyValueStorageContext.Provider value={mem.storage}>
        <ApiProvider token={null} origin={server.url.origin}>
          <WorkspaceProvider
            workspace={workspace}
            workspaces={[workspace]}
            reload={() => undefined}
          >
            <ImportWizard />
          </WorkspaceProvider>
        </ApiProvider>
      </KeyValueStorageContext.Provider>
    </TestProviders>,
  );

  const outcomeCopy = importOutcomeCopy("en");
  await waitForRender({
    check: () => Str.includes(outcomeCopy.recoveredNotice)(root.container().textContent ?? ""),
    attempts: 200,
    label: "recovered notice",
  });
  expect(root.container().textContent).toContain("1 confirmed writes so far, and 1 unconfirmed");
  expect(root.container().textContent).toContain("req-mob-unres");
  expect(mem.data.has(slot)).toBe(true);

  await tapText(outcomeCopy.checkStatus);
  await waitForRender({
    check: () => Str.includes(outcomeCopy.headlines.completed)(root.container().textContent ?? ""),
    attempts: 200,
    label: "completed after status recheck",
  });
  expect(mem.data.has(slot)).toBe(false);

  await tapText(outcomeCopy.dismiss);
  await waitForRender({
    check: () => Str.includes(importCopy("en").choose)(root.container().textContent ?? ""),
    attempts: 200,
    label: "returned to choose",
  });
});

test("ImportWizard keeps ImportLossyDialog mounted through its exit animation when leaving lossy step", async () => {
  requests.length = 0;
  onPrepare = null;
  onExecute = null;
  onStatus = null;
  nextFile = summary;
  const mem = makeMemoryStorage();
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
    await root.render(null);
    await root.render(
      <TestProviders locale="en">
        <KeyValueStorageContext.Provider value={mem.storage}>
          <ApiProvider token={null} origin={server.url.origin}>
            <WorkspaceProvider
              workspace={workspace}
              workspaces={[workspace]}
              reload={() => undefined}
            >
              <ImportWizard />
            </WorkspaceProvider>
          </ApiProvider>
        </KeyValueStorageContext.Provider>
      </TestProviders>,
    );

    const copy = importCopy("en");
    await tapText("Fakturoid");
    await tapText(copy.addFiles);
    await tapText(copy.continue);
    await waitForRender({
      check: () => root.container().querySelector("modal") !== null,
      attempts: 200,
      label: "lossy modal open",
    });
    await act(() => {
      pendingFinish?.({ finished: true });
    });

    toValues.length = 0;
    await tapText(copy.back);

    // Modal stays mounted and animates exit before unmounting.
    expect(toValues).toEqual([0, 0]);
    const modal = root.container().querySelector("modal");
    expect(modal).not.toBeNull();
    expect(modal === null ? undefined : reactProp(modal, "visible")).toBe(true);

    await act(() => {
      pendingFinish?.({ finished: true });
    });
    expect(root.container().querySelector("modal")).toBeNull();
  } finally {
    timingSpy.mockRestore();
    parallelSpy.mockRestore();
  }
});
