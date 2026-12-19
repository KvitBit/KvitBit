/**
 * `ExpensesRepo`: the `expenses` and `attachments` tables with the repository conventions of
 * src/store/tables.ts. Rows are returned raw, removed Expenses included; the service treats a
 * removed Expense as NotFound.
 */

import type {
  AttachmentId,
  Conflict,
  ContactId,
  ExpenseId,
  ExpenseStatus,
  IsoDate,
  NotFound,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import type * as Option from "effect/Option";
import * as EffectString from "effect/String";
import type { StoreUnavailable, UniqueViolation } from "../../store/CoreStore";
import type { Collection } from "../../store/tables";
import { defineCollection, MemoryTables } from "../../store/tables";
import { AttachmentRow, ExpenseRow } from "./model";

/** Unique index: one attachment per content hash on an Expense (attach is idempotent by hash). */
export const ATTACHMENT_SHA_UNIQUE = "attachments_expense_sha256_unique";

export const ExpensesTable = defineCollection<ExpenseRow>({
  name: "expenses",
  entity: "Expense",
  schema: ExpenseRow,
  sync: [{ collection: "expenses", removed: (e) => e.removedAt !== null }],
});

export const AttachmentsTable = defineCollection<AttachmentRow>({
  name: "attachments",
  entity: "Attachment",
  schema: AttachmentRow,
  sync: [{ collection: "expenses", entityId: (a) => a.expenseId }],
  unique: [
    { name: ATTACHMENT_SHA_UNIQUE, scope: "workspace", key: (a) => [a.expenseId, a.sha256] },
  ],
});

export interface ExpensePageRequest {
  /** Only this status; absent: every status. */
  readonly status?: ExpenseStatus | undefined;
  /** Only expenses linked to this supplier contact; absent: every supplier. */
  readonly supplierContactId?: ContactId | undefined;
  /** Keyset: ids strictly below this one (newest first). */
  readonly beforeId?: ExpenseId | undefined;
  readonly limit: number;
}

export class ExpensesRepo extends Context.Service<
  ExpensesRepo,
  {
    readonly get: (
      workspaceId: WorkspaceId,
      id: ExpenseId,
    ) => Effect.Effect<ExpenseRow, NotFound | StoreUnavailable>;
    /** Row-lock without a revision; the caller runs `checkRevision` after its NotFound rules. */
    readonly lock: (
      workspaceId: WorkspaceId,
      id: ExpenseId,
    ) => Effect.Effect<ExpenseRow, NotFound | StoreUnavailable>;
    readonly insert: (
      row: ExpenseRow,
    ) => Effect.Effect<ExpenseRow, UniqueViolation | StoreUnavailable>;
    readonly update: (
      next: ExpenseRow,
      expectedRevision: number,
    ) => Effect.Effect<ExpenseRow, NotFound | Conflict | UniqueViolation | StoreUnavailable>;
    /** Live (not removed) Expenses, newest first (id desc), with their attachment counts: one read. */
    readonly page: (
      workspaceId: WorkspaceId,
      request: ExpensePageRequest,
    ) => Effect.Effect<
      ReadonlyArray<{ readonly row: ExpenseRow; readonly attachments: number }>,
      StoreUnavailable
    >;
    /** The row (removed included) with its attachments, oldest first: one read. */
    readonly detail: (
      workspaceId: WorkspaceId,
      id: ExpenseId,
    ) => Effect.Effect<
      { readonly row: ExpenseRow; readonly attachments: ReadonlyArray<AttachmentRow> },
      NotFound | StoreUnavailable
    >;
    /** Live complete Expenses whose `field` falls in [from, to] (open bounds when omitted). */
    readonly completeIn: (
      workspaceId: WorkspaceId,
      range: {
        readonly field: "issuedOn" | "taxPoint";
        readonly from?: IsoDate | undefined;
        readonly to?: IsoDate | undefined;
        readonly ids?: ReadonlyArray<string> | undefined;
      },
    ) => Effect.Effect<ReadonlyArray<ExpenseRow>, StoreUnavailable>;
    readonly countIncomplete: (workspaceId: WorkspaceId) => Effect.Effect<number, StoreUnavailable>;

    readonly getAttachment: (
      workspaceId: WorkspaceId,
      id: AttachmentId,
    ) => Effect.Effect<AttachmentRow, NotFound | StoreUnavailable>;
    readonly findAttachment: (
      workspaceId: WorkspaceId,
      id: AttachmentId,
    ) => Effect.Effect<Option.Option<AttachmentRow>, StoreUnavailable>;
    readonly findAttachmentBySha: (
      workspaceId: WorkspaceId,
      expenseId: ExpenseId,
      sha256: string,
    ) => Effect.Effect<Option.Option<AttachmentRow>, StoreUnavailable>;
    readonly insertAttachment: (
      row: AttachmentRow,
    ) => Effect.Effect<AttachmentRow, UniqueViolation | StoreUnavailable>;
    readonly removeAttachment: (
      workspaceId: WorkspaceId,
      id: AttachmentId,
      expectedRevision: number,
    ) => Effect.Effect<void, NotFound | Conflict | StoreUnavailable>;
    /** Attachments of the given Expenses, oldest first. */
    readonly attachmentsOf: (
      workspaceId: WorkspaceId,
      expenseIds: ReadonlyArray<ExpenseId>,
    ) => Effect.Effect<ReadonlyArray<AttachmentRow>, StoreUnavailable>;
    /** Live Expenses matching normalized variableSymbol (or supplierDocumentNumber digits when variableSymbol is null). */
    readonly findByVariableSymbol: (
      workspaceId: WorkspaceId,
      normalizedVs: string,
    ) => Effect.Effect<ReadonlyArray<ExpenseRow>, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/expenses/repo/ExpensesRepo") {}

const pageRows = Effect.fn("ExpensesRepo.pageRows")(function* (
  expenses: Collection<ExpenseRow>,
  workspaceId: WorkspaceId,
  request: ExpensePageRequest,
) {
  const where =
    request.status === undefined
      ? { removedAt: null }
      : { removedAt: null, status: request.status };
  const base = {
    where,
    orderBy: ["id"],
    direction: "desc",
  } as const;
  const withLimit =
    request.supplierContactId === undefined ? { ...base, limit: request.limit } : base;
  const query =
    request.beforeId === undefined
      ? withLimit
      : { ...withLimit, range: { id: { lt: request.beforeId } } };
  const rows = yield* expenses.list(workspaceId, query);
  const live = EffectArray.filter(
    rows,
    (row) =>
      row.removedAt === null &&
      (request.supplierContactId === undefined ||
        row.supplier?.contactId === request.supplierContactId),
  );
  return request.supplierContactId === undefined ? live : live.slice(0, request.limit);
});

const withAttachmentCounts = (
  rows: ReadonlyArray<ExpenseRow>,
  attachments: ReadonlyArray<AttachmentRow>,
) => {
  const counts = new Map<ExpenseId, number>();
  for (const attachment of attachments) {
    counts.set(attachment.expenseId, (counts.get(attachment.expenseId) ?? 0) + 1);
  }
  return EffectArray.map(rows, (row) => ({ row, attachments: counts.get(row.id) ?? 0 }));
};

type ExpenseReportRange = Parameters<ExpensesRepo["Service"]["completeIn"]>[1];

const fallsInRange = (row: ExpenseRow, range: ExpenseReportRange) => {
  if (range.ids !== undefined && !range.ids.includes(row.id)) return false;
  const date = range.field === "issuedOn" ? row.issuedOn : (row.figures?.taxPoint ?? null);
  return (
    date !== null &&
    (range.from === undefined || date >= range.from) &&
    (range.to === undefined || date <= range.to)
  );
};

const NON_DIGITS_RE = /\D+/g;
const LEADING_ZEROS_RE = /^0+/;

/** In-memory `ExpensesRepo` on `MemoryTables` (tests). */
export const ExpensesRepoMemory: Layer.Layer<ExpensesRepo, never, MemoryTables> = MemoryTables.pipe(
  Effect.map((tables): typeof ExpensesRepo.Service => {
    const expenses = tables.collection(ExpensesTable);
    const attachments = tables.collection(AttachmentsTable);
    const attachmentsOf = (ws: WorkspaceId, expenseIds: ReadonlyArray<ExpenseId>) =>
      expenseIds.length === 0
        ? Effect.succeed<ReadonlyArray<AttachmentRow>>([])
        : attachments.list(ws, { whereIn: { expenseId: [...expenseIds] }, orderBy: ["createdAt"] });
    return {
      get: (ws, id) => expenses.get(ws, id),
      lock: (ws, id) => expenses.lock(ws, id),
      insert: expenses.insert,
      update: expenses.update,
      page: Effect.fn("ExpensesRepo.page")(function* (ws, request) {
        const rows = yield* pageRows(expenses, ws, request);
        const pageAttachments = yield* attachmentsOf(
          ws,
          EffectArray.map(rows, (row) => row.id),
        );
        return withAttachmentCounts(rows, pageAttachments);
      }),
      detail: (ws, id) =>
        Effect.flatMap(expenses.get(ws, id), (row) =>
          Effect.map(attachmentsOf(ws, [row.id]), (details) => ({ row, attachments: details })),
        ),
      completeIn: (ws, range) =>
        expenses
          .list(ws, { where: { status: "complete", removedAt: null } })
          .pipe(Effect.map((rows) => EffectArray.filter(rows, (row) => fallsInRange(row, range)))),
      countIncomplete: (ws) =>
        expenses
          .list(ws, { where: { status: "incomplete", removedAt: null } })
          .pipe(Effect.map((rows) => rows.length)),
      getAttachment: (ws, id) => attachments.get(ws, id),
      findAttachment: (ws, id) => attachments.find(ws, id),
      findAttachmentBySha: (ws, expenseId, sha256) =>
        attachments.findUnique(ATTACHMENT_SHA_UNIQUE, [expenseId, sha256], ws),
      insertAttachment: attachments.insert,
      removeAttachment: (ws, id, rev) => attachments.remove(ws, id, rev),
      attachmentsOf,
      findByVariableSymbol: Effect.fn("ExpensesRepo.findByVariableSymbol")((ws, normalizedVs) =>
        Effect.map(expenses.list(ws, { where: { removedAt: null } }), (rows) =>
          EffectArray.filter(rows, (row) => matchesExpenseVs(row, normalizedVs)),
        ),
      ),
    };
  }),
  Layer.effect(ExpensesRepo),
);

function matchesExpenseVs(row: ExpenseRow, normalizedVs: string): boolean {
  const source = row.variableSymbol ?? row.supplierDocumentNumber;
  if (source === null) return false;
  const clean = Fn.pipe(
    source,
    EffectString.replace(NON_DIGITS_RE, ""),
    EffectString.replace(LEADING_ZEROS_RE, ""),
  );
  return clean !== "" && clean === normalizedVs;
}
