/**
 * The Workspace change log in Postgres (core-ports rule S8): the deferred `sync_record_change`
 * triggers over PGlite, and the `CoreStore.changes` reads. PGlite has one connection, so commit
 * ordering under concurrency is covered by syncChanges.pg.test.ts against a real Postgres.
 */

import { describe, expect, test } from "bun:test";
import {
  Caller,
  ContactId,
  Contacts,
  CurrencyCode,
  DocumentId,
  Documents,
  ExpenseId,
  Expenses,
  IsoDate,
  PriceList,
  PriceListItemInput,
  type SyncCollection,
  UserId,
  type WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { runSqlCore } from "./conformance/sqlCore";
import { CoreStore, runStore, seedWorkspace } from "./support";

const ALL: ReadonlyArray<SyncCollection> = ["contacts", "priceListItems", "expenses", "documents"];

const OWNER_ID = UserId.make("01900000-0000-7000-8000-0000000000aa");
const OWNER = Caller.account({
  userId: OWNER_ID,
  email: "owner@kvitbit.test",
  locale: "cs",
  channel: "web",
});

const TOMBSTONE_AT_1 = /^contacts:.*:delete:1$/;

const Ref = Schema.Struct({ id: Schema.String, revision: Schema.Int });
const readRef = Schema.decodeUnknownEffect(Ref);

/** The Workspace's log after `after`, as `collection:id:op:revision` in seq order. */
const logAfter = (workspaceId: string, after = 0) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ entry: string }>`select
        collection || ':' || entity_id || ':' || op || ':' || revision as entry
      from sync_changes where workspace_id = ${workspaceId} and seq > ${after} order by seq`;
    return Arr.map(rows, (row) => row.entry);
  }).pipe(Effect.orDie);

const headSeq = (workspaceId: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ seq: number }>`select coalesce(max(seq), 0)::int as seq
      from sync_changes where workspace_id = ${workspaceId}`;
    return rows[0]?.seq ?? 0;
  }).pipe(Effect.orDie);

/** Runs `write` and returns its result with the log entries it added. */
const logged = <A, E, R>(workspaceId: string, write: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const mark = yield* headSeq(workspaceId);
    const result = yield* write;
    const log = yield* logAfter(workspaceId, mark);
    return { result, log };
  });

const revisionOf = (table: "contacts" | "documents" | "expenses", id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ revision: number }>`select revision from ${sql(table)}
      where id = ${id}`;
    return rows[0]?.revision ?? -1;
  }).pipe(Effect.orDie);

const insertContact = (workspaceId: string, name: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const id = SecureRandom.uuidV7Unsafe();
    yield* sql`insert into contacts (id, workspace_id, name, country)
      values (${id}, ${workspaceId}, ${name}, 'CZ')`;
    return id;
  }).pipe(Effect.orDie);

const renameContact = (id: string, name: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`update contacts set name = ${name} where id = ${id}`;
  }).pipe(Effect.orDie);

const draftInput = (contact: ContactId) =>
  ({
    kind: "invoice",
    contact,
    issuedOn: IsoDate.make("2026-11-20"),
    due: { inDays: 14 },
    currency: CurrencyCode.make("CZK"),
    lines: [
      {
        description: "Analýza",
        quantity: BigDecimal.fromStringUnsafe("1"),
        unitPrice: BigDecimal.fromStringUnsafe("1000"),
        vat: "standard",
      },
      {
        description: "Vývoj",
        quantity: BigDecimal.fromStringUnsafe("2"),
        unitPrice: BigDecimal.fromStringUnsafe("1500"),
        vat: "standard",
      },
    ],
  }) as const;

describe("sync_record_change triggers", () => {
  test("projection invalidations are deferred and cover Workspace read dependencies", async () => {
    const triggers = await runStore(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{ target: string; deferred: boolean }>`select
            n.nspname || '.' || c.relname as target,
            bool_and(t.tgdeferrable and t.tginitdeferred) as deferred
          from pg_trigger t
          join pg_class c on c.oid = t.tgrelid
          join pg_namespace n on n.oid = c.relnamespace
          join pg_proc p on p.oid = t.tgfoid
          where t.tgconstraint <> 0 and p.proname in (
            'sync_record_view_change', 'sync_record_user_profile_view_change',
            'sync_record_user_preference_view_change'
          )
          group by n.nspname, c.relname order by target`;
      }),
    );
    const targets = Arr.map(triggers, (trigger) => trigger.target);
    for (const target of [
      "public.templates",
      "public.template_lines",
      "public.schedules",
      "public.schedule_runs",
      "public.deliveries",
      "public.share_view_events",
      "public.audit_entries",
      "public.memberships",
      "public.invitations",
      "public.notifications",
      "public.notification_preferences",
      "public.notification_settings",
      "public.workspace_notification_preferences",
      "auth.user",
    ]) {
      expect(targets).toContain(target);
    }
    expect(Arr.every(triggers, (trigger) => trigger.deferred)).toBe(true);
  });

  test("every synced table carries a deferred constraint trigger", async () => {
    const triggers = await runStore(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{ entry: string }>`select
            c.relname || '.' || t.tgname || ':' || t.tgdeferrable || ':' || t.tginitdeferred
              || ':' || (t.tgconstraint <> 0) || ':' || encode(t.tgargs, 'escape') as entry
          from pg_trigger t
          join pg_class c on c.oid = t.tgrelid
          join pg_proc p on p.oid = t.tgfoid
          where p.proname = 'sync_record_change'
          order by entry`;
      }),
    );
    const args = (...values: ReadonlyArray<string>) =>
      Arr.join(
        Arr.map(values, (v) => `${v}\\000`),
        "",
      );
    expect(Arr.map(triggers, (row) => row.entry)).toEqual(
      Arr.sort(Order.String)([
        `attachments.sync_change:true:true:true:${args("expenses", "expenses", "expense_id", "removed_at")}`,
        `bank_movements.sync_change:true:true:true:${args("bankMovements", "bank_movements", "id", "")}`,
        `contact_preferred_series.sync_change:true:true:true:${args("contacts", "contacts", "contact_id", "")}`,
        `contact_sync_state.sync_change:true:true:true:${args("contacts", "contacts", "contact_id", "")}`,
        `contacts.sync_change:true:true:true:${args("contacts", "contacts", "id", "")}`,
        `document_lines.sync_change:true:true:true:${args("documents", "documents", "document_id", "")}`,
        `document_relations.sync_change_from:true:true:true:${args("documents", "documents", "from_document_id", "")}`,
        `document_relations.sync_change_to:true:true:true:${args("documents", "documents", "to_document_id", "")}`,
        `documents.sync_change:true:true:true:${args("documents", "documents", "id", "")}`,
        `expenses.sync_change:true:true:true:${args("expenses", "expenses", "id", "removed_at")}`,
        `payments.sync_change_bank_movement:true:true:true:${args("bankMovements", "bank_movements", "bank_movement_id", "")}`,
        `payments.sync_change_document:true:true:true:${args("documents", "documents", "document_id", "")}`,
        `payments.sync_change_expense:true:true:true:${args("expenses", "expenses", "expense_id", "removed_at")}`,
        `price_list_items.sync_change:true:true:true:${args("priceListItems", "price_list_items", "id", "")}`,
      ]),
    );
  });

  test("core writes record one entry per entity with its state at commit", async () => {
    const exit = await runSqlCore({
      effect: Effect.gen(function* () {
        const workspaces = yield* Workspaces;
        const contacts = yield* Contacts;
        const priceList = yield* PriceList;
        const expenses = yield* Expenses;
        const documents = yield* Documents;
        const sql = yield* SqlClient.SqlClient;
        const member = yield* workspaces.create(OWNER, {
          name: "Sync s.r.o.",
          taxRegime: "vat_payer",
          ico: "25596641",
        });
        const ws = member.workspaceId;

        // Contact: insert, update, archive, raw overwrite without a revision bump.
        const saved = yield* logged(
          ws,
          Effect.flatMap(
            contacts.save(member, {
              name: "Odběratel s.r.o.",
              address: { city: "Brno", country: "CZ" },
              roles: ["customer"],
            }),
            readRef,
          ),
        );
        const contactId = ContactId.make(saved.result.id);
        expect(saved.log).toEqual([`contacts:${contactId}:upsert:1`]);
        const updated = yield* logged(
          ws,
          contacts.save(member, {
            id: contactId,
            expectedRevision: 1,
            name: "Odběratel a.s.",
            address: { city: "Brno", country: "CZ" },
            roles: ["customer"],
          }),
        );
        expect(updated.log).toEqual([`contacts:${contactId}:upsert:2`]);
        const archived = yield* logged(ws, contacts.archive(member, contactId));
        const archivedRevision = yield* revisionOf("contacts", contactId);
        expect(archived.log).toEqual([`contacts:${contactId}:upsert:${archivedRevision}`]);
        const overwritten = yield* logged(ws, renameContact(contactId, "Přejmenováno"));
        expect(overwritten.log).toEqual([`contacts:${contactId}:upsert:${archivedRevision}`]);

        // Price list item.
        const item = yield* logged(
          ws,
          Effect.flatMap(
            priceList.save(
              member,
              PriceListItemInput.make({
                name: "Vývoj SW",
                unit: "hod",
                unitPrice: BigDecimal.fromStringUnsafe("1500"),
                currency: CurrencyCode.make("CZK"),
                vat: "standard",
              }),
            ),
            readRef,
          ),
        );
        expect(item.log).toEqual([`priceListItems:${item.result.id}:upsert:1`]);

        // Expense: record, then soft delete (a tombstone with the current revision).
        const expense = yield* logged(
          ws,
          Effect.flatMap(
            expenses.record(member, {
              status: "complete",
              supplier: { contact: contactId },
              issuedOn: IsoDate.make("2026-11-20"),
              taxableSupplyOn: IsoDate.make("2026-11-20"),
              currency: CurrencyCode.make("CZK"),
              total: BigDecimal.fromStringUnsafe("2420.00"),
              vat: [
                {
                  treatment: "standard",
                  base: BigDecimal.fromStringUnsafe("2000.00"),
                  vat: BigDecimal.fromStringUnsafe("420.00"),
                },
              ],
              category: "office",
            }),
            readRef,
          ),
        );
        const expenseId = expense.result.id;
        expect(expense.log).toEqual([`expenses:${expenseId}:upsert:1`]);
        const removed = yield* logged(
          ws,
          expenses.remove(member, ExpenseId.make(expenseId), expense.result.revision),
        );
        const removedRevision = yield* revisionOf("expenses", expenseId);
        expect(removed.log).toEqual([`expenses:${expenseId}:delete:${removedRevision}`]);

        // Draft with lines: one entry for the document and its lines; a child-only write is
        // the parent's upsert; discarding the draft is one tombstone despite cascaded lines.
        const customer = yield* Effect.flatMap(
          contacts.save(member, { name: "Druhý", address: { country: "CZ" } }),
          readRef,
        );
        const draft = yield* logged(
          ws,
          Effect.flatMap(
            documents.createDraft(member, draftInput(ContactId.make(customer.id))),
            readRef,
          ),
        );
        const { id: draftId, revision: draftRevision } = draft.result;
        expect(draft.log).toEqual([`documents:${draftId}:upsert:${draftRevision}`]);
        const childOnly = yield* logged(
          ws,
          sql`update document_lines set description = 'Jiný popis'
            where document_id = ${draftId}`.pipe(Effect.orDie),
        );
        expect(childOnly.log).toEqual([`documents:${draftId}:upsert:${draftRevision}`]);
        const discarded = yield* logged(
          ws,
          documents.discardDraft(member, DocumentId.make(draftId), draftRevision),
        );
        expect(discarded.log).toEqual([`documents:${draftId}:delete:${draftRevision}`]);

        // Child rows of other entities: preferred series, attachments, payments, relations.
        const preferred = yield* logged(
          ws,
          sql`insert into contact_preferred_series (workspace_id, contact_id, kind, series_id)
            select workspace_id, ${customer.id}, 'invoice', id from numbering_series
            where workspace_id = ${ws} limit 1`.pipe(Effect.orDie),
        );
        expect(preferred.log).toEqual([`contacts:${customer.id}:upsert:${customer.revision}`]);
        const kept = yield* Effect.flatMap(
          expenses.record(member, {
            supplier: { manual: { name: "Hosting", country: "US" } },
            status: "incomplete",
            issuedOn: IsoDate.make("2026-11-21"),
            currency: CurrencyCode.make("CZK"),
            total: BigDecimal.fromStringUnsafe("100.00"),
          }),
          readRef,
        );
        const reloaded = yield* expenses.get(member, ExpenseId.make(kept.id));
        expect(reloaded).toMatchObject({ supplier: { country: "US" } });
        const attached = yield* logged(
          ws,
          expenses.attach(member, ExpenseId.make(kept.id), {
            name: "uctenka.pdf",
            contentType: "application/pdf",
            bytes: Stream.make(new TextEncoder().encode("%PDF-1.4 test")),
          }),
        );
        const keptRevision = yield* revisionOf("expenses", kept.id);
        expect(attached.log).toEqual([`expenses:${kept.id}:upsert:${keptRevision}`]);
        const [from, to] = yield* Effect.all(
          Arr.makeBy(2, () =>
            Effect.flatMap(
              documents.createDraft(member, draftInput(ContactId.make(customer.id))),
              readRef,
            ),
          ),
          { concurrency: 1 },
        );
        const paid = yield* logged(
          ws,
          sql`insert into payments (id, workspace_id, document_id, expense_id, amount, currency,
              paid_on, method)
            values (${SecureRandom.uuidV7Unsafe()}, ${ws}, ${from?.id ?? null}, null, '10', 'CZK',
              '2026-11-22', 'cash'),
              (${SecureRandom.uuidV7Unsafe()}, ${ws}, null, ${kept.id}, '10', 'CZK',
              '2026-11-22', 'cash')`.pipe(Effect.orDie),
        );
        expect(Arr.sort(paid.log, Order.String)).toEqual(
          Arr.sort(
            [
              `documents:${from?.id}:upsert:${from?.revision}`,
              `expenses:${kept.id}:upsert:${keptRevision}`,
            ],
            Order.String,
          ),
        );
        const related = yield* logged(
          ws,
          sql`insert into document_relations (workspace_id, from_document_id, to_document_id,
              relation)
            values (${ws}, ${from?.id ?? null}, ${to?.id ?? null}, 'final_invoice_for')`.pipe(
            Effect.orDie,
          ),
        );
        expect(Arr.sort(related.log, Order.String)).toEqual(
          Arr.sort(
            [
              `documents:${from?.id}:upsert:${from?.revision}`,
              `documents:${to?.id}:upsert:${to?.revision}`,
            ],
            Order.String,
          ),
        );
      }),
      options: { users: [{ userId: OWNER_ID, name: "Owner", email: "owner@kvitbit.test" }] },
    });
    expect(Exit.isSuccess(exit) ? "ok" : exit).toBe("ok");
  });
});

describe("change log transactions", () => {
  test("one entry per entity per transaction; rollbacks and savepoints record nothing", async () => {
    const result = await runStore(
      Effect.gen(function* () {
        const store = yield* CoreStore;
        const { workspaceId: ws } = yield* seedWorkspace;
        const { workspaceId: other } = yield* seedWorkspace;
        const [a, b, c] = yield* store.transaction(
          Effect.gen(function* () {
            const first = yield* insertContact(ws, "a");
            yield* renameContact(first, "a2");
            yield* renameContact(first, "a3");
            const second = yield* insertContact(ws, "b");
            const elsewhere = yield* insertContact(other, "c");
            return [first, second, elsewhere] as const;
          }),
        );
        const afterCommit = yield* Effect.map(logAfter(ws), Arr.sort(Order.String));
        const otherLog = yield* logAfter(other);

        const head = yield* headSeq(ws);
        const failed = yield* Effect.exit(
          store.transaction(Effect.andThen(insertContact(ws, "rolled back"), Effect.fail("boom"))),
        );
        const afterRollback = yield* logAfter(ws, head);

        const kept = yield* store.transaction(
          Effect.gen(function* () {
            const outer = yield* insertContact(ws, "outer");
            yield* Effect.exit(
              store.transaction(
                Effect.gen(function* () {
                  yield* renameContact(a, "inner");
                  yield* insertContact(ws, "inner");
                  return yield* Effect.fail("inner");
                }),
              ),
            );
            return outer;
          }),
        );
        const afterSavepoint = yield* logAfter(ws, head);
        return { a, b, c, afterCommit, otherLog, failed, afterRollback, kept, afterSavepoint };
      }),
    );
    expect(result.afterCommit).toEqual(
      Arr.sort([`contacts:${result.a}:upsert:1`, `contacts:${result.b}:upsert:1`], Order.String),
    );
    expect(result.otherLog).toEqual([`contacts:${result.c}:upsert:1`]);
    expect(Exit.isFailure(result.failed)).toBe(true);
    expect(result.afterRollback).toEqual([]);
    expect(result.afterSavepoint).toEqual([`contacts:${result.kept}:upsert:1`]);
  });

  test("a hard delete after an update in one transaction is one tombstone", async () => {
    const entries = await runStore(
      Effect.gen(function* () {
        const store = yield* CoreStore;
        const sql = yield* SqlClient.SqlClient;
        const { workspaceId: ws } = yield* seedWorkspace;
        const id = yield* insertContact(ws, "gone");
        const head = yield* headSeq(ws);
        yield* store.transaction(
          Effect.gen(function* () {
            yield* sql`update contacts set revision = revision + 1 where id = ${id}`;
            yield* sql`delete from contacts where id = ${id}`;
          }).pipe(Effect.orDie),
        );
        // Inserted and deleted in one transaction: a tombstone with its only revision.
        yield* store.transaction(
          Effect.gen(function* () {
            const doomed = yield* insertContact(ws, "doomed");
            yield* sql`delete from contacts where id = ${doomed}`;
          }).pipe(Effect.orDie),
        );
        return { id, log: yield* logAfter(ws, head) };
      }),
    );
    expect(entries.log[0]).toBe(`contacts:${entries.id}:delete:2`);
    expect(entries.log).toHaveLength(2);
    expect(entries.log[1]).toMatch(TOMBSTONE_AT_1);
  });
});

describe("CoreStore.changes reads", () => {
  test("a view-only audit write advances the Workspace snapshot without a feed row", async () => {
    const result = await runStore(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* CoreStore;
        const { workspaceId } = yield* seedWorkspace;
        const before = yield* store.changes.snapshot(workspaceId, ALL);
        yield* sql`insert into audit_entries
          (id, workspace_id, actor_system_job, actor_job, subject_entity, subject_id, action)
          values (gen_random_uuid(), ${workspaceId}, 'RecurringIssuance', '{}'::jsonb,
            'Document', 'document-id', 'document.issue')`;
        return {
          before,
          after: yield* store.changes.snapshot(workspaceId, ALL),
          entries: yield* store.changes.read(workspaceId, {
            after: 0,
            upTo: 100,
            collections: ALL,
            limit: 100,
          }),
        };
      }).pipe(Effect.orDie),
    );
    expect(Number(result.after.viewTag)).toBeGreaterThan(Number(result.before.viewTag));
    expect(result.after.watermark).toBe(result.before.watermark);
    expect(result.entries).toEqual([]);
  });

  test("roster profiles and inherited account preferences advance member Workspaces", async () => {
    const result = await runStore(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const store = yield* CoreStore;
        const { workspaceId } = yield* seedWorkspace;
        const userId = "sync-view-user@example.test";
        const initial = yield* store.changes.snapshot(workspaceId, ALL);
        yield* store.transaction(
          Effect.gen(function* () {
            yield* sql`insert into auth.user (id, name, email)
              values (${userId}, 'Before', ${userId})`;
            yield* sql`insert into memberships (workspace_id, user_id, role)
              values (${workspaceId}, ${userId}, 'owner')`;
          }),
        );
        const member = yield* store.changes.snapshot(workspaceId, ALL);
        yield* store.transaction(sql`update auth.user set name = 'After' where id = ${userId}`);
        const profile = yield* store.changes.snapshot(workspaceId, ALL);
        yield* store.transaction(
          sql`insert into notification_preferences (user_id, topic, channel, enabled)
            values (${userId}, 'document.sent', 'in_app', true)`,
        );
        const preference = yield* store.changes.snapshot(workspaceId, ALL);
        yield* store.transaction(
          sql`insert into notification_settings (user_id) values (${userId})`,
        );
        const settings = yield* store.changes.snapshot(workspaceId, ALL);
        return { initial, member, profile, preference, settings };
      }).pipe(Effect.orDie),
    );
    expect(Number(result.member.viewTag)).toBeGreaterThan(Number(result.initial.viewTag));
    expect(Number(result.profile.viewTag)).toBeGreaterThan(Number(result.member.viewTag));
    expect(Number(result.preference.viewTag)).toBeGreaterThan(Number(result.profile.viewTag));
    expect(Number(result.settings.viewTag)).toBeGreaterThan(Number(result.preference.viewTag));
  });

  test("watermark and read filter by Workspace, range, collection and limit", async () => {
    const result = await runStore(
      Effect.gen(function* () {
        const store = yield* CoreStore;
        const sql = yield* SqlClient.SqlClient;
        const { workspaceId: ws } = yield* seedWorkspace;
        const { workspaceId: other } = yield* seedWorkspace;
        const { workspaceId: empty } = yield* seedWorkspace;
        const c1 = yield* insertContact(ws, "c1");
        const itemId = SecureRandom.uuidV7Unsafe();
        yield* sql`insert into price_list_items (id, workspace_id, name, unit_price, currency, vat)
          values (${itemId}, ${ws}, 'Item', '10', 'CZK', 'standard')`.pipe(Effect.orDie);
        const c2 = yield* insertContact(ws, "c2");
        yield* insertContact(other, "elsewhere");
        // Past seq 9, so a text-ordered read would put 10 before 2.
        const more: Array<string> = [];
        for (let i = 0; i < 9; i++) {
          const id = yield* insertContact(ws, `more ${i}`);
          more.push(id);
        }
        const read = (
          workspaceId: WorkspaceId,
          after: number,
          upTo: number,
          collections: ReadonlyArray<SyncCollection>,
          limit = 50,
        ) => store.changes.read(workspaceId, { after, upTo, collections, limit });
        return {
          c1,
          c2,
          itemId,
          watermark: yield* store.changes.watermark(ws, ALL),
          contactsWatermark: yield* store.changes.watermark(ws, ["contacts"]),
          itemsWatermark: yield* store.changes.watermark(ws, ["priceListItems", "documents"]),
          noneWatermark: yield* store.changes.watermark(ws, []),
          otherWatermark: yield* store.changes.watermark(other, ALL),
          emptyWatermark: yield* store.changes.watermark(empty, ALL),
          all: yield* read(ws, 0, 3, ALL),
          more,
          tail: yield* read(ws, 0, 12, ALL),
          contactsOnly: yield* read(ws, 0, 3, ["contacts"]),
          range: yield* read(ws, 1, 2, ALL),
          limited: yield* read(ws, 0, 3, ALL, 2),
          other: yield* read(other, 0, 3, ALL),
          empty: yield* read(empty, 0, 0, ALL),
          deleted: yield* sql`delete from workspaces where id = ${ws}`.pipe(
            Effect.andThen(() => store.changes.watermark(ws, ALL)),
          ),
          deletedRows: yield* sql<{ n: number }>`select
              (select count(*) from sync_changes where workspace_id = ${ws})
              + (select count(*) from sync_watermarks where workspace_id = ${ws}) as n`,
          otherAfterDelete: yield* store.changes.watermark(other, ALL),
        };
      }).pipe(Effect.orDie),
    );
    const entry = (seq: number, collection: SyncCollection, id: string) => ({
      seq,
      collection,
      id,
      op: "upsert" as const,
      revision: 1,
    });
    const e1 = entry(1, "contacts", result.c1);
    const e2 = entry(2, "priceListItems", result.itemId);
    const e3 = entry(3, "contacts", result.c2);
    expect(result.watermark).toBe(12);
    expect(result.contactsWatermark).toBe(12);
    expect(result.tail).toEqual([
      e1,
      e2,
      e3,
      ...Arr.map(result.more, (id, i) => entry(4 + i, "contacts", id)),
    ]);
    expect(result.itemsWatermark).toBe(2);
    expect(result.noneWatermark).toBe(0);
    expect(result.otherWatermark).toBe(1);
    expect(result.emptyWatermark).toBe(0);
    expect(result.all).toEqual([e1, e2, e3]);
    expect(result.contactsOnly).toEqual([e1, e3]);
    expect(result.range).toEqual([e2]);
    expect(result.limited).toEqual([e1, e2]);
    expect(Arr.map(result.other, (e) => e.seq)).toEqual([1]);
    expect(result.empty).toEqual([]);
    expect(result.deleted).toBe(0);
    expect(Number(result.deletedRows[0]?.n)).toBe(0);
    expect(result.otherAfterDelete).toBe(1);
  });
});
