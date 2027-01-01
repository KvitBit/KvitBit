import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  ContactId,
  CurrencyCode,
  ExpenseId,
  ExpenseView,
  IsoDate,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { idempotencyHeaders, UiError, uuidV7 } from "@kvitbit/ui-port/api";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as Network from "expo-network";
import { act, type ReactElement } from "react";
import { fileUriRef } from "../../platform/transfer";
import {
  fakeTransfer,
  useFakeTransfer as installFakeTransfer,
} from "../../platform/transfer/testing";
import { makeSessionApiRunner } from "../../runtime/api-client-runtime";
import { ApiProvider } from "../../runtime/api-provider-view";
import { ApiContext, type ApiRunner } from "../../runtime/api-runtime";
import { SessionProvider } from "../../session/session-provider";
import { tokenStore } from "../../session/token-store";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { allText, hostTree } from "../../testing/element-tree";
import { eventually } from "../../testing/eventually";
import {
  installExpoDocumentPickerStandIn,
  installExpoImagePickerStandIn,
} from "../../testing/expo-modules-stand-in";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { SignedInFixture, SignedInTestSession, TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { installUiShim, restoreRealUi, uiShim } from "../../testing/ui-stand-in";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { reactEventHandler } from "../documents/react-event.test-utils";
import { reconnectNetwork } from "../shared/reconnect.test-utils";
import type { ReceiptPicker } from "./capture-picker";
import {
  buildExpensePayload,
  decodeExpenseDetail,
  decodeExpenseSummary,
  decodePayment,
  emptyExpenseForm,
  expenseFormFromDetail,
  extractCategories,
  filterExpenses,
  remainingAmount,
  validateAttachmentFile,
  vatBreakdownDifference,
} from "./model";

const transferFake = fakeTransfer();
const ISSUED_ON_PATCH_RE = /"issuedOn":"([^"]+)"/;
let expenseRouteParams: Record<string, string> = {};

installExpoRouterStandIn(() => ({
  ...expoRouterStandIn({ useLocalSearchParams: () => expenseRouteParams }),
  router: {
    back: () => undefined,
    canGoBack: () => true,
    push: () => undefined,
    replace: () => undefined,
  },
}));
installExpoImagePickerStandIn({
  launchCameraAsync: async () => ({ canceled: true, assets: [] }),
  launchImageLibraryAsync: async () => ({ canceled: true, assets: [] }),
});
installExpoDocumentPickerStandIn({
  getDocumentAsync: async () => ({ canceled: true, assets: [] }),
});
installFakeTransfer(transferFake);

const { ExpensesListScreen } = await import("./expenses-list-screen");
const { ExpenseDetailScreen } = await import("./expense-detail-screen");
const { ExpenseCaptureScreen } = await import("./expense-capture-screen");
const { useTransfer } = await import("../../platform/transfer");
const { CaptureApi, ExpensesProbe, ExpenseRevisionProbe } = await import("./expenses-probe");
const { default: ExpenseRoute } = await import("../../../app/w/[ws]/expenses/[id]");

const WS_ID = WorkspaceId.make("01937c7a-0000-7000-8000-000000000001");
const EXP_1 = ExpenseId.make("01937c7a-0000-7000-8000-000000000101");
const EXP_2 = ExpenseId.make("01937c7a-0000-7000-8000-000000000102");
const ATT_1 = "01937c7a-0000-7000-8000-000000000201";
const PAY_1 = "01937c7a-0000-7000-8000-000000000301";

const WORKSPACE: WorkspaceSummary = {
  id: WS_ID,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const CZK = CurrencyCode.make("CZK");
const sampleExpenseWire = {
  id: EXP_1,
  revision: 3,
  status: "complete" as const,
  supplier: { contactId: null, name: "CloudHost s.r.o.", ico: "12345678", dic: "CZ12345678" },
  supplierDocumentNumber: "INV-2026-99",
  variableSymbol: null,
  issuedOn: "2026-11-10",
  taxableSupplyOn: "2026-11-10",
  dueOn: "2026-11-24",
  currency: "CZK",
  total: "1210.00",
  vat: [{ treatment: "standard", base: "1000.00", vat: "210.00", selfAssessed: null }],
  totals: {
    buckets: [
      {
        treatment: "standard",
        ratePercent: "21",
        base: "1000.00",
        vat: "210.00",
        gross: "1210.00",
        vatCzk: null,
      },
    ],
    net: { amount: "1000.00", currency: "CZK" },
    vat: { amount: "210.00", currency: "CZK" },
    roundingAdjustment: { amount: "0", currency: "CZK" },
    gross: { amount: "1210.00", currency: "CZK" },
    vatCzk: null,
  },
  selfAssessed: [],
  fx: null,
  totalCzk: "1210.00",
  deductibility: { partial: 80 },
  deductibleVat: { amount: "168.00", currency: "CZK" },
  deductibleVatCzk: "168.00",
  category: "Hosting",
  tags: ["infra", "monthly"],
  note: "November server bill",
  attachments: [
    {
      id: ATT_1,
      expenseId: EXP_1,
      name: "receipt-nov.pdf",
      contentType: "application/pdf",
      bytes: 42000,
      sha256: "abc123",
      createdAt: "2026-11-10T10:00:00Z",
    },
  ],
  payment: {
    settlement: "partially_paid",
    paid: { amount: "500.00", currency: "CZK" },
    payments: 1,
  },
  createdAt: "2026-11-10T10:00:00Z",
  updatedAt: "2026-11-10T10:00:00Z",
};

const sampleExpenseView: ExpenseView = Effect.runSync(
  Schema.decodeEffect(Schema.toCodecJson(ExpenseView))(sampleExpenseWire),
);

interface MountedExpenseApi {
  current?: ApiRunner;
}

describe("expenses model", () => {
  test("filters by status, category and search text", () => {
    const items = Arr.filter(
      [
        decodeExpenseSummary({
          id: EXP_1,
          revision: 1,
          status: "complete",
          supplierContactId: null,
          supplierName: "CloudHost s.r.o.",
          supplierDocumentNumber: "INV-99",
          variableSymbol: null,
          issuedOn: IsoDate.make("2026-11-10"),
          total: BigDecimal.fromStringUnsafe("1210.00"),
          currency: CZK,
          category: "Hosting",
          tags: ["infra"],
          attachments: 1,
          settlement: "unpaid",
        }),
        decodeExpenseSummary({
          id: EXP_2,
          revision: 1,
          status: "incomplete",
          supplierContactId: null,
          supplierName: "Cafe Praha",
          supplierDocumentNumber: null,
          variableSymbol: null,
          issuedOn: null,
          total: BigDecimal.fromStringUnsafe("145.00"),
          currency: CZK,
          category: "Travel",
          tags: [],
          attachments: 1,
          settlement: "unpaid",
        }),
      ],
      (item) => item !== null,
    );

    expect(extractCategories(items)).toEqual(["Hosting", "Travel"]);
    expect(
      filterExpenses(items, { status: "incomplete", category: null, search: "" }),
    ).toHaveLength(1);
    expect(filterExpenses(items, { status: "all", category: "Hosting", search: "" })).toHaveLength(
      1,
    );
    expect(filterExpenses(items, { status: "all", category: null, search: "inv-99" })).toHaveLength(
      1,
    );
  });

  test("validates complete expense form and builds strict ExpenseFields payload", () => {
    const invalid = buildExpensePayload(emptyExpenseForm());
    expect(invalid.errors["total"]).toBe("required");

    const valid = buildExpensePayload({
      ...emptyExpenseForm(),
      supplierName: "CloudHost",
      supplierIco: "12345678",
      issuedOn: "2026-11-10",
      total: "1210,00",
      deductibilityMode: "partial",
      deductiblePercent: "80",
      vatRows: [{ id: "v1", treatment: "standard", base: "1000", vat: "210" }],
      tags: "infra, monthly",
    });
    expect(Rec.keys(valid.errors)).toHaveLength(0);
    expect(valid.payload.total).toEqual(BigDecimal.fromStringUnsafe("1210.00"));
    expect(valid.payload.deductibility).toEqual({ partial: 80 });
    expect(valid.payload.tags).toEqual(["infra", "monthly"]);

    const incomplete = buildExpensePayload({
      ...emptyExpenseForm(),
      status: "incomplete",
      issuedOn: "",
      total: "",
    });
    expect(Rec.keys(incomplete.errors)).toHaveLength(0);
  });

  test("a country-only edit keeps reduced self-assessment on services and EU goods", () => {
    for (const treatment of ["reverse_charge", "exempt_intra_eu_goods"] as const) {
      const vat = [
        {
          treatment,
          base: BigDecimal.fromStringUnsafe("100"),
          vat: BigDecimal.fromStringUnsafe("0"),
          selfAssessed: "reduced" as const,
        },
      ];
      const detail = decodeExpenseDetail({
        ...sampleExpenseView,
        total: BigDecimal.fromStringUnsafe("100"),
        vat,
      });
      if (detail === null) throw new Error("Missing expense");
      const form = expenseFormFromDetail(detail);
      const saved = buildExpensePayload({ ...form, supplierCountry: "IE" });
      expect(saved.errors).toEqual({});
      expect(saved.payload.vat).toEqual(vat);
      const changed = buildExpensePayload({
        ...form,
        vatRows: Arr.map(form.vatRows, (row) => ({ ...row, treatment: "standard" as const })),
      });
      expect(changed.payload.vat).toEqual([
        {
          treatment: "standard",
          base: BigDecimal.fromStringUnsafe("100"),
          vat: BigDecimal.fromStringUnsafe("0"),
        },
      ]);
    }
  });

  test("manual supplier country survives edits, normalizes, clears and rejects unknown codes", () => {
    const baseSupplier = sampleExpenseView.supplier ?? {
      contactId: null,
      name: null,
      ico: null,
      dic: null,
    };
    const detail = decodeExpenseDetail({
      ...sampleExpenseView,
      supplier: { ...baseSupplier, country: "CZ" },
    });
    if (detail === null) throw new Error("Missing expense");
    const form = expenseFormFromDetail(detail);
    const save = (supplierCountry: string) => buildExpensePayload({ ...form, supplierCountry });
    expect(form.supplierCountry).toBe("CZ");
    expect(save(" de ").payload.supplier).toMatchObject({ manual: { country: "DE" } });
    expect(save("").payload.supplier).toMatchObject({ manual: { country: null } });
    expect(save("ZZ").errors["supplier.manual.country"]).toBe("invalid_country");
  });

  test("an unrelated edit keeps the linked supplier", () => {
    const contactId = ContactId.make("01937c7a-0000-7000-8000-000000000201");
    const baseSupplier = sampleExpenseView.supplier ?? {
      contactId: null,
      name: null,
      ico: null,
      dic: null,
    };
    const detail = decodeExpenseDetail({
      ...sampleExpenseView,
      supplier: { ...baseSupplier, contactId, country: "CZ" },
    });
    if (detail === null) throw new Error("Missing expense");
    const form = expenseFormFromDetail(detail);
    expect(buildExpensePayload({ ...form, note: "Edited" }).payload.supplier).toEqual({
      contact: contactId,
    });
  });

  test("computes VAT breakdown difference, remaining amount, and attachment validation", () => {
    expect(
      vatBreakdownDifference("1210", [
        { id: "1", treatment: "standard", base: "1000", vat: "200" },
      ]),
    ).toBe(10);
    const expense = decodeExpenseDetail(sampleExpenseView);
    expect(expense === null ? null : remainingAmount(expense)).toBe("710.00");
    expect(validateAttachmentFile({ contentType: "application/pdf", size: 1024 })).toBeNull();
    expect(validateAttachmentFile({ contentType: "text/plain", size: 1024 })).toBe(
      "unsupported_type",
    );
    expect(validateAttachmentFile({ contentType: "image/jpeg", size: 25 * 1024 * 1024 })).toBe(
      "too_large",
    );
  });
});

function screenWithBack(
  props: Parameters<typeof uiShim.Screen>[0] & { readonly back?: boolean | (() => void) },
) {
  return (
    <div>
      {Predicate.isFunction(props.back) && (
        <button type="button" aria-label="Back" onClick={props.back} />
      )}
      {uiShim.Screen(props)}
    </div>
  );
}

describe("expenses screens and API/transfer integration", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  let losePaymentResponse = false;
  let rejectExpenseWrites = false;
  let paymentConfirmed = false;
  let paymentRemoved = false;
  let rejectPaymentRemoval = false;
  let expenseRevision = sampleExpenseView.revision;
  const requests: Array<{
    readonly method: string;
    readonly path: string;
    readonly idempotencyKey: string | null;
    readonly ifMatch: string | null;
    readonly body: string;
  }> = [];

  beforeAll(() => {
    installUiShim({
      Screen: screenWithBack,
    });
    server = Bun.serve({
      port: 0,
      fetch: (req) =>
        Effect.promise(() => req.text()).pipe(
          Effect.map((body) => {
            const url = new URL(req.url);
            requests.push({
              method: req.method,
              path: url.pathname + url.search,
              idempotencyKey: req.headers.get("idempotency-key"),
              ifMatch: req.headers.get("if-match"),
              body,
            });
            if (Str.endsWith("/get-session")(url.pathname)) {
              return Response.json({
                user: { id: "expenses-test-user", email: "expenses@example.test" },
              });
            }
            if (Str.endsWith("/expenses")(url.pathname) && req.method === "GET") {
              return Response.json({
                items: [
                  {
                    id: EXP_1,
                    revision: 3,
                    status: "complete",
                    supplierContactId: null,
                    supplierName: "CloudHost s.r.o.",
                    supplierDocumentNumber: "INV-2026-99",
                    variableSymbol: null,
                    issuedOn: "2026-11-10",
                    total: "1210.00",
                    currency: "CZK",
                    category: "Hosting",
                    tags: ["infra"],
                    attachments: 1,
                    settlement: "partially_paid",
                  },
                ],
                nextCursor: null,
              });
            }
            if (Str.endsWith("/expenses")(url.pathname) && req.method === "POST") {
              if (rejectExpenseWrites)
                return Response.json({ _tag: "Unavailable" }, { status: 503 });
              return Response.json({ ...sampleExpenseWire, id: EXP_2 }, { status: 201 });
            }
            if (Str.endsWith(`/expenses/${EXP_1}`)(url.pathname) && req.method === "GET") {
              return Response.json(
                paymentConfirmed
                  ? {
                      ...sampleExpenseWire,
                      revision: expenseRevision,
                      supplier: { ...sampleExpenseWire.supplier, name: "Refreshed supplier" },
                    }
                  : { ...sampleExpenseWire, revision: expenseRevision },
              );
            }
            if (Str.endsWith(`/expenses/${EXP_1}`)(url.pathname) && req.method === "PATCH") {
              expenseRevision = 4;
              return Response.json({ ...sampleExpenseWire, revision: 4, note: "Updated note" });
            }
            if (Str.endsWith(`/expenses/${EXP_1}/payments`)(url.pathname) && req.method === "GET") {
              return Response.json([
                {
                  id: PAY_1,
                  revision: 1,
                  target: { expense: EXP_1 },
                  amount: { amount: "500.00", currency: "CZK" },
                  paidOn: "2026-11-12",
                  method: "bank_transfer",
                  note: paymentNote(),
                  taxDocument: null,
                  bankMovementId: null,
                  createdAt: "2026-11-12T09:00:00Z",
                },
              ]);
            }
            if (Str.endsWith("/payments")(url.pathname) && req.method === "POST") {
              if (losePaymentResponse) {
                losePaymentResponse = false;
                return new Response("{", {
                  status: 201,
                  headers: { "content-type": "application/json" },
                });
              }
              paymentConfirmed = true;
              return Response.json(
                {
                  payment: {
                    id: "01937c7a-0000-7000-8000-000000000302",
                    revision: 1,
                    target: { expense: EXP_1 },
                    amount: { amount: "710.00", currency: "CZK" },
                    paidOn: "2026-11-24",
                    method: "bank_transfer",
                    note: null,
                    taxDocument: null,
                    bankMovementId: null,
                    createdAt: "2026-11-24T10:00:00Z",
                  },
                  settlement: "paid",
                  issued: [],
                },
                { status: 201 },
              );
            }
            if (Str.endsWith(`/payments/${PAY_1}/remove`)(url.pathname) && req.method === "POST") {
              if (rejectPaymentRemoval) {
                return Response.json(
                  { _tag: "NotFound", entity: "Payment", id: PAY_1 },
                  { status: 404 },
                );
              }
              paymentRemoved = true;
              return new Response(null, { status: 204 });
            }
            return Response.json({ _tag: "NotFound", entity: "Expense" }, { status: 404 });
          }),
          Effect.runPromise,
        ),
    });
  });

  afterEach(async () => {
    expenseRouteParams = {};
    losePaymentResponse = false;
    paymentConfirmed = false;
    paymentRemoved = false;
    rejectPaymentRemoval = false;
    expenseRevision = sampleExpenseView.revision;
    await root.render(null);
    await tokenStore.clear();
  });

  afterAll(() => {
    server.stop(true);
    restoreRealUi();
  });

  const paymentNote = () => {
    if (paymentRemoved) return "Payment after removal";
    return paymentConfirmed ? "Refreshed payments" : "Deposit";
  };

  const within = (node: ReactElement, workspace = WORKSPACE, signIn = false) => {
    const content = signIn ? <SignedInFixture>{node}</SignedInFixture> : node;
    return (
      <TestProviders overlay={recordedOverlay()}>
        <SessionProvider origin={server.url.origin}>
          <ApiProvider token="tok" origin={server.url.origin}>
            <WorkspaceProvider
              workspace={workspace}
              workspaces={[workspace]}
              reload={() => undefined}
            >
              {content}
            </WorkspaceProvider>
          </ApiProvider>
        </SessionProvider>
      </TestProviders>
    );
  };

  const waitForScreen = (check: () => boolean, label = "condition") =>
    waitForRender({ check, attempts: 100, label });

  const element = (id: string) =>
    root.container().querySelector<HTMLElement>(`[data-testid="${id}"]`);

  const press = async (id: string) => {
    const target = element(id);
    if (target === null) throw new Error(`Missing interactive element ${id}`);
    await act(async () => target.click());
  };

  test("screens render expected controls and copy via hostTree", () => {
    const listText = allText(hostTree(<ExpensesListScreen />, within));
    expect(listText).toContain("Expenses");
    expect(listText).toContain("Complete");
    expect(listText).toContain("Incomplete");

    const editorText = allText(
      hostTree(<ExpenseDetailScreen expenseId="new" initialMode="edit" />, within),
    );
    expect(editorText).toContain("New expense");
    expect(editorText).toContain("VAT deductibility");
    expect(editorText).toContain("VAT breakdown");
  });

  test("a signed-in writer can open the capture pickers", async () => {
    const fakePicker: ReceiptPicker = {
      takePhoto: async () => ({ _tag: "Cancelled" }),
      pickFromGallery: async () => ({ _tag: "Cancelled" }),
      pickDocument: async () => ({ _tag: "Cancelled" }),
    };
    await tokenStore.write("expenses-test-session");
    await root.render(within(<ExpenseCaptureScreen picker={fakePicker} />, WORKSPACE, true));
    await waitForScreen(() => Str.includes("Choose file")(root.container().textContent ?? ""));
    const captureText = root.container().textContent ?? "";
    expect(captureText).toContain("Capture receipt");
    expect(captureText).toContain("Take photo");
    expect(captureText).toContain("Choose from gallery");
    expect(captureText).toContain("Choose file");
  });

  test("the edit deep link keeps accountants in read mode with attachment access", async () => {
    const readOnly = { ...WORKSPACE, role: "accountant" } as const;
    expenseRouteParams = { id: EXP_1, mode: "edit" };
    await root.render(within(<ExpenseRoute />, readOnly));
    await waitForScreen(() => element(`attachment-open-${ATT_1}`) !== null);
    expect(element(`attachment-share-${ATT_1}`)).not.toBeNull();
    expect(element("expense-save")).toBeNull();
    expect(element("expense-add-attachment")).toBeNull();
    expect(element("expense-record-payment-toggle")).toBeNull();
    expect(root.container().querySelector('[aria-label="Edit"]')).toBeNull();
    expect(root.container().querySelector('[aria-label="Delete"]')).toBeNull();

    expenseRouteParams = { id: "new", mode: "edit" };
    await root.render(within(<ExpenseRoute />, readOnly));
    expect(root.container().textContent).toContain("Your role does not allow this action.");
    expect(element("expense-save")).toBeNull();
  });

  test("retries expense payment submission with the same request key", async () => {
    requests.length = 0;
    losePaymentResponse = true;
    await tokenStore.write("expenses-test-session");
    await root.render(within(<ExpenseDetailScreen expenseId={EXP_1} />, WORKSPACE, true));
    await waitForScreen(() => element("expense-record-payment-toggle") !== null);
    await press("expense-record-payment-toggle");
    await press("expense-record-payment-submit");
    await waitForScreen(() => Str.includes("Please try again")(root.container().textContent ?? ""));
    await press("expense-record-payment-submit");
    await waitForScreen(() => {
      const content = root.container().textContent ?? "";
      return (
        Str.includes("Refreshed supplier")(content) && Str.includes("Refreshed payments")(content)
      );
    });
    expect(element("expense-record-payment-submit")).toBeNull();

    const attempts = Arr.filter(
      requests,
      ({ path, method }) => Str.endsWith("/payments")(path) && method === "POST",
    );
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.idempotencyKey).toBeTruthy();
    expect(attempts[1]?.idempotencyKey).toBe(attempts[0]?.idempotencyKey);
  });

  const pressRemovePayment = async () => {
    await waitForScreen(() => Str.includes("Deposit")(root.container().textContent ?? ""));
    const target = Arr.findFirst(
      Arr.fromIterable(root.container().querySelectorAll<HTMLElement>('[aria-label="Remove"]')),
      (button) => Str.includes("Deposit")(button.parentElement?.textContent ?? ""),
    );
    if (target._tag === "None") throw new Error("Missing payment remove button");
    await act(async () => target.value.click());
  };

  const removalRequests = () =>
    Arr.filter(
      requests,
      ({ path, method }) => Str.endsWith(`/payments/${PAY_1}/remove`)(path) && method === "POST",
    );

  test("removes an expense payment with the default reason and reloads the payments", async () => {
    requests.length = 0;
    await tokenStore.write("expenses-test-session");
    await root.render(within(<ExpenseDetailScreen expenseId={EXP_1} />, WORKSPACE, true));
    await pressRemovePayment();
    await waitForScreen(() =>
      Str.includes("Payment after removal")(root.container().textContent ?? ""),
    );

    const attempts = removalRequests();
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.body).toBe(`{"reason":"Removed from mobile app"}`);
  });

  test("keeps the payment and shows the server error when removal fails", async () => {
    requests.length = 0;
    rejectPaymentRemoval = true;
    await tokenStore.write("expenses-test-session");
    await root.render(within(<ExpenseDetailScreen expenseId={EXP_1} />, WORKSPACE, true));
    await pressRemovePayment();
    await waitForScreen(() => removalRequests().length === 1);
    await waitForScreen(() =>
      Str.includes("This item does not exist or was removed.")(
        root.container().querySelector('[role="alert"]')?.textContent ?? "",
      ),
    );

    expect(root.container().textContent).toContain("Deposit");
    expect(root.container().textContent).not.toContain("Payment after removal");
  });

  test("entering edit mode preserves the mounted detail screen", async () => {
    await root.render(within(<ExpenseDetailScreen expenseId={EXP_1} />));
    await waitForScreen(() => root.container().querySelector('[aria-label="Edit"]') !== null);
    const screen = root.container().querySelector("h1")?.parentElement;
    const edit = root.container().querySelector<HTMLButtonElement>('[aria-label="Edit"]');
    expect(screen).toBeDefined();
    expect(edit).not.toBeNull();

    await act(async () => edit?.click());

    expect(element("expense-save")).toBeNull();
    expect(element("expense-total")).not.toBeNull();
    expect(root.container().querySelector("h1")?.parentElement === screen).toBe(true);
  });

  test("keeps the expense edit revision pinned across a reactive cache refresh", async () => {
    const expenseId = ExpenseId.make("01937c7a-0000-7000-8000-000000000121");
    let revision = 3;
    let rejectReload = false;
    let failedReads = 0;
    const writes: Array<{
      readonly method: string;
      readonly ifMatch: string | null;
      readonly body: string;
    }> = [];
    const localServer = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (Str.endsWith("/get-session")(path)) {
          return Response.json({
            user: { id: "expense-revision-user", email: "expense-revision@example.test" },
            session: { id: "expense-revision-session" },
          });
        }
        if (req.method === "GET" && Str.endsWith("/expenses")(path)) {
          return Response.json({ items: [], nextCursor: null });
        }
        if (req.method === "GET" && Str.endsWith(`/expenses/${expenseId}`)(path)) {
          if (rejectReload) {
            failedReads += 1;
            return new Response(null, { status: 503 });
          }
          let category = "Server category";
          if (revision === 3) category = "Hosting";
          else if (revision === 4) category = "Remote category";
          return Response.json({
            ...sampleExpenseWire,
            id: expenseId,
            revision,
            category,
            note: revision === 3 ? sampleExpenseWire.note : "Remote note",
            attachments: Arr.map(sampleExpenseWire.attachments, (attachment) => ({
              ...attachment,
              expenseId,
            })),
          });
        }
        if (req.method === "GET" && Str.endsWith("/payments")(path)) {
          return Response.json([]);
        }
        if (req.method === "PATCH") {
          writes.push({
            method: req.method,
            ifMatch: req.headers.get("if-match"),
            body: await req.text(),
          });
          return Response.json(
            { _tag: "PreconditionFailed", currentRevision: revision },
            { status: 412 },
          );
        }
        if (req.method === "GET" && Str.endsWith("/changes")(path)) {
          return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
        }
        return Response.json({ _tag: "NotFound" }, { status: 404 });
      },
    });

    try {
      await tokenStore.write("expense-revision-session");
      const clients: MountedExpenseApi = {};
      await root.render(
        <TestProviders>
          <SessionProvider origin={localServer.url.origin}>
            <ApiProvider token="tok" origin={localServer.url.origin}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <ExpensesProbe
                  key="expense-api"
                  workspaceId={WS_ID}
                  onReady={(client) => {
                    clients.current = client;
                  }}
                />
                <ExpenseDetailScreen
                  key="expense-detail"
                  expenseId={expenseId}
                  initialMode="edit"
                />
                <ExpenseRevisionProbe workspaceId={WS_ID} expenseId={expenseId} />
              </WorkspaceProvider>
            </ApiProvider>
          </SessionProvider>
        </TestProviders>,
      );

      const categoryInput = () =>
        root.container().querySelector<HTMLInputElement>('input[value="Hosting"]');
      const expenseTotal = () =>
        root.container().querySelector<HTMLInputElement>('[data-testid="expense-total"]');
      await waitForScreen(
        () => expenseTotal() !== null && categoryInput() !== null,
        "expense form",
      );
      const category = categoryInput();
      if (category === null) throw new Error("Missing expense category input");
      const note = root
        .container()
        .querySelector<HTMLInputElement>('input[value="November server bill"]');
      if (note === null) throw new Error("Missing expense note input");

      await act(() => {
        reactEventHandler(category, "onChange")({ target: { value: "Supplies" } });
      });
      const api = clients.current;
      if (api === undefined) throw new Error("Expense API did not mount");
      revision = 4;
      const refreshed = await api.store((store) =>
        store
          .get({
            collection: "expenses",
            workspaceId: WS_ID,
            id: expenseId,
            policy: "networkFirst",
          })
          .pipe(Effect.map((got) => got.value)),
      );
      expect(refreshed._tag).toBe("Ok");
      await waitForScreen(
        () =>
          root.container().querySelector('[data-testid="expense-revision"]')?.textContent === "4",
        "reactive expense revision",
      );
      await Effect.runPromise(Effect.sleep(850));
      await waitForScreen(() => writes.length === 1, "expense edit save");

      expect(writes[0]?.ifMatch).toBe('"3"');
      expect(writes[0]?.body).toContain('"category":"Supplies"');
      expect(writes[0]?.body).toContain('"note":"November server bill"');
      expect(category.value).toBe("Supplies");
      expect(note.value).toBe("November server bill");
      await waitForScreen(() => element("autosave-reload") !== null, "expense conflict");
      rejectReload = true;
      await press("autosave-reload");
      await waitForScreen(() => failedReads > 0, "offline reload");
      expect(element("autosave-reload")).not.toBeNull();
      expect(category.value).toBe("Supplies");
      rejectReload = false;
      revision = 5;
      await press("autosave-reload");
      await waitForScreen(() => element("autosave-reload") === null, "validated reload");
      expect(category.value).toBe("Server category");
      expect(note.value).toBe("Remote note");
    } finally {
      localServer.stop(true);
    }
  });

  test("expense list rebuilds only loaded pages after cache changes", async () => {
    const userId = await Effect.runPromise(uuidV7);
    let revision = 1;
    let offline = true;
    let removedPageTwoRow = false;
    let firstPageEnds = false;
    const rows = Arr.makeBy(350, (index) => {
      const number = index + 101;
      return {
        id: `01937c7a-0000-7000-8000-${Str.padStart(12, "0")(String(number))}`,
        status: "complete" as const,
        supplierContactId: null,
        supplierName: `Vendor${number}`,
        supplierDocumentNumber: `INV-${number}`,
        variableSymbol: null,
        issuedOn: "2026-11-10",
        total: "1210.00",
        currency: "CZK",
        category: "Hosting",
        tags: ["infra"],
        attachments: 0,
        settlement: "unpaid",
      };
    });
    const localServer = Bun.serve({
      port: 0,
      fetch: (req) => {
        const url = new URL(req.url);
        if (Str.endsWith("/get-session")(url.pathname)) {
          return Response.json({
            user: { id: userId, email: "expense-list@example.test" },
            session: { id: "expense-list-session" },
          });
        }
        if (req.method === "GET" && Str.endsWith("/expenses")(url.pathname)) {
          if (offline) return new Response(null, { status: 503 });
          const visible = removedPageTwoRow
            ? Arr.filter(rows, (row) => row.supplierName !== "Vendor151")
            : rows;
          const page = Number(url.searchParams.get("cursor") ?? "0");
          const start = page * 50;
          const items = Arr.map(visible.slice(start, start + 50), (row) => ({
            ...row,
            revision,
            supplierDocumentNumber:
              row.supplierName === "Vendor101"
                ? `First-page-v${revision}`
                : row.supplierDocumentNumber,
          }));
          const hasNext = start + 50 < visible.length;
          const nextCursor = !(page === 0 && firstPageEnds) && hasNext ? String(page + 1) : null;
          return Response.json({
            items,
            nextCursor,
          });
        }
        if (req.method === "GET" && Str.endsWith("/changes")(url.pathname)) {
          if (offline) return new Response(null, { status: 503 });
          return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
        }
        return Response.json({ _tag: "NotFound" }, { status: 404 });
      },
    });

    try {
      await tokenStore.write("expense-list-session");
      const clients: MountedExpenseApi = {};
      await root.render(
        <TestProviders>
          <SessionProvider origin={localServer.url.origin}>
            <ApiProvider token="tok" origin={localServer.url.origin}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <SignedInFixture>
                  <ExpensesListScreen key="expense-list" />
                  <CaptureApi key="expense-api" clients={clients} />
                </SignedInFixture>
              </WorkspaceProvider>
            </ApiProvider>
          </SessionProvider>
        </TestProviders>,
      );

      await waitForScreen(
        () => Str.includes("Try again")(root.container().textContent ?? ""),
        "offline first read",
      );
      const api = clients.current;
      if (api === undefined) throw new Error("Expense list API did not mount");
      offline = false;
      // A cold foreground read has no checkpoint. Reconnect commits the first page via sync.
      const recovered = await api.session((session) => session.sync(WS_ID));
      expect(recovered._tag).toBe("Ok");
      const rowsInView = () =>
        root.container().querySelectorAll('[data-testid^="expense-row-"]').length;
      const loadMore = () =>
        Arr.findFirst(
          [...root.container().querySelectorAll("button")],
          (button) => button.textContent === "Load more",
        );
      await waitForScreen(
        () => rowsInView() === 50 && Option.isSome(loadMore()),
        "expense page one",
      );
      const search = (value: string) =>
        act(() => {
          const input = root
            .container()
            .querySelector<HTMLInputElement>('[data-testid="expenses-search"]');
          reactEventHandler(input, "onChange")({ target: { value } });
        });
      await search("Vendor151");
      expect(rowsInView()).toBe(0);
      expect(root.container().textContent).not.toContain("No results match your filters");
      expect(Option.isSome(loadMore())).toBe(true);
      const refresh = Arr.findFirst(
        [...root.container().querySelectorAll("button")],
        (button) => button.textContent === "Refresh screen",
      );
      await act(() => {
        Option.getOrThrow(loadMore()).click();
        // Supersede the append before its cache read resolves.
        Option.getOrThrow(refresh).click();
      });
      await waitForScreen(() => rowsInView() === 1, "match on expense page two");
      expect(root.container().textContent).toContain("Vendor151");
      await search("");
      await waitForScreen(() => rowsInView() === 100, "expense page two");

      const refreshFirstPage = async (nextRevision: number) => {
        revision = nextRevision;
        const refreshed = await api.store((store) =>
          store
            .list({
              collection: "expenses",
              workspaceId: WS_ID,
              query: {},
              policy: "networkFirst",
            })
            .pipe(Effect.map((listed) => listed.value)),
        );
        expect(refreshed._tag).toBe("Ok");
        await waitForScreen(
          () => Str.includes(`First-page-v${nextRevision}`)(root.container().textContent ?? ""),
          `expense page one revision ${nextRevision}`,
        );
        expect(rowsInView()).toBe(100);
        expect(root.container().textContent).not.toContain("Vendor201");
      };
      await refreshFirstPage(2);
      await refreshFirstPage(3);
      await refreshFirstPage(4);

      removedPageTwoRow = true;
      revision = 5;
      const refreshedPageTwo = await api.store((store) =>
        store
          .list({
            collection: "expenses",
            workspaceId: WS_ID,
            query: { cursor: "1" },
            policy: "networkFirst",
          })
          .pipe(Effect.map((listed) => listed.value)),
      );
      expect(refreshedPageTwo._tag).toBe("Ok");
      await waitForScreen(() => !Str.includes("Vendor151")(root.container().textContent ?? ""));

      firstPageEnds = true;
      revision = 6;
      const shorter = await api.store((store) =>
        store
          .list({ collection: "expenses", workspaceId: WS_ID, query: {}, policy: "networkFirst" })
          .pipe(Effect.map((listed) => listed.value)),
      );
      expect(shorter._tag).toBe("Ok");
      await waitForScreen(() => Option.isNone(loadMore()));

      firstPageEnds = false;
      revision = 7;
      const longer = await api.store((store) =>
        store
          .list({ collection: "expenses", workspaceId: WS_ID, query: {}, policy: "networkFirst" })
          .pipe(Effect.map((listed) => listed.value)),
      );
      expect(longer._tag).toBe("Ok");
      await waitForScreen(() => Option.isSome(loadMore()));
      expect(rowsInView()).toBe(50);
    } finally {
      localServer.stop(true);
    }
  });

  test("end-to-end API + Transfer runtime loads, edits, pays, uploads and downloads attachments", async () => {
    installFakeTransfer(transferFake);
    transferFake.uploads.length = 0;
    transferFake.downloads.length = 0;
    transferFake.opened.length = 0;
    requests.length = 0;

    interface ClientRefs {
      current?: { readonly api: ApiRunner; readonly transfer: ReturnType<typeof useTransfer> };
    }
    const clients: ClientRefs = {};
    let loadedCount = 0;

    await tokenStore.write("expenses-test-session");
    await root.render(
      within(
        <ExpensesProbe
          workspaceId={WS_ID}
          onReady={(a, tr, count) => {
            clients.current = { api: a, transfer: tr };
            loadedCount = count;
          }}
        />,
        WORKSPACE,
        true,
      ),
    );
    await Effect.runPromise(eventually(() => loadedCount === 1 && clients.current !== undefined));
    expect(loadedCount).toBe(1);

    if (clients.current === undefined) throw new Error("Expense client did not mount");
    const { api, transfer } = clients.current;

    // Edit with If-Match
    const editPayload = buildExpensePayload({
      ...emptyExpenseForm(),
      supplierName: "CloudHost s.r.o.",
      issuedOn: "2026-11-10",
      total: "1210.00",
      note: "Updated note",
    });
    const edited = await api.store((store) =>
      store.write("expenses.edit", {
        workspaceId: WS_ID,
        expenseId: EXP_1,
        expectedRevision: 3,
        payload: editPayload.payload,
      }),
    );
    expect(edited._tag).toBe("Ok");
    expect(
      edited._tag === "Ok" && edited.value._tag === "Confirmed"
        ? decodeExpenseDetail(edited.value.value)?.revision
        : undefined,
    ).toBe(4);
    expect(Arr.some(requests, (r) => r.method === "PATCH" && r.ifMatch === '"3"')).toBe(true);

    // Record expense & upload receipt via Transfer
    const key = await Effect.runPromise(uuidV7);
    const created = await api.store((store) =>
      store.recordForCapture({
        params: { workspaceId: WS_ID },
        headers: idempotencyHeaders(key),
        payload: { status: "incomplete", currency: CZK },
      }),
    );
    expect(created._tag).toBe("Ok");
    expect(Arr.some(requests, (r) => r.method === "POST" && r.idempotencyKey === key)).toBe(true);

    const up = await transfer.upload({
      path: `/workspaces/${WS_ID}/expenses/${EXP_2}/attachments`,
      file: {
        ref: fileUriRef("file:///tmp/receipt.jpg"),
        name: "receipt.jpg",
        contentType: "image/jpeg",
        size: 4096,
        sha256: "abc",
      },
    });
    expect(up._tag).toBe("Ok");
    expect(transferFake.uploads).toHaveLength(1);

    // Download & open attachment via Transfer
    const dl = await transfer.download({
      path: `/workspaces/${WS_ID}/expenses/${EXP_1}/attachments/${ATT_1}`,
      filename: "receipt-nov.pdf",
      contentType: "application/pdf",
    });
    expect(dl._tag).toBe("Ok");
    if (dl._tag === "Ok") {
      await transfer.open(dl.value);
    }
    expect(transferFake.downloads).toHaveLength(1);
    expect(transferFake.opened).toHaveLength(1);

    // List payments & record payment
    const paymentsRes = await api.run((c) =>
      c.payments.listForExpense({ params: { workspaceId: WS_ID, expenseId: EXP_1 } }),
    );
    expect(paymentsRes._tag).toBe("Ok");
    const firstPayment = paymentsRes._tag === "Ok" ? paymentsRes.value[0] : undefined;
    expect(firstPayment !== undefined ? decodePayment(firstPayment)?.note : undefined).toBe(
      "Deposit",
    );

    const failTransfer = fakeTransfer({
      upload: () => ({ _tag: "Err", error: UiError.offline }),
    });
    const failedUp = await failTransfer.upload({
      path: `/workspaces/${WS_ID}/expenses/${EXP_2}/attachments`,
      file: {
        ref: fileUriRef("file:///tmp/receipt.jpg"),
        name: "receipt.jpg",
        contentType: "image/jpeg",
        size: 100,
        sha256: "abc",
      },
    });
    expect(failedUp._tag).toBe("Err");
  });

  test("the open expense editor uses its replayed revision for the next edit", async () => {
    const network = reconnectNetwork();
    const writes = () =>
      Arr.filter(
        requests,
        (request) => request.method === "PATCH" && Str.endsWith(`/expenses/${EXP_1}`)(request.path),
      );
    const input = (value: string) =>
      root.container().querySelector<HTMLInputElement>(`input[value="${value}"]`);
    const edit = (previous: string, value: string) =>
      act(() => {
        const field = input(previous);
        reactEventHandler(field, "onChange")({ target: { value } });
        field?.focus();
        field?.blur();
      });
    // Use a fresh session so a cached detail cannot render during another session's startup drain.
    const api = makeSessionApiRunner({
      origin: server.url.origin,
      credentials: sessionCookie,
      acceptLanguage: () => "en",
      userId: "expense-reconnect",
    });
    try {
      requests.length = 0;
      await root.render(
        within(
          <ApiContext.Provider value={api}>
            <ExpenseDetailScreen expenseId={EXP_1} initialMode="edit" />
          </ApiContext.Provider>,
        ),
      );
      await waitForScreen(() => input("Hosting") !== null, "expense editor");
      network.disconnect();
      await edit("Hosting", "Travel");
      await waitForScreen(
        () => Str.includes("Waiting to sync")(root.container().textContent ?? ""),
        "offline edit",
      );
      expect(writes()).toHaveLength(0);
      await network.reconnect();
      await waitForScreen(
        () =>
          writes().length === 1 &&
          !Str.includes("Waiting to sync")(root.container().textContent ?? ""),
        "expense acknowledged",
      );
      await edit("Travel", "Printing");
      await waitForScreen(() => writes().length === 2, "next expense edit");
      expect(Arr.map(writes(), (request) => request.ifMatch)).toEqual(['"3"', '"4"']);
      expect(writes()[1]?.body).toContain('"category":"Printing"');
    } finally {
      network.restore();
      await root.render(null);
      await api.dispose();
    }
  });

  test("reopens a queued expense after restart and chains its next edit without another create", async () => {
    rejectExpenseWrites = true;
    const offline = spyOn(Network, "getNetworkStateAsync").mockResolvedValue({
      isConnected: false,
    });
    const clients: MountedExpenseApi = {};
    const mount = (node: ReactElement) =>
      root.render(
        within(
          <>
            <CaptureApi clients={clients} />
            {node}
          </>,
          WORKSPACE,
          true,
        ),
      );
    const input = () =>
      root.container().querySelector<HTMLInputElement>('[data-testid="expense-total"]');
    const edit = async (value: string) => {
      await act(() => reactEventHandler(input(), "onChange")({ target: { value } }));
      await act(() => {
        input()?.focus();
        input()?.blur();
      });
      await waitForScreen(
        () => Str.includes("Waiting to sync")(root.container().textContent ?? ""),
        "queued save",
      );
    };
    const pending = async () => {
      const result = await clients.current?.store((store) =>
        store.outbox({ _tag: "Workspace", workspaceId: WS_ID }),
      );
      if (result?._tag !== "Ok") throw new Error("Missing outbox");
      return result.value;
    };
    try {
      await tokenStore.write("expenses-test-session");
      await mount(<ExpenseDetailScreen expenseId="new" />);
      await waitForScreen(() => input() !== null);
      await edit("123.45");
      const [create] = await pending();
      if (create?.kind !== "expenses.record") throw new Error("Missing expense create");
      await root.render(null);
      await mount(<ExpensesListScreen />);
      await waitForScreen(() => Str.includes("123.45")(root.container().textContent ?? ""));
      await mount(<ExpenseDetailScreen expenseId="new" pendingId={create.id} />);
      await waitForScreen(() => input()?.value === "123.45");
      await act(() => reactEventHandler(input(), "onChange")({ target: { value: "678.90" } }));
      await act(() => {
        input()?.focus();
        input()?.blur();
      });
      await waitForScreen(
        () => Str.includes("678.9")(root.container().textContent ?? ""),
        "pending edit",
      );
      const rows = await pending();

      expect(Arr.map(rows, (row) => row.kind)).toEqual(["expenses.record", "expenses.edit"]);
      expect(rows[1]).toMatchObject({
        target: { _tag: "Pending", intentId: create.id },
        expectedRevision: null,
        payload: { total: "678.9" },
      });
      await root.render(null);
      await mount(<ExpenseDetailScreen expenseId="new" pendingId={create.id} />);
      await waitForScreen(() => input()?.value === "678.9");
    } finally {
      await clients.current?.session((session) => session.signOut("discardUnsynced"));
      rejectExpenseWrites = false;
      offline.mockRestore();
    }
  });

  test("new expense routes trailing edit to PATCH without duplicate POST", async () => {
    const calls: Array<{
      readonly method: string;
      readonly path: string;
      readonly ifMatch: string | null;
    }> = [];
    let releasePost: (() => void) | null = null;
    let rev = 1;

    const localServer = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (Str.endsWith("/get-session")(path)) {
          return Response.json({
            user: { id: "expenses-test-user", email: "expenses@example.test" },
            session: { id: "s1" },
          });
        }
        calls.push({ method: req.method, path, ifMatch: req.headers.get("if-match") });
        if (req.method === "POST" && Str.endsWith("/expenses")(path)) {
          const gate = Promise.withResolvers<void>();
          releasePost = gate.resolve;
          await gate.promise;
          return Response.json({ ...sampleExpenseWire, id: EXP_2, revision: rev }, { status: 201 });
        }
        if (req.method === "PATCH") {
          rev += 1;
          return Response.json({ ...sampleExpenseWire, id: EXP_2, revision: rev });
        }
        if (req.method === "GET" && Str.endsWith("/changes")(path)) {
          return Response.json({ changes: [], nextCursor: "0", hasMore: false, tag: "feed-v1" });
        }
        return Response.json({ _tag: "NotFound" }, { status: 404 });
      },
    });

    try {
      await tokenStore.write("expenses-test-session");
      await root.render(
        <TestProviders>
          <SessionProvider origin={localServer.url.origin}>
            <ApiProvider token="tok" origin={localServer.url.origin}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <ExpenseDetailScreen expenseId="new" />
              </WorkspaceProvider>
            </ApiProvider>
          </SessionProvider>
        </TestProviders>,
      );

      const totalInput = () =>
        root.container().querySelector<HTMLInputElement>('[data-testid="expense-total"]');
      await waitForScreen(() => totalInput() !== null, "expense total input");

      await act(() => {
        reactEventHandler(totalInput(), "onChange")({ target: { value: "100" } });
      });
      await Effect.runPromise(Effect.sleep(800));
      await waitForScreen(() => releasePost !== null, "expense POST start");

      // Trailing edit while POST is still in-flight.
      await act(() => {
        reactEventHandler(totalInput(), "onChange")({ target: { value: "200" } });
      });
      await act(() => {
        releasePost?.();
      });
      const writes = () =>
        Arr.filter(calls, (call) => call.method === "POST" || call.method === "PATCH");
      await waitForScreen(() => writes().length === 2, "expense POST and trailing PATCH");

      expect(writes()[0]?.method).toBe("POST");
      expect(writes()[1]).toEqual({
        method: "PATCH",
        path: `/api/v1/workspaces/${WS_ID}/expenses/${EXP_2}`,
        ifMatch: '"1"',
      });
      const prefix = `/api/v1/workspaces/${WS_ID}/`;
      await waitForScreen(
        () => Arr.some(calls, (call) => call.method === "GET" && call.path === `${prefix}changes`),
        "post-write delta read",
      );
      // Bootstrap may open the change stream and refresh preferences and Workspace lookups.
      const reads = [
        "/api/v1/me/preferences",
        ...Arr.map(
          [
            "changes",
            "changes/stream",
            "lookups",
            "contacts",
            "documents",
            "expenses",
            "price-list-items",
            "bank-movements",
          ],
          (name) => prefix + name,
        ),
      ];
      expect(
        Arr.filter(calls, (call) => call.method === "GET" && !reads.includes(call.path)),
      ).toEqual([]);
      expect(writes()).toHaveLength(2);
    } finally {
      localServer.stop(true);
    }
  });

  test("existing expense uses updated If-Match on trailing edit and stays in edit mode when back flush fails", async () => {
    const ifMatches: Array<string | null> = [];
    let releaseFirstPatch: (() => void) | null = null;
    let failNextPatch = false;
    let rev = 3;

    const localServer = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (req.method === "GET" && Str.endsWith(`/expenses/${EXP_1}`)(path)) {
          return Response.json({ ...sampleExpenseWire, revision: rev });
        }
        if (req.method === "GET" && Str.endsWith("/payments")(path)) {
          return Response.json([]);
        }
        if (req.method === "PATCH") {
          ifMatches.push(req.headers.get("if-match"));
          if (ifMatches.length === 1) {
            const gate = Promise.withResolvers<void>();
            releaseFirstPatch = gate.resolve;
            await gate.promise;
          }
          if (failNextPatch) {
            failNextPatch = false;
            return Response.json({ _tag: "Unavailable" }, { status: 503 });
          }
          rev += 1;
          return Response.json({ ...sampleExpenseWire, revision: rev });
        }
        return Response.json({ _tag: "NotFound" }, { status: 404 });
      },
    });

    try {
      await root.render(
        <TestProviders>
          <SignedInTestSession origin={localServer.url.origin}>
            <ApiProvider token="tok" origin={localServer.url.origin}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <ExpenseDetailScreen expenseId={EXP_1} initialMode="edit" />
              </WorkspaceProvider>
            </ApiProvider>
          </SignedInTestSession>
        </TestProviders>,
      );

      const totalInput = () =>
        root.container().querySelector<HTMLInputElement>('[data-testid="expense-total"]');
      await waitForScreen(() => totalInput()?.value === "1210");

      await act(() => {
        reactEventHandler(totalInput(), "onChange")({ target: { value: "1300.00" } });
      });
      await Effect.runPromise(Effect.sleep(800));
      await waitForScreen(() => releaseFirstPatch !== null);

      await act(() => {
        reactEventHandler(totalInput(), "onChange")({ target: { value: "1400.00" } });
      });
      await act(() => {
        releaseFirstPatch?.();
      });
      await waitForScreen(() => ifMatches.length === 2);
      expect(ifMatches).toEqual(['"3"', '"4"']);

      // The server records If-Match before the client applies the response.
      const saved = () => Str.includes("Saved")(root.container().textContent ?? "");
      await waitForRender({ check: saved, attempts: 100, label: "trailing save" });

      // Back while dirty when flush fails -> stays in edit mode.
      failNextPatch = true;
      await act(() => {
        reactEventHandler(totalInput(), "onChange")({ target: { value: "1500.00" } });
      });
      const backBtn = () =>
        root.container().querySelector<HTMLButtonElement>('[aria-label="Back"]');
      await act(() => {
        backBtn()?.click();
      });
      await waitForScreen(() => ifMatches.length === 3);
      await waitForScreen(() => Str.includes("Try again")(root.container().textContent ?? ""));
      expect(totalInput()).not.toBeNull();

      // Retry succeeds, then Back switches to view mode.
      const retryBtn = Arr.findFirst(
        Arr.fromIterable(root.container().querySelectorAll("button")),
        (b) => b.textContent === "Try again",
      );
      await act(() => {
        if (retryBtn._tag === "Some") retryBtn.value.click();
      });
      await waitForScreen(() => ifMatches.length === 4);
      await waitForRender({ check: saved, attempts: 100, label: "retry save" });
      expect(root.container().textContent).not.toContain("Try again");
      await act(() => {
        backBtn()?.click();
      });
      await waitForScreen(() => totalInput() === null);
    } finally {
      localServer.stop(true);
    }
  });

  test("expense date typing coalesces intermediate web date values and allows clearing draft issuedOn", async () => {
    const patchedDates: Array<string> = [];
    let rev = 3;

    const localServer = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (req.method === "GET" && Str.endsWith(`/expenses/${EXP_1}`)(path)) {
          return Response.json({ ...sampleExpenseWire, revision: rev });
        }
        if (req.method === "GET" && Str.endsWith("/payments")(path)) {
          return Response.json([]);
        }
        if (req.method === "PATCH") {
          const body = await req.text();
          const match = ISSUED_ON_PATCH_RE.exec(body);
          if (match?.[1] !== undefined) patchedDates.push(match[1]);
          rev += 1;
          return Response.json({ ...sampleExpenseWire, revision: rev });
        }
        return Response.json({ _tag: "NotFound" }, { status: 404 });
      },
    });

    try {
      await root.render(
        <TestProviders>
          <SignedInTestSession origin={localServer.url.origin} token="tok">
            <ApiProvider token="tok" origin={localServer.url.origin}>
              <WorkspaceProvider
                workspace={WORKSPACE}
                workspaces={[WORKSPACE]}
                reload={() => undefined}
              >
                <ExpenseDetailScreen expenseId={EXP_1} initialMode="edit" />
              </WorkspaceProvider>
            </ApiProvider>
          </SignedInTestSession>
        </TestProviders>,
      );

      const dateInput = () =>
        root.container().querySelector<HTMLInputElement>('[data-testid="expense-issued-on"]');
      await waitForScreen(() => dateInput()?.value === "2026-11-10");

      // Complete expense cannot clear issuedOn; incomplete draft can.
      expect(element("expense-issued-on-clear")).toBeNull();
      const incompleteBtn = Arr.findFirst(
        Arr.fromIterable(root.container().querySelectorAll("button")),
        (b) => b.textContent === "Incomplete",
      );
      await act(() => {
        if (incompleteBtn._tag === "Some") incompleteBtn.value.click();
      });
      await waitForScreen(() => element("expense-issued-on-clear") !== null);
      await waitForScreen(() => patchedDates.length === 1);
      // Edits during the initial PATCH trigger a trailing save instead of the date debounce.
      await waitForScreen(
        () => root.container().querySelector('[testid="autosave-status"]')?.textContent === "Saved",
        "incomplete save",
      );
      patchedDates.length = 0;

      // Rapid intermediate dates from web <input type="date"> year typing do not autosave until blur.
      const typeDate = async (value: string) => {
        await act(() => {
          reactEventHandler(dateInput(), "onChange")({ target: { value } });
        });
        await Effect.runPromise(Effect.sleep(200));
      };
      await typeDate("0002-11-10");
      await typeDate("0020-11-10");
      await typeDate("0202-11-10");
      await typeDate("2027-11-10");
      expect(patchedDates).toEqual([]);
      await act(() => {
        dateInput()?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
      await waitForScreen(() => patchedDates.length === 1);
      expect(patchedDates).toEqual(["2027-11-10"]);
    } finally {
      localServer.stop(true);
    }
  });
});
