import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
  type Role,
  WorkspaceId,
  WorkspaceSettingsPatch,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act } from "react";
import { ApiProvider } from "../../runtime/api-provider-view";
import { makeAuthFetch } from "../../session/auth-http";
import { SessionContext } from "../../session/session-context";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { eventually } from "../../testing/eventually";
import { lookupResponse } from "../../testing/lookups";
import { TestProviders } from "../../testing/providers";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { uiShim } from "../documents/test-ui-shim";
import { useWorkspaceSettingsAutosave } from "./workspace-settings-save";

const realUi = { ...(await import("../../ui")) };
const { DocumentDefaultsSection } = await import("./document-defaults-section");
const { IssuingEntitySection } = await import("./issuing-entity-section");
const { RemindersSection } = await import("./reminders-section");

const WORKSPACE_ID = WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ab");
const TRAILING_SLASH = /\/$/;

const decodeSettingsPatch = Schema.decodeUnknownOption(
  Schema.Struct({
    defaults: Schema.optional(Schema.JsonObject),
    reminderPolicy: Schema.optional(Schema.JsonObject),
  }),
);

const makeWorkspaceSummary = (overrides: Partial<WorkspaceSummary> = {}): WorkspaceSummary => ({
  id: WORKSPACE_ID,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
  ...overrides,
});

const baseDefaults = {
  currency: "CZK",
  language: "cs",
  dueDays: 14,
  paymentMethod: "bank_transfer",
  defaultNote: null,
  paymentRounding: "none",
  paymentTaxDocumentAutoSend: true,
  preferredSeriesByKind: {},
};

const baseReminderPolicy = { enabled: true, proformas: false, offsetsDays: [3, 10, 30] };

function makeWorkspaceView(
  revision: number,
  overrides: {
    readonly defaults?: typeof baseDefaults;
    readonly reminderPolicy?: typeof baseReminderPolicy;
  } = {},
) {
  return {
    id: WORKSPACE_ID,
    slug: "acme",
    name: "Acme s.r.o.",
    closed: false,
    revision,
    issuingEntity: {
      name: "Acme s.r.o.",
      ico: "27082440",
      dic: "CZ27082440",
      address: { street: "Old 1", city: "Praha", postalCode: "11000", country: "CZ" },
      legalForm: "s.r.o.",
      registerEntry: "C 12345",
      email: "info@acme.cz",
      phone: null,
      web: null,
    },
    taxRegime: "vat_payer",
    taxRegimeHistory: [{ regime: "vat_payer", effectiveFrom: "2026-01-01" }],
    defaults: overrides.defaults ?? baseDefaults,
    reminderPolicy: overrides.reminderPolicy ?? baseReminderPolicy,
    bankAccounts: [],
    branding: {
      pdfTemplate: "classic",
      accentColor: "#1F5FAF",
      footerText: null,
      theme: null,
      logo: null,
      stamp: null,
    },
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function findInputByValue(container: HTMLElement, value: string): HTMLInputElement {
  const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
  const input = Option.getOrNull(Arr.findFirst(inputs, (node) => node.value === value));
  if (input === null) {
    throw new Error(`Input not found for value: ${value}`);
  }
  return input;
}

function findInputByLabel(container: HTMLElement, label: string): HTMLInputElement {
  const spans = Array.from(container.querySelectorAll("span"));
  const labelSpan = Option.getOrNull(Arr.findFirst(spans, (span) => span.textContent === label));
  const input = labelSpan?.parentElement?.querySelector<HTMLInputElement>("input") ?? null;
  if (input === null) {
    throw new Error(`Input not found for label: ${label}`);
  }
  return input;
}

function findButtonByText(container: HTMLElement, label: string): HTMLButtonElement {
  const buttons = Array.from(container.querySelectorAll("button"));
  const button = Option.getOrNull(Arr.findFirst(buttons, (node) => node.textContent === label));
  if (button === null) {
    throw new Error(`Button not found: ${label}`);
  }
  return button;
}

// biome-ignore lint/style/useComponentExportOnlyModules: test harness component
function Probe({
  publish,
  revision,
}: {
  readonly publish: () => void;
  readonly revision: { current: number };
}) {
  const autosave = useWorkspaceSettingsAutosave({
    workspaceId: WORKSPACE_ID,
    editable: true,
    getRevision: () => revision.current,
    makePatch: () => WorkspaceSettingsPatch.make({ reminderPolicy: baseReminderPolicy }),
    onAcknowledged: (value) => {
      revision.current = value.revision;
    },
    onSaved: publish,
    setErrorState: publish,
  });
  return (
    <button
      type="button"
      onClick={() => {
        autosave.commitNow();
        autosave.markDirty();
      }}
    >
      {WORKSPACE_ID}
    </button>
  );
}

describe("Workspace settings autosave sections", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  let origin: string;
  let currentWorkspace = makeWorkspaceView(3);
  let settingsPatches: Array<{ readonly ifMatch: string | null; readonly body: unknown }> = [];
  let patchResponse: Promise<void> | undefined;
  let nextPatchStatus: number | null = null;

  beforeAll(() => {
    mock.module("../../ui", () => uiShim);
    server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        const path = Str.replace(TRAILING_SLASH, "")(url.pathname);
        if (path === "/api/v1/workspaces" && req.method === "GET") {
          return Response.json([makeWorkspaceSummary()]);
        }
        if (path === `/api/v1/workspaces/${WORKSPACE_ID}/lookups` && req.method === "GET") {
          return lookupResponse({ workspace: currentWorkspace });
        }
        if (path === `/api/v1/workspaces/${WORKSPACE_ID}/settings` && req.method === "PATCH") {
          const ifMatch = req.headers.get("if-match");
          const body = Option.getOrNull(decodeSettingsPatch(await req.json()));
          settingsPatches.push({ ifMatch, body });
          await patchResponse;
          if (nextPatchStatus !== null) {
            const status = nextPatchStatus;
            nextPatchStatus = null;
            return Response.json(
              {
                _tag: "PreconditionFailed",
                currentRevision: currentWorkspace.revision + 1,
              },
              { status },
            );
          }
          const nextDefaults =
            body?.defaults !== undefined
              ? { ...currentWorkspace.defaults, ...body.defaults }
              : currentWorkspace.defaults;
          const nextReminderPolicy =
            body?.reminderPolicy !== undefined
              ? { ...currentWorkspace.reminderPolicy, ...body.reminderPolicy }
              : currentWorkspace.reminderPolicy;
          currentWorkspace = makeWorkspaceView(currentWorkspace.revision + 1, {
            defaults: nextDefaults,
            reminderPolicy: nextReminderPolicy,
          });
          return Response.json(currentWorkspace);
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    origin = `http://127.0.0.1:${server.port}`;
  });

  afterAll(() => {
    server.stop(true);
    mock.module("../../ui", () => realUi);
  });

  const renderInWorkspace = (node: React.ReactElement, role: Role = "owner") =>
    root.render(
      <TestProviders locale="en">
        <ApiProvider token={null} origin={origin}>
          <WorkspaceProvider
            workspace={makeWorkspaceSummary({ role })}
            workspaces={[makeWorkspaceSummary({ role })]}
            reload={() => undefined}
          >
            {node}
          </WorkspaceProvider>
        </ApiProvider>
      </TestProviders>,
    );

  test("detached workspace settings advance revisions without publishing editor feedback", async () => {
    currentWorkspace = makeWorkspaceView(3);
    settingsPatches = [];
    const revision = { current: 3 };
    const publish = mock(() => undefined);
    const held = Promise.withResolvers<void>();
    patchResponse = held.promise;
    try {
      await renderInWorkspace(<Probe revision={revision} publish={publish} />);
      await act(() => {
        findButtonByText(root.container(), WORKSPACE_ID).click();
      });
      await waitForRender({ check: () => settingsPatches.length === 1, attempts: 200 });
      await renderInWorkspace(<div />);
      publish.mockClear();
    } finally {
      patchResponse = undefined;
      held.resolve();
    }
    await waitForRender({ check: () => revision.current === 5, attempts: 200 });
    expect(Arr.map(settingsPatches, (patch) => patch.ifMatch)).toEqual(['"3"', '"4"']);
    expect(publish).not.toHaveBeenCalled();
  });

  test("signed-in settings can save another edit after a 412 and Reload", async () => {
    currentWorkspace = makeWorkspaceView(3);
    settingsPatches = [];
    nextPatchStatus = 412;
    const session = {
      state: {
        status: "signed-in",
        user: {
          id: Bun.randomUUIDv7(),
          name: "Test",
          email: "t@example.test",
          emailVerified: true,
        },
        token: null,
      } as const,
      origin,
      auth: makeAuthFetch(origin, () => null),
      signedIn: () => Promise.resolve(true),
      refresh: () => Promise.resolve(),
      clear: () => Promise.resolve(),
    };
    const ws = makeWorkspaceSummary();
    await root.render(
      <TestProviders locale="en">
        <SessionContext.Provider value={session}>
          <ApiProvider token="fixture" origin={origin}>
            <WorkspaceProvider workspace={ws} workspaces={[ws]} reload={() => undefined}>
              <DocumentDefaultsSection />
            </WorkspaceProvider>
          </ApiProvider>
        </SessionContext.Provider>
      </TestProviders>,
    );
    const text = () => root.container().textContent ?? "";
    const click = (label: string) =>
      act(() => {
        findButtonByText(root.container(), label).click();
      });
    await Effect.runPromise(eventually(() => Str.includes("Whole units")(text()), text));
    await click("Whole units");
    await Effect.runPromise(eventually(() => Str.includes("Reload")(text()), text));
    currentWorkspace = makeWorkspaceView(4);
    await click("Reload");
    await Effect.runPromise(
      eventually(
        () => Str.includes("Whole units")(text()) && !Str.includes("Reload")(text()),
        text,
      ),
    );
    await click("Cash");
    await waitForRender({
      check: () => settingsPatches.length === 2,
      attempts: 200,
      label: "second signed-in settings edit",
    });
    expect(Arr.map(settingsPatches, (patch) => patch.ifMatch)).toEqual(['"3"', '"4"']);
    expect(text()).not.toContain("You are offline");
  });

  test("DocumentDefaultsSection hydrates, validates due days, autosaves discrete and text edits, and reloads on 412", async () => {
    currentWorkspace = makeWorkspaceView(3);
    settingsPatches = [];
    nextPatchStatus = null;

    await renderInWorkspace(<DocumentDefaultsSection key="doc-defaults" />);
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Document defaults")(text()), text));

    // Discrete choice change triggers autosave with If-Match: "3".
    await act(() => {
      findButtonByText(root.container(), "Whole units").click();
    });
    await waitForRender({
      check: () => settingsPatches.length === 1,
      attempts: 200,
      label: "first settings patch",
    });
    expect(settingsPatches[0]?.ifMatch).toBe('"3"');

    // Invalid due days shows validation error and does not save.
    const dueDaysInput = findInputByValue(root.container(), "14");
    await act(() => {
      setInputValue(dueDaysInput, "999");
    });
    expect(text()).toContain("Enter a number of days (0–365).");

    // Valid due days + note edit; force 412 on next patch to test error + reload recovery.
    nextPatchStatus = 412;
    await act(() => {
      setInputValue(dueDaysInput, "30");
    });
    await act(() => {
      findButtonByText(root.container(), "Cash").click();
    });
    await waitForRender({
      check: () => settingsPatches.length === 2,
      attempts: 200,
      label: "second settings patch (412)",
    });
    await Effect.runPromise(eventually(() => Str.includes("Reload")(text()), text));

    // Clicking Reload resets hydration and reloads from server.
    await act(() => {
      findButtonByText(root.container(), "Reload").click();
    });
    await Effect.runPromise(eventually(() => !Str.includes("Stale revision")(text()), text));
  });

  test("RemindersSection hydrates, toggles switches, adds and removes offsets, and reloads on 412", async () => {
    currentWorkspace = makeWorkspaceView(3);
    settingsPatches = [];
    nextPatchStatus = null;

    await renderInWorkspace(<RemindersSection key="reminders" />);
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Payment reminders")(text()), text));

    // Toggle proformas switch.
    const checkboxes = root
      .container()
      .querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const enabledBox = checkboxes[0];
    const proformasBox = checkboxes[1];
    expect(enabledBox).toBeDefined();
    expect(proformasBox).toBeDefined();
    await act(() => {
      proformasBox?.click();
    });
    await waitForRender({
      check: () => settingsPatches.length === 1,
      attempts: 200,
      label: "proformas toggle patch",
    });
    expect(settingsPatches[0]?.ifMatch).toBe('"3"');

    // Add a new offset (14 days) and verify it appears and saves.
    const offsetInput = findInputByLabel(root.container(), "Add day");
    await act(() => {
      setInputValue(offsetInput, "14");
    });
    await act(() => {
      root
        .container()
        .querySelector<HTMLButtonElement>('[data-testid="reminder-add-offset"]')
        ?.click();
    });
    await waitForRender({
      check: () => settingsPatches.length === 2,
      attempts: 200,
      label: "add offset patch",
    });

    // Remove an offset chip.
    await act(() => {
      const chip = Option.getOrNull(
        Arr.findFirst(Array.from(root.container().querySelectorAll("button")), (btn) =>
          Str.includes("14")(btn.textContent),
        ),
      );
      chip?.click();
    });
    await waitForRender({
      check: () => settingsPatches.length === 3,
      attempts: 200,
      label: "remove offset patch",
    });

    // Toggle enabled switch off with 412 to exercise reload recovery.
    nextPatchStatus = 412;
    await act(() => {
      enabledBox?.click();
    });
    await waitForRender({
      check: () => settingsPatches.length === 4,
      attempts: 200,
      label: "enabled toggle 412 patch",
    });
    await Effect.runPromise(eventually(() => Str.includes("Reload")(text()), text));
    await act(() => {
      findButtonByText(root.container(), "Reload").click();
    });
    await Effect.runPromise(eventually(() => !Str.includes("Stale revision")(text()), text));
  });

  test("IssuingEntitySection updates draft fields and address inputs", async () => {
    currentWorkspace = makeWorkspaceView(3);
    await renderInWorkspace(<IssuingEntitySection key="issuing-entity-draft" />);
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Refresh from ARES")(text()), text));

    const nameInput = findInputByValue(root.container(), "Acme s.r.o.");
    const streetInput = findInputByValue(root.container(), "Old 1");
    await act(() => {
      setInputValue(nameInput, "Acme Renamed s.r.o.");
      setInputValue(streetInput, "Main 42");
    });
    expect(nameInput.value).toBe("Acme Renamed s.r.o.");
    expect(streetInput.value).toBe("Main 42");
  });
});
