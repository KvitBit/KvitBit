import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import {
  DocumentId,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Str from "effect/String";
import { act } from "react";
import { Animated } from "react-native";
import { ApiProvider } from "../../runtime/api-provider-view";
import { makeAuthFetch } from "../../session/auth-http";
import { SessionContext } from "../../session/session-context";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { OverlayProvider } from "../../ui/overlay-view";
import { WorkspaceProvider } from "../../workspace/workspace-provider";

mock.module("expo-router", expoRouterStandIn);
mock.module("./clipboard", () => ({
  copyText: () => Promise.resolve(true),
}));

const { DocumentQuickActions } = await import("./quick-actions");

const WS_ID = WorkspaceId.make("0193a1a2-b3c4-7d5e-8f90-1234567890ab");
const DOC_ID = DocumentId.make("0193a1a2-b3c4-7d5e-8f90-1234567890cd");

const workspace: WorkspaceSummary = {
  id: WS_ID,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme",
  role: "admin",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const documentPayload = {
  id: DOC_ID,
  kind: "invoice",
  number: "2026-0001",
  status: "issued",
  locked: false,
  settlement: "unpaid",
  overdue: false,
  revision: 1,
  taxDocument: false,
  contact: {
    contactId: "0193a1a2-b3c4-7d5e-8f90-1234567890ef",
    name: "Client s.r.o.",
    ico: "12345678",
    dic: "CZ12345678",
    legalForm: "s.r.o.",
    address: { street: "Ulice 1", city: "Praha", postalCode: "11000", country: "CZ" },
    billingEmails: ["billing@client.cz"],
  },
  issuer: {
    workspaceId: WS_ID,
    name: "Acme s.r.o.",
    ico: "87654321",
    dic: "CZ87654321",
    address: { street: "Hlavní 2", city: "Brno", postalCode: "60200", country: "CZ" },
    registerEntry: null,
    email: "info@acme.cz",
    phone: null,
    web: null,
    regime: "vat_payer",
    bankAccount: {
      id: "0193a1a2-b3c4-7d5e-8f90-1234567890f0",
      name: "CZK",
      currency: "CZK",
      accountNumber: null,
      iban: "CZ6508000000192000145399",
      bic: "GIBACZPX",
    },
  },
  dates: {
    issuedOn: "2026-05-01",
    taxableSupplyOn: "2026-05-01",
    dueOn: "2026-05-15",
  },
  paymentMethod: "bank_transfer",
  lines: [
    {
      id: "0193a1a2-b3c4-7d5e-8f90-1234567890f1",
      item: null,
      description: "Consulting",
      quantity: "1",
      unit: "h",
      unitPrice: "1000",
      treatment: "standard",
      ratePercent: "21",
      amount: "1000",
      deducts: null,
    },
  ],
  totals: {
    buckets: [
      {
        treatment: "standard",
        ratePercent: "21",
        base: "1000",
        vat: "210",
        gross: "1210",
        vatCzk: "210",
      },
    ],
    net: { amount: "1000", currency: "CZK" },
    vat: { amount: "210", currency: "CZK" },
    roundingAdjustment: { amount: "0", currency: "CZK" },
    gross: { amount: "1210", currency: "CZK" },
    vatCzk: { amount: "210", currency: "CZK" },
  },
  fx: null,
  statutoryNotes: [],
  paymentQr: null,
  related: [],
  share: {
    url: "https://kvitbit.example/i/share-token-1",
    views: 0,
    lastViewedAt: null,
  },
  deliveries: [],
};

let holdReceivables: ReturnType<typeof Promise.withResolvers<Response>> | null = null;

const server = Bun.serve({
  port: 0,
  routes: {
    [`/api/v1/workspaces/${WS_ID}/documents/${DOC_ID}`]: {
      GET: () => Response.json(documentPayload),
    },
    [`/api/v1/workspaces/${WS_ID}/reports/receivables`]: {
      GET: () => {
        if (holdReceivables !== null) return holdReceivables.promise;
        return Response.json({
          report: "receivables",
          period: { from: "2026-05-01", to: "2026-05-01" },
          asOf: "2026-05-01",
          buckets: [
            {
              bucket: "1_30",
              count: 1,
              total: { amount: "1210.00", currency: "CZK" },
              documents: [
                {
                  id: DOC_ID,
                  kind: "invoice",
                  number: "2026-0001",
                  contact: { id: null, name: "Client s.r.o." },
                  currency: "CZK",
                  dueOn: "2026-05-15",
                  daysOverdue: 0,
                  outstanding: { amount: "1210.00", currency: "CZK" },
                  outstandingCzk: { amount: "1210.00", currency: "CZK" },
                },
              ],
            },
          ],
          total: { amount: "1210.00", currency: "CZK" },
          overdue: { total: { amount: "0.00", currency: "CZK" }, count: 0 },
        });
      },
    },
  },
});

afterAll(() => server.stop(true));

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

const findByTestID = (testID: string): Element | undefined =>
  Option.getOrUndefined(
    Arr.findFirst(
      Arr.fromIterable(root.container().querySelectorAll("*")),
      (el) => reactProp(el, "testID") === testID,
    ),
  );

const pressElement = async (el: Element | undefined) => {
  await act(() => {
    const onPress = el === undefined ? undefined : reactProp(el, "onPress");
    if (Predicate.isFunction(onPress)) onPress();
  });
};

const session = (origin: string) => ({
  state: {
    status: "signed-in",
    user: {
      id: "quick-actions-fixture",
      name: "Test",
      email: "test@example.test",
      emailVerified: true,
    },
    token: null,
  } as const,
  origin,
  auth: makeAuthFetch(origin, () => null),
  signedIn: () => Promise.resolve(true),
  refresh: () => Promise.resolve(),
  clear: () => Promise.resolve(),
});

const mountQuickActions = () =>
  root.render(
    <TestProviders locale="en">
      <SessionContext.Provider value={session(server.url.origin)}>
        <ApiProvider token={null} origin={server.url.origin}>
          <WorkspaceProvider
            workspace={workspace}
            workspaces={[workspace]}
            reload={() => undefined}
          >
            <OverlayProvider>
              <DocumentQuickActions
                documentId={DOC_ID}
                workspace={workspace}
                invoiceNumber="2026-0001"
                canRecordPayment
                canCopyShareLink
                onActionComplete={() => undefined}
                testID="quick-actions-trigger"
              />
            </OverlayProvider>
          </WorkspaceProvider>
        </ApiProvider>
      </SessionContext.Provider>
    </TestProviders>,
  );

describe("DocumentQuickActions exit animations", () => {
  beforeEach(() => {
    holdReceivables = null;
  });

  test("payment loading sheet and RecordPaymentModal animate exit before unmounting", async () => {
    const toValues: number[] = [];
    const finishes: Array<(result: { finished: boolean }) => void> = [];
    const timingSpy = spyOn(Animated, "timing").mockImplementation((_value, config) => {
      if (Predicate.isNumber(config.toValue)) toValues.push(config.toValue);
      return {
        start: (done?: (result: { finished: boolean }) => void) => {
          if (done !== undefined) finishes.push(done);
        },
        stop: () => undefined,
        reset: () => undefined,
      };
    });
    const parallelSpy = spyOn(Animated, "parallel").mockImplementation(() => ({
      start: (done?: (result: { finished: boolean }) => void) => {
        if (done !== undefined) finishes.push(done);
      },
      stop: () => undefined,
      reset: () => undefined,
    }));

    const flushFinishes = async () => {
      const batch = finishes.splice(0, finishes.length);
      await act(() => {
        for (const done of batch) done({ finished: true });
      });
    };

    try {
      // 1) Closing the payment loading sheet runs exit animation before unmounting.
      holdReceivables = Promise.withResolvers<Response>();
      await root.render(null);
      await mountQuickActions();
      await pressElement(findByTestID("quick-actions-trigger"));
      await waitForRender({
        check: () => findByTestID("quick-action-record-payment") !== undefined,
        attempts: 200,
        label: "quick action menu ready",
      });
      await pressElement(findByTestID("quick-action-record-payment"));
      await waitForRender({
        check: () => findByTestID("document-quick-actions-payment-loading") !== undefined,
        attempts: 200,
        label: "payment loading sheet open",
      });
      // Measure the loading sheet so enter finishes before we close it.
      const loadingSheet = findByTestID("document-quick-actions-payment-loading");
      await act(() => {
        const onLayout =
          loadingSheet === undefined ? undefined : reactProp(loadingSheet, "onLayout");
        if (Predicate.isFunction(onLayout)) {
          onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 240 } } });
        }
      });
      await flushFinishes();

      toValues.length = 0;
      const backdrop = Arr.last(
        Arr.filter(
          Arr.fromIterable(root.container().querySelectorAll("pressable")),
          (el) =>
            reactProp(el, "testID") === "modal-backdrop" && reactProp(el, "disabled") !== true,
        ),
      ).pipe(Option.getOrUndefined);
      await pressElement(backdrop);

      expect(toValues).toContain(0);
      expect(findByTestID("document-quick-actions-payment-loading")).toBeDefined();

      await flushFinishes();
      expect(findByTestID("document-quick-actions-payment-loading")).toBeUndefined();
      holdReceivables.resolve(Response.json({ report: "receivables", buckets: [] }));

      // 2) Closing RecordPaymentModal runs exit animation before unmounting.
      holdReceivables = null;
      await pressElement(findByTestID("quick-actions-trigger"));
      await waitForRender({
        check: () => findByTestID("quick-action-record-payment") !== undefined,
        attempts: 200,
        label: "quick action menu reopen",
      });
      await pressElement(findByTestID("quick-action-record-payment"));
      await waitForRender({
        check: () => findByTestID("payment-modal-submit") !== undefined,
        attempts: 200,
        label: "RecordPaymentModal open",
      });
      await flushFinishes();

      toValues.length = 0;
      const cancelBtn = Option.getOrUndefined(
        Arr.findFirst(
          Arr.fromIterable(root.container().querySelectorAll("pressable")),
          (el) => el.textContent === "Cancel",
        ),
      );
      await pressElement(cancelBtn);

      expect(toValues).toEqual([0, 0]);
      expect(findByTestID("payment-modal-submit")).toBeDefined();

      await flushFinishes();
      expect(findByTestID("payment-modal-submit")).toBeUndefined();
    } finally {
      timingSpy.mockRestore();
      parallelSpy.mockRestore();
    }
  });

  test("copying a share link keeps the menu sheet mounted until its exit animation finishes", async () => {
    const toValues: number[] = [];
    const finishes: Array<(result: { finished: boolean }) => void> = [];
    const timingSpy = spyOn(Animated, "timing").mockImplementation((_value, config) => {
      if (Predicate.isNumber(config.toValue)) toValues.push(config.toValue);
      return {
        start: (done?: (result: { finished: boolean }) => void) => {
          if (done !== undefined) finishes.push(done);
        },
        stop: () => undefined,
        reset: () => undefined,
      };
    });
    const parallelSpy = spyOn(Animated, "parallel").mockImplementation(() => ({
      start: (done?: (result: { finished: boolean }) => void) => {
        if (done !== undefined) finishes.push(done);
      },
      stop: () => undefined,
      reset: () => undefined,
    }));

    try {
      await root.render(null);
      await mountQuickActions();
      await pressElement(findByTestID("quick-actions-trigger"));
      await waitForRender({
        check: () => findByTestID("quick-action-copy-share-link") !== undefined,
        attempts: 200,
        label: "copy share button ready",
      });
      const menuSheet = findByTestID("document-quick-actions-sheet");
      await act(() => {
        const onLayout = menuSheet === undefined ? undefined : reactProp(menuSheet, "onLayout");
        if (Predicate.isFunction(onLayout)) {
          onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 260 } } });
        }
      });
      const enterBatch = finishes.splice(0, finishes.length);
      await act(() => {
        for (const done of enterBatch) done({ finished: true });
      });

      toValues.length = 0;
      await pressElement(findByTestID("quick-action-copy-share-link"));
      await waitForRender({
        check: () => toValues.includes(0),
        attempts: 200,
        label: "copy share exit started",
      });
      expect(findByTestID("document-quick-actions-sheet")).toBeDefined();

      const exitBatch = finishes.splice(0, finishes.length);
      await act(() => {
        for (const done of exitBatch) done({ finished: true });
      });
      expect(findByTestID("document-quick-actions-sheet")).toBeUndefined();
    } finally {
      timingSpy.mockRestore();
      parallelSpy.mockRestore();
    }
  });
});
