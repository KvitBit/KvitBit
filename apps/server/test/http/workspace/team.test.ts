import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { InvitationTokens } from "@kvitbit/core";
import { CaptureInvitationDelivery } from "@kvitbit/core/testing";
import {
  Caller,
  type InvitationId,
  InvitationToken,
  InvitationView,
  MemberView,
  UserId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { captureAnalytics } from "../../analytics-fixture";
import { as, type Harness, json, makeHarness, TEST_NOW, type TestUser } from "../harness";

let h: Harness;
let owner: TestUser;
let teammate: TestUser;
let workspaceId: string;
let base: string;
let analytics: ReturnType<typeof captureAnalytics>;

const decodeInvitation = Fn.flow(Schema.decodeUnknownEffect(InvitationView), Effect.runSync);
const decodeInvitations = Fn.flow(
  Schema.decodeUnknownEffect(Schema.Array(InvitationView)),
  Effect.runSync,
);
const decodeMembers = Fn.flow(Schema.decodeUnknownEffect(Schema.Array(MemberView)), Effect.runSync);

const req = (
  user: TestUser,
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
      ...as.mobile(user),
      ...headers,
    },
  });
};

/** Accepts an HTTP-created invitation in core so the user becomes a member. */
const acceptInvitation = (user: TestUser, invitationId: InvitationId) =>
  h.run(
    Effect.gen(function* () {
      const ws = yield* Workspaces;
      const tokens = yield* InvitationTokens;
      const token = yield* tokens.token(invitationId, 0);
      yield* ws.acceptInvitation(
        Caller.account({ userId: user.id, email: user.email, locale: "cs", channel: "web" }),
        InvitationToken.make(token),
      );
    }),
  );

/** Seeds an API key and an OAuth grant (with access/refresh tokens) for `user` in PGlite. */
const seedEdgeCredentials = async (user: TestUser) => {
  await h.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO auth."user" (id, name, email, email_verified)
        VALUES (${user.id}, ${user.name}, ${user.email}, true)
        ON CONFLICT (id) DO NOTHING
      `;
      yield* sql`
        INSERT INTO public.workspaces (id, slug, name)
        VALUES (${workspaceId}, ${`ws-${Str.slice(-6)(workspaceId)}`}, 'Alfa s.r.o.')
        ON CONFLICT (id) DO NOTHING
      `;
      yield* sql`
        INSERT INTO workspace_api_keys (id, workspace_id, created_by, name, prefix, key_hash, access, scopes)
        VALUES (${`key-${user.id}`}, ${workspaceId}, ${user.id}, 'Key', ${`kvb_key-${user.id}`}, ${`hash-${user.id}`}, 'read', ARRAY['documents:read'])
      `;
      yield* sql`
        INSERT INTO auth.oauth_client (id, client_id, name, redirect_uris)
        VALUES ('client-1', 'client-1', 'MCP Client', ARRAY['https://client.test/cb'])
        ON CONFLICT (id) DO NOTHING
      `;
      yield* sql`
        INSERT INTO auth.oauth_consent (id, client_id, user_id, reference_id, scopes, workspace_id, access, granted_scopes)
        VALUES (${`consent-${user.id}`}, 'client-1', ${user.id}, ${`consent-${user.id}`}, ARRAY['kvitbit:read'], ${workspaceId}, 'read', ARRAY['documents:read'])
      `;
      yield* sql`
        INSERT INTO mcp_workspace_grants (id, workspace_id, user_id, client_id, access, scopes, wire_scopes)
        VALUES (${`consent-${user.id}`}, ${workspaceId}, ${user.id}, 'client-1', 'read', ARRAY['documents:read'], ARRAY['kvitbit:read'])
      `;
      yield* sql`
        INSERT INTO auth.oauth_access_token (id, token, client_id, user_id, consent_id, reference_id, scopes)
        VALUES (${`at-${user.id}`}, ${`tok-${user.id}`}, 'client-1', ${user.id}, ${`consent-${user.id}`}, ${`consent-${user.id}`}, ARRAY['kvitbit:read'])
      `;
    }),
  );
};

const countEdgeCredentials = async (user: TestUser) =>
  h.run(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const keys = yield* sql<{ count: string }>`
        SELECT count(*)::text AS count FROM workspace_api_keys WHERE workspace_id = ${workspaceId} AND created_by = ${user.id}
      `;
      const consents = yield* sql<{ count: string }>`
        SELECT count(*)::text AS count FROM mcp_workspace_grants WHERE workspace_id = ${workspaceId} AND user_id = ${user.id}
      `;
      const tokens = yield* sql<{ count: string }>`
        SELECT count(*)::text AS count FROM auth.oauth_access_token WHERE user_id = ${user.id}
      `;
      return {
        keys: Number(keys[0]?.count ?? 0),
        consents: Number(consents[0]?.count ?? 0),
        tokens: Number(tokens[0]?.count ?? 0),
      };
    }),
  );

beforeEach(async () => {
  analytics = captureAnalytics();
  h = makeHarness({
    analytics: analytics.layer,
    users: [
      {
        userId: UserId.make("01900000-0000-7000-8000-000000000001"),
        name: "Olga",
        email: "olga@example.cz",
      },
      {
        userId: UserId.make("01900000-0000-7000-8000-000000000002"),
        name: "Petr",
        email: "petr@example.cz",
      },
    ],
  });
  await h.run(TestClock.setTime(TEST_NOW));
  owner = h.addUser("Olga");
  teammate = h.addUser("Petr");
  const member = await h.createWorkspace(owner, { name: "Alfa s.r.o." });
  workspaceId = member.workspaceId;
  base = `/api/v1/workspaces/${workspaceId}`;
});

afterEach(async () => {
  await h.dispose();
});

describe("team group", () => {
  test("listMembers returns current members", async () => {
    const res = await req(owner, "/members", "GET");
    expect(res.status).toBe(200);
    const members = decodeMembers(await res.json());
    expect(members).toHaveLength(1);
    expect(members[0]?.userId).toBe(owner.id);
    expect(members[0]?.role).toBe("owner");
  });

  test("invitations: invite (201 + Location + Idempotency-Key), list, resend (202), revoke (204)", async () => {
    const inviteRes = await req(
      owner,
      "/invitations",
      "POST",
      { email: teammate.email, role: "member" },
      { "idempotency-key": "invite-key-0001" },
    );
    expect(inviteRes.status).toBe(201);
    const invitationWire = await inviteRes.json();
    const inv = decodeInvitation(invitationWire);
    expect(inviteRes.headers.get("location")).toBe(`${base}/invitations/${inv.id}`);
    expect(inv.status).toBe("pending");

    const replay = await req(
      owner,
      "/invitations",
      "POST",
      { email: teammate.email, role: "member" },
      { "idempotency-key": "invite-key-0001" },
    );
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(await replay.json()).toEqual(invitationWire);
    expect(analytics.capture.mock.calls).toEqual([
      [
        {
          event: "team_invitation_sent",
          distinctId: owner.id,
          properties: { workspaceId, role: "member" },
        },
      ],
    ]);

    const listRes = await req(owner, "/invitations", "GET");
    expect(listRes.status).toBe(200);
    expect(Arr.map(decodeInvitations(await listRes.json()), (i) => i.id)).toContain(inv.id);

    // Advance past resend cooldown (60s)
    await h.run(TestClock.setTime(TEST_NOW + 61_000));
    const resendRes = await req(owner, `/invitations/${inv.id}/resend`, "POST");
    expect(resendRes.status).toBe(202);

    const sent = await h.run(Effect.flatMap(CaptureInvitationDelivery, (d) => Ref.get(d.sent)));
    expect(sent.length).toBeGreaterThanOrEqual(2);

    const revokeRes = await req(owner, `/invitations/${inv.id}`, "DELETE");
    expect(revokeRes.status).toBe(204);
  });

  test.each([
    ["DELETE", "", "access_lost"],
    ["PUT", "/role", "reconnect"],
  ] as const)("membership %s ends the open change stream", async (method, suffix, event) => {
    const invite = await req(owner, "/invitations", "POST", {
      email: teammate.email,
      role: "member",
    });
    await acceptInvitation(teammate, decodeInvitation(await invite.json()).id);
    const response = await req(teammate, "/changes/stream", "GET");
    expect(response.status).toBe(200);
    if (response.body === null) throw new Error("Missing stream");
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      expect((await reader.read()).value).toContain("heartbeat");
      const body = method === "PUT" ? { role: "accountant" } : undefined;
      expect((await req(owner, `/members/${teammate.id}${suffix}`, method, body)).status).toBe(204);
      await h.run(TestClock.adjust("60 seconds"));
      expect((await reader.read()).value).toContain("heartbeat");
      expect((await reader.read()).value).toContain("heartbeat");
      expect((await reader.read()).value).toBe(`event: ${event}\ndata: {}\n\n`);
      expect((await reader.read()).done).toBe(true);
    } finally {
      await reader.cancel();
    }
  });

  test("setRole and removeMember revoke member API keys and OAuth grants", async () => {
    const invite = await req(owner, "/invitations", "POST", {
      email: teammate.email,
      role: "member",
    });
    expect(invite.status).toBe(201);
    await acceptInvitation(teammate, decodeInvitation(await invite.json()).id);
    await seedEdgeCredentials(teammate);
    expect(await countEdgeCredentials(teammate)).toEqual({ keys: 1, consents: 1, tokens: 1 });

    const roleRes = await req(owner, `/members/${teammate.id}/role`, "PUT", { role: "accountant" });
    expect(roleRes.status).toBe(204);

    const members = decodeMembers(await (await req(owner, "/members", "GET")).json());
    const updatedMember = Arr.findFirst(members, (m) => m.userId === teammate.id);
    expect(Option.getOrUndefined(updatedMember)?.role).toBe("accountant");

    const removeRes = await req(owner, `/members/${teammate.id}`, "DELETE");
    expect(removeRes.status).toBe(204);
    expect(await countEdgeCredentials(teammate)).toEqual({ keys: 0, consents: 0, tokens: 0 });
  });

  test("leave: owner cannot leave (409); member leaves (204) and credentials are revoked", async () => {
    const invite = await req(owner, "/invitations", "POST", {
      email: teammate.email,
      role: "member",
    });
    expect(invite.status).toBe(201);
    await acceptInvitation(teammate, decodeInvitation(await invite.json()).id);
    await seedEdgeCredentials(teammate);

    const ownerLeave = await req(owner, "/members/me/leave", "POST");
    expect(ownerLeave.status).toBe(409);

    const memberLeave = await req(teammate, "/members/me/leave", "POST");
    expect(memberLeave.status).toBe(204);
    expect(await countEdgeCredentials(teammate)).toEqual({ keys: 0, consents: 0, tokens: 0 });
  });

  test("transferOwnership enforces A6 fresh session and transfers ownership", async () => {
    const invite = await req(owner, "/invitations", "POST", {
      email: teammate.email,
      role: "admin",
    });
    expect(invite.status).toBe(201);
    await acceptInvitation(teammate, decodeInvitation(await invite.json()).id);

    // API key -> 401 credential_not_allowed
    const keyRes = await h.fetch(`${base}/ownership-transfer`, {
      ...json({ to: teammate.id }),
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...as.apiKey(owner, workspaceId, ["members:write", "members:read"]),
      },
    });
    expect(keyRes.status).toBe(401);
    expect(await keyRes.json()).toMatchObject({
      _tag: "Unauthorized",
      code: "Unauthorized",
      message: expect.any(String),
      reason: "credential_not_allowed",
    });

    // Stale session (> 5 min) -> 401 reauthentication_required
    await h.run(TestClock.setTime(TEST_NOW + 6 * 60 * 1000));
    const staleRes = await req(owner, "/ownership-transfer", "POST", { to: teammate.id });
    expect(staleRes.status).toBe(401);
    expect(await staleRes.json()).toMatchObject({
      _tag: "Unauthorized",
      code: "Unauthorized",
      message: expect.any(String),
      reason: "reauthentication_required",
    });

    // Fresh session with Idempotency-Key -> 204; replay with same key -> 204 even after demotion to admin
    await h.run(TestClock.setTime(TEST_NOW + 60 * 1000));
    const idempotencyKey = "transfer-ownership-key-1";
    const okRes = await h.fetch(`${base}/ownership-transfer`, {
      ...json({ to: teammate.id }),
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": idempotencyKey,
        ...as.mobile(owner),
      },
    });
    expect(okRes.status).toBe(204);
    const replayRes = await h.fetch(`${base}/ownership-transfer`, {
      ...json({ to: teammate.id }),
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": idempotencyKey,
        ...as.mobile(owner),
      },
    });
    expect(replayRes.status).toBe(204);

    const members = decodeMembers(await (await req(teammate, "/members", "GET")).json());
    const newOwner = Arr.findFirst(members, (m) => m.userId === teammate.id);
    const formerOwner = Arr.findFirst(members, (m) => m.userId === owner.id);
    expect(Option.getOrUndefined(newOwner)?.role).toBe("owner");
    expect(Option.getOrUndefined(formerOwner)?.role).toBe("admin");
  });
});
