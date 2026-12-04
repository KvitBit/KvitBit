import { expect, test } from "bun:test";
// @effect-diagnostics-next-line nodeBuiltinImport:off - Generate an ephemeral P-256 keypair for Apple OAuth config tests.
import { generateKeyPairSync } from "node:crypto";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Redacted from "effect/Redacted";
import {
  loadAppleOAuth,
  loadChatGptOAuth,
  loadGitHubOAuth,
  loadGoogleOAuth,
  validateServerRuntimeEnv,
} from "../../src/config-contract";

const loadWith = <A, E>(loader: Effect.Effect<A, E>, env: Record<string, string | undefined>) =>
  Effect.runPromiseExit(
    loader.pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({ env: Rec.filter(env, Predicate.isNotUndefined) }),
        ),
      ),
    ),
  );

const credentials = [
  { value: undefined, present: false },
  { value: " ", present: false },
  { value: "credential", present: true },
] as const;

const baseEnv = {
  DATABASE_URL: "postgres://test",
  BETTER_AUTH_SECRET: "test-auth-secret",
};

test("Google OAuth boot and HTTP config agree for every credential presence pair", async () => {
  for (const id of credentials) {
    for (const secret of credentials) {
      const env = {
        ...baseEnv,
        GOOGLE_CLIENT_ID: id.value,
        GOOGLE_CLIENT_SECRET: secret.value,
      };
      const valid = id.present === secret.present;
      expect(validateServerRuntimeEnv(env, "server").ok).toBe(valid);
      expect(validateServerRuntimeEnv(env, "worker").ok).toBe(valid);
      const expected =
        id.present && secret.present
          ? Exit.succeed({ clientId: id.value, clientSecret: Redacted.make(secret.value) })
          : valid
            ? Exit.succeed(undefined)
            : { _tag: "Failure" };
      expect(await loadWith(loadGoogleOAuth, env)).toMatchObject(expected);
    }
  }
});

test("GitHub and ChatGPT OAuth boot and HTTP config agree for every credential presence pair", async () => {
  const providers = [
    {
      idKey: "GITHUB_CLIENT_ID",
      secretKey: "GITHUB_CLIENT_SECRET",
      loader: loadGitHubOAuth,
    },
    {
      idKey: "CHATGPT_CLIENT_ID",
      secretKey: "CHATGPT_CLIENT_SECRET",
      loader: loadChatGptOAuth,
    },
  ] as const;

  for (const provider of providers) {
    for (const id of credentials) {
      for (const secret of credentials) {
        const env = {
          ...baseEnv,
          [provider.idKey]: id.value,
          [provider.secretKey]: secret.value,
        };
        const valid = id.present === secret.present;
        expect(validateServerRuntimeEnv(env, "server").ok).toBe(valid);
        expect(validateServerRuntimeEnv(env, "worker").ok).toBe(valid);
        const expected =
          id.present && secret.present
            ? Exit.succeed({ clientId: id.value, clientSecret: Redacted.make(secret.value) })
            : valid
              ? Exit.succeed(undefined)
              : { _tag: "Failure" };
        expect(await loadWith(provider.loader, env)).toMatchObject(expected);
      }
    }
  }
});

test("Apple OAuth requires all four credentials and a valid PEM private key", async () => {
  const pem = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "pem" })
    .toString();

  expect(validateServerRuntimeEnv(baseEnv, "server").ok).toBe(true);
  expect(await loadWith(loadAppleOAuth, baseEnv)).toEqual(Exit.succeed(undefined));

  const validEnv = {
    ...baseEnv,
    APPLE_CLIENT_ID: "com.kvitbit.web",
    APPLE_TEAM_ID: "TEAM123456",
    APPLE_KEY_ID: "KEY1234567",
    APPLE_PRIVATE_KEY: pem,
  };
  expect(validateServerRuntimeEnv(validEnv, "server").ok).toBe(true);
  expect(validateServerRuntimeEnv(validEnv, "worker").ok).toBe(true);
  expect(await loadWith(loadAppleOAuth, validEnv)).toEqual(
    Exit.succeed({
      clientId: "com.kvitbit.web",
      teamId: "TEAM123456",
      keyId: "KEY1234567",
      privateKey: Redacted.make(pem),
    }),
  );

  for (const omitted of [
    "APPLE_CLIENT_ID",
    "APPLE_TEAM_ID",
    "APPLE_KEY_ID",
    "APPLE_PRIVATE_KEY",
  ] as const) {
    const partial = { ...validEnv, [omitted]: undefined };
    expect(validateServerRuntimeEnv(partial, "server").ok).toBe(false);
    expect(validateServerRuntimeEnv(partial, "worker").ok).toBe(false);
    expect(await loadWith(loadAppleOAuth, partial)).toMatchObject({ _tag: "Failure" });
  }

  const badPem = { ...validEnv, APPLE_PRIVATE_KEY: "not-a-valid-pem" };
  expect(validateServerRuntimeEnv(badPem, "server").ok).toBe(false);
  expect(await loadWith(loadAppleOAuth, badPem)).toMatchObject({ _tag: "Failure" });
});
