import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { CurrencyCode, DashboardView } from "@kvitbit/domain";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Dashboard from "../../src/page/documents/dashboard.etsx";
import { DocumentSummaryData, fmtMoney } from "../../src/page/documents/shared.etsx";
import { ctxFor, renderPath, WS } from "../support";
import { runCommand, sessionWithRole } from "./fixtures";

const bd = (n: number) => BigDecimal.fromBigInt(BigInt(n));

const reportDocument = {
  id: "0193a000-0000-7000-8000-000000000601",
  kind: "invoice" as const,
  number: "2026-0041",
  contact: { id: "0193a000-0000-7000-8000-000000000201", name: "Alza.cz a.s." },
};

const sampleDashboard = Effect.runSync(
  Schema.decodeEffect(DashboardView)({
    period: { from: "2026-01-01", to: "2026-11-24" },
    revenue: { amount: bd(500000), currency: "CZK" },
    unpaid: { amount: bd(87120), currency: "CZK" },
    overdue: { total: { amount: bd(87120), currency: "CZK" }, count: 1 },
    expenses: { amount: bd(120000), currency: "CZK" },
    incompleteExpenses: 2,
    overdueDocuments: [
      {
        ...reportDocument,
        currency: "EUR",
        dueOn: "2026-10-29",
        daysOverdue: 26,
        outstanding: { amount: bd(450), currency: "EUR" },
        outstandingCzk: { amount: bd(11000), currency: "CZK" },
      },
    ],
    recentActivity: [
      { id: "paid", kind: "paid", at: "2026-11-02T10:00:00Z", document: reportDocument },
      { id: "viewed", kind: "viewed", at: "2026-10-31T10:00:00Z", document: reportDocument },
      { id: "sent", kind: "sent", at: "2026-10-30T10:00:00Z", document: reportDocument },
    ],
    cashflow: [
      {
        month: "2026-10",
        in: { amount: bd(70000), currency: "CZK" },
        out: { amount: bd(20000), currency: "CZK" },
        net: { amount: bd(50000), currency: "CZK" },
      },
      {
        month: "2026-11",
        in: { amount: bd(90000), currency: "CZK" },
        out: { amount: bd(25000), currency: "CZK" },
        net: { amount: bd(65000), currency: "CZK" },
      },
    ],
  }),
);

const sampleRecent = Effect.runSync(
  Schema.decodeEffect(Schema.Array(DocumentSummaryData))([
    {
      id: "0193a000-0000-7000-8000-000000000601",
      kind: "invoice",
      number: "2026-0041",
      status: "issued",
      locked: false,
      settlement: "unpaid",
      overdue: true,
      revision: 1,
      contact: { id: "0193a000-0000-7000-8000-000000000201", name: "Alza.cz a.s." },
      issuedOn: "2026-10-15",
      dueOn: "2026-10-29",
      total: { amount: bd(87120), currency: "CZK" },
    },
  ]),
);

describe("Dashboard page (Screen 08)", () => {
  const route: Dashboard.Route = { _tag: "Dashboard", ws: WS };

  const renderLoaded = (
    locale: "cs" | "en",
    data: DashboardView,
    snapshotAt: number | null = null,
  ) => {
    const ctx = ctxFor({ route, locale });
    const initial = Dashboard.init(route, ctx).model;
    const { model } = Dashboard.update(
      initial,
      Dashboard.Message.LoadedDashboard({ seq: 1, data, snapshotAt }),
      ctx,
    );
    const send = createSend<Dashboard.Message>(Symbol("DashboardTest"));
    const component = Html.component({
      name: "DashboardTest",
      model: Dashboard.Model,
      message: Dashboard.Message,
    }).make({
      init: () => model,
      update: ($) => $.model,
      view: (h, current) => renderActions(h, Dashboard.view(current, ctx, send)),
    });
    return Effect.runPromise(HtmlServer.renderToHtml(component, {}));
  };

  test("renders both dashboard lists with localized activity and preview links", async () => {
    const { html } = await renderLoaded("en", sampleDashboard);
    expect(html).toContain('aria-label="Most overdue"');
    expect(html).toContain(`data-testid="document-row-actions-${reportDocument.id}"`);
    expect(html).toContain('aria-label="Recent activity"');
    expect(html).toContain("Alza.cz a.s. · 2026-0041");
    expect(html).toContain("26 days overdue");
    expect(html).toContain('datetime="2026-10-29"');
    expect(html).toContain(fmtMoney("en", { amount: bd(450), currency: CurrencyCode.make("EUR") }));
    expect(html).toContain("Payment recorded for 2026-0041");
    expect(html).toContain("Alza.cz a.s. viewed 2026-0041");
    expect(html).toContain("2026-0041 sent to Alza.cz a.s.");
    expect(html).toContain(`href="/w/${WS}/documents/${reportDocument.id}"`);
    const cs = await renderLoaded("cs", sampleDashboard);
    expect(cs.html).toContain("Nejdéle po splatnosti");
    expect(cs.html).toContain("Nedávná aktivita");
    expect(cs.html).toContain("Zaznamenána platba k 2026-0041");
    expect(cs.html).toContain("2026-0041 zobrazeno");
    expect(cs.html).toContain("2026-0041 odesláno");
  });

  test("labels an offline dashboard with its last confirmed time", async () => {
    const { html } = await renderLoaded("en", sampleDashboard, Date.parse("2026-12-13T10:15:00Z"));
    expect(html).toContain('role="status"');
    expect(html).toContain("Last confirmed");
    expect(html).toContain("2026");
  });

  test("renders the empty lists and keeps the overdue documents link and checklist", async () => {
    const { html } = await renderLoaded("en", {
      ...sampleDashboard,
      overdueDocuments: [],
      recentActivity: [],
    });
    expect(html).toContain("Nothing is overdue.");
    expect(html).toContain("No activity yet.");
    expect(html).toContain(`href="/w/${WS}/documents?overdue=true"`);
    expect(html).toContain('data-slot="checklist-cta"');
  });

  test("renders KPI cards in a 2-column tile grid from 360px container width with overflow-safe typography", async () => {
    const { html } = await renderLoaded("en", sampleDashboard);
    expect(html).toContain(
      'class="grid grid-cols-1 gap-3 @kpi:grid-cols-2 @split:grid-cols-4" data-slot="dashboard-kpis"',
    );
    expect(html).toContain("@container min-w-0");
    expect(html).toContain("@card-compact:text-xl");
    expect(html).toContain("whitespace-normal @card-compact:whitespace-nowrap");
  });

  test("init loads dashboard and recent documents", () => {
    const options = { locale: "cs", _tag: "SignIn" } as const;
    const ctx = ctxFor({ ...options, route });
    const res = Dashboard.init(route, ctx);
    expect(res.model.dashboard._tag).toBe("Loading");
    expect(res.model.recent._tag).toBe("Loading");
    expect(res.commands?.length).toBe(2);
    expect(Dashboard.title(res.model, ctx)).toBe("Přehled");
    expect(Dashboard.title(res.model, ctxFor({ route, locale: "en" }))).toBe("Dashboard");
  });

  test("stale sequence replies are dropped", () => {
    const ctx = ctxFor({ route });
    const { model } = Dashboard.init(route, ctx);
    // seq is 1; a reply for seq 99 must be ignored
    const stale = Dashboard.update(
      model,
      Dashboard.Message.LoadedDashboard({ seq: 99, data: sampleDashboard }),
      ctx,
    );
    expect(stale.model.dashboard._tag).toBe("Loading");

    // current seq 1 succeeds
    const loaded = Dashboard.update(
      stale.model,
      Dashboard.Message.LoadedDashboard({ seq: 1, data: sampleDashboard }),
      ctx,
    );
    expect(loaded.model.dashboard._tag).toBe("Loaded");
  });

  test("checklist dismissal and retry work cleanly", () => {
    const ctx = ctxFor({ route });
    const { model } = Dashboard.init(route, ctx);
    const dismissed = Dashboard.update(model, Dashboard.Message.ClickedDismissChecklist(), ctx);
    expect(dismissed.model.checklistHidden).toBe(true);

    const retried = Dashboard.update(dismissed.model, Dashboard.Message.ClickedRetry(), ctx);
    expect(retried.model.dashboard._tag).toBe("Loading");
    expect(retried.commands?.length).toBe(2);
  });

  test("loaded state transitions with recent queue", () => {
    const ctx = ctxFor({ route });
    const { model } = Dashboard.init(route, ctx);
    const step1 = Dashboard.update(
      model,
      Dashboard.Message.LoadedDashboard({ seq: 1, data: sampleDashboard }),
      ctx,
    );
    const step2 = Dashboard.update(
      step1.model,
      Dashboard.Message.LoadedRecent({ seq: 1, data: sampleRecent }),
      ctx,
    );
    expect(step2.model.recent._tag).toBe("Loaded");
  });

  test("renders cs and en via SSR", async () => {
    const cs = await renderPath(`/w/${WS}`, { locale: "cs" });
    expect(cs.html).toContain("Přehled");
    expect(cs.html).toContain('data-slot="checklist-cta"');
    const en = await renderPath(`/w/${WS}`, { locale: "en" });
    expect(en.html).toContain("Dashboard");
    expect(en.html).toContain("Workspace setup");
  });
  test("recent documents load monetary values from the API response", async () => {
    const ctx = ctxFor({ route });
    const { model, commands } = Dashboard.init(route, ctx);
    const recentCommand = commands?.[1];
    if (recentCommand === undefined) throw new Error("Missing recent documents command");
    const encode = Schema.encodeEffect(Schema.toCodecJson(Schema.Array(DocumentSummaryData)));
    const message = await runCommand({
      commands: [recentCommand],
      fetch: (request) => {
        expect(new URL(request.url).pathname).toEndWith("/documents");
        expect(new URL(request.url).searchParams.get("limit")).toBe("100");
        return Response.json({ items: Effect.runSync(encode(sampleRecent)), nextCursor: null });
      },
    });
    const recent = Dashboard.update(model, message, ctx).model.recent;
    expect(recent._tag).toBe("Loaded");
    if (recent._tag !== "Loaded") throw new Error("Recent documents were not loaded");
    expect(encode(recent.data).pipe(Effect.runSync)).toEqual(
      encode(sampleRecent).pipe(Effect.runSync),
    );
  });

  test("a full bootstrap page only displays the most recent eight documents", async () => {
    const ctx = ctxFor({ route });
    const { model, commands } = Dashboard.init(route, ctx);
    const command = commands?.[1];
    if (command === undefined) throw new Error("Missing recent documents command");
    const encode = Schema.encodeEffect(Schema.toCodecJson(Schema.Array(DocumentSummaryData)));
    const items = Effect.runSync(encode(Arr.flatten(Arr.makeBy(100, () => sampleRecent))));
    const message = await runCommand({
      commands: [command],
      fetch: () => Response.json({ items, nextCursor: "server-cursor" }),
    });
    const recent = Dashboard.update(model, message, ctx).model.recent;
    if (recent._tag !== "Loaded") throw new Error("Recent documents were not loaded");
    expect(recent.data).toHaveLength(8);
  });

  test("accountants can read the dashboard without draft creation links", async () => {
    const { html } = await renderPath(`/w/${WS}`, {
      locale: "en",
      session: sessionWithRole("accountant"),
    });
    expect(html).toContain("Dashboard");
    expect(html).not.toContain("New invoice");
    expect(html).not.toContain("New proforma");
    expect(html).not.toContain(`/w/${WS}/documents/new`);
  });
});
