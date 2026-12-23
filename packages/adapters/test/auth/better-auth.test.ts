import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { OAUTH_SCOPES_SUPPORTED } from "@kvitbit/api-contract";
import { solveChallenge } from "altcha-lib";
import { deriveKey } from "altcha-lib/algorithms/pbkdf2";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { drizzle } from "drizzle-orm/pglite";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { type BotProtection, type BotScope, makeAltchaBotProtection } from "../../src/altcha";
import {
  AUTH_CLIENT_IP_HEADER,
  type AuthConfig,
  authOptions,
  CLIENT_METADATA_GUARD_MAX_BYTES,
  type EmailRateLimiter,
  FRESH_SESSION_MAX_AGE_SECONDS,
  guardClientMetadataFetch,
  makeAuth,
  makeEmailRateLimiter,
  OAUTH_CONSENT_DISABLED_PATHS,
} from "../../src/auth";
import { layerFromPglite, makeMigratedPglite } from "../../src/testing";

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PKCE_CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const TEST_AUTH_SECRET = "test-better-auth-secret-0123456789abcdef";
const encodeJsonEffect = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJson = <A>(value: A) => encodeJsonEffect(value).pipe(Effect.runSync);
const decodeClient = Schema.decodeUnknownOption(Schema.Struct({ client_id: Schema.String }));
const neverSettles = Promise.withResolvers<void>().promise;
const BASE = "http://localhost:3000";
const MCP = `${BASE}/mcp`;
const REDIRECT = "https://client.example/callback";
const CIMD_CLIENT_ID = "https://client.example/oauth-client.json";
const CIMD_JWT_CLIENT_ID = "https://jwt-client.example/oauth-client.json";
const CIMD_BIG_CLIENT_ID = "https://big-client.example/oauth-client.json";
const CIMD_SLOW_CLIENT_ID = "https://slow-client.example/oauth-client.json";
/** A stream whose cancel never finishes, like a transport with slow cleanup. */
const slowCleanup = (first?: Uint8Array, counter?: { pulled: number }) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      if (first !== undefined) controller.enqueue(first);
    },
    pull(controller) {
      if (counter === undefined) return neverSettles;
      counter.pulled += 1;
      controller.enqueue(new Uint8Array(1024).fill(32));
    },
    cancel: () => neverSettles,
  });
/** A body delivered in one chunk, without Content-Length. */
const stalledOnce = (text: string) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
const cimdDocument = (clientId: string, extra: Schema.JsonObject = {}) => ({
  client_id: clientId,
  client_name: "Metadata document client",
  redirect_uris: [REDIRECT],
  token_endpoint_auth_method: "none",
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  ...extra,
});
const cimdFetches: Array<string> = [];
const requestUrlOf = (input: string | URL | Request): string => {
  if (Schema.is(Schema.String)(input)) return input;
  return input instanceof URL ? input.href : input.url;
};

const fetchClientMetadata = (input: string | URL | Request) => {
  const url = requestUrlOf(input);
  cimdFetches.push(url);
  if (url === CIMD_CLIENT_ID) return Response.json(cimdDocument(CIMD_CLIENT_ID));
  if (url === CIMD_SLOW_CLIENT_ID) {
    // Declared too large, never delivers, and its cleanup never finishes.
    return new Response(slowCleanup(), {
      headers: { "content-type": "application/json", "content-length": String(6 * 1024) },
    });
  }
  if (url === CIMD_BIG_CLIENT_ID) {
    const doc = cimdDocument(CIMD_BIG_CLIENT_ID, { client_name: Str.repeat(6000)("x") });
    return new Response(stalledOnce(encodeJson(doc)), {
      headers: { "content-type": "application/json" },
    });
  }
  if (url === CIMD_JWT_CLIENT_ID) {
    return Response.json(
      cimdDocument(CIMD_JWT_CLIENT_ID, {
        token_endpoint_auth_method: "private_key_jwt",
        jwks: {
          keys: [
            {
              kty: "EC",
              crv: "P-256",
              x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
              y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
              use: "sig",
              alg: "ES256",
              kid: "k1",
            },
          ],
        },
      }),
    );
  }
  return new Response("not found", { status: 404 });
};

let pg: PGlite;
let botProtection: BotProtection["Service"];
let emailRateLimiter: EmailRateLimiter;
let auth: ReturnType<typeof makeAuth>;
const sent: Array<{ kind: string; to: string; url: string }> = [];

const config = (): AuthConfig => ({
  baseURL: BASE,
  secret: Redacted.make(TEST_AUTH_SECRET),
  db: drizzle({ client: pg }),
  rpID: "localhost",
  sendVerificationEmail: ({ user, url }) => {
    sent.push({ kind: "verify", to: user.email, url });
    return Promise.resolve();
  },
  sendResetPassword: ({ user, url }) => {
    sent.push({ kind: "reset", to: user.email, url });
    return Promise.resolve();
  },
  sendMagicLink: ({ email, url }) => {
    sent.push({ kind: "magic", to: email, url });
    return Promise.resolve();
  },
  sendChangeEmailConfirmation: ({ user, url }) => {
    sent.push({ kind: "change", to: user.email, url });
    return Promise.resolve();
  },
  sendSecurityNotice: ({ event, user }) => {
    sent.push({ kind: event, to: user.email, url: "" });
    return Promise.resolve();
  },
  beforeDeleteUser: () => Promise.resolve(),
  oauthLoginPage: "/sign-in",
  oauthConsentPage: "/oauth/consent",
  mcpResource: MCP,
  botProtection,
  emailRateLimiter,
  fetchClientMetadata,
  beforeHooks: [
    {
      matcher: (ctx) => ctx.path === "/sign-up/email",
      handler: createAuthMiddleware((ctx) =>
        Str.endsWith("@blocked.test")(String(ctx.body?.email))
          ? Promise.reject(new APIError("FORBIDDEN", { code: "InvitationLocked" }))
          : Promise.resolve(),
      ),
    },
  ],
});

beforeAll(async () => {
  pg = await makeMigratedPglite();
  const services = await Effect.runPromise(
    Effect.all(
      {
        bp: makeAltchaBotProtection({
          hmacKey: Redacted.make("altcha-secret-0123456789"),
          algorithm: "PBKDF2/SHA-256",
          cost: 1,
          keyPrefix: "0",
        }),
        limiter: makeEmailRateLimiter(),
      },
      { concurrency: 1 },
    ).pipe(Effect.provide(layerFromPglite(pg))),
  );
  botProtection = services.bp;
  emailRateLimiter = services.limiter;
  auth = makeAuth(config());
});
afterAll(async () => {
  await pg.close();
});

const proof = async (scope: BotScope = "sign_up") => {
  const challenge = Option.getOrThrow(await Effect.runPromise(botProtection.issue(scope)));
  const solution = await solveChallenge({ challenge, deriveKey });
  return Buffer.from(encodeJson({ challenge, solution })).toString("base64");
};

const post = (path: string, body: Schema.Json, headers: Record<string, string> = {}) =>
  auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, ...headers },
      body: encodeJson(body),
    }),
  );

const signUp = (email: string, altcha?: string) =>
  post(
    "/sign-up/email",
    { email, password: "correct horse battery staple", name: "Test" },
    altcha === undefined ? {} : { "x-altcha": altcha },
  );

describe("makeAuth configuration", () => {
  test("installs the plugins, scopes and account options the spec asks for", () => {
    const ids = Arr.map(auth.options.plugins ?? [], (plugin) => plugin.id);
    expect(ids).toEqual([
      "kvitbit-edge-guards",
      "magic-link",
      "passkey",
      "bearer",
      "oauth-provider",
      "cimd",
      "kvitbit-edge-hooks",
      "kvitbit-active-sessions",
      "kvitbit-shared-device",
    ]);
    const options = authOptions(config());
    expect(options.session.freshAge).toBe(FRESH_SESSION_MAX_AGE_SECONDS);
    expect(options.emailAndPassword.requireEmailVerification).toBe(true);
    expect(options.emailAndPassword.revokeSessionsOnPasswordReset).toBe(true);
    expect(options.advanced.cookiePrefix).toBe("kvitbit");
    expect(options.user.changeEmail.enabled).toBe(true);
    expect(options.user.deleteUser.enabled).toBe(true);
    expect(OAUTH_SCOPES_SUPPORTED).toContain("kvitbit:read");
    expect(OAUTH_SCOPES_SUPPORTED).toContain("kvitbit:documents:write");
    expect(OAUTH_SCOPES_SUPPORTED).toContain("kvitbit:notifications:read");
    expect(OAUTH_SCOPES_SUPPORTED).toContain("kvitbit:webhooks:write");
    expect(OAUTH_SCOPES_SUPPORTED).toContain("offline_access");
    expect(OAUTH_SCOPES_SUPPORTED).toHaveLength(2 + 24 + 1);
    expect(OAUTH_CONSENT_DISABLED_PATHS).toEqual([
      "/oauth2/get-consent",
      "/oauth2/get-consents",
      "/oauth2/update-consent",
      "/oauth2/delete-consent",
    ]);
    expect(options.disabledPaths).toEqual([...OAUTH_CONSENT_DISABLED_PATHS]);
  });

  test("stock api-key routes are absent and stock OAuth consent CRUD routes are disabled", async () => {
    for (const path of ["/api-key/list", ...OAUTH_CONSENT_DISABLED_PATHS]) {
      const response = await auth.handler(
        new Request(`${BASE}/api/auth${path}`, { headers: { origin: BASE } }),
      );
      expect(response.status).toBe(404);
    }
  });
});

test("Google sign-in starts only when credentials are configured", async () => {
  const request = () =>
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: encodeJson({ provider: "google", callbackURL: `${BASE}/` }),
    });
  const disabled = await auth.handler(request());
  expect(disabled.status).toBe(404);

  const enabled = makeAuth({
    ...config(),
    googleOAuth: {
      clientId: "test-google-client.apps.googleusercontent.com",
      clientSecret: Redacted.make("test-google-secret"),
    },
  });
  const response = await enabled.handler(request());
  expect(response.status).toBe(200);
  const parse = Schema.decodeUnknownEffect(Schema.Struct({ url: Schema.String }));
  const { url } = await parse(await response.json()).pipe(Effect.runPromise);
  const authorization = new URL(url);
  expect(authorization.origin).toBe("https://accounts.google.com");
  expect(authorization.searchParams.get("redirect_uri")).toBe(`${BASE}/api/auth/callback/google`);
});

describe("bot-protected endpoints", () => {
  test("sign-up without a bot proof is refused before any row is written", async () => {
    const response = await signUp("nobot@example.com");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "InvalidBotProof" });
    const users = await pg.query("select 1 from auth.user where email = 'nobot@example.com'");
    expect(users.rows).toHaveLength(0);
  });

  test("sign-up with a proof creates a UUIDv7 user and sends verification, no session", async () => {
    const response = await signUp("ok@example.com", await proof());
    expect(response.status).toBe(200);
    const users = await pg.query<{ id: string; email_verified: boolean }>(
      "select id, email_verified from auth.user where email = 'ok@example.com'",
    );
    expect(users.rows[0]?.id).toMatch(UUID_V7);
    expect(users.rows[0]?.email_verified).toBe(false);
    expect(Arr.some(sent, (m) => m.kind === "verify" && m.to === "ok@example.com")).toBe(true);
    const sessions = await pg.query("select 1 from auth.session");
    expect(sessions.rows).toHaveLength(0);
  });

  test("a replayed proof is refused", async () => {
    const payload = await proof();
    expect((await signUp("first@example.com", payload)).status).toBe(200);
    const replay = await signUp("second@example.com", payload);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ code: "InvalidBotProof" });
  });

  test("extra before hooks run after the bot proof with native semantics", async () => {
    expect((await signUp("someone@blocked.test")).status).toBe(400);
    const blocked = await signUp("someone@blocked.test", await proof());
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ code: "InvitationLocked" });
  });

  test("rejected proofs spend no email allowance; valid ones share it across routes", async () => {
    const email = "Limit@Example.com";
    const signIn = async (withProof: boolean) =>
      post(
        "/sign-in/email",
        { email, password: "whatever-password" },
        withProof ? { "x-altcha": await proof("sign_in") } : {},
      );
    // Bots without a proof cannot exhaust the address's quota.
    const unproven = await Effect.runPromise(
      Effect.forEach(Arr.range(1, 6), () => Effect.promise(() => signIn(false)), {
        concurrency: 1,
      }),
    );
    expect(Arr.map(unproven, (response) => response.status)).toEqual(Arr.replicate(400, 6));
    // Four proven sign-ins (wrong password) and one proven reset use the five allowed.
    const proven = await Effect.runPromise(
      Effect.forEach(Arr.range(1, 4), () => Effect.promise(() => signIn(true)), { concurrency: 1 }),
    );
    expect(Arr.map(proven, (response) => response.status)).toEqual(Arr.replicate(401, 4));
    const reset = await post(
      "/request-password-reset",
      { email: "limit@example.com" },
      { "x-altcha": await proof("password_reset") },
    );
    expect(reset.status).toBe(200);
    const limited = await signIn(true);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await limited.json()).toMatchObject({ _tag: "RateLimited" });
    // Another address is unaffected.
    const other = await post(
      "/sign-in/email",
      { email: "other@example.com", password: "whatever-password" },
      { "x-altcha": await proof("sign_in") },
    );
    expect(other.status).toBe(401);
  });
});

describe("security notices", () => {
  test("a committed password change sends password_changed; a refused one does not", async () => {
    const email = "pw-change@example.com";
    const password = "correct horse battery staple";
    expect((await signUp(email, await proof())).status).toBe(200);
    await pg.query("update auth.user set email_verified = true where email = $1", [email]);
    const signIn = await post(
      "/sign-in/email",
      { email, password },
      { "x-altcha": await proof("sign_in") },
    );
    expect(signIn.status).toBe(200);
    const cookie = Arr.join(
      Arr.map(signIn.headers.getSetCookie(), (c) => Str.split(";")(c)[0]),
      "; ",
    );
    const notices = () => Arr.filter(sent, (m) => m.kind === "password_changed" && m.to === email);
    const wrong = await post(
      "/change-password",
      { currentPassword: "not my password", newPassword: "another long passphrase" },
      { cookie },
    );
    expect(wrong.status).toBe(400);
    expect(notices()).toHaveLength(0);
    const changed = await post(
      "/change-password",
      { currentPassword: password, newPassword: "another long passphrase" },
      { cookie },
    );
    expect(changed.status).toBe(200);
    expect(notices()).toHaveLength(1);
  });
});

const decodeSignedInReset = Schema.decodeUnknownOption(
  Schema.Struct({ status: Schema.Literal(true), token: Schema.NonEmptyString }),
);

const waitFor = <A>(read: () => A | undefined, attempts = 50): Promise<A> => {
  const found = read();
  if (found !== undefined) return Promise.resolve(found);
  if (attempts === 0) return Promise.reject(new Error("condition not met in time"));
  return Bun.sleep(10).then(() => waitFor(read, attempts - 1));
};

const COOKIE_LIFETIME = /;\s*(max-age|expires)=/i;

describe("password reset (flow 1.6)", () => {
  const cookieOf = (response: Response) =>
    Arr.join(
      Arr.map(response.headers.getSetCookie(), (c) => Str.split(";")(c)[0]),
      "; ",
    );

  const resetToken = async (email: string) => {
    await post(
      "/request-password-reset",
      { email, redirectTo: `${BASE}/reset-password` },
      { "x-altcha": await proof("password_reset") },
    );
    // Better Auth sends the reset email in the background, after the response; waitFor fails if it never comes.
    const link = await waitFor(() =>
      Option.getOrUndefined(Arr.findLast(sent, (m) => m.kind === "reset" && m.to === email)),
    );
    return Str.split("/")(new URL(link.url).pathname).pop() ?? "";
  };

  const accountWithSession = async (email: string, verified: boolean) => {
    await signUp(email, await proof());
    if (verified) {
      await pg.query("update auth.user set email_verified = true where email = $1", [email]);
      await post(
        "/sign-in/email",
        { email, password: "correct horse battery staple" },
        { "x-altcha": await proof("sign_in") },
      );
    }
  };

  const sessionTokens = async (email: string) =>
    Arr.map(
      (
        await pg.query<{ token: string }>(
          "select s.token from auth.session s join auth.user u on u.id = s.user_id where u.email = $1",
          [email],
        )
      ).rows,
      (row) => row.token,
    );

  test("a verified user ends signed in, with every other session revoked", async () => {
    const email = "reset-verified@example.com";
    await accountWithSession(email, true);
    expect(await sessionTokens(email)).toHaveLength(1);
    const token = await resetToken(email);
    const reset = await post("/reset-password", { token, newPassword: "a fresh long passphrase" });
    expect(reset.status).toBe(200);
    const body = decodeSignedInReset(await reset.json());
    expect(Option.isSome(body)).toBe(true);
    const cookie = cookieOf(reset);
    expect(cookie).toContain("kvitbit.session_token=");
    expect(await sessionTokens(email)).toEqual([Option.getOrThrow(body).token]);
    const session = await auth.handler(
      new Request(`${BASE}/api/auth/get-session`, { headers: { cookie } }),
    );
    expect(await session.json()).toMatchObject({ user: { email } });
    expect(Arr.some(sent, (m) => m.kind === "password_changed" && m.to === email)).toBe(true);
  });

  test("a reset sent from a shared device signs in with a shared, session-only session", async () => {
    const email = "reset-shared@example.com";
    await accountWithSession(email, true);
    const token = await resetToken(email);
    const reset = await post(
      "/reset-password",
      { token, newPassword: "a fresh long passphrase" },
      { "x-kvitbit-shared-device": "1" },
    );
    expect(reset.status).toBe(200);
    const sessionCookie = Arr.findFirst(
      reset.headers.getSetCookie(),
      Str.includes("kvitbit.session_token="),
    );
    expect(Option.isSome(sessionCookie)).toBe(true);
    expect(Option.getOrElse(sessionCookie, () => "")).not.toMatch(COOKIE_LIFETIME);
    const rows = await pg.query<{ shared_device: boolean }>(
      "select s.shared_device from auth.session s join auth.user u on u.id = s.user_id where u.email = $1",
      [email],
    );
    expect(Arr.map(rows.rows, (row) => row.shared_device)).toEqual([true]);
  });

  test("an unverified user gets no session and no token", async () => {
    const email = "reset-unverified@example.com";
    await accountWithSession(email, false);
    const token = await resetToken(email);
    const reset = await post("/reset-password", { token, newPassword: "a fresh long passphrase" });
    expect(reset.status).toBe(200);
    expect(await reset.json()).toEqual({ status: true });
    expect(cookieOf(reset)).not.toContain("session_token");
    expect(await sessionTokens(email)).toHaveLength(0);
  });

  test("an invalid token signs nobody in and revokes nothing", async () => {
    const email = "reset-invalid@example.com";
    await accountWithSession(email, true);
    const before = await sessionTokens(email);
    const reset = await post("/reset-password", {
      token: "not-a-token",
      newPassword: "a fresh long passphrase",
    });
    expect(reset.status).toBe(400);
    expect(cookieOf(reset)).not.toContain("session_token");
    expect(await sessionTokens(email)).toEqual(before);
  });
});

test("unlink refuses Google as the last method and permits it with a passkey", async () => {
  const email = "google-unlink@example.com";
  const password = "correct horse battery staple";
  expect((await signUp(email, await proof())).status).toBe(200);
  await pg.query("update auth.user set email_verified = true where email = $1", [email]);
  const signIn = await post(
    "/sign-in/email",
    { email, password },
    {
      "x-altcha": await proof("sign_in"),
    },
  );
  expect(signIn.status).toBe(200);
  const cookie = Arr.join(
    Arr.map(signIn.headers.getSetCookie(), (value) => Str.split(";")(value)[0]),
    "; ",
  );
  await pg.query(
    "update auth.account set id = 'google-account', provider_id = 'google', password = null where user_id = (select id from auth.user where email = $1)",
    [email],
  );

  const unlink = () => post("/unlink-account", { accountId: "google-account" }, { cookie });
  const refused = await unlink();
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ code: "FAILED_TO_UNLINK_LAST_ACCOUNT" });
  const bearer = signIn.headers.get("set-auth-token");
  expect(bearer).not.toBeNull();
  const nativeRefused = await post(
    "/unlink-account",
    { accountId: "google-account" },
    {
      authorization: `Bearer ${bearer}`,
    },
  );
  expect(nativeRefused.status).toBe(400);
  expect(await nativeRefused.json()).toMatchObject({ code: "FAILED_TO_UNLINK_LAST_ACCOUNT" });

  await pg.query(
    `insert into auth.passkey (id, public_key, user_id, credential_id, counter, device_type, backed_up)
    select 'test-passkey', 'key', id, 'test-credential', 0, 'singleDevice', false from auth.user where email = $1`,
    [email],
  );
  expect((await unlink()).status).toBe(200);
  expect((await pg.query("select id from auth.account where id = 'google-account'")).rows).toEqual(
    [],
  );
});

const googleOAuth = {
  clientId: "test-google-client.apps.googleusercontent.com",
  clientSecret: Redacted.make("test-google-secret"),
};

const googleClaims = async (
  email: string,
  nonce: string,
  hostedDomain?: string,
  emailVerified = true,
) => {
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  const jwk = {
    ...(await crypto.subtle.exportKey("jwk", keys.publicKey)),
    alg: "RS256",
    kid: "google-test",
  };
  const b64 = (value: Schema.Json) => Buffer.from(encodeJson(value)).toString("base64url");
  const now = Math.floor((await Effect.runPromise(Clock.currentTimeMillis)) / 1000);
  const claims = {
    iss: "https://accounts.google.com",
    aud: googleOAuth.clientId,
    sub: email,
    name: "Google Test",
    email,
    email_verified: emailVerified,
    nonce,
    iat: now,
    exp: now + 300,
    ...(hostedDomain === undefined ? undefined : { hd: hostedDomain }),
  };
  const payload = `${b64({ alg: "RS256", kid: jwk.kid })}.${b64(claims)}`;
  const signed = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    keys.privateKey,
    new TextEncoder().encode(payload),
  );
  return { jwk, idToken: `${payload}.${Buffer.from(signed).toString("base64url")}` };
};

let googleTestAddress = 10;

const completeGoogleFlow = async (
  googleAuth: ReturnType<typeof makeAuth>,
  input: {
    readonly email: string;
    readonly hostedDomain?: string;
    readonly emailVerified?: boolean;
    readonly sessionCookie?: string;
    readonly invitationToken?: string;
  },
) => {
  const callbackURL = `${BASE}/done`;
  const headers = new Headers({ "content-type": "application/json", origin: BASE });
  googleTestAddress += 1;
  const ip = `192.0.2.${googleTestAddress}`;
  headers.set(AUTH_CLIENT_IP_HEADER, ip);
  if (input.sessionCookie !== undefined) headers.set("cookie", input.sessionCookie);
  const start = await googleAuth.handler(
    new Request(
      `${BASE}/api/auth${input.sessionCookie === undefined ? "/sign-in/social" : "/link-social"}`,
      {
        method: "POST",
        headers,
        body: encodeJson({
          provider: "google",
          callbackURL,
          errorCallbackURL: callbackURL,
          ...(input.invitationToken === undefined
            ? undefined
            : { additionalData: { invitationToken: input.invitationToken } }),
        }),
      },
    ),
  );
  const location = start.headers.get("location");
  if (!start.ok || location === null) {
    throw new Error(`Google OAuth start failed with HTTP ${start.status}`);
  }
  const authorization = new URL(location);
  const nonce = authorization.searchParams.get("nonce");
  const state = authorization.searchParams.get("state");
  if (state === null) throw new Error("Google OAuth redirect omitted state");

  const { jwk, idToken } = await googleClaims(
    input.email,
    nonce ?? "",
    input.hostedDomain,
    input.emailVerified,
  );
  const requestCookies = Arr.map(start.headers.getSetCookie(), (entry) => Str.split(entry, ";")[0]);
  const cookie = Arr.join(
    input.sessionCookie === undefined ? requestCookies : [...requestCookies, input.sessionCookie],
    "; ",
  );
  const fetchGoogle = (request: string | Request | URL) => {
    const url = request instanceof Request ? request.url : String(request);
    if (url === "https://oauth2.googleapis.com/token") {
      return Promise.resolve(
        Response.json({
          id_token: idToken,
          access_token: "google-test-token",
          token_type: "Bearer",
        }),
      );
    }
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      return Promise.resolve(Response.json({ keys: [jwk] }));
    }
    return Promise.reject(new Error("Unexpected request during Google callback"));
  };
  const googleFetch = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(fetchGoogle, { preconnect: globalThis.fetch.preconnect }),
  );
  const callback = new URL(`${BASE}/api/auth/callback/google`);
  callback.searchParams.set("code", "test-oauth-code");
  callback.searchParams.set("state", state);
  try {
    return await googleAuth.handler(
      new Request(callback.href, { headers: { cookie, [AUTH_CLIENT_IP_HEADER]: ip } }),
    );
  } finally {
    googleFetch.mockRestore();
  }
};

test("only authoritative Google addresses can sign up, auto-link, or use invitations", async () => {
  const googleAuth = makeAuth({
    ...config(),
    googleOAuth,
    verifyGoogleInvitation: (token, email) =>
      Promise.resolve(token === "invite" && email === "invite@gmail.com"),
  });
  const ordinary = await completeGoogleFlow(googleAuth, { email: "ordinary@gmail.com" });
  expect(ordinary.headers.get("set-auth-token")).not.toBeNull();

  const unverified = await completeGoogleFlow(googleAuth, {
    email: "unverified@gmail.com",
    emailVerified: false,
  });
  expect(unverified.headers.get("location")).toContain("error=google_email_not_verified");
  expect(unverified.headers.get("set-auth-token")).toBeNull();

  const invited = await completeGoogleFlow(googleAuth, {
    email: "invite@gmail.com",
    invitationToken: "invite",
  });
  expect(invited.headers.get("set-auth-token")).not.toBeNull();
  const wrongInvite = await completeGoogleFlow(googleAuth, {
    email: "wrong@gmail.com",
    invitationToken: "invite",
  });
  expect(wrongInvite.headers.get("location")).toContain("error=google_invitation_email_mismatch");

  const password = "correct horse battery staple";
  for (const email of ["workspace@example.com", "external@example.cz"]) {
    expect((await signUp(email, await proof())).status).toBe(200);
    await pg.query("update auth.user set email_verified = true where email = $1", [email]);
  }
  const workspace = await completeGoogleFlow(googleAuth, {
    email: "workspace@example.com",
    hostedDomain: "example.com",
  });
  expect(workspace.headers.get("set-auth-token")).not.toBeNull();

  for (const input of [
    { email: "new@example.cz" },
    { email: "external@example.cz", hostedDomain: "another.example" },
    { email: "new@example.cz", invitationToken: "invite" },
  ]) {
    const refused = await completeGoogleFlow(googleAuth, input);
    expect(refused.headers.get("location")).toContain("error=google_email_not_authoritative");
    expect(refused.headers.get("set-auth-token")).toBeNull();
  }

  const signedIn = await post(
    "/sign-in/email",
    { email: "external@example.cz", password },
    {
      "x-altcha": await proof("sign_in"),
    },
  );
  expect(signedIn.status).toBe(200);
  const cookies = Arr.map(signedIn.headers.getSetCookie(), (entry) => Str.split(entry, ";")[0]);
  const linked = await completeGoogleFlow(googleAuth, {
    email: "external@example.cz",
    sessionCookie: Arr.join(cookies, "; "),
  });
  expect(linked.headers.get("location")).toBe(`${BASE}/done`);
  const linkedSignIn = await completeGoogleFlow(googleAuth, { email: "external@example.cz" });
  expect(linkedSignIn.headers.get("set-auth-token")).not.toBeNull();
}, 15_000);

describe("OAuth 2.1 for MCP", () => {
  test("discovery advertises the specified grants, methods, PKCE and scopes", async () => {
    const response = await auth.handler(
      new Request(`${BASE}/api/auth/.well-known/oauth-authorization-server`),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_basic"],
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      scopes_supported: expect.arrayContaining([...OAUTH_SCOPES_SUPPORTED]),
    });
  });

  const register = (body: Schema.JsonObject) =>
    post("/oauth2/register", {
      client_name: "Test MCP client",
      redirect_uris: [REDIRECT],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...body,
    });

  test("a public client registers for an area scope and reaches sign-in for /mcp", async () => {
    const registered = await register({ scope: "kvitbit:documents:read offline_access" });
    expect(registered.status).toBeLessThan(300);
    const client = decodeClient(await registered.json()).pipe(Option.getOrThrow);
    expect(client.client_id.length).toBeGreaterThan(0);

    const authorize = (params: Record<string, string>) => {
      const url = new URL(`${BASE}/api/auth/oauth2/authorize`);
      for (const [k, v] of Rec.toEntries({
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: REDIRECT,
        scope: "kvitbit:documents:read",
        code_challenge: PKCE_CHALLENGE,
        code_challenge_method: "S256",
        ...params,
      })) {
        if (v !== "") url.searchParams.set(k, v);
      }
      return auth.handler(new Request(url.toString(), { redirect: "manual" }));
    };

    const ok = await authorize({ state: "s1", resource: MCP });
    expect([302, 303]).toContain(ok.status);
    expect(ok.headers.get("location")).toContain("/sign-in");

    const noState = await authorize({ state: "", resource: MCP });
    expect(noState.status).toBe(400);
    const noResource = await authorize({ state: "s2", resource: "" });
    expect(noResource.status).toBe(400);
    const otherResource = await authorize({ state: "s3", resource: `${BASE}/api/v1` });
    expect(otherResource.status).toBe(400);
  });

  test("an HTTPS client_id resolves through its metadata document and reaches sign-in", async () => {
    const url = new URL(`${BASE}/api/auth/oauth2/authorize`);
    for (const [k, v] of Rec.toEntries({
      response_type: "code",
      client_id: CIMD_CLIENT_ID,
      redirect_uri: REDIRECT,
      scope: "kvitbit:read",
      state: "cimd-state",
      resource: MCP,
      code_challenge: PKCE_CHALLENGE,
      code_challenge_method: "S256",
    })) {
      url.searchParams.set(k, v);
    }
    const response = await auth.handler(new Request(url.toString(), { redirect: "manual" }));
    expect([302, 303]).toContain(response.status);
    expect(response.headers.get("location")).toContain("/sign-in");
    expect(cimdFetches).toContain(CIMD_CLIENT_ID);
  });

  test("a metadata document asking for private_key_jwt is refused", async () => {
    const url = new URL(`${BASE}/api/auth/oauth2/authorize`);
    for (const [k, v] of Rec.toEntries({
      response_type: "code",
      client_id: CIMD_JWT_CLIENT_ID,
      redirect_uri: REDIRECT,
      scope: "kvitbit:read",
      state: "jwt-state",
      resource: MCP,
      code_challenge: PKCE_CHALLENGE,
      code_challenge_method: "S256",
    })) {
      url.searchParams.set(k, v);
    }
    const response = await auth.handler(new Request(url.toString(), { redirect: "manual" }));
    expect(cimdFetches).toContain(CIMD_JWT_CLIENT_ID);
    expect(response.headers.get("location") ?? "").not.toContain("/sign-in");
    expect(response.status).toBeGreaterThanOrEqual(400);
    const stored = await pg.query("select 1 from auth.oauth_client where client_id = $1", [
      CIMD_JWT_CLIENT_ID,
    ]);
    expect(stored.rows).toHaveLength(0);
  });

  test("the metadata guard refuses unadvertised methods on every fetch, including refresh", async () => {
    let method = "none";
    const guarded = guardClientMetadataFetch(async () =>
      Response.json(cimdDocument(CIMD_CLIENT_ID, { token_endpoint_auth_method: method })),
    );
    expect((await guarded(CIMD_CLIENT_ID)).status).toBe(200);
    // A later revalidation of the same document now asks for a confidential JWT method.
    method = "private_key_jwt";
    expect((await guarded(CIMD_CLIENT_ID)).status).toBe(400);
    method = "client_secret_basic";
    expect((await guarded(new URL(CIMD_CLIENT_ID))).status).toBe(200);
    // Other resources pass through unchanged.
    const jwks = guardClientMetadataFetch(async () => Response.json({ keys: [] }));
    expect((await jwks("https://client.example/jwks.json")).status).toBe(200);
  });

  describe("metadata guard transport", () => {
    const endless = (counter: { pulled: number }, chunk = 1024) =>
      new ReadableStream<Uint8Array>({
        pull(controller) {
          counter.pulled += 1;
          controller.enqueue(new Uint8Array(chunk).fill(32));
        },
      });
    const stalled = (first?: Uint8Array) =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          if (first !== undefined) controller.enqueue(first);
        },
      });
    const json = { "content-type": "application/json" };

    test("a metadata document declared above 5 KiB reaches the resolver unread", async () => {
      const guarded = guardClientMetadataFetch(
        async () =>
          new Response(slowCleanup(), {
            headers: { ...json, "content-length": String(6 * 1024) },
          }),
      );
      const response = await guarded(CIMD_CLIENT_ID);
      expect(response.headers.get("content-length")).toBe(String(6 * 1024));
      // Cancelling settles at once although the transport's own cleanup never finishes.
      await response.body?.cancel();
    });

    test("an abort settles even while stream cleanup is pending", async () => {
      const before = new AbortController();
      before.abort(new Error("timed out"));
      const pre = guardClientMetadataFetch(
        async () => new Response(slowCleanup(), { headers: json }),
      );
      await expect(pre(CIMD_CLIENT_ID, { signal: before.signal })).rejects.toThrow("timed out");

      const during = new AbortController();
      const mid = guardClientMetadataFetch(
        async () => new Response(slowCleanup(new TextEncoder().encode("{")), { headers: json }),
      );
      const pending = mid(CIMD_CLIENT_ID, { signal: during.signal });
      const abort = Bun.sleep(10).then(() => during.abort(new Error("timed out")));
      await expect(pending).rejects.toThrow("timed out");
      await abort;
    });

    test("an overflow settles even while stream cleanup is pending", async () => {
      const counter = { pulled: 0 };
      const guarded = guardClientMetadataFetch(
        async () => new Response(slowCleanup(undefined, counter), { headers: json }),
      );
      expect((await guarded(CIMD_CLIENT_ID)).status).toBe(413);
    });

    test("a small document passes on with its headers", async () => {
      const guarded = guardClientMetadataFetch(async () =>
        Response.json(cimdDocument(CIMD_CLIENT_ID), { headers: { "cache-control": "max-age=60" } }),
      );
      const passed = await guarded(CIMD_CLIENT_ID);
      expect(passed.status).toBe(200);
      expect(passed.headers.get("cache-control")).toBe("max-age=60");
      expect(passed.headers.get("content-type")).toContain("application/json");
      expect(await passed.json()).toMatchObject({ client_id: CIMD_CLIENT_ID });
    });

    test("a declared oversized body passes through unread for the consumer's own check", async () => {
      const counter = { pulled: 0 };
      const original = new Response(endless(counter), {
        headers: { ...json, "content-length": "1000000" },
      });
      const guarded = guardClientMetadataFetch(async () => original);
      const passed = await guarded(CIMD_CLIENT_ID);
      expect(passed.headers.get("content-length")).toBe("1000000");
      expect(counter.pulled).toBeLessThanOrEqual(1);
    });

    test("an undeclared endless body is cancelled at the bound", async () => {
      const counter = { pulled: 0 };
      const guarded = guardClientMetadataFetch(
        async () => new Response(endless(counter), { headers: json }),
      );
      expect((await guarded(CIMD_CLIENT_ID)).status).toBe(413);
      expect(counter.pulled).toBeLessThanOrEqual(CLIENT_METADATA_GUARD_MAX_BYTES / 1024 + 2);
    });

    test("a 6 KiB JWKS passes intact", async () => {
      const keys = Array.from({ length: 48 }, (_, n) => ({
        kty: "oct",
        kid: `k${n}`,
        k: Str.repeat(120)("x"),
      }));
      const body = encodeJson({ keys });
      expect(body.length).toBeGreaterThan(6 * 1024);
      const guarded = guardClientMetadataFetch(
        async () => new Response(stalledOnce(body), { headers: json }),
      );
      const response = await guarded("https://client.example/jwks.json");
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(body);
    });

    test("a redirected response is returned as is", async () => {
      const original = Response.json(cimdDocument(CIMD_CLIENT_ID));
      Object.defineProperty(original, "redirected", { value: true });
      const guarded = guardClientMetadataFetch(async () => original);
      const response = await guarded(CIMD_CLIENT_ID);
      expect(response).toBe(original);
      expect(response.redirected).toBe(true);
    });

    test("an abort before the read rejects instead of hanging", async () => {
      const controller = new AbortController();
      controller.abort(new Error("timed out"));
      const guarded = guardClientMetadataFetch(
        async () => new Response(stalled(), { headers: json }),
      );
      await expect(guarded(CIMD_CLIENT_ID, { signal: controller.signal })).rejects.toThrow(
        "timed out",
      );
    });

    test("an abort during the read rejects instead of returning partial bytes", async () => {
      const controller = new AbortController();
      const guarded = guardClientMetadataFetch(
        async () =>
          new Response(stalled(new TextEncoder().encode('{"client_id":')), { headers: json }),
      );
      const pending = guarded(CIMD_CLIENT_ID, { signal: controller.signal });
      const abort = Bun.sleep(10).then(() => controller.abort(new Error("timed out")));
      await expect(pending).rejects.toThrow("timed out");
      await abort;
    });

    test("first-time resolution of a declared oversized document fails promptly", async () => {
      const url = new URL(`${BASE}/api/auth/oauth2/authorize`);
      for (const [k, v] of Rec.toEntries({
        response_type: "code",
        client_id: CIMD_SLOW_CLIENT_ID,
        redirect_uri: REDIRECT,
        scope: "kvitbit:read",
        state: "slow-state",
        resource: MCP,
        code_challenge: PKCE_CHALLENGE,
        code_challenge_method: "S256",
      })) {
        url.searchParams.set(k, v);
      }
      const started = performance.now();
      const response = await auth.handler(new Request(url.toString(), { redirect: "manual" }));
      expect(performance.now() - started).toBeLessThan(2000);
      expect(cimdFetches).toContain(CIMD_SLOW_CLIENT_ID);
      expect(response.headers.get("location") ?? "").not.toContain("/sign-in");
      const body = encodeJson(await response.json());
      expect(body).toContain("size limit");
    });

    test("an oversized metadata document still fails resolution", async () => {
      const url = new URL(`${BASE}/api/auth/oauth2/authorize`);
      for (const [k, v] of Rec.toEntries({
        response_type: "code",
        client_id: CIMD_BIG_CLIENT_ID,
        redirect_uri: REDIRECT,
        scope: "kvitbit:read",
        state: "big-state",
        resource: MCP,
        code_challenge: PKCE_CHALLENGE,
        code_challenge_method: "S256",
      })) {
        url.searchParams.set(k, v);
      }
      const response = await auth.handler(new Request(url.toString(), { redirect: "manual" }));
      expect(cimdFetches).toContain(CIMD_BIG_CLIENT_ID);
      expect(response.headers.get("location") ?? "").not.toContain("/sign-in");
    });
  });

  test("registration refuses unadvertised client authentication methods", async () => {
    const response = await register({ token_endpoint_auth_method: "client_secret_post" });
    expect(response.status).toBe(400);
  });
});
