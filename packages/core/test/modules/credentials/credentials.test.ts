import { describe, expect, test } from "bun:test";
import {
  Caller,
  Forbidden,
  InvitationToken,
  NotFound,
  UserId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import { roleScopeCeiling } from "../../../src/contract";
import { Credentials } from "../../../src/modules/credentials";
import { CaptureInvitationDelivery, InvitationTokens } from "../../../src/modules/workspaces";
import { CoreStore } from "../../../src/store/CoreStore";
import { TestCore, type TestCoreServices } from "../../../src/testing";
import { withoutStackTrace } from "../../helpers";

const TEST_NOW = DateTime.toEpochMillis(DateTime.makeUnsafe("2026-11-23T09:00:00.000Z"));

const OWNER = UserId.make("01900000-0000-7000-8000-000000000101");
const ADMIN = UserId.make("01900000-0000-7000-8000-000000000102");
const MEMBER = UserId.make("01900000-0000-7000-8000-000000000103");
const ACCOUNTANT = UserId.make("01900000-0000-7000-8000-000000000104");

const USERS = [
  { userId: OWNER, name: "Olga", email: "olga@example.cz" },
  { userId: ADMIN, name: "Adam", email: "adam@example.cz" },
  { userId: MEMBER, name: "Marie", email: "marie@example.cz" },
  { userId: ACCOUNTANT, name: "Alena", email: "alena@example.cz" },
];

const accountOf = (userId: UserId, email: string) =>
  Caller.account({ userId, email, locale: "cs", channel: "web" });

const runWorld = <A, E>(effect: Effect.Effect<A, E, TestCoreServices>) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(TEST_NOW);
    return yield* effect;
  }).pipe(
    Effect.provide(Layer.merge(TestCore({ users: USERS }), TestClock.layer())),
    Effect.runPromise,
  );

const setupWorkspace = Effect.gen(function* () {
  const ws = yield* Workspaces;
  const capture = yield* CaptureInvitationDelivery;
  const tokens = yield* InvitationTokens;
  const owner = yield* ws.create(accountOf(OWNER, "olga@example.cz"), { name: "Alfa s.r.o." });
  const join = Effect.fnUntraced(function* (
    userId: UserId,
    email: string,
    role: "admin" | "member" | "accountant",
  ) {
    yield* ws.invite(owner, email, role);
    const latest = (yield* Ref.get(capture.sent)).at(-1);
    if (latest === undefined) return yield* Effect.die(new Error("Missing invite"));
    const token = yield* tokens.token(latest.invitationId, latest.epoch);
    return yield* ws.acceptInvitation(accountOf(userId, email), InvitationToken.make(token));
  });
  const admin = yield* join(ADMIN, "adam@example.cz", "admin");
  const member = yield* join(MEMBER, "marie@example.cz", "member");
  const accountant = yield* join(ACCOUNTANT, "alena@example.cz", "accountant");
  return { owner, admin, member, accountant };
});

describe("Core Credentials module", () => {
  test("creates, lists, audits, and revokes workspace API keys", async () => {
    const res = await runWorld(
      Effect.gen(function* () {
        const { owner } = yield* setupWorkspace;
        const creds = yield* Credentials;
        const store = yield* CoreStore;
        const created = yield* creds.createApiKey(owner, {
          name: "  CI Key  ",
          access: "read_write",
          scopes: roleScopeCeiling("owner"),
          expiresAt: null,
        });
        const listed = yield* creds.listApiKeys(owner);
        const revoked = yield* creds.revokeApiKey(owner, created.key.id);
        const after = yield* creds.listApiKeys(owner);
        const history = yield* store.audit.history(owner.workspaceId, {
          entity: "ApiKey",
          id: created.key.id,
        });
        return { created, listed, revoked, after, history };
      }),
    );

    expect(res.created.key.name).toBe("CI Key");
    expect(res.created.key.creatorName).toBe("Olga");
    expect(res.listed).toHaveLength(1);
    expect(res.revoked).toEqual({ access: "read_write" });
    expect(res.after).toHaveLength(0);
    expect(EffectArray.map(res.history, (h) => h.action)).toEqual([
      "apiKey.create",
      "apiKey.revoke",
    ]);
  });

  test("revokeCurrentApiKey allows self-revoke for an API key caller and rejects session callers", async () => {
    const res = await runWorld(
      Effect.gen(function* () {
        const { owner, member } = yield* setupWorkspace;
        const creds = yield* Credentials;
        const created = yield* creds.createApiKey(owner, {
          name: "CLI Key",
          access: "custom",
          scopes: ["documents:read"],
          expiresAt: null,
        });
        const sessionExit = yield* Effect.exit(creds.revokeCurrentApiKey(owner));
        const apiKeyCaller = {
          ...member,
          scopes: ["documents:read"] as const,
          channel: "api" as const,
          client: { kind: "api_key" as const, id: created.key.id, name: created.key.name },
        };
        const selfRevoked = yield* creds.revokeCurrentApiKey(apiKeyCaller);
        const secondExit = yield* Effect.exit(creds.revokeCurrentApiKey(apiKeyCaller));
        const remaining = yield* creds.listApiKeys(owner);
        return { sessionExit, selfRevoked, secondExit, remaining, keyId: created.key.id };
      }),
    );

    expect(Exit.isFailure(res.sessionExit)).toBe(true);
    expect(res.selfRevoked).toEqual({ keyId: res.keyId, access: "custom" });
    expect(res.secondExit.pipe(withoutStackTrace)).toEqual(
      Exit.fail(NotFound.make({ entity: "ApiKey", id: res.keyId })),
    );
    expect(res.remaining).toHaveLength(0);
  });

  test("roleScopeCeiling enforces 17-scope cap for member and read-only cap for accountant on MCP grants", async () => {
    const res = await runWorld(
      Effect.gen(function* () {
        const { member, accountant } = yield* setupWorkspace;
        const creds = yield* Credentials;

        const memberAllowed = yield* creds.upsertMcpGrant(member, {
          id: "grant-member-ok",
          clientId: "claude",
          access: "custom",
          scopes: roleScopeCeiling("member"),
          wireScopes: ["kvitbit:documents:write"],
        });
        const memberWorkspaceWrite = yield* Effect.exit(
          creds.upsertMcpGrant(member, {
            id: "grant-member-bad-ws",
            clientId: "claude",
            access: "custom",
            scopes: ["workspace:write"],
            wireScopes: ["kvitbit:workspace:write"],
          }),
        );
        const memberMembersWrite = yield* Effect.exit(
          creds.upsertMcpGrant(member, {
            id: "grant-member-bad-mem",
            clientId: "claude",
            access: "custom",
            scopes: ["members:write"],
            wireScopes: ["kvitbit:members:write"],
          }),
        );
        const memberReportsWrite = yield* Effect.exit(
          creds.upsertMcpGrant(member, {
            id: "grant-member-bad-rep",
            clientId: "claude",
            access: "custom",
            scopes: ["reports:write"],
            wireScopes: ["kvitbit:reports:write"],
          }),
        );
        const accountantWrite = yield* Effect.exit(
          creds.upsertMcpGrant(accountant, {
            id: "grant-acc-bad",
            clientId: "claude",
            access: "custom",
            scopes: ["documents:write"],
            wireScopes: ["kvitbit:documents:write"],
          }),
        );
        const accountantRead = yield* creds.upsertMcpGrant(accountant, {
          id: "grant-acc-ok",
          clientId: "claude",
          access: "read",
          scopes: roleScopeCeiling("accountant"),
          wireScopes: ["kvitbit:read"],
        });
        return {
          memberAllowed,
          memberWorkspaceWrite,
          memberMembersWrite,
          memberReportsWrite,
          accountantWrite,
          accountantRead,
        };
      }),
    );

    expect(res.memberAllowed.scopes).toHaveLength(17);
    expect(res.memberWorkspaceWrite.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Forbidden.make({ action: "grant.create" })),
    );
    expect(res.memberMembersWrite.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Forbidden.make({ action: "grant.create" })),
    );
    expect(res.memberReportsWrite.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Forbidden.make({ action: "grant.create" })),
    );
    expect(res.accountantWrite.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Forbidden.make({ action: "grant.create" })),
    );
    expect(res.accountantRead.scopes).toHaveLength(10);
  });

  test("stale demoted admin cannot create API keys and member removal revokes credentials transactionally", async () => {
    const res = await runWorld(
      Effect.gen(function* () {
        const { owner, admin } = yield* setupWorkspace;
        const ws = yield* Workspaces;
        const creds = yield* Credentials;

        const adminKey = yield* creds.createApiKey(admin, {
          name: "Admin Key",
          access: "read",
          scopes: roleScopeCeiling("accountant"),
          expiresAt: null,
        });
        yield* creds.upsertMcpGrant(admin, {
          id: "grant-admin",
          clientId: "claude",
          access: "read",
          scopes: roleScopeCeiling("accountant"),
          wireScopes: ["kvitbit:read"],
        });

        // Demote admin -> stale `admin` caller must fail transactional authorizeWorkspaceWrite.
        yield* ws.setRole(owner, ADMIN, "member");
        const staleCreate = yield* Effect.exit(
          creds.createApiKey(admin, {
            name: "Should Fail",
            access: "read",
            scopes: roleScopeCeiling("accountant"),
            expiresAt: null,
          }),
        );

        // Remove member -> MemberCredentialsRevoker revokes their API key & MCP grant atomically.
        yield* ws.setRole(owner, ADMIN, null);
        const remainingKeys = yield* creds.listApiKeys(owner);
        const remainingGrants = yield* creds.listConnectedApps(owner);

        return { adminKey, staleCreate, remainingKeys, remainingGrants };
      }),
    );

    expect(res.staleCreate.pipe(withoutStackTrace)).toEqual(
      Exit.fail(Forbidden.make({ action: "apiKey.manage" })),
    );
    expect(res.remainingKeys).toHaveLength(0);
    expect(res.remainingGrants).toHaveLength(0);
  });
});
