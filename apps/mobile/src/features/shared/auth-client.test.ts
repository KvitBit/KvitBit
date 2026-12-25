import { describe, expect, test } from "bun:test";
import { InvitationToken } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import {
  type PasskeyBridge,
  passkeyBridge as unavailablePasskeys,
} from "../../platform/passkeys/passkey-bridge";
import { credentialsFor, makeSessionApiRunner } from "../../runtime/api-client-runtime";
import {
  type AuthFetch,
  type AuthRequest,
  type AuthResponse,
  makeAuthFetch,
} from "../../session/auth-http";
import { acceptInvitedSignup } from "../auth/accept-invited-signup";
import { makeAuthClient } from "./auth-client";

const sampleUser = {
  id: "u_1",
  email: "jana@kvitbit.cz",
  name: "Jana",
  emailVerified: true,
};

const makeHarness = (
  handler: (path: string, req?: AuthRequest) => Promise<AuthResponse> | AuthResponse,
  passkeyBridgeOverrides: Partial<PasskeyBridge> = {},
) => {
  const calls: Array<{ path: string; req?: AuthRequest }> = [];
  const signedInTokens: Array<string | null> = [];
  let refreshed = 0;
  let cleared = 0;

  const auth: AuthFetch = (path, req) => {
    calls.push(req === undefined ? { path } : { path, req });
    return Promise.resolve(handler(path, req));
  };
  const passkeyBridge: PasskeyBridge = {
    availability: async () => "available",
    create: async () => ({ _tag: "Ok", value: { id: "pk_1", response: {} } }),
    get: async () => ({ _tag: "Ok", value: { id: "pk_1", response: {} } }),
    ...passkeyBridgeOverrides,
  };
  const client = makeAuthClient({
    auth,
    signedIn: (token) => {
      signedInTokens.push(token);
      return Promise.resolve(true);
    },
    refresh: () => {
      refreshed += 1;
      return Promise.resolve();
    },
    clear: () => {
      cleared += 1;
      return Promise.resolve();
    },
    passkeyBridge,
  });
  return {
    client,
    calls,
    signedInTokens,
    getRefreshed: () => refreshed,
    getCleared: () => cleared,
  };
};

describe("AuthClient", () => {
  test("maps the server's last-method refusal when removing a passkey", async () => {
    const { client } = makeHarness(() => ({
      ok: false,
      status: 400,
      token: null,
      body: { code: "FAILED_TO_UNLINK_LAST_ACCOUNT" },
    }));
    expect(await client.removePasskey("passkey-1")).toMatchObject({
      _tag: "Err",
      error: { _tag: "Conflict", reason: "illegal_transition" },
    });
  });

  test("persists the replacement bearer before the next request after a password change", async () => {
    let bearer: string | null = "old-bearer";
    const received: Array<string | null> = [];
    const auth = makeAuthFetch(
      "https://kvitbit.test",
      () => bearer,
      (url, init) => {
        received.push(new Headers(init.headers).get("authorization"));
        if (url.pathname === "/api/auth/change-password") {
          return Promise.resolve(
            new Response("{}", {
              headers: { "set-auth-token": "replacement-bearer" },
            }),
          );
        }
        return Promise.resolve(new Response("[]"));
      },
    );
    const client = makeAuthClient({
      auth,
      signedIn: (token) => {
        bearer = token;
        return Promise.resolve(true);
      },
      refresh: () => Promise.resolve(),
      clear: () => Promise.resolve(),
      passkeyBridge: unavailablePasskeys,
    });

    expect(await client.changePassword("password-before", "password-after", true)).toEqual({
      _tag: "Ok",
      value: undefined,
    });
    expect(await client.passkeys()).toEqual({ _tag: "Ok", value: [] });
    expect(received).toEqual(["Bearer old-bearer", "Bearer replacement-bearer"]);
  });

  test("signUpEmail sends x-altcha and accept-language", async () => {
    const h = makeHarness(() => ({ status: 200, ok: true, body: {}, token: null }));
    const res = await h.client.signUpEmail(
      { email: "a@b.cz", password: "longpassword", name: "A", locale: "cs" },
      "altcha-b64",
    );
    expect(res).toEqual({ _tag: "Ok", value: null });
    expect(h.calls[0]?.path).toBe("/sign-up/email");
    expect(h.calls[0]?.req?.headers).toEqual({ "accept-language": "cs", "x-altcha": "altcha-b64" });
    expect(h.calls[0]?.req?.body).toEqual({
      email: "a@b.cz",
      password: "longpassword",
      name: "A",
      callbackURL: "/app/sign-in?verified=1",
    });
  });

  test("invited signup uses the invitation proof and joins with its fresh bearer session", async () => {
    const h = makeHarness(() => ({
      status: 200,
      ok: true,
      body: { user: sampleUser },
      token: "fresh-test-session",
    }));
    const res = await h.client.signUpEmail(
      {
        email: sampleUser.email,
        password: "longpassword",
        name: "Jana",
        locale: "en",
        invitation: "inv1",
      },
      "invitation-accept-test-proof",
    );
    expect(h.calls[0]).toMatchObject({
      path: "/sign-up/email",
      req: {
        headers: { "x-altcha": "invitation-accept-test-proof" },
        body: { invitation: "inv1", email: sampleUser.email },
      },
    });
    expect(h.signedInTokens).toEqual(["fresh-test-session"]);
    expect(res._tag).toBe("Ok");
    if (res._tag !== "Ok" || res.value === null) throw new Error("Expected invited session");

    let join: { method: string; path: string; authorization: string | null } | undefined;
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        join = {
          method: request.method,
          path: new URL(request.url).pathname,
          authorization: request.headers.get("Authorization"),
        };
        return Response.json({
          id: "019a0000-0000-7000-8000-000000000001",
          slug: "acme",
          name: "Acme",
          role: "member",
          memberCount: 2,
          taxRegime: "non_vat_payer",
          closed: false,
        });
      },
    });
    try {
      const joined = await acceptInvitedSignup({
        token: InvitationToken.make("inv1"),
        createRunner: () =>
          makeSessionApiRunner({
            origin: server.url.origin,
            credentials: credentialsFor(res.value?.token ?? null),
            acceptLanguage: () => "en",
            userId: res.value?.user.id ?? null,
            ephemeral: true,
          }),
      });
      expect(joined._tag === "Ok" && String(joined.value.slug)).toBe("acme");
      expect(join).toEqual({
        method: "POST",
        path: "/api/v1/invitations/inv1/accept",
        authorization: "Bearer fresh-test-session",
      });
    } finally {
      server.stop(true);
    }
  });

  test("passkey signup requests an email-backed session and resumes at registration", async () => {
    const h = makeHarness((path) => ({
      status: 200,
      ok: true,
      body: path === "/magic-link/verify" ? { user: sampleUser } : {},
      token: path === "/magic-link/verify" ? "test-session" : null,
    }));
    const started = await h.client.sendMagicLink(
      "new@example.test",
      "magic-proof",
      "/passkey-setup",
      { name: "New user", locale: "en" },
    );
    expect(started._tag).toBe("Ok");
    expect(h.calls[0]).toEqual({
      path: "/sign-in/magic-link",
      req: {
        method: "POST",
        headers: { "accept-language": "en", "x-altcha": "magic-proof" },
        body: { email: "new@example.test", name: "New user", callbackURL: "/app/passkey-setup" },
      },
    });
    expect((await h.client.verifyLink("magic", "emailed-token"))._tag).toBe("Ok");
    expect(h.signedInTokens).toEqual(["test-session"]);
  });

  test("signInEmail establishes session and maps EMAIL_NOT_VERIFIED / InvalidBotProof", async () => {
    const okH = makeHarness(() => ({
      status: 200,
      ok: true,
      body: { user: sampleUser },
      token: "bearer-123",
    }));
    const okRes = await okH.client.signInEmail({ email: "jana@kvitbit.cz", password: "pw" }, null);
    expect(okRes).toEqual({ _tag: "Ok", value: { user: sampleUser, token: "bearer-123" } });
    expect(okH.signedInTokens).toEqual(["bearer-123"]);

    const unverifiedH = makeHarness(() => ({
      status: 403,
      ok: false,
      body: { code: "EMAIL_NOT_VERIFIED" },
      token: null,
    }));
    const uvRes = await unverifiedH.client.signInEmail({ email: "a@b.cz", password: "pw" }, null);
    expect(uvRes).toMatchObject({
      _tag: "Err",
      error: { _tag: "Invalid", issues: [{ code: "auth.email_not_verified" }] },
    });

    const botH = makeHarness(() => ({
      status: 400,
      ok: false,
      body: { _tag: "InvalidBotProof" },
      token: null,
    }));
    const botRes = await botH.client.signInEmail({ email: "a@b.cz", password: "pw" }, "bad");
    expect(botRes._tag === "Err" && botRes.error._tag).toBe("InvalidBotProof");
  });

  test("signInEmail keeps the provider code inside a structured 401", async () => {
    const h = makeHarness(() => ({
      status: 401,
      ok: false,
      body: {
        _tag: "Unauthorized",
        code: "INVALID_EMAIL_OR_PASSWORD",
        message: "Invalid email or password",
      },
      token: null,
    }));
    expect(await h.client.signInEmail({ email: "a@b.cz", password: "wrong" }, null)).toMatchObject({
      _tag: "Err",
      error: { _tag: "Invalid", issues: [{ code: "auth.invalid_credentials" }] },
    });
  });

  test("verifyLink handles verify/magic and maps expired token to NotFound", async () => {
    const h = makeHarness((path) => {
      if (path === "/verify-email") {
        return { status: 200, ok: true, body: { user: sampleUser }, token: "t1" };
      }
      return { status: 400, ok: false, body: { code: "TOKEN_EXPIRED" }, token: null };
    });

    const verified = await h.client.verifyLink("verify", "tok1");
    expect(verified._tag).toBe("Ok");
    expect(h.calls[0]?.req?.query).toEqual({ token: "tok1" });

    const expired = await h.client.verifyLink("magic", "tok2");
    expect(expired._tag === "Err" && expired.error._tag).toBe("NotFound");
  });

  test("email verification without a session succeeds without signing in another user", async () => {
    const h = makeHarness(() => ({
      status: 200,
      ok: true,
      body: { status: true, user: null },
      token: null,
    }));
    expect(await h.client.verifyLink("verify", "token")).toEqual({ _tag: "Ok", value: null });
    expect(h.signedInTokens).toEqual([]);
    expect(Arr.map(h.calls, ({ path }) => path)).toEqual(["/verify-email"]);
  });

  test("passkeySignIn returns Cancelled quietly when user dismisses sheet", async () => {
    const h = makeHarness(
      () => ({ status: 200, ok: true, body: { challenge: "abc" }, token: null }),
      { get: async () => ({ _tag: "Cancelled" }) },
    );
    expect(await h.client.passkeySignIn()).toEqual({ _tag: "Cancelled" });
  });

  test("passkeyAdd returns Cancelled quietly and never verifies when user dismisses sheet", async () => {
    const h = makeHarness(
      () => ({ status: 200, ok: true, body: { challenge: "abc" }, token: null }),
      { create: async () => ({ _tag: "Cancelled" }) },
    );
    expect(await h.client.passkeyAdd("Pixel 9")).toEqual({ _tag: "Cancelled" });
    expect(Arr.map(h.calls, ({ path }) => path)).toEqual(["/passkey/generate-register-options"]);
  });

  test("passkey ceremony failures report auth.passkey_failed", async () => {
    const h = makeHarness(
      () => ({ status: 200, ok: true, body: { challenge: "abc" }, token: null }),
      {
        get: async () => ({ _tag: "Failed", message: "NotConfigured" }),
        create: async () => ({ _tag: "Failed", message: "UnknownError" }),
      },
    );
    const failed = {
      _tag: "Err",
      error: { _tag: "Invalid", issues: [{ path: [], code: "auth.passkey_failed" }] },
    } as const;
    expect(await h.client.passkeySignIn()).toEqual(failed);
    expect(await h.client.passkeyAdd("Pixel 9")).toEqual(failed);
  });

  test("passkeySignIn and passkeyAdd run full Better Auth ceremony", async () => {
    const h = makeHarness((path) => {
      if (path === "/passkey/generate-authenticate-options") {
        return { status: 200, ok: true, body: { challenge: "c1" }, token: null };
      }
      if (path === "/passkey/verify-authentication") {
        return { status: 200, ok: true, body: { user: sampleUser }, token: "pk-tok" };
      }
      if (path === "/passkey/generate-register-options") {
        return { status: 200, ok: true, body: { challenge: "c2" }, token: null };
      }
      if (path === "/passkey/verify-registration") {
        return {
          status: 200,
          ok: true,
          body: {
            id: "pk_9",
            name: "Pixel 9",
            createdAt: "2026-11-24T00:00:00.000Z",
            backedUp: true,
          },
          token: null,
        };
      }
      return { status: 404, ok: false, body: null, token: null };
    });

    const signedIn = await h.client.passkeySignIn();
    expect(signedIn).toEqual({ _tag: "Ok", value: { user: sampleUser, token: "pk-tok" } });

    const added = await h.client.passkeyAdd("Pixel 9");
    expect(added).toEqual({
      _tag: "Ok",
      value: {
        id: "pk_9",
        name: "Pixel 9",
        createdAt: "2026-11-24T00:00:00.000Z",
        deviceType: null,
        backedUp: true,
      },
    });
  });

  test("sessions, revokeSession, updateUser, signOut, and deleteAccount", async () => {
    const h = makeHarness((path) => {
      if (path === "/get-session") {
        return {
          status: 200,
          ok: true,
          body: { session: { id: "session-cur" }, user: sampleUser },
          token: null,
        };
      }
      if (path === "/list-sessions") {
        return {
          status: 200,
          ok: true,
          body: [
            {
              id: "session-cur",
              token: "tok-cur",
              userAgent: "Android",
              ipAddress: "1.2.3.4",
              createdAt: "2026-11-01T00:00:00Z",
              expiresAt: "2026-12-01T00:00:00Z",
            },
            {
              id: "session-other",
              token: "tok-other",
              userAgent: "Firefox",
              ipAddress: "5.6.7.8",
              createdAt: "2026-11-02T00:00:00Z",
              expiresAt: "2026-12-02T00:00:00Z",
            },
          ],
          token: null,
        };
      }
      return { status: 200, ok: true, body: {}, token: null };
    });

    const list = await h.client.sessions();
    if (list._tag !== "Ok") throw new Error("Expected a session list");
    expect(list.value[0]?.current).toBe(true);
    expect(list.value[1]?.current).toBe(false);

    await h.client.revokeSession("others");
    await h.client.revokeSession("tok-other");
    expect(Arr.some(h.calls, (c) => c.path === "/revoke-other-sessions")).toBe(true);
    expect(Arr.some(h.calls, (c) => c.path === "/revoke-session")).toBe(true);

    await h.client.updateUser({ name: "Jana K." });
    expect(h.getRefreshed()).toBe(1);

    await h.client.signOut();
    expect(h.getCleared()).toBe(1);

    await h.client.deleteAccount({ password: "secret" });
    expect(h.getCleared()).toBe(2);
  });

  test("never rejects on transport errors", async () => {
    const h = makeHarness(() => {
      throw new Error("socket closed");
    });
    expect(await h.client.signOut()).toEqual({ _tag: "Err", error: { _tag: "Offline" } });
  });

  test("signOut runs beforeSignOut before /sign-out and tolerates failure; deleteAccount runs afterDeleteAccount", async () => {
    const order: string[] = [];
    const client = makeAuthClient({
      auth: (path) => {
        order.push(`auth:${path}`);
        return Promise.resolve({ ok: true, status: 200, body: {}, token: null });
      },
      signedIn: () => Promise.resolve(true),
      refresh: () => Promise.resolve(undefined),
      clear: () => {
        order.push("clear");
        return Promise.resolve(undefined);
      },
      passkeyBridge: unavailablePasskeys,
      beforeSignOut: () => {
        order.push("beforeSignOut");
        return Promise.reject(new Error("network down"));
      },
      afterDeleteAccount: () => {
        order.push("afterDeleteAccount");
        return Promise.resolve(undefined);
      },
    });

    expect(await client.signOut()).toEqual({ _tag: "Ok", value: undefined });
    expect(order).toEqual(["beforeSignOut", "auth:/sign-out", "clear"]);

    order.length = 0;
    expect(await client.deleteAccount({ password: "secret" })).toEqual({
      _tag: "Ok",
      value: undefined,
    });
    expect(order).toEqual(["auth:/delete-user", "afterDeleteAccount", "clear"]);
  });

  test("deleteAccount maps 409 WORKSPACE_OWNER to auth.sole_owner instead of duplicate conflict", async () => {
    const h = makeHarness(() => ({
      ok: false,
      status: 409,
      body: {
        code: "WORKSPACE_OWNER",
        message: "Transfer or close owned workspaces before deleting your account.",
      },
      token: null,
    }));
    const result = await h.client.deleteAccount({ password: "secret" });
    expect(result).toEqual({
      _tag: "Err",
      error: {
        _tag: "Invalid",
        issues: [{ path: [], code: "auth.sole_owner" }],
      },
    });
    expect(h.getCleared()).toBe(0);
  });

  test("maps SESSION_NOT_FRESH and passwordless deleteAccount SESSION_EXPIRED to reauthentication_required", async () => {
    const stalePasskey = makeHarness(() => ({
      ok: false,
      status: 403,
      body: { code: "SESSION_NOT_FRESH", message: "Session is not fresh" },
      token: null,
    }));
    expect(await stalePasskey.client.passkeyAdd("Pixel 9")).toMatchObject({
      _tag: "Err",
      error: { _tag: "Unauthorized", reason: "reauthentication_required" },
    });

    const staleDelete = makeHarness(() => ({
      ok: false,
      status: 400,
      body: { code: "SESSION_EXPIRED", message: "Session expired" },
      token: null,
    }));
    expect(await staleDelete.client.deleteAccount({})).toMatchObject({
      _tag: "Err",
      error: { _tag: "Unauthorized", reason: "reauthentication_required" },
    });
    expect(staleDelete.getCleared()).toBe(0);
  });
});
