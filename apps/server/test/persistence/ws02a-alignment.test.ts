import { describe, expect, test } from "bun:test";
import {
  AddressBooksRepo,
  ContactsBackendRepo,
  ContactsRepo,
  CoreStore,
  ExpensesRepo,
  PriceListRepo,
  RecurringRepo,
  WorkspacesRepo,
} from "@kvitbit/core";
import {
  BankAccountId,
  ContactId,
  CurrencyCode,
  ExpenseId,
  IsoDate,
  RequestKey,
  TemplateId,
  UserId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { foldText } from "../../src/persistence/codec";
import {
  AddressBooksRepoSql,
  ContactsBackendRepoSql,
} from "../../src/persistence/repos/addressBooks";
import { ContactsRepoSql } from "../../src/persistence/repos/contacts";
import { ExpensesRepoSql } from "../../src/persistence/repos/expenses";
import { PriceListRepoSql } from "../../src/persistence/repos/pricelist";
import { RecurringRepoSql } from "../../src/persistence/repos/recurring";
import { WorkspacesRepoSql } from "../../src/persistence/repos/workspaces";
import { runStore, seedWorkspace } from "./support";

const Repos = Layer.mergeAll(
  WorkspacesRepoSql,
  ExpensesRepoSql,
  RecurringRepoSql,
  AddressBooksRepoSql,
  ContactsBackendRepoSql,
  ContactsRepoSql,
  PriceListRepoSql,
);
const now = "2026-12-01T10:00:00.000Z";
const DIACRITIC_RE = /\p{Diacritic}/u;

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    | WorkspacesRepo
    | ExpensesRepo
    | RecurringRepo
    | AddressBooksRepo
    | ContactsBackendRepo
    | ContactsRepo
    | PriceListRepo
    | CoreStore
    | SqlClient.SqlClient
  >,
) => effect.pipe(Effect.provide(Repos), runStore);

describe("WS-02A SQL persistence alignment", () => {
  test("removeMembership deletes workspace_notification_preferences (rule S7)", async () => {
    const remaining = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const workspaces = yield* WorkspacesRepo;
        const { workspaceId } = yield* seedWorkspace;
        const userId = UserId.make(SecureRandom.uuidV7Unsafe());
        yield* sql`insert into auth."user" (id, name, email) values (${userId}, 'Member', ${`${userId}@example.test`})`;
        const membership = yield* workspaces.insertMembership({
          id: `${workspaceId}:${userId}`,
          workspaceId,
          revision: 1,
          userId,
          role: "member",
          joinedAt: now,
          removedAt: null,
        });
        yield* sql`
          insert into workspace_notification_preferences (workspace_id, user_id, topic, channel, enabled)
          values (${workspaceId}, ${userId}, 'document.delivery_failed', 'email', false)
        `;
        yield* workspaces.removeMembership(membership, "2026-12-02T10:00:00.000Z");
        return yield* sql<{ readonly topic: string }>`
          select topic from workspace_notification_preferences
          where workspace_id = ${workspaceId} and user_id = ${userId}
        `;
      }),
    );
    expect(remaining).toEqual([]);
  });

  test("bankAccount updates preserve stored archived_at instead of overwriting with now()", async () => {
    const archivedAt = "2026-11-15T08:30:00.000Z";
    const stored = await run(
      Effect.gen(function* () {
        const workspaces = yield* WorkspacesRepo;
        const { workspaceId } = yield* seedWorkspace;
        const inserted = yield* workspaces.insertBankAccount({
          id: BankAccountId.make(SecureRandom.uuidV7Unsafe()),
          workspaceId,
          revision: 1,
          name: "Main",
          iban: "CZ6508000000192000145399",
          bic: "FIOBCZPP",
          currency: CurrencyCode.make("CZK"),
          archivedAt: null,
          createdAt: now,
        });
        const archived = yield* workspaces.updateBankAccount(
          { ...inserted, archivedAt },
          inserted.revision,
        );
        return yield* workspaces.updateBankAccount(
          { ...archived, name: "Archived main" },
          archived.revision,
        );
      }),
    );
    expect(stored.archivedAt).toBe(archivedAt);
  });

  test("decodeExpenseSupplier preserves country-only supplier and skips write-only FX mirror columns", async () => {
    const result = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const expenses = yield* ExpensesRepo;
        const { workspaceId } = yield* seedWorkspace;
        const id = ExpenseId.make(SecureRandom.uuidV7Unsafe());
        yield* expenses.insert({
          id,
          workspaceId,
          revision: 1,
          status: "incomplete",
          supplier: {
            contactId: null,
            name: null,
            ico: null,
            dic: null,
            country: "DE",
          },
          supplierDocumentNumber: "INV-0042",
          variableSymbol: null,
          issuedOn: IsoDate.make("2026-12-01"),
          taxableSupplyOn: null,
          dueOn: null,
          currency: CurrencyCode.make("EUR"),
          total: BigDecimal.fromStringUnsafe("100"),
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
        });
        const loaded = yield* expenses.get(workspaceId, id);
        const byVs = yield* expenses.findByVariableSymbol(workspaceId, "42");
        const [raw] = yield* sql<{
          readonly variable_symbol_normalized: string | null;
          readonly fx_rate: string | null;
        }>`select variable_symbol_normalized, fx_rate::text as fx_rate from expenses where id = ${id}`;
        return { loaded, byVsCount: byVs.length, raw };
      }),
    );
    expect(result.loaded.supplier).toEqual({
      contactId: null,
      name: null,
      ico: null,
      dic: null,
      country: "DE",
    });
    expect(result.byVsCount).toBe(1);
    expect(result.raw).toEqual({ variable_symbol_normalized: "42", fx_rate: null });
  });

  test("templates.body JSONB is authoritative without writing template_lines", async () => {
    const lineCount = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const recurring = yield* RecurringRepo;
        const { workspaceId } = yield* seedWorkspace;
        const contactId = ContactId.make(SecureRandom.uuidV7Unsafe());
        yield* sql`insert into contacts (id, workspace_id, name) values (${contactId}, ${workspaceId}, 'Buyer')`;
        const templateId = TemplateId.make(SecureRandom.uuidV7Unsafe());
        yield* recurring.insertTemplate({
          id: templateId,
          workspaceId,
          revision: 1,
          name: "Monthly retainer",
          input: {
            name: "Monthly retainer",
            kind: "invoice",
            contact: contactId,
            lines: [
              {
                description: "Retainer",
                quantity: BigDecimal.fromStringUnsafe("1"),
                unitPrice: BigDecimal.fromStringUnsafe("1000"),
                vat: "standard",
              },
            ],
          },
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
        });
        const [count] = yield* sql<{ readonly n: string }>`
          select count(*)::text as n from template_lines where template_id = ${templateId}
        `;
        return Number(count?.n ?? 0);
      }),
    );
    expect(lineCount).toBe(0);
  });

  test("CoreStore requestLog.lookup reads committed entries without opening a write claim", async () => {
    const result = await run(
      Effect.gen(function* () {
        const store = yield* CoreStore;
        const { workspaceId } = yield* seedWorkspace;
        const scope = { _tag: "Workspace" as const, workspaceId };
        const key = RequestKey.make("lookup-only-key");
        const before = yield* store.requestLog.lookup(scope, key, now);
        yield* store.transaction(
          Effect.gen(function* () {
            yield* store.requestLog.claim(scope, key, now);
            yield* store.requestLog.complete({
              scope,
              key,
              method: "Workspaces.create",
              fingerprint: "fp-1",
              result: { ok: true },
              createdAt: now,
              expiresAt: "2026-12-02T10:00:00.000Z",
            });
          }),
        );
        const after = yield* store.requestLog.lookup(scope, key, now);
        const expired = yield* store.requestLog.lookup(scope, key, "2026-12-03T10:00:00.000Z");
        return { before, after, expired };
      }),
    );
    expect(Option.isNone(result.before)).toBe(true);
    expect(Option.isSome(result.after)).toBe(true);
    expect(Option.isNone(result.expired)).toBe(true);
  });

  test("switching a migrated BYO workspace to builtin clears legacy workspaces.address_book_id so the book can be removed", async () => {
    const result = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const workspaces = yield* WorkspacesRepo;
        const books = yield* AddressBooksRepo;
        const backend = yield* ContactsBackendRepo;
        const { workspaceId } = yield* seedWorkspace;
        const beforeWs = yield* workspaces.getWorkspace(workspaceId);
        const bookId = SecureRandom.uuidV7Unsafe();
        yield* books.insert({
          id: bookId,
          workspaceId,
          revision: 1,
          name: "Corp CardDAV",
          kind: "carddav",
          url: "https://dav.example.test/book/",
          authCiphertext: "sealed",
          health: "healthy",
          outageId: null,
          unstableSince: null,
          consecutiveFailures: 0,
          probeAttempt: 0,
          lastProbeAt: null,
          nextProbeAt: null,
          createdAt: now,
          updatedAt: now,
        });
        yield* backend.set(workspaceId, { backend: "byo", addressBookId: bookId });
        const [byoRow] = yield* sql<{
          readonly contacts_backend: string;
          readonly address_book_id: string | null;
          readonly revision: number;
        }>`select contacts_backend, address_book_id::text, revision from workspaces where id = ${workspaceId}`;

        yield* backend.set(workspaceId, { backend: "builtin" });
        yield* books.remove(workspaceId, bookId, 1);
        const [builtinRow] = yield* sql<{
          readonly contacts_backend: string;
          readonly address_book_id: string | null;
          readonly revision: number;
        }>`select contacts_backend, address_book_id::text, revision from workspaces where id = ${workspaceId}`;
        return { beforeRevision: beforeWs.revision, bookId, byoRow, builtinRow };
      }),
    );
    expect(result.byoRow).toEqual({
      contacts_backend: "byo",
      address_book_id: result.bookId,
      revision: result.beforeRevision,
    });
    expect(result.builtinRow).toEqual({
      contacts_backend: "builtin",
      address_book_id: null,
      revision: result.beforeRevision,
    });
  });

  test("ADR-0013 expand dual-write mirrors bank default, address-book health, and BYO contact refresh without bumping revisions", async () => {
    const result = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const workspaces = yield* WorkspacesRepo;
        const books = yield* AddressBooksRepo;
        const contacts = yield* ContactsRepo;
        const { workspaceId } = yield* seedWorkspace;

        // 1. Default bank account swap dual-writes bank_accounts.is_default without bumping revision.
        const acc1 = yield* workspaces.insertBankAccount({
          id: BankAccountId.make(SecureRandom.uuidV7Unsafe()),
          workspaceId,
          revision: 1,
          name: "First CZK",
          iban: "CZ6508000000192000145399",
          bic: null,
          currency: CurrencyCode.make("CZK"),
          archivedAt: null,
          createdAt: now,
        });
        const acc2 = yield* workspaces.insertBankAccount({
          id: BankAccountId.make(SecureRandom.uuidV7Unsafe()),
          workspaceId,
          revision: 1,
          name: "Second CZK",
          iban: "CZ5855000000126509800100",
          bic: null,
          currency: CurrencyCode.make("CZK"),
          archivedAt: null,
          createdAt: now,
        });
        const ws1 = yield* workspaces.getWorkspace(workspaceId);
        const ws2 = yield* workspaces.updateWorkspace(
          { ...ws1, bankAccountByCurrency: { CZK: acc1.id } },
          ws1.revision,
        );
        const ws3 = yield* workspaces.updateWorkspace(
          { ...ws2, bankAccountByCurrency: { CZK: acc2.id } },
          ws2.revision,
        );
        const bankRows = yield* sql<{
          readonly id: string;
          readonly is_default: boolean;
          readonly revision: number;
        }>`select id::text, is_default, revision from bank_accounts where workspace_id = ${workspaceId} order by label asc`;

        // Clearing the last default bank account resets is_default back to false without bumping revision.
        yield* workspaces.updateWorkspace({ ...ws3, bankAccountByCurrency: {} }, ws3.revision);
        const clearedBankRows = yield* sql<{
          readonly id: string;
          readonly is_default: boolean;
          readonly revision: number;
        }>`select id::text, is_default, revision from bank_accounts where workspace_id = ${workspaceId} order by label asc`;

        // 2. AddressBooksRepo.writeHealth mirrors legacy health columns without bumping revision.
        const bookId = SecureRandom.uuidV7Unsafe();
        yield* books.insert({
          id: bookId,
          workspaceId,
          revision: 1,
          name: "Book",
          kind: "carddav",
          url: "https://dav.example.test/b/",
          authCiphertext: "sealed",
          health: "healthy",
          outageId: null,
          unstableSince: null,
          consecutiveFailures: 0,
          probeAttempt: 0,
          lastProbeAt: null,
          nextProbeAt: null,
          createdAt: now,
          updatedAt: now,
        });
        yield* books.writeHealth(workspaceId, bookId, {
          health: "unstable",
          outageId: "outage-1",
          unstableSince: "2026-12-02T00:00:00.000Z",
          consecutiveFailures: 3,
          probeAttempt: 2,
          lastProbeAt: "2026-12-02T00:05:00.000Z",
          nextProbeAt: "2026-12-02T00:10:00.000Z",
        });
        const [bookLegacy] = yield* sql<{
          readonly health: string;
          readonly outage_id: string | null;
          readonly consecutive_failures: number;
          readonly revision: number;
        }>`select health, outage_id, consecutive_failures, revision from address_books where id = ${bookId}::uuid`;

        // 3. ContactsRepo.applyRemoteRefresh & markRemoteMissing mirror legacy columns without bumping revision.
        const contactId = ContactId.make(SecureRandom.uuidV7Unsafe());
        yield* contacts.insert({
          id: contactId,
          workspaceId,
          revision: 1,
          roles: ["customer"],
          name: "Old Name",
          ico: null,
          dic: null,
          legalForm: null,
          address: { street: "Old St", city: "Praha", postalCode: "11000", country: "CZ" },
          billingEmails: ["billing@example.test"],
          phone: null,
          note: null,
          defaults: { reminderPolicy: { mode: "inherit" } },
          registryFetchedAt: null,
          remote: {
            bookId,
            uid: "uid-1",
            uidSynthetic: false,
            href: "/card/1.vcf",
            etag: '"v1"',
            particularsAt: now,
            missingAt: null,
          },
          archivedAt: null,
          createdAt: now,
          updatedAt: now,
        });
        yield* contacts.applyRemoteRefresh(workspaceId, contactId, {
          href: "/card/1-renamed.vcf",
          etag: '"v2"',
          particularsAt: "2026-12-03T00:00:00.000Z",
          missingAt: null,
          updatedAt: "2026-12-03T00:00:00.000Z",
          particulars: {
            name: "Refreshed Name",
            address: { street: "New St", city: "Brno", postalCode: "60200", country: "CZ" },
            phone: "+420123456789",
            note: "From CardDAV",
          },
        });
        yield* contacts.markRemoteMissing(workspaceId, contactId, "2026-12-04T00:00:00.000Z");
        const [contactLegacy] = yield* sql<{
          readonly name: string;
          readonly city: string | null;
          readonly remote_href: string | null;
          readonly remote_etag: string | null;
          readonly remote_missing_at: string | null;
          readonly revision: number;
        }>`
          select name, city, remote_href, remote_etag,
            to_char(remote_missing_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as remote_missing_at,
            revision
          from contacts where id = ${contactId}::uuid
        `;

        return {
          acc1Id: acc1.id,
          acc2Id: acc2.id,
          bankRows,
          clearedBankRows,
          bookLegacy,
          contactLegacy,
        };
      }),
    );

    expect(result.bankRows).toEqual([
      { id: result.acc1Id, is_default: false, revision: 1 },
      { id: result.acc2Id, is_default: true, revision: 1 },
    ]);
    expect(result.clearedBankRows).toEqual([
      { id: result.acc1Id, is_default: false, revision: 1 },
      { id: result.acc2Id, is_default: false, revision: 1 },
    ]);
    expect(result.bookLegacy).toEqual({
      health: "unstable",
      outage_id: "outage-1",
      consecutive_failures: 3,
      revision: 1,
    });
    expect(result.contactLegacy).toEqual({
      name: "Refreshed Name",
      city: "Brno",
      remote_href: "/card/1-renamed.vcf",
      remote_etag: '"v2"',
      remote_missing_at: "2026-12-04T00:00:00.000Z",
      revision: 1,
    });
  });

  test("migration SQL search_text backfill matches codec.foldText across all shipped locales and every \\p{Diacritic} code point", async () => {
    const migrationSql = await Bun.file(
      new URL(
        "../../../../packages/db/drizzle/20261218153000_persistence_bookkeeping_and_alignment/migration.sql",
        import.meta.url,
      ),
    ).text();
    const statements = Arr.map(Str.split(migrationSql, "--> statement-breakpoint"), Str.trim);
    const contactsUpdate = Option.getOrUndefined(
      Arr.findFirst(statements, Str.startsWith('UPDATE "contacts"')),
    );
    const priceListUpdate = Option.getOrUndefined(
      Arr.findFirst(statements, Str.startsWith('UPDATE "price_list_items"')),
    );
    expect(contactsUpdate).toBeDefined();
    expect(priceListUpdate).toBeDefined();

    const samples = [
      { name: "Łukasz Kowalski", query: "łukasz" },
      { name: "Nguyễn Văn Đức", query: "nguyen" },
      { name: "Crème brûlée", query: "creme" },
      { name: "Příliš žluťoučký", query: "prilis zlutoucky" },
      { name: "Ľúbezná ťava", query: "lubezna tava" },
      { name: "Київ Їжак", query: "киів" },
      { name: "Мар\u02bcяна Коваль", query: "Мар\u02bcяна" },
      { name: "O\u00b4Brien s.r.o.", query: "O\u00b4Brien" },
      { name: "Carets^Backtick`Dot\u00b7Test", query: "caretsbacktickdottest" },
    ] as const;

    const diacritics: Array<string> = [];
    for (let cp = 0; cp <= 0x10ffff; cp += 1) {
      if (cp >= 0xd800 && cp <= 0xdfff) continue;
      const ch = String.fromCodePoint(cp);
      if (DIACRITIC_RE.test(ch)) diacritics.push(ch);
    }

    const { sampleResults, diacriticMismatches } = await run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const contacts = yield* ContactsRepo;
        const priceList = yield* PriceListRepo;
        const { workspaceId } = yield* seedWorkspace;

        for (const sample of samples) {
          const cid = SecureRandom.uuidV7Unsafe();
          yield* sql`insert into contacts (id, workspace_id, name, search_text) values (${cid}, ${workspaceId}, ${sample.name}, null)`;
          const pid = SecureRandom.uuidV7Unsafe();
          yield* sql`
            insert into price_list_items (id, workspace_id, name, description, unit_price, currency, search_text)
            values (${pid}, ${workspaceId}, ${sample.name}, null, 100, 'CZK', null)
          `;
        }

        // Batch every Unicode \p{Diacritic} code point into rows so the real migration UPDATE
        // verifies all 1,247 code points against codec.foldText.
        const chunkSize = 100;
        const diacriticRows: Array<{ readonly id: string; readonly raw: string }> = [];
        for (let i = 0; i < diacritics.length; i += chunkSize) {
          const id = SecureRandom.uuidV7Unsafe();
          const raw = `d${i}_${Arr.join(diacritics.slice(i, i + chunkSize), "z")}_end`;
          diacriticRows.push({ id, raw });
          yield* sql`insert into contacts (id, workspace_id, name, search_text) values (${id}, ${workspaceId}, ${raw}, null)`;
        }

        // Execute the exact UPDATE statements read from the committed migration file.
        if (contactsUpdate !== undefined) yield* sql.unsafe(contactsUpdate);
        if (priceListUpdate !== undefined) yield* sql.unsafe(priceListUpdate);

        const out: Array<{
          readonly name: string;
          readonly contactSql: string | null;
          readonly expected: string;
          readonly contactHits: number;
          readonly priceListHits: number;
        }> = [];
        for (const sample of samples) {
          const [row] = yield* sql<{ readonly search_text: string | null }>`
            select search_text from contacts where workspace_id = ${workspaceId} and name = ${sample.name}
          `;
          const contactFound = yield* contacts.search(workspaceId, {
            text: sample.query,
            limit: 10,
          });
          const itemFound = yield* priceList.list(workspaceId, {
            text: sample.query,
            includeArchived: false,
          });
          out.push({
            name: sample.name,
            contactSql: row?.search_text ?? null,
            expected: foldText(`${sample.name}\n\n\n`),
            contactHits: contactFound.length,
            priceListHits: itemFound.length,
          });
        }

        const mismatches: Array<string> = [];
        for (const entry of diacriticRows) {
          const [row] = yield* sql<{ readonly search_text: string | null }>`
            select search_text from contacts where workspace_id = ${workspaceId} and id = ${entry.id}::uuid
          `;
          const expected = foldText(`${entry.raw}\n\n\n`);
          if (row?.search_text !== expected) {
            mismatches.push(
              `${entry.id}: got ${JSON.stringify(row?.search_text)} expected ${JSON.stringify(expected)}`,
            );
          }
        }
        return { sampleResults: out, diacriticMismatches: mismatches };
      }),
    );

    for (const r of sampleResults) {
      expect(r.contactSql).toBe(r.expected);
      expect(r.contactHits).toBe(1);
      expect(r.priceListHits).toBe(1);
    }
    expect(diacriticMismatches).toEqual([]);
  });
});
