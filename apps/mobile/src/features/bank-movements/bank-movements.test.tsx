import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  BankAccountId,
  BankMovementId,
  CurrencyCode,
  DocumentId,
  ExpenseId,
  IsoDate,
  MoneyMath,
  PaymentId,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { err, UiError } from "@kvitbit/ui-port/api";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { act, type ReactElement } from "react";
import { makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { ApiProvider } from "../../runtime/api-provider-view";
import { ApiContext } from "../../runtime/api-runtime";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { eventually } from "../../testing/eventually";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { lookupResponse } from "../../testing/lookups";
import { SignedInTestSession, TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { installUiShim, restoreRealUi } from "../../testing/ui-stand-in";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import {
  allocationProportions,
  bankMovementListQuery,
  buildAllocationOptions,
  signedMovementAmount,
  targetRouteFor,
  validateSplitDrafts,
} from "./model";

const pushed: Array<string> = [];
const mockRouter = () => ({
  ...expoRouterStandIn(),
  router: { ...expoRouterStandIn().router, push: (href: string) => pushed.push(href) },
});
installExpoRouterStandIn(mockRouter);

const { BankMovementsListScreen } = await import("./bank-movements-list-screen");
const { BankMovementDetailScreen } = await import("./bank-movement-detail-screen");

const WS_ID = WorkspaceId.make("01937c7a-0000-7000-8000-000000000001");
const WS_SLUG = WorkspaceSlug.make("acme");
const ACC_1 = BankAccountId.make("01937c7a-0000-7000-8000-000000000011");
const MOV_1 = BankMovementId.make("01937c7a-0000-7000-8000-000000000101");
const MOV_2 = BankMovementId.make("01937c7a-0000-7000-8000-000000000102");
const DOC_1 = DocumentId.make("01937c7a-0000-7000-8000-000000000201");
const DOC_2 = DocumentId.make("01937c7a-0000-7000-8000-000000000202");
const EXP_1 = ExpenseId.make("01937c7a-0000-7000-8000-000000000301");
const PAY_1 = PaymentId.make("01937c7a-0000-7000-8000-000000000401");
const CZK = CurrencyCode.make("CZK");
const TRAILING_SLASH = /\/$/;

const WORKSPACE: WorkspaceSummary = {
  id: WS_ID,
  slug: WS_SLUG,
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
};

interface MovementWire {
  readonly id: BankMovementId;
  readonly bankAccountId: BankAccountId;
  readonly bankProvider: "fio";
  readonly direction: "in" | "out";
  readonly amount: { readonly amount: string; readonly currency: string };
  readonly allocatedAmount: { readonly amount: string; readonly currency: string };
  readonly ignoredAmount: { readonly amount: string; readonly currency: string };
  readonly remainingAmount: { readonly amount: string; readonly currency: string };
  readonly bookedOn: string;
  readonly variableSymbol: string | null;
  readonly constantSymbol: string | null;
  readonly specificSymbol: string | null;
  readonly counterpartyAccount: string | null;
  readonly counterpartyName: string | null;
  readonly message: string | null;
  readonly providerRef: string | null;
  readonly status: "unmatched" | "partially_matched" | "matched" | "ignored";
  readonly reviewReason: "possible_duplicate" | "manual_reopen" | null;
  readonly ignoreReason: string | null;
  readonly linkedCount: number;
  readonly primaryTargetLabel: string | null;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly allocations: ReadonlyArray<{
    readonly paymentId: PaymentId;
    readonly targetKind: "document" | "expense";
    readonly targetId: string;
    readonly targetLabel: string | null;
    readonly documentKind: "invoice" | "proforma" | "payment_tax_document" | "credit_note" | null;
    readonly counterpartyName: string | null;
    readonly amount: { readonly amount: string; readonly currency: string };
    readonly paidOn: string;
    readonly taxDocumentId: string | null;
  }>;
  readonly candidates: ReadonlyArray<{
    readonly targetKind: "document" | "expense";
    readonly targetId: string;
    readonly label: string | null;
    readonly documentKind: "invoice" | "proforma" | "payment_tax_document" | "credit_note" | null;
    readonly counterpartyName: string | null;
    readonly variableSymbol: string | null;
    readonly total: { readonly amount: string; readonly currency: string };
    readonly outstanding: { readonly amount: string; readonly currency: string };
    readonly dueOn: string | null;
    readonly reason: "vs_and_amount" | "vs_match" | "amount_match";
  }>;
  readonly possibleDuplicate: {
    readonly paymentId: PaymentId;
    readonly targetKind: "document" | "expense";
    readonly targetId: string;
    readonly targetLabel: string | null;
    readonly amount: { readonly amount: string; readonly currency: string };
    readonly paidOn: string;
    readonly method: string;
  } | null;
}

const baseMovementWire = (): MovementWire => ({
  id: MOV_1,
  bankAccountId: ACC_1,
  bankProvider: "fio",
  direction: "in",
  amount: { amount: "35000.00", currency: "CZK" },
  allocatedAmount: { amount: "20000.00", currency: "CZK" },
  ignoredAmount: { amount: "0.00", currency: "CZK" },
  remainingAmount: { amount: "15000.00", currency: "CZK" },
  bookedOn: "2026-12-16",
  variableSymbol: "20260039",
  constantSymbol: "0308",
  specificSymbol: null,
  counterpartyAccount: "9876543211/2010",
  counterpartyName: "Acme Czech s.r.o.",
  message: "Faktura 2026-0039 + zaloha",
  providerRef: "10000000002",
  status: "partially_matched",
  reviewReason: null,
  ignoreReason: null,
  linkedCount: 1,
  primaryTargetLabel: "2026-0039",
  revision: 2,
  createdAt: "2026-12-16T08:00:00.000Z",
  updatedAt: "2026-12-16T08:00:00.000Z",
  allocations: [
    {
      paymentId: PAY_1,
      targetKind: "document",
      targetId: DOC_1,
      targetLabel: "2026-0039",
      documentKind: "invoice",
      counterpartyName: "Acme Czech s.r.o.",
      amount: { amount: "20000.00", currency: "CZK" },
      paidOn: "2026-12-16",
      taxDocumentId: null,
    },
  ],
  candidates: [
    {
      targetKind: "document",
      targetId: DOC_2,
      label: "ZF-2026-0014",
      documentKind: "proforma",
      counterpartyName: "Acme Czech s.r.o.",
      variableSymbol: "20260014",
      total: { amount: "15000.00", currency: "CZK" },
      outstanding: { amount: "15000.00", currency: "CZK" },
      dueOn: "2026-12-28",
      reason: "amount_match",
    },
  ],
  possibleDuplicate: null,
});

const sampleMovementWire = (overrides: Partial<MovementWire> = {}): MovementWire => ({
  ...baseMovementWire(),
  ...overrides,
});

describe("bank-movements model", () => {
  test("formats signed amounts and resolves target routes", () => {
    const money = MoneyMath.make(BigDecimal.fromStringUnsafe("1250.50"), CZK);
    expect(signedMovementAmount({ locale: "en", direction: "in", money })).toStartWith("+");
    expect(signedMovementAmount({ locale: "en", direction: "out", money })).toStartWith("−");
    expect(targetRouteFor({ ws: WS_SLUG, targetKind: "document", targetId: DOC_1 })).toEqual({
      _tag: "Document",
      ws: WS_SLUG,
      id: DOC_1,
      tab: "payments",
    });
    expect(targetRouteFor({ ws: WS_SLUG, targetKind: "expense", targetId: EXP_1 })).toEqual({
      _tag: "Expense",
      ws: WS_SLUG,
      id: EXP_1,
      mode: "view",
    });
    expect(targetRouteFor({ ws: WS_SLUG, targetKind: "document", targetId: "bad" })).toBeNull();
  });

  test("builds list queries omitting default 'all' and blank search", () => {
    expect(
      bankMovementListQuery({
        filters: { status: "all", direction: "all", bankAccountId: null, search: "   " },
        cursor: null,
      }),
    ).toEqual({});

    expect(
      bankMovementListQuery({
        filters: {
          status: "unmatched",
          direction: "in",
          bankAccountId: ACC_1,
          search: " 20260039 ",
        },
        cursor: "next-1",
      }),
    ).toEqual({
      status: "unmatched",
      direction: "in",
      bankAccountId: ACC_1,
      search: "20260039",
      cursor: "next-1",
    });
  });

  test("computes allocation proportions and validates split drafts", () => {
    const props = allocationProportions({
      movement: {
        amount: MoneyMath.make(BigDecimal.fromBigInt(100n), CZK),
        allocatedAmount: MoneyMath.make(BigDecimal.fromBigInt(50n), CZK),
        ignoredAmount: MoneyMath.make(BigDecimal.fromBigInt(10n), CZK),
        remainingAmount: MoneyMath.make(BigDecimal.fromBigInt(40n), CZK),
      },
      stagedAmount: BigDecimal.fromBigInt(25n),
    });
    expect(props).toEqual({
      allocatedPct: 50,
      ignoredPct: 10,
      stagedPct: 25,
      remainingPct: 15,
    });

    const remaining = MoneyMath.make(BigDecimal.fromBigInt(15000n), CZK);
    const valid = validateSplitDrafts({
      rows: [
        { id: "1", targetId: DOC_1, amount: "10000", note: "part 1" },
        { id: "2", targetId: DOC_2, amount: "5000", note: "" },
      ],
      direction: "in",
      remaining,
    });
    expect(valid).toMatchObject({
      _tag: "Valid",
      allocations: [{ note: "part 1" }, {}],
    });

    const over = validateSplitDrafts({
      rows: [{ id: "1", targetId: DOC_1, amount: "16000", note: "" }],
      direction: "in",
      remaining,
    });
    expect(over).toMatchObject({
      _tag: "Invalid",
      reason: "exceeds_remaining",
      overRemaining: true,
    });

    const missingTarget = validateSplitDrafts({
      rows: [{ id: "1", targetId: null, amount: "100", note: "" }],
      direction: "out",
      remaining,
    });
    expect(missingTarget).toMatchObject({
      _tag: "Invalid",
      reason: "missing_target",
    });

    const outOptions = buildAllocationOptions({
      direction: "out",
      currency: CZK,
      candidates: [],
      documents: [],
      expenses: [
        {
          id: EXP_1,
          status: "complete",
          supplierContactId: null,
          supplierName: "Cloud Hosting",
          supplierDocumentNumber: "INV-42",
          variableSymbol: "42",
          currency: CZK,
          total: BigDecimal.fromStringUnsafe("1200.00"),
          settlement: "unpaid",
          issuedOn: IsoDate.make("2026-11-20"),
          category: null,
          tags: [],
          attachments: 0,
          revision: 1,
        },
        {
          id: ExpenseId.make("01937c7a-0000-7000-8000-000000000088"),
          status: "complete",
          supplierContactId: null,
          supplierName: "Euro Vendor",
          supplierDocumentNumber: null,
          variableSymbol: null,
          currency: CurrencyCode.make("EUR"),
          total: BigDecimal.fromStringUnsafe("50.00"),
          settlement: "unpaid",
          issuedOn: IsoDate.make("2026-11-20"),
          category: null,
          tags: [],
          attachments: 0,
          revision: 1,
        },
      ],
      locale: "en",
    });
    expect(outOptions).toHaveLength(1);
    expect(outOptions[0]?.value).toBe(EXP_1);
    expect(outOptions[0]?.label).toContain("INV-42");
  });
});

describe("Bank Movements screens", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  let origin: string;
  let listQueries: Array<string> = [];
  let currentMovements = [sampleMovementWire()];
  let currentDetail = sampleMovementWire();
  let lastAllocateHeaders: {
    readonly ifMatch: string | null;
    readonly idem: string | null;
  } | null = null;
  let lastActionPath: string | null = null;
  let lastActionIfMatch: string | null = null;

  beforeAll(() => {
    installUiShim();
    installExpoRouterStandIn(mockRouter);
    server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const url = new URL(req.url);
        const path = Str.replace(TRAILING_SLASH, "")(url.pathname);
        if (path === `/api/v1/workspaces/${WS_ID}/lookups` && req.method === "GET") {
          return lookupResponse({
            bankAccounts: [
              {
                id: ACC_1,
                revision: 1,
                name: "Fio CZK",
                iban: "CZ6520100000002401234567",
                bic: "FIOBCZPP",
                currency: "CZK",
                isDefault: true,
              },
            ],
          });
        }
        if (path === `/api/v1/workspaces/${WS_ID}/bank-movements` && req.method === "GET") {
          listQueries.push(url.search);
          return Response.json({ items: currentMovements, nextCursor: null });
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-movements/${MOV_1}` &&
          req.method === "GET"
        ) {
          return Response.json(currentDetail);
        }
        if (path === `/api/v1/workspaces/${WS_ID}/documents` && req.method === "GET") {
          return Response.json({ items: [], nextCursor: null });
        }
        if (path === `/api/v1/workspaces/${WS_ID}/expenses` && req.method === "GET") {
          return Response.json({ items: [], nextCursor: null });
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-movements/${MOV_1}/allocate` &&
          req.method === "POST"
        ) {
          lastAllocateHeaders = {
            ifMatch: req.headers.get("if-match"),
            idem: req.headers.get("idempotency-key"),
          };
          currentDetail = sampleMovementWire({
            allocatedAmount: { amount: "35000.00", currency: "CZK" },
            remainingAmount: { amount: "0.00", currency: "CZK" },
            status: "matched",
            revision: 3,
          });
          return Response.json(currentDetail);
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-movements/${MOV_1}/ignore-remainder` &&
          req.method === "POST"
        ) {
          lastActionPath = "ignore-remainder";
          lastActionIfMatch = req.headers.get("if-match");
          currentDetail = sampleMovementWire({
            ignoredAmount: { amount: "15000.00", currency: "CZK" },
            remainingAmount: { amount: "0.00", currency: "CZK" },
            status: "matched",
            revision: 3,
          });
          return Response.json(currentDetail);
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-movements/${MOV_1}/reopen` &&
          req.method === "POST"
        ) {
          lastActionPath = "reopen";
          lastActionIfMatch = req.headers.get("if-match");
          currentDetail = sampleMovementWire({
            ignoredAmount: { amount: "0.00", currency: "CZK" },
            remainingAmount: { amount: "15000.00", currency: "CZK" },
            status: "partially_matched",
            reviewReason: "manual_reopen",
            revision: 4,
          });
          return Response.json(currentDetail);
        }
        if (path === `/api/v1/workspaces/${WS_ID}/changes` && req.method === "GET") {
          return Response.json({
            changes: [],
            nextCursor: null,
            viewTag: "v1",
            hasMore: false,
            tag: "t1",
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });
    origin = `http://127.0.0.1:${server.port}`;
  });

  beforeEach(() => {
    pushed.length = 0;
    listQueries = [];
    currentMovements = [
      sampleMovementWire(),
      sampleMovementWire({
        id: MOV_2,
        counterpartyName: "Wayne Enterprises s.r.o.",
        variableSymbol: "20260042",
        status: "unmatched",
        reviewReason: "possible_duplicate",
        linkedCount: 0,
        primaryTargetLabel: null,
      }),
    ];
    currentDetail = sampleMovementWire();
    lastAllocateHeaders = null;
    lastActionPath = null;
    lastActionIfMatch = null;
  });

  afterAll(() => {
    server.stop(true);
    restoreRealUi();
  });

  const renderInWorkspace = (node: ReactElement) =>
    root.render(
      <TestProviders locale="en" overlay={recordedOverlay()}>
        <SignedInTestSession origin={origin} token={null}>
          <ApiProvider token={null} origin={origin}>
            <WorkspaceProvider
              workspace={WORKSPACE}
              workspaces={[WORKSPACE]}
              reload={() => undefined}
            >
              {node}
            </WorkspaceProvider>
          </ApiProvider>
        </SignedInTestSession>
      </TestProviders>,
    );

  test("BankMovementsListScreen renders movements, filters by status/direction, and opens detail", async () => {
    await renderInWorkspace(<BankMovementsListScreen key="list-test" />);
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(
      eventually(
        () =>
          Str.includes("Acme Czech s.r.o.")(text()) &&
          Str.includes("Wayne Enterprises s.r.o.")(text()),
        text,
      ),
    );
    expect(text()).toContain("VS 20260039");
    expect(text()).toContain("Possible duplicate of a manual payment");

    // Tap status chip -> queries with status=unmatched
    const unmatchedChip = root
      .container()
      .querySelector<HTMLButtonElement>('[data-testid="bank-movements-status-unmatched"]');
    expect(unmatchedChip).not.toBeNull();
    await act(() => unmatchedChip?.click());
    await waitForRender({
      check: () => Arr.some(listQueries, Str.includes("status=unmatched")),
      attempts: 200,
      label: "status filter query",
    });

    // Wait for filtered response to render movement cards back into the DOM
    const findCardButton = () =>
      root.container().querySelector(`[testid="bank-movement-card-${MOV_1}"]`)?.closest("button") ??
      null;
    await waitForRender({
      check: () => findCardButton() !== null,
      attempts: 200,
      label: "filtered movement card render",
    });

    // Tap movement card -> pushes detail route
    const cardButton = findCardButton();
    expect(cardButton).not.toBeNull();
    await act(() => cardButton?.click());
    expect(pushed).toContain(`/w/acme/bank-movements/${MOV_1}`);
  });

  test("BankMovementDetailScreen stages candidate, submits allocation with If-Match + Idempotency-Key, and ignores/reopens remainder", async () => {
    await renderInWorkspace(<BankMovementDetailScreen key="detail-alloc" movementId={MOV_1} />);
    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(
      eventually(
        () => Str.includes("Acme Czech s.r.o.")(text()) && Str.includes("ZF-2026-0014")(text()),
        text,
      ),
    );

    // Stage candidate and submit allocation
    const stageBtn = root
      .container()
      .querySelector<HTMLButtonElement>(`[data-testid="stage-candidate-${DOC_2}"]`);
    expect(stageBtn).not.toBeNull();
    await act(() => stageBtn?.click());

    const submitBtn = root
      .container()
      .querySelector<HTMLButtonElement>('[data-testid="bank-movement-allocate-submit"]');
    expect(submitBtn).not.toBeNull();
    expect(submitBtn?.disabled).toBe(false);
    await act(() => submitBtn?.click());

    await waitForRender({
      check: () => lastAllocateHeaders !== null,
      attempts: 200,
      label: "allocate request",
    });
    expect(lastAllocateHeaders?.ifMatch).toBe('"2"');
    expect(lastAllocateHeaders?.idem).toBeTruthy();

    // Test ignoreRemainder -> then reopen
    currentDetail = sampleMovementWire({ revision: 2 });
    await renderInWorkspace(<BankMovementDetailScreen key="detail-ignore" movementId={MOV_1} />);
    await Effect.runPromise(
      eventually(
        () =>
          root.container().querySelector('[data-testid="bank-movement-ignore-remainder"]') !== null,
        text,
      ),
    );
    await act(() => {
      root
        .container()
        .querySelector<HTMLButtonElement>('[data-testid="bank-movement-ignore-remainder"]')
        ?.click();
    });
    await waitForRender({
      check: () => lastActionPath === "ignore-remainder",
      attempts: 200,
      label: "ignore-remainder request",
    });
    expect(lastActionIfMatch).toBe('"2"');

    await Effect.runPromise(
      eventually(
        () => root.container().querySelector('[data-testid="bank-movement-reopen"]') !== null,
        text,
      ),
    );
    await act(() => {
      root
        .container()
        .querySelector<HTMLButtonElement>('[data-testid="bank-movement-reopen"]')
        ?.click();
    });
    await waitForRender({
      check: () => lastActionPath === "reopen",
      attempts: 200,
      label: "reopen request",
    });
    expect(lastActionIfMatch).toBe('"3"');
  });

  test("BankMovementDetailScreen renders possible_duplicate banner and handles PendingSync cleanly", async () => {
    currentDetail = sampleMovementWire({
      status: "unmatched",
      allocatedAmount: { amount: "0.00", currency: "CZK" },
      remainingAmount: { amount: "35000.00", currency: "CZK" },
      reviewReason: "possible_duplicate",
      allocations: [],
      candidates: [],
      possibleDuplicate: {
        paymentId: PAY_1,
        targetKind: "document",
        targetId: DOC_1,
        targetLabel: "2026-0042",
        amount: { amount: "35000.00", currency: "CZK" },
        paidOn: "2026-12-15",
        method: "bank_transfer",
      },
    });

    await root.render(
      <TestProviders locale="en" overlay={recordedOverlay()}>
        <SignedInTestSession origin={origin} token={null}>
          <ApiProvider token={null} origin={origin}>
            <ApiContext.Consumer>
              {(real) =>
                real === null ? null : (
                  <ApiContext.Provider
                    value={{ ...real, run: async () => err(UiError.pendingSync) }}
                  >
                    <WorkspaceProvider
                      workspace={WORKSPACE}
                      workspaces={[WORKSPACE]}
                      reload={() => undefined}
                    >
                      <BankMovementDetailScreen key="detail-dup" movementId={MOV_1} />
                    </WorkspaceProvider>
                  </ApiContext.Provider>
                )
              }
            </ApiContext.Consumer>
          </ApiProvider>
        </SignedInTestSession>
      </TestProviders>,
    );

    const text = () => root.container().textContent ?? "";
    await Effect.runPromise(
      eventually(
        () => root.container().querySelector('[data-testid="possible-duplicate-ignore"]') !== null,
        text,
      ),
    );
    expect(text()).toContain("2026-0042");

    // Trigger ignore -> receives PendingSync error -> renders pendingSync banner cleanly
    await act(() => {
      root
        .container()
        .querySelector<HTMLButtonElement>('[data-testid="possible-duplicate-ignore"]')
        ?.click();
    });
    await Effect.runPromise(
      eventually(() => Str.includes("Wait until your pending changes are sent")(text()), text),
    );
    expect(text()).toContain("Wait until your pending changes are sent");
  });

  test("BankMovementDetailScreen never flashes back to Unmatched during post-ignore sync", async () => {
    let detail = sampleMovementWire({
      status: "unmatched",
      allocatedAmount: { amount: "0.00", currency: "CZK" },
      remainingAmount: { amount: "35000.00", currency: "CZK" },
      allocations: [],
      candidates: [],
      revision: 2,
    });
    let feedCursor = "1";
    let pendingChange = false;
    let getCallsAfterIgnore = 0;
    const refetchStarted = Promise.withResolvers<void>();
    const releaseRefetch = Promise.withResolvers<void>();
    const syncServer = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        const path = Str.replace(TRAILING_SLASH, "")(url.pathname);
        if (path === `/api/v1/workspaces/${WS_ID}/changes`) {
          const cursor = url.searchParams.get("cursor");
          if (cursor === null) {
            return Response.json({
              changes: [],
              nextCursor: feedCursor,
              viewTag: "v1",
              hasMore: false,
              tag: "t1",
            });
          }
          if (pendingChange && cursor === "1") {
            pendingChange = false;
            feedCursor = "2";
            return Response.json({
              changes: [
                { seq: 2, op: "upsert", collection: "bankMovements", id: MOV_1, revision: 3 },
              ],
              nextCursor: "2",
              viewTag: "v2",
              hasMore: false,
              tag: "t2",
            });
          }
          return new Response(null, { status: 304 });
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-movements/${MOV_1}` &&
          req.method === "GET"
        ) {
          if (detail.status === "ignored") {
            getCallsAfterIgnore += 1;
            refetchStarted.resolve();
            await releaseRefetch.promise;
          }
          return Response.json(detail);
        }
        if (
          path === `/api/v1/workspaces/${WS_ID}/bank-movements/${MOV_1}/ignore` &&
          req.method === "POST"
        ) {
          detail = sampleMovementWire({
            status: "ignored",
            allocatedAmount: { amount: "0.00", currency: "CZK" },
            ignoredAmount: { amount: "35000.00", currency: "CZK" },
            remainingAmount: { amount: "0.00", currency: "CZK" },
            ignoreReason: "Tax refund",
            allocations: [],
            candidates: [],
            revision: 3,
          });
          pendingChange = true;
          return Response.json(detail);
        }
        if (path === `/api/v1/workspaces/${WS_ID}/lookups`) {
          return lookupResponse({});
        }
        if (path === `/api/v1/workspaces/${WS_ID}/price-list-items`) {
          return Response.json([]);
        }
        return Response.json({ items: [], nextCursor: null });
      },
    });
    const syncOrigin = `http://127.0.0.1:${syncServer.port}`;
    const observedAfterIgnored: Array<string> = [];
    let sawIgnored = false;
    const recordSnapshot = () => {
      const hasReopen =
        root.container().querySelector('[data-testid="bank-movement-reopen"]') !== null;
      const hasIgnore =
        root.container().querySelector('[data-testid="bank-movement-ignore"]') !== null;
      if (hasReopen) sawIgnored = true;
      if (sawIgnored) {
        if (hasReopen) observedAfterIgnored.push("ignored");
        else if (hasIgnore) observedAfterIgnored.push("unmatched");
        else observedAfterIgnored.push("other");
      }
    };
    const runner = makeSessionApiRunner({
      origin: syncOrigin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "bm-no-jump",
    });
    const observer = new MutationObserver(recordSnapshot);
    observer.observe(root.container(), { childList: true, subtree: true, characterData: true });
    try {
      await runner.session((s) => s.activate("bm-no-jump"));
      // Anchor checkpoint so cached detail is stored locally, just like a real signed-in session.
      await runner.session((s) => s.sync(WS_ID));
      await root.render(
        <TestProviders locale="en" overlay={recordedOverlay()}>
          <SignedInTestSession origin={syncOrigin} token={null}>
            <ApiContext.Provider value={runner}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <BankMovementDetailScreen key="detail-no-jump" movementId={MOV_1} />
              </WorkspaceProvider>
            </ApiContext.Provider>
          </SignedInTestSession>
        </TestProviders>,
      );
      await Effect.runPromise(
        eventually(
          () => root.container().querySelector('[data-testid="bank-movement-ignore"]') !== null,
          () => root.container().textContent ?? "",
        ),
      );

      await act(() => {
        root
          .container()
          .querySelector<HTMLButtonElement>('[data-testid="bank-movement-ignore"]')
          ?.click();
      });

      await Effect.runPromise(
        eventually(
          () => root.container().querySelector('[data-testid="bank-movement-reopen"]') !== null,
          () => root.container().textContent ?? "",
        ),
      );
      await refetchStarted.promise;
      // Allow any premature Cache events to propagate while refetch GET is still in flight.
      await Effect.runPromise(Effect.sleep("60 millis"));
      recordSnapshot();
      releaseRefetch.resolve();
      await Effect.runPromise(Effect.sleep("60 millis"));
      recordSnapshot();

      expect(getCallsAfterIgnore).toBeGreaterThanOrEqual(1);
      expect(observedAfterIgnored).not.toContain("unmatched");
    } finally {
      observer.disconnect();
      releaseRefetch.resolve();
      await root.render(null);
      await runner.dispose();
      syncServer.stop(true);
    }
  });

  // ADR-0018 §1: the screen no longer patches itself with `remote.set`; the online confirmation
  // reaches it through the store's in-tab announcement, with or without a local cache.
  test.each([
    { label: "ephemeral (no cache)", ephemeral: true },
    { label: "unanchored (no checkpoint yet)", ephemeral: false },
  ])(
    "BankMovementDetailScreen shows an online ignore in a $label session",
    async ({ ephemeral }) => {
      let detail = sampleMovementWire({
        status: "unmatched",
        allocatedAmount: { amount: "0.00", currency: "CZK" },
        remainingAmount: { amount: "35000.00", currency: "CZK" },
        allocations: [],
        candidates: [],
        revision: 2,
      });
      const liveServer = Bun.serve({
        port: 0,
        fetch(req) {
          const path = Str.replace(TRAILING_SLASH, "")(new URL(req.url).pathname);
          if (path === `/api/v1/workspaces/${WS_ID}/bank-movements/${MOV_1}/ignore`) {
            detail = sampleMovementWire({
              status: "ignored",
              allocatedAmount: { amount: "0.00", currency: "CZK" },
              ignoredAmount: { amount: "35000.00", currency: "CZK" },
              remainingAmount: { amount: "0.00", currency: "CZK" },
              ignoreReason: "Tax refund",
              allocations: [],
              candidates: [],
              revision: 3,
            });
            return Response.json(detail);
          }
          if (path === `/api/v1/workspaces/${WS_ID}/bank-movements/${MOV_1}`) {
            return Response.json(detail);
          }
          if (path === `/api/v1/workspaces/${WS_ID}/lookups`) return lookupResponse({});
          if (path === `/api/v1/workspaces/${WS_ID}/changes`) {
            return Response.json({
              changes: [],
              nextCursor: null,
              viewTag: "v1",
              hasMore: false,
              tag: "t1",
            });
          }
          return Response.json({ items: [], nextCursor: null });
        },
      });
      const liveOrigin = `http://127.0.0.1:${liveServer.port}`;
      const userId = ephemeral ? "bm-ephemeral" : "bm-unanchored";
      const runner = makeSessionApiRunner({
        origin: liveOrigin,
        credentials: sessionCookie,
        acceptLanguage: () => "en",
        userId,
        ephemeral,
      });
      const has = (id: string) => root.container().querySelector(`[data-testid="${id}"]`) !== null;
      try {
        await runner.session((s) => s.activate(userId));
        await root.render(
          <TestProviders locale="en" overlay={recordedOverlay()}>
            <SignedInTestSession origin={liveOrigin} token={null}>
              <ApiContext.Provider value={runner}>
                <WorkspaceProvider
                  workspace={WORKSPACE}
                  workspaces={[WORKSPACE]}
                  reload={() => undefined}
                >
                  <BankMovementDetailScreen key={`detail-${userId}`} movementId={MOV_1} />
                </WorkspaceProvider>
              </ApiContext.Provider>
            </SignedInTestSession>
          </TestProviders>,
        );
        const text = () => root.container().textContent ?? "";
        await Effect.runPromise(eventually(() => has("bank-movement-ignore"), text));
        await act(() => {
          root
            .container()
            .querySelector<HTMLButtonElement>('[data-testid="bank-movement-ignore"]')
            ?.click();
        });
        await Effect.runPromise(eventually(() => has("bank-movement-reopen"), text));
        expect(has("bank-movement-ignore")).toBe(false);
      } finally {
        await root.render(null);
        await runner.dispose();
        liveServer.stop(true);
      }
    },
  );
});
