/**
 * Replays CliAuthSession.tla traces on the real CliAuthGroupLive through the server harness
 * (PGlite, TestClock). Each test is one trace reachable in the base model; its name lists the
 * model steps (Start, DecideLock/Commit, PollLock/Commit, Sweep, Reclaim, Revoke, Tick) and it
 * asserts the model's invariants on real auth.verification and auth.apikey rows: AtMostOneKey,
 * AtMostOneDelivery, NoKeyAfterDeny, ApproveOnlyAuthorized, NoApproveAfterExpiry,
 * NoDeliveryAfterExpiry, NoLiveUndeliveredKey, DeliveredKeyLive.
 *
 * Requests run one at a time, so no call ever waits on a row lock: the lock-ordering and
 * stale-clock interleavings are the model's to cover. Sweep (Better Auth's verification cleanup)
 * and Revoke (member removal) are simulated with direct deletes. The harness fakes API key
 * authentication, so key use is asserted on the stored row (enabled, hash), not by calling the
 * API with it.
 */

import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { ok, strictEqual } from "node:assert/strict";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { createSeededWorkspace, joinMember } from "../../apps/server/test/http/credentials/seed";
import {
  as,
  type Harness,
  json,
  makeHarness,
  TEST_NOW,
  type TestUser,
} from "../../apps/server/test/http/harness";
import { apiKeyMatches } from "../../packages/adapters/src/auth/index";
import {
  CliAuthDecideResponse,
  CliAuthPollResponse,
  CliAuthStartResponse,
} from "../../packages/api-contract/src/index";
import type { MemberCaller } from "../../packages/domain/src/contract";

const TTL_MS = 10 * 60 * 1000;
// The CI formal job runs TLC beside this file; there the first PGlite boot took
// over 20s, and later tests near 4s, against Bun's 5s default.
const SLOW_RUNNER_MS = 60_000;
setDefaultTimeout(SLOW_RUNNER_MS);

let h: Harness;
let owner: TestUser;
let admin: TestUser;
let member: TestUser;
let ownerCaller: MemberCaller;

beforeEach(async () => {
  h = makeHarness();
  await h.run(TestClock.setTime(TEST_NOW));
  owner = h.addUser("Olga");
  admin = h.addUser("Adam");
  member = h.addUser("Marie");
  ownerCaller = await createSeededWorkspace(h, owner, "alfa-sro", "Alfa s.r.o.");
  await joinMember(h, ownerCaller, admin, "admin");
  await joinMember(h, ownerCaller, member, "member");
}, SLOW_RUNNER_MS);

afterEach(async () => {
  await h.dispose();
}, SLOW_RUNNER_MS);

const decodeStart = Fn.flow(Schema.decodeUnknownEffect(CliAuthStartResponse), Effect.runSync);
const decodePoll = Fn.flow(Schema.decodeUnknownEffect(CliAuthPollResponse), Effect.runSync);
const decodeDecide = Fn.flow(Schema.decodeUnknownEffect(CliAuthDecideResponse), Effect.runSync);

// Only the stored ceremony's state tag; the sealed payload stays opaque.
const StoredTag = Schema.fromJsonString(
  Schema.Struct({ state: Schema.Struct({ _tag: Schema.String }) }),
);
const decodeStored = Fn.flow(Schema.decodeUnknownEffect(StoredTag), Effect.runSync);

/** Start: purge and reclaim, then one Pending row with expiresAt = now + TTL. */
const start = async () => {
  const res = await h.fetch("/api/v1/cli-auth/start", { ...json({}), method: "POST" });
  strictEqual(res.status, 200);
  const started = decodeStart(await res.json());
  const token = new URL(started.authorizeUrl).searchParams.get("token");
  if (token === null || token.length === 0) throw new Error("missing token in authorizeUrl");
  return { token, pollToken: started.pollToken, expiresAtMs: Date.parse(started.expiresAt) };
};

/** PollLock + PollCommit. */
const poll = async (pollToken: string) => {
  const res = await h.fetch("/api/v1/cli-auth/poll", { ...json({ pollToken }), method: "POST" });
  strictEqual(res.status, 200);
  return decodePoll(await res.json());
};

type DecideBody =
  | { readonly _tag: "Deny" }
  | {
      readonly _tag: "Approve";
      readonly workspace: string;
      readonly name: string;
      readonly grant: { readonly access: "read_write" };
    };

/** Snap + DecideLock + DecideCommit; returns the HTTP status (404 = NotFound, 403 = Forbidden). */
const decide = async (token: string, user: TestUser, body: DecideBody) => {
  const res = await h.fetch(`/api/v1/cli-auth/sessions/${token}`, {
    ...json(body),
    method: "POST",
    headers: { "content-type": "application/json", ...as.mobile(user) },
  });
  if (res.status === 200)
    strictEqual(decodeDecide(await res.json())._tag, body._tag === "Deny" ? "Denied" : "Approved");
  return res.status;
};
const approve = (token: string, user: TestUser) =>
  decide(token, user, {
    _tag: "Approve",
    workspace: ownerCaller.workspaceId,
    name: "Replay CLI",
    grant: { access: "read_write" },
  });
const deny = (token: string, user: TestUser) => decide(token, user, { _tag: "Deny" });

const delivered = async (pollToken: string) => {
  const reply = await poll(pollToken);
  if (reply._tag !== "Approved") throw new Error(`expected Approved, got ${reply._tag}`);
  return reply;
};

const setClock = (ms: number) => h.run(TestClock.setTime(ms));

/** Sweep: external cleanup deletes expired ceremony rows outside the CLI flow. */
const sweep = (nowMs: number) =>
  h.run(
    Effect.flatMap(
      SqlClient.SqlClient,
      (sql) =>
        sql`delete from auth_ceremonies where kind = 'cli_auth' and expires_at < ${DateTime.toDateUtc(DateTime.makeUnsafe(nowMs))}`,
    ),
  );

/** Revoke: member removal deletes the key outside the CLI flow. */
const revokeAllKeys = () =>
  h.run(Effect.flatMap(SqlClient.SqlClient, (sql) => sql`delete from workspace_api_keys`));

interface KeyRow {
  readonly id: string;
  readonly key: string;
  readonly enabled: boolean;
  readonly expires_at: Date | string | null;
}

/** Real state: CLI ceremony rows (decoded tag) and every workspace_api_keys row. */
const snapshot = () =>
  h.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ value: string }>`
        select payload as value from auth_ceremonies where kind = 'cli_auth'
      `;
      const keys = yield* sql<KeyRow>`
        select id, key_hash as key, enabled, expires_at from workspace_api_keys
      `;
      return { sessions: Arr.map(rows, (row) => decodeStored(row.value).state._tag), keys };
    }),
  );

/**
 * NoLiveUndeliveredKey and DeliveredKeyLive on real rows. `handedOut` holds the key ids polls
 * returned; from the server's view a reply lost after COMMIT is handed out too. Undelivered keys
 * must be disabled and carry the session's expiry, so the start reclaim can find them.
 */
const assertKeyInvariants = async (handedOut: ReadonlyArray<string>) => {
  const state = await snapshot();
  for (const k of state.keys) {
    const out = handedOut.includes(k.id);
    ok(!k.enabled || out, `NoLiveUndeliveredKey: key ${k.id} is enabled but was never handed out`);
    ok(out || k.expires_at !== null, `undelivered key ${k.id} has no expires_at to reclaim by`);
  }
  for (const id of handedOut) {
    const k = Option.getOrUndefined(Arr.findFirst(state.keys, (row) => row.id === id));
    ok(k?.enabled === true && k.expires_at === null, `DeliveredKeyLive: key ${id} is not live`);
  }
  return state;
};
const keyStates = (keys: ReadonlyArray<KeyRow>) => Arr.map(keys, (k) => k.enabled);

describe("CliAuthSession replay", () => {
  test("S1 Start, PollLock(Pending), DecideLock(a1 Approved)+Commit, PollLock(Approved)+Commit enables the key, Receive, PollLock(Expired); Tick past TTL, Sweep, Reclaim keep the delivered key", async () => {
    const s = await start();
    expect(await poll(s.pollToken)).toEqual({ _tag: "Pending" });
    expect(await approve(s.token, owner)).toBe(200);
    const approved = await assertKeyInvariants([]);
    expect(keyStates(approved.keys)).toEqual([false]);
    expect(Date.parse(String(approved.keys[0]?.expires_at))).toBe(s.expiresAtMs);

    // AtMostOneKey: the row is no longer Pending, so a second decision is NotFound.
    expect(await approve(s.token, admin)).toBe(404);
    expect((await snapshot()).keys).toHaveLength(1);

    const reply = await delivered(s.pollToken);
    const after = await assertKeyInvariants([reply.keyId]);
    expect(after.sessions).toHaveLength(0);
    expect(apiKeyMatches(reply.apiKey, after.keys[0]?.key ?? "")).toBe(true);

    // AtMostOneDelivery: the row went with the delivery.
    expect(await poll(s.pollToken)).toEqual({ _tag: "Expired" });

    // DeliveredKeyLive: expiry, the sweep and the next start's reclaim never touch it.
    await setClock(s.expiresAtMs + 1);
    await sweep(s.expiresAtMs + 1);
    await start();
    expect((await assertKeyInvariants([reply.keyId])).keys).toHaveLength(1);
  });

  test("S2 Start, DecideLock(d1 Denied)+Commit, PollLock(Denied)+Commit, PollLock(Expired): NoKeyAfterDeny", async () => {
    const s = await start();
    expect(await deny(s.token, admin)).toBe(200);
    expect(await poll(s.pollToken)).toEqual({ _tag: "Denied" });
    expect(await poll(s.pollToken)).toEqual({ _tag: "Expired" });
    const { sessions, keys } = await assertKeyInvariants([]);
    expect(sessions).toHaveLength(0);
    expect(keys).toHaveLength(0);
  });

  test("S3 Start, DecideLock(d1 Denied)+Commit, DecideLock(a1 NotFound): a decided row takes no approve", async () => {
    const s = await start();
    expect(await deny(s.token, admin)).toBe(200);
    expect(await approve(s.token, owner)).toBe(404);
    expect((await assertKeyInvariants([])).keys).toHaveLength(0);
    expect(await poll(s.pollToken)).toEqual({ _tag: "Denied" });
  });

  test("S4 Start, DecideLock(a3 Forbidden) rolls back, PollLock(Pending), DecideLock(a1 Approved): ApproveOnlyAuthorized", async () => {
    const s = await start();
    expect(await approve(s.token, member)).toBe(403);
    expect((await assertKeyInvariants([])).keys).toHaveLength(0);
    expect(await poll(s.pollToken)).toEqual({ _tag: "Pending" });

    expect(await approve(s.token, owner)).toBe(200);
    const reply = await delivered(s.pollToken);
    expect((await assertKeyInvariants([reply.keyId])).keys).toHaveLength(1);
  });

  test("S5 expiry boundary (expires_at <= now): decide, poll and the start purge treat expires_at - 1 ms as live and expires_at as expired", async () => {
    const early = await start();
    const late = await start();
    const denied = await start();
    expect(late.expiresAtMs).toBe(early.expiresAtMs);
    expect(denied.expiresAtMs).toBe(early.expiresAtMs);
    const expiresAt = early.expiresAtMs;
    expect(expiresAt).toBe(TEST_NOW + TTL_MS);
    expect(await approve(early.token, owner)).toBe(200);

    // Tick to the last live millisecond: DecideLock and PollLock still see a live row, and a
    // Start's purge and reclaim leave the live rows and the disabled key alone.
    await setClock(expiresAt - 1);
    expect(await approve(late.token, owner)).toBe(200);
    const reply = await delivered(early.pollToken);
    await start();
    const live = await assertKeyInvariants([reply.keyId]);
    expect(Arr.sort(live.sessions, Order.String)).toEqual(["Approved", "Pending", "Pending"]);
    expect(Arr.sort(keyStates(live.keys), Order.Boolean)).toEqual([false, true]);

    // Tick to expires_at: NoApproveAfterExpiry and NoDeliveryAfterExpiry.
    await setClock(expiresAt);
    expect(await deny(denied.token, admin)).toBe(404);
    expect(await approve(denied.token, owner)).toBe(404);
    expect(await poll(late.pollToken)).toEqual({ _tag: "Expired" });
    expect(await poll(denied.pollToken)).toEqual({ _tag: "Expired" });
    expect(
      Arr.sort(keyStates((await assertKeyInvariants([reply.keyId])).keys), Order.Boolean),
    ).toEqual([false, true]);

    // Reclaim at expires_at: the unpolled key goes, the delivered one stays.
    await start();
    const { keys } = await assertKeyInvariants([reply.keyId]);
    expect(Arr.map(keys, (k) => k.id)).toEqual([reply.keyId]);
  });

  test("S6 Start, Tick past TTL, DecideLock(NotFound) for both decisions, PollLock(Expired): no key, no delivery", async () => {
    const s = await start();
    await setClock(s.expiresAtMs + 60_000);
    expect(await approve(s.token, owner)).toBe(404);
    expect(await deny(s.token, admin)).toBe(404);
    expect(await poll(s.pollToken)).toEqual({ _tag: "Expired" });
    const { sessions, keys } = await assertKeyInvariants([]);
    expect(sessions).toHaveLength(0);
    expect(keys).toHaveLength(0);
  });

  test("S7a Start, DecideLock(a1 Approved)+Commit, Tick to expires_at, PollLock(Expired)+Commit, Reclaim: the unpolled key stays disabled until the next start reclaims it", async () => {
    const s = await start();
    expect(await approve(s.token, owner)).toBe(200);
    await setClock(s.expiresAtMs);
    expect(await poll(s.pollToken)).toEqual({ _tag: "Expired" });
    const expired = await assertKeyInvariants([]);
    expect(expired.sessions).toHaveLength(0);
    expect(keyStates(expired.keys)).toEqual([false]);

    await start();
    expect((await assertKeyInvariants([])).keys).toHaveLength(0);
  });

  test("S7b Start, DecideLock(a1 Approved)+Commit, Tick past expires_at, Sweep (Better Auth), PollLock(Expired), Reclaim: a swept session's key stays disabled and is reclaimed", async () => {
    const s = await start();
    expect(await approve(s.token, owner)).toBe(200);
    await setClock(s.expiresAtMs + 1);
    await sweep(s.expiresAtMs + 1);
    const swept = await assertKeyInvariants([]);
    expect(swept.sessions).toHaveLength(0);
    expect(keyStates(swept.keys)).toEqual([false]);
    expect(await poll(s.pollToken)).toEqual({ _tag: "Expired" });

    const next = await start();
    const { sessions, keys } = await assertKeyInvariants([]);
    expect(sessions).toEqual(["Pending"]);
    expect(keys).toHaveLength(0);
    expect(await poll(next.pollToken)).toEqual({ _tag: "Pending" });
  });

  test("S8 Start, DecideLock(a1 Approved)+Commit, Revoke, PollLock(Approved)+Commit finds no key to enable: Expired, nothing handed out", async () => {
    const s = await start();
    expect(await approve(s.token, owner)).toBe(200);
    await revokeAllKeys();
    expect(await poll(s.pollToken)).toEqual({ _tag: "Expired" });
    const { sessions, keys } = await assertKeyInvariants([]);
    expect(sessions).toHaveLength(0);
    expect(keys).toHaveLength(0);
  });
});
