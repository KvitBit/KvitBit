import { describe, expect, test } from "bun:test";
import * as Str from "effect/String";
import { href } from "../../src/app/routing";
import type { SessionState } from "../../src/app/session";
import { demoId } from "../../src/demo/shell";
import { anonymous, renderPath, signedIn, WS } from "../support";

const unknownSession: SessionState = { _tag: "Unknown" };
const docId = demoId(200);
const contactId = demoId(100);
const expenseId = demoId(300);
const templateId = demoId(400);
const movementId = demoId(500);

describe("Route-matched session splash and in-page loading skeletons", () => {
  test("Dashboard session splash matches Dashboard loaded chrome in en and cs", async () => {
    const en = await renderPath(`/w/${WS}`, { locale: "en", session: unknownSession });
    expect(en.html).toContain('aria-busy="true"');
    expect(en.html).toContain(
      "@container mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 pt-4 pb-8 @[768px]:px-7 @[768px]:pt-6 @[768px]:pb-12",
    );
    expect(en.html).toContain("kb-skeleton");
    expect(en.html).toContain("Dashboard");
    expect(en.html).toContain("Revenue (period)");
    expect(en.html).toContain("Unpaid");
    expect(en.html).toContain("Overdue");
    expect(en.html).toContain("Expenses (period)");
    expect(en.html).toContain(
      'class="grid grid-cols-1 gap-3 @[360px]:grid-cols-2 @[760px]:grid-cols-4" data-slot="dashboard-kpis"',
    );
    expect(en.html).toContain("Cashflow (12 months)");
    expect(en.html).toContain('data-slot="bar-chart"');
    expect(en.html).toContain("Recent activity");
    expect(en.html).toContain("Most overdue");
    expect(en.html).toContain("Workspace setup");

    const cs = await renderPath(`/w/${WS}`, { locale: "cs", session: unknownSession });
    expect(cs.html).toContain("Přehled");
    expect(cs.html).toContain("Tržby za období");
    expect(cs.html).toContain("Peněžní toky (12 měsíců)");
    expect(cs.html).toContain('data-slot="bar-chart"');
    expect(cs.html).toContain("Nedávná aktivita");
    expect(cs.html).toContain("Nejdéle po splatnosti");
    expect(cs.html).toContain("Nastavení pracovního prostoru");
  });

  test("Dashboard in-page loading state renders KPI labels, bar chart, and bordered list rows", async () => {
    const en = await renderPath(`/w/${WS}`, { locale: "en", session: signedIn });
    expect(en.html).toContain("Revenue (period)");
    expect(en.html).toContain("Expenses (period)");
    expect(en.html).toContain(
      'class="grid grid-cols-1 gap-3 @[360px]:grid-cols-2 @[760px]:grid-cols-4" data-slot="dashboard-kpis"',
    );
    expect(en.html).toContain('data-slot="bar-chart"');
    expect(en.html).toContain("Incoming");
    expect(en.html).toContain("Outgoing");
    expect(en.html).toContain("kb-skeleton");
  });

  test("workspace switcher exposes a stable hook on its create-workspace item", async () => {
    const { html } = await renderPath(`/w/${WS}`, { locale: "en", session: signedIn });
    expect(html).toContain('data-testid="workspace-switcher"');
    expect(html).toContain('data-testid="workspace-switcher-create"');
  });

  test("Document routes render matching splash and loading skeletons across tabs", async () => {
    const listSplash = await renderPath(`/w/${WS}/documents`, {
      locale: "en",
      session: unknownSession,
    });
    expect(listSplash.html).toContain("Documents");
    expect(listSplash.html).toContain('data-slot="tabs"');
    expect(listSplash.html).toContain("<table");
    expect(listSplash.html).toContain("text-right");

    for (const tab of ["preview", "payments", "share", "history"] as const) {
      const path = `/w/${WS}/documents/${docId}?tab=${tab}`;
      const splash = await renderPath(path, { locale: "en", session: unknownSession });
      const loading = await renderPath(path, { locale: "en", session: signedIn });
      for (const html of [splash.html, loading.html]) {
        expect(html).toContain('data-slot="tabs"');
        expect(html).toContain("kb-skeleton");
      }
    }

    const newSplash = await renderPath(`/w/${WS}/documents/new/invoice`, {
      locale: "en",
      session: unknownSession,
    });
    expect(newSplash.html).toContain("Customer");
    expect(newSplash.html).toContain("Dates");
    expect(newSplash.html).toContain("Preview");

    const editSplash = await renderPath(`/w/${WS}/documents/${docId}/edit`, {
      locale: "en",
      session: unknownSession,
    });
    expect(editSplash.html).toContain("Customer");
    expect(editSplash.html).toContain("Preview");
  });

  test("Templates, Contacts, Price list, and Expenses routes render matching splash and loading skeletons", async () => {
    const cases: ReadonlyArray<{ readonly path: string; readonly markers: ReadonlyArray<string> }> =
      [
        { path: `/w/${WS}/templates`, markers: ["Invoice templates", 'data-slot="card"'] },
        { path: `/w/${WS}/templates/new`, markers: ["New template", 'data-slot="field"'] },
        {
          path: `/w/${WS}/templates/${templateId}`,
          markers: ['data-slot="tabs"', 'data-slot="field"'],
        },
        {
          path: `/w/${WS}/templates/${templateId}?tab=runs`,
          markers: ['data-slot="tabs"', "Run history"],
        },
        { path: `/w/${WS}/contacts`, markers: ["Contacts", "<table"] },
        {
          path: `/w/${WS}/contacts/${contactId}`,
          markers: ["Details", "Billing defaults", "<table"],
        },
        {
          path: `/w/${WS}/contacts/${contactId}?mode=edit`,
          markers: ["Billing defaults", 'data-slot="field"'],
        },
        { path: `/w/${WS}/contacts/new?mode=edit`, markers: ["New contact", 'data-slot="field"'] },
        { path: `/w/${WS}/price-list`, markers: ["Price list", "<table"] },
        { path: `/w/${WS}/expenses`, markers: ["Expenses", "border-dashed", "<table"] },
        { path: `/w/${WS}/expenses/capture`, markers: ["Capture receipt", 'data-slot="card"'] },
        {
          path: `/w/${WS}/expenses/${expenseId}`,
          markers: ['data-slot="expense-split"', "Attachment"],
        },
        {
          path: `/w/${WS}/expenses/${expenseId}?mode=edit`,
          markers: ['data-slot="expense-split"', 'data-slot="field"'],
        },
        {
          path: `/w/${WS}/expenses/new?mode=edit`,
          markers: ['data-slot="expense-split"', "New expense"],
        },
        {
          path: `/w/${WS}/bank-movements`,
          markers: ["Bank movements", "<table"],
        },
        {
          path: `/w/${WS}/bank-movements/${movementId}`,
          markers: ["Bank movement", "Linked payments"],
        },
      ];

    for (const entry of cases) {
      const splash = await renderPath(entry.path, { locale: "en", session: unknownSession });
      expect(splash.html).toContain("kb-skeleton");
      for (const marker of entry.markers) {
        expect(splash.html).toContain(marker);
      }
    }

    const contactDetailLoading = await renderPath(`/w/${WS}/contacts/${contactId}`, {
      locale: "en",
      session: signedIn,
    });
    expect(contactDetailLoading.html).toContain("Billing defaults");
    expect(contactDetailLoading.html).toContain("<table");

    const contactEditLoading = await renderPath(`/w/${WS}/contacts/${contactId}?mode=edit`, {
      locale: "en",
      session: signedIn,
    });
    expect(contactEditLoading.html).toContain("Billing defaults");
    expect(contactEditLoading.html).toContain('data-slot="field"');

    const expenseDetailLoading = await renderPath(`/w/${WS}/expenses/${expenseId}`, {
      locale: "en",
      session: signedIn,
    });
    expect(expenseDetailLoading.html).toContain('data-slot="expense-split"');

    const expenseEditLoading = await renderPath(`/w/${WS}/expenses/${expenseId}?mode=edit`, {
      locale: "en",
      session: signedIn,
    });
    expect(expenseEditLoading.html).toContain('data-slot="expense-split"');
    expect(expenseEditLoading.html).toContain('data-slot="field"');
  });

  test("Reports render report-specific KPI, chart, and table skeletons across all 6 report tabs", async () => {
    const reports = [
      { kind: "revenue", hasChart: true, header: "Group" },
      { kind: "expenses", hasChart: true, header: "Group" },
      { kind: "cashflow", hasChart: true, header: "Money in" },
      { kind: "receivables", hasChart: true, header: "Customer" },
      { kind: "vat_summary", hasChart: true, header: "Output VAT" },
      { kind: "profit", hasChart: false, header: "Profit" },
    ] as const;

    for (const r of reports) {
      const path = href({ _tag: "Reports", ws: WS, report: r.kind, period: "2026" });
      for (const session of [unknownSession, signedIn] as const) {
        const rendered = await renderPath(path, { locale: "en", session });
        expect(rendered.html).toContain("kb-skeleton");
        expect(rendered.html).toContain("<table");
        expect(rendered.html).toContain(r.header);
        expect(Str.includes('data-slot="bar-chart"')(rendered.html)).toBe(r.hasChart);
      }
    }
  });

  test("Settings, More, Account, Onboarding, and magic callback render matching skeletons", async () => {
    const settingSections = [
      { slug: "issuing-entity", marker: 'data-slot="field"' },
      { slug: "bank-accounts", marker: "<table" },
      { slug: "numbering", marker: "<table" },
      { slug: "team", marker: "<table" },
      { slug: "api-keys", marker: "<table" },
      { slug: "connected-apps", marker: "<table" },
      { slug: "address-books", marker: "<table" },
    ] as const;

    for (const s of settingSections) {
      const path = `/w/${WS}/settings/${s.slug}`;
      const splash = await renderPath(path, { locale: "en", session: unknownSession });
      const loading = await renderPath(path, { locale: "en", session: signedIn });
      for (const html of [splash.html, loading.html]) {
        expect(html).toContain('data-slot="tabs"');
        expect(html).toContain("kb-skeleton");
        expect(html).toContain(s.marker);
      }
    }

    const moreSplash = await renderPath(`/w/${WS}/more`, {
      locale: "en",
      session: unknownSession,
    });
    expect(moreSplash.html).toContain("More");
    expect(moreSplash.html).toContain("Workspace settings");

    for (const tab of ["profile", "security", "sessions"] as const) {
      const path = `/account/${tab}`;
      const splash = await renderPath(path, { locale: "en", session: unknownSession });
      expect(splash.html).toContain("Account");
      expect(splash.html).toContain('data-slot="tabs"');
      expect(splash.html).toContain("kb-skeleton");
    }

    const securityLoading = await renderPath("/account/security", {
      locale: "en",
      session: signedIn,
    });
    expect(securityLoading.html).toContain("<table");
    expect(securityLoading.html).toContain("kb-skeleton");

    const sessionsLoading = await renderPath("/account/sessions", {
      locale: "en",
      session: signedIn,
    });
    expect(sessionsLoading.html).toContain("<table");
    expect(sessionsLoading.html).toContain("IP");

    const onboardingSplash = await renderPath("/onboarding", {
      locale: "en",
      session: unknownSession,
    });
    expect(onboardingSplash.html).toContain("max-w-4xl");
    expect(onboardingSplash.html).toContain("kb-skeleton");

    const magicSplash = await renderPath("/sign-in?magic=complete", {
      locale: "en",
      session: unknownSession,
    });
    expect(magicSplash.html).toContain('aria-busy="true"');
    expect(magicSplash.html).toContain("kb-skeleton");
  });

  test("Public loading pages render full structured skeletons", async () => {
    const share = await renderPath("/i/v1.demo-share-token", { locale: "en", session: anonymous });
    expect(share.html).toContain("Payment details");
    expect(share.html).toContain("<table");
    expect(share.html).toContain("kb-skeleton");

    const consent = await renderPath("/oauth/consent?consent_id=demo-consent", {
      locale: "en",
      session: signedIn,
    });
    expect(consent.html).toContain("Permissions");
    expect(consent.html).toContain("<table");
    expect(consent.html).toContain("kb-skeleton");

    const invite = await renderPath("/invite/demo-invite-token", {
      locale: "en",
      session: anonymous,
    });
    expect(invite.html).toContain("<dl");
    expect(invite.html).toContain("kb-skeleton");

    const android = await renderPath("/android", { locale: "en", session: anonymous });
    expect(android.html).toContain("<dl");
    expect(android.html).toContain("kb-skeleton");
  });
});
