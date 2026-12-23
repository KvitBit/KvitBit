import {
  AddressBookInput,
  AdoptInput,
  ContactsBackendSetting,
  ExportFormat,
  ImportExecuteInput,
  ImportInspectInput,
  ImportPrepareInput,
  PageQueryFields,
  ReportGroupBy,
} from "@kvitbit/api-contract";
import { type AddressBooks, parseTaxExportQuery } from "@kvitbit/core";
import {
  AddressBookId,
  ContactId,
  ExportId,
  IsoDate,
  ReportKind,
  type Reports,
  TaxExportWireQuery,
  TaxForm,
  TaxProfile,
  type TaxProfiles,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { compact, fileDownload } from "../http/conventions";
import { toBackendSetting, toBookView, toBrowsePage } from "../http/groups/addressBooks";
import {
  runImportExecute,
  runImportInspect,
  runImportPrepare,
  runImportStatus,
} from "../http/groups/imports";
import { rejection } from "../imports/coordinator";
import type { ImportOperations } from "../imports/service";
import type { Analytics } from "../runtime/analytics";
import {
  type DownloadOpEntry,
  decodeParams,
  decodePayload,
  decodeQuery,
  downloadOp,
  type JsonOpEntry,
  jsonOp,
  WorkspaceParams,
  withRevisionValue,
} from "./runtime";

const DashboardQuery = Schema.Struct({ from: IsoDate, to: IsoDate });
const ExportParams = Schema.Struct({ ...WorkspaceParams, exportId: ExportId });
const ReportParams = Schema.Struct({ ...WorkspaceParams, report: ReportKind });
const ReportExportQuery = Schema.Struct({
  format: ExportFormat,
  from: IsoDate,
  to: IsoDate,
  groupBy: Schema.optional(ReportGroupBy),
  contactId: Schema.optional(ContactId),
});
const TaxExportParams = Schema.Struct({ ...WorkspaceParams, form: TaxForm });
const { form: _form, ...TaxExportFields } = TaxExportWireQuery.fields;
const TaxExportPayload = Schema.Struct(TaxExportFields);
const BookParams = Schema.Struct({ ...WorkspaceParams, bookId: AddressBookId });
const BrowseQuery = Schema.Struct({
  text: Schema.optional(Schema.String),
  ...PageQueryFields,
});
const RefreshParams = Schema.Struct({ ...WorkspaceParams, contactId: ContactId });

const ImportStatusPayload = Schema.Struct({ reference: Schema.String });

export interface ReportingOpsDeps {
  readonly reports: Reports["Service"];
  readonly imports: ImportOperations;
  readonly addressBooks: AddressBooks["Service"];
  readonly taxProfiles: TaxProfiles["Service"];
  readonly analytics: Analytics["Service"];
}

export const buildReportingJsonOps = (deps: ReportingOpsDeps): ReadonlyArray<JsonOpEntry> => [
  ...reportAndImportOps(deps),
  ...addressBookOps(deps.addressBooks),
  ...taxProfileOps(deps.taxProfiles),
];

function reportAndImportOps({
  reports,
  imports,
}: Pick<ReportingOpsDeps, "reports" | "imports">): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({
      id: "reports.dashboard",
      run: Effect.fnUntraced(function* ({ caller, query }) {
        const decoded = yield* decodeQuery({ schema: DashboardQuery, query });
        return yield* reports.dashboard(caller, { from: decoded.from, to: decoded.to });
      }),
    }),
    jsonOp({
      id: "reports.startExport",
      run: ({ caller, requestOptions }) => reports.startExport(caller, requestOptions),
    }),
    jsonOp({
      id: "reports.getExport",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { exportId } = yield* decodeParams({ schema: ExportParams, params });
        return yield* reports.getExport(caller, exportId);
      }),
    }),
    jsonOp({
      id: "reports.taxExportPreview",
      run: Effect.fnUntraced(function* ({ caller, params, payload }) {
        const { form } = yield* decodeParams({ schema: TaxExportParams, params });
        const decoded = yield* decodePayload({ schema: TaxExportPayload, payload });
        const query = yield* parseTaxExportQuery({ ...decoded, form });
        return yield* reports.taxExportPreview(caller, query);
      }),
    }),
    jsonOp({
      id: "imports.inspect",
      run: Effect.fnUntraced(function* ({ caller, payload }) {
        const decoded = yield* decodePayload({ schema: ImportInspectInput, payload });
        return yield* runImportInspect(imports.contacts, caller, decoded).pipe(
          Effect.tapError(rejection({ operation: "imports.inspect", provider: decoded.provider })),
        );
      }),
    }),
    jsonOp({
      id: "imports.prepare",
      run: Effect.fnUntraced(function* ({ caller, payload }) {
        const decoded = yield* decodePayload({ schema: ImportPrepareInput, payload });
        return yield* runImportPrepare(imports, caller, decoded).pipe(
          Effect.tapError(rejection({ operation: "imports.prepare", provider: decoded.provider })),
        );
      }),
    }),
    jsonOp({
      id: "imports.status",
      run: Effect.fnUntraced(function* ({ caller, payload }) {
        const decoded = yield* decodePayload({ schema: ImportStatusPayload, payload });
        return yield* runImportStatus(imports, caller, decoded.reference).pipe(
          Effect.tapError(rejection({ operation: "imports.status" })),
        );
      }),
    }),
    jsonOp({
      id: "imports.execute",
      run: Effect.fnUntraced(function* ({ caller, payload }) {
        const decoded = yield* decodePayload({ schema: ImportExecuteInput, payload });
        return yield* runImportExecute(imports, caller, decoded);
      }),
    }),
  ];
}

function addressBookOps(addressBooks: AddressBooks["Service"]): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({
      id: "addressBooks.list",
      run: ({ caller }) => Effect.map(addressBooks.list(caller), Arr.map(toBookView)),
    }),
    jsonOp({
      id: "addressBooks.get",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { bookId } = yield* decodeParams({ schema: BookParams, params });
        return yield* Effect.map(addressBooks.get(caller, bookId), toBookView);
      }),
    }),
    jsonOp({
      id: "addressBooks.create",
      run: Effect.fnUntraced(function* ({ caller, payload, requestOptions }) {
        const decoded = yield* decodePayload({ schema: AddressBookInput, payload });
        return yield* Effect.map(addressBooks.create(caller, decoded, requestOptions), toBookView);
      }),
    }),
    jsonOp({
      id: "addressBooks.update",
      run: Effect.fnUntraced(function* ({ caller, params, payload, expectedRevision }) {
        const { bookId } = yield* decodeParams({ schema: BookParams, params });
        const decoded = yield* decodePayload({ schema: AddressBookInput, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          Effect.map(
            addressBooks.update(caller, bookId, { ...decoded, expectedRevision: rev }),
            toBookView,
          ),
        );
      }),
    }),
    jsonOp({
      id: "addressBooks.remove",
      run: Effect.fnUntraced(function* ({ caller, params, expectedRevision }) {
        const { bookId } = yield* decodeParams({ schema: BookParams, params });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          addressBooks.remove(caller, bookId, rev),
        );
      }),
    }),
    jsonOp({
      id: "addressBooks.getBackend",
      run: ({ caller }) => Effect.map(addressBooks.getBackend(caller), toBackendSetting),
    }),
    jsonOp({
      id: "addressBooks.setBackend",
      run: Effect.fnUntraced(function* ({ caller, payload }) {
        const decoded = yield* decodePayload({ schema: ContactsBackendSetting, payload });
        return yield* Effect.map(addressBooks.setBackend(caller, decoded), toBackendSetting);
      }),
    }),
    jsonOp({
      id: "addressBooks.browse",
      run: Effect.fnUntraced(function* ({ caller, params, query }) {
        const { bookId } = yield* decodeParams({ schema: BookParams, params });
        const decodedQuery = yield* decodeQuery({ schema: BrowseQuery, query });
        return yield* Effect.map(
          addressBooks.browse(caller, bookId, compact(decodedQuery)),
          toBrowsePage,
        );
      }),
    }),
    jsonOp({
      id: "addressBooks.adopt",
      run: Effect.fnUntraced(function* ({ caller, params, payload, requestOptions }) {
        const { bookId } = yield* decodeParams({ schema: BookParams, params });
        const decoded = yield* decodePayload({ schema: AdoptInput, payload });
        return yield* addressBooks.adopt(caller, bookId, decoded, requestOptions);
      }),
    }),
    jsonOp({
      id: "addressBooks.refresh",
      run: Effect.fnUntraced(function* ({ caller, params }) {
        const { contactId } = yield* decodeParams({ schema: RefreshParams, params });
        return yield* addressBooks.refresh(caller, contactId);
      }),
    }),
  ];
}

function taxProfileOps(taxProfiles: TaxProfiles["Service"]): ReadonlyArray<JsonOpEntry> {
  return [
    jsonOp({ id: "taxProfile.defaults", run: ({ caller }) => taxProfiles.defaults(caller) }),
    jsonOp({ id: "taxProfile.get", run: ({ caller }) => taxProfiles.get(caller) }),
    jsonOp({
      id: "taxProfile.save",
      run: Effect.fnUntraced(function* ({ caller, payload, expectedRevision }) {
        const decoded = yield* decodePayload({ schema: TaxProfile, payload });
        return yield* withRevisionValue(expectedRevision, (rev) =>
          taxProfiles.save(caller, decoded, rev),
        );
      }),
    }),
  ];
}

export const buildReportingDownloadOps = ({
  reports,
  analytics,
}: Pick<ReportingOpsDeps, "reports" | "analytics">): ReadonlyArray<DownloadOpEntry> => [
  downloadOp({
    id: "reports.export",
    run: Effect.fnUntraced(function* ({ caller, params, query }) {
      const { workspaceId, report } = yield* decodeParams({ schema: ReportParams, params });
      const decoded = yield* decodeQuery({ schema: ReportExportQuery, query });
      const file = yield* reports.export(
        caller,
        {
          report,
          period: { from: decoded.from, to: decoded.to },
          ...compact({ groupBy: decoded.groupBy, contactId: decoded.contactId }),
        },
        decoded.format,
      );
      yield* analytics.capture({
        event: "report_exported",
        userId: caller.userId,
        workspaceId,
        report,
        format: decoded.format,
      });
      return fileDownload(file);
    }),
  }),
  downloadOp({
    id: "reports.exportFile",
    run: Effect.fnUntraced(function* ({ caller, params }) {
      const { exportId } = yield* decodeParams({ schema: ExportParams, params });
      const file = yield* reports.exportFile(caller, exportId);
      return fileDownload(file);
    }),
  }),
  downloadOp({
    id: "reports.taxExport",
    run: Effect.fnUntraced(function* ({ caller, params, payload }) {
      const { workspaceId, form } = yield* decodeParams({ schema: TaxExportParams, params });
      const decoded = yield* decodePayload({ schema: TaxExportPayload, payload });
      const query = yield* parseTaxExportQuery({ ...decoded, form });
      const download = yield* reports.taxExportFile(caller, query);
      yield* analytics.capture({
        event: "tax_export_downloaded",
        userId: caller.userId,
        workspaceId,
        form,
      });
      return fileDownload(download);
    }),
  }),
];
