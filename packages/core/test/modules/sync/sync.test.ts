/**
 * `Sync` (core-ports 4.11) on TestCore: the change feed and collection tags over the entries the
 * in-memory store records for real module writes (rule S8).
 */
import { describe, expect, test } from "bun:test";
import type {
  Caller,
  ChangeEntry,
  ChangeFeedPage,
  ChangeFeedQuery,
  ContactView,
  DocumentInput,
  Forbidden,
  MemberCaller,
  Role,
  SyncCollection,
  Unavailable,
} from "@kvitbit/domain/contract";
import {
  AttachmentId,
  ContactId,
  Contacts,
  CurrencyCode,
  Documents,
  ExpenseId,
  Expenses,
  Invalid,
  IsoDate,
  PaymentId,
  Payments,
  PriceList,
  PriceListItemInput,
  Sync,
  UserId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { AttachmentsTable } from "../../../src/modules/expenses/repo";
import { type PaymentRecord, PaymentsTable } from "../../../src/modules/payments/record";
import { makeSync } from "../../../src/modules/sync/live";
import { CoreStore, StoreUnavailable } from "../../../src/store/CoreStore";
import { MemoryTables } from "../../../src/store/tables";
import { account, asCaller, member, runCore, system } from "../../helpers";
import { failureOf, successOf } from "../contacts/harness";

const USER_B = UserId.make("01900000-0000-7000-8000-00000000c002");
const dec = (s: string) => BigDecimal.fromStringUnsafe(s);

const decodeId = Schema.decodeUnknownResult(Schema.Struct({ id: Schema.String }));
const idOf = <A>(view: A): string => Result.getOrThrow(decodeId(view)).id;
const contactIdOf = (view: ContactView) => ContactId.make(idOf(view));

/** Opens a Workspace as a fresh Account and returns its owner. */
const openWorkspace = (name: string, userId?: UserId) => {
  const opener = account(userId === undefined ? {} : { userId, email: `${name}@example.cz` });
  return asCaller(
    opener,
    Effect.flatMap(Workspaces, (ws) => ws.create(opener, { name })),
  );
};

const saveContact = (caller: Caller, name: string) =>
  Effect.flatMap(Contacts, (c) => c.save(caller, { name, billingEmails: ["fakturace@acme.cz"] }));

const invoiceInput = (contact: ContactId): DocumentInput => ({
  kind: "invoice",
  contact,
  lines: [{ description: "Konzultace", quantity: dec("2"), unitPrice: dec("1000") }],
  issuedOn: IsoDate.make("2026-11-23"),
});

const expenseInput = (contact: ContactId) => ({
  supplier: { contact },
  supplierDocumentNumber: "FV-2026-001",
  issuedOn: IsoDate.make("2026-11-20"),
  taxableSupplyOn: IsoDate.make("2026-11-19"),
  dueOn: IsoDate.make("2026-12-04"),
  currency: CurrencyCode.make("CZK"),
  total: dec("121.00"),
  vat: [{ treatment: "standard" as const, base: dec("100.00"), vat: dec("21.00") }],
  category: "software",
});

const feed = (caller: Caller, q?: ChangeFeedQuery) =>
  Effect.flatMap(Sync, (s) => s.changes(caller, q));

const tagOf = (caller: Caller, collection: SyncCollection) =>
  Effect.flatMap(Sync, (s) => s.collectionTag(caller, collection));

/** Every page from `cursor` on, following `nextCursor` until `hasMore` is false. */
const drain = (
  caller: Caller,
  q: ChangeFeedQuery,
  pages: ReadonlyArray<ChangeFeedPage> = [],
): Effect.Effect<ReadonlyArray<ChangeFeedPage>, Invalid | Forbidden | Unavailable, Sync> =>
  Effect.flatMap(feed(caller, q), (page) =>
    page.hasMore
      ? drain(caller, { ...q, cursor: page.nextCursor }, [...pages, page])
      : Effect.succeed([...pages, page]),
  );

const entriesOf = (changes: ReadonlyArray<ChangeEntry>, id: string) =>
  EffectArray.map(
    EffectArray.filter(changes, (e) => e.id === id),
    (e) => [e.collection, e.op, e.revision] as const,
  );

const cursorMismatch = Invalid.make({
  issues: [{ path: ["cursor"], code: "page.cursor_mismatch" }],
});

const roleIn = (owner: MemberCaller, role: Role, scopes: MemberCaller["scopes"] = "all") =>
  member(role, { workspaceId: owner.workspaceId, scopes });

describe("Sync.changes over module writes", () => {
  test("upserts for saves and archives, tombstones for expense removal and draft discard", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const owner = yield* openWorkspace("Alfa s.r.o.");
        return yield* asCaller(
          owner,
          Effect.gen(function* () {
            const contact = yield* saveContact(owner, "Acme s.r.o.");
            const contactId = contactIdOf(contact);
            yield* Effect.flatMap(Contacts, (c) =>
              c.save(owner, { id: contactId, expectedRevision: 1, note: "VIP" }),
            );
            const item = yield* Effect.flatMap(PriceList, (p) =>
              p.save(
                owner,
                PriceListItemInput.make({
                  name: "Konzultace",
                  unit: "hod",
                  unitPrice: dec("1500"),
                  currency: CurrencyCode.make("CZK"),
                  vat: "standard",
                }),
              ),
            );
            const expense = yield* Effect.flatMap(Expenses, (e) =>
              e.record(owner, expenseInput(contactId)),
            );
            const expenseId = ExpenseId.make(idOf(expense));
            yield* Effect.flatMap(Expenses, (e) => e.remove(owner, expenseId, 1));
            const draft = yield* Effect.flatMap(Documents, (d) =>
              d.createDraft(owner, invoiceInput(contactId)),
            );
            yield* Effect.flatMap(Documents, (d) => d.discardDraft(owner, draft.id, 1));
            yield* Effect.flatMap(Contacts, (c) => c.archive(owner, contactId));
            const page = yield* feed(owner, { limit: 100 });
            return { page, ids: { contactId, item: idOf(item), expenseId, draft: draft.id } };
          }),
        );
      }),
    );
    const { page, ids } = successOf(exit);
    expect(page.hasMore).toBe(false);
    expect(EffectArray.map(page.changes, (e) => e.seq)).toEqual(
      EffectArray.makeBy(page.changes.length, (i) => i + 1),
    );
    expect(entriesOf(page.changes, ids.contactId)).toEqual([
      ["contacts", "upsert", 1],
      ["contacts", "upsert", 2],
      ["contacts", "upsert", 3],
    ]);
    expect(entriesOf(page.changes, ids.item)).toEqual([["priceListItems", "upsert", 1]]);
    expect(entriesOf(page.changes, ids.expenseId)).toEqual([
      ["expenses", "upsert", 1],
      ["expenses", "delete", 2],
    ]);
    expect(entriesOf(page.changes, ids.draft)).toEqual([
      ["documents", "upsert", 1],
      ["documents", "delete", 1],
    ]);
  });

  test("a payment records the document it settles", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const owner = yield* openWorkspace("Alfa s.r.o.");
        return yield* asCaller(
          owner,
          Effect.gen(function* () {
            const contact = yield* saveContact(owner, "Acme s.r.o.");
            const doc = yield* Effect.flatMap(Documents, (d) =>
              d.issue(owner, { input: invoiceInput(contactIdOf(contact)) }),
            );
            const issued = yield* feed(owner, { collections: ["documents"], limit: 0 });
            yield* Effect.flatMap(Payments, (p) =>
              p.record(owner, { target: { document: doc.id } }),
            );
            const page = yield* feed(owner, {
              collections: ["documents"],
              cursor: issued.nextCursor,
            });
            return { doc: doc.id, page };
          }),
        );
      }),
    );
    const { doc, page } = successOf(exit);
    expect(EffectArray.map(page.changes, (e) => [e.id, e.op])).toEqual([[doc, "upsert"]]);
  });

  test("pages follow nextCursor until exhausted; limit 0 answers the head cursor", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const owner = yield* openWorkspace("Alfa s.r.o.");
        return yield* asCaller(
          owner,
          Effect.gen(function* () {
            for (const name of ["A", "B", "C", "D", "E"]) yield* saveContact(owner, name);
            const all = yield* feed(owner, { collections: ["contacts"], limit: 100 });
            const pages = yield* drain(owner, { collections: ["contacts"], limit: 2 });
            const head = yield* feed(owner, { collections: ["contacts"], limit: 0 });
            const caughtUp = yield* feed(owner, {
              collections: ["contacts"],
              cursor: head.nextCursor,
            });
            yield* saveContact(owner, "F");
            const next = yield* feed(owner, { collections: ["contacts"], cursor: head.nextCursor });
            return { all, pages, head, caughtUp, next };
          }),
        );
      }),
    );
    const { all, pages, head, caughtUp, next } = successOf(exit);
    expect(all.changes).toHaveLength(5);
    expect(EffectArray.map(pages, (p) => [p.changes.length, p.hasMore])).toEqual([
      [2, true],
      [2, true],
      [1, false],
    ]);
    const paged = EffectArray.flatMap(pages, (p) => [...p.changes]);
    expect(paged).toEqual([...all.changes]);
    expect(pages[0]?.nextCursor).toBe("1.2.0");
    expect(pages[2]?.nextCursor).toBe(all.nextCursor);
    expect(pages[0]?.viewTag).toBeUndefined();
    expect(pages[2]?.viewTag).toBe("6");
    expect(head).toEqual({
      changes: [],
      nextCursor: "1.5.6",
      hasMore: false,
      tag: "5.1.6",
      viewTag: "6",
    });
    expect(caughtUp).toEqual(head);
    expect(EffectArray.map(next.changes, (e) => [e.seq, e.op])).toEqual([[6, "upsert"]]);
    expect(next.nextCursor).toBe("1.6.7");
    expect(next.viewTag).toBe("7");
  });

  test("projection changes wake probes and advance without replaying feed entries", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const owner = yield* openWorkspace("Alfa s.r.o.");
        yield* asCaller(owner, saveContact(owner, "A"));
        const store = yield* CoreStore;
        const sync = yield* makeSync.pipe(
          Effect.provideService(CoreStore, {
            ...store,
            changes: {
              ...store.changes,
              snapshot: (workspaceId, collections) =>
                Effect.map(store.changes.snapshot(workspaceId, collections), (snapshot) => ({
                  ...snapshot,
                  viewTag: "2",
                })),
            },
          }),
        );
        return yield* asCaller(
          owner,
          Effect.gen(function* () {
            const probe = yield* sync.changes(owner, {
              collections: ["contacts"],
              cursor: "1.1.1",
              limit: 0,
            });
            const page = yield* sync.changes(owner, {
              collections: ["contacts"],
              cursor: "1.1.1",
            });
            return { probe, page };
          }),
        );
      }),
    );
    const { probe, page } = successOf(exit);
    expect(probe).toMatchObject({ nextCursor: "1.1.1", hasMore: true, tag: "1.1.2" });
    expect(probe.viewTag).toBeUndefined();
    expect(page.changes).toHaveLength(0);
    expect(page).toMatchObject({ nextCursor: "1.1.2", hasMore: false, viewTag: "2" });
  });

  test("a malformed, foreign or ahead cursor is Invalid{page.cursor_mismatch}", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const owner = yield* openWorkspace("Alfa s.r.o.");
        return yield* asCaller(
          owner,
          Effect.gen(function* () {
            yield* saveContact(owner, "A");
            const contactsOnly = yield* feed(owner, { collections: ["contacts"] });
            const attempt = (cursor: string, collections?: ReadonlyArray<SyncCollection>) =>
              Effect.exit(
                feed(owner, collections === undefined ? { cursor } : { cursor, collections }),
              );
            return {
              head: contactsOnly.nextCursor,
              results: [
                yield* attempt("not-a-cursor"),
                yield* attempt("0.0"),
                yield* attempt(`${contactsOnly.nextCursor}x`),
                yield* attempt(contactsOnly.nextCursor, ["contacts", "documents"]),
                yield* attempt(contactsOnly.nextCursor),
                yield* attempt("1.2", ["contacts"]),
              ],
            };
          }),
        );
      }),
    );
    const { head, results } = successOf(exit);
    expect(head).toBe("1.1.2");
    for (const result of results) {
      const error = failureOf(result);
      expect(error).toEqual(cursorMismatch);
    }
  });
});

describe("Sync.changes access", () => {
  test("a watermark outage fails both the feed and collection tag", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const owner = yield* openWorkspace("Alfa s.r.o.");
        const store = yield* CoreStore;
        const sync = yield* makeSync.pipe(
          Effect.provideService(CoreStore, {
            ...store,
            changes: {
              ...store.changes,
              snapshot: () => Effect.fail(StoreUnavailable.make({})),
              watermark: () => Effect.fail(StoreUnavailable.make({})),
            },
          }),
        );
        return {
          feed: yield* asCaller(owner, Effect.exit(sync.changes(owner))),
          tag: yield* asCaller(owner, Effect.exit(sync.collectionTag(owner, "contacts"))),
        };
      }),
    );
    const result = successOf(exit);
    for (const error of [failureOf(result.feed), failureOf(result.tag)]) {
      expect(error).toMatchObject({ _tag: "Unavailable", dependency: "database" });
    }
  });

  test("every member role reads every collection; the System caller reads too", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const owner = yield* openWorkspace("Alfa s.r.o.");
        yield* asCaller(owner, saveContact(owner, "A"));
        const roles: ReadonlyArray<Role> = ["owner", "admin", "member", "accountant"];
        const pages = yield* Effect.forEach(
          roles,
          (role) => {
            const caller = roleIn(owner, role);
            return asCaller(caller, feed(caller));
          },
          { concurrency: 1 },
        );
        const job = system(undefined, owner.workspaceId);
        return { pages, systemPage: yield* asCaller(job, feed(job)) };
      }),
    );
    const { pages, systemPage } = successOf(exit);
    for (const page of [...pages, systemPage]) {
      expect(page.tag).toBe("1.31.2");
      expect(page.changes).toHaveLength(1);
    }
  });

  test("a contacts:read credential gets only contacts; documents or an empty set is Forbidden", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const owner = yield* openWorkspace("Alfa s.r.o.");
        const contact = yield* asCaller(owner, saveContact(owner, "A"));
        yield* asCaller(
          owner,
          Effect.flatMap(Documents, (d) =>
            d.createDraft(owner, invoiceInput(contactIdOf(contact))),
          ),
        );
        const scoped = roleIn(owner, "owner", ["contacts:read"]);
        const unscoped = roleIn(owner, "owner", ["workspace:read"]);
        return {
          page: yield* asCaller(scoped, feed(scoped)),
          documents: yield* asCaller(
            scoped,
            Effect.exit(feed(scoped, { collections: ["documents"] })),
          ),
          mixed: yield* asCaller(
            scoped,
            Effect.exit(feed(scoped, { collections: ["contacts", "documents"] })),
          ),
          reversed: yield* asCaller(
            unscoped,
            Effect.exit(feed(unscoped, { collections: ["documents", "contacts"] })),
          ),
          empty: yield* asCaller(unscoped, Effect.exit(feed(unscoped))),
          tag: yield* asCaller(scoped, Effect.exit(tagOf(scoped, "documents"))),
        };
      }),
    );
    const { page, documents, mixed, reversed, empty, tag } = successOf(exit);
    expect(EffectArray.map(page.changes, (e) => e.collection)).toEqual(["contacts"]);
    expect(page.tag).toBe("1.1.3");
    const errors = [failureOf(documents), failureOf(mixed), failureOf(empty), failureOf(tag)];
    for (const error of errors) expect(error).toMatchObject({ _tag: "Forbidden" });
    const reversedError = failureOf(reversed);
    expect(reversedError).toMatchObject({ _tag: "Forbidden", action: "contact.read" });
    const emptyError = failureOf(empty);
    expect(emptyError).toMatchObject({ action: "contact.read" });
  });

  test("two Workspaces keep separate logs and seq", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const ownerA = yield* openWorkspace("Alfa s.r.o.");
        const ownerB = yield* openWorkspace("Beta s.r.o.", USER_B);
        const a = yield* asCaller(ownerA, saveContact(ownerA, "A"));
        const b = yield* asCaller(ownerB, saveContact(ownerB, "B"));
        yield* asCaller(ownerA, saveContact(ownerA, "A2"));
        return {
          ids: { a: idOf(a), b: idOf(b) },
          pageA: yield* asCaller(ownerA, feed(ownerA)),
          pageB: yield* asCaller(ownerB, feed(ownerB)),
        };
      }),
    );
    const { ids, pageA, pageB } = successOf(exit);
    expect(EffectArray.map(pageA.changes, (e) => e.seq)).toEqual([1, 2]);
    expect(pageA.changes[0]?.id).toBe(ids.a);
    expect(EffectArray.map(pageB.changes, (e) => [e.seq, e.id])).toEqual([[1, ids.b]]);
  });
});

describe("Sync.collectionTag", () => {
  test("changes after a write of its collection only; documents carry the Prague date", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const owner = yield* openWorkspace("Alfa s.r.o.");
        return yield* asCaller(
          owner,
          Effect.gen(function* () {
            const tags = Effect.all(
              {
                contacts: tagOf(owner, "contacts"),
                priceListItems: tagOf(owner, "priceListItems"),
                documents: tagOf(owner, "documents"),
              },
              { concurrency: 1 },
            );
            const before = yield* tags;
            const contact = yield* saveContact(owner, "A");
            const afterContact = yield* tags;
            yield* Effect.flatMap(Documents, (d) =>
              d.createDraft(owner, invoiceInput(contactIdOf(contact))),
            );
            const afterDraft = yield* tags;
            // 23:30 UTC on 23 November is 00:30 on 24 November in Prague (CET).
            yield* TestClock.setTime(Date.UTC(2026, 10, 23, 23, 30));
            const nextDay = yield* tagOf(owner, "documents");
            return { before, afterContact, afterDraft, nextDay };
          }),
        );
      }),
    );
    const result = successOf(exit);
    expect(result).toEqual({
      before: { contacts: "0", priceListItems: "0", documents: "0.20261123" },
      afterContact: { contacts: "1", priceListItems: "0", documents: "0.20261123" },
      afterDraft: { contacts: "1", priceListItems: "0", documents: "2.20261123" },
      nextDay: "2.20261124",
    });
  });
});

describe("Sync.changes over child tables", () => {
  test("a payment or attachment row alone records the document or expense it belongs to", async () => {
    const exit = await runCore(
      account(),
      Effect.gen(function* () {
        const owner = yield* openWorkspace("Alfa s.r.o.");
        return yield* asCaller(
          owner,
          Effect.gen(function* () {
            const contact = yield* saveContact(owner, "Acme s.r.o.");
            const draft = yield* Effect.flatMap(Documents, (d) =>
              d.createDraft(owner, invoiceInput(contactIdOf(contact))),
            );
            const expense = yield* Effect.flatMap(Expenses, (e) =>
              e.record(owner, expenseInput(contactIdOf(contact))),
            );
            const expenseId = ExpenseId.make(idOf(expense));
            const head = yield* feed(owner, { limit: 0 });
            const store = yield* CoreStore;
            const tables = yield* MemoryTables;
            const payments = tables.collection(PaymentsTable);
            const payment = (id: string, target: Pick<PaymentRecord, "documentId" | "expenseId">) =>
              store.transaction(
                payments.insert({
                  id: PaymentId.make(id),
                  workspaceId: owner.workspaceId,
                  revision: 0,
                  ...target,
                  amount: dec("100"),
                  currency: CurrencyCode.make("CZK"),
                  paidOn: IsoDate.make("2026-11-23"),
                  method: "bank_transfer",
                  note: null,
                  taxDocumentId: null,
                  bankMovementId: null,
                  removedAt: null,
                  createdAt: "2026-11-23T09:00:00.000Z",
                  updatedAt: "2026-11-23T09:00:00.000Z",
                }),
              );
            yield* payment("01900000-0000-7000-8000-0000000f0001", {
              documentId: draft.id,
              expenseId: null,
            });
            yield* payment("01900000-0000-7000-8000-0000000f0002", {
              documentId: null,
              expenseId,
            });
            yield* store.transaction(
              tables.collection(AttachmentsTable).insert({
                id: AttachmentId.make("01900000-0000-7000-8000-0000000f0003"),
                workspaceId: owner.workspaceId,
                revision: 0,
                expenseId,
                blobKey: "blob",
                name: "receipt.pdf",
                contentType: "application/pdf",
                bytes: 1,
                sha256: "00",
                createdAt: "2026-11-23T09:00:00.000Z",
              }),
            );
            const page = yield* feed(owner, { cursor: head.nextCursor });
            return { draft: draft.id, expenseId, page };
          }),
        );
      }),
    );
    const { draft, expenseId, page } = successOf(exit);
    expect(EffectArray.map(page.changes, (e) => [e.collection, e.id, e.op])).toEqual([
      ["documents", draft, "upsert"],
      ["expenses", expenseId, "upsert"],
      ["expenses", expenseId, "upsert"],
    ]);
  });
});
