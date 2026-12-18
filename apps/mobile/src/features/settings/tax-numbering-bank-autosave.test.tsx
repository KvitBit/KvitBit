import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
  type Role,
  WorkspaceId,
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
import { SessionProvider } from "../../session/session-provider";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { eventually } from "../../testing/eventually";
import { lookupResponse } from "../../testing/lookups";
import { TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { uiShim } from "../documents/test-ui-shim";

const realUi = { ...(await import("../../ui")) };
const { TaxRegimeSection } = await import("./tax-regime-section");
const { NumberingSection } = await import("./numbering-section");
const { BankAccountsSection } = await import("./bank-accounts-section");

const WORKSPACE_ID = WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ab");
const SERIES_ID = "0193a1a2-b3c4-7d5e-8f90-1234567890c1";
const ACCOUNT_ID = "0193a1a2-b3c4-7d5e-8f90-1234567890d1";
const ACCOUNT_B_ID = "0193a1a2-b3c4-7d5e-8f90-1234567890d2";
const ACCOUNT_EUR_ID = "0193a1a2-b3c4-7d5e-8f90-1234567890d3";
const TRAILING_SLASH = /\/$/;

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

function makeWorkspaceView(revision: number, taxRegime = "vat_payer") {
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
    taxRegime,
    taxRegimeHistory: [{ regime: taxRegime, effectiveFrom: "2026-01-01" }],
    defaults: {
      currency: "CZK",
      language: "cs",
      dueDays: 14,
      paymentMethod: "bank_transfer",
      defaultNote: null,
      paymentRounding: "none",
      paymentTaxDocumentAutoSend: true,
      preferredSeriesByKind: {},
    },
    reminderPolicy: { enabled: true, proformas: false, offsetsDays: [3, 10, 30] },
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

const decodeTaxPatch = Schema.decodeUnknownOption(
  Schema.Struct({
    taxRegime: Schema.optional(Schema.Struct({ regime: Schema.String })),
  }),
);

const SeriesOverrides = Schema.Struct({
  kind: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  pattern: Schema.optional(Schema.String),
  isDefault: Schema.optional(Schema.Boolean),
});
const decodeSeriesOverrides = Schema.decodeUnknownOption(SeriesOverrides);

const BankAccountOverrides = Schema.Struct({
  name: Schema.optional(Schema.String.pipe(Schema.NullOr)),
  iban: Schema.optional(Schema.String),
  bic: Schema.optional(Schema.String.pipe(Schema.NullOr)),
  currency: Schema.optional(Schema.String),
  isDefault: Schema.optional(Schema.Boolean),
});
const decodeBankAccountOverrides = Schema.decodeUnknownOption(BankAccountOverrides);

function makeSeries(overrides: typeof SeriesOverrides.Type = {}) {
  return {
    id: SERIES_ID,
    kind: "invoice",
    name: "Main Invoices",
    pattern: "YYYY-NNNN",
    periodKey: "2026",
    nextCounter: 1,
    nextNumber: "2026-0001",
    isDefault: true,
    ...overrides,
  };
}

function makeBankAccount(
  revision: number,
  overrides: typeof BankAccountOverrides.Type & { readonly id?: string } = {},
): {
  readonly id: string;
  readonly revision: number;
  readonly name: string | null;
  readonly iban: string;
  readonly bic: string | null;
  readonly currency: string;
  readonly isDefault: boolean;
} {
  return {
    id: overrides.id ?? ACCOUNT_ID,
    revision,
    name: overrides.name !== undefined ? overrides.name : "Main CZK",
    iban: overrides.iban ?? "CZ6508000000192000145399",
    bic: overrides.bic !== undefined ? overrides.bic : "GIBACZPX",
    currency: overrides.currency ?? "CZK",
    isDefault: overrides.isDefault ?? false,
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function blurInput(input: HTMLInputElement) {
  input.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
}

function hasInputWithValue(container: HTMLElement, value: string): boolean {
  const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
  return Option.isSome(Arr.findFirst(inputs, (node) => node.value === value));
}

function findInputByValue(container: HTMLElement, value: string): HTMLInputElement {
  const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
  const input = Option.getOrNull(Arr.findFirst(inputs, (node) => node.value === value));
  if (input === null) throw new Error(`Input not found for value: ${value}`);
  return input;
}

function findInputByPlaceholder(container: HTMLElement, placeholder: string): HTMLInputElement {
  const inputs = Array.from(container.querySelectorAll<HTMLInputElement>("input"));
  const input = Option.getOrNull(Arr.findFirst(inputs, (node) => node.placeholder === placeholder));
  if (input === null) throw new Error(`Input not found for placeholder: ${placeholder}`);
  return input;
}

function findButtonByText(container: HTMLElement, label: string): HTMLButtonElement {
  const buttons = Array.from(container.querySelectorAll("button"));
  const button = Option.getOrNull(Arr.findFirst(buttons, (node) => node.textContent === label));
  if (button === null) throw new Error(`Button not found: ${label}`);
  return button;
}

function hasButtonWithText(container: HTMLElement, label: string): boolean {
  const buttons = Array.from(container.querySelectorAll("button"));
  return Arr.some(buttons, (node) => node.textContent === label);
}

describe("Tax regime, Numbering series, and Bank accounts autosave", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  let origin: string;

  let currentWorkspace = makeWorkspaceView(3, "vat_payer");
  let taxPatches: Array<{ readonly ifMatch: string | null; readonly body: unknown }> = [];
  let nextTaxStatus: number | null = null;

  let currentSeries = [makeSeries()];
  let seriesUpdates: Array<{ readonly id: string; readonly body: unknown }> = [];
  let nextSeriesStatus: number | null = null;

  let currentAccounts = [makeBankAccount(2)];
  let accountUpdates: Array<{ readonly ifMatch: string | null; readonly body: unknown }> = [];
  let accountResponse: Promise<void> | undefined;
  let nextAccountStatus: number | null = null;

  beforeAll(() => {
    mock.module("../../ui", () => uiShim);
    server = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const url = new URL(req.url);
        const path = Str.replace(TRAILING_SLASH, "")(url.pathname);

        if (path === `/api/v1/workspaces/${WORKSPACE_ID}/lookups` && req.method === "GET") {
          return lookupResponse({
            workspace: currentWorkspace,
            series: currentSeries,
            bankAccounts: currentAccounts,
          });
        }
        if (
          path === `/api/v1/workspaces/${WORKSPACE_ID}/issuing-entity` &&
          req.method === "PATCH"
        ) {
          const ifMatch = req.headers.get("if-match");
          const body = await req.json();
          taxPatches.push({ ifMatch, body });
          if (nextTaxStatus !== null) {
            const status = nextTaxStatus;
            nextTaxStatus = null;
            if (status === 412) {
              return Response.json(
                { _tag: "PreconditionFailed", currentRevision: currentWorkspace.revision + 1 },
                { status: 412 },
              );
            }
            return Response.json({ _tag: "InternalError", message: "boom" }, { status });
          }
          const parsed = Option.getOrUndefined(decodeTaxPatch(body));
          const nextRegime = parsed?.taxRegime?.regime ?? currentWorkspace.taxRegime;
          currentWorkspace = makeWorkspaceView(currentWorkspace.revision + 1, nextRegime);
          return Response.json(currentWorkspace);
        }

        if (
          path === `/api/v1/workspaces/${WORKSPACE_ID}/numbering-series/${SERIES_ID}` &&
          req.method === "PUT"
        ) {
          const body = await req.json();
          seriesUpdates.push({ id: SERIES_ID, body });
          if (nextSeriesStatus !== null) {
            const status = nextSeriesStatus;
            nextSeriesStatus = null;
            return Response.json({ _tag: "InternalError", message: "boom" }, { status });
          }
          const updated = makeSeries(decodeSeriesOverrides(body).pipe(Option.getOrUndefined));
          currentSeries = [updated];
          return Response.json(updated);
        }

        if (
          Str.startsWith(`/api/v1/workspaces/${WORKSPACE_ID}/bank-accounts/`)(path) &&
          req.method === "PUT"
        ) {
          const targetId = Str.slice(`/api/v1/workspaces/${WORKSPACE_ID}/bank-accounts/`.length)(
            path,
          );
          const ifMatch = req.headers.get("if-match");
          const body = await req.json();
          accountUpdates.push({ ifMatch, body });
          if (accountUpdates.length === 1) await accountResponse;
          if (nextAccountStatus !== null) {
            const status = nextAccountStatus;
            nextAccountStatus = null;
            if (status === 412) {
              const bumped = makeBankAccount(5, { id: targetId, name: "Server Updated" });
              currentAccounts = [bumped];
              return Response.json(
                { _tag: "PreconditionFailed", currentRevision: 5 },
                { status: 412 },
              );
            }
            return Response.json({ _tag: "InternalError", message: "boom" }, { status });
          }
          const current = Option.getOrElse(
            Arr.findFirst(currentAccounts, (item) => item.id === targetId),
            () => makeBankAccount(2, { id: targetId }),
          );
          const patch = Option.getOrUndefined(decodeBankAccountOverrides(body));
          const updated = makeBankAccount(current.revision + 1, {
            id: targetId,
            name: patch?.name !== undefined ? patch.name : current.name,
            iban: patch?.iban ?? current.iban,
            bic: patch?.bic !== undefined ? patch.bic : current.bic,
            currency: patch?.currency ?? current.currency,
            isDefault: patch?.isDefault ?? current.isDefault,
          });
          currentAccounts = Arr.map(currentAccounts, (item) => {
            if (item.id === targetId) return updated;
            if (updated.isDefault && item.currency === updated.currency) {
              return { ...item, isDefault: false };
            }
            return item;
          });
          return Response.json(updated);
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

  const renderInWorkspace = (
    node: React.ReactElement,
    role: Role = "owner",
    overlay = recordedOverlay(),
  ) =>
    root.render(
      <TestProviders locale="en" overlay={overlay}>
        <SessionProvider origin={origin}>
          <ApiProvider token={null} origin={origin}>
            <WorkspaceProvider
              workspace={makeWorkspaceSummary({ role })}
              workspaces={[makeWorkspaceSummary({ role })]}
              reload={() => undefined}
            >
              {node}
            </WorkspaceProvider>
          </ApiProvider>
        </SessionProvider>
      </TestProviders>,
    );

  test("TaxRegimeSection autosaves regime and effectiveFrom without confirmation dialog, handles Retry and 412 Reload", async () => {
    currentWorkspace = makeWorkspaceView(3, "vat_payer");
    taxPatches = [];
    nextTaxStatus = null;

    await renderInWorkspace(<TaxRegimeSection key="tax-autosave" />);
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Regime history")(text()), text));

    // No explicit submit button.
    expect(root.container().querySelector('[data-testid="tax-regime-submit"]')).toBeNull();

    // Selecting a different regime autosaves immediately with If-Match: "3".
    await act(() => {
      findButtonByText(root.container(), "Not a VAT payer").click();
    });
    await waitForRender({
      check: () => taxPatches.length === 1,
      attempts: 200,
      label: "tax regime discrete autosave",
    });
    expect(taxPatches[0]?.ifMatch).toBe('"3"');

    // Invalid date blocks autosave on blur.
    const dateInput = findInputByPlaceholder(root.container(), "YYYY-MM-DD");
    await act(() => {
      setInputValue(dateInput, "not-a-date");
      blurInput(dateInput);
    });
    expect(taxPatches.length).toBe(1);

    // Valid date + blur flushes autosave with updated revision "4".
    await act(() => {
      setInputValue(dateInput, "2026-06-01");
      blurInput(dateInput);
    });
    await waitForRender({
      check: () => taxPatches.length === 2,
      attempts: 200,
      label: "tax regime date blur flush",
    });
    expect(taxPatches[1]?.ifMatch).toBe('"4"');

    // 500 error shows Retry; clicking Retry succeeds.
    nextTaxStatus = 500;
    await act(() => {
      findButtonByText(root.container(), "Identified person").click();
    });
    await waitForRender({
      check: () => taxPatches.length === 3,
      attempts: 200,
      label: "tax regime 500 patch",
    });
    await Effect.runPromise(eventually(() => Str.includes("Try again")(text()), text));
    await act(() => {
      root.container().querySelector<HTMLButtonElement>('[data-testid="autosave-retry"]')?.click();
    });
    await waitForRender({
      check: () => taxPatches.length === 4,
      attempts: 200,
      label: "tax regime retry patch",
    });

    // 412 PreconditionFailed shows Reload; clicking Reload clears stale state.
    nextTaxStatus = 412;
    await act(() => {
      findButtonByText(root.container(), "VAT payer").click();
    });
    await waitForRender({
      check: () => taxPatches.length === 5,
      attempts: 200,
      label: "tax regime 412 patch",
    });
    await Effect.runPromise(eventually(() => Str.includes("Reload")(text()), text));
    await act(() => {
      root.container().querySelector<HTMLButtonElement>('[data-testid="autosave-reload"]')?.click();
    });
    await Effect.runPromise(eventually(() => !Str.includes("Stale revision")(text()), text));
  });

  test("TaxRegimeSection hides change form for read-only member", async () => {
    currentWorkspace = makeWorkspaceView(3, "vat_payer");
    await renderInWorkspace(<TaxRegimeSection key="tax-readonly" />, "member");
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Regime history")(text()), text));
    expect(root.container().querySelector('[data-testid="autosave-status"]')).toBeNull();
  });

  test("NumberingSection autosaves existing series edits without Save/Cancel and uses single Add button for create", async () => {
    currentSeries = [makeSeries()];
    seriesUpdates = [];
    nextSeriesStatus = null;

    await renderInWorkspace(<NumberingSection key="numbering-autosave" />);
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Main Invoices")(text()), text));

    // Open existing series edit.
    await act(() => {
      findButtonByText(root.container(), "Edit").click();
    });
    expect(root.container().querySelector('[data-testid="numbering-save"]')).toBeNull();
    expect(hasButtonWithText(root.container(), "Cancel")).toBe(false);

    // Edit name and blur to flush autosave.
    const nameInput = findInputByValue(root.container(), "Main Invoices");
    await act(() => {
      setInputValue(nameInput, "Primary Invoices");
      blurInput(nameInput);
    });
    await waitForRender({
      check: () => seriesUpdates.length === 1,
      attempts: 200,
      label: "numbering name blur flush",
    });

    // Invalid pattern (no N token) shows validation error and does not save.
    const patternInput = findInputByValue(root.container(), "YYYY-NNNN");
    await act(() => {
      setInputValue(patternInput, "YYYY-MM");
      blurInput(patternInput);
    });
    expect(text()).toContain("Pattern must include at least one N token");
    expect(seriesUpdates.length).toBe(1);

    // Clicking +NNNN token makes pattern valid and autosaves.
    await act(() => {
      findButtonByText(root.container(), "+NNNN").click();
    });
    await waitForRender({
      check: () => seriesUpdates.length === 2,
      attempts: 200,
      label: "numbering valid token autosave",
    });

    // 500 error shows Retry; clicking Retry succeeds.
    nextSeriesStatus = 500;
    await act(() => {
      findButtonByText(root.container(), "+YY").click();
    });
    await waitForRender({
      check: () => seriesUpdates.length === 3,
      attempts: 200,
      label: "numbering 500 update",
    });
    await Effect.runPromise(eventually(() => Str.includes("Try again")(text()), text));
    await act(() => {
      root.container().querySelector<HTMLButtonElement>('[data-testid="autosave-retry"]')?.click();
    });
    await waitForRender({
      check: () => seriesUpdates.length === 4,
      attempts: 200,
      label: "numbering retry update",
    });

    // Create mode: single Add button, no Cancel button.
    await act(() => {
      root.container().querySelector<HTMLButtonElement>('[data-testid="numbering-add"]')?.click();
    });
    expect(root.container().querySelector('[data-testid="numbering-save"]')).not.toBeNull();
    expect(hasButtonWithText(root.container(), "Cancel")).toBe(false);
  });

  test("BankAccountsSection autosaves existing edits with If-Match revision update, Retry, and 412 Reload", async () => {
    currentAccounts = [makeBankAccount(2)];
    accountUpdates = [];
    nextAccountStatus = null;

    await renderInWorkspace(<BankAccountsSection key="bank-autosave" />);
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Main CZK")(text()), text));

    // Open existing bank account edit: no Save or Cancel buttons.
    await act(() => {
      findButtonByText(root.container(), "Edit").click();
    });
    expect(root.container().querySelector('[data-testid="bank-account-save"]')).toBeNull();
    expect(hasButtonWithText(root.container(), "Cancel")).toBe(false);

    // Edit name + blur flushes PUT with If-Match: "2" and updates revision in-place to 3.
    const nameInput = findInputByValue(root.container(), "Main CZK");
    await act(() => {
      setInputValue(nameInput, "Operating CZK");
      blurInput(nameInput);
    });
    await waitForRender({
      check: () => accountUpdates.length === 1,
      attempts: 200,
      label: "bank account name blur flush",
    });
    expect(accountUpdates[0]?.ifMatch).toBe('"2"');
    await Effect.runPromise(eventually(() => Str.includes("Saved")(text()), text));

    // Clearing IBAN blocks autosave.
    const ibanInput = findInputByValue(root.container(), "CZ6508000000192000145399");
    await act(() => {
      setInputValue(ibanInput, "");
      blurInput(ibanInput);
    });
    expect(accountUpdates.length).toBe(1);

    // Restore IBAN + blur flushes with updated revision "3".
    await act(() => {
      setInputValue(ibanInput, "CZ6508000000192000145399");
      blurInput(ibanInput);
    });
    await waitForRender({
      check: () => accountUpdates.length === 2,
      attempts: 200,
      label: "bank account restored iban flush",
    });
    expect(accountUpdates[1]?.ifMatch).toBe('"3"');

    // 500 error shows Retry; clicking Retry succeeds.
    nextAccountStatus = 500;
    const checkbox = root.container().querySelector<HTMLInputElement>('input[type="checkbox"]');
    await act(() => {
      checkbox?.click();
    });
    await waitForRender({
      check: () => accountUpdates.length === 3,
      attempts: 200,
      label: "bank account 500 update",
    });
    await Effect.runPromise(eventually(() => Str.includes("Try again")(text()), text));
    await act(() => {
      root.container().querySelector<HTMLButtonElement>('[data-testid="autosave-retry"]')?.click();
    });
    await waitForRender({
      check: () => accountUpdates.length === 4,
      attempts: 200,
      label: "bank account retry update",
    });

    // 412 PreconditionFailed shows Reload; clicking Reload loads revision 5 from server.
    nextAccountStatus = 412;
    await act(() => {
      setInputValue(nameInput, "Stale Edit");
      blurInput(nameInput);
    });
    await waitForRender({
      check: () => accountUpdates.length === 5,
      attempts: 200,
      label: "bank account 412 update",
    });
    await Effect.runPromise(eventually(() => Str.includes("Reload")(text()), text));
    await act(() => {
      root.container().querySelector<HTMLButtonElement>('[data-testid="autosave-reload"]')?.click();
    });
    await Effect.runPromise(
      eventually(() => hasInputWithValue(root.container(), "Server Updated"), text),
    );

    // Follow-up edit after 412 Reload sends the reloaded revision "5".
    const reloadedNameInput = findInputByValue(root.container(), "Server Updated");
    await act(() => {
      setInputValue(reloadedNameInput, "After Reload");
      blurInput(reloadedNameInput);
    });
    await waitForRender({
      check: () => accountUpdates.length === 6,
      attempts: 200,
      label: "bank account post-reload edit",
    });
    expect(accountUpdates[5]?.ifMatch).toBe('"5"');

    // Wait for the new revision before testing a separate dirty edit on unmount.
    await Effect.runPromise(eventually(() => Str.includes("Saved")(text()), text));

    // Unmount flush when switching to Add refreshes the list with the saved name.
    await act(() => {
      setInputValue(reloadedNameInput, "Flushed On Switch");
    });
    await act(() => {
      root
        .container()
        .querySelector<HTMLButtonElement>('[data-testid="bank-account-add"]')
        ?.click();
    });
    await waitForRender({
      check: () => accountUpdates.length === 7,
      attempts: 200,
      label: "bank account switch flush",
    });
    expect(accountUpdates[6]?.ifMatch).toBe('"6"');
    await Effect.runPromise(eventually(() => Str.includes("Flushed On Switch")(text()), text));
    expect(root.container().querySelector('[data-testid="bank-account-save"]')).not.toBeNull();
    expect(hasButtonWithText(root.container(), "Cancel")).toBe(false);
  });

  test("switching to Add during a save flushes the latest edit with the confirmed revision", async () => {
    currentAccounts = [makeBankAccount(5)];
    accountUpdates = [];
    await renderInWorkspace(<BankAccountsSection key="bank-in-flight" />);
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Main CZK")(text()), text));
    await act(() => {
      findButtonByText(root.container(), "Edit").click();
    });
    const input = findInputByValue(root.container(), "Main CZK");
    const held = Promise.withResolvers<void>();
    accountResponse = held.promise;
    const banner = () => root.container().querySelector('[role="alert"]')?.textContent;
    let actionError: string | null | undefined;
    try {
      await act(() => {
        setInputValue(input, "First");
        blurInput(input);
      });
      await waitForRender({ check: () => accountUpdates.length === 1, attempts: 200 });
      await act(() => {
        setInputValue(input, "Latest");
      });
      await act(() => {
        root
          .container()
          .querySelector<HTMLButtonElement>('[data-testid="bank-account-add"]')
          ?.click();
      });
      expect(root.container().querySelector('[data-testid="bank-account-save"]')).not.toBeNull();
      expect(accountUpdates).toHaveLength(1);
      nextAccountStatus = 500;
      await act(() => {
        findButtonByText(root.container(), "Make default for CZK").click();
      });
      await waitForRender({ check: () => Boolean(banner()), attempts: 200 });
      actionError = banner();
    } finally {
      accountResponse = undefined;
      held.resolve();
    }
    await Effect.runPromise(eventually(() => Str.includes("Latest")(text()), text));
    expect(banner()).toBe(actionError);
    expect(accountUpdates).toEqual([
      { ifMatch: '"5"', body: expect.objectContaining({ name: "First" }) },
      { ifMatch: '"5"', body: expect.objectContaining({ isDefault: true }) },
      { ifMatch: '"6"', body: expect.objectContaining({ name: "Latest" }) },
    ]);
  });

  test("BankAccountsSection card-level Make default syncs open edit form revision without saved toast", async () => {
    currentAccounts = [makeBankAccount(2, { isDefault: false })];
    accountUpdates = [];
    nextAccountStatus = null;
    const overlay = recordedOverlay();

    await renderInWorkspace(<BankAccountsSection key="bank-make-default-sync" />, "owner", overlay);
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(eventually(() => Str.includes("Main CZK")(text()), text));

    await act(() => {
      findButtonByText(root.container(), "Edit").click();
    });
    await act(() => {
      findButtonByText(root.container(), "Make default for CZK").click();
    });
    expect(Str.includes("Default for CZK")(text())).toBe(true);
    await waitForRender({
      check: () =>
        accountUpdates.length === 1 &&
        root.container().querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked ===
          true,
      attempts: 200,
      label: "card-level make default synced to edit form",
    });
    expect(accountUpdates[0]?.ifMatch).toBe('"2"');
    expect(overlay.toasts).toEqual([]);

    // Next edit in the open form uses the bumped revision "3".
    const nameInput = findInputByValue(root.container(), "Main CZK");
    await act(() => {
      setInputValue(nameInput, "After Default");
      blurInput(nameInput);
    });
    await waitForRender({
      check: () => accountUpdates.length === 2,
      attempts: 200,
      label: "edit after card-level make default",
    });
    expect(accountUpdates[1]?.ifMatch).toBe('"3"');
  });

  test("BankAccountsSection Make default flips default optimistically across same-currency siblings and rolls back on failure", async () => {
    currentAccounts = [
      makeBankAccount(2, { id: ACCOUNT_ID, name: "Primary CZK", isDefault: true }),
      makeBankAccount(4, {
        id: ACCOUNT_B_ID,
        name: "Backup CZK",
        iban: "CZ6508000000192000145300",
        isDefault: false,
      }),
      makeBankAccount(1, {
        id: ACCOUNT_EUR_ID,
        name: "Euro Account",
        iban: "DE89370400440532013000",
        currency: "EUR",
        isDefault: true,
      }),
    ];
    accountUpdates = [];
    nextAccountStatus = 500;
    const held = Promise.withResolvers<void>();
    accountResponse = held.promise;
    const overlay = recordedOverlay();

    try {
      await renderInWorkspace(
        <BankAccountsSection key="bank-make-default-optimistic" />,
        "owner",
        overlay,
      );
      const text = () => root.container().textContent ?? "";
      await Effect.runPromise(eventually(() => Str.includes("Backup CZK")(text()), text));
      expect(Str.split("Default for CZK")(text()).length - 1).toBe(1);
      expect(Str.split("Default for EUR")(text()).length - 1).toBe(1);

      // Clicking Make default flips the badge immediately before the PUT resolves.
      await act(() => {
        findButtonByText(root.container(), "Make default for CZK").click();
      });
      await waitForRender({
        check: () => accountUpdates.length === 1,
        attempts: 200,
        label: "make default PUT in flight",
      });
      expect(Str.split("Default for CZK")(text()).length - 1).toBe(1);
      expect(Str.split("Default for EUR")(text()).length - 1).toBe(1);
      expect(overlay.toasts).toEqual([]);
      const cardsDuring = Array.from(root.container().querySelectorAll("section > div"));
      const backupCardDuring = Option.getOrUndefined(
        Arr.findFirst(cardsDuring, (el) => Str.includes("Backup CZK")(el.textContent ?? "")),
      );
      const primaryCardDuring = Option.getOrUndefined(
        Arr.findFirst(cardsDuring, (el) => Str.includes("Primary CZK")(el.textContent ?? "")),
      );
      expect(backupCardDuring?.textContent).toContain("Default for CZK");
      expect(primaryCardDuring?.textContent).not.toContain("Default for CZK");

      // Failing PUT rolls back Primary CZK as default and surfaces the error banner.
      held.resolve();
      await waitForRender({
        check: () => root.container().querySelector('[role="alert"]') !== null,
        attempts: 200,
        label: "make default failure rollback",
      });
      const cardsAfter = Array.from(root.container().querySelectorAll("section > div"));
      const backupCardAfter = Option.getOrUndefined(
        Arr.findFirst(cardsAfter, (el) => Str.includes("Backup CZK")(el.textContent ?? "")),
      );
      const primaryCardAfter = Option.getOrUndefined(
        Arr.findFirst(cardsAfter, (el) => Str.includes("Primary CZK")(el.textContent ?? "")),
      );
      expect(primaryCardAfter?.textContent).toContain("Default for CZK");
      expect(backupCardAfter?.textContent).not.toContain("Default for CZK");
      expect(overlay.toasts).toEqual([]);
    } finally {
      accountResponse = undefined;
      held.resolve();
    }
  });
});
