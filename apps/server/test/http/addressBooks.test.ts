import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { ContactsModule } from "@kvitbit/core";
import { AddressBookId, Conflict, Contacts, type MemberCaller } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { fakeAddressBooks } from "./addressBooks-fake";
import { as, type Harness, json, makeHarness, type TestUser } from "./harness";

const BOOK_1 = AddressBookId.make("0192f0c4-0000-7000-8000-000000000001");
const BOOK_9 = AddressBookId.make("0192f0c4-0000-7000-8000-000000000009");

const view = {
  id: BOOK_1,
  name: "Firma",
  kind: "carddav" as const,
  url: "https://dav.example.cz/books/firma/",
  hasCredentials: true,
  health: "healthy" as const,
  unstableSince: null,
  lastProbeAt: null,
  revision: 3,
};

let h: Harness;
let owner: TestUser;
let member: MemberCaller;
let base: string;
let calls: Array<{ readonly method: string; readonly args: ReadonlyArray<unknown> }>;
let contact: ContactsModule.ContactViewData;

const record = (method: string, args: ReadonlyArray<unknown>) => {
  calls.push({ method, args });
};

beforeEach(async () => {
  calls = [];
  h = makeHarness({
    addressBooks: fakeAddressBooks({
      list: () => Effect.succeed([view]),
      get: (_caller, id) => Effect.succeed({ ...view, id }),
      create: (_caller, input, opts) =>
        Effect.sync(() => {
          record("create", [input, opts]);
          return view;
        }),
      update: (_caller, id, input) =>
        input.expectedRevision === view.revision
          ? Effect.sync(() => {
              record("update", [id, input]);
              return { ...view, revision: view.revision + 1 };
            })
          : Effect.fail(
              Conflict.make({ reason: "revision_changed", currentRevision: view.revision }),
            ),
      remove: (_caller, id, expectedRevision) =>
        Effect.sync(() => record("remove", [id, expectedRevision])),
      getBackend: () => Effect.succeed({ backend: "builtin" }),
      setBackend: (_caller, setting) => Effect.succeed(setting),
      browse: (_caller, bookId, q) =>
        Effect.sync(() => {
          record("browse", [bookId, q]);
          return { items: [], nextCursor: null };
        }),
      adopt: (_caller, bookId, input, opts) =>
        Effect.sync(() => {
          record("adopt", [bookId, input, opts]);
          return contact;
        }),
      refresh: () => Effect.sync(() => ({ outcome: "not_modified" as const, contact })),
    }),
  });
  owner = h.addUser("Olga");
  member = await h.createWorkspace(owner);
  base = `/api/v1/workspaces/${member.workspaceId}`;
  contact = await h.run(
    Effect.gen(function* () {
      const saved = yield* (yield* Contacts).save(member, { name: "Odběratel a.s." });
      return yield* Schema.decodeUnknownEffect(ContactsModule.ContactViewSchema)(saved);
    }),
  );
});
afterEach(async () => {
  await h.dispose();
});

const request = (path: string, init: RequestInit, headers: Record<string, string> = {}) =>
  h.fetch(`${base}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...as.mobile(owner), ...headers },
  });
const send = (path: string, method: string, headers: Record<string, string> = {}) =>
  request(path, { method }, headers);
const sendJson = <Body>(
  path: string,
  method: string,
  body: Body,
  headers: Record<string, string> = {},
) => request(path, { ...json(body), method }, headers);

describe("addressBooks group", () => {
  test("list and get return views without credentials; get sets the ETag", async () => {
    const list = await send("/address-books", "GET");
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual([view]);
    const got = await send(`/address-books/${BOOK_9}`, "GET");
    expect(got.headers.get("etag")).toBe(`"${view.revision}"`);
    expect(await got.json()).toEqual({ ...view, id: BOOK_9 });
  });

  test("create takes write-only credentials and the Idempotency-Key; answers 201 + Location", async () => {
    const input = {
      name: "Firma",
      kind: "carddav",
      url: view.url,
      credentials: { username: "u", password: "secret" },
    };
    const res = await sendJson("/address-books", "POST", input, { "idempotency-key": "key-0001" });
    expect(res.status).toBe(201);
    expect(res.headers.get("location")).toBe(`${base}/address-books/${view.id}`);
    const body = await res.text();
    expect(body).not.toContain("secret");
    expect(calls).toEqual([{ method: "create", args: [input, { requestKey: "key-0001" }] }]);
  });

  test("create rejects a non-https url", async () => {
    const res = await sendJson("/address-books", "POST", {
      name: "x",
      kind: "vcf_url",
      url: "http://a",
    });
    expect(res.status).toBe(422);
  });

  test("update and remove need If-Match; a stale revision is 412", async () => {
    expect((await sendJson(`/address-books/${BOOK_1}`, "PUT", { name: "N" })).status).toBe(428);
    const stale = await sendJson(
      `/address-books/${BOOK_1}`,
      "PUT",
      { name: "N" },
      { "if-match": '"1"' },
    );
    expect(stale.status).toBe(412);
    const ok = await sendJson(
      `/address-books/${BOOK_1}`,
      "PUT",
      { name: "N" },
      { "if-match": '"3"' },
    );
    expect(ok.status).toBe(200);
    expect(ok.headers.get("etag")).toBe('"4"');
    expect((await send(`/address-books/${BOOK_1}`, "DELETE")).status).toBe(428);
    const removed = await send(`/address-books/${BOOK_1}`, "DELETE", { "if-match": '"3"' });
    expect(removed.status).toBe(204);
    expect(calls).toEqual([
      { method: "update", args: [BOOK_1, { name: "N", expectedRevision: 3 }] },
      { method: "remove", args: [BOOK_1, 3] },
    ]);
  });

  test("the contacts backend is readable and switchable over HTTP", async () => {
    expect(await (await send("/contacts-backend", "GET")).json()).toEqual({ backend: "builtin" });
    const setting = { backend: "byo", addressBookId: BOOK_1 };
    const res = await sendJson("/contacts-backend", "PUT", setting);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(setting);
    const bad = await sendJson("/contacts-backend", "PUT", { backend: "byo" });
    expect(bad.status).toBe(422);
  });

  test("browse passes only the given query fields", async () => {
    const res = await send(`/address-books/${BOOK_1}/cards?text=nov&limit=10`, "GET");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], nextCursor: null });
    expect(calls).toEqual([{ method: "browse", args: [BOOK_1, { text: "nov", limit: 10 }] }]);
  });

  test("adopt maps Idempotency-Key to requestKey and returns the contact", async () => {
    const res = await sendJson(
      `/address-books/${BOOK_1}/cards/adopt`,
      "POST",
      { uid: "card-1", roles: ["customer"] },
      { "idempotency-key": "key-0002" },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe(`"${contact.revision}"`);
    expect(await res.json()).toMatchObject({ id: contact.id });
    expect(calls).toEqual([
      {
        method: "adopt",
        args: [BOOK_1, { uid: "card-1", roles: ["customer"] }, { requestKey: "key-0002" }],
      },
    ]);
  });

  test("refresh returns the outcome and the contact", async () => {
    const res = await send(`/contacts/${contact.id}/refresh`, "POST");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      outcome: "not_modified",
      contact: { id: contact.id },
    });
  });
});
