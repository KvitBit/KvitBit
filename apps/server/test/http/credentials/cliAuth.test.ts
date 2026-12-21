import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { apiKeyMatches } from "@kvitbit/adapters/auth";
import {
  ALL_SCOPES,
  CliAuthDecideResponse,
  CliAuthPollResponse,
  CliAuthSessionView,
  CliAuthStartResponse,
  CliAuthWhoamiResponse,
  READ_SCOPES,
} from "@kvitbit/api-contract";
import { Credentials } from "@kvitbit/core";
import type { MemberCaller } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import * as TestClock from "effect/testing/TestClock";
import { captureAnalytics } from "../../analytics-fixture";
import { as, type Harness, json, makeHarness, TEST_NOW, type TestUser } from "../harness";
import { createSeededWorkspace, joinMember } from "./seed";

let h: Harness;
let owner: TestUser;
let admin: TestUser;
let member: TestUser;
let accountant: TestUser;
let ownerCaller: MemberCaller;
let analytics: ReturnType<typeof captureAnalytics>;

beforeEach(async () => {
  analytics = captureAnalytics();
  h = makeHarness({ analytics: analytics.layer });
  await h.run(TestClock.setTime(TEST_NOW));
  owner = h.addUser("Olga");
  admin = h.addUser("Adam");
  member = h.addUser("Marie");
  accountant = h.addUser("Ucetni");
  ownerCaller = await createSeededWorkspace(h, owner, "alfa-sro", "Alfa s.r.o.");
  await joinMember(h, ownerCaller, admin, "admin");
  await joinMember(h, ownerCaller, member, "member");
  await joinMember(h, ownerCaller, accountant, "accountant");
}, 20_000);

afterEach(async () => {
  await h.dispose();
});

const decodeStart = Fn.flow(Schema.decodeUnknownEffect(CliAuthStartResponse), Effect.runSync);
const decodePoll = Fn.flow(Schema.decodeUnknownEffect(CliAuthPollResponse), Effect.runSync);
const decodeSession = Fn.flow(Schema.decodeUnknownEffect(CliAuthSessionView), Effect.runSync);
const decodeDecide = Fn.flow(Schema.decodeUnknownEffect(CliAuthDecideResponse), Effect.runSync);
const decodeWhoami = Fn.flow(Schema.decodeUnknownEffect(CliAuthWhoamiResponse), Effect.runSync);

const startLogin = async (deviceName?: string) => {
  const res = await h.fetch("/api/v1/cli-auth/start", {
    ...json(deviceName === undefined ? {} : { deviceName }),
    method: "POST",
  });
  if (res.status !== 200) throw new Error(`Expected 200 from start, got ${res.status}`);
  const started = decodeStart(await res.json());
  const url = new URL(started.authorizeUrl);
  const token = url.searchParams.get("token");
  if (token === null || token.length === 0) throw new Error("Missing token in authorizeUrl");
  return { ...started, token };
};

const cliSessionRowCount = () =>
  h.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ n: number }>`
        select count(*)::int as n from auth_ceremonies where kind = 'cli_auth'
      `;
      return rows[0]?.n ?? 0;
    }),
  );

const pollLogin = async (pollToken: string) => {
  const res = await h.fetch("/api/v1/cli-auth/poll", {
    ...json({ pollToken }),
    method: "POST",
  });
  if (res.status !== 200) throw new Error(`Expected 200 from poll, got ${res.status}`);
  return decodePoll(await res.json());
};

describe("cliAuth group", () => {
  test("full secret-URL sign-in lifecycle: start -> inspect -> approve -> one-time poll -> whoami & API call", async () => {
    const started = await startLogin("filip-laptop");
    expect(started.authorizeUrl).toContain("/cli/authorize?token=");
    expect(started.pollIntervalMs).toBeGreaterThan(0);

    // Polling before approval stays Pending.
    expect(await pollLogin(started.pollToken)).toEqual({ _tag: "Pending" });

    // Unauthenticated inspection is rejected.
    const anonRes = await h.fetch(`/api/v1/cli-auth/sessions/${started.token}`);
    expect(anonRes.status).toBe(401);

    // Signed-in owner sees the device name and their eligible workspace.
    const inspectRes = await h.fetch(`/api/v1/cli-auth/sessions/${started.token}`, {
      headers: as.mobile(owner),
    });
    expect(inspectRes.status).toBe(200);
    const view = decodeSession(await inspectRes.json());
    expect(view.deviceName).toBe("filip-laptop");
    expect(view.defaultKeyName).toBe("CLI (filip-laptop)");
    expect(view.workspaces).toHaveLength(1);
    expect(view.workspaces[0]?.id).toBe(ownerCaller.workspaceId);
    expect(view.workspaces[0]?.grantableScopes).toEqual(ALL_SCOPES);

    // Owner approves with read_write access.
    const decideRes = await h.fetch(`/api/v1/cli-auth/sessions/${started.token}`, {
      ...json({
        _tag: "Approve",
        workspace: ownerCaller.workspaceId,
        name: "CLI (filip-laptop)",
        grant: { access: "read_write" },
      }),
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(owner) },
    });
    expect(decideRes.status).toBe(200);
    const decided = decodeDecide(await decideRes.json());
    expect(decided).toEqual({
      _tag: "Approved",
      workspaceId: ownerCaller.workspaceId,
      workspaceName: "Alfa s.r.o.",
      keyName: "CLI (filip-laptop)",
    });

    // Re-approving the same secret URL fails with 404.
    const replayRes = await h.fetch(`/api/v1/cli-auth/sessions/${started.token}`, {
      ...json({ _tag: "Deny" }),
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(owner) },
    });
    expect(replayRes.status).toBe(404);
    // The secret URL token never appears in the error body.
    const replayBody = await replayRes.text();
    expect(replayBody).not.toContain(started.token);
    expect(replayBody).toContain("cli-auth-session");

    // Poll delivers the freshly minted API key exactly once.
    const polled = await pollLogin(started.pollToken);
    expect(polled._tag).toBe("Approved");
    if (polled._tag !== "Approved") return;
    expect(polled.apiKey).toStartWith("kvb_");
    expect(polled.workspaceId).toBe(ownerCaller.workspaceId);
    expect(polled.workspaceName).toBe("Alfa s.r.o.");
    expect(polled.keyName).toBe("CLI (filip-laptop)");
    expect(polled.access).toBe("read_write");
    expect(polled.scopes).toEqual(ALL_SCOPES);

    // Second poll after consumption returns Expired (one-time delivery).
    expect(await pollLogin(started.pollToken)).toEqual({ _tag: "Expired" });

    // Stored row in workspace_api_keys holds only the SHA-256 hash matching the delivered token.
    const stored = await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const rows = yield* sql<{ key_hash: string; workspace_id: string; enabled: boolean }>`
          select key_hash, workspace_id, enabled from workspace_api_keys where id = ${polled.keyId}
        `;
        return rows[0];
      }),
    );
    expect(stored?.enabled).toBe(true);
    expect(stored?.workspace_id).toBe(ownerCaller.workspaceId);
    expect(apiKeyMatches(polled.apiKey, stored?.key_hash ?? "")).toBe(true);

    // /cli-auth/whoami returns the workspace bound to an API key credential.
    const whoamiRes = await h.fetch("/api/v1/cli-auth/whoami", {
      headers: as.apiKey(owner, ownerCaller.workspaceId, ALL_SCOPES),
    });
    expect(whoamiRes.status).toBe(200);
    const whoami = decodeWhoami(await whoamiRes.json());
    expect(whoami.workspaceId).toBe(ownerCaller.workspaceId);
    expect(whoami.workspaceName).toBe("Alfa s.r.o.");
    expect(whoami.scopes).toEqual(ALL_SCOPES);
  });

  test("deny ends the session and notifies the polling CLI once", async () => {
    const started = await startLogin();
    const decideRes = await h.fetch(`/api/v1/cli-auth/sessions/${started.token}`, {
      ...json({ _tag: "Deny" }),
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(admin) },
    });
    expect(decideRes.status).toBe(200);
    expect(decodeDecide(await decideRes.json())).toEqual({ _tag: "Denied" });

    expect(await pollLogin(started.pollToken)).toEqual({ _tag: "Denied" });
    expect(await pollLogin(started.pollToken)).toEqual({ _tag: "Expired" });
  });

  test("non-manager members see no eligible workspaces and cannot approve", async () => {
    const started = await startLogin("ci-box");
    const inspectRes = await h.fetch(`/api/v1/cli-auth/sessions/${started.token}`, {
      headers: as.mobile(member),
    });
    expect(inspectRes.status).toBe(200);
    const view = decodeSession(await inspectRes.json());
    expect(view.workspaces).toEqual([]);

    const decideRes = await h.fetch(`/api/v1/cli-auth/sessions/${started.token}`, {
      ...json({
        _tag: "Approve",
        workspace: ownerCaller.workspaceId,
        name: "CLI",
        grant: { access: "read" },
      }),
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(member) },
    });
    expect(decideRes.status).toBe(403);
  });

  test("sessions expire after 10 minutes and whoami rejects session tokens", async () => {
    const started = await startLogin();
    await h.run(TestClock.adjust(Duration.minutes(11)));

    const inspectRes = await h.fetch(`/api/v1/cli-auth/sessions/${started.token}`, {
      headers: as.mobile(owner),
    });
    expect(inspectRes.status).toBe(404);
    const notFoundBody = await inspectRes.text();
    expect(notFoundBody).not.toContain(started.token);
    expect(notFoundBody).toContain("cli-auth-session");
    expect(await pollLogin(started.pollToken)).toEqual({ _tag: "Expired" });

    // Session bearer is rejected on /cli-auth/whoami (API key only).
    const whoamiSession = await h.fetch("/api/v1/cli-auth/whoami", {
      headers: as.mobile(owner),
    });
    expect(whoamiSession.status).toBe(401);

    // Custom read-only grant is preserved on whoami.
    const started2 = await startLogin("readonly-host");
    const decideRes = await h.fetch(`/api/v1/cli-auth/sessions/${started2.token}`, {
      ...json({
        _tag: "Approve",
        workspace: ownerCaller.workspaceId,
        name: "Read-only CLI",
        grant: { access: "read" },
      }),
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(admin) },
    });
    expect(decideRes.status).toBe(200);
    const polled = await pollLogin(started2.pollToken);
    expect(polled._tag).toBe("Approved");
    if (polled._tag !== "Approved") return;
    expect(polled.scopes).toEqual(READ_SCOPES);
  });

  const approveAs = async (token: string, user: TestUser) => {
    const res = await h.fetch(`/api/v1/cli-auth/sessions/${token}`, {
      ...json({
        _tag: "Approve",
        workspace: ownerCaller.workspaceId,
        name: "Unpolled CLI",
        grant: { access: "read" },
      }),
      method: "POST",
      headers: { "content-type": "application/json", ...as.mobile(user) },
    });
    return res.status;
  };

  const cliKeys = () =>
    h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql<{ readonly enabled: boolean }>`
          select enabled from workspace_api_keys where name = 'Unpolled CLI'
        `;
      }),
    );
  const cliKeyCount = async () => (await cliKeys()).length;

  const sqlRun = (
    statement: (sql: SqlClient.SqlClient) => Effect.Effect<unknown, SqlError.SqlError>,
  ) =>
    h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* statement(sql);
      }),
    );

  test("an approved key stays disabled until polled and is reclaimed after a swept session", async () => {
    const started = await startLogin();
    expect(await approveAs(started.token, owner)).toBe(200);
    expect(await cliKeys()).toEqual([{ enabled: false }]);

    // External cleanup may delete the ceremony row before any poll or purge.
    await sqlRun((sql) => sql`delete from auth_ceremonies where kind = 'cli_auth'`);
    expect(await pollLogin(started.pollToken)).toEqual({ _tag: "Expired" });
    expect(await cliKeys()).toEqual([{ enabled: false }]);

    await h.run(TestClock.adjust(Duration.minutes(11)));
    await startLogin();
    expect(await cliKeyCount()).toBe(0);
  });

  test("a poll whose key was revoked before delivery answers Expired", async () => {
    const started = await startLogin();
    expect(await approveAs(started.token, owner)).toBe(200);
    await sqlRun((sql) => sql`delete from workspace_api_keys where name = 'Unpolled CLI'`);
    expect(await pollLogin(started.pollToken)).toEqual({ _tag: "Expired" });
    expect(await cliSessionRowCount()).toBe(0);
  });

  test("the start purge reclaims the key of an expired, unpolled approval", async () => {
    const started = await startLogin();
    expect(await approveAs(started.token, owner)).toBe(200);
    expect(await cliKeyCount()).toBe(1);

    await h.run(TestClock.adjust(Duration.minutes(11)));
    const next = await startLogin();
    expect(await cliKeyCount()).toBe(0);
    expect(await cliSessionRowCount()).toBe(1);
    expect(await pollLogin(started.pollToken)).toEqual({ _tag: "Expired" });
    expect(await pollLogin(next.pollToken)).toEqual({ _tag: "Pending" });
  });

  test("advertises each workspace's grantable scopes from the same role cap approval enforces", async () => {
    const started = await startLogin();
    const adminView = decodeSession(
      await (
        await h.fetch(`/api/v1/cli-auth/sessions/${started.token}`, { headers: as.mobile(admin) })
      ).json(),
    );
    expect(Arr.map(adminView.workspaces, (ws) => [ws.role, ws.grantableScopes])).toEqual([
      ["admin", ALL_SCOPES],
    ]);

    // Accountants cannot manage API keys, so they get no approvable workspace at all.
    const accountantView = decodeSession(
      await (
        await h.fetch(`/api/v1/cli-auth/sessions/${started.token}`, {
          headers: as.mobile(accountant),
        })
      ).json(),
    );
    expect(accountantView.workspaces).toEqual([]);
  });

  test("starting a session purges only expired CLI sessions", async () => {
    const abandoned = await startLogin("abandoned");
    await startLogin("also-abandoned");
    await h.run(TestClock.adjust(Duration.minutes(6)));
    const survivor = await startLogin("survivor");
    expect(await cliSessionRowCount()).toBe(3);
    // An expired row owned by Better Auth, not by the CLI flow.
    await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const past = DateTime.toDateUtc(DateTime.makeUnsafe(TEST_NOW));
        yield* sql`
          insert into auth.verification (id, identifier, value, expires_at, created_at, updated_at)
          values ('other-flow', 'other-flow', 'x', ${past}, ${past}, ${past})
        `;
      }),
    );

    await h.run(TestClock.adjust(Duration.minutes(5)));
    const fresh = await startLogin("fresh");
    expect(await cliSessionRowCount()).toBe(2);
    const otherRows = await h.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql`select id from auth.verification where id = 'other-flow'`;
      }),
    );
    expect(otherRows).toHaveLength(1);
    expect(await pollLogin(abandoned.pollToken)).toEqual({ _tag: "Expired" });
    expect(await pollLogin(survivor.pollToken)).toEqual({ _tag: "Pending" });
    expect(await pollLogin(fresh.pollToken)).toEqual({ _tag: "Pending" });
  });

  test("POST /cli-auth/revoke self-revokes the calling API key and rejects session credentials", async () => {
    const live = makeHarness({ principalResolver: "live" });
    try {
      await live.run(TestClock.setTime(TEST_NOW));
      const liveOwner = live.addUser("Olga");
      const liveWs = await createSeededWorkspace(live, liveOwner, "revoke-sro", "Revoke s.r.o.");
      const startRes = await live.fetch("/api/v1/cli-auth/start", {
        ...json({ deviceName: "logout-box" }),
        method: "POST",
      });
      const started = decodeStart(await startRes.json());
      const token = new URL(started.authorizeUrl).searchParams.get("token") ?? "";
      // Seed a session via the fake helper isn't available on live resolver; use approve via Credentials or directly test revoke on a live key.
      const issuedKey = await live.run(
        Effect.gen(function* () {
          const credentials = yield* Credentials;
          return yield* credentials.createApiKey(liveWs, {
            name: "CLI (logout-box)",
            access: "read",
            scopes: READ_SCOPES,
            expiresAt: null,
          });
        }),
      );
      expect(token.length).toBeGreaterThan(0);

      // Key works before revoke.
      const before = await live.fetch("/api/v1/cli-auth/whoami", {
        headers: { authorization: `Bearer ${issuedKey.secret}` },
      });
      expect(before.status).toBe(200);

      // Self-revoke returns 204 and deletes the key.
      const revoked = await live.fetch("/api/v1/cli-auth/revoke", {
        method: "POST",
        headers: { authorization: `Bearer ${issuedKey.secret}` },
      });
      expect(revoked.status).toBe(204);

      // Subsequent call with the same key is rejected with 401.
      const after = await live.fetch("/api/v1/cli-auth/whoami", {
        headers: { authorization: `Bearer ${issuedKey.secret}` },
      });
      expect(after.status).toBe(401);
    } finally {
      await live.dispose();
    }

    // Session callers are rejected with 401 credential_not_allowed on /cli-auth/revoke.
    const sessionRevoke = await h.fetch("/api/v1/cli-auth/revoke", {
      method: "POST",
      headers: as.mobile(owner),
    });
    expect(sessionRevoke.status).toBe(401);
    expect(await sessionRevoke.json()).toMatchObject({
      _tag: "Unauthorized",
      reason: "credential_not_allowed",
    });
  });
});
