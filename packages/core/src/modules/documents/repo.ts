/**
 * `DocumentsRepo`: the `documents` table with the repository conventions of
 * src/store/tables.ts (Workspace-scoped, `getForUpdate` revision check, compare-and-set
 * `update`, `UniqueViolation` per index name, `StoreUnavailable`).
 */

import type {
  BankAccountId,
  Conflict,
  ContactId,
  DocumentId,
  DocumentKind,
  DocumentSettlement,
  DocumentStatus,
  IsoDate,
  NotFound,
  ScheduleId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as EffectRecord from "effect/Record";
import * as EffectString from "effect/String";
import type { StoreUnavailable, UniqueViolation } from "../../store/CoreStore";
import { compareScalar } from "../../store/query";
import type { Collection, Query, Scalar } from "../../store/tables";
import { MemoryTables } from "../../store/tables";
import type { DocumentRecord } from "./record";
import { DocumentsTable, isOverdue } from "./record";

/** `Documents.list` filter, already validated. Every field narrows; absent = any. */
export interface DocumentSearch {
  readonly kind?: DocumentKind | undefined;
  readonly status?: DocumentStatus | undefined;
  readonly settlement?: DocumentSettlement | undefined;
  readonly contactId?: ContactId | undefined;
  /** issuedOn >= from */
  readonly from?: IsoDate | undefined;
  /** issuedOn <= to */
  readonly to?: IsoDate | undefined;
  /**
   * true: issued, not settled (`unpaid`/`partially_paid`) and `dueOn < today`;
   * false: every other document.
   */
  readonly overdue?: { readonly value: boolean; readonly today: IsoDate } | undefined;
  /** Case-insensitive substring of the number or the buyer's name. */
  readonly text?: string | undefined;
}

/** Order: `issuedOn` desc, then `id` desc. `after` is the [issuedOn, id] of the last row seen. */
export interface DocumentPage {
  readonly after?: readonly [IsoDate, DocumentId] | undefined;
  readonly limit: number;
}

export class DocumentsRepo extends Context.Service<
  DocumentsRepo,
  {
    readonly get: (
      workspaceId: WorkspaceId,
      id: DocumentId,
    ) => Effect.Effect<DocumentRecord, NotFound | StoreUnavailable>;
    /** Several documents by id (related links); missing ids are left out. */
    readonly getMany: (
      workspaceId: WorkspaceId,
      ids: ReadonlyArray<DocumentId>,
    ) => Effect.Effect<ReadonlyArray<DocumentRecord>, StoreUnavailable>;
    readonly getForUpdate: (
      workspaceId: WorkspaceId,
      id: DocumentId,
      expectedRevision: number,
    ) => Effect.Effect<DocumentRecord, NotFound | Conflict | StoreUnavailable>;
    /** Row lock without a revision (C6; the payments seam locks Proformas first, S2-S4). */
    readonly lock: (
      workspaceId: WorkspaceId,
      id: DocumentId,
    ) => Effect.Effect<DocumentRecord, NotFound | StoreUnavailable>;
    readonly insert: (
      row: DocumentRecord,
    ) => Effect.Effect<DocumentRecord, UniqueViolation | StoreUnavailable>;
    readonly update: (
      next: DocumentRecord,
      expectedRevision: number,
    ) => Effect.Effect<DocumentRecord, NotFound | Conflict | UniqueViolation | StoreUnavailable>;
    /** Hard delete (drafts only; the caller checks the status). */
    readonly remove: (
      workspaceId: WorkspaceId,
      id: DocumentId,
      expectedRevision: number,
    ) => Effect.Effect<void, NotFound | Conflict | StoreUnavailable>;
    /**
     * Recurring issuance link (board #450): sets `scheduleId`/`occurrence` inside the caller's
     * transaction; a second document for the same occurrence is
     * `UniqueViolation{documents_schedule_occurrence_unique}`. Bumps the revision.
     */
    readonly linkSchedule: (
      workspaceId: WorkspaceId,
      id: DocumentId,
      link: { readonly scheduleId: ScheduleId; readonly occurrence: IsoDate },
    ) => Effect.Effect<void, NotFound | UniqueViolation | StoreUnavailable>;
    /** One page of `search` in list order, plus whether more rows follow. */
    readonly search: (
      workspaceId: WorkspaceId,
      search: DocumentSearch,
      page: DocumentPage,
    ) => Effect.Effect<
      { readonly rows: ReadonlyArray<DocumentRecord>; readonly more: boolean },
      StoreUnavailable
    >;

    // ReportsSource reads (compose/reportsSource.ts) ------------------------------------------
    /**
     * Issued and cancelled documents (never drafts) whose `field` lies in `from..to`
     * (inclusive). The tax point is `taxableSupplyOn ?? issuedOn`; a Proforma has none, so the
     * `taxPoint` range never returns one. Any order.
     */
    readonly reportable: (
      workspaceId: WorkspaceId,
      range: ReportableRange,
    ) => Effect.Effect<ReadonlyArray<DocumentRecord>, StoreUnavailable>;
    /**
     * Issued Invoices and Proformas whose stored settlement is `unpaid` or `partially_paid`:
     * the candidates for a positive outstanding amount (the caller applies `outstandingOf`).
     * Any order.
     */
    readonly receivable: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<ReadonlyArray<DocumentRecord>, StoreUnavailable>;

    // Bank account references (compose/bankAccounts.ts) ------------------------------------
    /**
     * Drafts that use the bank account: chosen (`given.bankAccount`) or resolved into the
     * draft's issuer snapshot. Issued and cancelled documents keep their snapshot and are
     * never returned.
     */
    readonly draftsUsingBankAccount: (
      workspaceId: WorkspaceId,
      bankAccountId: BankAccountId,
    ) => Effect.Effect<ReadonlyArray<DocumentRecord>, StoreUnavailable>;
    /** Documents in the Workspace whose normalized variable symbol equals `normalizedVs`. */
    readonly findByVariableSymbol: (
      workspaceId: WorkspaceId,
      normalizedVs: string,
    ) => Effect.Effect<ReadonlyArray<DocumentRecord>, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/documents/repo/DocumentsRepo") {}

/** `DocumentsRepo.reportable` range; `from` and `to` inclusive when supplied. */
export interface ReportableRange {
  readonly field: "issuedOn" | "taxPoint";
  readonly from?: IsoDate | undefined;
  readonly to?: IsoDate | undefined;
  readonly ids?: ReadonlyArray<string> | undefined;
}

/** The tax point a report files a document under; null for a Proforma (not a tax document). */
export const reportTaxPoint = (
  row: Pick<DocumentRecord, "kind" | "taxableSupplyOn" | "issuedOn">,
): IsoDate | null => (row.kind === "proforma" ? null : (row.taxableSupplyOn ?? row.issuedOn));

const matchesSearch = (row: DocumentRecord, s: DocumentSearch): boolean => {
  if (s.overdue !== undefined && isOverdue(row, s.overdue.today) !== s.overdue.value) return false;
  if (s.text !== undefined && s.text !== "") {
    const needle = EffectString.toLowerCase(s.text);
    const hay = EffectString.toLowerCase(
      EffectArray.join([row.number ?? "", row.contact.name], "\n"),
    );
    if (!EffectString.includes(needle)(hay)) return false;
  }
  return true;
};

type Writable<A> = { -readonly [K in keyof A]: A[K] };

/** List order: issuedOn desc, id desc. */
const listOrder = (a: DocumentRecord, b: DocumentRecord) =>
  compareScalar(b.issuedOn, a.issuedOn) || compareScalar(b.id, a.id);

const afterCursor = (row: DocumentRecord, after: readonly [Scalar, Scalar]) =>
  compareScalar(row.issuedOn, after[0]) < 0 ||
  (compareScalar(row.issuedOn, after[0]) === 0 && compareScalar(row.id, after[1]) < 0);

const searchQuery = (search: DocumentSearch): Query<DocumentRecord> => {
  const where: Writable<NonNullable<Query<DocumentRecord>["where"]>> = {};
  if (search.kind !== undefined) where.kind = search.kind;
  if (search.status !== undefined) where.status = search.status;
  if (search.settlement !== undefined) where.settlement = search.settlement;
  if (search.contactId !== undefined) where.contactId = search.contactId;
  const issuedOn = EffectRecord.empty<"gte" | "lte", IsoDate>();
  if (search.from !== undefined) issuedOn["gte"] = search.from;
  if (search.to !== undefined) issuedOn["lte"] = search.to;
  return { where, range: { issuedOn } };
};

const searchDocuments = (table: Collection<DocumentRecord>) =>
  Effect.fn("DocumentsRepo.search")(
    (workspaceId: WorkspaceId, search: DocumentSearch, page: DocumentPage) =>
      Effect.map(table.list(workspaceId, searchQuery(search)), (rows) => {
        const after = page.after;
        const sorted = EffectArray.filter(
          EffectArray.filter(rows, (row) => matchesSearch(row, search)),
          (row) => after === undefined || afterCursor(row, after),
        ).sort(listOrder);
        return { rows: sorted.slice(0, page.limit), more: sorted.length > page.limit };
      }),
  );

const matchesReportRange = (row: DocumentRecord, range: ReportableRange): boolean => {
  if (range.ids !== undefined && !range.ids.includes(row.id)) return false;
  const date = range.field === "issuedOn" ? row.issuedOn : reportTaxPoint(row);
  return (
    date !== null &&
    (range.from === undefined || range.from <= date) &&
    (range.to === undefined || date <= range.to)
  );
};

const reportableDocuments = (table: Collection<DocumentRecord>) =>
  Effect.fn("DocumentsRepo.reportable")((workspaceId: WorkspaceId, range: ReportableRange) =>
    Effect.map(table.list(workspaceId, { whereIn: { status: ["issued", "cancelled"] } }), (rows) =>
      EffectArray.filter(rows, (row) => matchesReportRange(row, range)),
    ),
  );

const NON_DIGITS_RE = /\D+/g;
const LEADING_ZEROS_RE = /^0+/;

const normalizeVsDigits = (raw: string): string =>
  Fn.pipe(raw, EffectString.replace(NON_DIGITS_RE, ""), EffectString.replace(LEADING_ZEROS_RE, ""));

/** In-memory `DocumentsRepo` on `MemoryTables` (tests). */
export const DocumentsRepoMemory: Layer.Layer<DocumentsRepo, never, MemoryTables> =
  MemoryTables.pipe(
    Effect.map((tables) => {
      const table = tables.collection(DocumentsTable);
      return DocumentsRepo.of({
        get: Effect.fn("DocumentsRepo.get")((workspaceId, id) => table.get(workspaceId, id)),
        getMany: Effect.fn("DocumentsRepo.getMany")((workspaceId, ids) =>
          ids.length === 0 ? Effect.succeed([]) : table.list(workspaceId, { whereIn: { id: ids } }),
        ),
        getForUpdate: Effect.fn("DocumentsRepo.getForUpdate")((workspaceId, id, expectedRevision) =>
          table.getForUpdate(workspaceId, id, expectedRevision),
        ),
        lock: Effect.fn("DocumentsRepo.lock")((workspaceId, id) => table.lock(workspaceId, id)),
        insert: table.insert,
        update: table.update,
        remove: Effect.fn("DocumentsRepo.remove")((workspaceId, id, expectedRevision) =>
          table.remove(workspaceId, id, expectedRevision),
        ),
        linkSchedule: Effect.fn("DocumentsRepo.linkSchedule")((workspaceId, id, link) =>
          Effect.flatMap(table.lock(workspaceId, id), (row) =>
            table.update({ ...row, ...link }, row.revision).pipe(
              // The row is locked: its revision cannot have moved.
              Effect.catchTag("Conflict", (e) => Effect.die(e)),
              Effect.asVoid,
            ),
          ),
        ),
        search: searchDocuments(table),
        // ReportsSource reads ---------------------------------------------------------------
        reportable: reportableDocuments(table),
        receivable: Effect.fn("DocumentsRepo.receivable")((workspaceId) =>
          table.list(workspaceId, {
            where: { status: "issued" },
            whereIn: { kind: ["invoice", "proforma"], settlement: ["unpaid", "partially_paid"] },
          }),
        ),
        // Bank account references --------------------------------------------------------------
        draftsUsingBankAccount: Effect.fn("DocumentsRepo.draftsUsingBankAccount")(
          (workspaceId, bankAccountId) =>
            Effect.map(table.list(workspaceId, { where: { status: "draft" } }), (rows) =>
              EffectArray.filter(
                rows,
                (row) =>
                  row.given.bankAccount === bankAccountId ||
                  row.issuer.bankAccount?.id === bankAccountId,
              ),
            ),
        ),
        findByVariableSymbol: Effect.fn("DocumentsRepo.findByVariableSymbol")(
          (workspaceId, normalizedVs) =>
            Effect.map(table.list(workspaceId, {}), (rows) =>
              EffectArray.filter(rows, (row) => {
                const raw = row.variableSymbol;
                if (raw === null) return false;
                const clean = normalizeVsDigits(raw);
                return clean !== "" && clean === normalizedVs;
              }),
            ),
        ),
      });
    }),
    Layer.effect(DocumentsRepo),
  );
