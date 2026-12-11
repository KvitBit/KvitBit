import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  BankAccountId,
  EmailTexts,
  NumberingSeriesView,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { as, type Harness, json, makeHarness, TEST_NOW, type TestUser } from "../harness";

let h: Harness;
let owner: TestUser;
let workspaceId: WorkspaceId;
let base: string;

const decodeWorkspace = Fn.flow(
  Schema.decodeUnknownEffect(
    Schema.Struct({
      id: WorkspaceId,
      name: Schema.String,
      revision: Schema.Int,
      closed: Schema.Boolean,
      issuingEntity: Schema.Struct({ name: Schema.String }),
      emailTexts: EmailTexts.pipe(Schema.NullOr, Schema.optional),
      defaults: Schema.Struct({ dueDays: Schema.Int }),
    }),
  ),
  Effect.runSync,
);
const BankAccount = Schema.Struct({
  id: BankAccountId,
  name: Schema.String,
  isDefault: Schema.Boolean,
  revision: Schema.Int,
});
const decodeBankAccount = Fn.flow(Schema.decodeUnknownEffect(BankAccount), Effect.runSync);
const decodeBankAccounts = Fn.flow(
  Schema.decodeUnknownEffect(Schema.Array(BankAccount)),
  Effect.runSync,
);
const decodeSeries = Fn.flow(Schema.decodeUnknownEffect(NumberingSeriesView), Effect.runSync);
const decodeSeriesList = Fn.flow(
  Schema.decodeUnknownEffect(Schema.Array(NumberingSeriesView)),
  Effect.runSync,
);

const req = (
  path: string,
  method: string,
  body?: Schema.Json,
  headers: Record<string, string> = {},
) => {
  const init = body === undefined ? {} : json(body);
  return h.fetch(`${base}${path}`, {
    ...init,
    method,
    headers: {
      ...(body === undefined ? undefined : { "content-type": "application/json" }),
      ...as.mobile(owner),
      ...headers,
    },
  });
};

beforeEach(async () => {
  h = makeHarness();
  await h.run(TestClock.setTime(TEST_NOW));
  owner = h.addUser("Olga");
  const member = await h.createWorkspace(owner, { name: "Alfa s.r.o." });
  workspaceId = member.workspaceId;
  base = `/api/v1/workspaces/${workspaceId}`;
});

afterEach(async () => {
  await h.dispose();
});

describe("workspace group", () => {
  test("current returns WorkspaceView with ETag", async () => {
    const res = await req("", "GET");
    expect(res.status).toBe(200);
    const view = decodeWorkspace(await res.json());
    expect(view.id).toBe(workspaceId);
    expect(view.name).toBe("Alfa s.r.o.");
    expect(res.headers.get("etag")).toBe(`"${view.revision}"`);
  });

  test("updateIssuingEntity enforces If-Match (428 / 412 / 200)", async () => {
    const cur = decodeWorkspace(await (await req("", "GET")).json());
    const patch = {
      name: "Alfa Nová s.r.o.",
      address: { street: "Vodičkova 1", city: "Praha", postalCode: "11000", country: "CZ" },
    };

    const missing = await req("/issuing-entity", "PATCH", patch);
    expect(missing.status).toBe(428);
    expect(await missing.json()).toMatchObject({
      _tag: "PreconditionRequired",
      code: "PreconditionRequired",
      message: expect.any(String),
    });

    const stale = await req("/issuing-entity", "PATCH", patch, {
      "if-match": `"${cur.revision + 9}"`,
    });
    expect(stale.status).toBe(412);
    expect(await stale.json()).toMatchObject({
      _tag: "PreconditionFailed",
      code: "PreconditionFailed",
      message: expect.any(String),
      currentRevision: cur.revision,
    });
    expect(stale.headers.get("etag")).toBe(`"${cur.revision}"`);

    const ok = await req("/issuing-entity", "PATCH", patch, { "if-match": `"${cur.revision}"` });
    expect(ok.status).toBe(200);
    const updated = decodeWorkspace(await ok.json());
    expect(updated.issuingEntity.name).toBe("Alfa Nová s.r.o.");
    expect(ok.headers.get("etag")).toBe(`"${updated.revision}"`);
  });

  test("updateSettings enforces If-Match and updates defaults and email texts", async () => {
    const cur = decodeWorkspace(await (await req("", "GET")).json());
    const missing = await req("/settings", "PATCH", { defaults: { dueDays: 30 } });
    expect(missing.status).toBe(428);

    const emailTexts = {
      document: { cs: { subject: "Doklad {number}" } },
      reminder: { en: { body: "Due {dueOn}" } },
    };
    const ok = await req(
      "/settings",
      "PATCH",
      { defaults: { dueDays: 30 }, emailTexts },
      { "if-match": `"${cur.revision}"` },
    );
    expect(ok.status).toBe(200);
    const updated = decodeWorkspace(await ok.json());
    expect(updated.defaults.dueDays).toBe(30);
    expect(updated.emailTexts).toEqual(emailTexts);
    expect(decodeWorkspace(await (await req("", "GET")).json()).emailTexts).toEqual(emailTexts);
    expect(ok.headers.get("etag")).toBe(`"${updated.revision}"`);
  });

  test("bank accounts: create (201 + Location + Idempotency-Key), list, update, remove with replacement", async () => {
    const acc1Input = {
      name: "Provozní CZK",
      iban: "CZ6508000000192000145399",
      bic: "GIBACZPX",
      currency: "CZK",
      isDefault: true,
    };
    const create1 = await req("/bank-accounts", "POST", acc1Input, {
      "idempotency-key": "bank-key-0001",
    });
    expect(create1.status).toBe(201);
    const acc1Wire = await create1.json();
    const acc1 = decodeBankAccount(acc1Wire);
    expect(create1.headers.get("location")).toBe(`${base}/bank-accounts/${acc1.id}`);
    expect(create1.headers.get("etag")).toBe(`"${acc1.revision}"`);
    expect(create1.headers.get("idempotent-replayed")).toBeNull();

    // Replay returns the same account with Idempotent-Replayed: true and ETag
    const replay = await req("/bank-accounts", "POST", acc1Input, {
      "idempotency-key": "bank-key-0001",
    });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(replay.headers.get("etag")).toBe(`"${acc1.revision}"`);
    expect(await replay.json()).toEqual(acc1Wire);

    // Mismatch on same key -> 409
    const mismatch = await req(
      "/bank-accounts",
      "POST",
      { ...acc1Input, name: "Jiný název" },
      { "idempotency-key": "bank-key-0001" },
    );
    expect(mismatch.status).toBe(409);

    // List returns the created account
    const listed = await req("/bank-accounts", "GET");
    expect(listed.status).toBe(200);
    expect(Arr.map(decodeBankAccounts(await listed.json()), (a) => a.id)).toContain(acc1.id);

    // Update account: missing If-Match -> 428, weak -> 422, stale -> 412, current -> 200 + new ETag
    const missingPre = await req(`/bank-accounts/${acc1.id}`, "PUT", {
      ...acc1Input,
      name: "Hlavní CZK",
    });
    expect(missingPre.status).toBe(428);

    const weakPre = await req(
      `/bank-accounts/${acc1.id}`,
      "PUT",
      { ...acc1Input, name: "Hlavní CZK" },
      { "if-match": 'W/"1"' },
    );
    expect(weakPre.status).toBe(422);

    const stalePre = await req(
      `/bank-accounts/${acc1.id}`,
      "PUT",
      { ...acc1Input, name: "Hlavní CZK" },
      { "if-match": '"99"' },
    );
    expect(stalePre.status).toBe(412);
    expect(stalePre.headers.get("etag")).toBe(`"${acc1.revision}"`);

    const updatedRes = await req(
      `/bank-accounts/${acc1.id}`,
      "PUT",
      { ...acc1Input, name: "Hlavní CZK" },
      { "if-match": `"${acc1.revision}"` },
    );
    expect(updatedRes.status).toBe(200);
    const updatedAcc1 = decodeBankAccount(await updatedRes.json());
    expect(updatedAcc1.name).toBe("Hlavní CZK");
    expect(updatedAcc1.revision).toBe(acc1.revision + 1);
    expect(updatedRes.headers.get("etag")).toBe(`"${updatedAcc1.revision}"`);

    // Removing without If-Match -> 428; weak -> 422; stale -> 412 + ETag; default without replacement -> 409
    const removeMissingPre = await req(`/bank-accounts/${acc1.id}`, "DELETE");
    expect(removeMissingPre.status).toBe(428);

    const removeWeakPre = await req(`/bank-accounts/${acc1.id}`, "DELETE", undefined, {
      "if-match": 'W/"2"',
    });
    expect(removeWeakPre.status).toBe(422);

    const removeStalePre = await req(`/bank-accounts/${acc1.id}`, "DELETE", undefined, {
      "if-match": `"${acc1.revision}"`,
    });
    expect(removeStalePre.status).toBe(412);
    expect(removeStalePre.headers.get("etag")).toBe(`"${updatedAcc1.revision}"`);

    const blocked = await req(`/bank-accounts/${acc1.id}`, "DELETE", undefined, {
      "if-match": `"${updatedAcc1.revision}"`,
    });
    expect(blocked.status).toBe(409);

    // Create second CZK account and remove first with ?replacement=
    const create2 = await req("/bank-accounts", "POST", {
      name: "Záložní CZK",
      iban: "CZ5855000000001265098001",
      currency: "CZK",
    });
    expect(create2.status).toBe(201);
    const acc2 = decodeBankAccount(await create2.json());
    expect(create2.headers.get("etag")).toBe(`"${acc2.revision}"`);

    const removed = await req(
      `/bank-accounts/${acc1.id}?replacement=${acc2.id}`,
      "DELETE",
      undefined,
      { "if-match": `"${updatedAcc1.revision}"` },
    );
    expect(removed.status).toBe(204);

    const after = decodeBankAccounts(await (await req("/bank-accounts", "GET")).json());
    expect(Arr.map(after, (a) => a.id)).toEqual([acc2.id]);
    expect(after[0]?.isDefault).toBe(true);
  });

  test("numbering series: list, create (201 + Location + Idempotency-Key), update", async () => {
    const listRes = await req("/numbering-series", "GET");
    expect(listRes.status).toBe(200);
    const defaults = decodeSeriesList(await listRes.json());
    expect(defaults.length).toBeGreaterThanOrEqual(3);

    const seriesInput = {
      kind: "invoice",
      name: "Exportní faktury",
      pattern: "EX-YYYY-NNNN",
      nextNumber: 1,
      isDefault: false,
    };
    const createRes = await req("/numbering-series", "POST", seriesInput, {
      "idempotency-key": "series-key-001",
    });
    expect(createRes.status).toBe(201);
    const createdWire = await createRes.json();
    const created = decodeSeries(createdWire);
    expect(createRes.headers.get("location")).toBe(`${base}/numbering-series/${created.id}`);

    const replay = await req("/numbering-series", "POST", seriesInput, {
      "idempotency-key": "series-key-001",
    });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await replay.json()).toEqual(createdWire);

    const updateRes = await req(`/numbering-series/${created.id}`, "PUT", {
      ...seriesInput,
      name: "Exportní faktury EU",
    });
    expect(updateRes.status).toBe(200);
    expect(decodeSeries(await updateRes.json()).name).toBe("Exportní faktury EU");
  });

  test("close enforces A6 fresh session (API key 401, stale session 401, wrong name 422, fresh 204)", async () => {
    // API key cannot close (not a session)
    const apiKeyRes = await h.fetch(`${base}/close`, {
      ...json({ confirmName: "Alfa s.r.o." }),
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...as.apiKey(owner, workspaceId, ["workspace:write", "workspace:read"]),
      },
    });
    expect(apiKeyRes.status).toBe(401);
    expect(await apiKeyRes.json()).toMatchObject({
      _tag: "Unauthorized",
      code: "Unauthorized",
      message: expect.any(String),
      reason: "credential_not_allowed",
    });

    // Stale session (> 5 min old) -> 401 reauthentication_required
    await h.run(TestClock.setTime(TEST_NOW + 5 * 60 * 1000 + 1));
    const staleRes = await req("/close", "POST", { confirmName: "Alfa s.r.o." });
    expect(staleRes.status).toBe(401);
    expect(await staleRes.json()).toMatchObject({
      _tag: "Unauthorized",
      code: "Unauthorized",
      message: expect.any(String),
      reason: "reauthentication_required",
    });

    // Fresh session (within 5 min)
    await h.run(TestClock.setTime(TEST_NOW + 4 * 60 * 1000));
    const wrongName = await req("/close", "POST", { confirmName: "Wrong" });
    expect(wrongName.status).toBe(422);

    const closedRes = await req("/close", "POST", { confirmName: "Alfa s.r.o." });
    expect(closedRes.status).toBe(204);

    const after = decodeWorkspace(await (await req("", "GET")).json());
    expect(after.closed).toBe(true);
  });
});
