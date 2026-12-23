import { TestCaller } from "../helpers/callerContext";
/**
 * `ReportsSourceLive` over the real module layers on in-memory ports: documents, payments and
 * expenses built through their services (an Expense payment row through `PaymentsRepo`).
 */

import { describe, expect, test } from "bun:test";
import type { DocumentView, ExpenseView } from "@kvitbit/domain/contract";
import {
  ContactId,
  Contacts,
  CurrencyCode,
  DeliveryId,
  DocumentId,
  Documents,
  ExpenseId,
  Expenses,
  IsoDate,
  IssuingEntityPatch,
  MoneyMath,
  PaymentId,
  Payments,
  Reports,
  ShareViewId,
  VisitorHash,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { ReportsSourceLive } from "../../src/compose/reportsSource";
import { ContactsRepo, ContactsRepoMemory } from "../../src/modules/contacts/repo";
import { DocumentPayments, DocumentsRepo } from "../../src/modules/documents";
import { DeliveriesRepo, DeliveriesRepoMemory } from "../../src/modules/documents/deliveries/repo";
import type { DocumentRecord } from "../../src/modules/documents/record";
import { ExpenseRecordsLive, ExpensesRepo } from "../../src/modules/expenses";
import { NumberingSeries } from "../../src/modules/numbering";
import { PaymentsRepo } from "../../src/modules/payments";
import { ReportCompute } from "../../src/modules/reports";
import type { DateRange, StoredFx } from "../../src/modules/reports/source";
import { ReportsSource } from "../../src/modules/reports/source";
import { ShareLinkId } from "../../src/modules/sharelinks/record";
import { ShareLinksRepo, ShareLinksRepoMemory } from "../../src/modules/sharelinks/repo";
import { TaxProfilesRepoMemory } from "../../src/modules/taxProfile/repo";
import { WorkspacesRepo, WorkspacesRepoMemory } from "../../src/modules/workspaces/repo";
import { CoreStore, StoreUnavailable } from "../../src/store/CoreStore";
import {
  DocumentFixtures,
  DocumentsRepoMemory,
  ExpensesRepoMemory,
  ExpensesTestLayer,
  FakeSupplierDirectory,
  InMemoryPortsLive,
  PaymentsRepoMemory,
  PaymentsTestLayer,
  WorkspacesTestLayer,
} from "../../src/testing";
import { account, member, runCore, runTest, TEST_NOW, WORKSPACE_A, WORKSPACE_B } from "../helpers";
import {
  as,
  B_BUYER,
  CZ_BUYER,
  dec,
  EUR,
  fixing,
  invoiceInput,
  issuer,
  seed,
  str,
} from "../modules/documents/fixtures";
import {
  czkInput,
  EUR_FIXING,
  fields,
  record,
  SUPPLIER_CONTACT,
} from "../modules/expenses/fixtures";
import { accountOf, OWNER, USERS } from "../modules/workspaces/harness";

const NOV: DateRange = { from: IsoDate.make("2026-11-01"), to: IsoDate.make("2026-11-30") };
const OCT_31: DateRange = { from: IsoDate.make("2026-10-31"), to: IsoDate.make("2026-10-31") };
const OUT_PAYMENT = PaymentId.make("01900000-0000-7000-8000-00000000f001");
const ownerB = member("owner", { workspaceId: WORKSPACE_B });

const series = Effect.flatMap(CoreStore, (store) =>
  store.transaction(
    Effect.flatMap(NumberingSeries, (n) =>
      Effect.andThen(
        n.ensureDefaults(WORKSPACE_A, [
          "invoice",
          "proforma",
          "credit_note",
          "payment_tax_document",
        ]),
        n.ensureDefaults(WORKSPACE_B, ["invoice", "proforma", "credit_note"]),
      ),
    ),
  ),
).pipe(Effect.orDie);

/** Workspace B's issuer numbers from its default series too. */
const issuerB = Effect.flatMap(DocumentFixtures, (f) =>
  f.putIssuer(issuer(WORKSPACE_B, "non_vat_payer", { seriesByKind: {} })),
);

const suppliers = Effect.flatMap(FakeSupplierDirectory, (dir) =>
  Ref.set(dir.contacts, [
    {
      workspaceId: WORKSPACE_A,
      contactId: SUPPLIER_CONTACT,
      name: "Dodavatel s.r.o.",
      ico: "27074358",
      dic: "CZ27074358",
      country: "SK",
    },
  ]),
);

const layer = ReportsSourceLive.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      PaymentsTestLayer,
      ExpensesTestLayer,
      WorkspacesRepoMemory,
      DeliveriesRepoMemory,
      ShareLinksRepoMemory,
      ContactsRepoMemory,
      TaxProfilesRepoMemory,
    ),
  ),
);

/** Workspace A (vat_payer) and B seeded with Contacts, series and one supplier, as A's owner. */
const run = <A, E>(
  body: Effect.Effect<
    A,
    E,
    Layer.Success<typeof layer> | Layer.Success<ReturnType<typeof InMemoryPortsLive>> | TestCaller
  >,
) =>
  runTest(
    member("owner"),
    seed("vat_payer", { seriesByKind: {} }).pipe(
      Effect.andThen(issuerB),
      Effect.andThen(Effect.andThen(series, suppliers)),
      Effect.andThen(body),
      Effect.provide(layer),
    ),
    { fixings: [fixing("2026-11-23", "25.000"), EUR_FIXING] },
  );

const ok = <A, E>(exit: Exit.Exit<A, E>): A => {
  if (exit._tag === "Failure")
    throw new Error("Expected reports source to succeed", { cause: exit.cause });
  return exit.value;
};

/** Runs a ReportsSource read inside a CoreStore transaction, as callers do. */
const read = <A, E, R>(f: (s: ReportsSource["Service"]) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const store = yield* CoreStore;
    const source = yield* ReportsSource;
    return yield* store.transaction(f(source));
  });

/** A stored fixing's rate as a string; null without one. */
const rateOf = (fx: StoredFx | null | undefined) =>
  fx === null || fx === undefined ? null : str(fx.rate);

const id = (v: DocumentView) => DocumentId.make(v.id);
const issue = (extra: Parameters<typeof invoiceInput>[0] = {}) =>
  Effect.flatMap(Documents, (d) =>
    Effect.flatMap(TestCaller, (caller) => d.issue(caller, { input: invoiceInput(extra) })),
  );
const pay = (document: DocumentId, amount: string, currency = CurrencyCode.make("CZK")) =>
  Effect.flatMap(Payments, (p) =>
    Effect.flatMap(TestCaller, (caller) =>
      p.record(caller, { target: { document }, amount: MoneyMath.make(dec(amount), currency) }),
    ),
  );
const recordExpense = (input: Parameters<typeof record>[0]) =>
  Effect.map(record(input), (v: ExpenseView) => ExpenseId.make(fields(v).id));

const MISSING = DocumentId.make("01900000-0000-7000-8000-00000000dead");

const grossOf = (buckets: ReadonlyArray<{ readonly gross: BigDecimal.BigDecimal }>) =>
  str(
    EffectArray.reduce(buckets, BigDecimal.fromBigInt(0n), (sum, b) =>
      BigDecimal.sum(sum, b.gross),
    ),
  );

/** A Proforma paid 1000 with a PTD plus 400 recorded without one (user-flows 3.8: unticked). */
const finalInvoiceWithUncoveredCash = Effect.gen(function* () {
  const d = yield* Documents;
  const store = yield* CoreStore;
  const seam = yield* DocumentPayments;
  const caller = yield* TestCaller;
  const proforma = yield* issue({ kind: "proforma" });
  yield* pay(id(proforma), "1000");
  yield* store.transaction(
    Effect.andThen(seam.lock(WORKSPACE_A, id(proforma)), () =>
      seam.settle(
        caller,
        WORKSPACE_A,
        id(proforma),
        { amount: dec("1400"), payments: 2 },
        { action: "payment.record" },
      ),
    ),
  );
  const fi = yield* d.issueFinalInvoice(caller, id(proforma));
  const cn = yield* d.correct(caller, id(fi), { reason: "storno", lines: "full" });
  return { fi: id(fi), cn: id(cn) };
});

/** Rewrites a stored document inside a transaction (simulating a dangling reference). */
const corrupt = (target: DocumentId, edit: (row: DocumentRecord) => DocumentRecord) =>
  Effect.flatMap(CoreStore, (store) =>
    store.transaction(
      Effect.flatMap(DocumentsRepo, (repo) =>
        Effect.flatMap(repo.get(WORKSPACE_A, target), (row) =>
          repo.update(edit(row), row.revision),
        ),
      ),
    ),
  ).pipe(Effect.orDie);

const insertExpensePayment = (store: CoreStore["Service"], expense: ExpenseId) =>
  store.transaction(
    Effect.flatMap(PaymentsRepo, (repo) =>
      repo.insert({
        id: OUT_PAYMENT,
        workspaceId: WORKSPACE_A,
        revision: 1,
        documentId: null,
        expenseId: expense,
        amount: dec("121"),
        currency: EUR,
        paidOn: IsoDate.make("2026-11-23"),
        method: "bank_transfer",
        note: null,
        taxDocumentId: null,
        bankMovementId: null,
        removedAt: null,
        createdAt: "2026-11-23T09:00:00.000Z",
        updatedAt: "2026-11-23T09:00:00.000Z",
      }),
    ),
  );

const outage = StoreUnavailable.make({});
const unavailable = () => Effect.fail(outage);

describe("ReportsSourceLive repository failures", () => {
  test("document repository outages abort report and activity reads", async () => {
    const result = ok(
      await run(
        Effect.gen(function* () {
          const store = yield* CoreStore;
          const documents = yield* Documents;
          const caller = yield* TestCaller;
          const original = yield* issue();
          yield* documents.correct(caller, id(original), { reason: "sleva", lines: "full" });
          const open = yield* issue();
          yield* pay(id(open), "10");
          const repo = yield* DocumentsRepo;
          const reports = yield* ReportsSource.pipe(
            Effect.provide(Layer.fresh(ReportsSourceLive)),
            Effect.provideService(DocumentsRepo, {
              ...repo,
              getMany: unavailable,
              receivable: unavailable,
            }),
          );
          return {
            documents: yield* reports
              .documents(WORKSPACE_A, { ...NOV, field: "issuedOn" })
              .pipe(store.transaction, Effect.flip),
            receivables: yield* reports
              .openReceivables(WORKSPACE_A)
              .pipe(store.transaction, Effect.flip),
            activity: yield* reports
              .recentActivity(WORKSPACE_A, new Set(["paid"]), "2026-11-23T23:59:59.000Z", 5)
              .pipe(store.transaction, Effect.flip),
          };
        }),
      ),
    );
    expect(result).toEqual({ documents: outage, receivables: outage, activity: outage });
  });

  test("an unavailable workspace cannot look like missing tax details", async () => {
    const result = ok(
      await run(
        Effect.gen(function* () {
          const store = yield* CoreStore;
          const repo = yield* WorkspacesRepo;
          const reports = yield* ReportsSource.pipe(
            Effect.provide(Layer.fresh(ReportsSourceLive)),
            Effect.provideService(WorkspacesRepo, { ...repo, getWorkspace: unavailable }),
          );
          return {
            regimes: yield* reports.taxRegimes(WORKSPACE_A).pipe(store.transaction, Effect.flip),
            taxpayer: yield* reports.taxpayer(WORKSPACE_A).pipe(store.transaction, Effect.flip),
          };
        }),
      ),
    );
    expect(result).toEqual({ regimes: outage, taxpayer: outage });
  });

  test("a manual supplier's country reaches tax reports without a Contact", async () => {
    const rows = ok(
      await run(
        Effect.gen(function* () {
          yield* recordExpense({
            ...czkInput,
            supplier: { manual: { name: "Hosting", country: "US" } },
          });
          return yield* read((source) =>
            source.expenses(WORKSPACE_A, { ...NOV, field: "taxPoint" }),
          );
        }),
      ),
    );
    expect(rows[0]?.supplier).toMatchObject({ contactId: null, country: "US" });
  });

  test("expense and payment reports propagate repository failures without live Contact lookups", async () => {
    const result = ok(
      await run(
        Effect.gen(function* () {
          const store = yield* CoreStore;
          const expense = yield* recordExpense({
            ...czkInput,
            currency: EUR,
            taxableSupplyOn: IsoDate.make("2026-11-22"),
          });
          yield* insertExpensePayment(store, expense);
          const contacts = yield* ContactsRepo;
          const expenses = yield* ExpensesRepo;
          // ReportsSourceLive must read the snapshotted supplier.country without calling ContactsRepo.
          const reportsWithDownContacts = yield* ReportsSource.pipe(
            Effect.provide(Layer.fresh(ReportsSourceLive)),
            Effect.provideService(ContactsRepo, { ...contacts, get: unavailable }),
          );
          const expensesStillRead = yield* reportsWithDownContacts
            .expenses(WORKSPACE_A, { ...NOV, field: "taxPoint" })
            .pipe(store.transaction);
          const reportsWithDownExpenses = yield* ReportsSource.pipe(
            Effect.provide(Layer.fresh(ReportsSourceLive)),
            Effect.provideService(ExpensesRepo, { ...expenses, get: unavailable }),
          );
          return {
            snapshottedCountry: expensesStillRead[0]?.supplier?.country ?? null,
            payments: yield* reportsWithDownExpenses
              .payments(WORKSPACE_A, NOV)
              .pipe(store.transaction, Effect.flip),
          };
        }),
      ),
    );
    expect(result).toEqual({ snapshottedCountry: "SK", payments: outage });
  });
});

test("payments on one document share a single lookup and keep both payment rows", async () => {
  const result = ok(
    await run(
      Effect.gen(function* () {
        const store = yield* CoreStore;
        const invoice = yield* issue();
        const target = id(invoice);
        yield* pay(target, "10");
        yield* pay(target, "20");
        const repo = yield* DocumentsRepo;
        const requested: Array<ReadonlyArray<DocumentId>> = [];
        const reports = yield* ReportsSource.pipe(
          Effect.provide(Layer.fresh(ReportsSourceLive)),
          Effect.provideService(DocumentsRepo, {
            ...repo,
            getMany: (workspaceId, ids) => {
              requested.push(ids);
              return repo.getMany(workspaceId, ids);
            },
          }),
        );
        const payments = yield* store.transaction(reports.payments(WORKSPACE_A, NOV));
        return { requested, target, payments };
      }),
    ),
  );
  expect(result.requested).toEqual([[result.target]]);
  expect(result.payments).toHaveLength(2);
});

describe("ReportsSourceLive", () => {
  test("combines sent, viewed, and paid events in timestamp and ID order", async () => {
    const through = "2026-11-23T09:00:00.000Z";
    const seen = ShareViewId.make("01900000-0000-7000-8000-00000000ff02");
    const link = ShareLinkId.make("01900000-0000-7000-8000-00000000ff03");
    const deliveryId = DeliveryId.make("01900000-0000-7000-8000-00000000ff04");
    const exit = await run(
      Effect.gen(function* () {
        const invoice = yield* issue();
        const caller = yield* TestCaller;
        const doc = id(invoice);
        yield* pay(doc, "10");
        const removed = yield* pay(doc, "10");
        const payments = yield* Payments;
        const removedView = removed.payment;
        yield* payments.remove(caller, removedView.id, "duplicate");

        const deliveries = yield* DeliveriesRepo;
        const shares = yield* ShareLinksRepo;
        const store = yield* CoreStore;
        yield* store.transaction(
          Effect.gen(function* () {
            const sent = yield* deliveries.insert({
              id: deliveryId,
              workspaceId: WORKSPACE_A,
              revision: 1,
              documentId: doc,
              sequence: 1,
              documentRevision: 1,
              purpose: "document",
              status: "sent",
              to: ["buyer@example.test"],
              replyTo: null,
              language: "cs",
              subject: "Invoice",
              view: invoice,
              attachment: {
                filename: "invoice.pdf",
                contentType: "application/pdf",
                template: "classic",
              },
              contactId: CZ_BUYER,
              arms: false,
              dueOn: IsoDate.make("2026-11-23"),
              reminder: null,
              attempts: 1,
              lastOutcome: null,
              failure: null,
              provider: null,
              providerMessageId: null,
              createdAt: "2026-11-22T09:00:00.000Z",
              updatedAt: through,
            });
            yield* deliveries.insert({
              ...sent,
              id: DeliveryId.make("01900000-0000-7000-8000-00000000ff05"),
              sequence: 2,
              purpose: "reminder",
            });

            yield* shares.insert({
              id: link,
              workspaceId: WORKSPACE_A,
              documentId: doc,
              tokenHash: "activity-share",
              keyVersion: 1,
              createdBy: null,
              viewedAt: null,
              revokedAt: null,
              createdAt: through,
            });
            for (const [eventId, kind, at] of [
              [seen, "view", "2026-11-23T08:59:00.000Z"],
              [ShareViewId.make("01900000-0000-7000-8000-00000000ff01"), "download", through],
              [
                ShareViewId.make("01900000-0000-7000-8000-00000000ff03"),
                "view",
                "2026-11-23T09:01:00.000Z",
              ],
            ] as const) {
              yield* shares.recordEvent({
                id: eventId,
                workspaceId: WORKSPACE_A,
                shareLinkId: link,
                kind,
                device: "desktop",
                visitorHash: VisitorHash.make("activity-visitor"),
                at,
              });
            }
          }),
        );
        const kinds = new Set(["sent", "viewed", "paid"] as const);
        return {
          all: yield* read((s) => s.recentActivity(WORKSPACE_A, kinds, through, 5)),
          limited: yield* read((s) => s.recentActivity(WORKSPACE_A, kinds, through, 2)),
          other: yield* read((s) => s.recentActivity(WORKSPACE_B, kinds, through, 5)),
          viewed: yield* read((s) =>
            s.recentActivity(WORKSPACE_A, new Set(["viewed"]), through, 1),
          ),
          doc,
        };
      }),
    );
    if (Exit.isFailure(exit)) throw new Error(Cause.pretty(exit.cause));
    const result = exit.value;
    const { all, limited, other, doc } = result;
    expect(EffectArray.map(all, (event) => event.kind).sort()).toEqual(["paid", "sent", "viewed"]);
    expect(EffectArray.map(all, (event) => event.document.id)).toEqual([doc, doc, doc]);
    expect(
      Option.getOrUndefined(EffectArray.findFirst(all, (event) => event.kind === "sent"))?.id,
    ).toBe(deliveryId);
    expect(all[2]?.id).toBe(seen);
    expect(result.viewed).toEqual(all.slice(2));
    expect(EffectArray.map(all.slice(0, 2), (event) => event.id)).toEqual(
      EffectArray.map(all.slice(0, 2), (event) => event.id)
        .sort()
        .reverse(),
    );
    expect(limited).toEqual(all.slice(0, 2));
    expect(other).toEqual([]);
  });

  test("documents, receivables, payments and expenses from the module repositories", async () => {
    const r = ok(
      await run(
        Effect.gen(function* () {
          const testCaller = yield* TestCaller;
          const d = yield* Documents;
          const draft = yield* d.createDraft(testCaller, invoiceInput());
          const inv = yield* issue();
          yield* pay(id(inv), "1000");
          const early = yield* issue({
            issuedOn: IsoDate.make("2026-11-02"),
            taxableSupplyOn: IsoDate.make("2026-10-31"),
          });
          const credited = yield* issue();
          const cn = yield* d.correct(testCaller, id(credited), { reason: "sleva", lines: "full" });
          // Storno of a non-tax document: the Proforma itself becomes cancelled (D6).
          const cancelled = yield* issue({ kind: "proforma" });
          yield* d.cancel(testCaller, id(cancelled), { reason: "chyba" });
          const proforma = yield* issue({ kind: "proforma" });
          yield* pay(id(proforma), "2980");
          const fi = yield* d.issueFinalInvoice(testCaller, id(proforma));
          // After the Final Invoice, a Proforma payment is stored against it (D8).
          const late = yield* pay(id(proforma), "10");
          const eur = yield* issue({
            currency: EUR,
            lines: [{ description: "Služba", unitPrice: dec("100") }],
          });
          yield* pay(id(eur), "10", EUR);
          const other = yield* as(
            ownerB,
            issue({ contact: B_BUYER, lines: [{ description: "Služby", unitPrice: dec("100") }] }),
          );

          const expense = yield* recordExpense({
            ...czkInput,
            currency: EUR,
            taxableSupplyOn: IsoDate.make("2026-11-22"),
          });
          yield* recordExpense({ status: "incomplete" });
          const store = yield* CoreStore;
          yield* insertExpensePayment(store, expense);

          return {
            ids: { draft, inv, early, credited, cn, cancelled, proforma, fi, eur, other, expense },
            late,
            byIssued: yield* read((s) => s.documents(WORKSPACE_A, { ...NOV, field: "issuedOn" })),
            byTaxNov: yield* read((s) => s.documents(WORKSPACE_A, { ...NOV, field: "taxPoint" })),
            byTaxOct: yield* read((s) =>
              s.documents(WORKSPACE_A, { ...OCT_31, field: "taxPoint" }),
            ),
            byIssuedOct: yield* read((s) =>
              s.documents(WORKSPACE_A, { ...OCT_31, field: "issuedOn" }),
            ),
            ofB: yield* read((s) => s.documents(WORKSPACE_B, { ...NOV, field: "issuedOn" })),
            open: yield* read((s) => s.openReceivables(WORKSPACE_A)),
            payments: yield* read((s) => s.payments(WORKSPACE_A, NOV)),
            paymentsB: yield* read((s) => s.payments(WORKSPACE_B, NOV)),
            paymentsOct: yield* read((s) => s.payments(WORKSPACE_A, OCT_31)),
            expenses: yield* read((s) => s.expenses(WORKSPACE_A, { ...NOV, field: "taxPoint" })),
            expensesB: yield* read((s) => s.expenses(WORKSPACE_B, { ...NOV, field: "taxPoint" })),
            incomplete: yield* read((s) => s.incompleteExpenses(WORKSPACE_A)),
            incompleteB: yield* read((s) => s.incompleteExpenses(WORKSPACE_B)),
            regimes: yield* read((s) => s.taxRegimes(WORKSPACE_A)),
          };
        }),
      ),
    );
    const { ids } = r;
    const byId = new Map(EffectArray.map(r.byIssued, (row) => [row.id, row] as const));
    const doc = (v: DocumentView) => {
      const found = byId.get(id(v));
      if (found === undefined) throw new Error(`missing ${v.kind} ${v.id}`);
      return found;
    };

    // Issued and cancelled, never drafts; other Workspaces never.
    expect(byId.has(id(ids.draft))).toBe(false);
    expect(byId.has(id(ids.other))).toBe(false);
    expect(EffectArray.every(r.byIssued, (row) => row.workspaceId === WORKSPACE_A)).toBe(true);
    expect(EffectArray.map(r.ofB, (row) => row.id)).toEqual([id(ids.other)]);
    expect(doc(ids.cancelled).status).toBe("cancelled");
    expect(doc(ids.inv)).toMatchObject({ status: "issued", kind: "invoice", finalInvoice: false });
    expect(doc(ids.inv).number).toBe(ids.inv.number);
    expect(doc(ids.inv).correctsKind).toBeNull();

    // issuedOn vs tax point, both inclusive.
    expect(doc(ids.early)).toMatchObject({ issuedOn: "2026-11-02", taxPoint: "2026-10-31" });
    expect(EffectArray.map(r.byTaxOct, (row) => row.id)).toEqual([id(ids.early)]);
    expect(r.byIssuedOct).toEqual([]);
    expect(EffectArray.some(r.byTaxNov, (row) => row.id === id(ids.early))).toBe(false);
    // A Proforma has no tax point: in the issuedOn range only.
    expect(doc(ids.proforma).taxPoint).toBeNull();
    expect(EffectArray.some(r.byTaxNov, (row) => row.id === id(ids.proforma))).toBe(false);
    expect(EffectArray.some(r.byTaxNov, (row) => row.id === id(ids.inv))).toBe(true);

    // Final Invoice: full supply plus the deducted advance.
    const fi = doc(ids.fi);
    expect(fi.finalInvoice).toBe(true);
    fi.totals.gross.amount.pipe(str, expect).toBe("2980");
    expect(fi.advanceDeductions.length).toBeGreaterThan(0);
    const deducted = EffectArray.reduce(fi.advanceDeductions, BigDecimal.fromBigInt(0n), (sum, b) =>
      BigDecimal.sum(sum, b.gross),
    );
    deducted.pipe(str, expect).toBe("2980");
    expect(doc(ids.inv).advanceDeductions).toEqual([]);

    // Credit Note: negative totals, the corrected kind; the credited invoice owes nothing.
    const cn = doc(ids.cn);
    expect(cn.kind).toBe("credit_note");
    expect(cn.correctsKind).toBe("invoice");
    cn.totals.gross.amount.pipe(str, expect).toBe("-2980");
    // The corrected document travels with it (KH files corrections with their original).
    expect(cn.corrects).toEqual({ id: id(ids.credited), number: ids.credited.number });
    expect(doc(ids.inv).corrects).toBeNull();
    // The buyer's tax identity as printed on the document.
    expect(doc(ids.inv).counterparty).toMatchObject({ country: "CZ" });
    expect(doc(ids.inv).counterparty).toHaveProperty("dic");
    doc(ids.credited).outstanding.pipe(str, expect).toBe("0");

    // Outstanding and open receivables.
    doc(ids.inv).outstanding.pipe(str, expect).toBe("1980");
    doc(ids.proforma).outstanding.pipe(str, expect).toBe("0");
    doc(ids.fi).outstanding.pipe(str, expect).toBe("0");
    // Unpaid `early`, part-paid `inv` and the EUR invoice (121 EUR, 10 paid).
    expect(
      EffectArray.sort(
        EffectArray.map(r.open, (row) => row.id),
        Order.String,
      ),
    ).toEqual(EffectArray.sort([id(ids.early), id(ids.inv), id(ids.eur)], Order.String));
    doc(ids.eur).outstanding.pipe(str, expect).toBe("111");
    (
      Option.getOrUndefined(EffectArray.findFirst(r.open, (row) => row.id === id(ids.inv)))
        ?.outstanding ?? dec("-1")
    )
      .pipe(str, expect)
      .toBe("1980");

    // Payments: both directions, the target's stored fixing.
    expect(EffectArray.every(r.payments, (p) => p.workspaceId === WORKSPACE_A)).toBe(true);
    const into = (target: DocumentView) =>
      EffectArray.filter(
        r.payments,
        (p) => "document" in p.target && p.target.document === id(target),
      );
    expect(
      EffectArray.map(into(ids.inv), (p) => [p.direction, str(p.amount.amount), p.fx]),
    ).toEqual([["in", "1000", null]]);
    expect(EffectArray.map(into(ids.fi), (p) => str(p.amount.amount))).toEqual(["10"]);
    expect(EffectArray.map(into(ids.proforma), (p) => str(p.amount.amount))).toEqual(["2980"]);
    const eurIn = into(ids.eur);
    expect(eurIn.length).toBe(1);
    expect(eurIn[0]?.amount.currency).toBe(EUR);
    expect(rateOf(eurIn[0]?.fx)).toBe("25");
    const reportFx = doc(ids.eur).fx;
    expect(rateOf(reportFx)).toBe("25");
    expect(reportFx).toEqual({ rate: expect.anything(), quantity: 1 });
    const out = EffectArray.filter(r.payments, (p) => p.direction === "out");
    expect(EffectArray.map(out, (p) => [p.id, p.target, str(p.amount.amount), p.paidOn])).toEqual([
      [OUT_PAYMENT, { expense: ids.expense }, "121", "2026-11-23"],
    ]);
    expect(rateOf(out[0]?.fx)).toBe("25.125");
    expect(out[0]?.fx?.quantity).toBe(1);
    expect(r.paymentsB).toEqual([]);
    expect(r.paymentsOct).toEqual([]);

    // Expenses: complete ones in range; the incomplete one is counted.
    expect(
      EffectArray.map(r.expenses, (e) => [e.id, e.workspaceId, e.taxPoint, e.currency]),
    ).toEqual([[ids.expense, WORKSPACE_A, IsoDate.make("2026-11-22"), EUR]]);
    expect(rateOf(r.expenses[0]?.fx)).toBe("25.125");
    expect(r.expenses[0]?.supplier).toHaveProperty("dic");
    expect(r.expenses[0]?.supplier?.country).toBe("SK");
    expect(r.expensesB).toEqual([]);
    expect(r.incomplete).toBe(1);
    expect(r.incompleteB).toBe(0);

    // No Workspace row in this setup: no regime history.
    expect(r.regimes).toEqual([]);
  });

  test("advance deductions are the PTD-backed lines only; the full supply adds back all", async () => {
    const r = ok(
      await run(
        Effect.gen(function* () {
          const ids = yield* finalInvoiceWithUncoveredCash;
          const docs = yield* read((s) => s.documents(WORKSPACE_A, { ...NOV, field: "issuedOn" }));
          const doc = (docId: DocumentId) =>
            Option.getOrThrow(EffectArray.findFirst(docs, (x) => x.id === docId));
          return { fi: doc(ids.fi), cn: doc(ids.cn) };
        }),
      ),
    );
    const treatments = (buckets: ReadonlyArray<{ readonly treatment: string }>) =>
      EffectArray.map(buckets, (b) => b.treatment);
    // The Final Invoice deducts 1000 from its PTD and 400 of uncovered cash (outside_scope).
    expect(r.fi.finalInvoice).toBe(true);
    r.fi.totals.gross.amount.pipe(str, expect).toBe("2980");
    expect(treatments(r.fi.totals.buckets)).toEqual(["standard", "reduced"]);
    expect(treatments(r.fi.advanceDeductions)).toEqual(["standard", "reduced"]);
    expect(grossOf(r.fi.advanceDeductions)).toBe("1000");
    // No negative outside_scope tax base: the cash deduction is not netted (it was never taxed).
    const taxable = ReportCompute.taxableBucketsCzk(r.fi);
    expect(treatments(taxable)).toEqual(["standard", "reduced"]);
    // The Credit Note reversing it keeps the deducts targets, so it classifies the same way.
    expect(r.cn.correctsKind).toBe("invoice");
    r.cn.totals.gross.amount.pipe(str, expect).toBe("-2980");
    expect(treatments(r.cn.totals.buckets)).toEqual(["standard", "reduced"]);
    expect(treatments(r.cn.advanceDeductions)).toEqual(["standard", "reduced"]);
    expect(grossOf(r.cn.advanceDeductions)).toBe("-1000");
  });

  const dangling: ReadonlyArray<
    readonly [
      string,
      (ids: {
        fi: DocumentId;
        cn: DocumentId;
      }) => Effect.Effect<unknown, never, CoreStore | DocumentsRepo>,
    ]
  > = [
    [
      "corrects",
      (ids) =>
        corrupt(ids.cn, (row) => ({
          ...row,
          links: EffectArray.map(row.links, (l) =>
            l.relation === "corrects" ? { ...l, id: MISSING } : l,
          ),
        })),
    ],
    [
      "corrected_by",
      (ids) =>
        corrupt(ids.fi, (row) => ({
          ...row,
          links: [...row.links, { relation: "corrected_by", id: MISSING }],
        })),
    ],
    [
      "deducts",
      (ids) =>
        corrupt(ids.fi, (row) => ({
          ...row,
          lines: EffectArray.map(row.lines, (l) =>
            l.deducts === null ? l : { ...l, deducts: MISSING },
          ),
        })),
    ],
  ];
  for (const [reference, breakIt] of dangling) {
    test(`a missing ${reference} target is a defect, not a silently dropped document`, async () => {
      const exit = await run(
        Effect.gen(function* () {
          const ids = yield* finalInvoiceWithUncoveredCash;
          yield* breakIt(ids);
          return yield* read((s) => s.documents(WORKSPACE_A, { ...NOV, field: "issuedOn" }));
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        exit.cause.pipe(Cause.hasDies, expect).toBe(true);
        exit.cause.pipe(Cause.pretty, expect).toContain(`${reference} target ${MISSING} not found`);
      }
    });
  }

  test("taxRegimes: the Workspace's regime history, Workspace-scoped", async () => {
    const reports = ReportsSourceLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          DocumentsRepoMemory,
          PaymentsRepoMemory,
          DeliveriesRepoMemory,
          ShareLinksRepoMemory,
          ExpenseRecordsLive.pipe(Layer.provideMerge(ExpensesRepoMemory)),
          WorkspacesRepoMemory,
          ContactsRepoMemory,
          TaxProfilesRepoMemory,
        ),
      ),
    );
    // Built without an outer caller (like the workspaces harness): WorkspacesLive keeps the
    // context it was built in.
    const env = Layer.merge(InMemoryPortsLive(), TestClock.layer());
    const exit = await Effect.runPromiseExit(
      Effect.gen(function* () {
        yield* TestClock.setTime(TEST_NOW);
        const ws = yield* Workspaces;
        const owner = yield* as(
          accountOf(OWNER),
          ws.create(accountOf(OWNER), { name: "Acme s.r.o." }),
        );
        const change = IssuingEntityPatch.make({
          taxRegime: { regime: "vat_payer", effectiveFrom: IsoDate.make("2027-01-01") },
        });
        yield* as(owner, ws.updateIssuingEntity(owner, change, 1));
        return {
          mine: yield* read((s) => s.taxRegimes(owner.workspaceId)),
          other: yield* read((s) => s.taxRegimes(WORKSPACE_B)),
          taxpayer: yield* read((s) => s.taxpayer(owner.workspaceId)),
          noTaxpayer: yield* read((s) => s.taxpayer(WORKSPACE_B)),
        };
      }).pipe(
        Effect.provide(
          Layer.merge(reports, WorkspacesTestLayer(USERS)).pipe(Layer.provideMerge(env)),
        ),
      ),
    );
    const { taxpayer, noTaxpayer, ...regimes } = exit.pipe(ok);
    // The Issuing Entity identifies the taxpayer for EPO VetaP.
    expect(taxpayer).toMatchObject({ name: "Acme s.r.o.", country: "CZ" });
    expect(noTaxpayer).toBeNull();
    expect(regimes).toEqual({
      mine: [
        { regime: "non_vat_payer", effectiveFrom: IsoDate.make("2026-11-23") },
        { regime: "vat_payer", effectiveFrom: IsoDate.make("2027-01-01") },
      ],
      other: [],
    });
  });

  test("L-07: changing a Contact's country after recording an expense never alters historical DPHDP3/DPHKH1 self-assessment exports", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const ws = yield* Workspaces;
        const contacts = yield* Contacts;
        const expenses = yield* Expenses;
        const reports = yield* Reports;
        const owner = yield* ws.create(account(), { name: "Acme s.r.o.", taxRegime: "vat_payer" });
        yield* ws.updateIssuingEntity(owner, IssuingEntityPatch.make({ dic: "CZ27074358" }), 1);
        // Supplier in Germany without a DIČ: only the snapshotted country distinguishes EU vs third-country.
        const supplier = yield* contacts.save(owner, {
          name: "Cloud GmbH",
          roles: ["supplier"],
          address: { street: "Strasse 1", city: "Berlin", postalCode: "10115", country: "DE" },
        });
        const supplierId = ContactId.make(String(supplier["id"]));
        const recorded = yield* expenses.record(owner, {
          supplier: { contact: supplierId },
          supplierDocumentNumber: "DE-INV-1",
          issuedOn: IsoDate.make("2026-11-10"),
          taxableSupplyOn: IsoDate.make("2026-11-10"),
          currency: CurrencyCode.make("CZK"),
          total: dec("10000"),
          vat: [
            {
              treatment: "reverse_charge",
              base: dec("10000"),
              vat: dec("0"),
              selfAssessed: "standard",
            },
          ],
        });

        const beforeDphdp3 = yield* reports.taxExportPreview(owner, {
          form: "DPHDP3",
          year: 2026,
          month: 11,
          office: "451",
        });
        const beforeDphkh1 = yield* reports.taxExportPreview(owner, {
          form: "DPHKH1",
          year: 2026,
          month: 11,
          office: "451",
        });

        // Later mutate the Contact's country to US (third-country) and verify historical exports stay EU (ř.5).
        yield* contacts.save(owner, {
          id: supplierId,
          expectedRevision: supplier.revision,
          address: { street: "1 Market St", city: "SF", postalCode: "94105", country: "US" },
        });

        const afterDphdp3 = yield* reports.taxExportPreview(owner, {
          form: "DPHDP3",
          year: 2026,
          month: 11,
          office: "451",
        });
        const afterDphkh1 = yield* reports.taxExportPreview(owner, {
          form: "DPHKH1",
          year: 2026,
          month: 11,
          office: "451",
        });

        return {
          recordedSupplier: fields(recorded).supplier,
          beforeDphdp3,
          afterDphdp3,
          beforeDphkh1,
          afterDphkh1,
        };
      }),
      { fixings: [EUR_FIXING] },
    );
    const r = exit.pipe(ok);
    expect(r.recordedSupplier?.country).toBe("DE");
    // Row 5 (p_sl23_e / dan_psl23_e) is EU services reverse charge, NOT row 12 (p_sl23_z third-country).
    const rowAttrs = (view: typeof r.beforeDphdp3) =>
      view.form === "DPHDP3"
        ? EffectArray.map(view.dphdp3Rows ?? [], (f) => `${f.row}:${f.attribute}=${f.valueCzk}`)
        : [];
    expect(rowAttrs(r.beforeDphdp3)).toContain("5:p_sl23_e=10000");
    expect(rowAttrs(r.afterDphdp3)).toEqual(rowAttrs(r.beforeDphdp3));
    if (r.beforeDphkh1.form !== "DPHKH1" || r.afterDphkh1.form !== "DPHKH1") {
      throw new Error("Expected DPHKH1 views");
    }
    expect(r.afterDphkh1.dphkh1A2).toEqual(r.beforeDphkh1.dphkh1A2);
    expect(r.afterDphkh1.warnings).toEqual(r.beforeDphkh1.warnings);
  });
});
