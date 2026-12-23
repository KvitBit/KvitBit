/**
 * Reports module (core-ports 4.9): `ReportsLive` (domain tag `Reports`), the `ReportsSource`
 * read seam (board #397, #404, #477), the FX fixing cache port, the PDF renderer port, export jobs (`ExportJobs` for the
 * DataExport workflow and Housekeeping, `ExportWorkflow` starter port) and the pure builders.
 */

export * as ReportCompute from "./compute";
export type { CsvCell, CsvDialect, CsvTable } from "./csv";
export {
  BOM,
  CSV_CONTENT_TYPE,
  csvStream,
  dialectFor,
  encodeCsv,
  encodeField,
  formatDecimal,
} from "./csv";
export * as Epo from "./epo";
export type { ExportFile, ExportJobsService } from "./exports";
export {
  EXPORT_RETENTION_MILLIS,
  ExportJobsLive,
  ExportRow,
  ExportsRepo,
  ExportsTable,
  ExportWorkflow,
  exportBlobKey,
  ONE_RUNNING_EXPORT,
  REPORTING_FILES,
} from "./exports";
export { cachedFixing, FxFixingCache } from "./fxcache";
export type { ReportPdfInput } from "./renderer";
export { ReportPdfRenderer } from "./renderer";
export type { ReportsImpl } from "./service";
export { MAX_PERIOD_DAYS, makeReports, ReportsLive, validatePeriod } from "./service";
export type {
  DateRange,
  ReportDocument,
  ReportExpense,
  ReportPayment,
  ReportsSourceData,
  ReportsSourceService,
  StoredFx,
} from "./source";
export { ReportsSource } from "./source";
export { documentsTable, expensesTable, paymentsTable, reportTable } from "./tables";
export {
  AgingBucket,
  AmountRow,
  AmountTotals,
  CashflowView,
  ExpensesView,
  Period,
  ProfitRow,
  ProfitView,
  ReceivablesView,
  ReportViewData,
  RevenueView,
  VatLine,
  VatSource,
  VatSummaryView,
} from "./views";
