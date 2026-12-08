import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { type Harness, makeHarness, type TestUser } from "./harness";

setDefaultTimeout(30_000);

const ALICE_CONTACT = "01900000-0000-7000-8000-00000000c001";
const BOB_CONTACT = "01900000-0000-7000-8000-00000000c002";
const ARCHIVED_CONTACT = "01900000-0000-7000-8000-00000000c003";

const CTAG_HEX = /<cs:getctag>[0-9a-f]{32}<\/cs:getctag>/u;
const CTAG = /<cs:getctag>(\w+)<\/cs:getctag>/u;

let h: Harness;
let owner: TestUser;
let workspaceId: string;

const basic = (password: string, user = "dav") =>
  `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
const keyFor = (scopes: ReadonlyArray<string>, ws = workspaceId, user = owner) =>
  `kvb_key:${user.id}:${ws}:${Arr.join(scopes, ",")}`;
const auth = (scopes: ReadonlyArray<string> = ["contacts:read"]) => ({
  authorization: basic(keyFor(scopes)),
});

const dav = (path: string, method: string, init: RequestInit = {}) =>
  h.fetch(path, { method, ...init });

const multiget = (hrefs: ReadonlyArray<string>) =>
  `<?xml version="1.0"?><C:addressbook-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav"><D:prop><D:getetag/><C:address-data/></D:prop>${Arr.join(
    Arr.map(hrefs, (href) => `<D:href>${href}</D:href>`),
    "",
  )}</C:addressbook-multiget>`;

const seed = (ws: string) =>
  h.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into workspaces (id, slug, name) values (${ws}, ${`ws-${ws}`}, ${"Alfa s.r.o."})`;
      yield* sql`insert into contacts (id, workspace_id, name, ico, dic, street, city, postal_code, country, billing_emails, phone, note, revision)
        values (${ALICE_CONTACT}, ${ws}, ${"Beta, a.s."}, ${"12345678"}, ${"CZ12345678"}, ${"Dlouhá 1"}, ${"Praha"}, ${"110 00"}, ${"CZ"}, ${["fakturace@beta.cz"]}, ${"+420 123 456 789"}, ${"line1\nline2"}, ${3})`;
      yield* sql`insert into contacts (id, workspace_id, name, revision) values (${BOB_CONTACT}, ${ws}, ${"Bob"}, ${1})`;
      yield* sql`insert into contacts (id, workspace_id, name, archived_at) values (${ARCHIVED_CONTACT}, ${ws}, ${"Gone"}, now())`;
    }),
  );

beforeEach(async () => {
  h = makeHarness();
  owner = h.addUser("Alice");
  const caller = await h.createWorkspace(owner);
  workspaceId = caller.workspaceId;
  await seed(workspaceId);
});

afterEach(() => h.dispose());

describe("/dav discovery and routing", () => {
  test("/.well-known/carddav redirects to /dav/", async () => {
    const res = await h.fetch("/.well-known/carddav", { redirect: "manual" });
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("/dav/");
  });

  test("OPTIONS advertises read-only CardDAV without auth", async () => {
    const res = await dav("/dav/", "OPTIONS");
    expect(res.status).toBe(200);
    expect(res.headers.get("dav")).toBe("1, 3, addressbook");
    expect(res.headers.get("allow")).toBe("OPTIONS, GET, HEAD, PROPFIND, REPORT");
  });

  test.each(["PUT", "DELETE", "POST", "MKCOL", "PROPPATCH"])("%s is 405", async (method) => {
    const res = await dav(`/dav/${workspaceId}/${ALICE_CONTACT}.vcf`, method, { headers: auth() });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("OPTIONS, GET, HEAD, PROPFIND, REPORT");
  });

  test("/dav is not served by the SPA fallback", async () => {
    const res = await dav("/dav/nothing/here/at/all", "GET", { headers: auth() });
    expect(res.status).toBe(404);
    const book = await dav(`/dav/${workspaceId}/`, "GET", { headers: auth() });
    expect(book.status).toBe(405);
    expect(book.headers.get("allow")).toBe("OPTIONS, PROPFIND, REPORT");
    const bare = await dav("/dav", "PROPFIND", { headers: { ...auth(), depth: "0" } });
    expect(bare.status).toBe(207);
    const unknown = await dav("/dav/not-a-uuid/", "PROPFIND", { headers: auth() });
    expect(unknown.status).toBe(404);
  });
});

test("non-canonical casing of /dav is not served", async () => {
  const res = await dav(`/DAV/${workspaceId}/`, "PROPFIND", { headers: { ...auth(), depth: "1" } });
  expect(res.status).toBe(404);
});

describe("/dav authentication", () => {
  test("missing credentials get a Basic challenge", async () => {
    const res = await dav("/dav/", "PROPFIND");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      'Basic realm="Kvitbit CardDAV", charset="UTF-8"',
    );
  });

  test.each([
    ["bearer API key", { authorization: "Bearer kvb_key:x:y:contacts:read" }],
    ["session bearer", { authorization: "Bearer session:someone" }],
    ["OAuth token as Basic password", { authorization: basic("oauth-access-token") }],
    ["malformed base64", { authorization: "Basic !!!" }],
  ])("%s is rejected", async (_name, headers) => {
    const res = await dav("/dav/", "PROPFIND", { headers });
    expect(res.status).toBe(401);
  });

  test("a member key without contacts:read is forbidden", async () => {
    const res = await dav(`/dav/${workspaceId}/`, "PROPFIND", {
      headers: { ...auth(["documents:read"]), depth: "0" },
    });
    expect(res.status).toBe(403);
    const root = await dav("/dav/", "PROPFIND", {
      headers: { ...auth(["documents:read"]), depth: "1" },
    });
    expect(root.status).toBe(403);
  });

  test("a non-ASCII or control-character password is a 401, not a crash", async () => {
    for (const password of ["kvb_\u20ac", "kvb_a\r\nx-evil: 1"]) {
      const headers = { authorization: `Basic ${Buffer.from(`u:${password}`).toString("base64")}` };
      // biome-ignore lint/performance/noAwaitInLoops: two sequential probes
      const res = await dav("/dav/", "PROPFIND", { headers });
      expect(res.status).toBe(401);
    }
  });

  test("another workspace answers 404", async () => {
    const other = "01900000-0000-7000-8000-0000000000ff";
    const res = await dav(`/dav/${other}/`, "PROPFIND", { headers: { ...auth(), depth: "1" } });
    expect(res.status).toBe(404);
  });

  test("a key of a non-member answers 404", async () => {
    const mallory = h.addUser("Mallory");
    const res = await dav(`/dav/${workspaceId}/`, "PROPFIND", {
      headers: {
        authorization: basic(keyFor(["contacts:read"], workspaceId, mallory)),
        depth: "0",
      },
    });
    expect(res.status).toBe(404);
  });
});

describe("/dav PROPFIND", () => {
  test("root points at the principal and home set, and lists the book at Depth 1", async () => {
    const res = await dav("/dav/", "PROPFIND", { headers: { ...auth(), depth: "1" } });
    expect(res.status).toBe(207);
    const body = await res.text();
    expect(body).toContain("<d:current-user-principal><d:href>/dav/principal/</d:href>");
    expect(body).toContain("<card:addressbook-home-set><d:href>/dav/</d:href>");
    expect(body).toContain(`<d:href>/dav/${workspaceId}/</d:href>`);
  });

  test("principal answers its home set", async () => {
    const res = await dav("/dav/principal/", "PROPFIND", { headers: { ...auth(), depth: "0" } });
    expect(res.status).toBe(207);
    expect(await res.text()).toContain("<card:addressbook-home-set><d:href>/dav/</d:href>");
  });

  test("Depth 0 on the book describes the collection only", async () => {
    const res = await dav(`/dav/${workspaceId}/`, "PROPFIND", {
      headers: { ...auth(), depth: "0" },
    });
    const body = await res.text();
    expect(body).toContain("<card:addressbook/>");
    expect(body).toContain("<d:displayname>Alfa s.r.o.</d:displayname>");
    expect(body).toMatch(CTAG_HEX);
    expect(body).not.toContain(".vcf");
  });

  test("Depth 1 lists active cards with revision ETags", async () => {
    const res = await dav(`/dav/${workspaceId}/`, "PROPFIND", {
      headers: { ...auth(), depth: "1" },
    });
    const body = await res.text();
    expect(body).toContain(`<d:href>/dav/${workspaceId}/${ALICE_CONTACT}.vcf</d:href>`);
    expect(body).toContain("<d:getetag>&quot;3&quot;</d:getetag>");
    expect(body).toContain(`${BOB_CONTACT}.vcf`);
    expect(body).not.toContain(ARCHIVED_CONTACT);
  });

  test("the ctag changes when a contact changes", async () => {
    const ctag = async () =>
      CTAG.exec(
        await (
          await dav(`/dav/${workspaceId}/`, "PROPFIND", { headers: { ...auth(), depth: "0" } })
        ).text(),
      )?.[1];
    const before = await ctag();
    await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`update contacts set revision = revision + 1 where id = ${BOB_CONTACT}`;
      }),
    );
    expect(await ctag()).not.toBe(before);
  });

  test("a DOCTYPE body is refused", async () => {
    const res = await dav(`/dav/${workspaceId}/`, "PROPFIND", {
      headers: auth(),
      body: '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><x>&e;</x>',
    });
    expect(res.status).toBe(400);
  });

  test("an oversized body is refused", async () => {
    const res = await dav(`/dav/${workspaceId}/`, "PROPFIND", {
      headers: auth(),
      body: Str.repeat(70 * 1024)("x"),
    });
    expect(res.status).toBe(413);
  });
});

describe("/dav REPORT and GET", () => {
  test("addressbook-multiget returns vCards and 404s for unknown hrefs", async () => {
    const missing = `/dav/${workspaceId}/01900000-0000-7000-8000-00000000c0ff.vcf`;
    const res = await dav(`/dav/${workspaceId}/`, "REPORT", {
      headers: auth(),
      body: multiget([
        `/dav/${workspaceId}/${ALICE_CONTACT}.vcf`,
        missing,
        `/dav/${workspaceId}/${ARCHIVED_CONTACT}.vcf`,
      ]),
    });
    expect(res.status).toBe(207);
    const body = await res.text();
    expect(body).toContain("BEGIN:VCARD");
    expect(body).toContain("FN:Beta\\, a.s.");
    expect(body).toContain("X-KVITBIT-ICO:12345678");
    expect(body).toContain(
      `<d:href>${missing}</d:href><d:status>HTTP/1.1 404 Not Found</d:status>`,
    );
    expect(body).toContain(
      `<d:href>/dav/${workspaceId}/${ARCHIVED_CONTACT}.vcf</d:href><d:status>HTTP/1.1 404`,
    );
  });

  test("malformed, foreign and duplicate hrefs answer per href", async () => {
    const alice = `/dav/${workspaceId}/${ALICE_CONTACT}.vcf`;
    const res = await dav(`/dav/${workspaceId}/`, "REPORT", {
      headers: auth(),
      body: multiget(["http://[bad", `https://evil.test${alice}`, alice, alice]),
    });
    expect(res.status).toBe(207);
    const body = await res.text();
    expect(body).toContain("<d:href>http://[bad</d:href><d:status>HTTP/1.1 404");
    expect(body).toContain(`<d:href>https://evil.test${alice}</d:href><d:status>HTTP/1.1 404`);
    expect(Str.split(body, "BEGIN:VCARD").length).toBe(3);
  });

  test("control characters never reach the XML", async () => {
    await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`update contacts set note = ${"bell\u0007here"} where id = ${ALICE_CONTACT}`;
      }),
    );
    const res = await dav(`/dav/${workspaceId}/`, "REPORT", {
      headers: auth(),
      body: multiget([`/dav/${workspaceId}/${ALICE_CONTACT}.vcf`]),
    });
    expect(await res.text()).not.toContain("\u0007");
  });

  test("other REPORT types are refused", async () => {
    const res = await dav(`/dav/${workspaceId}/`, "REPORT", {
      headers: auth(),
      body: '<D:sync-collection xmlns:D="DAV:"/>',
    });
    expect(res.status).toBe(403);
  });

  test("GET returns the vCard with a strong revision ETag", async () => {
    const res = await dav(`/dav/${workspaceId}/${ALICE_CONTACT}.vcf`, "GET", { headers: auth() });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe('"3"');
    expect(res.headers.get("content-type")).toContain("text/vcard");
    const card = await res.text();
    expect(card).toStartWith("BEGIN:VCARD\r\nVERSION:3.0\r\n");
    expect(card).toContain(`UID:urn:uuid:${ALICE_CONTACT}`);
  });

  test("If-None-Match with the current ETag answers 304", async () => {
    const res = await dav(`/dav/${workspaceId}/${ALICE_CONTACT}.vcf`, "GET", {
      headers: { ...auth(), "if-none-match": '"3"' },
    });
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe('"3"');
    const stale = await dav(`/dav/${workspaceId}/${ALICE_CONTACT}.vcf`, "GET", {
      headers: { ...auth(), "if-none-match": '"2"' },
    });
    expect(stale.status).toBe(200);
  });

  test("an archived card answers 404", async () => {
    const res = await dav(`/dav/${workspaceId}/${ARCHIVED_CONTACT}.vcf`, "GET", {
      headers: auth(),
    });
    expect(res.status).toBe(404);
  });
});

describe("/dav rate limit", () => {
  test("a key over its limit gets 503 with Retry-After", async () => {
    const responses = await Promise.all(
      Arr.makeBy(121, () => dav("/dav/principal/", "PROPFIND", { headers: auth() })),
    );
    const limited = Arr.filter(responses, (res) => res.status === 503);
    expect(limited.length).toBe(1);
    expect(Number(limited[0]?.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
