/**
 * `ReportsSourceLive`: the real `ReportsSource` (modules/reports/source.ts) over the module
 * repositories (board #397/#477/#530/#557 documents, #580 payments, #404 expenses).
 *
 * - documents / openReceivables: `DocumentsRepo.reportable` / `.receivable`, each row through
 *   documents' `reportFigures` (full supply + advance deductions) and `outstandingOf` (credit
 *   aware, against the row's `corrected_by` Credit Notes). A Final Invoice is an Invoice with an
 *   `advance_of` link; a Credit Note's `correctsKind` is the kind of its `corrects` target.
 *   Advance deductions are the lines whose `deducts` target is a Payment Tax Document.
 * - payments: `PaymentsRepo.paidBetween` + payments' `reportPayment(row, fx)` with the TARGET's
 *   stored fixing (the document's `fx`, the Expense's `figures.fx`). A payment on a Proforma
 *   with a Final Invoice is already stored against the Final Invoice.
 * - expenses / incompleteExpenses: expenses' `ExpenseRecords` seam.
 * - taxRegimes: the Workspace row's regime history; an unknown Workspace has none (`[]`, like
 *   every other Workspace-scoped read here; Reports only asks after authorizing the Workspace).
 *
 * Read-only, inside the caller's transaction. A row a stored reference points to but the
 * repository cannot find (a payment's target, a Credit Note's `corrects` / `corrected_by`, a
 * deduction line's `deducts`; issued documents are never deleted) is a defect, not a failure.
 */

import type {
  ContactId,
  DashboardActivity,
  DocumentId,
  DocumentKind,
  ExpenseId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ContactsRepo } from "../modules/contacts/repo";
import { outstandingOf } from "../modules/documents/credit";
import { DeliveriesRepo } from "../modules/documents/deliveries/repo";
import type { DocumentRecord } from "../modules/documents/record";
import { DocumentsRepo, reportTaxPoint } from "../modules/documents/repo";
import { reportFigures } from "../modules/documents/reports";
import type { ExpenseRecord } from "../modules/expenses/records";
import { ExpenseRecords } from "../modules/expenses/records";
import { ExpensesRepo } from "../modules/expenses/repo";
import { type PaymentRecord, reportPayment } from "../modules/payments/record";
import { PaymentsRepo } from "../modules/payments/repo";
import type {
  ReportDocument,
  ReportExpense,
  ReportPayment,
  ReportsSourceShape,
  StoredFx,
} from "../modules/reports/source";
import { compareActivity, ReportsSource } from "../modules/reports/source";
import { ShareLinksRepo } from "../modules/sharelinks/repo";
import { TaxProfilesRepo } from "../modules/taxProfile/repo";
import { WorkspacesRepo } from "../modules/workspaces/repo";

type Reportable = DocumentRecord & { readonly status: "issued" | "cancelled" };

const isReportable = (row: DocumentRecord): row is Reportable => row.status !== "draft";

const storedFx = (
  fx: { readonly rate: BigDecimal.BigDecimal; readonly quantity: number } | null,
) => (fx === null ? null : ({ rate: fx.rate, quantity: fx.quantity } satisfies StoredFx));

const linked = (rows: ReadonlyArray<DocumentRecord>, relation: "corrected_by" | "corrects") =>
  EffectArray.flatMap(rows, (row) =>
    EffectArray.map(
      EffectArray.filter(row.links, (l) => l.relation === relation),
      (l) => l.id,
    ),
  );

/** The documents the rows' deduction lines deduct (PTDs, or a Proforma for uncovered cash). */
const deducted = (rows: ReadonlyArray<DocumentRecord>) =>
  EffectArray.flatMap(rows, (row) =>
    EffectArray.flatMap(row.lines, (l) => (l.deducts === null ? [] : [l.deducts])),
  );

const unique = <A>(values: ReadonlyArray<A>): ReadonlyArray<A> => [...new Set(values)];

/** A document a stored reference points to (issued documents are never deleted). */
const relatedDocument = (
  related: ReadonlyMap<DocumentId, DocumentRecord>,
  row: DocumentRecord,
  id: DocumentId,
  reference: string,
): Effect.Effect<DocumentRecord> => {
  const found = related.get(id);
  return found === undefined
    ? Effect.die(new Error(`document ${row.id}: ${reference} target ${id} not found`))
    : Effect.succeed(found);
};

const correctedRef = (corrected: DocumentRecord | null): ReportDocument["corrects"] =>
  corrected === null ? null : { id: corrected.id, number: corrected.number };

const toReportDocument = (
  row: Reportable,
  related: ReadonlyMap<DocumentId, DocumentRecord>,
): Effect.Effect<ReportDocument> =>
  Effect.gen(function* () {
    const creditNotes = yield* Effect.forEach(
      EffectArray.filter(row.links, (l) => l.relation === "corrected_by"),
      (l) => relatedDocument(related, row, l.id, "corrected_by"),
      { concurrency: 1 },
    );
    const corrects = Option.getOrUndefined(
      EffectArray.findFirst(row.links, (l) => l.relation === "corrects"),
    );
    const corrected =
      row.kind === "credit_note" && corrects !== undefined
        ? yield* relatedDocument(related, row, corrects.id, "corrects")
        : null;
    const correctsKind: DocumentKind | null = corrected?.kind ?? null;
    const ptds = new Set<DocumentId>();
    for (const target of unique(deducted([row]))) {
      const doc = yield* relatedDocument(related, row, target, "deducts");
      if (doc.kind === "payment_tax_document") ptds.add(target);
    }
    const { totals, advanceDeductions } = reportFigures(row, (target) => ptds.has(target));
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      kind: row.kind,
      finalInvoice:
        row.kind === "invoice" && EffectArray.some(row.links, (l) => l.relation === "advance_of"),
      correctsKind,
      status: row.status,
      number: row.number,
      contact: { id: row.contactId, name: row.contact.name },
      counterparty: {
        dic: row.contact.dic,
        ico: row.contact.ico,
        country: row.contact.address.country,
      },
      corrects: correctedRef(corrected),
      currency: row.currency,
      issuedOn: row.issuedOn,
      taxPoint: reportTaxPoint(row),
      dueOn: row.dueOn,
      totals,
      fx: storedFx(row.fx),
      advanceDeductions,
      settlement: row.settlement,
      outstanding: outstandingOf(row, creditNotes),
    };
  });

const toReportExpense = (
  workspaceId: WorkspaceId,
  e: ExpenseRecord,
  countries: ReadonlyMap<ContactId, string>,
): ReportExpense => ({
  id: e.id,
  workspaceId,
  supplierDocumentNumber: e.supplierDocumentNumber,
  supplier:
    e.supplier === null
      ? null
      : {
          contactId: e.supplier.contactId,
          name: e.supplier.name,
          dic: e.supplier.dic,
          country:
            e.supplier.country ??
            (e.supplier.contactId === null ? null : (countries.get(e.supplier.contactId) ?? null)),
        },
  category: e.category,
  tags: e.tags,
  issuedOn: e.issuedOn,
  taxPoint: e.taxPoint,
  currency: e.currency,
  totals: e.totals,
  selfAssessed: e.selfAssessed,
  fx: storedFx(e.fx),
  deductiblePercent: e.deductiblePercent,
});

/** `ReportsSource` on the documents, payments, expenses and workspaces repositories. */
const expenseFxById = Effect.fnUntraced(function* (
  expenses: Context.Service.Shape<typeof ExpensesRepo>,
  workspaceId: WorkspaceId,
  ids: ReadonlyArray<ExpenseId>,
) {
  const byId = new Map<ExpenseId, StoredFx | null>();
  for (const id of ids) {
    const expense = yield* expenses
      .get(workspaceId, id)
      .pipe(Effect.catchTag("NotFound", Effect.die));
    byId.set(id, storedFx(expense.figures?.fx ?? null));
  }
  return byId;
});

const paymentWithFx = (
  workspaceId: WorkspaceId,
  row: PaymentRecord,
  documents: ReadonlyMap<DocumentId, StoredFx | null>,
  expenses: ReadonlyMap<ExpenseId, StoredFx | null>,
) => {
  const fx =
    row.documentId !== null
      ? documents.get(row.documentId)
      : row.expenseId !== null
        ? expenses.get(row.expenseId)
        : undefined;
  if (fx === undefined) return Effect.die(new Error(`payment ${row.id}: target not found`));
  return Effect.succeed<ReportPayment>({ ...reportPayment(row, fx), workspaceId });
};

const makePayments = (
  payments: Context.Service.Shape<typeof PaymentsRepo>,
  documents: Context.Service.Shape<typeof DocumentsRepo>,
  expenses: Context.Service.Shape<typeof ExpensesRepo>,
): ReportsSourceShape["payments"] =>
  Effect.fn("payments")(function* (workspaceId, range) {
    const rows = yield* payments.paidBetween(workspaceId, range);
    const documentIds = unique(
      EffectArray.flatMap(rows, (p) => (p.documentId === null ? [] : [p.documentId])),
    );
    const expenseIds = unique(
      EffectArray.flatMap(rows, (p) => (p.expenseId === null ? [] : [p.expenseId])),
    );
    const found = yield* documents.getMany(workspaceId, documentIds);
    const documentFx = new Map(EffectArray.map(found, (d) => [d.id, storedFx(d.fx)] as const));
    const expenseFx = yield* expenseFxById(expenses, workspaceId, expenseIds);
    return yield* Effect.forEach(
      rows,
      (row) => paymentWithFx(workspaceId, row, documentFx, expenseFx),
      { concurrency: 1 },
    );
  });

/** The rows' Credit Notes, corrected originals and deducted documents, by id (one read). */
const relatedOf = (
  documentsRepo: Context.Service.Shape<typeof DocumentsRepo>,
  workspaceId: WorkspaceId,
  rows: ReadonlyArray<DocumentRecord>,
) =>
  Effect.map(
    documentsRepo.getMany(
      workspaceId,
      unique([...linked(rows, "corrected_by"), ...linked(rows, "corrects"), ...deducted(rows)]),
    ),
    (found) => new Map(EffectArray.map(found, (d) => [d.id, d] as const)),
  );

const toReportDocuments = (
  documentsRepo: Context.Service.Shape<typeof DocumentsRepo>,
  workspaceId: WorkspaceId,
  rows: ReadonlyArray<DocumentRecord>,
) => {
  const reportable = EffectArray.filter(rows, isReportable);
  return Effect.flatMap(relatedOf(documentsRepo, workspaceId, reportable), (related) =>
    Effect.forEach(reportable, (row) => toReportDocument(row, related), { concurrency: 1 }),
  );
};

type ActivityEvent = Omit<DashboardActivity, "document"> & { readonly documentId: DocumentId };

const documentActivity = (
  kind: DashboardActivity["kind"],
  id: string,
  at: string,
  documentId: DocumentId,
): ActivityEvent => ({ kind, id, at, documentId });

const makeRecentActivity = (
  documents: Context.Service.Shape<typeof DocumentsRepo>,
  deliveries: Context.Service.Shape<typeof DeliveriesRepo>,
  shareLinks: Context.Service.Shape<typeof ShareLinksRepo>,
  payments: Context.Service.Shape<typeof PaymentsRepo>,
): ReportsSourceShape["recentActivity"] =>
  Effect.fn("ReportsSource.recentActivity")(function* (workspaceId, kinds, through, limit) {
    const sent = yield* readActivityKind(kinds.has("sent"), () =>
      deliveries.latestDocumentActivity(workspaceId, through, limit),
    );
    const viewed = yield* readActivityKind(kinds.has("viewed"), () =>
      shareLinks.latestDocumentActivity(workspaceId, through, limit),
    );
    const paid = yield* readActivityKind(kinds.has("paid"), () =>
      payments.latestDocumentActivity(workspaceId, through, limit),
    );
    const events = [
      ...EffectArray.map(sent, (row) =>
        documentActivity("sent", row.id, row.updatedAt, row.documentId),
      ),
      ...EffectArray.map(viewed, (row) =>
        documentActivity("viewed", row.id, row.at, row.documentId),
      ),
      ...EffectArray.flatMap(paid, (row) =>
        row.documentId === null
          ? []
          : [documentActivity("paid", row.id, row.createdAt, row.documentId)],
      ),
    ]
      .sort(compareActivity)
      .slice(0, limit);
    if (events.length === 0) return [];

    const rows = yield* documents.getMany(
      workspaceId,
      unique(EffectArray.map(events, (e) => e.documentId)),
    );
    const byId = new Map(EffectArray.map(rows, (row) => [row.id, row] as const));
    return yield* Effect.forEach(
      events,
      ({ documentId, ...event }) => {
        const row = byId.get(documentId);
        if (row === undefined) {
          return Effect.die(
            new Error(`dashboard activity ${event.id}: document ${documentId} not found`),
          );
        }
        return Effect.succeed({
          ...event,
          document: {
            id: row.id,
            kind: row.kind,
            number: row.number,
            contact: { id: row.contactId, name: row.contact.name },
          },
        });
      },
      { concurrency: 1 },
    );
  });

const readActivityKind = <A, E>(
  allowed: boolean,
  read: () => Effect.Effect<ReadonlyArray<A>, E>,
): Effect.Effect<ReadonlyArray<A>, E> => (allowed ? read() : Effect.succeed([]));

export const ReportsSourceLive: Layer.Layer<
  ReportsSource,
  never,
  | DocumentsRepo
  | PaymentsRepo
  | ExpensesRepo
  | ExpenseRecords
  | WorkspacesRepo
  | DeliveriesRepo
  | ShareLinksRepo
  | ContactsRepo
  | TaxProfilesRepo
> = Layer.effect(
  ReportsSource,
  Effect.gen(function* () {
    const documentsRepo = yield* DocumentsRepo;
    const paymentsRepo = yield* PaymentsRepo;
    const deliveriesRepo = yield* DeliveriesRepo;
    const shareLinksRepo = yield* ShareLinksRepo;
    const expensesRepo = yield* ExpensesRepo;
    const expenseRecords = yield* ExpenseRecords;
    const workspacesRepo = yield* WorkspacesRepo;
    const contactsRepo = yield* ContactsRepo;
    const taxProfilesRepo = yield* TaxProfilesRepo;

    const documents: ReportsSourceShape["documents"] = (workspaceId, range) =>
      Effect.flatMap(
        documentsRepo.reportable(workspaceId, {
          field: range.field,
          from: range.from,
          to: range.to,
          ids: range.ids,
        }),
        (rows) => toReportDocuments(documentsRepo, workspaceId, rows),
      );

    const openReceivables: ReportsSourceShape["openReceivables"] = (workspaceId) =>
      documentsRepo.receivable(workspaceId).pipe(
        Effect.flatMap((rows) => toReportDocuments(documentsRepo, workspaceId, rows)),
        Effect.map((docs) => EffectArray.filter(docs, (d) => BigDecimal.isPositive(d.outstanding))),
      );

    const taxRegimes: ReportsSourceShape["taxRegimes"] = (workspaceId) =>
      workspacesRepo.getWorkspace(workspaceId).pipe(
        Effect.map((row) =>
          EffectArray.map(row.taxRegimes, ({ effectiveFrom, regime }) => ({
            effectiveFrom,
            regime,
          })),
        ),
        Effect.catchTag("NotFound", () => Effect.succeed([])),
      );

    return ReportsSource.of({
      recentActivity: makeRecentActivity(
        documentsRepo,
        deliveriesRepo,
        shareLinksRepo,
        paymentsRepo,
      ),
      documents,
      openReceivables,
      payments: makePayments(paymentsRepo, documentsRepo, expensesRepo),
      expenses: makeExpenses(expenseRecords, contactsRepo),
      incompleteExpenses: Effect.fn("ReportsSource.incompleteExpenses")((workspaceId) =>
        expenseRecords.incompleteCount(workspaceId),
      ),
      taxRegimes,
      taxpayer: makeTaxpayer(workspacesRepo),
      taxProfile: Effect.fn("ReportsSource.taxProfile")((workspaceId) =>
        Effect.map(taxProfilesRepo.get(workspaceId), (row) => row?.profile ?? null),
      ),
    });
  }),
);

const makeTaxpayer =
  (workspacesRepo: Context.Service.Shape<typeof WorkspacesRepo>): ReportsSourceShape["taxpayer"] =>
  (workspaceId) =>
    workspacesRepo.getWorkspace(workspaceId).pipe(
      Effect.map(({ issuingEntity: e }) => ({
        name: e.name,
        legalForm: e.legalForm,
        ico: e.ico,
        dic: e.dic,
        street: e.address.street,
        city: e.address.city,
        postalCode: e.address.postalCode,
        country: e.address.country,
        email: e.email,
        phone: e.phone,
      })),
      Effect.catchTag("NotFound", () => Effect.succeed(null)),
    );

/** Each saved supplier Contact's country, read once per Contact; a missing Contact has none. */
const supplierCountries = Effect.fnUntraced(function* (
  contacts: Context.Service.Shape<typeof ContactsRepo>,
  workspaceId: WorkspaceId,
  rows: ReadonlyArray<ExpenseRecord>,
) {
  const countries = new Map<ContactId, string>();
  const ids = new Set(
    EffectArray.flatMap(rows, (e) => {
      const id = e.supplier?.contactId ?? null;
      return id === null ? [] : [id];
    }),
  );
  for (const id of ids) {
    const contact = yield* contacts
      .get(workspaceId, id)
      .pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)));
    if (contact !== null) countries.set(id, contact.address.country);
  }
  return countries;
});

const makeExpenses = (
  expenseRecords: Context.Service.Shape<typeof ExpenseRecords>,
  contactsRepo: Context.Service.Shape<typeof ContactsRepo>,
): ReportsSourceShape["expenses"] =>
  Effect.fn("ReportsSource.expenses")(function* (workspaceId, range) {
    const rows = yield* expenseRecords.complete(workspaceId, {
      field: range.field,
      from: range.from,
      to: range.to,
      ids: range.ids,
    });
    const countries = yield* supplierCountries(contactsRepo, workspaceId, rows);
    return EffectArray.map(rows, (e) => toReportExpense(workspaceId, e, countries));
  });
