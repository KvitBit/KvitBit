import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Unauthorized, WorkspaceLookups } from "@kvitbit/api-contract";
import { CoreStore } from "@kvitbit/core/ports";
import { AuditEntryId, ChangeFeedPage, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { PrincipalResolver } from "../../src/auth/PrincipalResolver";
import { as, type Harness, json, makeHarness, type TestUser } from "./harness";

const decodePage = Fn.flow(Schema.decodeUnknownEffect(ChangeFeedPage), Effect.runSync);
const decodeLookups = Fn.flow(
  Schema.decodeUnknownEffect(Schema.toCodecJson(WorkspaceLookups)),
  Effect.runSync,
);
const decodeRevisioned = Fn.flow(
  Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String, revision: Schema.Int })),
  Effect.runSync,
);
const decodeId = Fn.flow(
  Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String })),
  Effect.runSync,
);

const COLLECTION_TAG = /^"[0-9.]+"$/;
const DOCUMENTS_TAG = /^"\d+\.\d{8}"$/;
const LOOKUP_TAG = /^[0-9a-f]{64}$/;

let h: Harness;
let owner: TestUser;
let workspaceId: string;
let api: string;

const item = {
  name: "Konzultace",
  unit: "hod",
  unitPrice: "1500.00",
  currency: "CZK",
  vat: "standard",
};

beforeEach(async () => {
  h = makeHarness();
  owner = h.addUser("Olga");
  workspaceId = (await h.createWorkspace(owner)).workspaceId;
  api = `/api/v1/workspaces/${workspaceId}`;
});

afterEach(async () => {
  await h.dispose();
});

const get = (path: string, headers: Record<string, string> = {}) =>
  h.fetch(`${api}${path}`, { headers: { ...as.mobile(owner), ...headers } });

const createItem = async (name: string) => {
  const response = await h.fetch(`${api}/price-list-items`, {
    ...json({ ...item, name }),
    method: "POST",
    headers: { "content-type": "application/json", ...as.mobile(owner) },
  });
  if (response.status !== 201) throw new Error(`create failed: ${response.status}`);
  return decodeId(await response.json()).id;
};

const createTaxContact = async () => {
  const response = await h.fetch(`${api}/contacts`, {
    ...json({
      name: "Customer with VAT ID",
      ico: "25596641",
      dic: "CZ25596641",
      address: { city: "Brno", country: "CZ" },
      roles: ["customer"],
    }),
    method: "POST",
    headers: { "content-type": "application/json", ...as.mobile(owner) },
  });
  if (response.status !== 201) throw new Error(`contact creation failed: ${response.status}`);
  return decodeId(await response.json()).id;
};

describe("GET /workspaces/:workspaceId/lookups", () => {
  test("returns independently tagged lookup values and acknowledges matching hashes", async () => {
    const first = decodeLookups(await (await get("/lookups")).json());
    const values = [
      first.workspace,
      first.series,
      first.bankAccounts,
      first.templates,
      first.branding,
      first.taxDefaults,
    ];
    expect(Arr.map(values, (value) => value._tag)).toEqual([
      "Fresh",
      "Fresh",
      "Fresh",
      "Fresh",
      "Fresh",
      "Fresh",
    ]);
    expect(first.taxProfile).toBeUndefined();
    expect(Arr.every(values, (value) => value._tag === "Fresh" && LOOKUP_TAG.test(value.tag))).toBe(
      true,
    );

    const query = new URLSearchParams();
    for (const [key, value] of [
      ["workspace", first.workspace],
      ["series", first.series],
      ["bankAccounts", first.bankAccounts],
      ["templates", first.templates],
      ["branding", first.branding],
      ["taxDefaults", first.taxDefaults],
    ] as const) {
      if (value._tag === "Fresh") query.set(key, value.tag);
    }
    const current = decodeLookups(await (await get(`/lookups?${query}`)).json());
    expect(
      Arr.map(
        [
          current.workspace,
          current.series,
          current.bankAccounts,
          current.templates,
          current.branding,
          current.taxDefaults,
        ],
        (value) => value._tag,
      ),
    ).toEqual(["Current", "Current", "Current", "Current", "Current", "Current"]);
  });

  test("keeps lookup permissions independent and only fetches the taxpayer profile on request", async () => {
    const limited = await h.fetch(`${api}/lookups`, {
      headers: as.apiKey(owner, workspaceId, ["workspace:read"]),
    });
    expect(limited.status).toBe(200);
    const lookups = decodeLookups(await limited.json());
    expect(lookups.workspace._tag).toBe("Fresh");
    expect(lookups.templates).toEqual({ _tag: "Denied" });
    expect(lookups.bankAccounts._tag).toBe("Fresh");
    expect(lookups.taxDefaults).toEqual({ _tag: "Denied" });
    expect(lookups.taxProfile).toBeUndefined();

    const deniedProfile = await h.fetch(`${api}/lookups?taxProfile=`, {
      headers: as.apiKey(owner, workspaceId, ["workspace:read"]),
    });
    const deniedLookups = decodeLookups(await deniedProfile.json());
    expect(deniedLookups.taxProfile).toEqual({ _tag: "Denied" });
  });

  test("explicit taxpayer profile reads use their own content tag", async () => {
    const initial = decodeLookups(await (await get("/lookups?taxProfile=")).json());
    expect(initial.taxProfile?._tag).toBe("Fresh");
    if (initial.taxProfile?._tag !== "Fresh") return;
    const current = decodeLookups(
      await (await get(`/lookups?taxProfile=${initial.taxProfile.tag}`)).json(),
    );
    expect(current.taxProfile).toEqual({ _tag: "Current" });
  });

  test("a populated template tag respects a downgrade and another client archiving the template", async () => {
    const contactId = await createTaxContact();
    const created = await h.fetch(`${api}/templates`, {
      ...json({
        name: "Decimal price template",
        kind: "invoice",
        contact: contactId,
        lines: [{ description: "Hosting", quantity: "1", unitPrice: "1250.50" }],
        due: { inDays: 14 },
      }),
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(owner) },
    });
    expect(created.status).toBe(201);

    const first = decodeLookups(await (await get("/lookups")).json());
    if (first.templates._tag !== "Fresh") throw new Error("expected a fresh template lookup");
    expect(first.templates.value).toHaveLength(1);
    const second = decodeLookups(
      await (await get(`/lookups?templates=${first.templates.tag}`)).json(),
    );
    expect(second.templates).toEqual({ _tag: "Current" });

    const limited = await h.fetch(`${api}/lookups?templates=${first.templates.tag}`, {
      headers: as.apiKey(owner, workspaceId, ["workspace:read"]),
    });
    expect(decodeLookups(await limited.json()).templates).toEqual({ _tag: "Denied" });

    const { id } = decodeId(await created.json());
    const archived = await h.fetch(`${api}/templates/${id}/archive`, {
      method: "POST",
      headers: as.mobile(owner),
    });
    expect(archived.status).toBe(204);
    const changed = decodeLookups(
      await (await get(`/lookups?templates=${first.templates.tag}`)).json(),
    );
    expect(changed.templates).toMatchObject({ _tag: "Fresh", value: [] });
  });

  test("customer tax details remain in Contact records covered by the contacts feed", async () => {
    const id = await createTaxContact();
    const page = decodePage(await (await get("/changes?collection=contacts")).json());
    expect(Arr.map(page.changes, (change) => [change.collection, change.id])).toContainEqual([
      "contacts",
      id,
    ]);
    const contact = await get(`/contacts/${id}`);
    expect(contact.status).toBe(200);
    expect(await contact.json()).toMatchObject({ dic: "CZ25596641" });
  });
});

describe("collection list conditional GET", () => {
  test.each(["/price-list-items", "/contacts", "/expenses", "/documents"])(
    "%s sends a strong ETag with private, no-cache and Vary; a match is 304 without a body",
    async (path) => {
      {
        const first = await get(path);
        expect(first.status).toBe(200);
        const etag = first.headers.get("etag") ?? "";
        expect(etag).toMatch(COLLECTION_TAG);
        expect(first.headers.get("cache-control")).toBe("private, no-cache");
        expect(first.headers.get("vary")).toContain("Authorization, Cookie");

        const cached = await get(path, { "if-none-match": etag });
        expect(cached.status).toBe(304);
        expect(await cached.text()).toBe("");
        expect(cached.headers.get("etag")).toBe(etag);
        expect(cached.headers.get("cache-control")).toBe("private, no-cache");
        expect(cached.headers.get("vary")).toBe(first.headers.get("vary"));
      }
    },
  );

  test("If-None-Match matches weak forms, lists and *; other tags miss", async () => {
    const etag = (await get("/price-list-items")).headers.get("etag") ?? "";
    expect((await get("/price-list-items", { "if-none-match": `W/${etag}` })).status).toBe(304);
    expect((await get("/price-list-items", { "if-none-match": `"x", ${etag}` })).status).toBe(304);
    expect((await get("/price-list-items", { "if-none-match": "*" })).status).toBe(304);
    expect((await get("/price-list-items", { "if-none-match": '"nope"' })).status).toBe(200);
  });

  test("a write changes its collection's tag and leaves other collections' tags alone", async () => {
    const items = (await get("/price-list-items")).headers.get("etag") ?? "";
    const contacts = (await get("/contacts")).headers.get("etag") ?? "";
    await createItem("Hosting");
    const after = await get("/price-list-items", { "if-none-match": items });
    expect(after.status).toBe(200);
    expect(after.headers.get("etag")).not.toBe(items);
    expect((await get("/contacts", { "if-none-match": contacts })).status).toBe(304);
  });

  test("the documents tag carries a Prague date (YYYYMMDD) after the watermark", async () => {
    const etag = (await get("/documents")).headers.get("etag") ?? "";
    expect(etag).toMatch(DOCUMENTS_TAG);
  });
});

describe("GET /workspaces/:workspaceId/changes", () => {
  test("pages through upserts in commit order with hasMore and nextCursor", async () => {
    const a = await createItem("A");
    const b = await createItem("B");
    const first = await get("/changes?collection=priceListItems&limit=1");
    expect(first.status).toBe(200);
    const page1 = decodePage(await first.json());
    expect(first.headers.get("etag")).toBe(`"${page1.tag}"`);
    expect(Arr.map(page1.changes, (c) => [c.collection, c.id, c.op])).toEqual([
      ["priceListItems", a, "upsert"],
    ]);
    expect(page1.hasMore).toBe(true);

    const second = await get(
      `/changes?collection=priceListItems&limit=1&cursor=${page1.nextCursor}`,
    );
    const page2 = decodePage(await second.json());
    expect(Arr.map(page2.changes, (c) => c.id)).toEqual([b]);
    expect(page2.hasMore).toBe(false);
    expect(page2.changes[0]?.seq ?? 0).toBeGreaterThan(page1.changes[0]?.seq ?? 0);

    const third = await get(`/changes?collection=priceListItems&cursor=${page2.nextCursor}`);
    const page3 = decodePage(await third.json());
    expect(page3.changes).toEqual([]);
    expect(page3.nextCursor).toBe(page2.nextCursor);
  });

  test("an archive is an upsert carrying the new revision", async () => {
    const id = await createItem("A");
    const archived = await h.fetch(`${api}/price-list-items/${id}/archive`, {
      method: "POST",
      headers: as.mobile(owner),
    });
    expect(archived.status).toBe(204);
    const page = decodePage(await (await get("/changes?collection=priceListItems")).json());
    expect(Arr.map(page.changes, (c) => [c.id, c.op])).toEqual([
      [id, "upsert"],
      [id, "upsert"],
    ]);
    expect(page.changes[1]?.revision ?? 0).toBeGreaterThan(page.changes[0]?.revision ?? 0);
  });

  test("limit=0 returns the head cursor; If-None-Match on the same URL is 304", async () => {
    await createItem("A");
    const head = await get("/changes?limit=0");
    const page = decodePage(await head.json());
    expect(page.changes).toEqual([]);
    expect(page.hasMore).toBe(false);
    const after = decodePage(await (await get(`/changes?cursor=${page.nextCursor}`)).json());
    expect(after.changes).toEqual([]);

    const etag = head.headers.get("etag") ?? "";
    expect((await get("/changes?limit=0", { "if-none-match": etag })).status).toBe(304);
    await createItem("B");
    expect((await get("/changes?limit=0", { "if-none-match": etag })).status).toBe(200);
  });

  test("a view-only audit write advances the ETag and cursor without adding a feed row", async () => {
    const headResponse = await get("/changes?limit=0");
    const head = decodePage(await headResponse.json());
    const oldTag = headResponse.headers.get("etag") ?? "";
    expect(head.viewTag).toBeDefined();

    await h.run(
      Effect.gen(function* () {
        const store = yield* CoreStore;
        yield* store.transaction(
          store.audit.append(WorkspaceId.make(workspaceId), {
            id: AuditEntryId.make("01900000-0000-7000-8000-0000000000cc"),
            at: "2026-12-13T00:00:00.000Z",
            actor: { _tag: "Member", userId: owner.id, channel: "web", client: null },
            subject: { entity: "Workspace", id: workspaceId },
            action: "workspace.audit.test",
            revision: null,
            changes: [],
            reason: null,
          }),
        );
      }),
    );

    const profileProbeResponse = await get(`/changes?limit=0&cursor=${head.nextCursor}`, {
      "if-none-match": oldTag,
    });
    expect(profileProbeResponse.status).toBe(200);
    const probe = decodePage(await profileProbeResponse.json());
    expect(probe.hasMore).toBe(true);
    expect(probe.viewTag).toBeUndefined();

    const page = decodePage(await (await get(`/changes?cursor=${head.nextCursor}`)).json());
    expect(page.changes).toEqual([]);
    expect(page.viewTag).not.toBe(head.viewTag);
    expect(page.tag).not.toBe(head.tag);
  });

  test("a malformed, foreign or future cursor is 422 page.cursor_mismatch, even with a matching tag", async () => {
    const head = await get("/changes?limit=0");
    const page = decodePage(await head.json());
    const etag = head.headers.get("etag") ?? "";
    const [mask = "", seq = ""] = Str.split(".")(page.nextCursor);
    const cursors = ["garbage", `${Number(mask) === 1 ? 2 : 1}.${seq}`, `${mask}.999999`];
    const responses = await Promise.all(
      Arr.map(cursors, (cursor) => get(`/changes?cursor=${cursor}`, { "if-none-match": etag })),
    );
    const bodies = await Promise.all(Arr.map(responses, (response) => response.text()));
    expect(Arr.map(responses, (response) => response.status)).toEqual([422, 422, 422]);
    for (const body of bodies) expect(body).toContain("page.cursor_mismatch");
  });

  test("a credential sees only the collections its scopes read", async () => {
    await createItem("A");
    const contactsOnly = as.apiKey(owner, workspaceId, ["contacts:read"]);
    const feed = await h.fetch(`${api}/changes`, { headers: contactsOnly });
    expect(feed.status).toBe(200);
    const page = decodePage(await feed.json());
    expect(page.changes).toEqual([]);
    expect(Str.startsWith("1.")(page.nextCursor)).toBe(true);

    const denied = await h.fetch(`${api}/changes?collection=priceListItems`, {
      headers: contactsOnly,
    });
    expect(denied.status).toBe(403);

    const catalog = as.apiKey(owner, workspaceId, ["catalog:read"]);
    const items = decodePage(await (await h.fetch(`${api}/changes`, { headers: catalog })).json());
    expect(Arr.map(items.changes, (c) => c.collection)).toEqual(["priceListItems"]);

    const nothing = as.apiKey(owner, workspaceId, ["reports:read"]);
    expect((await h.fetch(`${api}/changes`, { headers: nothing })).status).toBe(403);
  });

  test("another Workspace's feed is not reachable and holds none of this one's changes", async () => {
    await createItem("A");
    const other = h.addUser("Petr");
    const otherWs = (await h.createWorkspace(other)).workspaceId;
    const foreign = await h.fetch(`/api/v1/workspaces/${otherWs}/changes`, {
      headers: as.mobile(owner),
    });
    expect(foreign.status).toBe(404);
    const own = await h.fetch(`/api/v1/workspaces/${otherWs}/changes`, {
      headers: as.mobile(other),
    });
    expect(decodePage(await own.json()).changes).toEqual([]);
  });
});

describe("conditional headers", () => {
  test("an error response keeps its own headers: no collection ETag", async () => {
    const failed = await get("/changes?cursor=garbage");
    expect(failed.status).toBe(422);
    expect(failed.headers.get("etag")).toBeNull();
    expect(failed.headers.get("cache-control")).not.toBe("private, no-cache");
  });

  test("Vary keeps the CORS Origin entry", async () => {
    await h.dispose();
    const origin = "https://app.example";
    h = makeHarness({ config: { corsOrigins: [origin] } });
    owner = h.addUser("Olga");
    workspaceId = (await h.createWorkspace(owner)).workspaceId;
    api = `/api/v1/workspaces/${workspaceId}`;
    const response = await get("/price-list-items", { origin });
    expect(response.status).toBe(200);
    const vary = Str.toLowerCase(response.headers.get("vary") ?? "");
    expect(vary).toContain("origin");
    expect(vary).toContain("authorization, cookie");
  });
});

describe("change feed details", () => {
  test("limit=0 with a cursor echoes it and reports whether entries follow", async () => {
    const head = decodePage(await (await get("/changes?limit=0")).json());
    await createItem("A");
    const probe = decodePage(
      await (await get(`/changes?limit=0&cursor=${head.nextCursor}`)).json(),
    );
    expect(probe.nextCursor).toBe(head.nextCursor);
    expect(probe.hasMore).toBe(true);
    expect(probe.changes).toEqual([]);
  });

  test("repeated collection parameters select a set, in any order", async () => {
    const a = decodePage(
      await (await get("/changes?collection=priceListItems&collection=contacts")).json(),
    );
    const b = decodePage(
      await (
        await get("/changes?collection=contacts&collection=priceListItems&collection=contacts")
      ).json(),
    );
    expect(Str.startsWith("3.")(a.nextCursor)).toBe(true);
    expect(b.nextCursor).toBe(a.nextCursor);
  });

  test("removing an expense records a tombstone with its last revision", async () => {
    const expenses = `${api}/expenses`;
    const created = await h.fetch(expenses, {
      ...json({ status: "incomplete", category: "travel" }),
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(owner) },
    });
    expect(created.status).toBe(201);
    const view = decodeRevisioned(await created.json());
    const removed = await h.fetch(`${expenses}/${view.id}`, {
      method: "DELETE",
      headers: { ...as.mobile(owner), "if-match": `"${view.revision}"` },
    });
    expect(removed.status).toBe(204);
    const page = decodePage(await (await get("/changes?collection=expenses")).json());
    const last = page.changes.at(-1);
    expect([last?.id, last?.op]).toEqual([view.id, "delete"]);
    expect(last?.revision ?? 0).toBeGreaterThanOrEqual(view.revision);
  });
});

const streamReader = (response: Response) => {
  if (response.body === null) throw new Error("Missing stream");
  return response.body.pipeThrough(new TextDecoderStream()).getReader();
};

describe("Workspace SSE", () => {
  test("a view-only database change wakes subscribers with no row content", async () => {
    const head = decodePage(await (await get("/changes?limit=0")).json());
    const reader = streamReader(await get(`/changes/stream?cursor=${head.nextCursor}`));
    try {
      expect((await reader.read()).value).toBe("event: heartbeat\ndata: {}\n\n");
      await h.run(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`insert into workspaces (id, slug, name)
            values (${workspaceId}, 'view-signal', 'View signal')`;
          yield* sql`insert into audit_entries
            (id, workspace_id, actor_system_job, actor_job, subject_entity, subject_id, action)
            values (gen_random_uuid(), ${workspaceId}, 'RecurringIssuance', '{}'::jsonb,
              'Document', 'document-id', 'document.issue')`;
        }),
      );
      expect((await reader.read()).value).toBe("event: change\ndata: {}\n\n");
    } finally {
      await reader.cancel();
    }
  });

  test("an acknowledged listener wakes on a multi-row commit with no entity data", async () => {
    const response = await get("/changes/stream");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("cache-control")).toBe("no-cache, no-transform");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    const reader = streamReader(response);
    try {
      expect((await reader.read()).value).toBe("event: heartbeat\ndata: {}\n\n");
      await h.run(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`insert into workspaces (id, slug, name) values (${workspaceId}, 'alpha', 'Alpha')`;
          yield* sql`insert into contacts (id, workspace_id, name, country)
          values (gen_random_uuid(), ${workspaceId}, 'A', 'CZ'), (gen_random_uuid(), ${workspaceId}, 'B', 'CZ')`;
        }),
      );
      expect((await reader.read()).value).toBe("event: change\ndata: {}\n\n");
      const rows = await h.run(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          return yield* sql`select seq::int from sync_changes where workspace_id = ${workspaceId} order by seq`;
        }),
      );
      expect(rows).toEqual([{ seq: 1 }, { seq: 2 }]);
    } finally {
      await reader.cancel();
    }
  });

  test("immediately nudges for lagging and invalid cursors", async () => {
    const head = decodePage(await (await get("/changes?limit=0")).json());
    await createItem("A");
    for (const cursor of [head.nextCursor, "bad"]) {
      const reader = streamReader(await get(`/changes/stream?cursor=${cursor}`));
      try {
        expect((await reader.read()).value).toBe("event: change\ndata: {}\n\n");
      } finally {
        await reader.cancel();
      }
    }
  });

  test("rejects unscoped credentials before streaming", async () => {
    const response = await h.fetch(`${api}/changes/stream`, {
      headers: as.apiKey(owner, workspaceId, ["reports:read"]),
    });
    expect(response.status).toBe(403);
  });

  test("sends heartbeats every 20 seconds and closes at four minutes", async () => {
    const reader = streamReader(await get("/changes/stream"));
    try {
      expect((await reader.read()).value).toContain("heartbeat");
      for (let i = 1; i <= 12; i++) {
        const next = reader.read();
        await h.run(TestClock.adjust("20 seconds"));
        expect((await next).value).toContain(i === 12 ? "reconnect" : "heartbeat");
      }
      expect((await reader.read()).done).toBe(true);
    } finally {
      await reader.cancel();
    }
  });
});

test("an expired session terminates the stream at the next recheck", async () => {
  await h.dispose();
  let active = true;
  const expired = () => Effect.fail(Unauthorized.make({ reason: "expired" }));
  h = makeHarness({
    principalResolver: Layer.succeed(
      PrincipalResolver,
      PrincipalResolver.of({
        fromApiRequest: () =>
          active
            ? Effect.succeed({
                userId: owner.id,
                email: owner.email,
                channel: "mobile" as const,
                locale: "cs" as const,
                credential: {
                  _tag: "Session" as const,
                  sessionId: "session",
                  authenticatedAt: "2026-01-01T00:00:00Z",
                  transport: "bearer" as const,
                },
              })
            : expired(),
        fromMcpBearer: expired,
        fromApiKey: expired,
        fromSessionCookie: () => Effect.succeedNone,
        fromMcpGrant: () => Effect.succeedNone,
      }),
    ),
  });
  workspaceId = (await h.createWorkspace(owner)).workspaceId;
  api = `/api/v1/workspaces/${workspaceId}`;
  const reader = streamReader(await get("/changes/stream"));
  try {
    expect((await reader.read()).value).toContain("heartbeat");
    active = false;
    await h.run(TestClock.adjust("60 seconds"));
    expect((await reader.read()).value).toContain("heartbeat");
    expect((await reader.read()).value).toContain("heartbeat");
    expect((await reader.read()).value).toBe("event: unauthorized\ndata: {}\n\n");
    expect((await reader.read()).done).toBe(true);
  } finally {
    await reader.cancel();
  }
});
