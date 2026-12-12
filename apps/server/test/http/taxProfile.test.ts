import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  Conflict,
  Invalid,
  type MemberCaller,
  type TaxProfile,
  TaxProfiles,
  type TaxProfileView,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { fakeAddressBooks } from "./addressBooks-fake";
import { as, type Harness, json, makeHarness, type TestUser } from "./harness";

const savedAt = "2026-12-08T09:00:00.000Z";
const profile = {
  firstName: "Jana",
  lastName: "Nováková",
  years: { "2025": { deductions: { pensionCzk: 24_000 } } },
};

let h: Harness;
let owner: TestUser;
let member: MemberCaller;
let base: string;
let stored: TaxProfileView;
let saves: Array<{ readonly profile: TaxProfile; readonly expectedRevision: number }>;

/** In-memory CAS like the core service; a `title` of "x" stands in for a rule violation. */
const fakeTaxProfiles = Layer.succeed(TaxProfiles, {
  defaults: () => Effect.succeed({ officeCode: "451" }),
  get: () => Effect.sync(() => stored),
  save: (_caller, next, expectedRevision) => {
    if (next.title === "x") {
      return Effect.fail(
        Invalid.make({ issues: [{ path: ["title"], code: "request.malformed" }] }),
      );
    }
    if (expectedRevision !== stored.revision) {
      return Effect.fail(
        Conflict.make({ reason: "revision_changed", currentRevision: stored.revision }),
      );
    }
    return Effect.sync(() => {
      saves.push({ profile: next, expectedRevision });
      stored = { profile: next, revision: stored.revision + 1, updatedAt: savedAt };
      return stored;
    });
  },
});

beforeEach(async () => {
  stored = { profile: null, revision: 0, updatedAt: null };
  saves = [];
  // The `addressBooks` slot provides any service over the core's; it carries the fake here.
  h = makeHarness({ addressBooks: Layer.merge(fakeAddressBooks(), fakeTaxProfiles) });
  owner = h.addUser("Olga");
  member = await h.createWorkspace(owner);
  base = `/api/v1/workspaces/${member.workspaceId}/tax-profile`;
});

afterEach(async () => {
  await h.dispose();
});

const request = (init: RequestInit, headers: Record<string, string> = {}) =>
  h.fetch(base, {
    ...init,
    headers: { "content-type": "application/json", ...as.mobile(owner), ...headers },
  });
const put = <Body>(body: Body, headers: Record<string, string> = {}) =>
  request({ ...json(body), method: "PUT" }, headers);

describe("taxProfile group", () => {
  test("GET filing defaults without the full profile", async () => {
    const res = await h.fetch(`${base}/defaults`, { headers: as.mobile(owner) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ officeCode: "451" });
  });

  test("GET before the first save is the empty view at revision 0", async () => {
    const res = await request({ method: "GET" });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe('"0"');
    expect(await res.json()).toEqual({ profile: null, revision: 0, updatedAt: null });
  });

  test('PUT needs If-Match; "0" creates, a stale revision is 412, GET reads it back', async () => {
    expect((await put(profile)).status).toBe(428);

    const created = await put(profile, { "if-match": '"0"' });
    expect(created.status).toBe(200);
    expect(created.headers.get("etag")).toBe('"1"');
    expect(await created.json()).toEqual({ profile, revision: 1, updatedAt: savedAt });

    const stale = await put({ firstName: "Eva" }, { "if-match": '"0"' });
    expect(stale.status).toBe(412);
    expect(await stale.json()).toMatchObject({ currentRevision: 1 });

    const got = await request({ method: "GET" });
    expect(got.headers.get("etag")).toBe('"1"');
    expect(await got.json()).toEqual({ profile, revision: 1, updatedAt: savedAt });
    expect(saves).toEqual([{ profile, expectedRevision: 0 }]);
  });

  test("a rule violation is 422 with its issues; a malformed body never reaches the core", async () => {
    const invalid = await put({ title: "x" }, { "if-match": '"0"' });
    expect(invalid.status).toBe(422);
    expect(await invalid.json()).toMatchObject({
      _tag: "Invalid",
      issues: [{ path: ["title"], code: "request.malformed" }],
    });

    const malformed = await put({ birthNumber: "12/34" }, { "if-match": '"0"' });
    expect(malformed.status).toBe(422);
    expect(saves).toEqual([]);
  });
});
