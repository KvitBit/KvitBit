import { describe, expect, test } from "bun:test";
import { makeFakePdfEngine, PdfEngine } from "@kvitbit/adapters/pdf";
import { BrandingPreview, ReportPdfRenderer, type ReportViewData } from "@kvitbit/core";
import { CoreReposMemory, InMemoryCorePorts } from "@kvitbit/core/testing";
import {
  CurrencyCode,
  IsoDate,
  LOCALES,
  type Locale,
  type Money,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { makePdfRenderersLayer } from "../../src/wiring/pdf";
import { REPORT_COPY, SAMPLE_COPY } from "../../src/wiring/pdfCopy";

const workspaceId = WorkspaceId.make("01950000-0000-7000-8000-000000000003");
const period = { from: IsoDate.make("2026-01-01"), to: IsoDate.make("2026-12-31") };
const money = (amount: string): Money => ({
  amount: BigDecimal.fromStringUnsafe(amount),
  currency: CurrencyCode.make("CZK"),
});

const vatLine = {
  month: "2026-01",
  treatment: "standard",
  ratePercent: BigDecimal.fromStringUnsafe("21"),
  documents: [],
} as const;

const vatSummary: ReportViewData = {
  report: "vat_summary",
  period,
  output: [{ ...vatLine, base: money("1000"), vat: money("210") }],
  input: [{ ...vatLine, base: money("400"), vat: money("84") }],
  totals: { output: money("210"), input: money("84"), payable: money("126") },
};

const cashflow: ReportViewData = {
  report: "cashflow",
  period,
  points: [{ month: "2026-01", in: money("1000"), out: money("400"), net: money("600") }],
  totals: { in: money("1000"), out: money("400"), net: money("600") },
};

const renderWith = <A, E>(
  use: (
    engine: ReturnType<typeof makeFakePdfEngine>,
  ) => Effect.Effect<A, E, ReportPdfRenderer | BrandingPreview>,
) => {
  const engine = makeFakePdfEngine();
  const pdfDeps = CoreReposMemory.pipe(Layer.provideMerge(InMemoryCorePorts()));
  const layer = makePdfRenderersLayer(Layer.succeed(PdfEngine, engine.service)).pipe(
    Layer.provide(pdfDeps),
  );
  return Effect.runPromise(use(engine).pipe(Effect.provide(layer)));
};

const renderReports = (locale: Locale) =>
  renderWith((engine) =>
    Effect.gen(function* () {
      const renderer = yield* ReportPdfRenderer;
      yield* renderer.render({ workspaceId, locale, view: vatSummary });
      yield* renderer.render({ workspaceId, locale, view: cashflow });
      return engine.rendered;
    }),
  );

const renderPreview = (language: Locale) =>
  renderWith((engine) =>
    Effect.gen(function* () {
      const preview = yield* BrandingPreview;
      const file = yield* preview.render({
        workspaceId,
        branding: {
          pdfTemplate: "classic",
          accentColor: "#0F5D42",
          footerText: null,
          theme: null,
          logo: null,
          stamp: null,
        },
        issuingEntity: {
          name: "Ateliér Kalný s.r.o.",
          ico: "12345678",
          dic: "CZ12345678",
          address: { street: "Křižíkova 1", city: "Praha", postalCode: "186 00", country: "CZ" },
          legalForm: "s.r.o.",
          registerEntry: null,
          email: "info@kalny.cz",
          phone: null,
          web: null,
        },
        kind: "invoice",
        language,
      });
      yield* Stream.runDrain(file.bytes);
      return engine.rendered;
    }),
  );

describe("server PDF copy covers every locale", () => {
  test.each(LOCALES)("report PDFs render %s labels", async (locale) => {
    const [vatHtml = "", cashflowHtml = ""] = await renderReports(locale);
    const copy = REPORT_COPY[locale];
    for (const label of [
      copy.vatTitle,
      copy.outputVat,
      copy.inputVat,
      copy.vatPayable,
      copy.treatments.standard,
    ]) {
      expect(vatHtml).toContain(label);
    }
    for (const label of [copy.cashflowTitle, copy.inflow, copy.outflow, copy.totalNetFlow]) {
      expect(cashflowHtml).toContain(label);
    }
  });

  test.each(LOCALES)("branding preview renders the %s sample customer and line", async (locale) => {
    const [html = ""] = await renderPreview(locale);
    const sample = SAMPLE_COPY[locale];
    expect(html).toContain(sample.customerName);
    expect(html).toContain(sample.lineDescription);
  });

  test("new locales are translated, not copies of English", () => {
    for (const locale of Arr.filter(LOCALES, (l) => l !== "en")) {
      expect(REPORT_COPY[locale].revenueTitle).not.toBe(REPORT_COPY.en.revenueTitle);
      expect(SAMPLE_COPY[locale].lineDescription).not.toBe(SAMPLE_COPY.en.lineDescription);
    }
  });

  test("keeps the existing cs and en strings", () => {
    expect(REPORT_COPY.cs.vatTitle).toBe("Podklady k DPH");
    expect(REPORT_COPY.en.receivablesTitle).toBe("Receivables aging");
    expect(SAMPLE_COPY.cs.customerName).toBe("Ukázkový odběratel s.r.o.");
    expect(SAMPLE_COPY.en.unit).toBe("pcs");
  });
});
