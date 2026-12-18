import { describe, expect, test } from "bun:test";
import {
  CurrencyCode,
  type DashboardView,
  DocumentId,
  IsoDate,
  WorkspaceId,
  WorkspaceSlug,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { Remote as RemoteOps, UiError } from "@kvitbit/ui-port/api";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import {
  formatCompactMoney,
  formatMoney,
  formatMonth,
  formatMonthShort,
} from "@kvitbit/ui-port/format";
import { canWriteWorkspace, Period, type Route } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import type { ReactElement } from "react";
import { makeApiRunner } from "../../runtime/api-client-runtime";
import { installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import type { DashboardContentProps } from "./dashboard-screen";
import { loadRecentDocuments } from "./data";
import {
  cashflowBarPercent,
  cashflowBarRatio,
  type DashboardDocument,
  dashboardViewMode,
  defaultCashflowMonth,
  isWorkspaceEmpty,
  maxCashflowAmount,
  parseDocumentSummaries,
  periodRange,
  projectRemote,
} from "./model";

installExpoRouterStandIn();

const { allText, findAll, hostTree } = await import("../../testing/element-tree");
const { TestProviders } = await import("../../testing/providers");
const { DocumentQuickActions } = await import("../documents/quick-actions");
const { DashboardContent } = await import("./dashboard-screen");

const CZK = CurrencyCode.make("CZK");
const money = (n: number) => ({ amount: BigDecimal.fromNumberUnsafe(n), currency: CZK });

const baseWorkspace: WorkspaceSummary = {
  id: WorkspaceId.make("01937c7a-0000-7000-8000-ee92e8791c13"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "owner",
  memberCount: 2,
  taxRegime: "vat_payer",
  closed: false,
};

const sampleDashboard: DashboardView = {
  period: { from: IsoDate.make("2026-11-01"), to: IsoDate.make("2026-11-30") },
  revenue: money(125000),
  unpaid: money(32000),
  overdue: { total: money(14500), count: 2 },
  expenses: money(41200),
  incompleteExpenses: 3,
  overdueDocuments: [
    {
      id: DocumentId.make("01937c7a-0000-7000-8000-dcee443a501c"),
      kind: "invoice",
      number: "2026-0042",
      contact: { id: null, name: "Novák s.r.o." },
      currency: CZK,
      dueOn: IsoDate.make("2026-10-29"),
      daysOverdue: 30,
      outstanding: money(4500),
      outstandingCzk: money(4500),
    },
  ],
  recentActivity: [
    {
      id: "paid:01937c7a-0000-7000-8000-000000000021",
      kind: "paid",
      at: "2026-11-24T10:00:00Z",
      document: {
        id: DocumentId.make("01937c7a-0000-7000-8000-dcee443a501c"),
        kind: "invoice",
        number: "2026-0042",
        contact: { id: null, name: "Novák s.r.o." },
      },
    },
    {
      id: "sent:01937c7a-0000-7000-8000-000000000022",
      kind: "sent",
      at: "2026-11-23T10:00:00Z",
      document: {
        id: DocumentId.make("01937c7a-0000-7000-8000-dcee443a501c"),
        kind: "invoice",
        number: "2026-0042",
        contact: { id: null, name: "Novák s.r.o." },
      },
    },
    {
      id: "viewed:01937c7a-0000-7000-8000-000000000023",
      kind: "viewed",
      at: "2026-11-22T10:00:00Z",
      document: {
        id: DocumentId.make("01937c7a-0000-7000-8000-dcee443a501c"),
        kind: "invoice",
        number: "2026-0042",
        contact: { id: null, name: "Novák s.r.o." },
      },
    },
  ],
  cashflow: Array.from({ length: 12 }, (_, index) => ({
    month: index === 0 ? "2025-12" : `2026-${Str.padStart(2, "0")(String(index))}`,
    in: money(125000),
    out: money(41200),
    net: money(83800),
  })),
};

const sampleDoc: DashboardDocument = {
  id: DocumentId.make("01937c7a-0000-7000-8000-dcee443a501c"),
  kind: "invoice",
  number: "2026-0042",
  status: "issued",
  locked: false,
  settlement: "partially_paid",
  overdue: true,
  contactName: "Novák s.r.o.",
  issuedOn: IsoDate.make("2026-10-15"),
  dueOn: IsoDate.make("2026-10-29"),
  total: money(14500),
};

const activityId = (n: number) => `01937c7a-0000-7000-8000-${Str.padStart(12, "0")(String(n))}`;

test("the dashboard takes five recent documents from the bootstrap query", async () => {
  const limits: Array<string | null> = [];
  const items = Arr.makeBy(9, (i) => ({
    id: DocumentId.make(activityId(100 + i)),
    kind: sampleDoc.kind,
    number: sampleDoc.number,
    status: sampleDoc.status,
    locked: sampleDoc.locked,
    settlement: sampleDoc.settlement,
    overdue: sampleDoc.overdue,
    revision: 1,
    contact: { id: activityId(200 + i), name: sampleDoc.contactName },
    issuedOn: sampleDoc.issuedOn,
    dueOn: sampleDoc.dueOn,
    total: { amount: "14500", currency: "CZK" },
  }));
  using server = Bun.serve({
    port: 0,
    fetch(request) {
      limits.push(new URL(request.url).searchParams.get("limit"));
      return Response.json({ items, nextCursor: "server-cursor" });
    },
  });
  const runner = makeApiRunner(server.url.origin, sessionCookie, () => "en");
  try {
    const result = await runner.store((store) =>
      loadRecentDocuments({ store, workspaceId: baseWorkspace.id }),
    );
    expect(limits).toEqual(["100"]);
    if (result._tag === "Err") throw new Error("Could not load recent documents");
    expect(Arr.map(result.value.items, (item) => item.id)).toEqual(
      Arr.map(Arr.take(items, 5), (item) => item.id),
    );
  } finally {
    await runner.dispose();
  }
});

const within = (node: ReactElement) => <TestProviders>{node}</TestProviders>;

const noDocuments = RemoteOps.ready({ items: [], hasDocuments: false });
const recentDocuments = RemoteOps.ready({ items: [sampleDoc], hasDocuments: true });

const renderDashboard = (overrides: Partial<DashboardContentProps> = {}) =>
  hostTree(
    <DashboardContent
      workspace={baseWorkspace}
      preset="this_month"
      reportPeriod={Period.make("2026-11")}
      onSelectPreset={() => undefined}
      dashboard={RemoteOps.ready(sampleDashboard)}
      onRetryDashboard={() => undefined}
      recentDocs={noDocuments}
      onRetryRecent={() => undefined}
      hasExpenses={RemoteOps.ready(true)}
      onNavigate={() => undefined}
      renderDocumentActions={(props) => <DocumentQuickActions {...props} />}
      {...overrides}
    />,
    within,
  );

describe("dashboard model", () => {
  test("computes period ranges including January -> December rollover", () => {
    expect(periodRange("this_month", IsoDate.make("2026-11-24"))).toEqual({
      from: IsoDate.make("2026-11-01"),
      to: IsoDate.make("2026-11-30"),
      reportPeriod: Period.make("2026-11"),
    });
    expect(periodRange("last_month", IsoDate.make("2026-01-10"))).toEqual({
      from: IsoDate.make("2025-12-01"),
      to: IsoDate.make("2025-12-31"),
      reportPeriod: Period.make("2025-12"),
    });
    expect(periodRange("this_quarter", IsoDate.make("2026-11-24"))).toEqual({
      from: IsoDate.make("2026-10-01"),
      to: IsoDate.make("2026-12-31"),
      reportPeriod: Period.make("2026-Q4"),
    });
    expect(periodRange("this_year", IsoDate.make("2026-11-24"))).toEqual({
      from: IsoDate.make("2026-01-01"),
      to: IsoDate.make("2026-12-31"),
      reportPeriod: Period.make("2026"),
    });
  });

  test("parses valid DocumentSummary objects and drops malformed entries", () => {
    const parsed = parseDocumentSummaries([
      {
        id: "01937c7a-0000-7000-8000-dcee443a501c",
        kind: "invoice",
        number: "2026-0001",
        status: "issued",
        locked: true,
        settlement: "paid",
        overdue: false,
        revision: 1,
        contact: { id: "01937c7a-0000-7000-8000-000000000201", name: "Beta a.s." },
        issuedOn: "2026-11-01",
        dueOn: "2026-11-15",
        total: money(12100.5),
      },
      { id: "bad" },
      null,
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.number).toBe("2026-0001");
    expect(parsed[0]?.contactName).toBe("Beta a.s.");
    expect(
      (parsed[0]?.total.amount ?? BigDecimal.fromNumberUnsafe(0)).pipe(BigDecimal.format),
    ).toBe("12100.5");
  });

  test("computes cashflow bar ratios, percentages, and default month safely", () => {
    const max = maxCashflowAmount(sampleDashboard.cashflow);
    expect(cashflowBarRatio(BigDecimal.fromNumberUnsafe(125000), max)).toBe(1);
    expect(cashflowBarRatio(BigDecimal.fromNumberUnsafe(0), BigDecimal.fromNumberUnsafe(0))).toBe(
      0,
    );
    expect(cashflowBarPercent(BigDecimal.fromNumberUnsafe(0), max)).toBe(0);
    expect(cashflowBarPercent(BigDecimal.fromNumberUnsafe(1), max)).toBe(4);
    expect(cashflowBarPercent(BigDecimal.fromNumberUnsafe(125000), max)).toBe(100);
    expect(defaultCashflowMonth(sampleDashboard.cashflow)).toBe("2026-11");

    const trailingZero = Arr.map(sampleDashboard.cashflow, (point) =>
      point.month === "2026-11"
        ? {
            ...point,
            in: { ...point.in, amount: BigDecimal.fromNumberUnsafe(0) },
            out: { ...point.out, amount: BigDecimal.fromNumberUnsafe(0) },
          }
        : point,
    );
    expect(defaultCashflowMonth(trailingZero)).toBe("2026-10");

    const allZero = Arr.map(sampleDashboard.cashflow, (point) => ({
      ...point,
      in: { ...point.in, amount: BigDecimal.fromNumberUnsafe(0) },
      out: { ...point.out, amount: BigDecimal.fromNumberUnsafe(0) },
    }));
    expect(defaultCashflowMonth(allZero)).toBe("2026-11");
    expect(defaultCashflowMonth([])).toBeNull();
  });

  test("requires successful unfiltered document and expense reads before showing the checklist and keeps it across refreshes", () => {
    const noExpenses = RemoteOps.ready(false);
    expect(isWorkspaceEmpty(noDocuments, noExpenses)).toBe(true);
    expect(isWorkspaceEmpty(RemoteOps.load(noDocuments), noExpenses)).toBe(true);
    expect(isWorkspaceEmpty(noDocuments, RemoteOps.load(noExpenses))).toBe(true);
    expect(isWorkspaceEmpty(RemoteOps.load(noDocuments), RemoteOps.load(noExpenses))).toBe(true);
    expect(isWorkspaceEmpty(recentDocuments, noExpenses)).toBe(false);
    expect(isWorkspaceEmpty(noDocuments, RemoteOps.ready(true))).toBe(false);
    expect(isWorkspaceEmpty(noDocuments, RemoteOps.load(RemoteOps.idle))).toBe(false);
    expect(isWorkspaceEmpty(noDocuments, RemoteOps.fail(noExpenses, UiError.offline))).toBe(false);
  });

  test("resolves dashboard view mode without flashing tiles on initial load or refresh", () => {
    const noExpenses = RemoteOps.ready(false);
    const loading = RemoteOps.load<never, never>(RemoteOps.idle);
    const failedEmptyDocs = RemoteOps.fail(noDocuments, UiError.offline);

    expect(
      dashboardViewMode({
        workspace: { ...baseWorkspace, closed: true },
        documents: noDocuments,
        hasExpenses: noExpenses,
      }),
    ).toBe("dashboard");
    expect(
      dashboardViewMode({
        workspace: { ...baseWorkspace, role: "accountant" },
        documents: noDocuments,
        hasExpenses: RemoteOps.idle,
      }),
    ).toBe("dashboard");
    expect(
      dashboardViewMode({
        workspace: baseWorkspace,
        documents: noDocuments,
        hasExpenses: noExpenses,
      }),
    ).toBe("empty");
    expect(
      dashboardViewMode({
        workspace: baseWorkspace,
        documents: RemoteOps.load(noDocuments),
        hasExpenses: RemoteOps.load(noExpenses),
      }),
    ).toBe("empty");
    expect(
      dashboardViewMode({
        workspace: baseWorkspace,
        documents: loading,
        hasExpenses: loading,
      }),
    ).toBe("loading");
    expect(
      dashboardViewMode({
        workspace: baseWorkspace,
        documents: noDocuments,
        hasExpenses: loading,
      }),
    ).toBe("loading");
    expect(
      dashboardViewMode({
        workspace: baseWorkspace,
        documents: RemoteOps.idle,
        hasExpenses: noExpenses,
      }),
    ).toBe("loading");
    expect(
      dashboardViewMode({
        workspace: baseWorkspace,
        documents: recentDocuments,
        hasExpenses: loading,
      }),
    ).toBe("dashboard");
    expect(
      dashboardViewMode({
        workspace: baseWorkspace,
        documents: loading,
        hasExpenses: RemoteOps.ready(true),
      }),
    ).toBe("dashboard");
    expect(
      dashboardViewMode({
        workspace: baseWorkspace,
        documents: failedEmptyDocs,
        hasExpenses: noExpenses,
      }),
    ).toBe("dashboard");
    expect(
      dashboardViewMode({
        workspace: baseWorkspace,
        documents: noDocuments,
        hasExpenses: RemoteOps.fail(noExpenses, UiError.offline),
      }),
    ).toBe("dashboard");
    expect(
      dashboardViewMode({
        workspace: baseWorkspace,
        documents: RemoteOps.load(failedEmptyDocs),
        hasExpenses: noExpenses,
      }),
    ).toBe("dashboard");
  });

  test("projects the embedded overdue and activity views through dashboard loading states", () => {
    expect(
      projectRemote(RemoteOps.ready(sampleDashboard), (data) => data.overdueDocuments),
    ).toEqual(RemoteOps.ready(sampleDashboard.overdueDocuments));
    expect(
      projectRemote(
        RemoteOps.load(RemoteOps.ready(sampleDashboard)),
        (data) => data.recentActivity,
      ),
    ).toEqual(RemoteOps.load(RemoteOps.ready(sampleDashboard.recentActivity)));
  });

  test("restricts writes for closed workspaces and accountants", () => {
    expect(canWriteWorkspace(baseWorkspace)).toBe(true);
    expect(canWriteWorkspace({ ...baseWorkspace, closed: true })).toBe(false);
    expect(canWriteWorkspace({ ...baseWorkspace, role: "accountant" })).toBe(false);
  });
});

describe("DashboardContent", () => {
  test("renders all 12 cashflow months and opens receivables from both balance tiles", () => {
    const visited: Route[] = [];
    const tree = renderDashboard({
      recentDocs: recentDocuments,
      onNavigate: (route) => visited.push(route),
    });

    const text = allText(tree);
    const strips = findAll<{ testID?: string; horizontal?: boolean }>(tree, "ScrollView");
    for (const id of ["dashboard-periods", "cashflow-months"]) {
      expect(
        Arr.some(strips, (node) => node.props.testID === id && node.props.horizontal === true),
      ).toBe(true);
    }
    expect(text).not.toContain("Hello,");
    expect(text).toContain("Revenue");
    expect(text).toContain("Expenses");
    expect(text).toContain("Unpaid");
    expect(text).toContain("Overdue");
    expect(text).toContain("2 invoices");
    expect(text).toContain("Incomplete expenses");
    expect(text).toContain("2026-0042");
    expect(text).toContain("Novák s.r.o.");
    expect(text).toContain(formatMoney("en", money(4500)));
    const quickActions = findAll<{ readonly testID?: string }>(tree, "Pressable");
    expect(
      Arr.some(
        quickActions,
        (node) => node.props.testID === `dashboard-quick-actions-${sampleDoc.id}`,
      ),
    ).toBe(true);
    expect(
      Arr.some(
        quickActions,
        (node) => node.props.testID === `recent-document-quick-actions-${sampleDoc.id}`,
      ),
    ).toBe(true);
    for (const point of sampleDashboard.cashflow) {
      expect(text).toContain(formatMonthShort("en", point.month));
    }
    const max = maxCashflowAmount(sampleDashboard.cashflow);
    expect(text).toContain(
      `Max ${formatCompactMoney("en", { amount: max, currency: CurrencyCode.make("CZK") })}`,
    );
    const defaultMonth = defaultCashflowMonth(sampleDashboard.cashflow);
    expect(defaultMonth).toBe("2026-11");
    expect(text).toContain(formatMonth("en", "2026-11"));

    const pressables = findAll<{
      testID?: string;
      accessibilityLabel?: string;
      onPress?: () => void;
    }>(tree, "Pressable");
    // Create actions live in the tab dock's "+" menu, not on the Dashboard.
    expect(
      Arr.filter(pressables, (p) => Str.startsWith("dashboard-action-")(p.props.testID ?? "")),
    ).toEqual([]);
    Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => p.props.accessibilityLabel === "Unpaid"),
    )?.props.onPress?.();
    Option.getOrUndefined(
      Arr.findFirst(pressables, (p) => p.props.accessibilityLabel === "Overdue"),
    )?.props.onPress?.();

    expect(Arr.map(visited, (r) => r._tag)).toEqual(["Reports", "Reports"]);
    const report: Route = {
      _tag: "Reports",
      ws: baseWorkspace.slug,
      report: "receivables",
      period: Period.make("2026-11"),
    };
    expect(visited.slice(-2)).toEqual([report, report]);
  });

  test("shows the verified empty-workspace checklist in place of the tiles and opens Team", () => {
    const visited: Route[] = [];
    const tree = renderDashboard({
      hasExpenses: RemoteOps.ready(false),
      onNavigate: (route) => visited.push(route),
    });
    const labels = ["Add a contact", "Create your first invoice", "Invite your accountant"];
    const text = allText(tree);
    expect(text).toContain("Get started");
    expect(text).not.toContain("Revenue");
    expect(text).not.toContain("Quick actions");
    for (const label of labels) {
      expect(text).toContain(label);
      Option.getOrUndefined(
        Arr.findFirst(
          findAll<{ onPress?: () => void }>(tree, "Pressable"),
          (p) => allText(p) === label,
        ),
      )?.props.onPress?.();
    }
    const ws = baseWorkspace.slug;
    expect(visited).toEqual([
      { _tag: "Contact", ws, id: "new", mode: "edit" },
      { _tag: "DocumentNew", ws, kind: "invoice" },
      { _tag: "Settings", ws, section: "team" },
    ]);
    const pendingTree = renderDashboard({ hasExpenses: RemoteOps.idle });
    expect(allText(pendingTree)).not.toContain("Get started");
    expect(allText(pendingTree)).not.toContain("Revenue");
    expect(allText(pendingTree)).not.toContain("Quick actions");

    const refreshingEmptyTree = renderDashboard({
      recentDocs: RemoteOps.load(noDocuments),
      hasExpenses: RemoteOps.load(RemoteOps.ready(false)),
    });
    expect(allText(refreshingEmptyTree)).toContain("Get started");
    expect(allText(refreshingEmptyTree)).not.toContain("Revenue");
    expect(allText(refreshingEmptyTree)).not.toContain("Quick actions");

    expect(
      allText(
        renderDashboard({
          workspace: { ...baseWorkspace, role: "member" },
          hasExpenses: RemoteOps.ready(false),
        }),
      ),
    ).not.toContain("Invite your accountant");
  });

  test("shows embedded workspace activity when the recent document list is unavailable", () => {
    const text = allText(
      renderDashboard({ recentDocs: RemoteOps.fail(RemoteOps.idle, UiError.offline) }),
    );
    expect(text).toContain("Recent activity");
    expect(text).toContain("Recent documents");
    expect(text).toContain("Novák s.r.o.");
    expect(text).toContain("2026-0042");
    expect(text).toContain("Sent");
    expect(text).toContain("Viewed");
    expect(text).toContain("Payment recorded");
  });

  test("hides quick actions for a closed workspace", () => {
    const tree = renderDashboard({
      workspace: { ...baseWorkspace, closed: true },
      dashboard: RemoteOps.ready({ ...sampleDashboard, overdueDocuments: [] }),
    });

    const text = allText(tree);
    expect(text).not.toContain("Quick actions");
    expect(text).toContain("Nothing is overdue. Nice.");
  });

  test("shows retryable error banner when dashboard fails offline", () => {
    let retried = 0;
    const tree = renderDashboard({
      dashboard: RemoteOps.fail(RemoteOps.idle, UiError.offline),
      onRetryDashboard: () => retried++,
    });

    expect(allText(tree)).toContain("Try again");
    const retryBtn = Option.getOrUndefined(
      Arr.findFirst(findAll<{ onPress?: () => void; children?: unknown }>(tree, "Pressable"), (p) =>
        Str.includes("Try again")(allText(p)),
      ),
    );
    retryBtn?.props.onPress?.();
    expect(retried).toBe(1);
  });
});
