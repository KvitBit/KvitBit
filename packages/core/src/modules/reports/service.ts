import type {
  Caller,
  Conflict as ConflictError,
  CurrencyCode,
  DashboardView,
  ExportId,
  ExportJobView,
  FileDownload,
  Forbidden,
  FxRateView,
  Locale,
  NotFound,
  OnClaimError,
  ReportQuery,
  RequestOptions,
  TaxExportQuery,
  TaxExportView,
  Unavailable,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  Conflict,
  ExportId as ExportIdSchema,
  ExportJobView as ExportJobViewSchema,
  Forbidden as ForbiddenError,
  Invalid,
  IsoDate,
  Reports,
  ReportView,
} from "@kvitbit/domain/contract";
import { BlobStorage } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as Clock from "effect/Clock";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
/**
 * `ReportsLive`: the domain `Reports` service (core-ports 4.9). Reports are read-only and not
 * audited, except `startExport` (one audit entry on subject `Export`). Every method authorizes
 * first (R1a), reads through `ReportsSource` inside one `CoreStore` transaction (a consistent
 * snapshot), and maps port failures to `Unavailable`.
 *
 * The domain tag states the errors these methods raise. One gap remains (board #340/#341):
 * `ReportView` is an opaque placeholder, so `ReportsImpl.run` returns the concrete
 * `ReportViewData` and `ReportsLive` casts that one method's success type at the layer boundary.
 */
import * as EffectString from "effect/String";
import { daysBetween, pragueDate } from "../../engines/calendar";
import { Fx } from "../../engines/fx";
import { can } from "../../policy/can";
import { authorizeInWorkspace } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { orUnavailable } from "../../shared/errors";
import { FxFixings } from "../../shared/fx";
import { withIdempotency } from "../../shared/idempotency";
import { IdGenerator, newId } from "../../shared/ids";
import { CoreStore, type CoreStoreService, StoreUnavailable } from "../../store/CoreStore";
import * as Compute from "./compute";
import { CSV_CONTENT_TYPE, csvStream } from "./csv";
import {
  buildTaxExport,
  type EpoQuery,
  epoContext,
  resolveTaxQuery,
  settleSubjectType,
  withProfileDefaults,
} from "./epo";
import {
  type ExportRow,
  ExportsRepo,
  ExportWorkflow,
  exportBlobKey,
  notFoundExport,
  ONE_RUNNING_EXPORT,
  toExportJobView,
} from "./exports";
import { ReportPdfRenderer } from "./renderer";
import { ReportsSource } from "./source";
import { reportTable } from "./tables";
import type { ReportViewData } from "./views";

/** Longest accepted period (about ten years), so a request cannot ask for unbounded work. */
export const MAX_PERIOD_DAYS = 3660;

const GROUPINGS = {
  revenue: ["month", "contact", "currency"],
  expenses: ["month", "contact", "currency", "category"],
  profit: ["month"],
  cashflow: ["month"],
  vat_summary: ["month"],
  receivables: [],
} satisfies { readonly [K in ReportQuery["report"]]: ReadonlyArray<string> };

const malformed = (
  path: ReadonlyArray<string>,
  reason: string,
  code:
    | "request.malformed"
    | "report.period_invalid"
    | "report.export_invalid" = "request.malformed",
) => Invalid.make({ issues: [{ path: [...path], code, params: { reason } }] });

const isIsoDate = Schema.is(IsoDate);

export const validatePeriod = (period: {
  readonly from: string;
  readonly to: string;
}): Effect.Effect<Compute.Period, Invalid> => {
  if (!isIsoDate(period.from))
    return Effect.fail(malformed(["period", "from"], "date_invalid", "report.period_invalid"));
  if (!isIsoDate(period.to))
    return Effect.fail(malformed(["period", "to"], "date_invalid", "report.period_invalid"));
  if (period.from > period.to)
    return Effect.fail(malformed(["period"], "from_after_to", "report.period_invalid"));
  if (daysBetween(period.from, period.to) > MAX_PERIOD_DAYS) {
    return Effect.fail(malformed(["period"], "too_long", "report.period_invalid"));
  }
  return Effect.succeed({ from: period.from, to: period.to });
};

const validateQuery = Effect.fn("validateQuery")(function* (q: ReportQuery) {
  const period = yield* validatePeriod(q.period);
  const allowed: ReadonlyArray<string> | undefined = GROUPINGS[q.report];
  if (allowed === undefined) return yield* malformed(["report"], "unknown_report");
  if (q.groupBy !== undefined && !allowed.includes(q.groupBy)) {
    return yield* malformed(["groupBy"], "not_supported");
  }
  if (q.contactId !== undefined && q.report !== "receivables") {
    return yield* malformed(["contactId"], "not_supported");
  }
  return { report: q.report, period, groupBy: q.groupBy, contactId: q.contactId };
});

/** The method surface with honest error types (see the module comment). */
export interface ReportsImpl {
  readonly run: (
    caller: Caller,
    q: ReportQuery,
  ) => Effect.Effect<ReportViewData, Invalid | Forbidden | Unavailable>;
  readonly export: (
    caller: Caller,
    q: ReportQuery,
    format: "csv" | "pdf",
  ) => Effect.Effect<FileDownload, Invalid | Forbidden | Unavailable>;
  readonly dashboard: (
    caller: Caller,
    period: {
      readonly from: IsoDate;
      readonly to: IsoDate;
    },
  ) => Effect.Effect<DashboardView, Invalid | Forbidden | Unavailable>;
  readonly fxRate: (
    caller: Caller,
    q: {
      readonly currency: CurrencyCode;
      readonly on: IsoDate;
    },
  ) => Effect.Effect<FxRateView, Invalid | Unavailable | Forbidden>;
  readonly taxExportPreview: (
    caller: Caller,
    q: TaxExportQuery,
  ) => Effect.Effect<TaxExportView, Invalid | Forbidden | Unavailable>;
  readonly taxExportFile: (
    caller: Caller,
    q: TaxExportQuery,
  ) => Effect.Effect<FileDownload, Invalid | Forbidden | Unavailable>;
  readonly startExport: <E extends OnClaimError = never>(
    caller: Caller,
    opts?: RequestOptions<E>,
  ) => Effect.Effect<ExportJobView, Forbidden | ConflictError | Unavailable | E>;
  readonly getExport: (
    caller: Caller,
    id: ExportId,
  ) => Effect.Effect<ExportJobView, NotFound | Forbidden | Unavailable>;
  readonly exportFile: (
    caller: Caller,
    id: ExportId,
  ) => Effect.Effect<FileDownload, NotFound | ConflictError | Unavailable | Forbidden>;
}

const localeOf = (caller: { readonly _tag: string; readonly locale?: Locale }): Locale =>
  caller._tag === "Member" && caller.locale !== undefined ? caller.locale : "cs";

const StartExportPayload = Schema.Struct({});

type ReportsData = Context.Service.Shape<typeof ReportsSource>;
type ExportRepository = Context.Service.Shape<typeof ExportsRepo>;
type ExportRunner = Context.Service.Shape<typeof ExportWorkflow>;

const today = Effect.map(Clock.currentTimeMillis, pragueDate);

const build = (
  store: CoreStoreService,
  source: ReportsData,
  workspaceId: WorkspaceId,
  q: Effect.Success<ReturnType<typeof validateQuery>>,
): Effect.Effect<ReportViewData, Unavailable> =>
  orUnavailable(store.transaction(readReport(source, workspaceId, q)));

const readReport = Effect.fnUntraced(function* (
  source: ReportsData,
  workspaceId: WorkspaceId,
  q: Effect.Success<ReturnType<typeof validateQuery>>,
) {
  const { period } = q;
  switch (q.report) {
    case "revenue": {
      const docs = yield* source.documents(workspaceId, { ...period, field: "issuedOn" });
      return Compute.revenue(
        docs,
        period,
        q.groupBy === "contact" || q.groupBy === "currency" ? q.groupBy : "month",
      );
    }
    case "expenses": {
      const rows = yield* source.expenses(workspaceId, { ...period, field: "issuedOn" });
      const incomplete = yield* source.incompleteExpenses(workspaceId);
      return Compute.expenses(rows, period, q.groupBy ?? "month", incomplete);
    }
    case "profit": {
      const docs = yield* source.documents(workspaceId, { ...period, field: "issuedOn" });
      const rows = yield* source.expenses(workspaceId, { ...period, field: "issuedOn" });
      const regimes = yield* source.taxRegimes(workspaceId);
      const incomplete = yield* source.incompleteExpenses(workspaceId);
      return { ...Compute.profit(docs, rows, regimes, period), incomplete };
    }
    case "cashflow": {
      const value_1 = yield* source.payments(workspaceId, period);
      return Compute.cashflow(value_1, period);
    }
    case "receivables": {
      const open = yield* source.openReceivables(workspaceId);
      const filtered =
        q.contactId === undefined
          ? open
          : EffectArray.filter(open, (doc) => doc.contact.id === q.contactId);
      const today_1 = yield* today;
      return Compute.receivables(filtered, period, today_1);
    }
    case "vat_summary": {
      const docs = yield* source.documents(workspaceId, { ...period, field: "taxPoint" });
      const rows = yield* source.expenses(workspaceId, { ...period, field: "taxPoint" });
      const regimes = yield* source.taxRegimes(workspaceId);
      const incomplete = yield* source.incompleteExpenses(workspaceId);
      return { ...Compute.vatSummary(docs, rows, regimes, period), incomplete };
    }
  }
});

/** A live export row of this Workspace; expired ones are gone (NotFound), as after Housekeeping. */
const liveExport = Effect.fn("liveExport")(function* (
  store: CoreStoreService,
  repo: ExportRepository,
  workspaceId: WorkspaceId,
  id: ExportId,
) {
  const row = yield* store.transaction(repo.get(workspaceId, id));
  const currentTimeMillis_1 = yield* Clock.currentTimeMillis;
  const now = DateTime.formatIso(DateTime.makeUnsafe(currentTimeMillis_1));
  if (row.expiresAt !== null && row.expiresAt <= now) return yield* notFoundExport(id);
  return row;
});

const makeRun = (store: CoreStoreService, source: ReportsData): ReportsImpl["run"] =>
  Effect.fn("run")(function* (caller: Caller, q) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "report.run");
    const value_1 = yield* validateQuery(q);
    return yield* build(store, source, workspaceId, value_1);
  });

const makeExport = (
  store: CoreStoreService,
  source: ReportsData,
  renderer: Context.Service.Shape<typeof ReportPdfRenderer>,
): ReportsImpl["export"] =>
  Effect.fn("export")(function* (caller: Caller, q, format) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "report.export",
    );
    const query = yield* validateQuery(q);
    const view = yield* build(store, source, workspaceId, query);
    const base = `${query.report}_${query.period.from}_${query.period.to}`;
    const locale = localeOf(workspaceCaller);
    if (format === "csv") {
      return {
        filename: `${base}.csv`,
        contentType: CSV_CONTENT_TYPE,
        bytes: csvStream(reportTable(view), locale),
      };
    }
    const bytes = yield* renderer.render({ workspaceId, locale, view });
    return {
      filename: `${base}.pdf`,
      contentType: "application/pdf",
      bytes: Stream.succeed(bytes),
    };
  });

const makeDashboard = (store: CoreStoreService, source: ReportsData): ReportsImpl["dashboard"] =>
  Effect.fn("dashboard")(function* (caller: Caller, period) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "report.run");
    const valid = yield* validatePeriod(period);
    const now = yield* Clock.currentTimeMillis;
    const day = pragueDate(now);
    const window = Compute.twelveMonthsEnding(valid.to);
    if (window === null) return yield* malformed(["period", "to"], "too_early");
    return yield* orUnavailable(
      store.transaction(
        Effect.gen(function* () {
          return Compute.dashboard({
            period: valid,
            today: day,
            issued: yield* source.documents(workspaceId, { ...valid, field: "issuedOn" }),
            open: yield* source.openReceivables(workspaceId),
            expenses: yield* source.expenses(workspaceId, { ...valid, field: "issuedOn" }),
            regimes: yield* source.taxRegimes(workspaceId),
            incompleteExpenses: yield* source.incompleteExpenses(workspaceId),
            payments: yield* source.payments(workspaceId, { from: window.from, to: valid.to }),
            months: window.months,
            documentActivity: can(caller, "document.read")
              ? yield* source.recentActivity(
                  workspaceId,
                  new Set([
                    "sent",
                    ...(can(caller, "share.read") ? ["viewed" as const] : []),
                    ...(can(caller, "payment.read") ? ["paid" as const] : []),
                  ]),
                  DateTime.formatIso(DateTime.makeUnsafe(now)),
                  Compute.DASHBOARD_LIST_LIMIT,
                )
              : undefined,
          });
        }),
      ),
    );
  });

const makeFxRate = (fx: Context.Service.Shape<typeof FxFixings>): ReportsImpl["fxRate"] =>
  Effect.fn("fxRate")(function* (caller: Caller, q) {
    yield* authorizeInWorkspace(caller, "report.run");
    if (!isIsoDate(q.on)) return yield* malformed(["on"], "date_invalid");
    const fixing = yield* orUnavailable(fx.fixing(q.on));
    const rate = yield* Effect.fromResult(Fx.fromFixing(fixing, q.currency));
    return {
      currency: q.currency,
      rate: rate.rate,
      quantity: rate.quantity,
      fixingDate: fixing.fixingDate,
      source: "cnb" as const,
    };
  });

const makeStartExport = (
  store: CoreStoreService,
  repo: ExportRepository,
  workflow: ExportRunner,
  ids: Context.Service.Shape<typeof IdGenerator>,
): ReportsImpl["startExport"] =>
  Effect.fn("startExport")(function* <E extends OnClaimError = never>(
    caller: Caller,
    opts?: RequestOptions<E>,
  ) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "report.export",
    );
    // R5: report.export is a read action, but starting a job writes; the DataExport job
    // itself only reads, so it can never start (or restart) an export.
    if (workspaceCaller._tag === "System" && workspaceCaller.job._tag === "DataExport") {
      return yield* ForbiddenError.make({ action: "report.export" });
    }

    return yield* orUnavailable(
      withIdempotency(
        {
          scope: { _tag: "Workspace", workspaceId },
          key: opts?.requestKey,
          onClaim: opts?.onClaim,
          method: "Reports.startExport",
          payload: { schema: StartExportPayload, value: {} },
          result: ExportJobViewSchema,
        },
        startExportAttempt(store, repo, workflow, workspaceCaller, workspaceId, 1),
      ),
    ).pipe(Effect.provideService(CoreStore, store), Effect.provideService(IdGenerator, ids));
  });

const makeGetExport = (store: CoreStoreService, repo: ExportRepository): ReportsImpl["getExport"] =>
  Effect.fn("getExport")(function* (caller: Caller, id) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "report.export");
    const value_1 = yield* orUnavailable(liveExport(store, repo, workspaceId, id));
    return toExportJobView(value_1);
  });

const makeExportFile = (
  store: CoreStoreService,
  repo: ExportRepository,
  blobs: Context.Service.Shape<typeof BlobStorage>,
): ReportsImpl["exportFile"] =>
  Effect.fn("exportFile")(function* (caller: Caller, id) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "report.export",
    );
    const row = yield* orUnavailable(liveExport(store, repo, workspaceId, id));
    // Another Member may have started it: only a caller who could include the profile gets it.
    if (row.includesTaxProfile && !can(workspaceCaller, "taxProfile.export")) {
      return yield* ForbiddenError.make({ action: "taxProfile.export" });
    }
    if (row.status !== "ready") {
      return yield* Conflict.make({ reason: "illegal_transition", detail: "export.not_ready" });
    }
    const bytes = yield* orUnavailable(
      blobs
        .get(exportBlobKey(workspaceId, id))
        .pipe(Effect.catchTag("BlobMissing", () => Effect.fail(notFoundExport(id)))),
    );
    return {
      filename: `kvitbit-export-${EffectString.slice(0, 10)(row.createdAt)}.zip`,
      contentType: "application/zip",
      bytes,
    };
  });

const insertRunningExport = (store: CoreStoreService, repo: ExportRepository, row: ExportRow) =>
  store.transaction(repo.insert(row)).pipe(
    Effect.asSome,
    Effect.catchTag("UniqueViolation", (e) =>
      e.constraint === ONE_RUNNING_EXPORT
        ? Effect.succeed(Option.none<ExportRow>())
        : Effect.die(e),
    ),
  );

const startExportAttempt = Effect.fnUntraced(function* (
  store: CoreStoreService,
  repo: ExportRepository,
  workflow: ExportRunner,
  caller: Caller,
  workspaceId: WorkspaceId,
  round: number,
): Effect.fn.Return<ExportJobView, StoreUnavailable, CoreStore | IdGenerator> {
  const running = yield* repo.findRunning(workspaceId);
  if (Option.isSome(running)) return toExportJobView(running.value);
  const id = yield* newId(ExportIdSchema.make);
  const createdAt = yield* Effect.map(DateTime.now, DateTime.formatIso);
  const row: ExportRow = {
    id,
    workspaceId,
    revision: 1,
    status: "running",
    requestedBy: caller._tag === "Member" ? caller.userId : null,
    createdAt,
    readyAt: null,
    expiresAt: null,
    sizeBytes: null,
    includesTaxProfile: can(caller, "taxProfile.export"),
  };
  // A savepoint keeps the outer transaction usable after a one-running index clash.
  const inserted = yield* insertRunningExport(store, repo, row);
  if (Option.isNone(inserted)) {
    const winner = yield* repo.findRunning(workspaceId);
    if (Option.isSome(winner)) return toExportJobView(winner.value);
    // The winner already finished. Retry with a new row, up to three attempts.
    if (round >= 3) {
      return yield* StoreUnavailable.make({ cause: "export start contention" });
    }
    return yield* startExportAttempt(store, repo, workflow, caller, workspaceId, round + 1);
  }
  yield* appendAudit(caller, {
    workspaceId,
    subject: { entity: "Export", id },
    action: "report.export",
    revision: inserted.value.revision,
  });
  yield* store.afterCommit(workflow.start({ workspaceId, exportId: id }));
  return toExportJobView(inserted.value);
});

// Tax exports (EPO XML) -------------------------------------------------------------------------

/** One consistent read: VAT forms by tax point, DPFDP7 (the Profit report's basis) by issue date. */
const readTaxData = Effect.fnUntraced(function* (
  source: ReportsData,
  workspaceId: WorkspaceId,
  query: EpoQuery,
) {
  const yearly = query.form === "DPFDP7";
  const range = {
    from: query.period.from,
    to: query.period.to,
    field: yearly ? ("issuedOn" as const) : ("taxPoint" as const),
  };
  const documents = yield* source.documents(workspaceId, range);
  const expenses = yield* source.expenses(workspaceId, range);
  const regimes = yield* source.taxRegimes(workspaceId);
  const taxpayer = yield* source.taxpayer(workspaceId);
  const incompleteExpenses = yearly ? yield* source.incompleteExpenses(workspaceId) : 0;
  const taxProfile = yearly ? yield* source.taxProfile(workspaceId) : null;
  const filedOn = yield* today;
  return { taxpayer, regimes, documents, expenses, incompleteExpenses, filedOn, taxProfile };
});

/** The return is built as if the Workspace had no Tax Profile, and says so. */
const PROFILE_WITHHELD: TaxExportView["warnings"][number] = {
  code: "dpfo_profile_withheld",
  severity: "warning",
};

const appendViewWarning = (
  view: TaxExportView,
  warning: TaxExportView["warnings"][number],
): TaxExportView => {
  const warnings = [...view.warnings, warning];
  switch (view.form) {
    case "DPHDP3":
      return { ...view, warnings };
    case "DPHKH1":
      return { ...view, warnings };
    case "DPHSHV":
      return { ...view, warnings };
    case "DPFDP7":
      return { ...view, warnings };
  }
};

const withWarning = (
  built: ReturnType<typeof buildTaxExport>,
  warning: TaxExportView["warnings"][number],
): ReturnType<typeof buildTaxExport> => ({
  ...built,
  view: appendViewWarning(built.view, warning),
});

const taxExport = Effect.fnUntraced(function* (
  store: CoreStoreService,
  source: ReportsData,
  caller: Caller,
  q: TaxExportQuery,
  mode: "preview" | "file",
) {
  const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
    caller,
    "report.export",
  );
  const query = yield* resolveTaxQuery(q);
  const read = yield* orUnavailable(store.transaction(readTaxData(source, workspaceId, query)));
  // The profile holds names, rodná čísla and health facts: `report.export` alone never shows it.
  const withheld = read.taxProfile !== null && !can(workspaceCaller, "taxProfile.export");
  const data = withheld ? { ...read, taxProfile: null } : read;
  const settled = yield* settleSubjectType(q, query, data.taxpayer);
  const built = buildTaxExport({
    ...epoContext(
      withProfileDefaults({ request: q, query: settled, profile: data.taxProfile }),
      data,
    ),
    includePurchaseDetails: mode === "preview" && can(workspaceCaller, "expense.read"),
  });
  return withheld ? withWarning(built, PROFILE_WITHHELD) : built;
});

const XML_CONTENT_TYPE = "application/xml; charset=utf-8";

const makeTaxExportPreview = (
  store: CoreStoreService,
  source: ReportsData,
): ReportsImpl["taxExportPreview"] =>
  Effect.fn("taxExportPreview")(function* (caller: Caller, q) {
    const { view } = yield* taxExport(store, source, caller, q, "preview");
    return view;
  });

const makeTaxExportFile = (
  store: CoreStoreService,
  source: ReportsData,
): ReportsImpl["taxExportFile"] =>
  Effect.fn("taxExportFile")(function* (caller: Caller, q) {
    const { view, xml } = yield* taxExport(store, source, caller, q, "file");
    // A blocked export (an `error` warning) would be rejected by EPO, so no file is produced.
    if (view.blocked)
      return yield* malformed(["form"], "tax_export_blocked", "report.export_invalid");
    return {
      filename: view.filename,
      contentType: XML_CONTENT_TYPE,
      bytes: Stream.succeed(new TextEncoder().encode(xml)),
    };
  });

export const makeReports = Effect.gen(function* () {
  const store = yield* CoreStore;
  const source = yield* ReportsSource;
  const repo = yield* ExportsRepo;
  const workflow = yield* ExportWorkflow;
  const blobs = yield* BlobStorage;
  const fx = yield* FxFixings;
  const renderer = yield* ReportPdfRenderer;
  const ids = yield* IdGenerator;

  return {
    run: makeRun(store, source),
    export: makeExport(store, source, renderer),
    dashboard: makeDashboard(store, source),
    fxRate: makeFxRate(fx),
    taxExportPreview: makeTaxExportPreview(store, source),
    taxExportFile: makeTaxExportFile(store, source),
    startExport: makeStartExport(store, repo, workflow, ids),
    getExport: makeGetExport(store, repo),
    exportFile: makeExportFile(store, repo, blobs),
  };
});

/**
 * The one cast at the layer boundary (board #340/#341): `run` yields the concrete
 * `ReportViewData`, which the opaque branded `ReportView` does not accept, so only its success
 * value is cast; the error channel is checked against the tag.
 */
export const ReportsLive: Layer.Layer<
  Reports,
  never,
  | CoreStore
  | IdGenerator
  | ReportsSource
  | ExportsRepo
  | ExportWorkflow
  | BlobStorage
  | FxFixings
  | ReportPdfRenderer
> = makeReports.pipe(
  Effect.map((impl) =>
    Reports.of({
      ...impl,
      run: Effect.fn("Reports.run")((caller, q) =>
        Effect.map(impl.run(caller, q), (view) => ReportView.make(view)),
      ),
    }),
  ),
  Layer.effect(Reports),
);
