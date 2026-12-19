/**
 * `reports` group handlers (http-mcp-contracts 3.5.4): dashboard, reports, FX rates, exports,
 * EPO tax exports.
 */

import { Api, RequestCaller } from "@kvitbit/api-contract";
import { ReportsModule } from "@kvitbit/core";
import {
  Reports,
  type TaxExportWireQuery,
  type TaxForm,
  type WorkspaceId,
} from "@kvitbit/domain/contract";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { Analytics } from "../../runtime/analytics";
import { compact, fileDownload, requestOptions } from "../conventions";
import { jsonizeReport } from "./records/json";

interface TaxExportParams {
  readonly workspaceId: WorkspaceId;
  readonly form: TaxForm;
}
type TaxExportInput = Omit<TaxExportWireQuery, "form">;

/** `taxExportPreview` and `taxExport` (XML download, captured for Member callers). */
const taxExportHandlers = (
  reports: Context.Service.Shape<typeof Reports>,
  analytics: Context.Service.Shape<typeof Analytics>,
) => {
  const preview = Effect.fn("preview")(function* (params: TaxExportParams, input: TaxExportInput) {
    const caller = yield* RequestCaller;
    const query = yield* ReportsModule.Epo.parseTaxExportQuery({ ...input, form: params.form });
    return yield* reports.taxExportPreview(caller, query);
  });
  const file = Effect.fn("file")(function* (params: TaxExportParams, input: TaxExportInput) {
    const caller = yield* RequestCaller;
    const query = yield* ReportsModule.Epo.parseTaxExportQuery({ ...input, form: params.form });
    const download = yield* reports.taxExportFile(caller, query);
    if (caller._tag === "Member") {
      yield* analytics.capture({
        event: "tax_export_downloaded",
        userId: caller.userId,
        workspaceId: params.workspaceId,
        form: params.form,
      });
    }
    return fileDownload(download);
  });
  return { preview, file };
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
              ...compact({ groupBy: query.groupBy, contactId: query.contactId }),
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
                  ...compact({ groupBy: query.groupBy, contactId: query.contactId }),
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
