import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { CurrencyCode, IsoDate, type TaxExportView, TaxOfficeCode } from "@kvitbit/domain/contract";
import { createSend, renderActions } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";

import type { PageContext } from "../../src/app/page";
import { href } from "../../src/app/routing";
import { workplaceOptions } from "../../src/app/tax-workplaces";
import * as Reports from "../../src/page/records/reports.etsx";
import * as TaxExport from "../../src/page/records/tax-export.etsx";
import { runCommand } from "../documents/fixtures";
import { mockWire, run as runApi } from "../public/wire";
import { ctxFor, renderPath, WS } from "../support";

const WORKPLACE_CODE = /^\d{4}$/;
const DISABLED_DOWNLOAD = /<button[^>]*disabled[^>]*>[\s\S]*?Stáhnout XML/;

const route: Reports.Route = { _tag: "Reports", ws: WS, report: "vat_summary", period: "2026" };
const ctxAt = (today: string, locale: "cs" | "en" = "en") => ctxFor({ route, today, locale });

const step = (model: TaxExport.Model, message: TaxExport.Message, ctx: PageContext) =>
  TaxExport.update(model, message, ctx);

const run = (
  ctx: PageContext,
  messages: ReadonlyArray<TaxExport.Message>,
  model = TaxExport.init(ctx).model,
) => Arr.reduce(messages, model, (current, message) => step(current, message, ctx).model);

const VIEW: TaxExportView = {
  form: "DPHDP3",
  period: {
    year: 2026,
    month: 11,
    quarter: null,
    from: IsoDate.make("2026-11-01"),
    to: IsoDate.make("2026-11-30"),
  },
  filename: "DPHDP3-2026-11.xml",
  summary: [
    {
      key: "output_vat",
      amount: { amount: BigDecimal.fromStringUnsafe("2100"), currency: CurrencyCode.make("CZK") },
    },
    { key: "kh_a4_rows", count: 3 },
  ],
  warnings: [{ code: "no_activity", severity: "info" }],
  blocked: false,
};

const BLOCKED: TaxExportView = {
  ...VIEW,
  warnings: [
    { code: "missing_taxpayer_dic", severity: "error" },
    { code: "missing_counterparty_dic", severity: "warning", subject: "FV-2026-0042", count: 2 },
  ],
  blocked: true,
};

const render = async (model: TaxExport.Model, ctx: PageContext): Promise<string> => {
  const panel = Html.component({
    name: "TaxExportFixture",
    model: TaxExport.Model,
    message: TaxExport.Message,
  }).make({
    init: () => model,
    update: ($) => $.model,
    view: (h, current) => {
      const send = createSend<TaxExport.Message>(Symbol("test"));
      return renderActions(h, TaxExport.view(current, ctx, send));
    },
  });
  const { html } = await Effect.runPromise(HtmlServer.renderToHtml(panel, {}));
  return html;
};

const withOffice = [
  TaxExport.Message.ChangedOffice({ office: "451" }),
] satisfies ReadonlyArray<TaxExport.Message>;

describe("tax export panel", () => {
  test("loads workspace filing defaults before VAT preview and resets the workplace on a new office", async () => {
    const ctx = ctxAt("2026-12-08");
    const defaults = {
      officeCode: "451",
      workplaceCode: "2001",
      subjectType: "P",
      defaultExpenseMode: "actual",
    };
    const wire = mockWire((req) =>
      Str.endsWith(new URL(req.url).pathname, "/tax-profile/defaults")
        ? Response.json(defaults)
        : new Response(null, { status: 404 }),
    );
    try {
      const loaded = await runApi(TaxExport.init(ctx).commands?.[0]);
      const model = run(ctx, [loaded]);
      expect(model).toMatchObject({
        office: "451",
        workplace: "2001",
        subjectType: "P",
        expenseMode: "actual",
      });
      expect(await render(model, ctx)).toContain("PRAHA 1 (2001)");
      expect(run(ctx, [TaxExport.Message.SubmittedPreview()], model).previewKey).toContain(
        "office=451&workplace=2001&subjectType=P",
      );
      const changed = run(
        ctx,
        [
          TaxExport.Message.ChangedOffice({ office: "452" }),
          TaxExport.Message.ChangedForm({ form: "DPFDP7" }),
          TaxExport.Message.SubmittedPreview(),
        ],
        model,
      );
      expect(changed.workplace).toBe("");
      expect(changed.previewKey).toContain("office=452&workplace=&");
      const edited = run(ctx, [
        TaxExport.Message.ChangedOffice({ office: "452" }),
        TaxExport.Message.ChangedSubjectType({ subjectType: null }),
        loaded,
      ]);
      expect(edited).toMatchObject({ office: "452", workplace: "", subjectType: null });
    } finally {
      wire.mockRestore();
    }
  });

  test("territorial choices belong to one office and retain an old saved code", () => {
    const all = new Set<string>();
    for (const office of TaxOfficeCode.literals) {
      const options = workplaceOptions({ office, current: "" });
      expect(options.length).toBeGreaterThan(0);
      for (const { value } of options) {
        expect(value).toMatch(WORKPLACE_CODE);
        expect(all.has(value)).toBe(false);
        all.add(value);
      }
    }
    expect(workplaceOptions({ office: "452", current: "9999" })[0]?.value).toBe("9999");
    expect(
      Arr.some(workplaceOptions({ office: "452", current: "" }), ({ value }) => value === "2001"),
    ).toBe(false);
  });

  test("defaults to the previous month, the previous year and řádné, and restores choices", () => {
    const ctx = ctxAt("2026-02-15");
    const { model, commands } = TaxExport.init(ctx);
    expect(model).toMatchObject({
      form: "DPHDP3",
      cadence: "month",
      vatPeriod: "2026-01",
      incomeYear: 2025,
      office: null,
      filingType: "B",
      // Not chosen: the server takes it from the legal form (an s.r.o. gets P).
      subjectType: null,
    });
    expect(commands?.length).toBe(1);

    const quarterly = step(model, TaxExport.Message.ChangedCadence({ cadence: "quarter" }), ctx);
    expect(quarterly.model.vatPeriod).toBe("2025-Q4");

    const restored = step(
      model,
      TaxExport.Message.RestoredPrefs({
        prefs: { office: "460", workplace: "2901", subjectType: "P" },
      }),
      ctx,
    ).model;
    expect(restored).toMatchObject({ office: "460", workplace: "2901", subjectType: "P" });

    const chosen = run(ctx, [
      ...withOffice,
      TaxExport.Message.RestoredPrefs({
        prefs: { office: "460", workplace: "2901", subjectType: "P" },
      }),
    ]);
    expect(chosen.office).toBe("451");
    expect(chosen.workplace).toBe("");
  });

  test("an incomplete query shows field errors instead of requesting", async () => {
    const ctx = ctxAt("2026-12-08");
    const missing = step(TaxExport.init(ctx).model, TaxExport.Message.SubmittedPreview(), ctx);
    expect(missing.model.showErrors).toBe(true);
    expect(missing.commands).toHaveLength(1);
    expect(await runCommand({ commands: missing.commands })).toEqual(
      TaxExport.Message.FocusedOffice(),
    );
    const html = await render(missing.model, ctx);
    expect(html).toContain("Select a tax office to preview the export.");
    expect(html).toContain("From legal form");

    const workplace = run(ctx, [
      ...withOffice,
      TaxExport.Message.ChangedWorkplace({ workplace: "29a" }),
    ]);
    const rejected = step(workplace, TaxExport.Message.SubmittedPreview(), ctx);
    expect(rejected.commands ?? []).toEqual([]);
    expect(await render(rejected.model, ctx)).toContain("Enter four digits.");
  });

  test("the preview query follows the form: VAT period and taxpayer type, or year and expenses", () => {
    const ctx = ctxAt("2026-12-08");
    const vat = step(
      run(ctx, [...withOffice, TaxExport.Message.ChangedWorkplace({ workplace: " 2001 " })]),
      TaxExport.Message.SubmittedPreview(),
      ctx,
    );
    expect(vat.commands?.length).toBe(1);
    expect(vat.model.preview._tag).toBe("Loading");
    expect(vat.model.previewKey).toBe(
      "DPHDP3?year=2026&month=11&office=451&workplace=2001&filingType=B",
    );

    const kh = run(ctx, [
      ...withOffice,
      TaxExport.Message.ChangedForm({ form: "DPHKH1" }),
      TaxExport.Message.ChangedCadence({ cadence: "quarter" }),
      TaxExport.Message.ChangedFilingType({ filingType: "O" }),
      TaxExport.Message.SubmittedPreview(),
    ]);
    expect(kh.previewKey).toBe("DPHKH1?year=2026&quarter=3&office=451&filingType=O");

    const chosen = run(ctx, [
      ...withOffice,
      TaxExport.Message.ChangedSubjectType({ subjectType: "F" }),
      TaxExport.Message.SubmittedPreview(),
    ]);
    expect(chosen.previewKey).toBe(
      "DPHDP3?year=2026&month=11&office=451&subjectType=F&filingType=B",
    );
    const auto = run(
      ctx,
      [
        TaxExport.Message.ChangedSubjectType({ subjectType: null }),
        TaxExport.Message.SubmittedPreview(),
      ],
      chosen,
    );
    expect(auto.previewKey).toBe("DPHDP3?year=2026&month=11&office=451&filingType=B");

    const sh = run(ctx, [TaxExport.Message.ChangedForm({ form: "DPHSHV" })], kh);
    expect(sh.filingType).toBe("R");

    const dpfo = run(ctx, [
      ...withOffice,
      TaxExport.Message.ChangedForm({ form: "DPFDP7" }),
      TaxExport.Message.ChangedExpenseMode({ expenseMode: "actual" }),
      TaxExport.Message.SubmittedPreview(),
    ]);
    expect(dpfo.previewKey).toBe("DPFDP7?year=2025&office=451&filingType=B&expenseMode=actual");
  });

  test("a legal person's control statement is monthly and every form offers its filing types", async () => {
    const ctx = ctxAt("2026-12-08");
    const quarterlyKh = run(ctx, [
      ...withOffice,
      TaxExport.Message.ChangedForm({ form: "DPHKH1" }),
      TaxExport.Message.ChangedCadence({ cadence: "quarter" }),
    ]);
    const legal = step(
      quarterlyKh,
      TaxExport.Message.ChangedSubjectType({ subjectType: "P" }),
      ctx,
    ).model;
    expect(legal).toMatchObject({ cadence: "month", vatPeriod: "2026-11" });
    const legalHtml = await render(legal, ctx);
    expect(legalHtml).toContain("Legal entities file the control statement monthly.");
    expect(legalHtml).not.toContain(">Quarter<");

    const restored = step(
      run(ctx, [
        TaxExport.Message.ChangedForm({ form: "DPHKH1" }),
        TaxExport.Message.ChangedCadence({ cadence: "quarter" }),
      ]),
      TaxExport.Message.RestoredPrefs({
        prefs: { office: "452", workplace: "", subjectType: "P" },
      }),
      ctx,
    ).model;
    expect(restored.cadence).toBe("month");

    const vatReturn = run(ctx, [TaxExport.Message.ChangedForm({ form: "DPHDP3" })], legal);
    expect(vatReturn.cadence).toBe("month");
    expect(await render(vatReturn, ctx)).toContain("Quarter");

    const sh = run(ctx, [TaxExport.Message.ChangedForm({ form: "DPHSHV" })], legal);
    const shHtml = await render(sh, ctx);
    expect(shHtml).toContain("tax-export-filing");
    expect(shHtml).toContain("Subsequent EC sales list");
    const khHtml = await render(legal, ctx);
    expect(khHtml).toContain("Regular corrective");
    expect(khHtml).toContain("Subsequent corrective");
    expect(khHtml).not.toContain("Supplementary");
  });

  test("core's Invalid reasons read as panel copy", async () => {
    const ctx = ctxAt("2026-12-08");
    const submitted = run(ctx, [...withOffice, TaxExport.Message.SubmittedPreview()]);
    const failed = step(
      submitted,
      TaxExport.Message.FailedPreview({
        seq: 1,
        failure: {
          tag: "Invalid",
          surface: "fields",
          text: { key: "error.invalid" },
          issues: [
            {
              path: "quarter",
              text: {
                key: "issue.request.malformed",
                params: { reason: "monthly_for_legal_person" },
              },
            },
          ],
          retryable: false,
          staleRevision: false,
          freshBotProof: false,
          requestId: null,
        },
      }),
      ctx,
    ).model;
    expect(await render(failed, ctx)).toContain(
      "Legal entities file the control statement monthly. Choose a month.",
    );
  });

  test("a blocked preview explains why and never downloads", async () => {
    const ctx = ctxAt("2026-12-08", "cs");
    const submitted = run(ctx, [...withOffice, TaxExport.Message.SubmittedPreview()]);
    const loaded = step(
      submitted,
      TaxExport.Message.LoadedPreview({ seq: 1, result: BLOCKED }),
      ctx,
    ).model;
    const download = step(loaded, TaxExport.Message.RequestedDownload(), ctx);
    expect(download.commands ?? []).toEqual([]);
    expect(download.model.downloading).toBe(false);

    const html = await render(loaded, ctx);
    expect(html).toContain("Firma nemá vyplněné DIČ.");
    expect(html).toContain("Doklad nad 10 000 Kč nemá DIČ protistrany.");
    expect(html).toContain("FV-2026-0042");
    expect(html).toContain("Počet: 2");
    expect(html).toContain("Soubor nejde stáhnout");
    expect(html).toMatch(DISABLED_DOWNLOAD);
  });

  test("a clean preview downloads the previewed file and a settings change hides it", async () => {
    const ctx = ctxAt("2026-12-08");
    const submitted = run(ctx, [...withOffice, TaxExport.Message.SubmittedPreview()]);
    const stale = step(
      submitted,
      TaxExport.Message.LoadedPreview({ seq: 99, result: VIEW }),
      ctx,
    ).model;
    expect(stale.preview._tag).toBe("Loading");

    const loaded = step(
      submitted,
      TaxExport.Message.LoadedPreview({ seq: 1, result: VIEW }),
      ctx,
    ).model;
    const html = await render(loaded, ctx);
    expect(html).toContain("Output VAT");
    expect(html).toContain("Rows: 3");
    expect(html).toContain("There is nothing to report for this period.");
    expect(html).toContain("DPHDP3-2026-11.xml");
    expect(html).toContain('href="https://mojedane.gov.cz"');

    const downloading = step(loaded, TaxExport.Message.RequestedDownload(), ctx);
    expect(downloading.model.downloading).toBe(true);
    expect(downloading.commands?.length).toBe(1);
    const repeat = step(downloading.model, TaxExport.Message.RequestedDownload(), ctx);
    expect(repeat.commands ?? []).toEqual([]);
    const done = step(downloading.model, TaxExport.Message.CompletedDownload(), ctx);
    expect(done.model.downloading).toBe(false);
    expect(done.outMessage?._tag).toBe("Toast");

    const changed = step(
      loaded,
      TaxExport.Message.ChangedSubjectType({ subjectType: "P" }),
      ctx,
    ).model;
    expect(step(changed, TaxExport.Message.RequestedDownload(), ctx).commands ?? []).toEqual([]);
    const changedHtml = await render(changed, ctx);
    expect(changedHtml).not.toContain("DPHDP3-2026-11.xml");
    expect(changedHtml).toContain("The settings changed. Show a new preview.");
  });

  test("a second preview hides the first result until it settles", async () => {
    const ctx = ctxAt("2026-12-08");
    const first = run(ctx, [
      ...withOffice,
      TaxExport.Message.SubmittedPreview(),
      TaxExport.Message.LoadedPreview({ seq: 1, result: VIEW }),
    ]);
    const second = run(
      ctx,
      [TaxExport.Message.ChangedForm({ form: "DPHKH1" }), TaxExport.Message.SubmittedPreview()],
      first,
    );
    expect(second.preview._tag).toBe("Refreshing");
    expect(step(second, TaxExport.Message.RequestedDownload(), ctx).commands ?? []).toEqual([]);
    expect(await render(second, ctx)).not.toContain("DPHDP3-2026-11.xml");

    const kh = { ...VIEW, form: "DPHKH1", filename: "DPHKH1-2026-11.xml" } as const;
    const settled = step(second, TaxExport.Message.LoadedPreview({ seq: 2, result: kh }), ctx);
    expect(await render(settled.model, ctx)).toContain("DPHKH1-2026-11.xml");
    expect(step(settled.model, TaxExport.Message.RequestedDownload(), ctx).commands?.length).toBe(
      1,
    );
  });

  test("the Reports page embeds the panel and routes its messages", async () => {
    const ctx = ctxAt("2026-12-08");
    const page = Reports.init(route, ctx);
    expect(page.model.tax.office).toBeNull();
    const next = Reports.update(
      page.model,
      Reports.Message.Tax({ message: TaxExport.Message.ChangedOffice({ office: "464" }) }),
      ctx,
    );
    expect(next.model.tax.office).toBe("464");

    const cs = await renderPath(`/w/${WS}/reports/vat-summary?period=2026`, { locale: "cs" });
    expect(cs.html).toContain("Daňová podání (EPO XML)");
    expect(cs.html).toContain("Finanční úřad pro Kraj Vysočina");
    const en = await renderPath(`/w/${WS}/reports/revenue?period=2026`, { locale: "en" });
    expect(en.html).toContain("Tax exports (EPO XML)");
  });
});

const DPFO: TaxExportView = {
  ...VIEW,
  form: "DPFDP7",
  period: {
    year: 2025,
    month: null,
    quarter: null,
    from: IsoDate.make("2025-01-01"),
    to: IsoDate.make("2025-12-31"),
  },
  filename: "DPFDP7-2025.xml",
  warnings: [],
};
const PROFILE_PATH = href({ _tag: "Settings", ws: WS, section: "taxProfile" });
const asMember = (ctx: PageContext): PageContext => ({
  ...ctx,
  workspace: ctx.workspace === null ? null : { ...ctx.workspace, role: "member" },
});
const dpfoPreview = [
  ...withOffice,
  TaxExport.Message.ChangedForm({ form: "DPFDP7" }),
  TaxExport.Message.SubmittedPreview(),
] satisfies ReadonlyArray<TaxExport.Message>;

describe("tax profile on a DPFDP7 preview", () => {
  const ctx = ctxAt("2026-12-08");
  const loadedWith = (result: TaxExportView, at = ctx) =>
    step(run(at, dpfoPreview), TaxExport.Message.LoadedPreview({ seq: 1, result }), at).model;

  test("an applied profile shows a badge, linked to Settings for managers only", async () => {
    const applied = { ...DPFO, taxProfile: { applied: true } };
    const owner = await render(loadedWith(applied), ctx);
    expect(owner).toContain("Tax profile applied");
    expect(owner).toContain(`href="${PROFILE_PATH}"`);
    expect(owner).toContain("Set filing defaults in Settings → Tax profile");

    const member = asMember(ctx);
    const memberHtml = await render(loadedWith(applied, member), member);
    expect(memberHtml).toContain("Tax profile applied");
    expect(memberHtml).not.toContain(PROFILE_PATH);
  });

  test("an unapplied profile links managers to Settings and shows members nothing", async () => {
    const unapplied = { ...DPFO, taxProfile: { applied: false } };
    const owner = await render(loadedWith(unapplied), ctx);
    expect(owner).not.toContain("Tax profile applied");
    expect(owner).toContain("Add family, deductions and advances in Settings → Tax profile");
    expect(owner).toContain(`href="${PROFILE_PATH}"`);

    const czech = ctxAt("2026-12-08", "cs");
    expect(await render(loadedWith(unapplied, czech), czech)).toContain(
      "Rodinu, slevy, odpočty a zálohy doplníte v Nastavení → Daňový profil",
    );

    const member = asMember(ctx);
    const memberHtml = await render(loadedWith(unapplied, member), member);
    expect(memberHtml).not.toContain("Add family");
    expect(memberHtml).not.toContain(PROFILE_PATH);
  });

  test("VAT forms and previews without a profile show no note", async () => {
    const vat = step(
      run(ctx, [...withOffice, TaxExport.Message.SubmittedPreview()]),
      TaxExport.Message.LoadedPreview({
        seq: 1,
        result: { ...VIEW, taxProfile: { applied: true } },
      }),
      ctx,
    ).model;
    const vatHtml = await render(vat, ctx);
    expect(vatHtml).toContain("Output VAT");
    expect(vatHtml).not.toContain("Tax profile applied");
    const bare = await render(loadedWith(DPFO), ctx);
    expect(bare).toContain("DPFDP7-2025.xml");
    expect(bare).not.toContain("Tax profile applied");
    expect(vatHtml).toContain(PROFILE_PATH);
  });

  test("ignores known mismatches on load and preview but keeps historical codes", () => {
    const load = (workplaceCode: string) =>
      TaxExport.Message.LoadedDefaults({ defaults: { officeCode: "452", workplaceCode } });
    expect(run(ctx, [load("3001")]).workplace).toBe("");
    expect(run(ctx, [load("9999")]).workplace).toBe("9999");
    expect(
      run(ctx, [TaxExport.Message.LoadedDefaults({ defaults: { workplaceCode: "3001" } })]),
    ).toMatchObject({ office: "461", workplace: "3001" });
    expect(
      loadedWith({ ...DPFO, taxProfile: { applied: true, workplaceCode: "3001" } }).workplace,
    ).toBe("");
    expect(
      loadedWith({
        ...DPFO,
        taxProfile: { applied: true, officeCode: "452", workplaceCode: "2001" },
      }).workplace,
    ).toBe("");
  });

  test("profile defaults fill unchosen inputs once and the preview is requested again", async () => {
    const submitted = run(ctx, dpfoPreview);
    const profile = {
      applied: true,
      officeCode: TaxOfficeCode.make("451"),
      workplaceCode: "2002",
      expenseMode: "flat_40" as const,
    };
    const prefilled = step(
      submitted,
      TaxExport.Message.LoadedPreview({ seq: 1, result: { ...DPFO, taxProfile: profile } }),
      ctx,
    );
    expect(prefilled.model).toMatchObject({
      office: "451",
      workplace: "2002",
      expenseMode: "flat_40",
      profilePrefilled: true,
    });
    expect(prefilled.commands?.length).toBe(1);
    expect(prefilled.model.preview._tag).toBe("Refreshing");
    expect(prefilled.model.previewKey).toBe(
      "DPFDP7?year=2025&office=451&workplace=2002&filingType=B&expenseMode=flat_40",
    );

    const settled = step(
      prefilled.model,
      TaxExport.Message.LoadedPreview({ seq: 2, result: { ...DPFO, taxProfile: profile } }),
      ctx,
    );
    expect(settled.commands ?? []).toEqual([]);
    expect(settled.model.preview._tag).toBe("Loaded");
    expect(await render(settled.model, ctx)).toContain("DPFDP7-2025.xml");
  });

  test("restored or edited inputs are kept and a profile with nothing new sends no request", () => {
    const chosen = run(ctx, [
      TaxExport.Message.RestoredPrefs({
        prefs: { office: "451", workplace: "2001", subjectType: null },
      }),
      TaxExport.Message.ChangedForm({ form: "DPFDP7" }),
      TaxExport.Message.ChangedExpenseMode({ expenseMode: "actual" }),
      TaxExport.Message.SubmittedPreview(),
    ]);
    const kept = step(
      chosen,
      TaxExport.Message.LoadedPreview({
        seq: 1,
        result: {
          ...DPFO,
          taxProfile: { applied: true, workplaceCode: "2002", expenseMode: "flat_40" },
        },
      }),
      ctx,
    );
    expect(kept.model).toMatchObject({
      workplace: "2001",
      expenseMode: "actual",
      profilePrefilled: true,
    });
    expect(kept.commands ?? []).toEqual([]);
    expect(kept.model.preview._tag).toBe("Loaded");

    // An empty stored workplace is no choice: the profile's one fills it.
    const emptyPrefs = run(ctx, [
      TaxExport.Message.RestoredPrefs({
        prefs: { office: "451", workplace: "", subjectType: null },
      }),
      TaxExport.Message.ChangedForm({ form: "DPFDP7" }),
      TaxExport.Message.SubmittedPreview(),
    ]);
    const filled = step(
      emptyPrefs,
      TaxExport.Message.LoadedPreview({
        seq: 1,
        result: { ...DPFO, taxProfile: { applied: true, workplaceCode: "2002" } },
      }),
      ctx,
    );
    expect(filled.model.workplace).toBe("2002");
    expect(filled.commands?.length).toBe(1);
  });

  test("a later preview never prefills again", () => {
    const first = step(
      run(ctx, dpfoPreview),
      TaxExport.Message.LoadedPreview({
        seq: 1,
        result: { ...DPFO, taxProfile: { applied: false } },
      }),
      ctx,
    );
    expect(first.model.profilePrefilled).toBe(true);
    expect(first.commands ?? []).toEqual([]);

    const again = step(
      run(ctx, [TaxExport.Message.SubmittedPreview()], first.model),
      TaxExport.Message.LoadedPreview({
        seq: 2,
        result: {
          ...DPFO,
          taxProfile: { applied: true, workplaceCode: "2002", expenseMode: "flat_40" },
        },
      }),
      ctx,
    );
    expect(again.model).toMatchObject({ workplace: "", expenseMode: "flat_60" });
    expect(again.commands ?? []).toEqual([]);
  });

  test("a preview for settings changed meanwhile does not prefill", () => {
    const changed = run(ctx, [...dpfoPreview, TaxExport.Message.ChangedIncomeYear({ year: 2024 })]);
    const late = step(
      changed,
      TaxExport.Message.LoadedPreview({
        seq: 1,
        result: { ...DPFO, taxProfile: { applied: true, workplaceCode: "2002" } },
      }),
      ctx,
    );
    expect(late.model).toMatchObject({ workplace: "", profilePrefilled: false });
    expect(late.commands ?? []).toEqual([]);
  });
});
