import { describe, expect, test } from "bun:test";
import { SecretBox } from "@kvitbit/adapters/crypto";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Base64 from "effect/encoding/Base64";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { SecretBoxLive } from "../../src/wiring/secretBox";

const key = Base64.encode(new Uint8Array(32).fill(7));
const aad = { workspaceId: "ws", bookId: "book" };

const sealWith = (env: Record<string, string>) =>
  Effect.runPromiseExit(
    Effect.gen(function* () {
      const box = yield* SecretBox;
      return yield* box.seal(aad, Redacted.make("pw"));
    }).pipe(
      Effect.catchTag("SecretBoxError", (error) => Effect.succeed(error.reason)),
      Effect.provide(
        SecretBoxLive.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))),
      ),
    ),
  );

describe("SecretBoxLive config", () => {
  test("seals with a configured keyring", async () => {
    const exit = await sealWith({
      KVITBIT_SECRETS_KEYS: `k1:${key}`,
      KVITBIT_SECRETS_ACTIVE_KID: "k1",
    });
    expect(Exit.isSuccess(exit)).toBe(true);
  });

  test.each([{}, { KVITBIT_SECRETS_KEYS: "  " }])(
    "builds without a keyring and fails calls with no_key (%o)",
    async (env) => {
      const exit = await sealWith(env);
      expect(exit).toEqual(Exit.succeed("no_key"));
    },
  );

  test.each([
    ["missing active kid", { KVITBIT_SECRETS_KEYS: `k1:${key}` }, "KVITBIT_SECRETS_ACTIVE_KID"],
    [
      "active kid outside ring",
      { KVITBIT_SECRETS_KEYS: `k1:${key}`, KVITBIT_SECRETS_ACTIVE_KID: "k2" },
      "active kid k2",
    ],
    [
      "short key",
      { KVITBIT_SECRETS_KEYS: "k1:AAAA", KVITBIT_SECRETS_ACTIVE_KID: "k1" },
      "32 base64-encoded bytes",
    ],
  ])("fails the layer build (%s)", async (_label, env, marker) => {
    const exit = await sealWith(env);
    expect(Exit.isFailure(exit)).toBe(true);
    expect(String(exit)).toContain(marker);
  });
});
