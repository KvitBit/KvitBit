import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";

import { CONTACT, contactJson, DOC, documentJson, json, WS, withRemote } from "./harness";

const page = (items: ReadonlyArray<typeof contactJson>) => ({ items, nextCursor: null });

describe("LocalRemote.list", () => {
  test("sends If-None-Match and returns the encoded page, its ids, revisions and tag", async () => {
    const remote = withRemote(() => json(200)(page([contactJson]), { etag: '"t-7"' }));
    const reply = await remote.run((r) =>
      r.list(WS, "contacts", { text: "acme", limit: 20 }, '"t-6"'),
    );
    expect(reply).toEqual({
      _tag: "Fresh",
      body: page([contactJson]),
      ids: [CONTACT],
      revisions: [4],
      tag: '"t-7"',
    });
    const [call] = remote.calls;
    expect(call?.url.pathname).toBe(`/api/v1/workspaces/${WS}/contacts`);
    expect(call?.url.searchParams.get("text")).toBe("acme");
    expect(call?.headers.get("if-none-match")).toBe('"t-6"');
  });

  test("a 304 is NotModified", async () => {
    const remote = withRemote(() => new Response(null, { status: 304 }));
    expect(await remote.run((r) => r.list(WS, "documents", {}, '"t-1"'))).toEqual({
      _tag: "NotModified",
    });
  });

  test("without a tag no If-None-Match is sent; the price list body is an array", async () => {
    const item = {
      id: "0193a000-0000-7000-8000-000000000301",
      name: "Design",
      description: null,
      unit: null,
      unitPrice: "100",
      currency: "CZK",
      vat: null,
      archived: false,
      revision: 2,
    };
    const remote = withRemote(() => json(200)([item]));
    const reply = await remote.run((r) => r.list(WS, "priceListItems", {}, null));
    expect(remote.calls[0]?.headers.get("if-none-match")).toBeNull();
    expect(reply).toMatchObject({ _tag: "Fresh", tag: null });
  });

  test("expense lists go to the expenses endpoint", async () => {
    const remote = withRemote(() => json(200)({ items: [], nextCursor: null }));
    const reply = await remote.run((r) => r.list(WS, "expenses", {}, null));
    expect(remote.calls[0]?.url.pathname).toBe(`/api/v1/workspaces/${WS}/expenses`);
    expect(reply).toMatchObject({ _tag: "Fresh", ids: [], revisions: [] });
  });

  test("other failures are UiErrors; a malformed Workspace id fails before sending", async () => {
    const remote = withRemote(() => json(503)({ _tag: "Unavailable", dependency: "database" }));
    const failed = await remote.run((r) => Effect.flip(r.list(WS, "contacts", {}, null)));
    expect(failed._tag).toBe("Unavailable");
    const malformed = await remote.run((r) => Effect.flip(r.list("nope", "contacts", {}, null)));
    expect(malformed._tag).toBe("Unexpected");
    expect(remote.calls).toHaveLength(1);
  });
});

describe("LocalRemote.list rejects items the cache cannot key", () => {
  test.each([
    { name: "x", revision: 1 },
    { id: CONTACT, name: "x" },
    { ...contactJson, id: "" },
  ])("an item without an id or revision, or an empty id, is unexpected (%o)", async (item) => {
    const remote = withRemote(() => json(200)({ items: [item], nextCursor: null }));
    const error = await remote.run((r) => Effect.flip(r.list(WS, "contacts", {}, null)));
    expect(error).toEqual({ _tag: "Unexpected", status: 200, requestId: null });
  });

  test("an empty ETag is no tag", async () => {
    const remote = withRemote(() => json(200)(page([contactJson]), { etag: "" }));
    expect(await remote.run((r) => r.list(WS, "contacts", {}, null))).toMatchObject({ tag: null });
  });
});

describe("LocalRemote.get", () => {
  test("Found carries the body's revision", async () => {
    const remote = withRemote(() => json(200)(documentJson, { etag: '"6"' }));
    expect(await remote.run((r) => r.get(WS, "documents", DOC))).toEqual({
      _tag: "Found",
      revision: 6,
      body: documentJson,
    });
    expect(remote.calls[0]?.url.pathname).toBe(`/api/v1/workspaces/${WS}/documents/${DOC}`);
  });

  test("a 404 on the record is Gone with the error", async () => {
    const body = { _tag: "NotFound", entity: "Contact", id: CONTACT };
    const remote = withRemote(() => json(404)(body));
    const reply = await remote.run((r) => r.get(WS, "contacts", CONTACT));
    expect(reply._tag).toBe("Gone");
    expect(reply._tag === "Gone" ? reply.error._tag : null).toBe("NotFound");
  });

  test("a 404 on the Workspace fails: lost access is not a deletion", async () => {
    const remote = withRemote(() => json(404)({ _tag: "NotFound", entity: "Workspace", id: WS }));
    const error = await remote.run((r) =>
      Effect.flip(r.get(WS, "expenses", "0193a000-0000-7000-8000-000000000401")),
    );
    expect(error).toMatchObject({ _tag: "NotFound", entity: "Workspace" });
  });

  test("a malformed record id fails without a request", async () => {
    const remote = withRemote(() => json(200)(contactJson));
    const error = await remote.run((r) => Effect.flip(r.get(WS, "contacts", "c1")));
    expect(error._tag).toBe("Unexpected");
    expect(remote.calls).toHaveLength(0);
  });
});

describe("LocalRemote.changes", () => {
  const feed = {
    changes: [{ seq: 4, collection: "contacts", id: CONTACT, op: "upsert", revision: 4 }],
    nextCursor: "c-5",
    hasMore: false,
    tag: "f-5",
  } as const;

  test("asks for every collection from the cursor and returns the page", async () => {
    const remote = withRemote(() => json(200)(feed));
    const reply = await remote.run((r) => r.changes(WS, "c-4", 100, '"f-4"'));
    expect(reply).toEqual({ _tag: "Page", ...feed, tag: '"f-5"' });
    const [call] = remote.calls;
    expect(call?.url.pathname).toBe(`/api/v1/workspaces/${WS}/changes`);
    expect(call?.url.searchParams.get("cursor")).toBe("c-4");
    expect(call?.url.searchParams.get("limit")).toBe("100");
    expect(call?.url.searchParams.has("collection")).toBe(false);
    expect(call?.headers.get("if-none-match")).toBe('"f-4"');
  });

  test("the first read sends no cursor; the response ETag wins over the body tag", async () => {
    const remote = withRemote(() => json(200)(feed, { etag: '"f-etag"' }));
    const reply = await remote.run((r) => r.changes(WS, null, 0, null));
    expect(remote.calls[0]?.url.searchParams.has("cursor")).toBe(false);
    expect(remote.calls[0]?.headers.get("if-none-match")).toBeNull();
    expect(reply).toMatchObject({ _tag: "Page", tag: '"f-etag"' });
  });

  test("304 is NotModified and a cursor mismatch is CursorMismatch", async () => {
    const notModified = withRemote(() => new Response(null, { status: 304 }));
    expect(await notModified.run((r) => r.changes(WS, "c-4", 10, '"f-4"'))).toEqual({
      _tag: "NotModified",
    });
    const mismatch = withRemote(() =>
      json(422)({ _tag: "Invalid", issues: [{ path: ["cursor"], code: "page.cursor_mismatch" }] }),
    );
    expect(await mismatch.run((r) => r.changes(WS, "c-4", 10, null))).toEqual({
      _tag: "CursorMismatch",
    });
  });

  test("other failures are UiErrors", async () => {
    const remote = withRemote(() => json(403)({ _tag: "Forbidden", action: "document.read" }));
    const error = await remote.run((r) => Effect.flip(r.changes(WS, null, 10, null)));
    expect(error._tag).toBe("Forbidden");
  });
});
