import { afterEach, describe, expect, test } from "bun:test";
import { httpEndpointPolicies } from "@kvitbit/api-contract";
import {
  BankAccountInput,
  ContactId,
  Contacts,
  CurrencyCode,
  Documents,
  Expenses,
  IsoDate,
  Templates,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { CoreOperations, CoreOperationsLive } from "../../src/operations";
import { as, type Harness, json, makeHarness } from "./harness";

const VALID_IBAN = "CZ6508000000192000145399";
const REVISION_ETAG_RE = /^"\d+"$/;
const decodeId = Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }));
const decodeContactId = Schema.decodeUnknownEffect(ContactId);
const decodePageIds = Schema.decodeUnknownEffect(
  Schema.Struct({ items: Schema.Array(Schema.Struct({ id: Schema.String })) }),
);

describe("WS-06B operations, provisioning, template preview-use, and SQL filters", () => {
  let h: Harness | undefined;

  afterEach(async () => {
    await h?.dispose();
    h = undefined;
  });

  test("CoreOperationsLive registers every MCP-exposed HTTP operation", async () => {
    h = makeHarness();
    const missing = await h.run(
      Effect.gen(function* () {
        const operations = yield* CoreOperations;
        const uncovered: string[] = [];
        for (const [id, policy] of httpEndpointPolicies) {
          if ("action" in policy && !operations.hasOperation(id)) uncovered.push(id);
        }
        return uncovered;
      }).pipe(Effect.provide(CoreOperationsLive)),
    );
    expect(missing).toEqual([]);
  });

  test("POST /api/v1/workspaces/provision is atomic, sets Location + ETag, and replays idempotently", async () => {
    h = makeHarness();
    const owner = h.addUser("Provision Owner");
    const headers = {
      "content-type": "application/json",
      "idempotency-key": "prov-http-1",
      ...as.mobile(owner),
    };
    const payload = {
      workspace: { name: "Atomic Co", taxRegime: "vat_payer" },
      issuingEntity: { dic: "CZ27074358" },
      bankAccount: { name: "Main CZK", iban: VALID_IBAN, currency: "CZK", isDefault: true },
      series: [{ kind: "invoice", name: "Primary", pattern: "A-YYYY-NNNN", isDefault: true }],
    };

    const created = await h.fetch("/api/v1/workspaces/provision", {
      ...json(payload),
      method: "POST",
      headers,
    });
    expect(created.status).toBe(201);
    const body = await created.json();
    const { id } = Effect.runSync(decodeId(body));
    expect(created.headers.get("location")).toBe(`/api/v1/workspaces/${id}`);
    expect(created.headers.get("etag")).toMatch(REVISION_ETAG_RE);
    expect(body).toMatchObject({
      name: "Atomic Co",
      issuingEntity: { dic: "CZ27074358" },
      bankAccounts: [expect.objectContaining({ iban: VALID_IBAN, currency: "CZK" })],
    });

    const replay = await h.fetch("/api/v1/workspaces/provision", {
      ...json(payload),
      method: "POST",
      headers,
    });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await replay.json()).toEqual(body);

    // Invalid bank account rolls back the entire workspace.
    const failed = await h.fetch("/api/v1/workspaces/provision", {
      ...json({
        workspace: { name: "Should Rollback" },
        bankAccount: { name: "Broken", iban: "BAD", currency: "CZK" },
      }),
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(owner) },
    });
    expect(failed.status).toBe(422);
    const mine = await h.fetch("/api/v1/workspaces", { headers: as.mobile(owner) });
    expect(await mine.json()).toHaveLength(1);
  });

  test("SQL pushdown filters work for expenses (supplierContactId), contacts (ico), reports (contactId), and templates.previewUse", async () => {
    h = makeHarness();
    const owner = h.addUser("Filter Owner");
    const caller = await h.createWorkspace(owner, { name: "Filter WS", taxRegime: "vat_payer" });
    const wsBase = `/api/v1/workspaces/${caller.workspaceId}`;

    const seeded = await h.run(
      Effect.gen(function* () {
        const workspaces = yield* Workspaces;
        const contacts = yield* Contacts;
        const expenses = yield* Expenses;
        const documents = yield* Documents;
        const templates = yield* Templates;

        yield* workspaces.saveBankAccount(
          caller,
          BankAccountInput.make({
            name: "Main CZK",
            iban: VALID_IBAN,
            currency: CurrencyCode.make("CZK"),
            isDefault: true,
          }),
        );
        const c1 = yield* contacts.save(caller, {
          name: "Supplier One",
          ico: "27074358",
          roles: ["customer", "supplier"],
        });
        const c2 = yield* contacts.save(caller, {
          name: "Supplier Two",
          ico: "45274649",
          roles: ["customer", "supplier"],
        });
        const c1Id = yield* decodeContactId(c1["id"]);
        const c2Id = yield* decodeContactId(c2["id"]);
        const e1 = yield* expenses.record(caller, {
          status: "incomplete",
          supplier: { contact: c1Id },
          issuedOn: IsoDate.make("2026-11-10"),
          currency: CurrencyCode.make("CZK"),
        });
        yield* expenses.record(caller, {
          status: "incomplete",
          supplier: { contact: c2Id },
          issuedOn: IsoDate.make("2026-11-11"),
          currency: CurrencyCode.make("CZK"),
        });
        yield* documents.issue(caller, {
          input: {
            kind: "invoice",
            contact: c1Id,
            issuedOn: IsoDate.make("2026-11-10"),
            lines: [
              {
                description: "Work A",
                quantity: BigDecimal.fromNumberUnsafe(1),
                unit: "ks",
                unitPrice: BigDecimal.fromNumberUnsafe(1000),
                vat: "standard",
              },
            ],
          },
        });
        yield* documents.issue(caller, {
          input: {
            kind: "invoice",
            contact: c2Id,
            issuedOn: IsoDate.make("2026-11-11"),
            lines: [
              {
                description: "Work B",
                quantity: BigDecimal.fromNumberUnsafe(1),
                unit: "ks",
                unitPrice: BigDecimal.fromNumberUnsafe(2000),
                vat: "standard",
              },
            ],
          },
        });
        const tpl = yield* templates.save(caller, {
          name: "Monthly Retainer",
          kind: "invoice",
          contact: c1Id,
          note: "Base note",
          lines: [
            {
              description: "Retainer",
              quantity: BigDecimal.fromNumberUnsafe(1),
              unit: "h",
              unitPrice: BigDecimal.fromNumberUnsafe(500),
              vat: "standard",
            },
          ],
        });
        const { id: tplId } = yield* decodeId(tpl);
        const { id: e1Id } = yield* decodeId(e1);
        return { c1Id, e1Id, tplId };
      }),
    );

    const contactsRes = await h.fetch(`${wsBase}/contacts?ico=27074358`, {
      headers: as.mobile(owner),
    });
    expect(contactsRes.status).toBe(200);
    const contactsPage = Effect.runSync(decodePageIds(await contactsRes.json()));
    expect(Arr.map(contactsPage.items, (i) => i.id)).toEqual([seeded.c1Id]);

    const expensesRes = await h.fetch(`${wsBase}/expenses?supplierContactId=${seeded.c1Id}`, {
      headers: as.mobile(owner),
    });
    expect(expensesRes.status).toBe(200);
    const expensesJson = await expensesRes.json();
    expect(expensesJson).toMatchObject({
      items: [expect.objectContaining({ id: seeded.e1Id, supplierContactId: seeded.c1Id })],
    });

    const receivablesRes = await h.fetch(
      `${wsBase}/reports/receivables?from=2026-11-01&to=2026-11-30&contactId=${seeded.c1Id}`,
      { headers: as.mobile(owner) },
    );
    expect(receivablesRes.status).toBe(200);
    expect(await receivablesRes.json()).toMatchObject({
      report: "receivables",
      total: { amount: "1210", currency: "CZK" },
      buckets: expect.arrayContaining([
        expect.objectContaining({
          count: 1,
          documents: [
            expect.objectContaining({ contact: { id: seeded.c1Id, name: "Supplier One" } }),
          ],
        }),
      ]),
    });

    const previewRes = await h.fetch(`${wsBase}/templates/${seeded.tplId}/preview-use`, {
      ...json({ patch: { note: "Patched note" } }),
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(owner) },
    });
    expect(previewRes.status).toBe(200);
    expect(await previewRes.json()).toMatchObject({
      kind: "invoice",
      contact: seeded.c1Id,
      note: "Patched note",
    });

    // Ensure preview-use created no draft.
    const docsRes = await h.fetch(`${wsBase}/documents?status=draft`, {
      headers: as.mobile(owner),
    });
    expect(await docsRes.json()).toMatchObject({ items: [] });
  });
});
