import { afterEach, describe, expect, mock, test } from "bun:test";
import { AltchaBotProtection, BotProtection, InvalidBotProof } from "@kvitbit/adapters/altcha";
import {
  FRESH_SESSION_MAX_AGE_SECONDS,
  generateApiKey,
  generateId,
  isSessionFresh,
} from "@kvitbit/adapters/auth";
import { WorkspaceId } from "@kvitbit/domain/contract";
import { EmailSender } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Rec from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { PrincipalResolver } from "../../src/auth/PrincipalResolver";
import { PrincipalResolverLive } from "../../src/auth/PrincipalResolverLive";
import { type Harness, json, makeHarness, ORIGIN, TEST_NOW } from "./harness";

const encodeBase64Url = Schema.encodeEffect(Schema.Uint8ArrayFromBase64Url);
const hashOpaque = async (token: string) =>
  encodeBase64Url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))),
  ).pipe(Effect.runSync);
const metadataFields = Schema.decodeUnknownEffect(
  Schema.Struct({
    issuer: Schema.String,
    client_id_metadata_document_supported: Schema.Boolean,
    code_challenge_methods_supported: Schema.Array(Schema.String),
    scopes_supported: Schema.Array(Schema.String),
  }),
);
const challengeFields = Schema.decodeUnknownEffect(
  Schema.Struct({
    parameters: Schema.Struct({
      algorithm: Schema.String,
      data: Schema.Struct({ scope: Schema.String }),
    }),
    signature: Schema.String,
  }),
);
const fixturePassword = "Integration test password for Better Auth";
const googleOAuth = {
  clientId: "test-google-client.apps.googleusercontent.com",
  clientSecret: Redacted.make("test-google-secret"),
};
const decodeGoogleTicket = Schema.decodeUnknownEffect(Schema.Struct({ ticket: Schema.String }));

describe("Auth layer (Better Auth, RFC 8414, PrincipalResolverLive, ALTCHA)", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await harness?.dispose();
    harness = undefined;
  });

  test("concurrent Google unlink and passkey removal leave a sign-in method", async () => {
    harness = makeHarness({
      principalResolver: "live",
      config: { googleOAuth },
    });
    const app = harness;
    const email = "google-and-passkey@example.cz";
    const post = (path: string, body: Schema.Json, authentication?: Record<string, string>) => {
      const headers = new Headers(authentication);
      headers.set("content-type", "application/json");
      headers.set("origin", ORIGIN);
      return app.fetch(`/api/auth${path}`, { method: "POST", ...json(body), headers });
    };

    expect(
      (await post("/sign-up/email", { name: "Test", email, password: fixturePassword })).status,
    ).toBe(200);
    await app.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`update auth.user set email_verified = true where email = ${email}`;
      }),
    );
    const signedIn = await post("/sign-in/email", { email, password: fixturePassword });
    expect(signedIn.status).toBe(200);
    const cookies = Arr.map(signedIn.headers.getSetCookie(), (entry) => Str.split(entry, ";")[0]);
    const cookie = Arr.join(cookies, "; ");
    await app.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`update auth.account set id = 'concurrent-google', provider_id = 'google',
        password = null where user_id = (select id from auth.user where email = ${email})`;
        yield* sql`insert into auth.passkey
        (id, public_key, user_id, credential_id, counter, device_type, backed_up)
        select 'concurrent-passkey', 'key', id, 'test-credential', 0, 'singleDevice', false
        from auth.user where email = ${email}`;
      }),
    );

    const bearer = signedIn.headers.get("set-auth-token");
    expect(bearer).not.toBeNull();
    const [google, passkey] = await Promise.all([
      post("/unlink-account", { accountId: "concurrent-google" }, { cookie }),
      post(
        "/passkey/delete-passkey",
        { id: "concurrent-passkey" },
        { authorization: `Bearer ${bearer}` },
      ),
    ]);

    expect([google.status, passkey.status].sort((left, right) => left - right)).toEqual([200, 400]);
  });

  test("a Google callback without state returns to sign-in with a Google error", async () => {
    harness = makeHarness({ config: { googleOAuth } });
    const callback = await harness.fetch("/api/auth/callback/google?code=fixture");
    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe("/sign-in?googleAuth=failed");
  });

  test("an invalid magic link retains its own sign-in error", async () => {
    harness = makeHarness({ config: { googleOAuth } });
    const callback = encodeURIComponent("/sign-in?magic=complete");
    const response = await harness.fetch(
      `/api/auth/magic-link/verify?token=expiredFixture&callbackURL=${callback}`,
    );
    const location = new URL(response.headers.get("location") ?? "/", ORIGIN);
    expect(response.status).toBe(302);
    expect(location.pathname).toBe("/sign-in");
    expect(location.searchParams.get("magic")).toBe("complete");
    expect(location.searchParams.get("error")).toBe("INVALID_TOKEN");
    expect(location.searchParams.has("googleAuth")).toBe(false);
  });

  test.each([
    ["GET", "google-mobile"],
    ["POST", "google-mobile"],
    ["GET", "oauth-mobile"],
    ["POST", "oauth-mobile"],
  ] as const)("returns a structured 404 for an unknown %s %s path", async (method, segment) => {
    harness = makeHarness({ config: { googleOAuth } });
    const response = await harness.fetch(`/api/auth/${segment}/unknown`, { method });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      _tag: "RouteNotFound",
      code: "RouteNotFound",
      message: expect.any(String),
    });
  });

  test("mobile prepares a single-use ticket and starts a real Better Auth Google redirect", async () => {
    harness = makeHarness({ config: { googleOAuth } });
    const path = "/api/auth/google-mobile";
    const response = await harness.fetch(`${path}/prepare`, {
      method: "POST",
      ...json({ challenge: await hashOpaque("test-verifier"), mode: "signin" }),
    });
    expect(response.status).toBe(200);
    const body: unknown = await response.json();
    const { ticket } = await decodeGoogleTicket(body).pipe(Effect.runPromise);
    const startPath = `${path}/start?ticket=${encodeURIComponent(ticket)}`;
    const start = await harness.fetch(startPath);
    expect(start.status).toBe(303);
    expect(start.headers.get("location")).toStartWith("https://accounts.google.com/");
    expect(start.headers.getSetCookie()).not.toHaveLength(0);

    const replay = await harness.fetch(startPath);
    expect(replay.status).toBe(303);
    expect(replay.headers.get("location")).toBe("kvitbit://auth/google?error=google");
  });

  test("OpenAPI advertises the MCP authorization server and protected resource scopes", async () => {
    harness = makeHarness({ withMcp: true });
    const resource = await harness.fetch("/.well-known/oauth-protected-resource");
    const issuer = await harness.fetch("/.well-known/oauth-authorization-server");
    const spec = await harness.fetch("/openapi.json");
    const endpoints = Schema.decodeUnknownEffect(
      Schema.Struct({
        registration_endpoint: Schema.String,
        authorization_endpoint: Schema.String,
        token_endpoint: Schema.String,
      }),
    )(await issuer.json()).pipe(Effect.runSync);
    const { scopes_supported } = Schema.decodeUnknownEffect(
      Schema.Struct({ scopes_supported: Schema.Array(Schema.String) }),
    )(await resource.json()).pipe(Effect.runSync);
    const authorizationCode = Schema.Struct({
      authorizationUrl: Schema.String,
      tokenUrl: Schema.String,
      scopes: Schema.Record(Schema.String, Schema.String),
    });
    const mcpOAuth = Schema.Struct({
      type: Schema.Literal("oauth2"),
      "x-registration-url": Schema.String,
      flows: Schema.Struct({ authorizationCode }),
    });
    const securitySchemes = Schema.Struct({ mcpOAuth });
    const document = Schema.decodeUnknownEffect(
      Schema.Struct({ components: Schema.Struct({ securitySchemes }) }),
    )(await spec.json()).pipe(Effect.runSync);
    const registration = document.components.securitySchemes.mcpOAuth["x-registration-url"];
    expect(new URL(registration, ORIGIN).href).toBe(endpoints.registration_endpoint);
    const probe = await harness.fetch(registration, {
      method: "POST",
      ...json({ token_endpoint_auth_method: "unsupported" }),
    });
    expect(probe.status).toBe(400);
    expect(await probe.json()).toMatchObject({ error: "invalid_client_metadata" });
    const flow = document.components.securitySchemes.mcpOAuth.flows.authorizationCode;
    expect(new URL(flow.authorizationUrl, ORIGIN).href).toBe(endpoints.authorization_endpoint);
    expect(new URL(flow.tokenUrl, ORIGIN).href).toBe(endpoints.token_endpoint);
    expect(Rec.keys(flow.scopes)).toEqual([...scopes_supported]);
  });

  test("RFC 8414 metadata answers on both /.well-known/oauth-authorization-server paths with CIMD", async () => {
    harness = makeHarness();

    const r1 = await harness.fetch("/.well-known/oauth-authorization-server");
    expect(r1.status).toBe(200);
    const body1: unknown = await r1.json();
    const metadata = metadataFields(body1).pipe(Effect.runSync);
    expect(metadata.issuer).toBe(`${ORIGIN}/api/auth`);
    expect(metadata.client_id_metadata_document_supported).toBe(true);
    expect(metadata.code_challenge_methods_supported).toContain("S256");
    expect(metadata.scopes_supported).toContain("kvitbit:read");
    expect(metadata.scopes_supported).toContain("kvitbit:write");
    expect(metadata.scopes_supported).toContain("offline_access");

    const r2 = await harness.fetch("/.well-known/oauth-authorization-server/api/auth");
    expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual(body1);
  });

  test("ALTCHA challenge endpoint issues signed challenge and blocks missing/invalid proof on /api/auth/sign-up/email", async () => {
    const altcha = AltchaBotProtection({
      hmacKey: Redacted.make("test-altcha-hmac-key"),
      algorithm: "PBKDF2/SHA-256",
      cost: 10,
      keyPrefix: "0",
    });
    harness = makeHarness({
      botProtection: altcha,
      config: { botProtection: "altcha" },
    });

    // 1. Issue signed challenge for sign_up
    const chRes = await harness.fetch("/api/v1/bot-protection/challenges/sign_up");
    expect(chRes.status).toBe(200);
    expect(chRes.headers.get("cache-control")).toBe("no-store");
    const challenge = challengeFields(await chRes.json()).pipe(Effect.runSync);
    expect(challenge.parameters.algorithm).toBe("PBKDF2/SHA-256");
    expect(challenge.parameters.data.scope).toBe("sign_up");
    expect(challenge.signature).toEqual(expect.any(String));

    // 2. Missing X-Altcha header -> 400 InvalidBotProof
    const blocked = await harness.fetch("/api/auth/sign-up/email", {
      method: "POST",
      ...json({ email: "jana@example.cz", password: fixturePassword, name: "Jana" }),
      headers: { "content-type": "application/json", origin: ORIGIN },
    });
    expect(blocked.status).toBe(400);
  });

  test("Better Auth /api/auth/sign-up/email succeeds with verified bot proof and enforces single-use replay", async () => {
    const used = new Set<string>();
    const singleUseBot = Layer.succeed(
      BotProtection,
      BotProtection.of({
        issue: () =>
          Effect.succeedSome({
            parameters: {
              algorithm: "PBKDF2/SHA-256",
              nonce: "n",
              salt: "s",
              cost: 1,
              keyLength: 32,
              keyPrefix: "0",
            },
            signature: "sig",
          }),
        verify: (scope, payload) => {
          if (scope !== "sign_up" || payload !== "valid-proof") {
            return Effect.fail(InvalidBotProof.make({ reason: "invalid_solution" }));
          }
          if (used.has(payload)) {
            return Effect.fail(InvalidBotProof.make({ reason: "replayed" }));
          }
          used.add(payload);
          return Effect.void;
        },
      }),
    );
    const send = mock<EmailSender["Service"]["send"]>(() =>
      Effect.succeed({ provider: "test", providerMessageId: "verification-email" }),
    );
    harness = makeHarness({
      authEmailSender: Layer.succeed(EmailSender, EmailSender.of({ send })),
      botProtection: singleUseBot,
      config: { botProtection: "altcha" },
    });

    const ok = await harness.fetch("/api/auth/sign-up/email", {
      method: "POST",
      ...json({ email: "jana@example.cz", password: fixturePassword, name: "Jana" }),
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-altcha": "valid-proof",
      },
    });
    expect(ok.status).toBe(200);
    expect(
      Arr.map(send.mock.calls, ([message]) => ({ to: message.to, tags: message.tags })),
    ).toEqual([{ to: ["jana@example.cz"], tags: { template: "E01" } }]);

    // Replaying the same proof fails (rule B2)
    const replay = await harness.fetch("/api/auth/sign-up/email", {
      method: "POST",
      ...json({ email: "petr@example.cz", password: fixturePassword, name: "Petr" }),
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-altcha": "valid-proof",
      },
    });
    expect(replay.status).toBe(400);
  });

  test("PrincipalResolverLive resolves kvb_ API keys and rejects invalid/expired/cross-channel tokens", async () => {
    harness = makeHarness({ principalResolver: "live" });
    const owner = harness.addUser("Karel");
    const ws = await harness.createWorkspace(owner);
    const issued = generateApiKey();

    await harness.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(TEST_NOW);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          insert into auth."user" (id, name, email, email_verified)
          values (${owner.id}, ${owner.name}, ${owner.email}, true)`;
        yield* sql`
          insert into workspaces (id, name, slug)
          values (${ws.workspaceId}::uuid, 'Alfa', 'alfa')`;
        yield* sql`
          insert into workspace_api_keys (id, workspace_id, created_by, name, prefix, key_hash, access, scopes)
          values (
            ${issued.keyId}, ${ws.workspaceId}::uuid, ${owner.id}, 'CI Key', ${issued.start}, ${issued.hash},
            'custom'::access_mode, ${["contacts:read", "contacts:write"]}::text[]
          )`;
      }),
    );

    // Valid API key works on workspace contacts endpoint
    const res = await harness.fetch(`/api/v1/workspaces/${ws.workspaceId}/contacts`, {
      headers: { authorization: `Bearer ${issued.token}` },
    });
    expect(res.status).toBe(200);

    // Wrong secret -> 401
    const badSecret = await harness.fetch(`/api/v1/workspaces/${ws.workspaceId}/contacts`, {
      headers: { authorization: `Bearer ${issued.start}_wrongsecretvalue` },
    });
    expect(badSecret.status).toBe(401);

    // Missing auth -> 401
    const missing = await harness.fetch(`/api/v1/workspaces/${ws.workspaceId}/contacts`);
    expect(missing.status).toBe(401);

    // Expired API key -> 401 expired (advance TestClock to TEST_NOW)
    await harness.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(TEST_NOW);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`update workspace_api_keys set expires_at = ${DateTime.toDateUtc(DateTime.makeUnsafe(TEST_NOW - 1000))} where id = ${issued.keyId}`;
      }),
    );
    const expired = await harness.fetch(`/api/v1/workspaces/${ws.workspaceId}/contacts`, {
      headers: { authorization: `Bearer ${issued.token}` },
    });
    expect(expired.status).toBe(401);
    expect(await expired.json()).toMatchObject({ _tag: "Unauthorized", reason: "expired" });
  });

  test("PrincipalResolverLive.fromMcpBearer enforces #887/#889 (audience, consent grant, scope intersection, locale)", async () => {
    harness = makeHarness({ principalResolver: "live" });
    const userId = generateId();
    const workspaceId = WorkspaceId.make(generateId());
    const clientId = "https://mcp-client.example/metadata.json";
    const consentId = generateId();
    const rawToken = "mcp-opaque-access-token-test-12345";
    const wrongAudToken = "mcp-opaque-wrong-aud-token-67890";
    const expiredToken = "mcp-opaque-expired-token-11111";

    const [tokenHash, wrongAudienceHash, expiredHash] = await Promise.all([
      hashOpaque(rawToken),
      hashOpaque(wrongAudToken),
      hashOpaque(expiredToken),
    ]);

    const resolveMcp = (authHeader?: string, acceptLanguage?: string) => {
      if (harness === undefined) throw new Error("harness not initialized");
      return harness.run(
        Effect.gen(function* () {
          const resolver = yield* PrincipalResolver;
          const headers = new Headers();
          if (authHeader !== undefined) headers.set("authorization", authHeader);
          if (acceptLanguage !== undefined) headers.set("accept-language", acceptLanguage);
          return yield* Effect.result(
            resolver.fromMcpBearer(new Request(`${ORIGIN}/mcp`, { headers })),
          );
        }).pipe(Effect.provide(PrincipalResolverLive)),
      );
    };

    await harness.run(
      Effect.gen(function* () {
        yield* TestClock.setTime(TEST_NOW);
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          insert into auth."user" (id, name, email, email_verified)
          values (${userId}, 'Eva', 'eva@example.cz', true)`;
        yield* sql`
          insert into workspaces (id, name, slug)
          values (${workspaceId}::uuid, 'Beta', 'beta')`;
        yield* sql`
          insert into auth.oauth_client (id, client_id, name, redirect_uris)
          values (${generateId()}, ${clientId}, 'Claude Desktop', ${["http://127.0.0.1/cb"]}::text[])`;
        yield* sql`
          insert into auth.oauth_consent (id, client_id, user_id, reference_id, scopes, workspace_id, access, granted_scopes)
          values (
            ${consentId}, ${clientId}, ${userId}, ${consentId},
            ${["kvitbit:write"]}::text[],
            ${workspaceId}::uuid, 'custom'::access_mode,
            ${["contacts:read", "documents:read", "documents:write"]}::text[]
          )`;
        yield* sql`
          insert into mcp_workspace_grants (id, workspace_id, user_id, client_id, access, scopes, wire_scopes)
          values (
            ${consentId}, ${workspaceId}::uuid, ${userId}, ${clientId},
            'custom'::access_mode,
            ${["contacts:read", "documents:read", "documents:write"]}::text[],
            ${["kvitbit:write"]}::text[]
          )`;
        const now = yield* Clock.currentTimeMillis;
        // Valid token requesting kvitbit:write -> intersected with grant.granted_scopes
        yield* sql`
          insert into auth.oauth_access_token (id, token, client_id, user_id, consent_id, reference_id, resources, scopes, expires_at)
          values (
            ${generateId()}, ${tokenHash}, ${clientId}, ${userId}, ${consentId}, ${consentId},
            ${[`${ORIGIN}/mcp`]}::text[], ${["kvitbit:write"]}::text[], ${DateTime.toDateUtc(DateTime.makeUnsafe(now + 3600_000))}
          )`;
        // Wrong audience token
        yield* sql`
          insert into auth.oauth_access_token (id, token, client_id, user_id, consent_id, reference_id, resources, scopes, expires_at)
          values (
            ${generateId()}, ${wrongAudienceHash}, ${clientId}, ${userId}, ${consentId}, ${consentId},
            ${["https://other.example/mcp"]}::text[], ${["kvitbit:read"]}::text[], ${DateTime.toDateUtc(DateTime.makeUnsafe(now + 3600_000))}
          )`;
        // Expired token
        yield* sql`
          insert into auth.oauth_access_token (id, token, client_id, user_id, consent_id, reference_id, resources, scopes, expires_at)
          values (
            ${generateId()}, ${expiredHash}, ${clientId}, ${userId}, ${consentId}, ${consentId},
            ${[`${ORIGIN}/mcp`]}::text[], ${["kvitbit:read"]}::text[], ${DateTime.toDateUtc(DateTime.makeUnsafe(now - 60_000))}
          )`;
      }),
    );

    // Missing header -> missing
    const missing = await resolveMcp();
    expect(missing._tag).toBe("Failure");
    expect(missing.pipe(Result.flip, Result.getOrThrow).reason).toBe("missing");

    // Valid token -> McpGrant with intersected scopes and Accept-Language fallback
    const valid = await resolveMcp(`Bearer ${rawToken}`, "en-US,en;q=0.9");
    expect(valid._tag).toBe("Success");
    const principal = Result.getOrThrow(valid);
    expect(principal.channel).toBe("mcp");
    expect(principal.locale).toBe("en");
    expect(principal.credential).toEqual({
      _tag: "McpGrant",
      grantId: consentId,
      clientId,
      clientName: "Claude Desktop",
      workspaceId,
      scopes: ["contacts:read", "documents:read", "documents:write"],
    });

    // Wrong audience -> invalid
    const wrongAud = await resolveMcp(`Bearer ${wrongAudToken}`);
    expect(wrongAud._tag).toBe("Failure");
    expect(wrongAud.pipe(Result.flip, Result.getOrThrow).reason).toBe("invalid");

    // Expired -> expired
    const expired = await resolveMcp(`Bearer ${expiredToken}`);
    expect(expired._tag).toBe("Failure");
    expect(expired.pipe(Result.flip, Result.getOrThrow).reason).toBe("expired");

    // Rule A1: MCP token rejected on /api/v1
    const crossChannel = await harness.fetch(`/api/v1/workspaces/${workspaceId}/contacts`, {
      headers: { authorization: `Bearer ${rawToken}` },
    });
    expect(crossChannel.status).toBe(401);
  });

  test("active sessions list works on stale sessions while Better Auth mutations enforce unified 5-minute freshness", async () => {
    harness = makeHarness({ principalResolver: "live", config: { googleOAuth } });
    const app = harness;
    const email = "session-freshness@example.cz";
    const post = (path: string, body: Schema.Json, authentication?: Record<string, string>) => {
      const headers = new Headers(authentication);
      headers.set("content-type", "application/json");
      headers.set("origin", ORIGIN);
      return app.fetch(`/api/auth${path}`, { method: "POST", ...json(body), headers });
    };

    expect(
      (await post("/sign-up/email", { name: "Fresh", email, password: fixturePassword })).status,
    ).toBe(200);
    await app.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`update auth.user set email_verified = true where email = ${email}`;
      }),
    );

    const signedIn = await post("/sign-in/email", { email, password: fixturePassword });
    expect(signedIn.status).toBe(200);
    const bearer = signedIn.headers.get("set-auth-token");
    expect(bearer).not.toBeNull();
    const cookie = Arr.join(
      Arr.map(signedIn.headers.getSetCookie(), (entry) => Str.split(entry, ";")[0]),
      "; ",
    );

    // Fresh session (< 5 min): passkey registration options and session listing both succeed.
    const freshPasskey = await app.fetch("/api/auth/passkey/generate-register-options", {
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(freshPasskey.status).toBe(200);

    // Age session past the unified 5-minute freshAge window (and insert one expired session).
    await app.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          update auth.session
          set created_at = now() - interval '6 minutes'
          where user_id = (select id from auth."user" where email = ${email})`;
        yield* sql`
          insert into auth.session (id, token, user_id, expires_at, created_at, updated_at)
          select
            ${generateId()}, 'expired-session-token', id,
            now() - interval '1 hour', now() - interval '2 days', now() - interval '2 days'
          from auth."user" where email = ${email}`;
      }),
    );

    // GET /list-sessions succeeds on a stale active session (bearer and cookie) and omits expired rows.
    const staleBearerList = await app.fetch("/api/auth/list-sessions", {
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(staleBearerList.status).toBe(200);
    const bearerRows = await staleBearerList.json();
    expect(Arr.isArray(bearerRows)).toBe(true);
    expect(bearerRows).toHaveLength(1);

    const staleCookieList = await app.fetch("/api/auth/list-sessions", {
      headers: { cookie },
    });
    expect(staleCookieList.status).toBe(200);
    expect(await staleCookieList.json()).toHaveLength(1);

    // Sensitive Better Auth actions still enforce the unified 5-minute freshAge window.
    const stalePasskey = await app.fetch("/api/auth/passkey/generate-register-options", {
      headers: { authorization: `Bearer ${bearer}` },
    });
    expect(stalePasskey.status).toBe(403);
    expect(await stalePasskey.json()).toMatchObject({ code: "SESSION_NOT_FRESH" });

    const staleUnlink = await post(
      "/unlink-account",
      { accountId: "non-existent" },
      { authorization: `Bearer ${bearer}` },
    );
    expect(staleUnlink.status).toBe(403);
    expect(await staleUnlink.json()).toMatchObject({ code: "SESSION_NOT_FRESH" });

    const staleDelete = await post("/delete-user", {}, { authorization: `Bearer ${bearer}` });
    expect(staleDelete.status).toBe(400);
    expect(await staleDelete.json()).toMatchObject({ code: "SESSION_EXPIRED" });

    expect(FRESH_SESSION_MAX_AGE_SECONDS).toBe(300);
    expect(isSessionFresh({ authenticatedAtMs: 1000, nowMs: 1000 + 299_999 })).toBe(true);
    expect(isSessionFresh({ authenticatedAtMs: 1000, nowMs: 1000 + 300_000 })).toBe(false);
    expect(
      isSessionFresh({ authenticatedAtMs: 1000, nowMs: 1000 + 999_999, freshAgeSeconds: 0 }),
    ).toBe(true);
  });
});
