import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Contacts, type MemberCaller } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { as, type Harness, json, makeHarness, TEST_NOW, type TestUser } from "../harness";

const decodeView = Fn.flow(
  Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String, revision: Schema.Finite })),
  Effect.runSync,
);
const decodeConflict = Fn.flow(
  Schema.decodeUnknownEffect(Schema.Struct({ _tag: Schema.String, reason: Schema.String })),
  Effect.runSync,
);

const UUID_V4 = "550e8400-e29b-41d4-a716-446655440000";

let h: Harness;
let owner: TestUser;
let memberA: MemberCaller;
let memberB: MemberCaller;
let contactA: string;
let contactB: string;

const post = (path: string, body: Schema.Json, headers: Record<string, string> = {}) =>
  h.fetch(path, {
    ...json(body),
    method: "POST",
    headers: { "content-type": "application/json", ...as.mobile(owner), ...headers },
  });

const seedContact = (caller: MemberCaller, name: string) =>
  h.run(
    Effect.gen(function* () {
      const contacts = yield* Contacts;
      const saved = yield* contacts.save(caller, {
        name,
        address: { city: "Praha", country: "CZ" },
        roles: ["customer", "supplier"],
      });
      return yield* Schema.decodeUnknownEffect(Schema.String)(saved["id"]);
    }),
  );

beforeEach(async () => {
  h = makeHarness();
  await h.run(TestClock.setTime(TEST_NOW));
  owner = h.addUser("Olga");
  memberA = await h.createWorkspace(owner);
  memberB = await h.createWorkspace(owner);
  contactA = await seedContact(memberA, "Klient A");
  contactB = await seedContact(memberB, "Klient B");
});

afterEach(async () => {
  await h.dispose();
});

const exerciseAggregate = async ({
  pathA,
  pathB,
  clientId,
  requestKey,
  bodyA,
  bodyB,
}: {
  readonly pathA: string;
  readonly pathB: string;
  readonly clientId: string;
  readonly requestKey: string;
  readonly bodyA: Schema.JsonObject;
  readonly bodyB: Schema.JsonObject;
}) => {
  const created = await post(pathA, { ...bodyA, id: clientId }, { "idempotency-key": requestKey });
  const createdJson: unknown = await created.json();
  const view = decodeView(createdJson);

  const replay = await post(pathA, { ...bodyA, id: clientId }, { "idempotency-key": requestKey });
  const replayJson: unknown = await replay.json();

  const duplicateSameWs = await post(
    pathA,
    { ...bodyA, id: clientId },
    { "idempotency-key": `${requestKey}-other` },
  );
  const duplicateCrossWs = await post(pathB, { ...bodyB, id: clientId });
  const invalidNotUuid = await post(pathA, { ...bodyA, id: "not-a-uuid" });
  const invalidV4 = await post(pathA, { ...bodyA, id: UUID_V4 });

  return {
    createdStatus: created.status,
    createdId: view.id,
    createdRevision: view.revision,
    createdLocation: created.headers.get("location"),
    createdEtag: created.headers.get("etag"),
    createdReplayed: created.headers.get("idempotent-replayed"),
    replayStatus: replay.status,
    replayHeader: replay.headers.get("idempotent-replayed"),
    replayMatches: Bun.deepEquals(replayJson, createdJson, true),
    duplicateSameWsStatus: duplicateSameWs.status,
    duplicateSameWsBody: decodeConflict(await duplicateSameWs.json()),
    duplicateCrossWsStatus: duplicateCrossWs.status,
    duplicateCrossWsBody: decodeConflict(await duplicateCrossWs.json()),
    invalidNotUuidStatus: invalidNotUuid.status,
    invalidV4Status: invalidV4.status,
  };
};

const expectedSummary = (pathA: string, clientId: string) => ({
  createdStatus: 201,
  createdId: clientId,
  createdRevision: 1,
  createdLocation: `${pathA}/${clientId}`,
  createdEtag: '"1"',
  createdReplayed: null,
  replayStatus: 201,
  replayHeader: "true",
  replayMatches: true,
  duplicateSameWsStatus: 409,
  duplicateSameWsBody: { _tag: "Conflict", reason: "duplicate" },
  duplicateCrossWsStatus: 409,
  duplicateCrossWsBody: { _tag: "Conflict", reason: "duplicate" },
  invalidNotUuidStatus: 422,
  invalidV4Status: 422,
});

describe("client-minted UUIDv7 create IDs across all 5 offline-creatable aggregates", () => {
  test("POST /documents (createDraft)", async () => {
    const pathA = `/api/v1/workspaces/${memberA.workspaceId}/documents`;
    const clientId = "0193bbbb-0000-7000-8000-000000000001";
    const result = await exerciseAggregate({
      pathA,
      pathB: `/api/v1/workspaces/${memberB.workspaceId}/documents`,
      clientId,
      requestKey: "http-client-id-doc-1",
      bodyA: {
        kind: "invoice",
        contact: contactA,
        lines: [{ description: "Služba", quantity: "1", unitPrice: "1000.00" }],
      },
      bodyB: {
        kind: "invoice",
        contact: contactB,
        lines: [{ description: "Služba", quantity: "1", unitPrice: "1000.00" }],
      },
    });
    expect(result).toEqual(expectedSummary(pathA, clientId));
  });

  test("POST /contacts (create)", async () => {
    const pathA = `/api/v1/workspaces/${memberA.workspaceId}/contacts`;
    const clientId = "0193bbbb-0000-7000-8000-000000000002";
    const result = await exerciseAggregate({
      pathA,
      pathB: `/api/v1/workspaces/${memberB.workspaceId}/contacts`,
      clientId,
      requestKey: "http-client-id-contact-1",
      bodyA: { name: "Nový kontakt s.r.o.", roles: ["customer"] },
      bodyB: { name: "Jiný kontakt s.r.o.", roles: ["customer"] },
    });
    expect(result).toEqual(expectedSummary(pathA, clientId));
  });

  test("POST /price-list-items (create)", async () => {
    const pathA = `/api/v1/workspaces/${memberA.workspaceId}/price-list-items`;
    const clientId = "0193bbbb-0000-7000-8000-000000000003";
    const result = await exerciseAggregate({
      pathA,
      pathB: `/api/v1/workspaces/${memberB.workspaceId}/price-list-items`,
      clientId,
      requestKey: "http-client-id-item-1",
      bodyA: { name: "Konzultace", unitPrice: "1500.00", currency: "CZK" },
      bodyB: { name: "Konzultace B", unitPrice: "1500.00", currency: "CZK" },
    });
    expect(result).toEqual(expectedSummary(pathA, clientId));
  });

  test("POST /templates (create)", async () => {
    const pathA = `/api/v1/workspaces/${memberA.workspaceId}/templates`;
    const clientId = "0193bbbb-0000-7000-8000-000000000004";
    const result = await exerciseAggregate({
      pathA,
      pathB: `/api/v1/workspaces/${memberB.workspaceId}/templates`,
      clientId,
      requestKey: "http-client-id-tpl-1",
      bodyA: {
        name: "Měsíční paušál",
        kind: "invoice",
        contact: contactA,
        lines: [{ description: "Paušál", quantity: "1", unitPrice: "2000.00" }],
      },
      bodyB: {
        name: "Měsíční paušál B",
        kind: "invoice",
        contact: contactB,
        lines: [{ description: "Paušál", quantity: "1", unitPrice: "2000.00" }],
      },
    });
    expect(result).toEqual(expectedSummary(pathA, clientId));
  });

  test("POST /expenses (record)", async () => {
    const pathA = `/api/v1/workspaces/${memberA.workspaceId}/expenses`;
    const clientId = "0193bbbb-0000-7000-8000-000000000005";
    const result = await exerciseAggregate({
      pathA,
      pathB: `/api/v1/workspaces/${memberB.workspaceId}/expenses`,
      clientId,
      requestKey: "http-client-id-exp-1",
      bodyA: {
        supplier: { contact: contactA },
        issuedOn: "2026-11-20",
        currency: "CZK",
        total: "121.00",
      },
      bodyB: {
        supplier: { contact: contactB },
        issuedOn: "2026-11-20",
        currency: "CZK",
        total: "121.00",
      },
    });
    expect(result).toEqual(expectedSummary(pathA, clientId));
  });
});
