import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
  BankMovementId,
  CurrencyCode,
  ExpenseId,
  type ExpenseView,
  IsoDate,
  PaymentId,
  type PaymentView,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { Remote } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import type { ReactElement } from "react";
import { allText, findAll, hostTree } from "../../testing/element-tree";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import {
  buildExpensePayload,
  decodeExpenseDetail,
  decodePayment,
  emptyExpenseForm,
  expenseFormFromDetail,
} from "./model";

const pushed: Array<string> = [];
const mockRouter = () => ({
  ...expoRouterStandIn(),
  router: { ...expoRouterStandIn().router, push: (href: string) => pushed.push(href) },
});
installExpoRouterStandIn(mockRouter);

const { ExpenseDetailView } = await import("./expense-detail-view");
const { ExpenseEditor } = await import("./expense-editor");

const WS_ID = WorkspaceId.make("01937c7a-0000-7000-8000-000000000001");
const EXP_ID = ExpenseId.make("01937c7a-0000-7000-8000-000000000101");
const PAY_ID = PaymentId.make("01937c7a-0000-7000-8000-000000000301");
const MOV_ID = BankMovementId.make("01937c7a-0000-7000-8000-000000000501");

const WORKSPACE: WorkspaceSummary = {
  id: WS_ID,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const wrap = (node: ReactElement) => (
  <TestProviders locale="en">
    <WorkspaceProvider workspace={WORKSPACE} workspaces={[WORKSPACE]} reload={() => undefined}>
      {node}
    </WorkspaceProvider>
  </TestProviders>
);

const CZK = CurrencyCode.make("CZK");
const sampleRawExpense: ExpenseView = {
  id: EXP_ID,
  revision: 2,
  status: "complete",
  supplier: { contactId: null, name: "Alza.cz a.s.", ico: "27082440", dic: "CZ27082440" },
  supplierDocumentNumber: "FV-2026-120441",
  variableSymbol: "2026120441",
  issuedOn: IsoDate.make("2026-12-12"),
  taxableSupplyOn: IsoDate.make("2026-12-12"),
  dueOn: IsoDate.make("2026-12-26"),
  currency: CZK,
  total: BigDecimal.fromStringUnsafe("14890.00"),
  vat: [],
  totals: {
    buckets: [],
    net: { amount: BigDecimal.fromStringUnsafe("14890.00"), currency: CZK },
    vat: { amount: BigDecimal.fromStringUnsafe("0"), currency: CZK },
    roundingAdjustment: { amount: BigDecimal.fromStringUnsafe("0"), currency: CZK },
    gross: { amount: BigDecimal.fromStringUnsafe("14890.00"), currency: CZK },
    vatCzk: null,
  },
  selfAssessed: [],
  fx: null,
  totalCzk: BigDecimal.fromStringUnsafe("14890.00"),
  deductibility: "full",
  deductibleVat: null,
  deductibleVatCzk: null,
  category: null,
  tags: [],
  note: null,
  attachments: [],
  payment: {
    settlement: "paid",
    paid: { amount: BigDecimal.fromStringUnsafe("14890.00"), currency: CZK },
    payments: 1,
  },
  createdAt: "2026-12-12T08:00:00.000Z",
  updatedAt: "2026-12-12T08:00:00.000Z",
};

const samplePayment: PaymentView = {
  id: PAY_ID,
  revision: 1,
  target: { expense: EXP_ID },
  amount: { amount: BigDecimal.fromStringUnsafe("14890.00"), currency: CZK },
  paidOn: IsoDate.make("2026-12-15"),
  method: "bank_transfer",
  note: null,
  taxDocument: null,
  bankMovementId: MOV_ID,
  createdAt: "2026-12-15T09:00:00.000Z",
};

describe("Expense variableSymbol & linked Bank Movement chip", () => {
  beforeAll(() => {
    installExpoRouterStandIn(mockRouter);
  });

  beforeEach(() => {
    pushed.length = 0;
  });

  test("validates 1-10 digit variableSymbol and round-trips through form & detail decoders", () => {
    const validForm = { ...emptyExpenseForm(), total: "100", variableSymbol: "2026120441" };
    const valid = buildExpensePayload(validForm);
    expect(valid.errors["variableSymbol"]).toBeUndefined();
    expect(valid.payload.variableSymbol).toBe("2026120441");

    const blank = buildExpensePayload({
      ...emptyExpenseForm(),
      total: "100",
      variableSymbol: "  ",
    });
    expect(blank.errors["variableSymbol"]).toBeUndefined();
    expect(blank.payload.variableSymbol).toBeNull();

    const nonDigits = buildExpensePayload({
      ...emptyExpenseForm(),
      total: "100",
      variableSymbol: "2026-01",
    });
    expect(nonDigits.errors["variableSymbol"]).toBe("invalid_variable_symbol");

    const tooLong = buildExpensePayload({
      ...emptyExpenseForm(),
      total: "100",
      variableSymbol: "12345678901",
    });
    expect(tooLong.errors["variableSymbol"]).toBe("invalid_variable_symbol");

    const detail = decodeExpenseDetail(sampleRawExpense);
    expect(detail?.variableSymbol).toBe("2026120441");
    expect(detail !== null ? expenseFormFromDetail(detail).variableSymbol : null).toBe(
      "2026120441",
    );

    const payment = decodePayment(samplePayment);
    expect(payment?.bankMovementId).toBe(MOV_ID);
  });

  test("ExpenseEditor renders the Variable symbol numeric input", () => {
    const form = { ...emptyExpenseForm(), variableSymbol: "2026120441" };
    const tree = hostTree(
      <ExpenseEditor
        form={form}
        onFieldChange={() => undefined}
        onBlur={() => undefined}
        errMsg={() => null}
        autosaveStatus={null}
        bannerError={null}
        rejectedReceipts={null}
      />,
      wrap,
    );
    const inputs = findAll<{ testID?: string; value?: string; maxLength?: number }>(
      tree,
      "TextInput",
    );
    const vsInput = Option.getOrUndefined(
      Arr.findFirst(inputs, (node) => node.props.testID === "expense-variable-symbol"),
    );
    expect(vsInput).toBeDefined();
    expect(vsInput?.props.value).toBe("2026120441");
    expect(vsInput?.props.maxLength).toBe(10);
    expect(allText(tree)).toContain("Variable symbol");
  });

  test("ExpenseDetailView displays Variable symbol and navigable Bank Movement chip on linked payment", () => {
    const rawPayments = [samplePayment];
    const tree = hostTree(
      <ExpenseDetailView
        raw={sampleRawExpense}
        payments={{
          writable: true,
          paymentsRemote: { state: Remote.ready(rawPayments), reload: () => undefined },
          showPaymentForm: false,
          payAmount: "",
          payDate: "2026-12-15",
          payMethod: "bank_transfer",
          payNote: "",
          payBusy: false,
          setPayAmount: () => undefined,
          setPayDate: () => undefined,
          setPayMethod: () => undefined,
          setPayNote: () => undefined,
          setShowPaymentForm: () => undefined,
          openPaymentEditor: () => undefined,
          handleRecordPayment: () => undefined,
          handleRemovePayment: () => undefined,
        }}
        attachments={{
          writable: true,
          uploading: false,
          uploadProgress: 0,
          transferBusyId: null,
          handleAddAttachment: () => undefined,
          handleAttachmentAction: () => undefined,
          handleDetachAttachment: () => undefined,
          rejectedReceipts: { writable: true, rejected: [], dismiss: () => undefined },
        }}
      />,
      wrap,
    );
    expect(allText(tree)).toContain("Variable symbol: 2026120441");
    expect(allText(tree)).toContain("Bank movement");

    const pressables = findAll<{ testID?: string; onPress?: () => void }>(tree, "Pressable");
    const chip = Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => p.props.testID === `expense-payment-movement-${PAY_ID}`),
    );
    expect(chip).toBeDefined();
    chip?.props.onPress?.();
    expect(pushed).toContain(`/w/acme/bank-movements/${MOV_ID}`);
  });
});
