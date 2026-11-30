import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import type * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  type AuthConfig,
  authOptions,
  type SecurityNotice,
  securityNoticeHook,
} from "../../src/auth";

const USER_JSON = {
  id: "0190a000-0000-7000-8000-000000000001",
  email: "owner@example.com",
};
const USER = {
  id: "0190a000-0000-7000-8000-000000000001",
  email: "owner@example.com",
  name: "Owner",
  emailVerified: true,
  image: null,
  createdAt: DateTime.toDateUtc(DateTime.makeUnsafe(0)),
  updatedAt: DateTime.toDateUtc(DateTime.makeUnsafe(0)),
};

const harness = (fail = false) => {
  const sent: Array<SecurityNotice> = [];
  const send: AuthConfig["sendSecurityNotice"] = (notice) => {
    sent.push(notice);
    return fail ? Promise.reject(new Error("smtp down")) : Promise.resolve();
  };
  const unused = () => Promise.resolve();
  const config: AuthConfig = {
    baseURL: "http://localhost:3000",
    secret: Redacted.make("test-better-auth-secret-0123456789abcdef"),
    db: {},
    rpID: "localhost",
    sendVerificationEmail: unused,
    sendResetPassword: unused,
    sendMagicLink: unused,
    sendChangeEmailConfirmation: unused,
    sendSecurityNotice: send,
    beforeDeleteUser: unused,
    oauthLoginPage: "/sign-in",
    oauthConsentPage: "/oauth/consent",
    mcpResource: "http://localhost:3000/mcp",
    botProtection: { issue: () => Effect.die("unused"), verify: () => Effect.void },
    emailRateLimiter: { consume: () => Effect.die("unused") },
  };
  return { sent, config };
};

const findUserById = (id: string) => Promise.resolve(id === USER.id ? USER : null);

const runAfterHook = (
  config: AuthConfig,
  path: string,
  returned: Schema.Json,
  findUser: (id: string) => Promise<typeof USER | null> = findUserById,
) => {
  // Better Auth passes the endpoint context; the hook reads only these fields.
  const input = {
    path,
    headers: new Headers(),
    context: { returned, internalAdapter: { findUserById: findUser } },
  };
  return securityNoticeHook(config).handler(input);
};

const logged = () => {
  const spy = spyOn(console, "log").mockImplementation(() => undefined);
  return () =>
    Arr.filter(spy.mock.calls, (call) => Str.includes("auth security notice failed")(String(call)));
};

afterEach(() => {
  spyOn(console, "log").mockRestore();
});

describe("security notices", () => {
  test("password reset sends password_changed", async () => {
    const { sent, config } = harness();
    await authOptions(config).emailAndPassword.onPasswordReset({ user: USER }, undefined);
    expect(sent).toEqual([{ event: "password_changed", user: USER }]);
  });

  test("account deletion sends account_deleted", async () => {
    const { sent, config } = harness();
    await authOptions(config).user.deleteUser.afterDelete(USER, undefined);
    expect(sent).toEqual([{ event: "account_deleted", user: USER }]);
  });

  test("change-password sends password_changed to the returned user", async () => {
    const { sent, config } = harness();
    await runAfterHook(config, "/change-password", { token: null, user: USER_JSON });
    expect(sent).toMatchObject([{ event: "password_changed", user: { email: USER.email } }]);
  });

  test("passkey registration resolves the owner and sends passkey_added", async () => {
    const { sent, config } = harness();
    await runAfterHook(config, "/passkey/verify-registration", { id: "pk", userId: USER.id });
    expect(sent).toEqual([{ event: "passkey_added", user: USER }]);
  });

  test("passkey registration with createSession still sends passkey_added", async () => {
    const { sent, config } = harness();
    await runAfterHook(config, "/passkey/verify-registration", {
      id: "pk",
      userId: USER.id,
      session: { token: "t" },
      user: USER_JSON,
    });
    expect(sent).toEqual([{ event: "passkey_added", user: USER }]);
  });

  test("a failed endpoint or unknown passkey owner sends nothing", async () => {
    const { sent, config } = harness();
    await runAfterHook(config, "/change-password", { code: "INVALID_PASSWORD" });
    await runAfterHook(config, "/passkey/verify-registration", { userId: "missing" });
    expect(sent).toEqual([]);
  });

  test("a failing sender is swallowed on every path", async () => {
    const { sent, config } = harness(true);
    const errors = logged();
    const options = authOptions(config);
    await expect(
      options.emailAndPassword.onPasswordReset({ user: USER }, undefined),
    ).resolves.toBeUndefined();
    await expect(options.user.deleteUser.afterDelete(USER, undefined)).resolves.toBeUndefined();
    await runAfterHook(config, "/change-password", { user: USER_JSON });
    await runAfterHook(config, "/passkey/verify-registration", { userId: USER.id });
    expect(Arr.map(sent, (n) => n.event)).toEqual([
      "password_changed",
      "account_deleted",
      "password_changed",
      "passkey_added",
    ]);
    expect(errors()).toHaveLength(4);
  });

  test("a failing user lookup is swallowed", async () => {
    const { sent, config } = harness();
    const errors = logged();
    await runAfterHook(config, "/passkey/verify-registration", { userId: USER.id }, () =>
      Promise.reject(new Error("db down")),
    );
    expect(sent).toEqual([]);
    expect(errors()).toHaveLength(1);
  });
});
