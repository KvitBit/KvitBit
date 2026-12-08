/** The real /dav handler answers with the values of the @kvitbit/api-contract CardDAV contract. */
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  CARDDAV_ALLOW,
  CARDDAV_BODY_MAX_BYTES,
  CARDDAV_COLLECTION_ALLOW,
  CARDDAV_DAV_HEADER,
  CARDDAV_FAILURES,
  CARDDAV_PRINCIPAL_PATH,
  CARDDAV_REPORTS,
  CARDDAV_REQUIRED_SCOPE,
  CARDDAV_ROOT,
  CARDDAV_UNAVAILABLE_RETRY_SECONDS,
  CARDDAV_VCARD_VERSION,
  CARDDAV_WELL_KNOWN_PATH,
  CARDDAV_WELL_KNOWN_STATUS,
  CARDDAV_WWW_AUTHENTICATE,
  carddavBookPath,
  carddavCardPath,
  RATE_LIMITS,
  READ_SCOPES,
} from "@kvitbit/api-contract";
import { Unavailable } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { answerUnavailable } from "../../src/http/dav/routes";
import { type Harness, makeHarness, type TestUser } from "./harness";

setDefaultTimeout(30_000);

const CONTACT = "01900000-0000-7000-8000-00000000c001";

let h: Harness;
let owner: TestUser;
let workspaceId: string;

const basic = (password: string) => `Basic ${Buffer.from(`dav:${password}`).toString("base64")}`;
const auth = (scopes: ReadonlyArray<string> = [CARDDAV_REQUIRED_SCOPE]) => ({
  authorization: basic(`kvb_key:${owner.id}:${workspaceId}:${Arr.join(scopes, ",")}`),
});
const dav = (path: string, method: string, init: RequestInit = {}) =>
  h.fetch(path, { method, redirect: "manual", ...init });
const propfindBook = (body: string) =>
  dav(carddavBookPath(workspaceId), "PROPFIND", { headers: { ...auth(), depth: "0" }, body });

beforeEach(async () => {
  h = makeHarness();
  owner = h.addUser("Alice");
  workspaceId = (await h.createWorkspace(owner)).workspaceId;
  await h.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into workspaces (id, slug, name) values (${workspaceId}, ${`ws-${workspaceId}`}, ${"Alfa s.r.o."})`;
      yield* sql`insert into contacts (id, workspace_id, name, revision) values (${CONTACT}, ${workspaceId}, ${"Bob"}, ${1})`;
    }),
  );
});

afterEach(() => h.dispose());

describe("CardDAV contract parity: headers", () => {
  test("OPTIONS advertises the contract DAV classes and methods", async () => {
    const res = await dav(CARDDAV_ROOT, "OPTIONS");
    expect(res.headers.get("dav")).toBe(CARDDAV_DAV_HEADER);
    expect(res.headers.get("allow")).toBe(CARDDAV_ALLOW);
  });

  test.each(["PUT", "DELETE", "MKCOL", "PROPPATCH"])(
    "%s answers 405 with the contract Allow",
    async (method) => {
      const res = await dav(carddavCardPath(workspaceId, CONTACT), method, { headers: auth() });
      expect(res.status).toBe(CARDDAV_FAILURES.methodNotAllowed);
      expect(res.headers.get("allow")).toBe(CARDDAV_ALLOW);
    },
  );

  test("GET on a collection answers 405 with the collection Allow", async () => {
    const res = await dav(carddavBookPath(workspaceId), "GET", { headers: auth() });
    expect(res.status).toBe(CARDDAV_FAILURES.methodNotAllowed);
    expect(res.headers.get("allow")).toBe(CARDDAV_COLLECTION_ALLOW);
  });

  test("a missing credential gets the contract challenge", async () => {
    const res = await dav(CARDDAV_ROOT, "PROPFIND");
    expect(res.status).toBe(CARDDAV_FAILURES.unauthorized);
    expect(res.headers.get("www-authenticate")).toBe(CARDDAV_WWW_AUTHENTICATE);
  });

  test("the well-known path redirects to the contract root", async () => {
    const res = await dav(CARDDAV_WELL_KNOWN_PATH, "GET");
    expect(res.status).toBe(CARDDAV_WELL_KNOWN_STATUS);
    expect(res.headers.get("location")).toBe(CARDDAV_ROOT);
  });
});

describe("CardDAV contract parity: resources", () => {
  test("discovery points at the contract principal, home set and book", async () => {
    const res = await dav(CARDDAV_ROOT, "PROPFIND", { headers: { ...auth(), depth: "1" } });
    const body = await res.text();
    expect(body).toContain(`<d:href>${CARDDAV_PRINCIPAL_PATH}</d:href>`);
    expect(body).toContain(`<d:href>${CARDDAV_ROOT}</d:href>`);
    expect(body).toContain(`<d:href>${carddavBookPath(workspaceId)}</d:href>`);
  });

  test("the book lists cards at the contract card path and advertises the contract formats", async () => {
    const res = await dav(carddavBookPath(workspaceId), "PROPFIND", {
      headers: { ...auth(), depth: "1" },
    });
    const body = await res.text();
    expect(body).toContain(`<d:href>${carddavCardPath(workspaceId, CONTACT)}</d:href>`);
    expect(body).toContain(`version="${CARDDAV_VCARD_VERSION}"`);
    for (const report of CARDDAV_REPORTS) expect(body).toContain(`<card:${report}/>`);
  });

  test("HEAD on a card answers like GET without a body", async () => {
    const card = carddavCardPath(workspaceId, CONTACT);
    const get = await dav(card, "GET", { headers: auth() });
    const head = await dav(card, "HEAD", { headers: auth() });
    expect(head.status).toBe(200);
    expect(head.headers.get("etag")).toBe(get.headers.get("etag"));
    expect(await head.text()).toBe("");
  });

  test("cards are served in the contract vCard version", async () => {
    const res = await dav(carddavCardPath(workspaceId, CONTACT), "GET", { headers: auth() });
    expect(await res.text()).toContain(`\r\nVERSION:${CARDDAV_VCARD_VERSION}\r\n`);
  });

  test("multiget is the only REPORT and others are refused", async () => {
    // The server answers every listed type as a multiget: a new type needs its own handler first.
    expect(CARDDAV_REPORTS).toEqual(["addressbook-multiget"]);
    const multiget = await dav(carddavBookPath(workspaceId), "REPORT", {
      headers: auth(),
      body: `<C:addressbook-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav"><D:href>${carddavCardPath(workspaceId, CONTACT)}</D:href></C:addressbook-multiget>`,
    });
    expect(multiget.status).toBe(207);
    const other = await dav(carddavBookPath(workspaceId), "REPORT", {
      headers: auth(),
      body: '<D:sync-collection xmlns:D="DAV:"/>',
    });
    expect(other.status).toBe(CARDDAV_FAILURES.forbidden);
  });
});

describe("CardDAV contract parity: refusals and limits", () => {
  test("the contract scope alone is enough and every other read scope is not", async () => {
    const book = carddavBookPath(workspaceId);
    const allowed = await dav(book, "PROPFIND", { headers: { ...auth(), depth: "0" } });
    expect(allowed.status).toBe(207);
    const others = Arr.filter(READ_SCOPES, (scope) => scope !== CARDDAV_REQUIRED_SCOPE);
    const refused = await dav(book, "PROPFIND", { headers: { ...auth(others), depth: "0" } });
    expect(refused.status).toBe(CARDDAV_FAILURES.forbidden);
  });

  test("an unavailable dependency answers the contract 503 and Retry-After", async () => {
    const res = await Unavailable.make({ dependency: "database" }).pipe(
      Effect.fail,
      answerUnavailable,
      Effect.runPromise,
    );
    expect(res.status).toBe(CARDDAV_FAILURES.unavailable);
    expect(res.headers["retry-after"]).toBe(String(CARDDAV_UNAVAILABLE_RETRY_SECONDS));
  });

  test("an unknown path answers the contract 404", async () => {
    const res = await dav(`${CARDDAV_ROOT}not-a-uuid/`, "PROPFIND", { headers: auth() });
    expect(res.status).toBe(CARDDAV_FAILURES.notFound);
  });

  test("a DOCTYPE body answers the contract 400", async () => {
    const res = await propfindBook("<!DOCTYPE x><x/>");
    expect(res.status).toBe(CARDDAV_FAILURES.badRequest);
  });

  test("the body limit is exactly the contract limit", async () => {
    const atLimit = await propfindBook(Str.repeat(CARDDAV_BODY_MAX_BYTES)("x"));
    expect(atLimit.status).toBe(207);
    const over = await propfindBook(Str.repeat(CARDDAV_BODY_MAX_BYTES + 1)("x"));
    expect(over.status).toBe(CARDDAV_FAILURES.payloadTooLarge);
  });

  test("the rate limit admits the contract maximum and refuses with its status", async () => {
    const responses = await Promise.all(
      Arr.makeBy(RATE_LIMITS.dav.max + 1, () =>
        dav(CARDDAV_PRINCIPAL_PATH, "PROPFIND", { headers: auth() }),
      ),
    );
    const limited = Arr.filter(responses, (res) => res.status !== 207);
    expect(Arr.map(limited, (res) => res.status)).toEqual([CARDDAV_FAILURES.rateLimited]);
    expect(Number(limited[0]?.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});
