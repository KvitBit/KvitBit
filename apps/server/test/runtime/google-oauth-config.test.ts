import { expect, test } from "bun:test";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";
import { loadGoogleOAuth } from "../../src/config-contract";

const load = (env: Record<string, string>) =>
  Effect.runPromiseExit(
    loadGoogleOAuth.pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))),
  );

test("Google OAuth can be disabled or configured with both credentials", async () => {
  expect(await load({})).toEqual(Exit.succeed(undefined));
  expect(await load({ GOOGLE_CLIENT_ID: " ", GOOGLE_CLIENT_SECRET: " " })).toEqual(
    Exit.succeed(undefined),
  );
  expect(
    await load({ GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret" }),
  ).toEqual(Exit.succeed({ clientId: "test-client", clientSecret: Redacted.make("test-secret") }));
});

test("Google OAuth rejects a partial credential pair", async () => {
  for (const env of [
    { GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: " " },
    { GOOGLE_CLIENT_ID: " ", GOOGLE_CLIENT_SECRET: "test-secret" },
  ]) {
    expect(await load(env)).toMatchObject({ _tag: "Failure" });
  }
});
