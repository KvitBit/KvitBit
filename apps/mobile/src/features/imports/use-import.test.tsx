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
import * as Rec from "effect/Record";
import * as Str from "effect/String";
import { act, type ReactNode } from "react";
import { Animated } from "react-native";
import {
  type KeyValueStorage,
  KeyValueStorageContext,
  makeKeyValueStorage,
} from "../../platform/key-value-storage";
import { ApiProvider } from "../../runtime/api-provider-view";
import { makeAuthFetch } from "../../session/auth-http";
import { type Session, SessionContext } from "../../session/session-context";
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
let onInspect: (() => Response) | null = null;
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
        if (onInspect !== null) return onInspect();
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

const USER_A = "user-mobile-a";
const USER_B = "user-mobile-b";

const makeSession = (userId: string): Session => ({
  state: {
    status: "signed-in",
    user: { id: userId, email: `${userId}@acme.test`, name: userId, emailVerified: true },
    token: null,
  },
  origin: server.url.origin,
  auth: makeAuthFetch(server.url.origin, () => null),
  signedIn: () => Promise.resolve(true),
  refresh: () => Promise.resolve(),
  clear: () => Promise.resolve(),
});

// biome-ignore lint/style/useComponentExportOnlyModules: Test fixture wrapper.
function MobileImportHost({
  children,
  storage,
  locale = "en",
  userId = USER_A,
  activeWorkspace = workspace,
}: {
  readonly children: ReactNode;
  readonly storage: KeyValueStorage;
  readonly locale?: "en" | "cs";
  readonly userId?: string;
  readonly activeWorkspace?: WorkspaceSummary;
}) {
  return (
    <TestProviders locale={locale}>
      <SessionContext.Provider value={makeSession(userId)}>
        <KeyValueStorageContext.Provider value={storage}>
          <ApiProvider token={null} origin={server.url.origin}>
            <WorkspaceProvider
              workspace={activeWorkspace}
              workspaces={[activeWorkspace]}
              reload={() => undefined}
            >
              {children}
            </WorkspaceProvider>
          </ApiProvider>
        </KeyValueStorageContext.Provider>
      </SessionContext.Provider>
    </TestProviders>
  );
}

test("native wizard prepares and persists handle before execute, then clears storage on completion", async () => {
  requests.length = 0;
  onPrepare = null;
  onStatus = null;
  nextFile = summary;
  const mem = makeMemoryStorage();
  const slot = importRecoverySlot({ userId: USER_A, workspaceId: workspace.id });
  if (slot === null) throw new Error("Expected scoped recovery slot");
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
    <MobileImportHost storage={mem.storage}>
      <WizardControls />
    </MobileImportHost>,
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
    <MobileImportHost locale="cs" storage={mem.storage}>
      <ImportWizard />
    </MobileImportHost>,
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
  const slot = importRecoverySlot({ userId: USER_A, workspaceId: workspace.id });
  if (slot === null) throw new Error("Expected scoped recovery slot");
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
    <MobileImportHost storage={mem.storage}>
      <ImportWizard />
    </MobileImportHost>,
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
      <MobileImportHost storage={mem.storage}>
        <ImportWizard />
      </MobileImportHost>,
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

test("scopes mobile pending recovery by authenticated user and workspace across switches", async () => {
  requests.length = 0;
  onInspect = null;
  onPrepare = null;
  onExecute = null;
  onStatus = () =>
    Response.json(
      makeStatus({
        state: "stopped",
        action: "support",
        reference: "req-user-a-only",
        attemptId: "att-user-a-1",
        committed: 1,
        stopped: 1,
      }),
    );

  const mem = makeMemoryStorage();
  const slotA = importRecoverySlot({ userId: USER_A, workspaceId: workspace.id });
  if (slotA === null) throw new Error("Expected slot for USER_A");
  const encoded = encodePendingImport({
    handle: "handle-user-a-mob",
    provider: "fakturoid",
    include: { contacts: true, documents: true, payments: false, expenses: false },
    phase: "submitted",
    updatedAt: "2026-12-20T12:00:00.000Z",
    reference: "req-user-a-only",
  });
  if (Option.isNone(encoded)) throw new Error("Expected encoded pending record");
  mem.data.set(slotA, encoded.value);

  // User B in the same workspace must not read or display User A's pending import.
  await root.render(null);
  await root.render(
    <MobileImportHost storage={mem.storage} userId={USER_B}>
      <ImportWizard />
    </MobileImportHost>,
  );
  await waitForRender({
    check: () => Str.includes(importCopy("en").choose)(root.container().textContent ?? ""),
    attempts: 200,
    label: "user B sees choose",
  });
  expect(root.container().textContent).not.toContain("req-user-a-only");
  expect(Arr.filter(requests, (r) => r.endpoint === "status")).toHaveLength(0);

  // Switching to User A restores User A's own scoped record.
  await root.render(
    <MobileImportHost storage={mem.storage} userId={USER_A}>
      <ImportWizard />
    </MobileImportHost>,
  );
  await waitForRender({
    check: () => Str.includes("req-user-a-only")(root.container().textContent ?? ""),
    attempts: 200,
    label: "user A recovers own record",
  });

  // Switching back to User B clears User A's outcome from screen immediately.
  await root.render(
    <MobileImportHost storage={mem.storage} userId={USER_B}>
      <ImportWizard />
    </MobileImportHost>,
  );
  await waitForRender({
    check: () => Str.includes(importCopy("en").choose)(root.container().textContent ?? ""),
    attempts: 200,
    label: "user B cleared after switch",
  });
  expect(root.container().textContent).not.toContain("req-user-a-only");
});

test("clears storage and suppresses cached outcome, references, and warnings when mobile access is revoked", async () => {
  requests.length = 0;
  onInspect = null;
  onPrepare = null;
  onExecute = null;

  const mem = makeMemoryStorage();
  const slot = importRecoverySlot({ userId: USER_A, workspaceId: workspace.id });
  if (slot === null) throw new Error("Expected scoped slot");
  const encoded = encodePendingImport({
    handle: "handle-mob-revoked",
    provider: "fakturoid",
    include: { contacts: true, documents: true, payments: false, expenses: false },
    phase: "submitted",
    updatedAt: "2026-12-20T12:00:00.000Z",
    reference: "req-mob-cached-secret",
    status: makeStatus({
      state: "stopped",
      action: "support",
      reference: "req-mob-cached-secret",
      attemptId: "att-mob-cached-secret",
      committed: 3,
    }),
  });
  if (Option.isNone(encoded)) throw new Error("Expected encoded pending record");
  mem.data.set(slot, encoded.value);

  // Case 1: 403 Forbidden during restart recovery.
  onStatus = () =>
    Response.json(
      { _tag: "Forbidden", action: "document.edit" },
      { status: 403, headers: { "x-request-id": "req-mob-403" } },
    );

  const outcomeCopy = importOutcomeCopy("en");
  await root.render(null);
  await root.render(
    <MobileImportHost storage={mem.storage}>
      <ImportWizard />
    </MobileImportHost>,
  );
  await waitForRender({
    check: () =>
      Str.includes(outcomeCopy.lookupErrors.forbidden)(root.container().textContent ?? ""),
    attempts: 200,
    label: "revoked restart banner",
  });
  const deniedText = root.container().textContent ?? "";
  expect(mem.data.has(slot)).toBe(false);
  expect(deniedText).not.toContain("req-mob-cached-secret");
  expect(deniedText).not.toContain("att-mob-cached-secret");
  expect(deniedText).not.toContain("handle-mob-revoked");
  expect(deniedText).not.toContain("req-mob-403");
  expect(deniedText).not.toContain(outcomeCopy.checkStatus);
  expect(deniedText).not.toContain(outcomeCopy.copyReference);
  expect(deniedText).not.toContain(importCopy("en").share);

  // Case 2: Authorized first with warnings, then 401 Unauthorized on manual Check status.
  mem.data.set(slot, encoded.value);
  let statusCalls = 0;
  onStatus = () => {
    statusCalls += 1;
    if (statusCalls === 1) {
      return Response.json(
        makeStatus({
          state: "stopped",
          action: "review",
          reference: "req-mob-before-revoke",
          attemptId: "att-mob-live",
          committed: 2,
          stopped: 1,
          warnings: [
            {
              entity: "document",
              externalId: "doc-1",
              documentNumber: "FV-100",
              code: "document.unsupported_type",
              message: "Unsupported",
            },
          ],
        }),
      );
    }
    return Response.json({ _tag: "Unauthorized", reason: "expired" }, { status: 401 });
  };

  await root.render(null);
  await root.render(
    <MobileImportHost storage={mem.storage}>
      <ImportWizard />
    </MobileImportHost>,
  );
  await waitForRender({
    check: () => Str.includes("req-mob-before-revoke")(root.container().textContent ?? ""),
    attempts: 200,
    label: "authorized before revoke",
  });
  expect(root.container().textContent).toContain(importCopy("en").share);

  await tapText(outcomeCopy.checkStatus);
  await waitForRender({
    check: () =>
      Str.includes(outcomeCopy.lookupErrors.forbidden)(root.container().textContent ?? ""),
    attempts: 200,
    label: "revoked on manual recheck",
  });
  const afterText = root.container().textContent ?? "";
  expect(mem.data.has(slot)).toBe(false);
  expect(afterText).not.toContain("req-mob-before-revoke");
  expect(afterText).not.toContain("att-mob-live");
  expect(afterText).not.toContain(importCopy("en").share);
  expect(afterText).not.toContain(outcomeCopy.checkStatus);
});

test("blocks mobile execute before admission when local storage fails to persist recovery handle", async () => {
  requests.length = 0;
  nextFile = file;
  onInspect = () => Response.json(inspectResult);
  onPrepare = () => Response.json({ handle: "handle-mob-unpersisted" });
  onExecute = () => Response.json({ ok: true });
  onStatus = null;

  const failingStorage = makeKeyValueStorage({
    getItem: () => Promise.resolve(null),
    setItem: () => Promise.reject(new Error("Disk full")),
    removeItem: () => Promise.resolve(),
  });

  await root.render(null);
  await root.render(
    <MobileImportHost storage={failingStorage}>
      <ImportWizard />
    </MobileImportHost>,
  );

  const copy = importCopy("en");
  const outcomeCopy = importOutcomeCopy("en");
  await tapText("Fakturoid");
  await tapText(copy.addFiles);
  await tapText(copy.continue);
  await tapText(copy.start);

  const storageReason = Option.getOrThrow(Rec.get(outcomeCopy.reasons, "local_storage"));
  await waitForRender({
    check: () => Str.includes(storageReason)(root.container().textContent ?? ""),
    attempts: 200,
    label: "local storage pre-admission error",
  });
  const text = root.container().textContent ?? "";
  expect(text).toContain(outcomeCopy.headlines.not_started);
  expect(text).toContain(outcomeCopy.preAdmissionSafe);
  expect(text).not.toContain("handle-mob-unpersisted");
  expect(text).not.toContain(outcomeCopy.copyReference);
  expect(Arr.filter(requests, (r) => r.endpoint === "prepare")).toHaveLength(1);
  expect(Arr.filter(requests, (r) => r.endpoint === "execute")).toHaveLength(0);
});

test("keeps lookup handle private when no support reference exists and still allows status checks on mobile", async () => {
  requests.length = 0;
  nextFile = file;
  const mem = makeMemoryStorage();
  onInspect = () => Response.json(inspectResult);
  onPrepare = () => Response.json({ handle: "mob-private-handle-only" });
  onExecute = () => Response.json({ _tag: "Unavailable", dependency: "database" }, { status: 503 });
  let statusCalls = 0;
  onStatus = () => {
    statusCalls += 1;
    if (statusCalls === 1) {
      return Response.json({ _tag: "Unavailable", dependency: "database" }, { status: 503 });
    }
    return Response.json(
      makeStatus({
        state: "completed",
        action: "done",
        reference: "req-mob-resolved-after-check",
        attemptId: "att-mob-resolved",
      }),
    );
  };

  await root.render(null);
  await root.render(
    <MobileImportHost storage={mem.storage}>
      <ImportWizard />
    </MobileImportHost>,
  );

  const copy = importCopy("en");
  const outcomeCopy = importOutcomeCopy("en");
  await tapText("Fakturoid");
  await tapText(copy.addFiles);
  await tapText(copy.continue);
  await tapText(copy.start);

  await waitForRender({
    check: () => Str.includes(outcomeCopy.checkStatus)(root.container().textContent ?? ""),
    attempts: 200,
    label: "check status shown without reference",
  });
  const unconfirmedText = root.container().textContent ?? "";
  expect(unconfirmedText).not.toContain("mob-private-handle-only");
  expect(unconfirmedText).not.toContain(outcomeCopy.copyReference);

  await tapText(outcomeCopy.checkStatus);
  await waitForRender({
    check: () => Str.includes("req-mob-resolved-after-check")(root.container().textContent ?? ""),
    attempts: 200,
    label: "reference appears after authorized check",
  });
  expect(root.container().textContent).not.toContain("mob-private-handle-only");
  expect(Arr.filter(requests, (r) => r.endpoint === "status")).toEqual([
    { endpoint: "status", body: { reference: "mob-private-handle-only" } },
    { endpoint: "status", body: { reference: "mob-private-handle-only" } },
  ]);
});

test("restores authorized warnings after restart without caching private reports, and wires explicit correction predecessor", async () => {
  requests.length = 0;
  nextFile = file;
  const mem = makeMemoryStorage();
  const slot = importRecoverySlot({ userId: USER_A, workspaceId: workspace.id });
  if (slot === null) throw new Error("Expected scoped slot");
  const encoded = encodePendingImport({
    handle: "handle-mob-corr-prior",
    provider: "fakturoid",
    include: { contacts: true, documents: true, payments: false, expenses: false },
    phase: "submitted",
    updatedAt: "2026-12-20T12:00:00.000Z",
  });
  if (Option.isNone(encoded)) throw new Error("Expected encoded pending record");
  mem.data.set(slot, encoded.value);

  onInspect = () => Response.json(inspectResult);
  onPrepare = () => Response.json({ handle: "handle-mob-corr-next" });
  onExecute = () =>
    Response.json({
      outcome: makeStatus({
        state: "completed",
        action: "done",
        reference: "req-mob-corr-done",
        attemptId: "att-mob-corr-2",
        predecessor: "att-mob-stop-prior",
      }),
      provider: "fakturoid",
      contactsImported: 1,
      documentsImported: 1,
      paymentsImported: 0,
      expensesImported: 0,
      warnings: [],
    });
  onStatus = () =>
    Response.json(
      makeStatus({
        state: "stopped",
        action: "review",
        reference: "req-mob-stop-prior",
        attemptId: "att-mob-stop-prior",
        committed: 1,
        stopped: 1,
        fulfilled: 1,
        reason: "duplicate_number",
        warnings: [
          {
            entity: "document",
            externalId: "inv-mob-secret",
            documentNumber: "FV-MOB-PRIVATE",
            contactName: "Secret Mobile Client",
            code: "document.unsupported_type",
            message: "Unsupported",
          },
        ],
      }),
    );

  const copy = importCopy("en");
  const outcomeCopy = importOutcomeCopy("en");
  await root.render(null);
  await root.render(
    <MobileImportHost storage={mem.storage}>
      <ImportWizard />
    </MobileImportHost>,
  );

  await waitForRender({
    check: () => Str.includes(outcomeCopy.startCorrection)(root.container().textContent ?? ""),
    attempts: 200,
    label: "recovered stopped outcome with correction action",
  });
  // Private warnings are restored in UI from authorized status but never cached in storage.
  expect(root.container().textContent).toContain(copy.share);
  const persistedRaw = mem.data.get(slot) ?? "";
  expect(persistedRaw).not.toBe("");
  expect(persistedRaw).not.toContain("warnings");
  expect(persistedRaw).not.toContain("FV-MOB-PRIVATE");
  expect(persistedRaw).not.toContain("Secret Mobile Client");

  // Explicitly start correction after reviewing the outcome.
  await tapText(outcomeCopy.startCorrection);
  await tapText(copy.addFiles);
  await tapText(copy.continue);
  await waitForRender({
    check: () => Str.includes(outcomeCopy.correctionNotice)(root.container().textContent ?? ""),
    attempts: 200,
    label: "correction notice on preview",
  });
  await tapText(copy.start);
  await waitForRender({
    check: () => Str.includes("req-mob-corr-done")(root.container().textContent ?? ""),
    attempts: 200,
    label: "correction completed",
  });

  expect(Arr.filter(requests, (r) => r.endpoint === "prepare")).toEqual([
    {
      endpoint: "prepare",
      body: {
        provider: "fakturoid",
        files: [file],
        include: { contacts: true, documents: true, payments: true, expenses: false },
        predecessor: "att-mob-stop-prior",
      },
    },
  ]);
  expect(Arr.filter(requests, (r) => r.endpoint === "execute")).toEqual([
    {
      endpoint: "execute",
      body: {
        provider: "fakturoid",
        files: [file],
        include: { contacts: true, documents: true, payments: true, expenses: false },
        predecessor: "att-mob-stop-prior",
        handle: "handle-mob-corr-next",
      },
    },
  ]);
});
