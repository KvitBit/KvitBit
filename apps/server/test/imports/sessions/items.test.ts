/** What a session saves, holds and matches (ADR 0019, rules I1 to I4). */
import { expect, test } from "bun:test";
import {
  Contacts,
  CurrencyCode,
  Documents,
  IsoDate,
  Payments,
  RequestKey,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import {
  ACME,
  expense,
  expenses,
  invoices,
  issue,
  issueTags,
  type Member,
  runSessions,
  subject,
  subjects,
  world,
} from "./support";

const czk = (amount: string) => ({
  amount: BigDecimal.normalize(BigDecimal.fromStringUnsafe(amount)),
  currency: CurrencyCode.make("CZK"),
});
/** An amount as the file writes it. */
const written = (amount: string) => ({
  amount: BigDecimal.fromStringUnsafe(amount),
  currency: CurrencyCode.make("CZK"),
});
const T = 30_000;

/** An invoice saved by hand before the import, with the customer the files name. */
const existingInvoice = Effect.fn("test.existingInvoice")(function* (
  caller: Member,
  source: { readonly number?: string; readonly requestKey?: string; readonly issuedOn?: string },
) {
  const contacts = yield* Contacts;
  const page = yield* contacts.search(caller, { text: "Acme", limit: 1 });
  const customer =
    page.items[0]?.id ??
    (yield* contacts.save(caller, {
      name: "Acme s.r.o.",
      ico: "25596641",
      address: { country: "CZ" },
    })).id;
  const documents = yield* Documents;
  const saved = yield* documents.issue(
    caller,
    {
      input: {
        kind: "invoice",
        contact: customer,
        lines: [
          {
            description: "Work",
            quantity: BigDecimal.fromStringUnsafe("1"),
            unit: undefined,
            unitPrice: BigDecimal.fromStringUnsafe("1000"),
            vat: "standard",
          },
        ],
        currency: CurrencyCode.make("CZK"),
        issuedOn: IsoDate.make(source.issuedOn ?? "2025-05-10"),
        taxableSupplyOn: undefined,
        due: { on: IsoDate.make("2025-05-24") },
        language: undefined,
        pricesIncludeVat: false,
        variableSymbol: undefined,
        orderNumber: undefined,
        note: undefined,
        paymentMethod: undefined,
        fx: undefined,
      },
    },
    source.requestKey === undefined
      ? undefined
      : { requestKey: RequestKey.make(source.requestKey) },
  );
  return source.number === undefined
    ? saved
    : yield* documents.edit(caller, saved.id, { number: source.number }, saved.revision);
});

const pay = Effect.fn("test.pay")(function* (
  caller: Member,
  document: Effect.Success<ReturnType<typeof existingInvoice>>["id"],
  amount: string,
  paidOn: string,
) {
  const { payment } = yield* (yield* Payments).record(caller, {
    target: { document },
    amount: czk(amount),
    paidOn: IsoDate.make(paidOn),
    method: "bank_transfer",
  });
  return payment;
});

test(
  "a clean import saves everything and closes",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, count, sql } = yield* world;
        const done = yield* imported(
          ACME,
          invoices(
            {
              id: "10",
              number: "A-1",
              payments: [{ id: "1", on: "2025-05-12", amount: "1210" }],
            },
            // The source lists both, so the same customer, total and date is no duplicate (I2).
            { id: "11", number: "A-2" },
          ),
          expenses(
            expense({
              id: "20",
              number: "E-1",
              payments: [{ id: "2", on: "2025-05-06", amount: "1210" }],
            }),
          ),
        );
        expect(done).toMatchObject({
          state: "completed",
          open: [],
          files: [],
          notAdded: [],
          total: 6,
          settled: 6,
          counts: {
            contact: { added: 1 },
            document: { added: 2 },
            expense: { added: 1 },
            payment: { added: 2 },
          },
        });
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(2);
        const paymentsCount = yield* count("payments");
        expect(paymentsCount).toBe(2);
        const sessionFilesCount = yield* count("import_session_files");
        expect(sessionFilesCount).toBe(0);
        const counters = yield* sql`select next_counter from numbering_counters`;
        expect(counters).toEqual([]);
        // The records carry the names now.
        const labels = yield* sql`select key from import_session_items where label is not null`;
        expect(labels).toEqual([]);
      }),
    ),
  T,
);

test(
  "I1: one bad row holds only what depends on it, and a correction finishes the rest",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, resolve, count } = yield* world;
        const held = yield* imported(
          ACME,
          invoices(
            {
              id: "10",
              number: "A-1",
              issuedOn: "2025-11-31",
              payments: [{ id: "1", on: "2025-12-12", amount: "1210" }],
            },
            { id: "11", number: "A-2" },
            { id: "12", number: "A-3", type: "correction" },
            { id: "13", number: "A-4", subject: "999" },
          ),
        );
        expect(held).toMatchObject({
          state: "review",
          counts: {
            contact: { added: 1 },
            document: { added: 1, held: 3 },
            payment: { held: 1 },
          },
        });
        expect(held.openUntil).not.toBeNull();
        expect(issue({ view: held, tag: "InvalidField" })).toMatchObject({
          item: { key: "document:10", number: "A-1", name: "Acme s.r.o." },
          field: "issuedOn",
          sourceValue: "2025-11-31",
          reason: "import.invalid_date",
          dependents: [{ key: "payment:10:1" }],
          sameProblem: [],
        });
        expect(issueTags(held)).toEqual(["InvalidField", "Unsupported", "Unsupported"]);
        const fixed = yield* resolve(held.id, [
          {
            _tag: "Edit",
            key: "document:10",
            edits: [{ field: "issuedOn", value: "2025-11-30" }],
          },
        ]);
        // The new date is fine, but it moved past the due date: that is the row's next issue.
        expect(issue({ view: fixed, tag: "InvalidField" })).toMatchObject({
          item: { key: "document:10", date: "2025-11-30" },
          field: "dueOn",
          sourceValue: "2025-05-24",
        });
        const added = yield* resolve(held.id, [
          { _tag: "Edit", key: "document:10", edits: [{ field: "dueOn", value: "2025-12-14" }] },
        ]);
        expect(added).toMatchObject({
          state: "review",
          counts: { document: { added: 2, held: 2 }, payment: { added: 1 } },
        });
        const done = yield* resolve(held.id, [
          { _tag: "Skip", key: "document:12" },
          { _tag: "Skip", key: "document:13" },
        ]);
        expect(done).toMatchObject({
          state: "completed",
          notAdded: [
            { item: { number: "A-3" }, outcome: "skipped" },
            { item: { number: "A-4" }, outcome: "skipped" },
          ],
        });
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(2);
      }),
    ),
  T,
);

test(
  "a held contact holds its invoices, and skipping it skips them",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, resolve, count } = yield* world;
        const held = yield* imported(
          subjects(
            subject({ id: "1", name: "", ico: "25596641" }),
            subject({ id: "2", name: "Beta" }),
          ),
          invoices({ id: "10", number: "A-1" }, { id: "11", number: "A-2", subject: "2" }),
        );
        expect(issue({ view: held, tag: "InvalidField" })).toMatchObject({
          item: { key: "contact:1" },
          field: "name",
          dependents: [{ key: "document:10" }],
        });
        expect(held.counts.document).toMatchObject({ added: 1, held: 1 });
        const done = yield* resolve(held.id, [{ _tag: "Skip", key: "contact:1" }]);
        expect(done).toMatchObject({
          state: "completed",
          counts: { contact: { added: 1, skipped: 1 }, document: { added: 1, skipped: 1 } },
        });
        const contactsCount = yield* count("contacts");
        expect(contactsCount).toBe(1);
      }),
    ),
  T,
);

test(
  "I2: a taken number pauses the invoice, and using the existing one changes nothing on it",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { caller, imported, resolve, count } = yield* world;
        const saved = yield* existingInvoice(caller, { number: "A-1", issuedOn: "2025-04-01" });
        const held = yield* imported(ACME, invoices({ id: "10", number: "A-1" }));
        expect(issue({ view: held, tag: "NumberTaken" })).toMatchObject({
          item: { key: "document:10" },
          imported: { id: null, number: "A-1", issuedOn: "2025-05-10", total: czk("1210") },
          existing: { id: saved.id, number: "A-1", issuedOn: "2025-04-01" },
          differences: ["issuedOn"],
          payments: [],
          canEditNumber: true,
        });
        const done = yield* resolve(held.id, [
          { _tag: "UseExisting", key: "document:10", document: saved.id, payments: [] },
        ]);
        expect(done).toMatchObject({
          state: "completed",
          notAdded: [
            { item: { key: "contact:1" }, outcome: "matched" },
            { item: { key: "document:10" }, outcome: "matched", record: { document: saved.id } },
          ],
        });
        const after = yield* (yield* Documents).get(caller, saved.id);
        expect(after.revision).toBe(saved.revision);
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(1);
      }),
    ),
  T,
);

test(
  "I2: a taken number can be corrected, and a free one is saved without a series",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { caller, imported, resolve, sessions, count } = yield* world;
        yield* existingInvoice(caller, { number: "A-1", issuedOn: "2025-04-01" });
        const held = yield* imported(ACME, invoices({ id: "10", number: "A-1" }));
        const toNumber = (value: string) =>
          ({ _tag: "Edit", key: "document:10", edits: [{ field: "number", value }] }) as const;
        const before = yield* count("import_session_items");
        const checked = yield* sessions.check(caller, held.id, [toNumber("A-1")]);
        expect(checked.results).toEqual([
          { key: "document:10", problem: { field: "number", reason: "import.number_taken" } },
        ]);
        const sessionItemsCount = yield* count("import_session_items");
        expect(sessionItemsCount).toBe(before);
        const rejected = yield* Effect.flip(resolve(held.id, [toNumber("A-1")]));
        expect(rejected).toMatchObject({ _tag: "Conflict", reason: "duplicate" });
        const done = yield* resolve(held.id, [toNumber(" A-1b ")]);
        expect(done.state).toBe("completed");
        const page = yield* (yield* Documents).list(caller, { limit: 10 });
        expect(new Set(Arr.map(page.items, ({ number }) => number))).toEqual(
          new Set(["A-1", "A-1b"]),
        );
      }),
    ),
  T,
);

test(
  "I2: the same customer, total and date under another number asks before it adds",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { caller, imported, resolve, count } = yield* world;
        const saved = yield* existingInvoice(caller, { number: "B-9" });
        const held = yield* imported(
          ACME,
          invoices(
            { id: "10", number: "A-1" },
            { id: "11", number: "A-2" },
            { id: "12", number: "A-3", price: "999" },
          ),
        );
        expect(issueTags(held)).toEqual(["PossibleDuplicate", "PossibleDuplicate"]);
        expect(issue({ view: held, tag: "PossibleDuplicate" })).toMatchObject({
          existing: { id: saved.id },
          differences: ["number"],
        });
        const next = yield* resolve(held.id, [{ _tag: "ImportSeparately", key: "document:10" }]);
        // The invoice this session has just added is no reason to hold the other one.
        expect(issue({ view: next, tag: "PossibleDuplicate" })).toMatchObject({
          item: { key: "document:11" },
          existing: { id: saved.id },
        });
        const done = yield* resolve(held.id, [
          { _tag: "UseExisting", key: "document:11", document: saved.id, payments: [] },
        ]);
        expect(done.state).toBe("completed");
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(3);
      }),
    ),
  T,
);

test(
  "I3: a later session recognises saved records after the request log has expired",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { imported, count, sql } = yield* world;
        const source = invoices({
          id: "10",
          number: "A-1",
          payments: [{ id: "1", on: "2025-05-12", amount: "500" }],
        });
        yield* imported(ACME, source);
        yield* sql`delete from request_log`;
        const again = yield* imported(ACME, source);
        expect(again).toMatchObject({
          state: "completed",
          counts: { contact: { matched: 1 }, document: { matched: 1 }, payment: { matched: 1 } },
        });
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(1);
        const paymentsCount = yield* count("payments");
        expect(paymentsCount).toBe(1);
      }),
    ),
  T,
);

test(
  "I3: an invoice an older importer saved under another number is corrected, never issued again",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { caller, imported, resolve, count, sessions } = yield* world;
        const legacy = yield* existingInvoice(caller, {
          requestKey: "import:fakturoid:document:10",
        });
        const holder = yield* existingInvoice(caller, { number: "A-1" });
        const held = yield* imported(ACME, invoices({ id: "10", number: "A-1" }));
        expect(issue({ view: held, tag: "SavedWithDifferentNumber" })).toMatchObject({
          item: { key: "document:10" },
          saved: { id: legacy.id, number: legacy.number },
          holder: { id: holder.id, number: "A-1" },
          sourceNumber: "A-1",
          possibleDuplicate: true,
          canEditNumber: true,
        });
        const taken = yield* sessions.check(caller, held.id, [
          { _tag: "ChangeSavedNumber", key: "document:10", number: "A-1" },
        ]);
        expect(taken.results[0]?.problem).toEqual({
          field: "number",
          reason: "import.number_taken",
        });
        const done = yield* resolve(held.id, [
          { _tag: "ChangeSavedNumber", key: "document:10", number: "A-1x" },
        ]);
        expect(done).toMatchObject({
          state: "completed",
          counts: { document: { matched: 1, added: 0 } },
        });
        const renamed = yield* (yield* Documents).get(caller, legacy.id);
        expect(renamed.number).toBe("A-1x");
        const documentsCount = yield* count("documents");
        expect(documentsCount).toBe(2);
      }),
    ),
  T,
);

test(
  "I3: the saved number can be kept",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { caller, imported, resolve } = yield* world;
        const legacy = yield* existingInvoice(caller, {
          requestKey: "import:fakturoid:document:10",
        });
        yield* existingInvoice(caller, { number: "A-1" });
        const held = yield* imported(
          ACME,
          invoices({
            id: "10",
            number: "A-1",
            payments: [{ id: "1", on: "2025-05-12", amount: "1210" }],
          }),
        );
        const done = yield* resolve(held.id, [{ _tag: "KeepSavedNumber", key: "document:10" }]);
        expect(done).toMatchObject({ state: "completed", counts: { payment: { added: 1 } } });
        const kept = yield* (yield* Documents).get(caller, legacy.id);
        expect(kept).toMatchObject({ number: legacy.number, settlement: "paid" });
      }),
    ),
  T,
);

test(
  "I4: payments split one to one against the existing invoice, and a changed split is refused",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { caller, imported, resolve, sessions, view } = yield* world;
        const saved = yield* existingInvoice(caller, { number: "A-1" });
        yield* pay(caller, saved.id, "300", "2025-05-12");
        const moved = yield* pay(caller, saved.id, "200", "2025-05-13");
        const held = yield* imported(
          ACME,
          invoices({
            id: "10",
            number: "A-1",
            payments: [
              { id: "1", on: "2025-05-12", amount: "300" },
              { id: "2", on: "2025-05-12", amount: "300" },
              { id: "3", on: "2025-05-20", amount: "200" },
            ],
          }),
        );
        const split = issue({ view: held, tag: "NumberTaken" });
        expect(Arr.map(split.payments, ({ key, effect }) => [key, effect])).toEqual([
          ["payment:10:1", "already_recorded"],
          ["payment:10:2", "add"],
          ["payment:10:3", "review"],
        ]);
        expect(split.outstandingAfter).toEqual(czk("410"));
        const using = (payments: ReadonlyArray<(typeof split.payments)[number]>) =>
          ({
            _tag: "UseExisting",
            key: "document:10",
            document: saved.id,
            payments: Arr.map(payments, ({ key, effect }) => ({ key, effect })),
          }) as const;
        // Somebody records the payment the person was told would be added.
        const extra = yield* pay(caller, saved.id, "300", "2025-05-12");
        const stale = yield* Effect.flip(resolve(held.id, [using(split.payments)]));
        expect(stale).toMatchObject({ _tag: "Conflict", reason: "revision_changed" });
        const shown = yield* view(held.id);
        expect(shown.revision).toBe(held.revision);
        yield* (yield* Payments).remove(caller, extra.id, "Typo");

        const review = yield* resolve(held.id, [using(split.payments)]);
        expect(review.counts.payment).toMatchObject({ alreadyRecorded: 1, added: 1, held: 1 });
        expect(issue({ view: review, tag: "AmbiguousPayment" })).toMatchObject({
          item: { key: "payment:10:3" },
          document: { id: saved.id, outstanding: czk("410") },
          imported: { amount: written("200"), paidOn: "2025-05-20" },
          existing: { id: moved.id, paidOn: "2025-05-13" },
          outstandingIfSeparate: czk("210"),
          overpaysBy: null,
        });
        const same = { _tag: "SamePayment", key: "payment:10:3", payment: moved.id } as const;
        const check = yield* sessions.check(caller, held.id, [same]);
        expect(check.results).toEqual([{ key: "payment:10:3", problem: null }]);
        const done = yield* resolve(held.id, [same]);
        expect(done).toMatchObject({
          state: "completed",
          counts: { payment: { alreadyRecorded: 2, added: 1 } },
        });
        const recorded = yield* (yield* Payments).listFor(caller, { document: saved.id });
        expect(recorded.length).toBe(3);
      }),
    ),
  T,
);

test(
  "I4: an overpayment is recorded only when the person repeats the amount shown",
  () =>
    runSessions(
      Effect.gen(function* () {
        const { caller, imported, resolve } = yield* world;
        const saved = yield* existingInvoice(caller, { number: "A-1" });
        yield* pay(caller, saved.id, "1000", "2025-05-12");
        const held = yield* imported(
          ACME,
          invoices({
            id: "10",
            number: "A-1",
            payments: [{ id: "1", on: "2025-05-20", amount: "500" }],
          }),
        );
        const review = yield* resolve(held.id, [
          {
            _tag: "UseExisting",
            key: "document:10",
            document: saved.id,
            payments: [{ key: "payment:10:1", effect: "review" }],
          },
        ]);
        expect(issue({ view: review, tag: "AmbiguousPayment" })).toMatchObject({
          existing: null,
          overpaysBy: czk("290"),
          outstandingIfSeparate: czk("0"),
        });
        const separate = { _tag: "SeparatePayment", key: "payment:10:1" } as const;
        const silent = yield* Effect.flip(resolve(held.id, [separate]));
        expect(silent).toMatchObject({ _tag: "Conflict", reason: "revision_changed" });
        const done = yield* resolve(held.id, [{ ...separate, overpaysBy: czk("290") }]);
        expect(done).toMatchObject({ state: "completed", counts: { payment: { added: 1 } } });
      }),
    ),
  T,
);
