import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import {
  CurrencyCode,
  DocumentId,
  IsoDate,
  ReportView,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { Period } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import { act, type ReactElement } from "react";
import {
  fakeTransfer,
  useFakeTransfer as installFakeTransfer,
} from "../../platform/transfer/testing";
import { ApiProvider } from "../../runtime/api-provider-view";
import type { ApiRunner } from "../../runtime/api-runtime";
import { makeAuthFetch } from "../../session/auth-http";
import { SessionContext } from "../../session/session-context";
import { SessionProvider } from "../../session/session-provider";
import { backButtonsAt } from "../../testing/back-buttons";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { allText, hostTree } from "../../testing/element-tree";
import { eventually } from "../../testing/eventually";
import { expoRouterStandIn } from "../../testing/expo-router-stand-in";
import { TestProviders } from "../../testing/providers";
import { recordedOverlay } from "../../testing/recorded-overlay";
import { WorkspaceProvider } from "../../workspace/workspace-provider";
import { uiShim } from "../documents/test-ui-shim";
import { DataExportCard } from "./data-export";
import {
  buildReportExportRequest,
  decodeReportView,
  isValidPeriod,
  parseReportKind,
  periodPresets,
  periodToRange,
  shiftPeriod,
} from "./model";

const transferFake = fakeTransfer();
const EXPORT_ID = "01937c7a-0000-7000-8000-000000000901";

mock.module("expo-router", () => ({
  ...expoRouterStandIn(),
  router: {
    back: () => undefined,
    canGoBack: () => true,
    push: () => undefined,
    replace: () => undefined,
  },
}));
const realUi = { ...(await import("../../ui")) };
installFakeTransfer(transferFake);

const { ReportsScreen } = await import("./reports-screen");
const { ReportsProbe } = await import("./test-probe");
const { useTransfer } = await import("../../platform/transfer");

const WS_ID = WorkspaceId.make("01937c7a-0000-7000-8000-000000000001");
const DOC_1 = DocumentId.make("01937c7a-0000-7000-8000-000000000801");

const WORKSPACE: WorkspaceSummary = {
  id: WS_ID,
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};

const withinReports = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

describe("reports model", () => {
  test("keeps four-digit years and stops between the first and last supported periods", () => {
    expect(periodToRange(Period.make("0999-01"))).toEqual({
      from: IsoDate.make("0999-01-01"),
      to: IsoDate.make("0999-01-31"),
    });
    expect(periodToRange(Period.make("0000-02"))).toEqual({
      from: IsoDate.make("0000-02-01"),
      to: IsoDate.make("0000-02-29"),
    });
    expect(shiftPeriod(Period.make("1000-01"), -1)).toBe("0999-12");
    expect(shiftPeriod(Period.make("0000-01"), -1)).toBe("0000-01");
    expect(shiftPeriod(Period.make("9999-Q4"), 1)).toBe("9999-Q4");
    expect(shiftPeriod(Period.make("9999"), 1)).toBe("9999");
  });

  test("parses report segments and computes inclusive period ranges", () => {
    expect(parseReportKind("vat-summary")).toBe("vat_summary");
    expect(parseReportKind("receivables")).toBe("receivables");
    expect(parseReportKind("unknown")).toBe("vat_summary");

    expect(isValidPeriod("2026-11")).toBe(true);
    expect(isValidPeriod("2026-Q4")).toBe(true);
    expect(isValidPeriod("2026")).toBe(true);
    expect(isValidPeriod("2026-13")).toBe(false);

    expect(periodToRange(Period.make("2024-02"))).toEqual({
      from: IsoDate.make("2024-02-01"),
      to: IsoDate.make("2024-02-29"),
    });
    expect(periodToRange(Period.make("2026-02"))).toEqual({
      from: IsoDate.make("2026-02-01"),
      to: IsoDate.make("2026-02-28"),
    });
    expect(periodToRange(Period.make("2026-Q4"))).toEqual({
      from: IsoDate.make("2026-10-01"),
      to: IsoDate.make("2026-12-31"),
    });
    expect(periodToRange(Period.make("2026"))).toEqual({
      from: IsoDate.make("2026-01-01"),
      to: IsoDate.make("2026-12-31"),
    });
  });

  test("shifts periods across year boundaries and computes presets", () => {
    expect(shiftPeriod(Period.make("2026-01"), -1)).toBe(Period.make("2025-12"));
    expect(shiftPeriod(Period.make("2026-12"), 1)).toBe(Period.make("2027-01"));
    expect(shiftPeriod(Period.make("2026-Q1"), -1)).toBe(Period.make("2025-Q4"));
    expect(shiftPeriod(Period.make("2026-Q4"), 1)).toBe(Period.make("2027-Q1"));
    expect(shiftPeriod(Period.make("2026"), 1)).toBe(Period.make("2027"));

    const presets = periodPresets(
      DateTime.makeUnsafe("2026-01-15T12:00:00Z").pipe(DateTime.toDateUtc),
    );
    expect(presets.thisMonth).toBe(Period.make("2026-01"));
    expect(presets.lastMonth).toBe(Period.make("2025-12"));
    expect(presets.thisQuarter).toBe(Period.make("2026-Q1"));
    expect(presets.thisYear).toBe(Period.make("2026"));
  });

  test("builds CSV and PDF export download requests", () => {
    const csv = buildReportExportRequest({
      workspaceId: WS_ID,
      report: "vat_summary",
      period: Period.make("2026-11"),
      format: "csv",
    });
    expect(csv.path).toBe(`/workspaces/${WS_ID}/reports/vat_summary/export`);
    expect(csv.query).toEqual({
      format: "csv",
      from: "2026-11-01",
      to: "2026-11-30",
      groupBy: undefined,
    });
    expect(csv.filename).toBe("kvitbit-vat_summary-2026-11.csv");
    expect(csv.contentType).toContain("text/csv");

    const pdf = buildReportExportRequest({
      workspaceId: WS_ID,
      report: "receivables",
      period: Period.make("2026-Q4"),
      format: "pdf",
    });
    expect(pdf.filename).toBe("kvitbit-receivables-2026-Q4.pdf");
    expect(pdf.contentType).toBe("application/pdf");
  });

  test("decodes VAT summary and receivables reports", () => {
    const czk = CurrencyCode.make("CZK");
    const m = (amount: string) => ({ amount: BigDecimal.fromStringUnsafe(amount), currency: czk });
    const vat = decodeReportView(
      ReportView.make({
        report: "vat_summary",
        period: { from: IsoDate.make("2026-11-01"), to: IsoDate.make("2026-11-30") },
        output: [
          {
            month: "2026-11",
            treatment: "standard",
            ratePercent: BigDecimal.fromStringUnsafe("21"),
            base: m("10000.00"),
            vat: m("2100.00"),
            documents: [{ _tag: "Document", id: DOC_1 }],
          },
        ],
        input: [],
        totals: {
          output: m("2100.00"),
          input: m("500.00"),
          payable: m("1600.00"),
        },
      }),
      "vat_summary",
    );
    if (vat.report !== "vat_summary") throw new Error("Expected a VAT summary");
    expect(vat.totals.payable.amount).toBe("1600");
    expect(vat.incomplete).toBeNull();
    expect(vat.output).toHaveLength(1);
  });

  test("labels known and legacy unknown incomplete inputs on profit and VAT summaries", async () => {
    const { ReportBody } = await import("./report-body");
    const czk = CurrencyCode.make("CZK");
    const period = { from: IsoDate.make("2026-11-01"), to: IsoDate.make("2026-11-30") };
    const money = { amount: BigDecimal.fromStringUnsafe("100.00"), currency: czk };
    const profit = decodeReportView(
      ReportView.make({
        report: "profit",
        period,
        rows: [],
        totals: { revenue: money, expenses: money, profit: money },
        incomplete: 3,
      }),
      "profit",
    );
    const profitText = allText(
      hostTree(<ReportBody data={profit} workspaceSlug={WORKSPACE.slug} />, withinReports),
    );
    expect(profitText).toContain("3 incomplete expenses");
    expect(profitText).toContain("excluded from this report");

    const legacyVat = decodeReportView(
      ReportView.make({
        report: "vat_summary",
        period,
        output: [],
        input: [],
        totals: { output: money, input: money, payable: money },
      }),
      "vat_summary",
    );
    if (legacyVat.report !== "vat_summary") throw new Error("Expected a VAT summary");
    const legacyVatText = allText(
      hostTree(<ReportBody data={legacyVat} workspaceSlug={WORKSPACE.slug} />, withinReports),
    );
    expect(legacyVat.incomplete).toBeNull();
    expect(legacyVatText).toContain("no incomplete expense count");
    expect(legacyVatText).toContain("Totals may exclude incomplete expenses");
  });
});

describe("ReportsScreen back navigation", () => {
  const within = (node: ReactElement) => (
    <TestProviders overlay={recordedOverlay()}>
      <SessionProvider>
        <ApiProvider token={null}>
          <WorkspaceProvider
            workspace={WORKSPACE}
            workspaces={[WORKSPACE]}
            reload={() => undefined}
          >
            {node}
          </WorkspaceProvider>
        </ApiProvider>
      </SessionProvider>
    </TestProviders>
  );

  test("phones reach Reports from More, so it offers Back; the wide rail lists it", () => {
    const screen = <ReportsScreen report="vat_summary" initialPeriod={Period.make("2026-11")} />;
    // The period stepper's previous-period button is also labelled Back.
    expect(backButtonsAt(390, screen, within)).toBe(2);
    expect(backButtonsAt(600, screen, within)).toBe(1);
    expect(backButtonsAt(1280, screen, within)).toBe(1);
  });
});

describe("reports screen and API/export integration", () => {
  const root = clientRoot();
  let server: ReturnType<typeof Bun.serve>;
  let profitOfflineFrom: string | null = null;
  let profitAmount = "38000.00";
  let profitCalls = 0;
  const exportCalls = { starts: Arr.empty<string | null>(), polls: 0, readyAfter: 2 };
  const exportJob = (status: "running" | "ready") => ({
    id: EXPORT_ID,
    status,
    createdAt: "2026-12-04T10:00:00.000Z",
    readyAt: status === "ready" ? "2026-12-04T10:01:00.000Z" : null,
    expiresAt: status === "ready" ? "2026-12-11T10:01:00.000Z" : null,
    sizeBytes: status === "ready" ? 2048 : null,
  });

  beforeAll(() => {
    mock.module("../../ui", () => uiShim);
    server = Bun.serve({
      port: 0,
      fetch: (req) => {
        const url = new URL(req.url);
        if (req.method === "POST" && Str.endsWith("/exports")(url.pathname)) {
          exportCalls.starts.push(req.headers.get("idempotency-key"));
          return Response.json(exportJob("running"), { status: 202 });
        }
        if (Str.endsWith(`/exports/${EXPORT_ID}`)(url.pathname)) {
          exportCalls.polls += 1;
          return Response.json(
            exportJob(exportCalls.polls >= exportCalls.readyAfter ? "ready" : "running"),
          );
        }
        if (Str.endsWith("/reports/vat_summary")(url.pathname)) {
          return Response.json({
            report: "vat_summary",
            period: { from: "2026-11-01", to: "2026-11-30" },
            output: [
              {
                month: "2026-11",
                treatment: "standard",
                ratePercent: "21",
                base: { amount: "10000.00", currency: "CZK" },
                vat: { amount: "2100.00", currency: "CZK" },
                documents: [{ _tag: "Document", id: DOC_1 }],
              },
            ],
            input: [],
            totals: {
              output: { amount: "2100.00", currency: "CZK" },
              input: { amount: "500.00", currency: "CZK" },
              payable: { amount: "1600.00", currency: "CZK" },
            },
          });
        }
        if (Str.endsWith("/reports/profit")(url.pathname)) {
          profitCalls += 1;
          if (url.searchParams.get("from") === profitOfflineFrom) {
            return new Response(null, { status: 503 });
          }
          const profit = { amount: profitAmount, currency: "CZK" };
          return Response.json({
            report: "profit",
            period: { from: "2026-11-01", to: "2026-11-30" },
            rows: [
              {
                month: "2026-11",
                revenue: profit,
                expenses: { amount: "12000.00", currency: "CZK" },
                profit,
              },
            ],
            totals: {
              revenue: profit,
              expenses: { amount: "12000.00", currency: "CZK" },
              profit,
            },
          });
        }
        if (Str.endsWith("/reports/receivables")(url.pathname)) {
          return Response.json({
            report: "receivables",
            period: { from: "2026-11-01", to: "2026-11-30" },
            asOf: "2026-11-30",
            buckets: [
              {
                bucket: "1_30",
                count: 1,
                total: { amount: "9500.00", currency: "CZK" },
                documents: [
                  {
                    id: DOC_1,
                    kind: "invoice",
                    number: "2026-0077",
                    contact: { id: null, name: "Late Payer s.r.o." },
                    currency: "CZK",
                    dueOn: "2026-11-10",
                    daysOverdue: 20,
                    outstanding: { amount: "9500.00", currency: "CZK" },
                    outstandingCzk: { amount: "9500.00", currency: "CZK" },
                  },
                ],
              },
            ],
            total: { amount: "9500.00", currency: "CZK" },
            overdue: { total: { amount: "9500.00", currency: "CZK" }, count: 1 },
          });
        }
        return Response.json({ _tag: "NotFound", entity: "Report" }, { status: 404 });
      },
    });
  });

  afterAll(() => {
    mock.module("../../ui", () => realUi);
    server.stop(true);
  });

  const session = (origin: string) => ({
    state: {
      status: "signed-in",
      user: {
        id: "reports-fixture",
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

  const within = (node: ReactElement, workspace = WORKSPACE) => (
    <TestProviders overlay={recordedOverlay()}>
      <SessionContext.Provider value={session(server.url.origin)}>
        <ApiProvider token="tok" origin={server.url.origin}>
          <WorkspaceProvider
            workspace={workspace}
            workspaces={[workspace]}
            reload={() => undefined}
          >
            {node}
          </WorkspaceProvider>
        </ApiProvider>
      </SessionContext.Provider>
    </TestProviders>
  );

  test("ReportsScreen renders selector, period picker and header export action via hostTree", async () => {
    const text = allText(
      hostTree(
        <ReportsScreen report="vat_summary" initialPeriod={Period.make("2026-11")} />,
        within,
      ),
    );
    expect(text).toContain("Reports");
    expect(text).toContain("Export");
    expect(text).toContain("VAT summary");
    expect(text).toContain("Profit");
    expect(text).toContain("Receivables");
    expect(text).toContain("2026-11");
    expect(text).not.toContain("Workspace data export");
    expect(text).not.toContain("Export CSV");

    const { ReportBody } = await import("./report-body");
    const czk = CurrencyCode.make("CZK");
    const m9500 = { amount: BigDecimal.fromStringUnsafe("9500.00"), currency: czk };
    const receivables = decodeReportView(
      ReportView.make({
        report: "receivables",
        period: { from: IsoDate.make("2026-11-01"), to: IsoDate.make("2026-11-30") },
        asOf: IsoDate.make("2026-11-30"),
        buckets: [
          {
            bucket: "1_30",
            count: 1,
            total: m9500,
            documents: [
              {
                id: DOC_1,
                kind: "invoice",
                number: "2026-0001",
                contact: { id: null, name: "Acme s.r.o." },
                currency: czk,
                dueOn: IsoDate.make("2026-11-10"),
                daysOverdue: 20,
                outstanding: m9500,
                outstandingCzk: m9500,
              },
            ],
          },
        ],
        total: m9500,
        overdue: { total: m9500, count: 1 },
      }),
      "receivables",
    );
    const bodyText = allText(
      hostTree(<ReportBody data={receivables} workspaceSlug={WORKSPACE.slug} />, within),
    );
    expect(bodyText).toContain("Acme s.r.o.");
    expect(bodyText).toContain("2026-0001");
    expect(bodyText).toContain("10 Nov 2026");
  });

  test("end-to-end API + Transfer runtime runs VAT, profit, receivables and exports CSV/PDF", async () => {
    installFakeTransfer(transferFake);
    transferFake.downloads.length = 0;
    transferFake.shared.length = 0;

    const observed = {
      api: Option.none<ApiRunner>(),
      transfer: Option.none<ReturnType<typeof useTransfer>>(),
    };
    let vatLoaded = false;

    await root.render(
      within(
        <ReportsProbe
          workspaceId={WS_ID}
          onReady={(a, tr, ok) => {
            observed.api = Option.some(a);
            observed.transfer = Option.some(tr);
            vatLoaded = ok;
          }}
        />,
      ),
    );
    await Effect.runPromise(
      eventually(
        () => vatLoaded && Option.isSome(observed.api) && Option.isSome(observed.transfer),
      ),
    );
    expect(vatLoaded).toBe(true);

    const api = Option.getOrNull(observed.api);
    const transfer = Option.getOrNull(observed.transfer);
    if (api === null || transfer === null) throw new Error("Reports providers did not mount");

    const profitRes = await api.run((c) =>
      c.reports.run({
        params: { workspaceId: WS_ID, report: "profit" },
        query: { from: IsoDate.make("2026-11-01"), to: IsoDate.make("2026-11-30") },
      }),
    );
    if (profitRes._tag !== "Ok") throw new Error("Expected a profit report response");
    const profit = decodeReportView(profitRes.value, "profit");
    if (profit.report !== "profit") throw new Error("Expected a profit report");
    expect(profit.totals.profit.amount).toBe("38000");

    const recRes = await api.run((c) =>
      c.reports.run({
        params: { workspaceId: WS_ID, report: "receivables" },
        query: { from: IsoDate.make("2026-11-01"), to: IsoDate.make("2026-11-30") },
      }),
    );
    if (recRes._tag !== "Ok") throw new Error("Expected a receivables report response");
    const receivables = decodeReportView(recRes.value, "receivables");
    if (receivables.report !== "receivables") throw new Error("Expected a receivables report");
    expect(receivables.overdue.count).toBe(1);
    expect(receivables.buckets[0]?.documents[0]?.number).toBe("2026-0077");
    expect(receivables.buckets[0]?.documents[0]?.outstanding.amount).toBe("9500");

    // Export CSV & PDF via Transfer
    const csvReq = buildReportExportRequest({
      workspaceId: WS_ID,
      report: "vat_summary",
      period: Period.make("2026-11"),
      format: "csv",
    });
    const csvDl = await transfer.download(csvReq);
    expect(csvDl._tag).toBe("Ok");
    if (csvDl._tag === "Ok") await transfer.share(csvDl.value);

    const pdfReq = buildReportExportRequest({
      workspaceId: WS_ID,
      report: "receivables",
      period: Period.make("2026-11"),
      format: "pdf",
    });
    const pdfDl = await transfer.download(pdfReq);
    expect(pdfDl._tag).toBe("Ok");
    if (pdfDl._tag === "Ok") await transfer.share(pdfDl.value);

    expect(transferFake.downloads).toHaveLength(2);
    expect(transferFake.shared).toHaveLength(2);
  });

  test("keeps workspace export off the Reports screen and opens report export from the header", async () => {
    const text = () => root.container().textContent ?? "";
    await root.render(
      within(<ReportsScreen report="vat_summary" initialPeriod={Period.make("2026-11")} />),
    );
    expect(text()).not.toContain("Workspace data export");
    expect(text()).not.toContain("Export CSV");
    const openBtn = root.container().querySelector('[data-testid="report-export-open"]');
    expect(openBtn).not.toBeNull();
    await act(() => {
      if (openBtn instanceof HTMLElement) openBtn.click();
    });
    expect(text()).toContain("Export report");
    expect(text()).toContain("Export CSV");
    expect(text()).toContain("Export PDF");
  });

  test("drops previous report totals when a new period fails offline", async () => {
    profitAmount = "777.00";
    profitOfflineFrom = "2026-12-01";
    profitCalls = 0;
    const text = () => root.container().textContent ?? "";

    try {
      await root.render(
        within(<ReportsScreen report="profit" initialPeriod={Period.make("2026-11")} />),
      );
      await waitForRender({
        check: () => profitCalls === 1 && Str.includes("777")(text()),
        attempts: 100,
        label: "November profit report",
      });

      const next = root.container().querySelector<HTMLButtonElement>('button[aria-label="Next"]');
      expect(next).not.toBeNull();
      await act(() => next?.click());
      await waitForRender({
        check: () => profitCalls === 2 && Str.includes("2026-12")(text()),
        attempts: 100,
        label: "offline December profit report",
      });

      expect(Str.includes("777")(text())).toBe(false);
    } finally {
      profitOfflineFrom = null;
      profitAmount = "38000.00";
      await root.render(null);
    }
  });

  test("switching workspaces clears the previous profit on an offline miss", async () => {
    const other = { ...WORKSPACE, id: WorkspaceId.make("0193a0b0-0000-7000-8000-0000000000d3") };
    const screen = <ReportsScreen report="profit" initialPeriod={Period.make("2026-11")} />;
    const text = () => root.container().textContent ?? "";
    profitCalls = 0;
    profitAmount = "777.00";
    try {
      await root.render(within(screen));
      await waitForRender({ check: () => Str.includes("777")(text()), attempts: 100 });
      profitOfflineFrom = "2026-11-01";
      await root.render(within(screen, other));
      await waitForRender({ check: () => profitCalls === 2, attempts: 100 });
      expect(Str.includes("777")(text())).toBe(false);
    } finally {
      profitOfflineFrom = null;
      profitAmount = "38000.00";
      await root.render(null);
    }
  });

  test("starts a workspace export, polls it until ready and shares the ZIP", async () => {
    installFakeTransfer(transferFake);
    transferFake.downloads.length = 0;
    transferFake.shared.length = 0;
    const text = () => root.container().textContent ?? "";
    const button = (label: string) =>
      Option.getOrNull(
        Arr.findFirst(root.container().querySelectorAll("button"), (node) =>
          Str.includes(label)(node.textContent),
        ),
      );
    const press = async (label: string) => {
      await waitForRender({ check: () => button(label)?.disabled === false, attempts: 400, label });
      await act(() => button(label)?.click());
    };

    await root.render(within(<DataExportCard workspaceId={WS_ID} />));
    expect(text()).toContain("Workspace data export");
    await press("Export all data (ZIP)");
    await waitForRender({
      check: () => Str.includes("Download ZIP")(text()),
      attempts: 4000,
      label: "ready export",
    });
    expect(exportCalls.starts).toHaveLength(1);
    expect(exportCalls.starts[0]).not.toBeNull();
    expect(exportCalls.polls).toBe(2);
    expect(text()).toContain("Available until");

    await press("Download ZIP");
    await waitForRender({
      check: () => transferFake.shared.length === 1,
      attempts: 400,
      label: "shared export",
    });
    expect(transferFake.downloads[0]).toEqual({
      path: `/workspaces/${WS_ID}/exports/${EXPORT_ID}/file`,
      filename: "kvitbit-export.zip",
      contentType: "application/zip",
    });
    const AsyncStorage = (await import("@react-native-async-storage/async-storage")).default;
    expect(await AsyncStorage.getItem(`kvitbit.report-export.${WS_ID}`)).toBeNull();
  });

  test("restores a pending export on return and stops polling on unmount", async () => {
    const AsyncStorage = (await import("@react-native-async-storage/async-storage")).default;
    await AsyncStorage.setItem(`kvitbit.report-export.${WS_ID}`, EXPORT_ID);
    exportCalls.polls = 0;
    exportCalls.readyAfter = Number.POSITIVE_INFINITY;
    const text = () => root.container().textContent ?? "";

    await root.render(within(<DataExportCard key="return" workspaceId={WS_ID} />));
    await waitForRender({
      check: () => exportCalls.polls >= 1 && Str.includes("Preparing export…")(text()),
      attempts: 400,
      label: "restored export",
    });
    await root.render(<div />);
    const pollsAtLeave = exportCalls.polls;
    await Effect.runPromise(Effect.sleep("2500 millis"));
    expect(exportCalls.polls).toBe(pollsAtLeave);
    expect(await AsyncStorage.getItem(`kvitbit.report-export.${WS_ID}`)).toBe(EXPORT_ID);
    await AsyncStorage.removeItem(`kvitbit.report-export.${WS_ID}`);
  });
});
