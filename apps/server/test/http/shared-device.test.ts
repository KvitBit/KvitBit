import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { SHARED_DEVICE_HEADER } from "@kvitbit/adapters/auth";
import { Workspaces } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { PrincipalResolver } from "../../src/auth/PrincipalResolver";
import { PrincipalResolverLive } from "../../src/auth/PrincipalResolverLive";
import { resolveSsrSession } from "../../src/http/site/ssr";
import { type Harness, json, makeHarness, ORIGIN } from "./harness";

// Each test boots the full server harness on a fresh migrated PGlite database.
setDefaultTimeout(30_000);

const SESSION_COOKIE = "__Secure-kvitbit.session_token";
const DONT_REMEMBER_COOKIE = "__Secure-kvitbit.dont_remember";
const MARKER_COOKIE = "__Secure-kvitbit.shared_device";
const password = "Integration test password for shared devices";
const shared = { [SHARED_DEVICE_HEADER]: "1" };

const SessionRow = Schema.Struct({ shared_device: Schema.Boolean });
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(SessionRow));
const decodeExpiry = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ within_day: Schema.Boolean })),
);
const decodeToken = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ identifier: Schema.String })),
);
const SessionJson = Schema.NullOr(Schema.Struct({ sharedDevice: Schema.Boolean }));
const decodeSessionJson = Schema.decodeUnknownEffect(SessionJson);

/** Every `Set-Cookie` entry for `name`, in wire order. */
const setCookies = (response: Response, name: string) =>
  Arr.filter(response.headers.getSetCookie(), Str.startsWith(`${name}=`));

const LIFETIME = /;\s*(max-age|expires)=/i;
const EXPIRED = /;\s*max-age=0(;|$)/i;
const MARKER_ATTRIBUTES = [/max-age=600/i, /httponly/i, /secure/i, /samesite=lax/i];
const persistent = (entry: string) => LIFETIME.test(entry);
const cookieValue = (entry: string) => Str.split(entry, ";")[0] ?? "";
const cleared = (entry: string) => EXPIRED.test(entry);

describe("shared-device sign-in", () => {
  let harness: Harness | undefined;

  afterEach(async () => {
    await harness?.dispose();
    harness = undefined;
  });

  const app = () => {
    harness ??= makeHarness();
    return harness;
  };

  const request = (method: "GET" | "POST", path: string, headers: Record<string, string>) =>
    app().fetch(`/api/auth${path}`, {
      method,
      headers: { origin: ORIGIN, ...headers },
    });

  const post = (path: string, body: Schema.Json, headers: Record<string, string> = {}) =>
    app().fetch(`/api/auth${path}`, {
      method: "POST",
      ...json(body),
      headers: { "content-type": "application/json", origin: ORIGIN, ...headers },
    });

  const sql = <A, E>(run: (client: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
    app().run(
      Effect.gen(function* () {
        const client = yield* SqlClient.SqlClient;
        return yield* run(client);
      }),
    );

  const verifiedUser = async (email: string) => {
    const signedUp = await post("/sign-up/email", { name: "Shared", email, password });
    await sql(
      (client) => client`update auth.user set email_verified = true where email = ${email}`,
    );
    return signedUp.status;
  };

  const sessionRows = (email: string) =>
    sql((client) =>
      client`select s.shared_device from auth.session s join auth.user u on u.id = s.user_id
      where u.email = ${email}`.pipe(Effect.flatMap(decodeRows)),
    );

  /** Whether every session of `email` expires within a day (Better Auth's don't-remember). */
  const expiresWithinDay = (email: string) =>
    sql((client) =>
      client`select s.expires_at <= now() + interval '1 day 1 minute' as within_day
      from auth.session s join auth.user u on u.id = s.user_id where u.email = ${email}`.pipe(
        Effect.flatMap(decodeExpiry),
        Effect.map(Arr.every((row) => row.within_day)),
      ),
    );

  const getSession = async (cookie: string) => {
    const response = await request("GET", "/get-session", { cookie });
    return { response, body: await Effect.runPromise(decodeSessionJson(await response.json())) };
  };

  const magicLinkToken = (email: string) =>
    sql((client) =>
      client`select identifier from auth.verification where value like ${`%${email}%`}
      order by created_at desc`.pipe(
        Effect.flatMap(decodeToken),
        // Better Auth namespaces the stored identifier; the link carries the bare token.
        Effect.map((rows) => Str.replace("magic-link:", "")(rows[0]?.identifier ?? "")),
      ),
    );

  test("the header on email sign-in stores a shared session with a session-only cookie", async () => {
    const email = "shared-email@example.cz";
    expect(await verifiedUser(email)).toBe(200);

    const signedIn = await post("/sign-in/email", { email, password }, shared);

    expect(signedIn.status).toBe(200);
    const [session, ...extra] = setCookies(signedIn, SESSION_COOKIE);
    expect(extra).toEqual([]);
    expect(session).toBeDefined();
    expect(persistent(session ?? "")).toBe(false);
    expect(setCookies(signedIn, DONT_REMEMBER_COOKIE)).toHaveLength(1);
    expect(setCookies(signedIn, MARKER_COOKIE)).toEqual([]);
    expect(await sessionRows(email)).toEqual([{ shared_device: true }]);
    expect(await expiresWithinDay(email)).toBe(true);

    const cookie = Arr.join(Arr.map(signedIn.headers.getSetCookie(), cookieValue), "; ");
    const { response, body } = await getSession(cookie);
    expect(response.status).toBe(200);
    expect(body?.sharedDevice).toBe(true);

    const ssr = await app().run(
      Effect.gen(function* () {
        const client = yield* SqlClient.SqlClient;
        const deps = {
          principalResolver: yield* Effect.serviceOption(PrincipalResolver),
          workspaces: yield* Effect.serviceOption(Workspaces),
          sql: Option.some(client),
          feedback: undefined,
        };
        return yield* resolveSsrSession(cookie, deps, undefined);
      }).pipe(Effect.provide(PrincipalResolverLive)),
    );
    expect(ssr).toMatchObject({ _tag: "SignedIn", sharedDevice: true });
  });

  test("email sign-in without the header keeps a normal persistent session", async () => {
    const email = "personal-email@example.cz";
    expect(await verifiedUser(email)).toBe(200);

    const signedIn = await post("/sign-in/email", { email, password });

    expect(signedIn.status).toBe(200);
    const sessions = setCookies(signedIn, SESSION_COOKIE);
    expect(sessions).toHaveLength(1);
    expect(persistent(sessions[0] ?? "")).toBe(true);
    expect(setCookies(signedIn, DONT_REMEMBER_COOKIE)).toEqual([]);
    expect(await sessionRows(email)).toEqual([{ shared_device: false }]);
    const { body } = await getSession(cookieValue(sessions[0] ?? ""));
    expect(body?.sharedDevice).toBe(false);
  });

  test("a magic link carries the choice in a marker cookie that its verify consumes", async () => {
    const email = "shared-link@example.cz";
    expect(await verifiedUser(email)).toBe(200);

    const started = await post("/sign-in/magic-link", { email, callbackURL: "/" }, shared);
    expect(started.status).toBe(200);
    const [marker] = setCookies(started, MARKER_COOKIE);
    expect(marker).toBeDefined();
    for (const attribute of MARKER_ATTRIBUTES) expect(marker).toMatch(attribute);

    const token = await magicLinkToken(email);
    const verified = await request("GET", `/magic-link/verify?token=${token}&callbackURL=%2F`, {
      cookie: cookieValue(marker ?? ""),
    });

    expect(verified.status).toBe(302);
    const sessions = setCookies(verified, SESSION_COOKIE);
    expect(sessions).toHaveLength(1);
    expect(persistent(sessions[0] ?? "")).toBe(false);
    expect(setCookies(verified, DONT_REMEMBER_COOKIE)).toHaveLength(1);
    const consumed = setCookies(verified, MARKER_COOKIE);
    expect(consumed).toHaveLength(1);
    expect(cleared(consumed[0] ?? "")).toBe(true);
    expect(await sessionRows(email)).toEqual([{ shared_device: true }]);
  });

  test("a sign-in start without the header clears a stale marker", async () => {
    const email = "stale-marker@example.cz";
    expect(await verifiedUser(email)).toBe(200);
    const first = await post("/sign-in/magic-link", { email, callbackURL: "/" }, shared);
    const marker = cookieValue(setCookies(first, MARKER_COOKIE)[0] ?? "");

    const second = await post(
      "/sign-in/magic-link",
      { email, callbackURL: "/" },
      { cookie: marker },
    );

    const reset = setCookies(second, MARKER_COOKIE);
    expect(reset).toHaveLength(1);
    expect(cleared(reset[0] ?? "")).toBe(true);
    // The browser dropped the marker, so the second link signs in normally.
    const token = await magicLinkToken(email);
    const verified = await request("GET", `/magic-link/verify?token=${token}&callbackURL=%2F`, {});
    expect(persistent(setCookies(verified, SESSION_COOKIE)[0] ?? "")).toBe(true);
    expect(await sessionRows(email)).toEqual([{ shared_device: false }]);
  });

  test("a refreshed shared session keeps a session-only cookie", async () => {
    const email = "shared-refresh@example.cz";
    expect(await verifiedUser(email)).toBe(200);
    const signedIn = await post("/sign-in/email", { email, password }, shared);
    const session = cookieValue(setCookies(signedIn, SESSION_COOKIE)[0] ?? "");
    const dontRemember = cookieValue(setCookies(signedIn, DONT_REMEMBER_COOKIE)[0] ?? "");
    // Past `updateAge`: a session within six days of expiry is due for a refresh.
    await sql(
      (client) => client`update auth.session set expires_at = now() + interval '1 day'
      where user_id = (select id from auth.user where email = ${email})`,
    );

    const withMarker = await getSession(`${session}; ${dontRemember}`);
    expect(withMarker.body?.sharedDevice).toBe(true);
    expect(Arr.filter(setCookies(withMarker.response, SESSION_COOKIE), persistent)).toEqual([]);

    // Without `dont_remember` Better Auth refreshes with Max-Age; the hook re-issues it.
    const withoutMarker = await getSession(session);
    expect(withoutMarker.body?.sharedDevice).toBe(true);
    const refreshed = setCookies(withoutMarker.response, SESSION_COOKIE);
    expect(refreshed).toHaveLength(1);
    expect(persistent(refreshed[0] ?? "")).toBe(false);
    expect(await expiresWithinDay(email)).toBe(true);
  });

  test("a password change that rotates a shared session keeps it shared", async () => {
    const email = "shared-rotate@example.cz";
    expect(await verifiedUser(email)).toBe(200);
    const signedIn = await post("/sign-in/email", { email, password }, shared);
    const cookie = Arr.join(Arr.map(signedIn.headers.getSetCookie(), cookieValue), "; ");

    const changed = await post(
      "/change-password",
      { currentPassword: password, newPassword: `${password} rotated`, revokeOtherSessions: true },
      { cookie },
    );

    expect(changed.status).toBe(200);
    const sessions = setCookies(changed, SESSION_COOKIE);
    expect(sessions).toHaveLength(1);
    expect(persistent(sessions[0] ?? "")).toBe(false);
    expect(await sessionRows(email)).toEqual([{ shared_device: true }]);
  });

  test("a pending marker does not make a direct sign-in without the header shared", async () => {
    const email = "direct-unmarked@example.cz";
    expect(await verifiedUser(email)).toBe(200);
    const started = await post("/sign-in/magic-link", { email, callbackURL: "/" }, shared);
    const marker = cookieValue(setCookies(started, MARKER_COOKIE)[0] ?? "");

    const signedIn = await post("/sign-in/email", { email, password }, { cookie: marker });

    expect(signedIn.status).toBe(200);
    expect(persistent(setCookies(signedIn, SESSION_COOKIE)[0] ?? "")).toBe(true);
    expect(cleared(setCookies(signedIn, MARKER_COOKIE)[0] ?? "")).toBe(true);
    expect(await sessionRows(email)).toEqual([{ shared_device: false }]);
  });

  test("a failed redirect start leaves no marker", async () => {
    // No Google provider is configured, so the social start fails.
    const started = await post("/sign-in/social", { provider: "google", callbackURL: "/" }, shared);

    expect(started.ok).toBe(false);
    expect(setCookies(started, MARKER_COOKIE)).toEqual([]);
  });

  test("a personal magic-link sign-in clears a stale dont_remember cookie from an earlier shared session", async () => {
    const email = "personal-after-shared@example.cz";
    expect(await verifiedUser(email)).toBe(200);
    const sharedSignIn = await post("/sign-in/email", { email, password }, shared);
    expect(sharedSignIn.status).toBe(200);
    const dontRemember = cookieValue(setCookies(sharedSignIn, DONT_REMEMBER_COOKIE)[0] ?? "");
    expect(dontRemember).toContain(`${DONT_REMEMBER_COOKIE}=`);

    const started = await post("/sign-in/magic-link", { email, callbackURL: "/" });
    expect(started.status).toBe(200);
    const token = await magicLinkToken(email);

    const verified = await request("GET", `/magic-link/verify?token=${token}&callbackURL=%2F`, {
      cookie: dontRemember,
    });
    expect(verified.status).toBe(302);
    const sessions = setCookies(verified, SESSION_COOKIE);
    expect(sessions).toHaveLength(1);
    expect(persistent(sessions[0] ?? "")).toBe(true);
    const clearedDontRemember = setCookies(verified, DONT_REMEMBER_COOKIE);
    expect(clearedDontRemember).toHaveLength(1);
    expect(cleared(clearedDontRemember[0] ?? "")).toBe(true);
  });
});
