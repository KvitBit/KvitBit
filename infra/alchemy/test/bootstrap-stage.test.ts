import { expect, test } from "bun:test";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as State from "alchemy/State";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { declareKvitbitFoundationStack, KVITBIT_FOUNDATION_STACK_NAME } from "../src/bootstrap";
import { loadFoundationStackConfig } from "../src/config";

test("foundation stack rejects a staging config for the Alchemy prod stage before inspecting state", async () => {
  const config = await Effect.runPromise(
    loadFoundationStackConfig.pipe(
      Effect.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnv({
            env: { KVITBIT_STAGE: "staging" },
          }),
        ),
      ),
    ),
  );
  let inspectedState = false;
  const state = Layer.succeed(
    State.State,
    Effect.suspend(() => {
      inspectedState = true;
      return State.InMemoryService();
    }),
  );
  const stack = Stack(
    KVITBIT_FOUNDATION_STACK_NAME,
    { state, providers: Layer.empty },
    declareKvitbitFoundationStack(config).pipe(Effect.orDie),
  );
  const compiled = stack.pipe(
    Effect.scoped,
    Effect.provideService(Stage, "prod"),
    Effect.runPromise,
  );
  await expect(compiled).rejects.toMatchObject({
    _tag: "StackStageMismatchError",
    alchemyStage: "prod",
    configStage: "staging",
  });
  expect(inspectedState).toBe(false);
});
