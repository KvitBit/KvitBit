import { describe, expect, test } from "bun:test";
import { makeRequestOutcome } from "@kvitbit/core";
import {
  account,
  asCaller,
  fixing,
  onboard,
  registry,
  runCore,
} from "@kvitbit/core/testing/scenarios";
import {
  type ContactId,
  Contacts,
  type DocumentInput,
  Documents,
  Expenses,
  Forbidden,
  Invalid,
  type MemberCaller,
  NotFound,
  Payments,
  RequestKey,
  Unavailable,
} from "@kvitbit/domain/contract";
import { RequestOutcome } from "@kvitbit/domain/ports";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fn from "effect/Function";
import * as Str from "effect/String";
import {
  executeImportBundle,
  type ImportBundle,
  type ImportEvent,
  inspectImportFiles,
  pendingImportItems,
} from "../../src/importers";

const seedLegacyIssuedDocument = Effect.fn("seedLegacyIssuedDocument")(function* (
  caller: MemberCaller,
  provider: ImportBundle["provider"],
  doc: ImportBundle["documents"][number],
  contactId: ContactId,
  importNumber?: string,
) {
  const documents = yield* Documents;
  const [firstLine, ...restLines] = EffectArray.map(doc.lines, (line) => ({
    description: line.description,
    quantity: BigDecimal.fromStringUnsafe(line.quantity),
    unit: line.unit,
    unitPrice: BigDecimal.fromStringUnsafe(line.unitPrice),
    vat: line.vat,
  }));
  if (firstLine === undefined) return yield* Effect.die("expected document line");
  const input: DocumentInput = {
    kind: doc.kind,
    contact: contactId,
    lines: [firstLine, ...restLines],
    currency: doc.currency,
    issuedOn: doc.issuedOn,
    taxableSupplyOn: doc.taxableSupplyOn,
    due: { on: doc.dueOn },
    language: doc.language,
    pricesIncludeVat: doc.pricesIncludeVat,
    variableSymbol: doc.variableSymbol,
    orderNumber: doc.orderNumber,
    note: doc.note,
    paymentMethod: doc.paymentMethod,
    fx:
      doc.manualFxRate !== undefined
        ? { manual: { rate: BigDecimal.fromStringUnsafe(doc.manualFxRate), quantity: 1 } }
        : undefined,
  };
  return yield* documents.issue(
    caller,
    importNumber !== undefined ? { input, importNumber } : { input },
    { requestKey: RequestKey.make(`import:${provider}:document:${doc.externalId}`) },
  );
});

const ok = <A, E>(exit: Exit.Exit<A, E>): A => {
  if (Exit.isFailure(exit)) {
    throw new Error(`Expected effect to succeed:\n${Cause.pretty(exit.cause)}`);
  }
  return exit.value;
};

const collectObserver = () => {
  const events: Array<ImportEvent> = [];
  const observe = (event: ImportEvent) =>
    Effect.sync(() => {
      events.push(event);
    });
  return { events, observe };
};

const PAYMENTS_XML_RE = /<payments>[\s\S]*<\/payments>/;

const SUBJECTS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<subjects>
  <subject>
    <id>101</id>
    <type>customer</type>
    <name>Odběratel Fakturoid s.r.o.</name>
    <street>Vodičkova 12</street>
    <city>Praha</city>
    <zip>11000</zip>
    <country>CZ</country>
    <registration_no>25596641</registration_no>
    <vat_no>CZ25596641</vat_no>
    <email>fakturace@odberatel.cz</email>
  </subject>
  <subject>
    <id>202</id>
    <type>supplier</type>
    <name>Cloud Hosting a.s.</name>
    <registration_no>27074358</registration_no>
    <vat_no>CZ27074358</vat_no>
    <country>CZ</country>
  </subject>
</subjects>`;

const INVOICE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<invoices>
  <invoice>
    <id>1001</id>
    <document_type>invoice</document_type>
    <number>2025-0042</number>
    <status>paid</status>
    <subject_id>101</subject_id>
    <issued_on>2025-05-10</issued_on>
    <taxable_fulfillment_due>2025-05-10</taxable_fulfillment_due>
    <due_on>2025-05-24</due_on>
    <currency>CZK</currency>
    <language>cz</language>
    <vat_price_mode>without_vat</vat_price_mode>
    <payment_method>bank</payment_method>
    <variable_symbol>20250042</variable_symbol>
    <lines>
      <line>
        <name>Vývoj software</name>
        <quantity>10</quantity>
        <unit_name>hod</unit_name>
        <unit_price>1500</unit_price>
        <vat_rate>21</vat_rate>
      </line>
    </lines>
    <payments>
      <payment>
        <id>5001</id>
        <paid_on>2025-05-15</paid_on>
        <amount>18150</amount>
        <currency>CZK</currency>
      </payment>
    </payments>
  </invoice>
</invoices>`;

const EXPENSE_XML = `<?xml version="1.0" encoding="UTF-8"?>
<expenses>
  <expense>
    <id>3001</id>
    <original_number>FV-2025-998</original_number>
    <subject_id>202</subject_id>
    <issued_on>2025-05-05</issued_on>
    <taxable_fulfillment_due>2025-05-05</taxable_fulfillment_due>
    <due_on>2025-05-19</due_on>
    <currency>CZK</currency>
    <total>2420</total>
    <lines>
      <line>
        <name>Managed Postgres</name>
        <unit_price>2000</unit_price>
        <vat_rate>21</vat_rate>
        <total_price_without_vat>2000</total_price_without_vat>
        <total_vat>420</total_vat>
      </line>
    </lines>
    <payments>
      <payment>
        <id>6001</id>
        <paid_on>2025-05-08</paid_on>
        <amount>2420</amount>
      </payment>
    </payments>
  </expense>
</expenses>`;

describe("importer runner R2/R3 accounting and replay isolation", () => {
  test("emits pending up front for selected items, started before each op, stable keys, and recordIds", async () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "invoices.xml", content: INVOICE_XML },
        { name: "expenses.xml", content: EXPENSE_XML },
      ],
    });

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const documents = yield* Documents;
              const expenses = yield* Expenses;
              const payments = yield* Payments;
              const { events, observe } = collectObserver();
              const observedBeforeWrite: Array<ImportEvent | undefined> = [];

              const result = yield* executeImportBundle({
                caller: owner,
                bundle,
                observe,
              }).pipe(
                Effect.provideService(Documents, {
                  ...documents,
                  importHistorical: (...args) =>
                    Effect.sync(() => {
                      observedBeforeWrite.push(events.at(-1));
                    }).pipe(Effect.andThen(documents.importHistorical(...args))),
                }),
                Effect.provideService(Expenses, {
                  ...expenses,
                  record: (...args) =>
                    Effect.sync(() => {
                      observedBeforeWrite.push(events.at(-1));
                    }).pipe(Effect.andThen(expenses.record(...args))),
                }),
                Effect.provideService(Payments, {
                  ...payments,
                  record: (...args) =>
                    Effect.sync(() => {
                      observedBeforeWrite.push(events.at(-1));
                    }).pipe(Effect.andThen(payments.record(...args))),
                }),
              );

              const docs = yield* documents.list(owner, {});
              const exps = yield* expenses.list(owner, {});
              return { result, events, observedBeforeWrite, docs, exps };
            }),
          );
        }),
        { registry, fixings: [fixing({ date: "2025-05-10", eur: "25.10" })] },
      ),
    );

    // First 6 events must be pending for 2 contacts, 1 document, 1 expense, 2 payments.
    expect(outcome.events.slice(0, 6)).toEqual([
      { kind: "contact", ordinal: 0, disposition: "pending" },
      { kind: "contact", ordinal: 1, disposition: "pending" },
      { kind: "document", ordinal: 0, disposition: "pending" },
      { kind: "expense", ordinal: 0, disposition: "pending" },
      { kind: "payment", ordinal: 0, disposition: "pending" },
      { kind: "payment", ordinal: 1, disposition: "pending" },
    ]);

    // Every write saw its own started event with stable key immediately before executing.
    expect(outcome.observedBeforeWrite).toEqual([
      {
        kind: "document",
        ordinal: 0,
        disposition: "in_progress",
        operation: "document.import",
        effect: "started",
        key: "import:fakturoid:document:1001",
      },
      {
        kind: "payment",
        ordinal: 0,
        disposition: "in_progress",
        operation: "payment.record",
        effect: "started",
        key: "import:fakturoid:payment:1001:5001",
      },
      {
        kind: "expense",
        ordinal: 0,
        disposition: "in_progress",
        operation: "expense.record",
        effect: "started",
        key: "import:fakturoid:expense:3001",
      },
      {
        kind: "payment",
        ordinal: 1,
        disposition: "in_progress",
        operation: "payment.record",
        effect: "started",
        key: "import:fakturoid:expense-payment:exp:3001:6001",
      },
    ]);

    const committed = EffectArray.filter(outcome.events, (e) => e.effect === "committed");
    expect(EffectArray.map(committed, (e) => [e.kind, e.ordinal, e.operation, e.created])).toEqual([
      ["contact", 1, "contact.save", 1],
      ["document", 0, "document.import", 1],
      ["payment", 0, "payment.record", 1],
      ["expense", 0, "expense.record", 1],
      ["payment", 1, "payment.record", 1],
    ]);
    for (const event of committed) {
      expect(event.key).toBeDefined();
      expect(event.recordId).toBeDefined();
    }

    // Contact 0 matched onboarding fixture by IČO; legacy result stays intact.
    expect(EffectArray.filter(outcome.events, (e) => e.effect === "matched")).toEqual([
      {
        kind: "contact",
        ordinal: 0,
        disposition: "fulfilled",
        operation: "contact.lookup",
        effect: "matched",
        recordId: outcome.result.contactIdMap.get("101"),
      },
    ]);
    expect(outcome.result.contactsImported).toBe(2);
    expect(outcome.result.documentsImported).toBe(1);
    expect(outcome.result.expensesImported).toBe(1);
    expect(outcome.result.paymentsImported).toBe(2);
  });

  test("omits excluded categories from pending selection and keeps payment ordinals contiguous", async () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "invoices.xml", content: INVOICE_XML },
        { name: "expenses.xml", content: EXPENSE_XML },
      ],
    });

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const runA = collectObserver();
              yield* executeImportBundle({
                caller: owner,
                bundle,
                include: { contacts: true, documents: false, expenses: true, payments: true },
                observe: runA.observe,
              });
              const runB = collectObserver();
              yield* executeImportBundle({
                caller: owner,
                bundle,
                include: { contacts: true, documents: true, expenses: false, payments: false },
                observe: runB.observe,
              });
              return { eventsA: runA.events, eventsB: runB.events };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(EffectArray.filter(outcome.eventsA, (e) => e.disposition === "pending")).toEqual([
      { kind: "contact", ordinal: 0, disposition: "pending" },
      { kind: "contact", ordinal: 1, disposition: "pending" },
      { kind: "expense", ordinal: 0, disposition: "pending" },
      { kind: "payment", ordinal: 0, disposition: "pending" },
    ]);
    expect(EffectArray.some(outcome.eventsA, (e) => e.kind === "document")).toBe(false);

    expect(EffectArray.filter(outcome.eventsB, (e) => e.disposition === "pending")).toEqual([
      { kind: "contact", ordinal: 0, disposition: "pending" },
      { kind: "contact", ordinal: 1, disposition: "pending" },
      { kind: "document", ordinal: 0, disposition: "pending" },
    ]);
    expect(EffectArray.some(outcome.eventsB, (e) => e.kind === "payment")).toBe(false);
    expect(EffectArray.some(outcome.eventsB, (e) => e.kind === "expense")).toBe(false);
  });

  test("observe failure before write aborts before mutation; failure after write propagates Unavailable", async () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "invoices.xml", content: INVOICE_XML },
      ],
    });

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const documents = yield* Documents;
              const beforeErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  include: { contacts: true, documents: true, expenses: false, payments: false },
                  observe: (event) =>
                    event.operation === "document.import" && event.effect === "started"
                      ? Effect.fail(Unavailable.make({ dependency: "database" }))
                      : Effect.void,
                }),
              );
              const docsAfterBeforeFail = yield* documents.list(owner, {});

              const afterEvents: Array<ImportEvent> = [];
              const afterErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  include: { contacts: true, documents: true, expenses: false, payments: false },
                  observe: (event) => {
                    afterEvents.push(event);
                    return event.operation === "document.import" && event.effect === "committed"
                      ? Effect.fail(Unavailable.make({ dependency: "database" }))
                      : Effect.void;
                  },
                }),
              );
              const docsAfterPostFail = yield* documents.list(owner, {});
              return {
                beforeErr,
                docsAfterBeforeFail,
                afterErr,
                docsAfterPostFail,
                afterEvents,
              };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(outcome.beforeErr).toMatchObject({ _tag: "Unavailable", dependency: "database" });
    expect(outcome.docsAfterBeforeFail.items).toHaveLength(0);

    expect(outcome.afterErr).toMatchObject({ _tag: "Unavailable", dependency: "database" });
    expect(outcome.docsAfterPostFail.items).toHaveLength(1);
    expect(
      EffectArray.some(
        outcome.afterEvents,
        (e) =>
          e.operation === "document.import" &&
          e.effect === "started" &&
          e.key === "import:fakturoid:document:1001",
      ),
    ).toBe(true);
  });

  test("row policies skip invalid initial writes, block dependents and nested payments, and complete normally when all skipped or blocked", async () => {
    const badContactXml = `<subjects>
      <subject><id>99</id><name>Bad ICO</name><registration_no>GB12345</registration_no><country>CZ</country></subject>
      <subject><id>101</id><name>Valid Buyer</name><registration_no>25596641</registration_no><country>CZ</country></subject>
    </subjects>`;
    const invoiceBody = Fn.pipe(
      INVOICE_XML,
      Str.replace("<invoices>", ""),
      Str.replace("</invoices>", ""),
    );
    const expenseBody = Fn.pipe(
      EXPENSE_XML,
      Str.replace("<expenses>", ""),
      Str.replace("</expenses>", ""),
    );
    const docsXml = `<invoices>
      ${Str.replace(invoiceBody, "<subject_id>101</subject_id>", "<subject_id>99</subject_id>")}
      ${Fn.pipe(
        invoiceBody,
        Str.replace("<id>1001</id>", "<id>1002</id>"),
        Str.replace("<number>2025-0042</number>", "<number>2025-0043</number>"),
        Str.replace("<subject_id>101</subject_id>", "<subject_id>777</subject_id>"),
        Str.replace("<id>5001</id>", "<id>5002</id>"),
      )}
      ${Fn.pipe(
        invoiceBody,
        Str.replace("<id>1001</id>", "<id>1003</id>"),
        Str.replace("<number>2025-0042</number>", "<number>2025-0044</number>"),
        Str.replace(
          "<variable_symbol>20250042</variable_symbol>",
          "<variable_symbol>bad-vs</variable_symbol>",
        ),
        Str.replace("<id>5001</id>", "<id>5003</id>"),
      )}
    </invoices>`;
    const expsXml = `<expenses>
      ${Str.replace(expenseBody, "<subject_id>202</subject_id>", "<subject_id>99</subject_id>")}
      ${Fn.pipe(
        expenseBody,
        Str.replace("<id>3001</id>", "<id>3002</id>"),
        Str.replace("<subject_id>202</subject_id>", "<subject_id>101</subject_id>"),
        Str.replace("<total>2420</total>", "<total>2000</total>"),
        Str.replace("<id>6001</id>", "<id>6002</id>"),
      )}
    </expenses>`;

    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: badContactXml },
        { name: "invoices.xml", content: docsXml },
        { name: "expenses.xml", content: expsXml },
      ],
    });
    const firstContact = bundle.contacts[0];
    const firstExpense = bundle.expenses[0];
    if (firstContact === undefined || firstExpense === undefined) {
      throw new Error("expected fixtures");
    }
    const allBadBundle: ImportBundle = {
      ...bundle,
      contacts: [firstContact],
      expenses: [firstExpense],
    };

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const mixed = collectObserver();
              const mixedResult = yield* executeImportBundle({
                caller: owner,
                bundle,
                observe: mixed.observe,
              });

              const allBad = collectObserver();
              const outerOutcome = yield* makeRequestOutcome;
              const allBadResult = yield* executeImportBundle({
                caller: owner,
                bundle: allBadBundle,
                observe: allBad.observe,
              }).pipe(Effect.provideService(RequestOutcome, outerOutcome));
              const allBadReplayed = yield* outerOutcome.replayed;
              return {
                mixed: mixed.events,
                mixedResult,
                allBad: allBad.events,
                allBadResult,
                allBadReplayed,
              };
            }),
          );
        }),
        { registry },
      ),
    );

    const lastByItem = (events: ReadonlyArray<ImportEvent>) => {
      const map = new Map<string, ImportEvent>();
      for (const e of events) map.set(`${e.kind}:${e.ordinal}`, e);
      return map;
    };

    const mixedFinal = lastByItem(outcome.mixed);
    expect(mixedFinal.get("contact:0")).toMatchObject({
      disposition: "skipped",
      operation: "contact.save",
      effect: "rejected",
      reason: "ico.checksum",
      key: "import:fakturoid:contact:99",
      warning: {
        entity: "contact",
        externalId: "99",
        contactName: "Bad ICO",
        code: "import.invalid",
      },
    });
    expect(mixedFinal.get("contact:1")?.disposition).toBe("fulfilled");
    expect(mixedFinal.get("document:0")).toEqual({
      kind: "document",
      ordinal: 0,
      disposition: "blocked",
      reason: "contact.rejected",
      warning: {
        entity: "document",
        externalId: "1001",
        documentNumber: "2025-0042",
        code: "document.missing_contact",
        message: "Skipped 2025-0042: contact not found.",
      },
    });
    expect(mixedFinal.get("document:1")).toEqual({
      kind: "document",
      ordinal: 1,
      disposition: "blocked",
      reason: "document.missing_contact",
      warning: {
        entity: "document",
        externalId: "1002",
        documentNumber: "2025-0043",
        code: "document.missing_contact",
        message: "Skipped 2025-0043: contact not found.",
      },
    });
    expect(mixedFinal.get("document:2")).toMatchObject({
      disposition: "skipped",
      operation: "document.import",
      effect: "rejected",
      key: "import:fakturoid:document:1003",
      warning: {
        entity: "document",
        externalId: "1003",
        documentNumber: "2025-0044",
        code: "import.invalid",
      },
    });
    expect(mixedFinal.get("expense:0")).toEqual({
      kind: "expense",
      ordinal: 0,
      disposition: "blocked",
      reason: "contact.rejected",
      warning: {
        entity: "expense",
        externalId: "3001",
        documentNumber: "FV-2025-998",
        code: "import.invalid",
        message: "supplier (contact.invalid)",
      },
    });
    expect(mixedFinal.get("expense:1")).toMatchObject({
      disposition: "skipped",
      operation: "expense.record",
      effect: "rejected",
      key: "import:fakturoid:expense:3002",
      warning: {
        entity: "expense",
        externalId: "3002",
        documentNumber: "FV-2025-998",
        code: "import.invalid",
      },
    });
    expect(
      EffectArray.flatMap(outcome.mixed, (e) => (e.warning !== undefined ? [e.warning] : [])),
    ).toEqual(outcome.mixedResult.warnings);
    // All 5 nested payments are blocked with their parent reason.
    expect(mixedFinal.get("payment:0")).toMatchObject({
      disposition: "blocked",
      reason: "document.blocked",
    });
    expect(mixedFinal.get("payment:1")).toMatchObject({
      disposition: "blocked",
      reason: "document.blocked",
    });
    expect(mixedFinal.get("payment:2")).toMatchObject({
      disposition: "blocked",
      reason: "document.skipped",
    });
    expect(mixedFinal.get("payment:3")).toMatchObject({
      disposition: "blocked",
      reason: "expense.blocked",
    });
    expect(mixedFinal.get("payment:4")).toMatchObject({
      disposition: "blocked",
      reason: "expense.skipped",
    });

    // All-skipped/blocked bundle completes with zero commits and outer RequestOutcome untouched.
    expect(outcome.allBadResult.contactsImported).toBe(0);
    expect(outcome.allBadResult.documentsImported).toBe(0);
    expect(outcome.allBadResult.expensesImported).toBe(0);
    expect(outcome.allBadResult.paymentsImported).toBe(0);
    expect(outcome.allBadReplayed).toBe(false);
    expect(EffectArray.some(outcome.allBad, (e) => e.effect === "committed")).toBe(false);
    for (const item of lastByItem(outcome.allBad).values()) {
      expect(["skipped", "blocked"]).toContain(item.disposition);
    }
  });

  test("duplicate document number stops atomically on fresh import and stops on edit during legacy replay without re-issuing", async () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "invoices.xml", content: INVOICE_XML },
      ],
    });

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const documents = yield* Documents;
              const firstDoc = bundle.documents[0];
              if (firstDoc === undefined) return yield* Effect.die("expected document");
              // Seed a real invoice occupying number "2025-0042" so core rejects duplicate numbers.
              const seededContacts = yield* executeImportBundle({
                caller: owner,
                bundle: {
                  ...bundle,
                  documents: [{ ...firstDoc, externalId: "blocker-999", payments: [] }],
                },
                include: { contacts: true, documents: true, expenses: false, payments: false },
              });
              const buyerId = seededContacts.contactIdMap.get(firstDoc.contactExternalId);
              if (buyerId === undefined) return yield* Effect.die("expected buyer");

              // 1. Fresh atomic importHistorical stops without creating a stray invoice.
              const atomicObs = collectObserver();
              const atomicErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  include: { contacts: true, documents: true, expenses: false, payments: true },
                  observe: atomicObs.observe,
                }),
              );
              const docsAfterAtomicConflict = yield* documents.list(owner, {});

              // 2. Pre-upgrade legacy Documents.issue replay stops on document.edit and resumes without re-issuing.
              const legacyIssued = yield* seedLegacyIssuedDocument(
                owner,
                bundle.provider,
                firstDoc,
                buyerId,
              );
              const firstObs = collectObserver();
              const firstOuter = yield* makeRequestOutcome;
              const err = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  include: { contacts: true, documents: true, expenses: false, payments: true },
                  observe: firstObs.observe,
                }).pipe(Effect.provideService(RequestOutcome, firstOuter)),
              );
              const firstOuterReplayed = yield* firstOuter.replayed;

              // Resume with a corrected target number for the same source document:
              // issuance must replay the already-committed legacy invoice without creating a duplicate.
              const correctedBundle: ImportBundle = {
                ...bundle,
                documents: [{ ...firstDoc, number: "2025-0099" }],
              };
              const resumeObs = collectObserver();
              const resumeOuter = yield* makeRequestOutcome;
              const resumed = yield* executeImportBundle({
                caller: owner,
                bundle: correctedBundle,
                include: { contacts: true, documents: true, expenses: false, payments: true },
                observe: resumeObs.observe,
              }).pipe(Effect.provideService(RequestOutcome, resumeOuter));
              const resumeOuterReplayed = yield* resumeOuter.replayed;
              const allDocs = yield* documents.list(owner, {});

              return {
                atomicErr,
                atomicEvents: atomicObs.events,
                docsAfterAtomicConflict,
                legacyIssued,
                err,
                firstEvents: firstObs.events,
                firstOuterReplayed,
                resumed,
                resumeEvents: resumeObs.events,
                resumeOuterReplayed,
                allDocs,
              };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(outcome.atomicErr).toMatchObject({ _tag: "Conflict", reason: "duplicate" });
    expect(outcome.docsAfterAtomicConflict.items).toHaveLength(1);
    expect(EffectArray.filter(outcome.atomicEvents, (e) => e.kind === "document").at(-1)).toEqual({
      kind: "document",
      ordinal: 0,
      disposition: "stopped",
      operation: "document.import",
      effect: "rejected",
      reason: "conflict.duplicate",
      key: "import:fakturoid:document:1001",
    });
    expect(EffectArray.filter(outcome.atomicEvents, (e) => e.kind === "payment")).toEqual([
      { kind: "payment", ordinal: 0, disposition: "pending" },
    ]);

    expect(outcome.err).toMatchObject({ _tag: "Conflict", reason: "duplicate" });
    expect(outcome.firstOuterReplayed).toBe(false);

    const docEvents = EffectArray.filter(outcome.firstEvents, (e) => e.kind === "document");
    const issuedId = outcome.legacyIssued.id;

    // Never skipped; stopped on document.edit with conflict.duplicate.
    expect(EffectArray.some(docEvents, (e) => e.disposition === "skipped")).toBe(false);
    expect(docEvents.at(-1)).toEqual({
      kind: "document",
      ordinal: 0,
      disposition: "stopped",
      operation: "document.edit",
      effect: "rejected",
      reason: "conflict.duplicate",
      key: "import:fakturoid:edit:1001",
      recordId: issuedId,
    });

    // Payment was untouched and remains pending.
    expect(EffectArray.filter(outcome.firstEvents, (e) => e.kind === "payment")).toEqual([
      { kind: "payment", ordinal: 0, disposition: "pending" },
    ]);

    // Resume replays legacy issuance with the SAME document ID, commits edit and payment, and never creates a duplicate.
    expect(outcome.allDocs.items).toHaveLength(2);
    expect(outcome.resumeOuterReplayed).toBe(false);
    const resumeDocEvents = EffectArray.filter(outcome.resumeEvents, (e) => e.kind === "document");
    expect(resumeDocEvents).toContainEqual({
      kind: "document",
      ordinal: 0,
      disposition: "in_progress",
      operation: "document.import",
      effect: "replayed",
      key: "import:fakturoid:document:1001",
      recordId: issuedId,
    });
    expect(resumeDocEvents.at(-1)).toEqual({
      kind: "document",
      ordinal: 0,
      disposition: "fulfilled",
      operation: "document.edit",
      effect: "committed",
      created: 0,
      key: "import:fakturoid:edit:1001",
      recordId: issuedId,
    });
    expect(
      EffectArray.filter(outcome.resumeEvents, (e) => e.kind === "payment").at(-1),
    ).toMatchObject({
      kind: "payment",
      ordinal: 0,
      disposition: "fulfilled",
      operation: "payment.record",
      effect: "committed",
      created: 1,
      key: "import:fakturoid:payment:1001:5001",
    });
  });

  test("preserves Unavailable dependency/retryAfter, stale cursor Invalid, Forbidden, and NotFound even if failure-observe fails", async () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "invoices.xml", content: INVOICE_XML },
        { name: "expenses.xml", content: EXPENSE_XML },
      ],
    });

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const documents = yield* Documents;
              const expenses = yield* Expenses;
              const payments = yield* Payments;

              // 1. Exchange-rate outage on document.import.
              const fxObs = collectObserver();
              const fxErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  observe: fxObs.observe,
                }).pipe(
                  Effect.provideService(Documents, {
                    ...documents,
                    importHistorical: () =>
                      Effect.fail(
                        Unavailable.make({ dependency: "exchange_rates", retryAfterSeconds: 45 }),
                      ),
                  }),
                ),
              );

              // 2. Database outage on expense.record where failure-observe also fails: original error still preserved.
              const dbErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  include: { contacts: true, documents: false, expenses: true, payments: false },
                  observe: (event) =>
                    event.disposition === "stopped"
                      ? Effect.fail(Unavailable.make({ dependency: "blob_storage" }))
                      : Effect.void,
                }).pipe(
                  Effect.provideService(Expenses, {
                    ...expenses,
                    record: () =>
                      Effect.fail(
                        Unavailable.make({ dependency: "database", retryAfterSeconds: 10 }),
                      ),
                  }),
                ),
              );

              // 3. Post-record Invalid on payment.record is fatal (never skipped).
              const paymentInvalidObs = collectObserver();
              const paymentInvalidErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  include: { contacts: true, documents: false, expenses: true, payments: true },
                  observe: paymentInvalidObs.observe,
                }).pipe(
                  Effect.provideService(Payments, {
                    ...payments,
                    record: () =>
                      Effect.fail(
                        Invalid.make({
                          issues: [{ path: ["paidOn"], code: "request.malformed" }],
                        }),
                      ),
                  }),
                ),
              );

              // 4. Forbidden & NotFound mapping.
              const forbiddenObs = collectObserver();
              const forbiddenErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  include: { contacts: true, documents: false, expenses: false, payments: false },
                  observe: forbiddenObs.observe,
                }).pipe(
                  Effect.provideService(Contacts, {
                    ...contacts,
                    findByIco: () => Effect.fail(Forbidden.make({ action: "contact.read" })),
                  }),
                ),
              );

              const seededBuyer = yield* contacts.findByIco(owner, "25596641");
              const firstDoc = bundle.documents[0];
              if (seededBuyer === null || firstDoc === undefined) {
                return yield* Effect.die("expected seeded buyer and document");
              }
              yield* seedLegacyIssuedDocument(owner, bundle.provider, firstDoc, seededBuyer.id);
              const notFoundObs = collectObserver();
              const notFoundErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  include: { contacts: true, documents: true, expenses: false, payments: false },
                  observe: notFoundObs.observe,
                }).pipe(
                  Effect.provideService(Documents, {
                    ...documents,
                    get: () =>
                      Effect.fail(NotFound.make({ entity: "Document", id: "doc-missing" })),
                  }),
                ),
              );

              return {
                fxErr,
                fxEvents: fxObs.events,
                dbErr,
                paymentInvalidErr,
                paymentInvalidEvents: paymentInvalidObs.events,
                forbiddenErr,
                forbiddenEvents: forbiddenObs.events,
                notFoundErr,
                notFoundEvents: notFoundObs.events,
              };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(outcome.fxErr).toMatchObject({
      _tag: "Unavailable",
      dependency: "exchange_rates",
      retryAfterSeconds: 45,
    });
    expect(outcome.fxEvents.at(-1)).toEqual({
      kind: "document",
      ordinal: 0,
      disposition: "stopped",
      operation: "document.import",
      effect: "unknown",
      reason: "unavailable.exchange_rates",
      retryAfterSeconds: 45,
      key: "import:fakturoid:document:1001",
    });

    expect(outcome.dbErr).toMatchObject({
      _tag: "Unavailable",
      dependency: "database",
      retryAfterSeconds: 10,
    });

    expect(outcome.paymentInvalidErr).toMatchObject({
      _tag: "Invalid",
      issues: [{ path: ["paidOn"], code: "request.malformed" }],
    });
    expect(outcome.paymentInvalidEvents.at(-1)).toEqual({
      kind: "payment",
      ordinal: 0,
      disposition: "stopped",
      operation: "payment.record",
      effect: "rejected",
      reason: "request.malformed",
      key: "import:fakturoid:expense-payment:exp:3001:6001",
    });

    expect(outcome.forbiddenErr).toMatchObject({ _tag: "Forbidden", action: "contact.read" });
    expect(outcome.forbiddenEvents.at(-1)).toEqual({
      kind: "contact",
      ordinal: 0,
      disposition: "stopped",
      operation: "contact.lookup",
      effect: "rejected",
      reason: "forbidden",
    });

    expect(outcome.notFoundErr).toMatchObject({ _tag: "NotFound", entity: "Document" });
    expect(outcome.notFoundEvents.at(-1)).toMatchObject({
      kind: "document",
      ordinal: 0,
      disposition: "stopped",
      operation: "document.get",
      effect: "rejected",
      reason: "not_found",
    });
  });

  test("isolates RequestOutcome per operation across historical alias probe, replayed invoice, and fresh expense", async () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        {
          name: "contacts.xml",
          content: `<subjects><subject><id>b</id><name>Trading Name</name>
            <country>DE</country><registration_no>27074358</registration_no></subject></subjects>`,
        },
        {
          name: "invoices.xml",
          content: `<invoices><invoice><id>101</id><number>2025-0001</number>
            <subject_id>b</subject_id><issued_on>2025-01-02</issued_on><currency>CZK</currency>
            <lines><line><name>Service</name><quantity>1</quantity><unit_price>100</unit_price>
            <vat_rate>21</vat_rate></line></lines></invoice></invoices>`,
        },
        {
          name: "expenses.xml",
          content: `<expenses><expense><id>301</id><subject_id>b</subject_id>
            <supplier_name>Trading Name</supplier_name><issued_on>2025-01-02</issued_on>
            <currency>CZK</currency><total>100</total></expense></expenses>`,
        },
      ],
    });

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const original = yield* contacts.save(owner, {
                name: "Legal Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              // Seed historical invoice under legacy IČO match, leaving expense 301 fresh.
              yield* executeImportBundle({
                caller: owner,
                bundle: {
                  ...bundle,
                  contacts: EffectArray.map(bundle.contacts, (c) => ({ ...c, ico: "27074358" })),
                  expenses: [],
                },
              });

              // Mixed run: alias probe (lookup) + replayed invoice (replay) + fresh expense (commit).
              const mixedObs = collectObserver();
              const mixedOuter = yield* makeRequestOutcome;
              yield* executeImportBundle({
                caller: owner,
                bundle,
                observe: mixedObs.observe,
              }).pipe(Effect.provideService(RequestOutcome, mixedOuter));
              const mixedOuterReplayed = yield* mixedOuter.replayed;

              // Pure replay run: alias probe + replayed invoice + replayed expense -> outer marked replayed.
              const replayObs = collectObserver();
              const replayOuter = yield* makeRequestOutcome;
              yield* executeImportBundle({
                caller: owner,
                bundle,
                observe: replayObs.observe,
              }).pipe(Effect.provideService(RequestOutcome, replayOuter));
              const replayOuterReplayed = yield* replayOuter.replayed;

              // Pure lookup run (matched contact only, 0 writes, 0 replays) -> outer NOT marked replayed.
              const firstContact = bundle.contacts[0];
              if (firstContact === undefined) return yield* Effect.die("expected contact");
              const lookupOuter = yield* makeRequestOutcome;
              yield* executeImportBundle({
                caller: owner,
                bundle: {
                  ...bundle,
                  contacts: [{ ...firstContact, ico: "27074358" }],
                  documents: [],
                  expenses: [],
                },
              }).pipe(Effect.provideService(RequestOutcome, lookupOuter));
              const lookupOuterReplayed = yield* lookupOuter.replayed;

              return {
                original,
                mixedEvents: mixedObs.events,
                mixedOuterReplayed,
                replayEvents: replayObs.events,
                replayOuterReplayed,
                lookupOuterReplayed,
              };
            }),
          );
        }),
        { registry },
      ),
    );

    // Mixed run: alias probe + replayed invoice + fresh expense -> not a request replay.
    expect(outcome.mixedOuterReplayed).toBe(false);
    // Alias probe (matched) + noop document.edit lack full-request replay proof -> not marked replayed.
    expect(outcome.replayOuterReplayed).toBe(false);
    expect(outcome.lookupOuterReplayed).toBe(false);

    // Mixed run cleanly separates lookup match, invoice replay, and fresh expense commit.
    expect(outcome.mixedEvents).toContainEqual({
      kind: "contact",
      ordinal: 0,
      disposition: "fulfilled",
      operation: "contact.probe",
      effect: "matched",
      recordId: outcome.original.id,
    });
    expect(outcome.mixedEvents).toContainEqual(
      expect.objectContaining({
        kind: "document",
        ordinal: 0,
        disposition: "fulfilled",
        operation: "document.import",
        effect: "replayed",
        key: "import:fakturoid:document:101",
      }),
    );
    expect(outcome.mixedEvents).toContainEqual(
      expect.objectContaining({
        kind: "expense",
        ordinal: 0,
        disposition: "fulfilled",
        operation: "expense.record",
        effect: "committed",
        key: "import:fakturoid:expense:301",
      }),
    );

    // Pure replay run marks both document and expense as replayed with zero commits
    // and never emits a keyed started event for the already-proven cached document replay.
    expect(EffectArray.some(outcome.replayEvents, (e) => e.effect === "committed")).toBe(false);
    expect(
      EffectArray.filter(
        outcome.replayEvents,
        (e) => e.operation === "document.import" && e.effect === "started",
      ),
    ).toEqual([]);
    expect(
      EffectArray.map(
        EffectArray.filter(outcome.replayEvents, (e) => e.effect === "replayed"),
        (e) => e.operation,
      ),
    ).toEqual(["document.import", "expense.record"]);
  });

  test("accounts for legacy cancelled invoices (replayed), cancelled proformas (noop), and paid cancel conflicts", async () => {
    const unpaidCancelledInvoiceXml = Str.replace(
      Str.replace(INVOICE_XML, "<status>paid</status>", "<status>cancelled</status>"),
      PAYMENTS_XML_RE,
      "",
    );
    const unpaidCancelledProformaXml = Fn.pipe(
      unpaidCancelledInvoiceXml,
      Str.replace("<id>1001</id>", "<id>1003</id>"),
      Str.replace(
        "<document_type>invoice</document_type>",
        "<document_type>proforma</document_type>",
      ),
      Str.replace("<number>2025-0042</number>", "<number>2025-PF01</number>"),
    );
    const paidCancelledXml = Fn.pipe(
      INVOICE_XML,
      Str.replace("<id>1001</id>", "<id>1002</id>"),
      Str.replace("<number>2025-0042</number>", "<number>2025-0043</number>"),
      Str.replace("<status>paid</status>", "<status>cancelled</status>"),
      Str.replace("<id>5001</id>", "<id>5002</id>"),
    );

    const unpaidBundle = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "invoices.xml", content: unpaidCancelledInvoiceXml },
      ],
    }).bundle;
    const proformaBundle = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "proformas.xml", content: unpaidCancelledProformaXml },
      ],
    }).bundle;
    const paidBundle = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "invoices.xml", content: paidCancelledXml },
      ],
    }).bundle;

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const buyer = yield* contacts.findByIco(owner, "25596641");
              const uDoc = unpaidBundle.documents[0];
              const pfDoc = proformaBundle.documents[0];
              const pDoc = paidBundle.documents[0];
              if (
                buyer === null ||
                uDoc === undefined ||
                pfDoc === undefined ||
                pDoc === undefined
              ) {
                return yield* Effect.die("expected seeded buyer and documents");
              }
              // Seed pre-upgrade Documents.issue records to exercise legacy cancel reconciliation.
              yield* seedLegacyIssuedDocument(owner, unpaidBundle.provider, uDoc, buyer.id);
              yield* seedLegacyIssuedDocument(owner, proformaBundle.provider, pfDoc, buyer.id);
              yield* seedLegacyIssuedDocument(owner, paidBundle.provider, pDoc, buyer.id);

              const u1 = collectObserver();
              yield* executeImportBundle({
                caller: owner,
                bundle: unpaidBundle,
                observe: u1.observe,
              });
              const u2 = collectObserver();
              const u2Outer = yield* makeRequestOutcome;
              yield* executeImportBundle({
                caller: owner,
                bundle: unpaidBundle,
                observe: u2.observe,
              }).pipe(Effect.provideService(RequestOutcome, u2Outer));
              const u2Replayed = yield* u2Outer.replayed;

              const pf1 = collectObserver();
              yield* executeImportBundle({
                caller: owner,
                bundle: proformaBundle,
                observe: pf1.observe,
              });
              const pf2 = collectObserver();
              const pf2Outer = yield* makeRequestOutcome;
              yield* executeImportBundle({
                caller: owner,
                bundle: proformaBundle,
                observe: pf2.observe,
              }).pipe(Effect.provideService(RequestOutcome, pf2Outer));
              const pf2Replayed = yield* pf2Outer.replayed;

              const p1 = collectObserver();
              const p1Err = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle: paidBundle,
                  observe: p1.observe,
                }),
              );

              return {
                u1: u1.events,
                u2: u2.events,
                u2Replayed,
                pf1: pf1.events,
                pf2: pf2.events,
                pf2Replayed,
                p1: p1.events,
                p1Err,
              };
            }),
          );
        }),
        { registry },
      ),
    );

    // VAT-payer cancelled invoice generates a credit note (created: 1) and stays issued, so run 2 replays document.cancel.
    expect(EffectArray.filter(outcome.u1, (e) => e.operation === "document.cancel")).toEqual([
      expect.objectContaining({
        kind: "document",
        ordinal: 0,
        disposition: "in_progress",
        operation: "document.cancel",
        effect: "started",
        key: "import:fakturoid:cancel:1001",
      }),
      expect.objectContaining({
        kind: "document",
        ordinal: 0,
        disposition: "fulfilled",
        operation: "document.cancel",
        effect: "committed",
        created: 1,
        key: "import:fakturoid:cancel:1001",
      }),
    ]);
    expect(EffectArray.filter(outcome.u2, (e) => e.operation === "document.cancel")).toEqual([
      expect.objectContaining({
        kind: "document",
        ordinal: 0,
        disposition: "in_progress",
        operation: "document.cancel",
        effect: "started",
        key: "import:fakturoid:cancel:1001",
      }),
      expect.objectContaining({
        kind: "document",
        ordinal: 0,
        disposition: "fulfilled",
        operation: "document.cancel",
        effect: "replayed",
        key: "import:fakturoid:cancel:1001",
      }),
    ]);
    expect(
      EffectArray.filter(outcome.u2, (e) => e.operation === "document.cancel").at(-1)?.created,
    ).toBeUndefined();
    // Lookup-matched contacts and noop edits are not whole-request replay proof.
    expect(outcome.u2Replayed).toBe(false);

    // Cancelled proforma generates no credit note (created: 0) and transitions to status "cancelled", so run 2 is noop.
    expect(
      EffectArray.filter(outcome.pf1, (e) => e.operation === "document.cancel").at(-1),
    ).toMatchObject({
      disposition: "fulfilled",
      effect: "committed",
      created: 0,
      key: "import:fakturoid:cancel:1003",
    });
    expect(EffectArray.filter(outcome.pf2, (e) => e.operation === "document.cancel")).toEqual([
      expect.objectContaining({
        kind: "document",
        ordinal: 0,
        disposition: "fulfilled",
        operation: "document.cancel",
        effect: "noop",
        key: "import:fakturoid:cancel:1003",
      }),
    ]);
    expect(outcome.pf2Replayed).toBe(false);

    // Core rejects cancelling a paid invoice: payment already fulfilled, document stops on document.cancel.
    expect(outcome.p1Err).toMatchObject({ _tag: "Conflict", reason: "illegal_transition" });
    expect(EffectArray.filter(outcome.p1, (e) => e.kind === "payment").at(-1)).toMatchObject({
      disposition: "fulfilled",
      operation: "payment.record",
      effect: "committed",
      key: "import:fakturoid:payment:1002:5002",
    });
    expect(
      EffectArray.filter(outcome.p1, (e) => e.operation === "document.cancel").at(-1),
    ).toMatchObject({
      disposition: "stopped",
      effect: "rejected",
      reason: "conflict.illegal_transition",
      key: "import:fakturoid:cancel:1002",
    });
  });

  test("operation and reason fields never leak private export sentinels", async () => {
    const sentinels = [
      "SENTINEL_CONTACT_NAME",
      "SENTINEL_EXT_ID_999",
      "SENTINEL_DOC_NUM",
      "SENTINEL_NOTE_SECRET",
    ];
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        {
          name: "contacts.xml",
          content: `<subjects>
            <subject><id>SENTINEL_EXT_ID_999</id><name>SENTINEL_CONTACT_NAME</name>
              <registration_no>BADICO</registration_no><private_note>SENTINEL_NOTE_SECRET</private_note></subject>
          </subjects>`,
        },
        {
          name: "invoices.xml",
          content: `<invoices><invoice><id>SENTINEL_EXT_ID_999</id><number>SENTINEL_DOC_NUM</number>
            <subject_id>SENTINEL_EXT_ID_999</subject_id><issued_on>2025-05-10</issued_on><currency>CZK</currency>
            <lines><line><name>SENTINEL_NOTE_SECRET</name><quantity>1</quantity><unit_price>100</unit_price><vat_rate>21</vat_rate></line></lines>
          </invoice></invoices>`,
        },
      ],
    });

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const obs = collectObserver();
              yield* executeImportBundle({ caller: owner, bundle, observe: obs.observe });
              return obs.events;
            }),
          );
        }),
        { registry },
      ),
    );

    for (const event of outcome) {
      for (const sentinel of sentinels) {
        expect(event.operation ?? "").not.toContain(sentinel);
        expect(event.reason ?? "").not.toContain(sentinel);
      }
    }
  });

  test("pendingImportItems returns the exact ordered pending selection for default, partial, and piped calls", () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "invoices.xml", content: INVOICE_XML },
        { name: "expenses.xml", content: EXPENSE_XML },
      ],
    });

    expect(pendingImportItems(bundle)).toEqual([
      { kind: "contact", ordinal: 0, disposition: "pending" },
      { kind: "contact", ordinal: 1, disposition: "pending" },
      { kind: "document", ordinal: 0, disposition: "pending" },
      { kind: "expense", ordinal: 0, disposition: "pending" },
      { kind: "payment", ordinal: 0, disposition: "pending" },
      { kind: "payment", ordinal: 1, disposition: "pending" },
    ]);

    const withoutDocs = { contacts: true, documents: false, expenses: true, payments: true };
    const expectedWithoutDocs: ReadonlyArray<ImportEvent> = [
      { kind: "contact", ordinal: 0, disposition: "pending" },
      { kind: "contact", ordinal: 1, disposition: "pending" },
      { kind: "expense", ordinal: 0, disposition: "pending" },
      { kind: "payment", ordinal: 0, disposition: "pending" },
    ];
    expect(pendingImportItems(bundle, withoutDocs)).toEqual(expectedWithoutDocs);
    expect(Fn.pipe(bundle, pendingImportItems(withoutDocs))).toEqual(expectedWithoutDocs);
    expect(pendingImportItems(bundle, undefined)).toEqual(pendingImportItems(bundle));
  });

  test("read and replay-only probe outages report rejected (not unknown) and preserve retryAfterSeconds", async () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "invoices.xml", content: INVOICE_XML },
      ],
    });
    const aliasBundle = inspectImportFiles({
      provider: "fakturoid",
      files: [
        {
          name: "contacts.xml",
          content: `<subjects><subject><id>b</id><name>Trading Name</name>
            <country>DE</country><registration_no>27074358</registration_no></subject></subjects>`,
        },
        {
          name: "invoices.xml",
          content: `<invoices><invoice><id>101</id><number>2025-0001</number>
            <subject_id>b</subject_id><issued_on>2025-01-02</issued_on><currency>CZK</currency>
            <lines><line><name>Service</name><quantity>1</quantity><unit_price>100</unit_price>
            <vat_rate>21</vat_rate></line></lines></invoice></invoices>`,
        },
      ],
    }).bundle;

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const documents = yield* Documents;
              const expenses = yield* Expenses;

              // 1. contact.lookup Unavailable -> effect: "rejected" with retryAfterSeconds.
              const lookupObs = collectObserver();
              const lookupErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  include: { contacts: true, documents: false, expenses: false, payments: false },
                  observe: lookupObs.observe,
                }).pipe(
                  Effect.provideService(Contacts, {
                    ...contacts,
                    findByIco: () =>
                      Effect.fail(
                        Unavailable.make({ dependency: "database", retryAfterSeconds: 12 }),
                      ),
                  }),
                ),
              );

              // 2. contact.probe Unavailable -> effect: "rejected" with retryAfterSeconds.
              yield* contacts.save(owner, {
                name: "Legal Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              const probeObs = collectObserver();
              const probeErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle: aliasBundle,
                  observe: probeObs.observe,
                }).pipe(
                  Effect.provideService(Documents, {
                    ...documents,
                    importHistorical: () =>
                      Effect.fail(
                        Unavailable.make({ dependency: "database", retryAfterSeconds: 15 }),
                      ),
                  }),
                ),
              );

              // 3. document.get Unavailable on legacy replay -> effect: "rejected" with retryAfterSeconds.
              const seededBuyer = yield* contacts.findByIco(owner, "25596641");
              const firstDoc = bundle.documents[0];
              if (seededBuyer === null || firstDoc === undefined) {
                return yield* Effect.die("expected seeded buyer and document");
              }
              yield* seedLegacyIssuedDocument(owner, bundle.provider, firstDoc, seededBuyer.id);
              const getObs = collectObserver();
              const getErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  include: { contacts: true, documents: true, expenses: false, payments: false },
                  observe: getObs.observe,
                }).pipe(
                  Effect.provideService(Documents, {
                    ...documents,
                    get: () =>
                      Effect.fail(
                        Unavailable.make({ dependency: "database", retryAfterSeconds: 20 }),
                      ),
                  }),
                ),
              );

              // 4. Replay-only fallback on contact.save Unavailable -> effect: "rejected".
              const fallbackContactBundle = inspectImportFiles({
                provider: "fakturoid",
                files: [
                  {
                    name: "contacts.xml",
                    content: `<subjects><subject><id>c-fb</id><name>Fallback GmbH</name>
                      <country>DE</country><registration_no>27082440</registration_no></subject></subjects>`,
                  },
                ],
              }).bundle;
              yield* executeImportBundle({
                caller: owner,
                bundle: {
                  ...fallbackContactBundle,
                  contacts: EffectArray.map(fallbackContactBundle.contacts, (c) => ({
                    ...c,
                    ico: "27082440",
                    note: "old-mismatch",
                  })),
                },
              });
              let contactSaveCalls = 0;
              const contactFallbackObs = collectObserver();
              const contactFallbackErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle: {
                    ...fallbackContactBundle,
                    contacts: EffectArray.map(fallbackContactBundle.contacts, (c) => ({
                      ...c,
                      previousRegistration: { ico: "27082440", note: "old-mismatch" },
                    })),
                  },
                  observe: contactFallbackObs.observe,
                }).pipe(
                  Effect.provideService(Contacts, {
                    ...contacts,
                    findByIco: () => Effect.succeed(null),
                    save: (...args) => {
                      contactSaveCalls += 1;
                      return contactSaveCalls === 2
                        ? Effect.fail(
                            Unavailable.make({ dependency: "database", retryAfterSeconds: 7 }),
                          )
                        : contacts.save(...args);
                    },
                  }),
                ),
              );

              // 5. Replay-only fallback on expense.record Unavailable -> effect: "rejected".
              const fallbackExpenseBundle = inspectImportFiles({
                provider: "fakturoid",
                files: [
                  {
                    name: "expenses.xml",
                    content: `<expenses><expense><id>e-fb</id><supplier_name>Fallback GmbH</supplier_name>
                      <supplier_registration_no>27074358</supplier_registration_no>
                      <supplier_country>DE</supplier_country><issued_on>2025-01-02</issued_on>
                      <total>100</total></expense></expenses>`,
                  },
                ],
              }).bundle;
              yield* executeImportBundle({
                caller: owner,
                bundle: {
                  ...fallbackExpenseBundle,
                  expenses: EffectArray.map(fallbackExpenseBundle.expenses, (e) => ({
                    ...e,
                    supplierManual:
                      e.supplierManual !== undefined
                        ? { ...e.supplierManual, ico: "27074358" }
                        : undefined,
                    note: null,
                  })),
                },
              });
              let expenseRecordCalls = 0;
              const expenseFallbackObs = collectObserver();
              const expenseFallbackErr = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle: fallbackExpenseBundle,
                  observe: expenseFallbackObs.observe,
                }).pipe(
                  Effect.provideService(Expenses, {
                    ...expenses,
                    record: (...args) => {
                      expenseRecordCalls += 1;
                      return expenseRecordCalls === 2
                        ? Effect.fail(
                            Unavailable.make({ dependency: "database", retryAfterSeconds: 9 }),
                          )
                        : expenses.record(...args);
                    },
                  }),
                ),
              );

              return {
                lookupErr,
                lookupEvents: lookupObs.events,
                probeErr,
                probeEvents: probeObs.events,
                getErr,
                getEvents: getObs.events,
                contactFallbackErr,
                contactFallbackEvents: contactFallbackObs.events,
                expenseFallbackErr,
                expenseFallbackEvents: expenseFallbackObs.events,
              };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(outcome.lookupErr).toMatchObject({ _tag: "Unavailable", retryAfterSeconds: 12 });
    expect(outcome.lookupEvents.at(-1)).toEqual({
      kind: "contact",
      ordinal: 0,
      disposition: "stopped",
      operation: "contact.lookup",
      effect: "rejected",
      reason: "unavailable.database",
      retryAfterSeconds: 12,
    });

    expect(outcome.probeErr).toMatchObject({ _tag: "Unavailable", retryAfterSeconds: 15 });
    expect(outcome.probeEvents.at(-1)).toMatchObject({
      kind: "contact",
      ordinal: 0,
      disposition: "stopped",
      operation: "contact.probe",
      effect: "rejected",
      reason: "unavailable.database",
      retryAfterSeconds: 15,
    });

    expect(outcome.getErr).toMatchObject({ _tag: "Unavailable", retryAfterSeconds: 20 });
    expect(outcome.getEvents.at(-1)).toMatchObject({
      kind: "document",
      ordinal: 0,
      disposition: "stopped",
      operation: "document.get",
      effect: "rejected",
      reason: "unavailable.database",
      retryAfterSeconds: 20,
    });

    expect(outcome.contactFallbackErr).toMatchObject({ _tag: "Unavailable", retryAfterSeconds: 7 });
    expect(outcome.contactFallbackEvents.at(-1)).toEqual({
      kind: "contact",
      ordinal: 0,
      disposition: "stopped",
      operation: "contact.save",
      effect: "rejected",
      reason: "unavailable.database",
      retryAfterSeconds: 7,
      key: "import:fakturoid:contact:c-fb",
    });

    expect(outcome.expenseFallbackErr).toMatchObject({ _tag: "Unavailable", retryAfterSeconds: 9 });
    expect(outcome.expenseFallbackEvents.at(-1)).toEqual({
      kind: "expense",
      ordinal: 0,
      disposition: "stopped",
      operation: "expense.record",
      effect: "rejected",
      reason: "unavailable.database",
      retryAfterSeconds: 9,
      key: "import:fakturoid:expense:e-fb",
    });
  });

  test("accounts for auto-issued payment tax documents in created count on paid VAT proforma", async () => {
    const proformaXml = Str.replace(
      INVOICE_XML,
      "<document_type>invoice</document_type>",
      "<document_type>proforma</document_type>",
    );
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        {
          name: "subjects.xml",
          content: `<subjects><subject>
            <id>101</id><type>customer</type><name>Fresh Buyer s.r.o.</name>
            <street>Vodičkova 12</street><city>Praha</city><zip>11000</zip>
            <country>CZ</country><registration_no>27074358</registration_no>
            <vat_no>CZ27074358</vat_no><email>fakturace@freshbuyer.cz</email>
          </subject></subjects>`,
        },
        { name: "proformas.xml", content: proformaXml },
      ],
    });

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const documents = yield* Documents;
              const obs = collectObserver();
              const result = yield* executeImportBundle({
                caller: owner,
                bundle,
                observe: obs.observe,
              });
              const docs = yield* documents.list(owner, {});
              return { result, events: obs.events, docs };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(outcome.docs.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "proforma" }),
        expect.objectContaining({ kind: "payment_tax_document" }),
      ]),
    );
    const committed = EffectArray.filter(outcome.events, (e) => e.effect === "committed");
    expect(EffectArray.map(committed, (e) => [e.operation, e.created])).toEqual([
      ["contact.save", 1],
      ["document.import", 1],
      ["payment.record", 2],
    ]);
    const totalCreated = EffectArray.reduce(committed, 0, (sum, e) => sum + (e.created ?? 0));
    expect(totalCreated).toBe(4);
  });

  test("restricts whole-request replay to proven full replays and excludes warnings, skipped, blocked, matched, and mixed rows", async () => {
    const csvContacts = inspectImportFiles({
      provider: "other",
      files: [
        {
          name: "rows.csv",
          content: "name;email\nFirst;first@example.test\nSecond;second@example.test",
        },
      ],
    }).bundle;
    const oneCsvContact = { ...csvContacts, contacts: csvContacts.contacts.slice(0, 1) };

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const runReplayCheck = (bundle: ImportBundle) =>
                Effect.gen(function* () {
                  const outer = yield* makeRequestOutcome;
                  yield* executeImportBundle({ caller: owner, bundle }).pipe(
                    Effect.provideService(RequestOutcome, outer),
                  );
                  return yield* outer.replayed;
                });

              // Seed the two CSV contacts.
              const initialReplayed = yield* runReplayCheck(csvContacts);
              // 1. Pure proven replay of all selected items -> true.
              const fullReplay = yield* runReplayCheck(csvContacts);

              // 2. Replayed contact + parser warning -> false.
              const withParserWarning = yield* runReplayCheck({
                ...oneCsvContact,
                warnings: [
                  {
                    entity: "document",
                    externalId: "bad-isdoc",
                    code: "document.unsupported_type",
                    message: "Unsupported document type",
                  },
                ],
              });

              // 3. Replayed contact + skipped invalid contact -> false.
              const badContact = inspectImportFiles({
                provider: "fakturoid",
                files: [
                  {
                    name: "contacts.xml",
                    content:
                      "<subjects><subject><id>bad-1</id><name>Bad</name><registration_no>GB123</registration_no></subject></subjects>",
                  },
                ],
              }).bundle.contacts[0];
              if (badContact === undefined) return yield* Effect.die("expected bad contact");
              const withSkipped = yield* runReplayCheck({
                ...oneCsvContact,
                contacts: [...oneCsvContact.contacts, badContact],
              });

              // 4. Replayed contact + blocked document (missing contact) -> false.
              const missingContactDoc = inspectImportFiles({
                provider: "fakturoid",
                files: [{ name: "invoices.xml", content: INVOICE_XML }],
              }).bundle.documents[0];
              if (missingContactDoc === undefined) return yield* Effect.die("expected doc");
              const withBlocked = yield* runReplayCheck({
                ...oneCsvContact,
                documents: [{ ...missingContactDoc, contactExternalId: "missing-999" }],
              });

              // 5. Replayed contact + lookup-matched existing workspace contact -> false.
              const existingIcoContact = inspectImportFiles({
                provider: "fakturoid",
                files: [{ name: "contacts.xml", content: SUBJECTS_XML }],
              }).bundle.contacts[0];
              if (existingIcoContact === undefined) return yield* Effect.die("expected contact");
              const withLookupMatched = yield* runReplayCheck({
                ...oneCsvContact,
                contacts: [...oneCsvContact.contacts, existingIcoContact],
              });

              // 6. Pure proven replay of manual-supplier expense + expense payment -> true.
              const expenseWithPayment = inspectImportFiles({
                provider: "fakturoid",
                files: [
                  {
                    name: "expenses.xml",
                    content: Str.replace(
                      EXPENSE_XML,
                      "<subject_id>202</subject_id>",
                      "<supplier_name>Cloud Hosting a.s.</supplier_name>",
                    ),
                  },
                ],
              }).bundle;
              const expInitial = yield* runReplayCheck(expenseWithPayment);
              const expFullReplay = yield* runReplayCheck(expenseWithPayment);

              return {
                initialReplayed,
                fullReplay,
                withParserWarning,
                withSkipped,
                withBlocked,
                withLookupMatched,
                expInitial,
                expFullReplay,
              };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(outcome.initialReplayed).toBe(false);
    expect(outcome.fullReplay).toBe(true);
    expect(outcome.withParserWarning).toBe(false);
    expect(outcome.withSkipped).toBe(false);
    expect(outcome.withBlocked).toBe(false);
    expect(outcome.withLookupMatched).toBe(false);
    expect(outcome.expInitial).toBe(false);
    expect(outcome.expFullReplay).toBe(true);
  });

  test("emits runtime warning on ImportEvent before a subsequent fatal stop", async () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        {
          name: "contacts.xml",
          content: `<subjects>
            <subject><id>99</id><name>Bad ICO</name><registration_no>GB12345</registration_no><country>CZ</country></subject>
            <subject><id>101</id><name>Valid Buyer</name><registration_no>25596641</registration_no><country>CZ</country></subject>
          </subjects>`,
        },
        { name: "invoices.xml", content: INVOICE_XML },
      ],
    });

    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const documents = yield* Documents;
              const obs = collectObserver();
              const err = yield* Effect.flip(
                executeImportBundle({
                  caller: owner,
                  bundle,
                  observe: obs.observe,
                }).pipe(
                  Effect.provideService(Documents, {
                    ...documents,
                    importHistorical: () =>
                      Effect.fail(
                        Unavailable.make({ dependency: "database", retryAfterSeconds: 5 }),
                      ),
                  }),
                ),
              );
              return { err, events: obs.events };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(outcome.err).toMatchObject({ _tag: "Unavailable", dependency: "database" });
    expect(
      EffectArray.flatMap(outcome.events, (e) => (e.warning !== undefined ? [e.warning] : [])),
    ).toEqual([
      expect.objectContaining({
        entity: "contact",
        externalId: "99",
        contactName: "Bad ICO",
        code: "import.invalid",
      }),
    ]);
    expect(outcome.events.at(-1)).toMatchObject({
      kind: "document",
      ordinal: 0,
      disposition: "stopped",
      operation: "document.import",
      effect: "unknown",
      reason: "unavailable.database",
      retryAfterSeconds: 5,
    });
  });

  test("records already-proven saved-alias replays directly without a keyed started event", async () => {
    const contactFile = {
      name: "contacts.xml",
      content: `<subjects><subject><id>b</id><name>Trading Name</name>
        <country>DE</country><registration_no>27074358</registration_no></subject></subjects>`,
    };
    const bundle = inspectImportFiles({ provider: "fakturoid", files: [contactFile] }).bundle;
    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const contacts = yield* Contacts;
              const original = yield* contacts.save(owner, {
                name: "Legal Name",
                ico: "27074358",
                address: { country: "DE" },
              });
              const first = yield* executeImportBundle({ caller: owner, bundle });
              yield* contacts.save(owner, {
                id: original.id,
                expectedRevision: original.revision,
                name: "Trading Name",
              });
              const obs = collectObserver();
              const retry = yield* executeImportBundle({
                caller: owner,
                bundle,
                observe: obs.observe,
              });
              return { first, retry, events: obs.events };
            }),
          );
        }),
        { registry },
      ),
    );

    const aliasId = outcome.first.contactIdMap.get("b");
    expect(aliasId).toBeDefined();
    expect(outcome.retry.contactIdMap.get("b")).toBe(aliasId);
    expect(
      EffectArray.filter(outcome.events, (e) => e.effect === "started" && e.key !== undefined),
    ).toEqual([]);
    expect(outcome.events).toContainEqual({
      kind: "contact",
      ordinal: 0,
      disposition: "fulfilled",
      operation: "contact.save",
      effect: "replayed",
      key: "import:fakturoid:contact:b",
      recordId: aliasId,
    });
  });

  test("replays a pre-upgrade #877 Documents.issue(importNumber) import without duplicating the invoice", async () => {
    const { bundle } = inspectImportFiles({
      provider: "fakturoid",
      files: [
        { name: "contacts.xml", content: SUBJECTS_XML },
        { name: "invoices.xml", content: INVOICE_XML },
      ],
    });
    const outcome = ok(
      await runCore(
        account(),
        Effect.gen(function* () {
          const { owner } = yield* onboard(account(), "vat_payer");
          return yield* asCaller(
            owner,
            Effect.gen(function* () {
              const firstDoc = bundle.documents[0];
              if (firstDoc === undefined) return yield* Effect.die("expected document");
              const seededContacts = yield* executeImportBundle({
                caller: owner,
                bundle,
                include: { contacts: true, documents: false, expenses: false, payments: false },
              });
              const buyerId = seededContacts.contactIdMap.get(firstDoc.contactExternalId);
              if (buyerId === undefined) return yield* Effect.die("expected buyer");
              const preUpgrade = yield* seedLegacyIssuedDocument(
                owner,
                bundle.provider,
                firstDoc,
                buyerId,
                firstDoc.number,
              );
              const obs = collectObserver();
              const replayed = yield* executeImportBundle({
                caller: owner,
                bundle,
                include: { contacts: true, documents: true, expenses: false, payments: false },
                observe: obs.observe,
              });
              const docs = yield* (yield* Documents).list(owner, {});
              return { preUpgrade, replayed, docs, events: obs.events };
            }),
          );
        }),
        { registry },
      ),
    );

    expect(outcome.replayed.documentsImported).toBe(1);
    expect(outcome.docs.items).toHaveLength(1);
    expect(outcome.docs.items[0]?.id).toBe(outcome.preUpgrade.id);
    expect(outcome.docs.items[0]?.number).toBe("2025-0042");
    expect(outcome.events).toContainEqual(
      expect.objectContaining({
        kind: "document",
        ordinal: 0,
        operation: "document.import",
        effect: "replayed",
        recordId: outcome.preUpgrade.id,
      }),
    );
    expect(
      EffectArray.some(
        outcome.events,
        (e) => e.operation === "document.edit" && e.effect === "committed",
      ),
    ).toBe(false);
  });
});
