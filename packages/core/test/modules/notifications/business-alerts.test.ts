import { describe, expect, test } from "bun:test";
import {
  ContactId,
  Contacts,
  CurrencyCode,
  Documents,
  ExpenseId,
  Expenses,
  IsoDate,
  IssuingEntityPatch,
  LineId,
  MoneyMath,
  PaymentId,
  Payments,
  type WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import {
  AlertEventsTable,
  StartedAlertJobs,
  SuppressBusinessAlerts,
} from "../../../src/modules/notifications";
import { MemoryTables } from "../../../src/testing";
import { account, asCaller, runCore } from "../../helpers";

const dec = BigDecimal.fromStringUnsafe;
const CZK = CurrencyCode.make("CZK");
const czk = (value: string) => MoneyMath.make(dec(value), CZK);
const TODAY = IsoDate.make("2026-11-23");
const decodePaymentId = Schema.decodeUnknownEffect(Schema.Struct({ id: PaymentId }));
const decodeLineId = Schema.decodeUnknownEffect(Schema.Struct({ id: LineId }));

const ok = <A, E>(exit: Exit.Exit<A, E>): A => {
  if (Exit.isFailure(exit)) throw new Error(`expected success, got ${Cause.pretty(exit.cause)}`);
  return exit.value;
};

const eventsByTopic = (workspaceId: WorkspaceId) =>
  Effect.gen(function* () {
    const tables = yield* MemoryTables;
    return yield* tables.collection(AlertEventsTable).listGlobal({ where: { workspaceId } });
  });

const countOf = <A>(items: ReadonlyArray<A>, predicate: (a: A) => boolean) =>
  EffectArray.filter(items, predicate).length;

const setupWorkspace = Effect.gen(function* () {
  const ws = yield* Workspaces;
  const owner = yield* ws.create(account(), { name: "Alert Test s.r.o." });
  const contacts = yield* Contacts;
  const contact = yield* asCaller(
    owner,
    contacts.save(owner, { name: "Buyer a.s.", billingEmails: ["buyer@example.cz"] }),
  );
  const contactId = yield* Schema.decodeUnknownEffect(ContactId)(contact["id"]);
  return { owner, workspaceId: owner.workspaceId, contactId };
});

describe("9 business AlertTopic mutation seams & SuppressBusinessAlerts (ADR-0016 §2)", () => {
  test("emits contact.created, contact.updated (skipping no-op), expense.created, expense.deleted, payment.recorded & payment.removed", async () => {
    const result = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner, workspaceId } = yield* setupWorkspace;
          const contacts = yield* Contacts;
          const expenses = yield* Expenses;
          const payments = yield* Payments;

          // Contact create, no-op save, and real update.
          const c = yield* asCaller(
            owner,
            contacts.save(owner, { name: "Beta s.r.o.", phone: "+420111" }),
          );
          const cid = yield* Schema.decodeUnknownEffect(ContactId)(c["id"]);
          yield* asCaller(
            owner,
            contacts.save(owner, {
              id: cid,
              expectedRevision: 1,
              name: "Beta s.r.o.",
              phone: "+420111",
            }),
          );
          yield* asCaller(
            owner,
            contacts.save(owner, {
              id: cid,
              expectedRevision: 1,
              name: "Beta Updated s.r.o.",
              phone: "+420111",
            }),
          );

          // Expense create + payment record + payment remove + expense delete.
          const exp = yield* asCaller(
            owner,
            expenses.record(owner, {
              supplier: { manual: { name: "Cloud s.r.o." } },
              issuedOn: "2026-11-23",
              currency: "CZK",
              total: "1000",
              note: "Hosting",
            }),
          );
          const eid = yield* Schema.decodeUnknownEffect(ExpenseId)(exp["id"]);
          const pay = yield* asCaller(
            owner,
            payments.record(owner, { target: { expense: eid }, amount: czk("1000") }),
          );
          const { id: payId } = yield* decodePaymentId(pay.payment);
          yield* asCaller(owner, payments.remove(owner, payId, "mistake"));
          // Idempotent repeat remove must NOT emit a second payment.removed.
          yield* asCaller(owner, payments.remove(owner, payId, "mistake"));
          yield* asCaller(owner, expenses.remove(owner, eid, 3));

          const rows = yield* eventsByTopic(workspaceId);
          return EffectArray.map(rows, (r) => ({ topic: r.topic, dedupeKey: r.dedupeKey }));
        }),
      ),
    );

    const topics = EffectArray.map(result, (r) => r.topic);
    expect(countOf(topics, (t) => t === "contact.created")).toBe(2); // Buyer + Beta
    expect(countOf(topics, (t) => t === "contact.updated")).toBe(1); // no-op skipped
    expect(countOf(topics, (t) => t === "expense.created")).toBe(1);
    expect(countOf(topics, (t) => t === "payment.recorded")).toBe(1);
    expect(countOf(topics, (t) => t === "payment.removed")).toBe(1);
    expect(countOf(topics, (t) => t === "expense.deleted")).toBe(1);
  });

  test("document.issued, document.cancelled, and document.paid single-fire across settle, overpaid, remove, edit, credit note and final invoice", async () => {
    const result = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner, workspaceId, contactId } = yield* setupWorkspace;
          const docs = yield* Documents;
          const payments = yield* Payments;

          // 1. Invoice: issue -> partial pay (no paid) -> full pay (paid #1) -> overpay (no paid) ->
          //    remove overpay (no paid) -> remove full & partial -> pay again (paid #2!).
          const inv1 = yield* asCaller(
            owner,
            docs.issue(owner, {
              input: {
                kind: "invoice",
                contact: contactId,
                issuedOn: TODAY,
                lines: [{ description: "Work", quantity: dec("1"), unitPrice: dec("1000") }],
              },
            }),
          );
          const p1 = yield* asCaller(
            owner,
            payments.record(owner, { target: { document: inv1.id }, amount: czk("400") }),
          );
          const p2 = yield* asCaller(
            owner,
            payments.record(owner, { target: { document: inv1.id }, amount: czk("600") }),
          );
          const p3 = yield* asCaller(
            owner,
            payments.record(owner, { target: { document: inv1.id }, amount: czk("200") }),
          );
          const { id: p1Id } = yield* decodePaymentId(p1.payment);
          const { id: p2Id } = yield* decodePaymentId(p2.payment);
          const { id: p3Id } = yield* decodePaymentId(p3.payment);
          yield* asCaller(owner, payments.remove(owner, p3Id, "overpay refund"));
          yield* asCaller(owner, payments.remove(owner, p2Id, "reversed"));
          yield* asCaller(owner, payments.remove(owner, p1Id, "reversed"));
          // Idempotent repeat remove on a document payment must not emit a duplicate payment.removed.
          yield* asCaller(owner, payments.remove(owner, p1Id, "reversed"));
          yield* asCaller(
            owner,
            payments.record(owner, { target: { document: inv1.id }, amount: czk("1000") }),
          );

          // 2. Edit lowering gross on a partially-paid invoice triggers document.paid.
          const inv2 = yield* asCaller(
            owner,
            docs.issue(owner, {
              input: {
                kind: "invoice",
                contact: contactId,
                issuedOn: TODAY,
                lines: [{ description: "Work", quantity: dec("1"), unitPrice: dec("1000") }],
              },
            }),
          );
          yield* asCaller(
            owner,
            payments.record(owner, { target: { document: inv2.id }, amount: czk("500") }),
          );
          yield* asCaller(
            owner,
            docs.edit(
              owner,
              inv2.id,
              { lines: [{ description: "Work", quantity: dec("1"), unitPrice: dec("500") }] },
              inv2.revision + 1,
            ),
          );

          // 3. Non-tax cancel triggers document.cancelled; VAT payer partial credit note triggers document.paid
          //    and Proforma advance triggers PTD document.issued + Final Invoice born paid triggers document.paid!
          const inv4 = yield* asCaller(
            owner,
            docs.issue(owner, {
              input: {
                kind: "invoice",
                contact: contactId,
                issuedOn: TODAY,
                lines: [{ description: "Cancel me", quantity: dec("1"), unitPrice: dec("100") }],
              },
            }),
          );
          yield* asCaller(owner, docs.cancel(owner, inv4.id, { reason: "mistake" }));

          // Switch to VAT payer to also cover partial Credit Note, tax-doc cancel, and PTD issuance.
          const ws = yield* Workspaces;
          yield* asCaller(
            owner,
            ws.updateIssuingEntity(
              owner,
              IssuingEntityPatch.make({
                name: "Alert Test s.r.o.",
                dic: "CZ12345678",
                taxRegime: { regime: "vat_payer", effectiveFrom: "2026-11-23" },
              }),
              1,
            ),
          );

          const inv3 = yield* asCaller(
            owner,
            docs.issue(owner, {
              input: {
                kind: "invoice",
                contact: contactId,
                issuedOn: TODAY,
                lines: [
                  { description: "A", quantity: dec("1"), unitPrice: dec("600") },
                  { description: "B", quantity: dec("1"), unitPrice: dec("400") },
                ],
              },
            }),
          );
          // 600 * 1.21 = 726 CZK gross for line A; crediting line B (484 CZK) leaves 726 owed -> paid!
          yield* asCaller(
            owner,
            payments.record(owner, { target: { document: inv3.id }, amount: czk("726") }),
          );
          const secondLine = inv3.lines[1];
          if (secondLine === undefined) return yield* Effect.die("expected second line");
          const { id: secondLineId } = yield* decodeLineId(secondLine);
          yield* asCaller(
            owner,
            docs.correct(owner, inv3.id, {
              reason: "partial discount",
              lines: [{ line: secondLineId, quantity: dec("1") }],
            }),
          );

          const inv5 = yield* asCaller(
            owner,
            docs.issue(owner, {
              input: {
                kind: "invoice",
                contact: contactId,
                issuedOn: TODAY,
                lines: [
                  { description: "Tax cancel me", quantity: dec("1"), unitPrice: dec("200") },
                ],
              },
            }),
          );
          const taxCancelled = yield* asCaller(
            owner,
            docs.cancel(owner, inv5.id, { reason: "tax storno" }),
          );

          // 4. Proforma paid in full (issues PTD!) -> Final Invoice born already paid -> document.issued + document.paid!
          const prof = yield* asCaller(
            owner,
            docs.issue(owner, {
              input: {
                kind: "proforma",
                contact: contactId,
                issuedOn: TODAY,
                lines: [{ description: "Advance", quantity: dec("1"), unitPrice: dec("800") }],
              },
            }),
          );
          // 800 * 1.21 = 968 CZK gross
          const profPay = yield* asCaller(
            owner,
            payments.record(owner, { target: { document: prof.id }, amount: czk("968") }),
          );
          const finalInv = yield* asCaller(owner, docs.issueFinalInvoice(owner, prof.id));

          const rows = yield* eventsByTopic(workspaceId);
          return {
            rows,
            inv1Id: inv1.id,
            inv1Number: inv1.number,
            inv2Id: inv2.id,
            inv3Id: inv3.id,
            inv4Id: inv4.id,
            inv5Id: inv5.id,
            stornoCreditNoteId: taxCancelled.creditNote?.id ?? null,
            profId: prof.id,
            ptdId: profPay.issued[0]?.id ?? null,
            finalInvId: finalInv.id,
          };
        }),
      ),
    );

    const paidEvents = EffectArray.filter(result.rows, (r) => r.topic === "document.paid");
    const paidDocIds = EffectArray.map(paidEvents, (r) => r.resourceId);
    // inv1 paid TWICE (initial full pay + re-pay after removal; overpay did NOT double-fire!)
    expect(countOf(paidDocIds, (id) => id === result.inv1Id)).toBe(2);
    // inv2 paid once via editIssued
    expect(countOf(paidDocIds, (id) => id === result.inv2Id)).toBe(1);
    // inv3 paid once via partial credit note
    expect(countOf(paidDocIds, (id) => id === result.inv3Id)).toBe(1);
    // inv5 full storno moved to credited (NOT paid), so NO document.paid!
    expect(countOf(paidDocIds, (id) => id === result.inv5Id)).toBe(0);
    // prof paid once via settle; finalInv born paid via issueFinalInvoice; PTD never emits document.paid
    expect(countOf(paidDocIds, (id) => id === result.profId)).toBe(1);
    expect(countOf(paidDocIds, (id) => id === result.finalInvId)).toBe(1);
    expect(result.ptdId).not.toBeNull();
    expect(countOf(paidDocIds, (id) => id === result.ptdId)).toBe(0);

    const issuedIds = EffectArray.map(
      EffectArray.filter(result.rows, (r) => r.topic === "document.issued"),
      (r) => r.resourceId,
    );
    expect(issuedIds).toContain(result.inv1Id);
    expect(issuedIds).toContain(result.ptdId);
    expect(issuedIds).toContain(result.stornoCreditNoteId);
    expect(issuedIds).toContain(result.finalInvId);
    // inv1..inv5 + partial creditNote + storno creditNote + prof + ptd + finalInv = 10 issued docs
    expect(issuedIds).toHaveLength(10);

    const cancelledIds = EffectArray.map(
      EffectArray.filter(result.rows, (r) => r.topic === "document.cancelled"),
      (r) => r.resourceId,
    );
    expect(cancelledIds).toEqual([result.inv4Id, result.inv5Id]);

    const removedPayments = EffectArray.filter(result.rows, (r) => r.topic === "payment.removed");
    expect(removedPayments).toHaveLength(3);
    for (const row of removedPayments) {
      expect(row.params).toMatchObject({
        targetKind: "document",
        targetId: result.inv1Id,
        documentNumber: result.inv1Number,
      });
    }
  });

  test("SuppressBusinessAlerts suppresses all 9 opt-in business topics while keeping operational topics", async () => {
    const result = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner, workspaceId, contactId } = yield* setupWorkspace;
          const ws = yield* Workspaces;
          const contacts = yield* Contacts;
          const docs = yield* Documents;
          const expenses = yield* Expenses;
          const jobs = yield* StartedAlertJobs;
          yield* Ref.set(jobs, []);

          // Run business mutations + operational alert under SuppressBusinessAlerts = true.
          yield* Effect.provideService(
            Effect.gen(function* () {
              yield* asCaller(owner, contacts.save(owner, { name: "Imported Corp" }));
              yield* asCaller(
                owner,
                docs.issue(owner, {
                  input: {
                    kind: "invoice",
                    contact: contactId,
                    issuedOn: TODAY,
                    lines: [{ description: "Old", quantity: dec("1"), unitPrice: dec("100") }],
                  },
                }),
              );
              yield* asCaller(
                owner,
                expenses.record(owner, {
                  supplier: { manual: { name: "Old Sup" } },
                  issuedOn: "2026-11-23",
                  currency: "CZK",
                  total: "200",
                }),
              );
              yield* asCaller(
                owner,
                ws.recordAccessEvent(owner, {
                  action: "apiKey.create",
                  subject: { entity: "ApiKey", id: "k-1", name: "Import Key" },
                }),
              );
            }),
            SuppressBusinessAlerts,
            true,
          );

          const started = yield* Ref.get(jobs);
          const rows = yield* eventsByTopic(workspaceId);
          return { startedCount: started.length, topics: EffectArray.map(rows, (r) => r.topic) };
        }),
      ),
    );

    expect(result.startedCount).toBe(1);
    expect(result.topics).toContain("workspace.api_key_created");
    expect(result.topics).not.toContain("document.issued");
    expect(result.topics).not.toContain("expense.created");
  });
});
