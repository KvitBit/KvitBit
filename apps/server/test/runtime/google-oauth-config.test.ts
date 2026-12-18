import { expect, test } from "bun:test";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import * as Rec from "effect/Record";
import * as Redacted from "effect/Redacted";
import {
  loadChatGptOAuth,
  loadGitHubOAuth,
  loadGitLabOAuth,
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

test("OAuth providers boot and HTTP config agree for every credential presence pair", async () => {
  const providers = [
    {
      idKey: "GOOGLE_CLIENT_ID",
      secretKey: "GOOGLE_CLIENT_SECRET",
      loader: loadGoogleOAuth,
    },
    {
      idKey: "GITHUB_CLIENT_ID",
      secretKey: "GITHUB_CLIENT_SECRET",
      loader: loadGitHubOAuth,
    },
    {
      idKey: "GITLAB_CLIENT_ID",
      secretKey: "GITLAB_CLIENT_SECRET",
      loader: loadGitLabOAuth,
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
        let expected: object;
        if (id.present && secret.present) {
          expected = Exit.succeed({
            clientId: id.value,
            clientSecret: Redacted.make(secret.value),
          });
        } else if (valid) {
          expected = Exit.succeed(undefined);
        } else {
          expected = { _tag: "Failure" };
        }
        expect(await loadWith(provider.loader, env)).toMatchObject(expected);
      }
    }
  }
});
