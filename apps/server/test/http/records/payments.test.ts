import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { strictEqual } from "node:assert/strict";
import {
  ContactId,
  Contacts,
  type DocumentId,
  Documents,
  IsoDate,
  type MemberCaller,
} from "@kvitbit/domain/contract";
import { UiError } from "@kvitbit/ui-port/api";
import { LocalEngine, LocalMemory, LocalRemote, type Origin } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { as, type Harness, json, makeHarness, type TestUser } from "../harness";

const decodeIds = Fn.flow(
  Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String }))),
  Effect.runSync,
);
const decodeRecordedPayment = Fn.flow(
  Schema.decodeUnknownEffect(
    Schema.Struct({ payment: Schema.Struct({ id: Schema.String }), settlement: Schema.String }),
  ),
  Effect.runSync,
);

let h: Harness;
let owner: TestUser;
let member: MemberCaller;
let wsBase: string;
let documentId: DocumentId;
let customerId: ContactId;
let expenseId: string;

beforeEach(async () => {
  h = makeHarness();
  owner = h.addUser("Olga");
  member = await h.createWorkspace(owner, { name: "Alfa s.r.o.", taxRegime: "vat_payer" });
  wsBase = `/api/v1/workspaces/${member.workspaceId}`;

  const seeded = await h.run(
    Effect.gen(function* () {
      const contacts = yield* Contacts;
      const documents = yield* Documents;
      const contact = yield* contacts.save(member, {
        name: "Odběratel a.s.",
        ico: "25596641",
        address: { city: "Brno", country: "CZ" },
        roles: ["customer", "supplier"],
      });
      const contactId = yield* Schema.decodeUnknownEffect(ContactId)(contact["id"]);
      const doc = yield* documents.issue(member, {
        input: {
          kind: "invoice",
          contact: contactId,
          issuedOn: IsoDate.make("2026-11-20"),
          due: { inDays: 14 },
          lines: [
            {
              description: "Služba",
              quantity: BigDecimal.fromStringUnsafe("1"),
              unitPrice: BigDecimal.fromStringUnsafe("1000.00"),
            },
          ],
        },
      });
      return { contactId, documentId: doc.id };
    }),
  );
  documentId = seeded.documentId;
  customerId = seeded.contactId;

  const expInit = json({
    supplier: { contact: seeded.contactId },
    supplierDocumentNumber: "N-2026-01",
    issuedOn: "2026-11-20",
    taxableSupplyOn: "2026-11-20",
    dueOn: "2026-12-04",
    currency: "CZK",
    total: "500.00",
    vat: [{ treatment: "outside_scope", base: "500.00", vat: "0.00" }],
  });
  const expRes = await h.fetch(`${wsBase}/expenses`, {
    ...expInit,
    method: "POST",
    headers: { "content-type": "application/json", ...as.mobile(owner) },
  });
  strictEqual(expRes.status, 201);
  expenseId = Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(
    await expRes.json(),
  ).pipe(Effect.runSync).id;
});

afterEach(async () => {
  await h.dispose();
});

const postPayment = (body: Schema.Json, headers: Record<string, string> = {}) => {
  const init = json(body);
  return h.fetch(`${wsBase}/payments`, {
    ...init,
    method: "POST",
    headers: { "content-type": "application/json", ...as.mobile(owner), ...headers },
  });
};

// Recreate the store and session while keeping only the device's persisted data.
// The test sends explicit HTTP requests below. A background submission is a defect.
const openPaymentForm = (origin: Origin) =>
  Effect.gen(function* () {
    const ports = yield* LocalMemory.tab(origin, { locksAvailable: true });
    const clock = yield* LocalMemory.clock(1_700_000_000_000);
    const offline = () => Effect.fail(UiError.offline);
    const engine = yield* LocalEngine.makeEngine.pipe(
      Effect.provide([
        ports,
        LocalMemory.clockLayer(clock),
        Layer.succeed(LocalRemote, {
          preferences: offline(),
          lookups: offline,
          site: offline,
          changes: offline,
          get: offline,
          list: offline,
          send: () => Effect.die("unexpected outbox submission"),
          online: () => {
            throw new Error("unexpected online submission");
          },
        }),
      ]),
    );
    yield* LocalEngine.makeSession(engine).activate(owner.id);
    return LocalEngine.makeStore(engine);
  });

describe("payments group", () => {
  test("losing a partial payment response then restarting cannot pay the same balance twice", async () => {
    const current = () => h.run(Effect.flatMap(Documents, (d) => d.get(member, documentId)));
    const original = await current();
    const origin = await Effect.runPromise(LocalMemory.makeOrigin);
    const target = { workspaceId: member.workspaceId, documentId };
    const draft = {
      amount: "400",
      paidOn: "2026-11-21",
      method: "cash",
      revision: original.revision,
    } as const;
    const submit = (key: string, revision: number) =>
      postPayment(
        {
          target: { document: documentId },
          amount: { amount: draft.amount, currency: "CZK" },
          paidOn: draft.paidOn,
          method: draft.method,
        },
        { "if-match": `"${revision}"`, "idempotency-key": key },
      );
    await Effect.gen(function* () {
      const first = yield* openPaymentForm(origin);
      yield* first.paymentDraft({ ...target, action: "save", draft });
      // Drop the reply before the client can clear its form.
      yield* Effect.promise(() => submit("lost-payment", original.revision));
    }).pipe(Effect.scoped, Effect.runPromise);
    const advanced = await current();
    expect(advanced.settlement).toBe("partially_paid");
    const restored = await Effect.gen(function* () {
      const restarted = yield* openPaymentForm(origin);
      const queued = yield* restarted.outbox({
        _tag: "Workspace",
        workspaceId: member.workspaceId,
      });
      expect(queued).toEqual([]);
      return yield* restarted.paymentDraft({ ...target, action: "read" });
    }).pipe(Effect.scoped, Effect.runPromise);
    strictEqual(restored?.revision, original.revision);
    expect(advanced.revision).toBeGreaterThan(restored.revision);
    expect((await submit("fresh-attempt", restored.revision)).status).toBe(412);
    const replay = await submit("lost-payment", restored.revision);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    const listed = await h.fetch(`${wsBase}/documents/${documentId}/payments`, {
      headers: as.mobile(owner),
    });
    expect(decodeIds(await listed.json())).toHaveLength(1);
    expect((await current()).revision).toBe(advanced.revision);
  });

  test("record for document returns 201 + Location, replays Idempotency-Key, and lists via listForDocument", async () => {
    const first = await postPayment(
      {
        target: { document: documentId },
        amount: { amount: "400.00", currency: "CZK" },
        paidOn: "2026-11-21",
        method: "bank_transfer",
        note: "Záloha",
      },
      { "idempotency-key": "pay-doc-0001" },
    );
    expect(first.status).toBe(201);
    const firstBody = await first.json();
    const body = decodeRecordedPayment(firstBody);
    expect(body.settlement).toBe("partially_paid");
    expect(first.headers.get("location")).toBe(`${wsBase}/payments/${body.payment.id}`);

    const replay = await postPayment(
      {
        target: { document: documentId },
        amount: { amount: "400.00", currency: "CZK" },
        paidOn: "2026-11-21",
        method: "bank_transfer",
        note: "Záloha",
      },
      { "idempotency-key": "pay-doc-0001" },
    );
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await replay.json()).toEqual(firstBody);

    const listed = await h.fetch(`${wsBase}/documents/${documentId}/payments`, {
      headers: as.mobile(owner),
    });
    expect(listed.status).toBe(200);
    const items = decodeIds(await listed.json());
    expect(Arr.map(items, (p) => p.id)).toEqual([body.payment.id]);
  });

  test("If-Match allows a replay but rejects another confirmation of the same balance", async () => {
    const doc = await h.run(Effect.flatMap(Documents, (d) => d.get(member, documentId)));
    const body = { target: { document: documentId }, amount: { amount: "400", currency: "CZK" } };
    const headers = { "if-match": `"${doc.revision}"`, "idempotency-key": "payment-first" };
    const first = await postPayment(body, headers);
    expect(first.status).toBe(201);
    const replay = await postPayment(body, headers);
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await replay.json()).toEqual(await first.json());

    const stale = await postPayment(body, { ...headers, "idempotency-key": "payment-second" });
    expect(stale.status).toBe(412);
    expect(stale.headers.get("etag")).toBe(`"${doc.revision + 1}"`);
    expect(await stale.json()).toMatchObject({
      _tag: "PreconditionFailed",
      currentRevision: doc.revision + 1,
    });
    const listed = await h.fetch(`${wsBase}/documents/${documentId}/payments`, {
      headers: as.mobile(owner),
    });
    expect(decodeIds(await listed.json())).toHaveLength(1);
  });

  test("If-Match also guards the locked expense when recording a payment", async () => {
    const res = await postPayment({ target: { expense: expenseId } }, { "if-match": '"0"' });
    expect(res.status).toBe(412);
  });

  test("record for a Proforma returns the issued Payment Tax Document", async () => {
    const proforma = await h.run(
      Effect.flatMap(Documents, (documents) =>
        documents.issue(member, {
          input: {
            kind: "proforma",
            contact: customerId,
            issuedOn: IsoDate.make("2026-11-20"),
            due: { inDays: 14 },
            lines: [
              {
                description: "Služba",
                quantity: BigDecimal.fromStringUnsafe("1"),
                unitPrice: BigDecimal.fromStringUnsafe("1000"),
              },
            ],
          },
        }),
      ),
    );
    const res = await postPayment({
      target: { document: proforma.id },
      amount: { amount: "400", currency: "CZK" },
      paidOn: "2026-11-21",
      method: "bank_transfer",
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({
      issued: [{ kind: "payment_tax_document", lines: [{ quantity: "1" }] }],
    });
  });

  test("record for expense, listForExpense, and remove returns 204", async () => {
    const res = await postPayment({
      target: { expense: expenseId },
      paidOn: "2026-11-22",
      method: "card",
    });
    expect(res.status).toBe(201);
    const recorded = decodeRecordedPayment(await res.json());
    expect(recorded.settlement).toBe("paid");

    const listed = await h.fetch(`${wsBase}/expenses/${expenseId}/payments`, {
      headers: as.mobile(owner),
    });
    expect(listed.status).toBe(200);
    const items = decodeIds(await listed.json());
    expect(Arr.map(items, (p) => p.id)).toEqual([recorded.payment.id]);

    const removeInit = json({ reason: "Zadáno omylem" });
    const removed = await h.fetch(`${wsBase}/payments/${recorded.payment.id}/remove`, {
      ...removeInit,
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(owner) },
    });
    expect(removed.status).toBe(204);

    const afterRemove = await h.fetch(`${wsBase}/expenses/${expenseId}/payments`, {
      headers: as.mobile(owner),
    });
    expect(afterRemove.status).toBe(200);
    expect(await afterRemove.json()).toEqual([]);
  });

  test("remove rejects empty reason with 422 and unknown payment with 404", async () => {
    const emptyInit = json({ reason: "" });
    const emptyRes = await h.fetch(
      `${wsBase}/payments/01900000-0000-7000-8000-000000000099/remove`,
      {
        ...emptyInit,
        method: "POST",
        headers: { "content-type": "application/json", ...as.mobile(owner) },
      },
    );
    expect(emptyRes.status).toBe(422);

    const validInit = json({ reason: "Storno" });
    const missing = await h.fetch(
      `${wsBase}/payments/01900000-0000-7000-8000-000000000099/remove`,
      {
        ...validInit,
        method: "POST",
        headers: { "content-type": "application/json", ...as.mobile(owner) },
      },
    );
    expect(missing.status).toBe(404);
  });
});
