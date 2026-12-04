import { expect, test } from "bun:test";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Redacted from "effect/Redacted";
import { loadGoogleOAuth, validateServerRuntimeEnv } from "../../src/config-contract";

const load = (env: Record<string, string | undefined>) =>
  Effect.runPromiseExit(
    loadGoogleOAuth.pipe(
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

test("Google OAuth boot and HTTP config agree for every credential presence pair", async () => {
  for (const id of credentials) {
    for (const secret of credentials) {
      const env = {
        DATABASE_URL: "postgres://test",
        BETTER_AUTH_SECRET: "test-auth-secret",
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
      expect(await load(env)).toMatchObject(expected);
    }
  }
});
