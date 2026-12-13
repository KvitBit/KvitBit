import { expect, test } from "bun:test";
import { WorkspaceId, WorkspaceSlug, type WorkspaceSummary } from "@kvitbit/domain/contract";
import { sessionCookie } from "@kvitbit/ui-port/api/transport";
import * as Str from "effect/String";
import { makeApiRunner } from "../../runtime/api-client-runtime";
import { ApiContext } from "../../runtime/api-context";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { TestProviders } from "../../testing/providers";
import { WorkspaceProvider } from "../../workspace/workspace-provider";

import { DashboardPeriod } from "./dashboard-screen";
import type { DashboardPeriodPreset } from "./model";

const workspace: WorkspaceSummary = {
  id: WorkspaceId.make("01937c7a-0000-7000-8000-000000000001"),
  slug: WorkspaceSlug.make("acme"),
  name: "Acme s.r.o.",
  role: "accountant",
  memberCount: 1,
  taxRegime: "vat_payer",
  closed: false,
};
const root = clientRoot();
const text = () => root.container().textContent ?? "";

test("drops previous dashboard totals when the selected period fails offline", async () => {
  let dashboardCalls = 0;
  using server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (!Str.endsWith("/reports/dashboard")(url.pathname)) {
        return Response.json({ _tag: "NotFound", entity: "Dashboard" }, { status: 404 });
      }
      dashboardCalls += 1;
      if (dashboardCalls > 1) return new Response(null, { status: 503 });
      const zero = { amount: "0.00", currency: "CZK" };
      const revenue = { amount: "777.00", currency: "CZK" };
      return Response.json({
        period: {
          from: url.searchParams.get("from"),
          to: url.searchParams.get("to"),
        },
        revenue,
        unpaid: zero,
        overdue: { total: zero, count: 0 },
        expenses: zero,
        incompleteExpenses: 0,
        overdueDocuments: [],
        recentActivity: [],
        cashflow: [],
      });
    },
  });
  const runner = makeApiRunner(server.url.origin, sessionCookie, () => "en");

  const render = (preset: DashboardPeriodPreset) =>
    root.render(
      <TestProviders>
        <ApiContext.Provider value={runner}>
          <WorkspaceProvider
            workspace={workspace}
            workspaces={[workspace]}
            reload={() => undefined}
          >
            <DashboardPeriod
              workspace={workspace}
              preset={preset}
              onSelectPreset={() => undefined}
            />
          </WorkspaceProvider>
        </ApiContext.Provider>
      </TestProviders>,
    );
  try {
    await render("this_month");
    await waitForRender({
      check: () => dashboardCalls === 1 && Str.includes("777")(text()),
      attempts: 100,
      label: "current dashboard totals",
    });

    await render("last_month");
    await waitForRender({
      check: () => dashboardCalls === 2,
      attempts: 100,
      label: "offline last-month dashboard",
    });

    expect(Str.includes("777")(text())).toBe(false);
  } finally {
    await root.render(null);
    await runner.dispose();
  }
});
