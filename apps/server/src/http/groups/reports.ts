/**
 * `reports` group handlers (http-mcp-contracts 3.5.4): dashboard, reports, FX rates, exports,
 * EPO tax exports.
 */

import { Api, LegacyTaxExportView, RequestCaller } from "@kvitbit/api-contract";
import {
  Invalid,
  isCorrectiveFiling,
  Reports,
  TAX_FILING_TYPES,
  type TaxExportQuery,
  type TaxExportView,
  type TaxForm,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Schema from "effect/Schema";
import { Analytics } from "../../runtime/analytics";
import { compact, fileDownload, requestOptions } from "../conventions";
import { jsonizeReport } from "./records/json";

interface TaxExportParams {
  readonly workspaceId: WorkspaceId;
  readonly form: TaxForm;
}
type TaxExportInput = Omit<TaxExportQuery, "form">;

/**
 * The GET aliases cannot carry corrective fields, so the form's corrective filing types need the
 * POST. A type the form lacks falls through to the core's own rejection.
 */
const rejectCorrective = <A, E, R>(
  params: TaxExportParams,
  input: TaxExportInput,
  run: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | Invalid, R> =>
  input.filingType !== undefined &&
  isCorrectiveFiling(input.filingType) &&
  TAX_FILING_TYPES[params.form].includes(input.filingType)
    ? Effect.fail(
        Invalid.make({
          issues: [
            {
              path: ["filingType"],
              code: "request.malformed",
              params: { reason: "corrective_filing_requires_post" },
            },
          ],
        }),
      )
    : run;

const isLegacySummaryLine = Schema.is(LegacyTaxExportView.fields.summary.value);
const isLegacyWarning = Schema.is(LegacyTaxExportView.fields.warnings.value);
const toLegacyPreview = (view: TaxExportView) => ({
  ...view,
  summary: Arr.filter(view.summary, isLegacySummaryLine),
  warnings: Arr.filter(view.warnings, isLegacyWarning),
});

/**
 * `taxExportPreview` and `taxExport` (XML download, captured for Member callers), and their
 * deprecated GET query-string aliases.
 */
const taxExportHandlers = (
  reports: Context.Service.Shape<typeof Reports>,
  analytics: Context.Service.Shape<typeof Analytics>,
) => {
  const preview = (params: TaxExportParams, input: TaxExportInput) =>
    Effect.flatMap(RequestCaller, (caller) =>
      reports.taxExportPreview(caller, { ...input, form: params.form }),
    );
  const file = (params: TaxExportParams, input: TaxExportInput) =>
    Effect.flatMap(RequestCaller, (caller) =>
      reports.taxExportFile(caller, { ...input, form: params.form }).pipe(
        Effect.tap(
          Effect.fn("Analytics.captureTaxExport")(function* () {
            if (caller._tag === "Member") {
              yield* analytics.capture({
                event: "tax_export_downloaded",
                userId: caller.userId,
                workspaceId: params.workspaceId,
                form: params.form,
              });
            }
          }),
        ),
        Effect.map((download) => fileDownload(download)),
      ),
    );
  const legacyPreview = (params: TaxExportParams, input: TaxExportInput) =>
    rejectCorrective(params, input, Effect.map(preview(params, input), toLegacyPreview));
  const legacyFile = (params: TaxExportParams, input: TaxExportInput) =>
    rejectCorrective(params, input, file(params, input));
  return { preview, file, legacyPreview, legacyFile };
};

export const ReportsGroupLive = HttpApiBuilder.group(
  Api,
  "reports",
  Effect.fnUntraced(function* (handlers) {
    const reports = yield* Reports;
    const analytics = yield* Analytics;
    const tax = taxExportHandlers(reports, analytics);
    return handlers
      .handle("dashboard", ({ query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          reports.dashboard(caller, { from: query.from, to: query.to }),
        ),
      )
      .handle("run", ({ params, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(
            reports.run(caller, {
              report: params.report,
              period: { from: query.from, to: query.to },
              ...compact({ groupBy: query.groupBy }),
            }),
            jsonizeReport,
          ),
        ),
      )
      .handle("export", ({ params, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(
            reports
              .export(
                caller,
                {
                  report: params.report,
                  period: { from: query.from, to: query.to },
                  ...compact({ groupBy: query.groupBy }),
                },
                query.format,
              )
              .pipe(
                Effect.tap(
                  Effect.fn("Analytics.captureExport")(function* () {
                    if (caller._tag === "Member") {
                      yield* analytics.capture({
                        event: "report_exported",
                        userId: caller.userId,
                        workspaceId: params.workspaceId,
                        report: params.report,
                        format: query.format,
                      });
                    }
                  }),
                ),
              ),
            (file) => fileDownload(file),
          ),
        ),
      )
      .handle("taxExportPreview", ({ params, payload }) => tax.preview(params, payload))
      .handle("taxExport", ({ params, payload }) => tax.file(params, payload))
      .handle("legacyTaxExportPreview", ({ params, query }) => tax.legacyPreview(params, query))
      .handle("legacyTaxExport", ({ params, query }) => tax.legacyFile(params, query))
      .handle("fxRate", ({ params, query }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          reports.fxRate(caller, { currency: params.currency, on: query.on }),
        ),
      )
      .handle("startExport", ({ headers }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          reports.startExport(caller, requestOptions(headers)),
        ),
      )
      .handle("getExport", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) => reports.getExport(caller, params.exportId)),
      )
      .handle("exportFile", ({ params }) =>
        Effect.flatMap(RequestCaller, (caller) =>
          Effect.map(reports.exportFile(caller, params.exportId), (file) => fileDownload(file)),
        ),
      );
  }),
);
