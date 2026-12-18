import { describe, expect, test } from "bun:test";
import { CoreStore, ExpensesRepo, RecurringRepo, WorkspacesRepo } from "@kvitbit/core";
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
import * as BigDecimal from "effect/BigDecimal";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { ExpensesRepoSql } from "../../src/persistence/repos/expenses";
import { RecurringRepoSql } from "../../src/persistence/repos/recurring";
import { WorkspacesRepoSql } from "../../src/persistence/repos/workspaces";
import { runStore, seedWorkspace } from "./support";

const Repos = Layer.mergeAll(WorkspacesRepoSql, ExpensesRepoSql, RecurringRepoSql);
const now = "2026-12-01T10:00:00.000Z";

const run = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    WorkspacesRepo | ExpensesRepo | RecurringRepo | CoreStore | SqlClient.SqlClient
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
});
