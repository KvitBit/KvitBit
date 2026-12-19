/**
 * `ExpensesLive`: the domain `Expenses` tag (core-ports 4.7) on `ExpensesRepo`, `CoreStore`,
 * `BlobStorage`, `FxFixings` (CNB read through the fixing cache) and `ExpenseSuppliers`.
 *
 * Method shape (src/index.ts): authorize -> withIdempotency / transaction -> lock + revision ->
 * rules -> write -> appendAudit -> orUnavailable. `ExpensesImpl` declares each method's honest
 * errors, as the domain tag declares them.
 *
 * External calls (supplier lookup through Contacts/ARES, the CNB fixing) never run under the
 * Expense row lock: `edit` prepares the next row from an unlocked read, then locks and re-checks
 * the revision. `record` runs them inside its idempotent transaction, which holds only the
 * request-log claim, so a reused key is matched (C3) before any input is judged.
 */

import type {
  AttachmentId,
  AttachmentView,
  Caller,
  ExpenseId,
  ExpenseInput as ExpenseInputType,
  ExpensePatch,
  ExpenseQuery,
  ExpenseSummary,
  ExpenseView,
  FileDownload,
  Forbidden,
  Page,
  RequestOptions,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import {
  AttachmentId as AttachmentIdSchema,
  Conflict,
  ExpenseId as ExpenseIdSchema,
  ExpenseInput,
  Expenses,
  ExpenseView as ExpenseViewSchema,
  Invalid,
  NotFound,
  Unavailable,
} from "@kvitbit/domain/contract";
import { BlobKey, BlobStorage, BlobTooLarge } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";
import * as EffectString from "effect/String";
import type { FxRate } from "../../engines/fx";
import { authorizeInWorkspace } from "../../policy/Policy";
import { appendAudit } from "../../shared/audit";
import { canonicalJson } from "../../shared/canonicalJson";
import { orUnavailable } from "../../shared/errors";
import { FxFixings } from "../../shared/fx";
import { withIdempotency } from "../../shared/idempotency";
import { IdGenerator, newId } from "../../shared/ids";
import { checkRevision } from "../../shared/revision";
import { CoreStore } from "../../store/CoreStore";
import { Alerts } from "../notifications/emit";
import type { ExpenseFields, ExpenseRow, SupplierRecord, SupplierRef } from "./model";
import {
  computeFigures,
  decodeFields,
  decodeRecordFields,
  encodeAttachment,
  encodeSummary,
  encodeView,
  invalid,
  isJsonValue,
  needsFixing,
  percentOf,
  resolveFx,
  summaryFields,
  taxPointOf,
  validateComplete,
  viewFields,
} from "./model";
import { ExpensesRepo } from "./repo";
import { SNIFFABLE_TYPES, sniffing } from "./sniff";
import { ExpenseSuppliers } from "./suppliers";

/** Upload limit and accepted types (http-mcp-contracts 3.4, `GET /api/v1/config`). */
export const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_TYPES: ReadonlyArray<string> = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/heic",
];

export interface ExpensesOptions {
  readonly maxAttachmentBytes?: number;
  /** Subset of the sniffable types (PDF, JPEG, PNG, HEIC); others are never accepted. */
  readonly attachmentTypes?: ReadonlyArray<string>;
}

/** Workspace-prefixed key of an attachment's blob (core-ports 6: BlobKey is core-chosen). */
export const attachmentKey: {
  (expenseId: ExpenseId, attachmentId: AttachmentId): (workspaceId: WorkspaceId) => BlobKey;
  (workspaceId: WorkspaceId, expenseId: ExpenseId, attachmentId: AttachmentId): BlobKey;
} = Fn.dual(
  3,
  (workspaceId: WorkspaceId, expenseId: ExpenseId, attachmentId: AttachmentId): BlobKey =>
    BlobKey.make(`workspaces/${workspaceId}/expenses/${expenseId}/attachments/${attachmentId}`),
);

const DEFAULT_LIMIT = 50;

/** The honest service: each method's errors as the spec and the store produce them. */
export interface ExpensesImpl {
  readonly record: (
    caller: Caller,
    input: ExpenseInputType,
    opts?: RequestOptions,
  ) => Effect.Effect<ExpenseView, Invalid | NotFound | Unavailable | Forbidden | Conflict>;
  readonly edit: (
    caller: Caller,
    id: ExpenseId,
    patch: ExpensePatch,
    expectedRevision: number,
  ) => Effect.Effect<ExpenseView, NotFound | Invalid | Conflict | Unavailable | Forbidden>;
  readonly remove: (
    caller: Caller,
    id: ExpenseId,
    expectedRevision: number,
  ) => Effect.Effect<void, NotFound | Conflict | Forbidden | Unavailable>;
  readonly attach: <E = never>(
    caller: Caller,
    id: ExpenseId,
    file: {
      readonly name: string;
      readonly contentType: string;
      readonly bytes: Stream.Stream<Uint8Array, E>;
    },
  ) => Effect.Effect<AttachmentView, NotFound | Invalid | Unavailable | Forbidden | E>;
  readonly detach: (
    caller: Caller,
    id: ExpenseId,
    attachment: AttachmentId,
  ) => Effect.Effect<void, NotFound | Forbidden | Unavailable>;
  readonly attachment: (
    caller: Caller,
    id: ExpenseId,
    attachment: AttachmentId,
  ) => Effect.Effect<FileDownload, NotFound | Unavailable | Forbidden>;
  readonly get: (
    caller: Caller,
    id: ExpenseId,
  ) => Effect.Effect<ExpenseView, NotFound | Forbidden | Unavailable>;
  readonly list: (
    caller: Caller,
    q: ExpenseQuery,
  ) => Effect.Effect<Page<ExpenseSummary>, Invalid | Forbidden | Unavailable>;
}

const attachmentLimits = (options: ExpensesOptions) => ({
  maxBytes: options.maxAttachmentBytes ?? ATTACHMENT_MAX_BYTES,
  types: EffectArray.filter(options.attachmentTypes ?? ATTACHMENT_TYPES, (type) =>
    SNIFFABLE_TYPES.includes(type),
  ),
});

export const makeExpenses = Effect.fn("makeExpenses")(function* (options: ExpensesOptions = {}) {
  const limits = attachmentLimits(options);
  const store = yield* CoreStore;
  const repo = yield* ExpensesRepo;
  const blobs = yield* BlobStorage;
  const rates = yield* FxFixings;
  const suppliers = yield* ExpenseSuppliers;
  const alerts = yield* Alerts;
  const ids = yield* IdGenerator;

  const provide = <A, E>(
    effect: Effect.Effect<A, E, CoreStore | IdGenerator>,
  ): Effect.Effect<A, E> =>
    effect.pipe(Effect.provideService(CoreStore, store), Effect.provideService(IdGenerator, ids));

  const services = { store, repo, blobs, rates, suppliers, alerts, ...limits };
  const impl: ExpensesImpl = {
    record: (caller, input, opts) => provide(recordExpense(services, caller, input, opts)),
    edit: (caller, id, patch, expectedRevision) =>
      provide(editExpense(services, caller, id, patch, expectedRevision)),
    remove: (caller, id, expectedRevision) =>
      provide(removeExpense(services, caller, id, expectedRevision)),
    attach: (caller, id, file) => provide(attachFile(services, caller, id, file)),
    detach: (caller, id, attachment) => provide(detachFile(services, caller, id, attachment)),
    attachment: (caller, id, attachment) =>
      provide(readAttachment(services, caller, id, attachment)),
    get: (caller, id) => provide(getExpense(services, caller, id)),
    list: (caller, q) => provide(listExpenses(services, caller, q)),
  };
  return impl;
});

const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

const notFound = (id: ExpenseId) => NotFound.make({ entity: "Expense", id });

/** Fields compared for the audit trail of `edit`. */
const AUDITED: ReadonlyArray<keyof ReturnType<typeof viewFields>> = [
  "status",
  "supplier",
  "supplierDocumentNumber",
  "variableSymbol",
  "issuedOn",
  "taxableSupplyOn",
  "dueOn",
  "currency",
  "total",
  "vat",
  "fx",
  "totalCzk",
  "deductibility",
  "category",
  "tags",
  "note",
];

/**
 * Cursor of `list`: the filter it came from and the last id. Order is id desc: ids are UUIDv7,
 * so this is the order Expenses were received in (the contract's `receivedOn desc, id desc`;
 * there is no separate receivedOn column).
 */
const ListCursor = Schema.StringFromBase64.pipe(
  Schema.decodeTo(Schema.fromJsonString(Schema.Tuple([Schema.String, ExpenseIdSchema]))),
);
const encodeCursor = Schema.encodeEffect(ListCursor);
const decodeCursor = (cursor: string) => Option.getOrNull(Schema.decodeOption(ListCursor)(cursor));

/** Errors the transaction surely rolled back on; a store failure may hide a commit. */
const surelyRolledBack = (e: { readonly _tag: string }) => e._tag !== "StoreUnavailable";

interface ExpenseServices {
  readonly store: CoreStore["Service"];
  readonly repo: ExpensesRepo["Service"];
  readonly blobs: BlobStorage["Service"];
  readonly rates: FxFixings["Service"];
  readonly suppliers: ExpenseSuppliers["Service"];
  readonly alerts: Alerts["Service"];
  readonly maxBytes: number;
  readonly types: ReadonlyArray<string>;
}

const live = (row: ExpenseRow) =>
  row.removedAt === null ? Effect.succeed(row) : Effect.fail(notFound(row.id));
/** A live Expense of the Workspace; removed or foreign is NotFound (R2). */
const getLive = (repo: ExpensesRepo["Service"], ws: WorkspaceId, id: ExpenseId) =>
  Effect.flatMap(repo.get(ws, id), live);
const lockLive = (repo: ExpensesRepo["Service"], ws: WorkspaceId, id: ExpenseId) =>
  Effect.flatMap(repo.lock(ws, id), live);

const snapshotSupplier = (record: SupplierRecord): SupplierRecord => ({
  contactId: record.contactId,
  name: record.name,
  ico: record.ico,
  dic: record.dic,
  country: record.country ?? null,
});

const resolveSupplier = (
  suppliers: ExpenseSuppliers["Service"],
  caller: Caller,
  ref: SupplierRef,
) => {
  if ("contact" in ref) return Effect.map(suppliers.contact(caller, ref.contact), snapshotSupplier);
  if ("ico" in ref) return Effect.map(suppliers.fromIco(caller, ref.ico), snapshotSupplier);
  return Effect.succeed<SupplierRecord>(
    snapshotSupplier({
      contactId: null,
      name: ref.manual.name,
      ico: ref.manual.ico ?? null,
      dic: ref.manual.dic ?? null,
      country: ref.manual.country ?? null,
    }),
  );
};

const EXPENSE_VS_PATTERN = /^\d{1,10}$/;

const parseExpenseVariableSymbol = (
  value: string | null,
): Effect.Effect<string | null, Invalid> => {
  if (value === null) return Effect.succeed(null);
  const trimmed = EffectString.trim(value);
  if (trimmed === "") return Effect.succeed(null);
  if (!EXPENSE_VS_PATTERN.test(trimmed)) {
    return Effect.fail(invalid("expense.variable_symbol_invalid", ["variableSymbol"]));
  }
  return Effect.succeed(trimmed);
};

const keep = <A>(existing: A, patch: A | undefined): A => (patch === undefined ? existing : patch);

const patchTotal = (
  existing: ExpenseRow["total"],
  patch: ExpenseFields["total"],
): ExpenseRow["total"] => {
  if (patch === undefined) return existing;
  return patch === null ? null : BigDecimal.normalize(patch);
};

const patchVatLines = (
  existing: ExpenseRow["vatLines"],
  patch: ExpenseFields["vat"],
): ExpenseRow["vatLines"] => {
  if (patch === undefined) return existing;
  if (patch === null) return null;
  return EffectArray.map(patch, (l) => ({
    treatment: l.treatment,
    base: BigDecimal.normalize(l.base),
    vat: BigDecimal.normalize(l.vat ?? BigDecimal.fromBigInt(0n)),
    selfAssessed: l.selfAssessed ?? null,
  }));
};

const patchSupplier = Effect.fn("patchSupplier")(function* (
  suppliers: ExpenseSuppliers["Service"],
  caller: Caller,
  existing: ExpenseRow["supplier"],
  patch: ExpenseFields["supplier"],
) {
  if (patch === undefined) return existing;
  if (patch === null) return null;
  return yield* resolveSupplier(suppliers, caller, patch);
});

/** Applies the given fields onto `base` (absent keys keep, null clears). */
const applyFields = Effect.fn("applyFields")(function* (
  suppliers: ExpenseSuppliers["Service"],
  caller: Caller,
  base: ExpenseRow,
  fields: ExpenseFields,
) {
  const supplier = yield* patchSupplier(suppliers, caller, base.supplier, fields.supplier);
  const variableSymbol =
    fields.variableSymbol === undefined
      ? base.variableSymbol
      : yield* parseExpenseVariableSymbol(fields.variableSymbol);
  const next: ExpenseRow = {
    ...base,
    status: fields.status ?? base.status,
    supplier,
    supplierDocumentNumber: keep(base.supplierDocumentNumber, fields.supplierDocumentNumber),
    variableSymbol,
    issuedOn: keep(base.issuedOn, fields.issuedOn),
    taxableSupplyOn: keep(base.taxableSupplyOn, fields.taxableSupplyOn),
    dueOn: keep(base.dueOn, fields.dueOn),
    currency: keep(base.currency, fields.currency),
    total: patchTotal(base.total, fields.total),
    vatLines: patchVatLines(base.vatLines, fields.vat),
    deductiblePercent:
      fields.deductibility === undefined ? base.deductiblePercent : percentOf(fields.deductibility),
    category: keep(base.category, fields.category),
    tags: fields.tags === undefined ? base.tags : [...fields.tags],
    note: keep(base.note, fields.note),
  };
  return next;
});

/**
 * The rate for a complete row: the previous row's stored rate when currency and tax point are
 * unchanged (an unrelated edit never moves the CZK figures), else a fresh CNB fixing.
 */
const rateFor = Effect.fn("rateFor")(function* (
  rates: FxFixings["Service"],
  row: ExpenseRow,
  previous: ExpenseRow | null,
) {
  if (!needsFixing(row)) return null;
  const prior = previous?.figures?.fx ?? null;
  if (
    prior !== null &&
    previous !== null &&
    previous.currency === row.currency &&
    taxPointOf(previous) === taxPointOf(row)
  ) {
    return prior;
  }
  const taxPoint = Option.getOrThrow(Option.fromNullOr(taxPointOf(row)));
  const fixing = yield* rates.fixing(taxPoint);
  const fx = resolveFx(row, fixing);
  return Result.isFailure(fx) ? yield* fx.failure : fx.success;
});

/** The complete-Expense checks; fails with every issue at once. */
const validate = (row: ExpenseRow) => {
  const [first, ...rest] = validateComplete(row);
  return first === undefined
    ? Effect.void
    : Effect.fail(Invalid.make({ issues: [first, ...rest] }));
};

/** The rate `row` needs once valid: null for incomplete or CZK rows (no CNB call). */
const prepareRate = (rates: FxFixings["Service"], row: ExpenseRow, previous: ExpenseRow | null) =>
  row.status === "incomplete"
    ? Effect.succeed(null)
    : Effect.andThen(validate(row), rateFor(rates, row, previous));

/** Full validation and derived figures at `fx`; none for an incomplete Expense. */
const finish = (row: ExpenseRow, fx: FxRate | null) =>
  row.status === "incomplete"
    ? Effect.succeed<ExpenseRow>({ ...row, figures: null })
    : Effect.map(validate(row), () => ({ ...row, figures: computeFigures(row, fx) }));

const viewOf = (repo: ExpensesRepo["Service"], ws: WorkspaceId, row: ExpenseRow) =>
  Effect.map(repo.attachmentsOf(ws, [row.id]), (atts) => encodeView(viewFields(row, atts)));

const auditChanges = (before: ExpenseRow, after: ExpenseRow) => {
  const b = encodeView(viewFields(before, []));
  const a = encodeView(viewFields(after, []));
  return EffectArray.flatMap(AUDITED, (key) =>
    canonicalJson(b[key]) === canonicalJson(a[key])
      ? []
      : [{ path: key, before: b[key] ?? null, after: a[key] ?? null }],
  );
};

const subject = (id: ExpenseId) => ({ entity: "Expense" as const, id });

/** Open fields must be plain JSON (what the wire delivers) to be fingerprinted (C3). */
const requireJson = (value: ExpenseInputType | ExpensePatch) =>
  isJsonValue(value) ? Effect.void : Effect.fail(invalid("request.malformed", []));

/** An Expense with payments stays complete and keeps the currency of its payments (P1). */
const preservePaymentTerms = (current: ExpenseRow, prepared: ExpenseRow) => {
  if (!(current.payments > 0)) return Effect.void;
  if (prepared.currency !== current.currency) {
    return Effect.fail(invalid("payment.currency_mismatch", ["currency"]));
  }
  if (prepared.status === "incomplete") {
    return Effect.fail(invalid("expense.incomplete", ["status"]));
  }
  return Effect.void;
};

const duplicateExpense = Conflict.make({ reason: "duplicate" });
const isExpenseId = Schema.is(ExpenseIdSchema);

const recordExpense = Effect.fnUntraced(
  function* (
    { repo, rates, suppliers, alerts }: ExpenseServices,
    ...[caller, input, opts]: Parameters<ExpensesImpl["record"]>
  ) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "expense.write",
    );
    yield* requireJson(input);
    if (input.id !== undefined && !isExpenseId(input.id)) {
      return yield* invalid("request.malformed", ["id"]);
    }
    return yield* withIdempotency(
      {
        scope: { _tag: "Workspace", workspaceId },
        key: opts?.requestKey,
        onClaim: opts?.onClaim,
        method: "Expenses.record",
        payload: { schema: ExpenseInput, value: input },
        result: ExpenseViewSchema,
      },
      Effect.gen(function* () {
        const { id: clientId, ...fields } = yield* decodeRecordFields(input);
        const now = yield* nowIso;
        const empty: ExpenseRow = {
          id: clientId ?? (yield* newId(ExpenseIdSchema.make)),
          workspaceId,
          revision: 1,
          status: "complete",
          supplier: null,
          supplierDocumentNumber: null,
          variableSymbol: null,
          issuedOn: null,
          taxableSupplyOn: null,
          dueOn: null,
          currency: null,
          total: null,
          vatLines: null,
          deductiblePercent: 100,
          category: null,
          tags: [],
          note: null,
          figures: null,
          paid: BigDecimal.fromBigInt(0n),
          payments: 0,
          removedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        const merged = yield* applyFields(suppliers, workspaceCaller, empty, fields);
        const fx = yield* prepareRate(rates, merged, null);
        const row = yield* finish(merged, fx);
        const saved = yield* repo
          .insert(row)
          .pipe(
            Effect.catchTag("UniqueViolation", (e) =>
              clientId !== undefined && e.constraint === "primary"
                ? Effect.fail(duplicateExpense)
                : Effect.die(e),
            ),
          );
        yield* appendAudit(workspaceCaller, {
          workspaceId,
          subject: subject(saved.id),
          action: "expense.record",
          revision: saved.revision,
        });
        yield* alerts.emit({
          workspaceId,
          actorUserId: workspaceCaller._tag === "Member" ? workspaceCaller.userId : null,
          resource: { type: "Expense", id: saved.id },
          dedupeKey: `expense.created:${saved.id}`,
          params: {
            topic: "expense.created",
            version: 1,
            expenseId: saved.id,
            description: saved.note ?? saved.supplierDocumentNumber ?? null,
            currency: saved.currency,
            amount: formatExpenseAmount(saved),
            supplierName: saved.supplier?.name ?? null,
          },
        });
        return yield* viewOf(repo, workspaceId, saved);
      }),
    );
  },
  orUnavailable,
  dieOnUnique,
);

function formatExpenseAmount(saved: {
  readonly figures: {
    readonly totals: { readonly gross: { readonly amount: BigDecimal.BigDecimal } };
  } | null;
  readonly total: BigDecimal.BigDecimal | null;
}): string | null {
  if (saved.figures !== null) return BigDecimal.format(saved.figures.totals.gross.amount);
  return saved.total === null ? null : BigDecimal.format(saved.total);
}

const editExpense = Effect.fnUntraced(
  function* (
    { store, repo, rates, suppliers }: ExpenseServices,
    ...[caller, id, patch, expectedRevision]: Parameters<ExpensesImpl["edit"]>
  ) {
    const { caller: workspaceCaller, workspaceId } = yield* authorizeInWorkspace(
      caller,
      "expense.write",
    );
    yield* requireJson(patch);
    const fields = yield* decodeFields(patch);
    const existing = yield* getLive(repo, workspaceId, id);
    // The CNB fixing (read-only, may call out) is fetched before the lock, from an unlocked
    // read at the expected revision; the supplier is resolved inside the transaction because
    // `fromIco` may upsert a Contact, which must roll back with a failed edit (C1).
    const seen = yield* checkRevision(existing, expectedRevision);
    const withFields = yield* applyFields(suppliers, workspaceCaller, seen, {
      ...fields,
      supplier: undefined,
    });
    const fx = yield* prepareRate(rates, withFields, seen);
    return yield* store.transaction(
      Effect.gen(function* () {
        const locked = yield* lockLive(repo, workspaceId, id);
        // Same revision as `seen`, so `fx` was derived from the row now locked.
        const current = yield* checkRevision(locked, expectedRevision);
        const applied = yield* applyFields(suppliers, workspaceCaller, current, fields);
        const prepared = yield* finish({ ...applied, updatedAt: yield* nowIso }, fx);
        yield* preservePaymentTerms(current, prepared);
        const saved = yield* repo.update(prepared, current.revision);
        yield* appendAudit(workspaceCaller, {
          workspaceId,
          subject: subject(id),
          action: "expense.edit",
          revision: saved.revision,
          changes: auditChanges(current, saved),
        });
        return yield* viewOf(repo, workspaceId, saved);
      }),
    );
  },
  orUnavailable,
  dieOnUnique,
);

const removeExpense = Effect.fnUntraced(
  function* (
    { store, repo, alerts }: ExpenseServices,
    ...[caller, id, expectedRevision]: Parameters<ExpensesImpl["remove"]>
  ) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "expense.write");
    yield* store.transaction(
      Effect.gen(function* () {
        const locked = yield* lockLive(repo, workspaceId, id);
        const current = yield* checkRevision(locked, expectedRevision);
        if (current.payments > 0) {
          return yield* Conflict.make({ reason: "illegal_transition" });
        }
        const now = yield* nowIso;
        const saved = yield* repo.update(
          { ...current, removedAt: now, updatedAt: now },
          current.revision,
        );
        yield* appendAudit(caller, {
          workspaceId,
          subject: subject(id),
          action: "expense.remove",
          revision: saved.revision,
        });
        yield* alerts.emit({
          workspaceId,
          actorUserId: caller._tag === "Member" ? caller.userId : null,
          resource: { type: "Expense", id: saved.id },
          dedupeKey: `expense.deleted:${saved.id}`,
          params: {
            topic: "expense.deleted",
            version: 1,
            expenseId: saved.id,
            description: saved.note ?? saved.supplierDocumentNumber ?? null,
            currency: saved.currency,
            amount: formatExpenseAmount(saved),
          },
        });
      }),
    );
  },
  orUnavailable,
  dieOnUnique,
);

const attachFile = Effect.fnUntraced(
  function* <E = never>(
    { store, repo, blobs, maxBytes, types }: ExpenseServices,
    caller: Caller,
    id: ExpenseId,
    file: {
      readonly name: string;
      readonly contentType: string;
      readonly bytes: Stream.Stream<Uint8Array, E>;
    },
  ) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "expense.write");
    const contentType = EffectString.toLowerCase(
      EffectString.trim(EffectString.split(file.contentType, ";")[0] ?? ""),
    );
    const rejected = invalid("attachment.type_rejected", ["file", "contentType"]);
    if (!types.includes(contentType)) return yield* rejected;
    yield* getLive(repo, workspaceId, id);
    const attachmentId = yield* newId(AttachmentIdSchema.make);
    const key = attachmentKey(workspaceId, id, attachmentId);
    const discard = blobs.delete(key).pipe(Effect.ignore);
    // Streamed before the transaction and committed with the row; a blob whose row never
    // commits is deleted here when the rollback is certain, else collected by housekeeping
    // after 24 h (core-ports 4.7). The prefix is sniffed while streaming.
    const sniffed = sniffing(contentType, file.bytes, maxBytes);
    const put = yield* blobs
      .put(key, sniffed.stream, { contentType, maxBytes })
      .pipe(
        Effect.catchIf(Schema.is(BlobTooLarge), (e) =>
          Effect.fail(invalid("attachment.too_large", ["file"], { maxBytes: String(e.maxBytes) })),
        ),
      );
    if (!sniffed.verdict()) {
      yield* discard;
      return yield* rejected;
    }
    const result = yield* store
      .transaction(
        Effect.gen(function* () {
          const expense = yield* lockLive(repo, workspaceId, id);
          // The Expense row lock serializes attaches, so the hash index cannot race here.
          const existing = yield* repo.findAttachmentBySha(workspaceId, id, put.sha256);
          if (Option.isSome(existing)) {
            // Same content on this Expense: attach is idempotent by hash.
            yield* store.afterCommit(discard);
            return { row: existing.value, expenseRevision: expense.revision };
          }
          const now = yield* nowIso;
          const row = yield* repo.insertAttachment({
            id: attachmentId,
            workspaceId,
            revision: 1,
            expenseId: id,
            blobKey: key,
            name: EffectString.trim(file.name) === "" ? "attachment" : EffectString.trim(file.name),
            contentType,
            bytes: put.bytes,
            sha256: put.sha256,
            createdAt: now,
          });
          const saved = yield* repo.update({ ...expense, updatedAt: now }, expense.revision);
          yield* appendAudit(caller, {
            workspaceId,
            subject: subject(id),
            action: "expense.attach",
            revision: saved.revision,
            changes: [{ path: "attachments", before: null, after: row.id }],
          });
          return { row, expenseRevision: saved.revision };
        }),
      )
      .pipe(
        Effect.tapError((e) => {
          const rolledBack = surelyRolledBack(e);
          return discard.pipe(Effect.when(Effect.succeed(rolledBack)));
        }),
      );
    const { row, expenseRevision } = result;
    return encodeAttachment({
      id: row.id,
      expenseId: row.expenseId,
      name: row.name,
      contentType: row.contentType,
      bytes: row.bytes,
      sha256: row.sha256,
      createdAt: row.createdAt,
      expenseRevision,
    });
  },
  // The Expense row is locked in the transaction, so its update cannot race.
  Effect.catchTag("Conflict", (e) => Effect.die(e)),
  orUnavailable,
  dieOnUnique,
);

/** The attachment if it exists; one of another Expense is NotFound. */
const findAttachmentOf = (
  repo: ExpensesRepo["Service"],
  ws: WorkspaceId,
  id: ExpenseId,
  attachment: AttachmentId,
) =>
  Effect.filterOrFail(
    repo.findAttachment(ws, attachment),
    (found) => !(Option.isSome(found) && found.value.expenseId !== id),
    () => NotFound.make({ entity: "Attachment", id: attachment }),
  );

const detachFile = Effect.fnUntraced(
  function* (
    { store, repo, blobs }: ExpenseServices,
    ...[caller, id, attachment]: Parameters<ExpensesImpl["detach"]>
  ) {
    const { workspaceId } = yield* authorizeInWorkspace(caller, "expense.write");
    yield* store.transaction(
      Effect.gen(function* () {
        const expense = yield* lockLive(repo, workspaceId, id);
        const found = yield* findAttachmentOf(repo, workspaceId, id, attachment);
        // Idempotent by state (C6): an attachment already gone is detached; no audit.
        if (Option.isNone(found)) return;
        const row = found.value;
        yield* repo.removeAttachment(workspaceId, row.id, row.revision);
        const saved = yield* repo.update(
          { ...expense, updatedAt: yield* nowIso },
          expense.revision,
        );
        yield* appendAudit(caller, {
          workspaceId,
          subject: subject(id),
          action: "expense.detach",
          revision: saved.revision,
          changes: [{ path: "attachments", before: row.id, after: null }],
        });
        yield* store.afterCommit(blobs.delete(BlobKey.make(row.blobKey)).pipe(Effect.ignore));
      }),
    );
  },
  // The attachment row is locked under the Expense lock, so its delete cannot race.
  Effect.catchTag("Conflict", (e) => Effect.die(e)),
  orUnavailable,
  dieOnUnique,
);

const readAttachment = Effect.fnUntraced(function* (
  { repo, blobs }: ExpenseServices,
  ...[caller, id, attachment]: Parameters<ExpensesImpl["attachment"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "expense.attachment.read");
  yield* getLive(repo, workspaceId, id);
  const found = yield* findAttachmentOf(repo, workspaceId, id, attachment);
  if (Option.isNone(found)) {
    return yield* NotFound.make({ entity: "Attachment", id: attachment });
  }
  const row = found.value;
  const bytes = yield* blobs.get(BlobKey.make(row.blobKey)).pipe(
    // A row whose blob is gone is a storage fault, not a missing record.
    Effect.catchTag("BlobMissing", () =>
      Effect.fail(Unavailable.make({ dependency: "blob_storage" })),
    ),
  );
  return {
    filename: row.name,
    contentType: row.contentType,
    sha256: row.sha256,
    sizeBytes: row.bytes,
    bytes,
  } satisfies FileDownload;
}, orUnavailable);

const getExpense = Effect.fnUntraced(function* (
  { store, repo }: ExpenseServices,
  ...[caller, id]: Parameters<ExpensesImpl["get"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "expense.read");
  // One snapshot for the row and its attachments, so the view matches its revision.
  const { row, attachments } = yield* store.transaction(repo.detail(workspaceId, id));
  if (row.removedAt !== null) return yield* notFound(id);
  return encodeView(viewFields(row, attachments));
}, orUnavailable);

const decodePageBoundary = (cursor: ExpenseQuery["cursor"], filter: string) => {
  if (cursor === undefined) return Effect.undefined;
  const decoded = decodeCursor(cursor);
  if (decoded === null) return Effect.fail(invalid("request.malformed", ["cursor"]));
  if (decoded[0] !== filter) return Effect.fail(invalid("page.cursor_mismatch", ["cursor"]));
  return Effect.succeed(decoded[1]);
};

const listExpenses = Effect.fnUntraced(function* (
  { store, repo }: ExpenseServices,
  ...[caller, q]: Parameters<ExpensesImpl["list"]>
) {
  const { workspaceId } = yield* authorizeInWorkspace(caller, "expense.read");
  const limit = q.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return yield* invalid("request.malformed", ["limit"]);
  }
  const statusFilter = q.incomplete === true ? "incomplete" : "all";
  const filter =
    q.supplierContactId === undefined
      ? statusFilter
      : `${statusFilter}:supplier:${q.supplierContactId}`;
  const beforeId = yield* decodePageBoundary(q.cursor, filter);
  // Rows and attachment counts come from one snapshot (one repository read).
  const rows = yield* store.transaction(
    repo.page(workspaceId, {
      status: statusFilter === "incomplete" ? "incomplete" : undefined,
      supplierContactId: q.supplierContactId,
      beforeId,
      limit: limit + 1,
    }),
  );
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: EffectArray.map(items, (r) => encodeSummary(summaryFields(r.row, r.attachments))),
    nextCursor:
      rows.length > limit && last !== undefined
        ? yield* encodeCursor([filter, last.row.id]).pipe(Effect.orDie)
        : null,
  };
}, orUnavailable);

/** Expenses has no unique index a caller can break (the attachment hash is checked first). */
function dieOnUnique<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, Exclude<E, { readonly _tag: "UniqueViolation" }>, R>;
function dieOnUnique<A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> {
  return Effect.catchIf(
    effect,
    (error) => Predicate.hasProperty(error, "_tag") && error._tag === "UniqueViolation",
    Effect.die,
  );
}

/** `Expenses` with configurable attachment limits. */
export const makeExpensesLive = (options: ExpensesOptions = {}) =>
  Layer.effect(Expenses, makeExpenses(options));

/** `Expenses` with the default limits (20 MB; PDF, JPEG, PNG, HEIC). */
export const ExpensesLive = makeExpensesLive();
