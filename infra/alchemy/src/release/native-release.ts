import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as Alchemist from "alchemy/Alchemist";
import * as Effect from "effect/Effect";
import { gateNativeDeploymentPlan } from "./plan-gate";
import { releaseConfigurationFingerprint } from "./replay-config";
import { failure } from "./support";

const run = Effect.fn(function* (args: readonly string[]) {
  const [action, stage, expected] = args;
  const fingerprint = yield* releaseConfigurationFingerprint();
  if (action === "seal") {
    process.stdout.write(`${fingerprint}\n`);
    return;
  }
  if (fingerprint !== expected) {
    return yield* failure("Effective release configuration differs from the stored manifest");
  }
  if (action === "verify") return;
  if ((action !== "plan" && action !== "apply") || stage === undefined) {
    return yield* failure("Invalid native release command");
  }
  const stack = yield* Alchemist.importStack("alchemy.run.ts");
  return yield* executeReleasePlan(stack, stage, action === "apply");
});

export const executeReleasePlan = Effect.fn(function* <A, R>(
  stack: Alchemist.ConfiguredStack<A, R>,
  stage: string,
  apply: boolean,
) {
  const plan = yield* Alchemist.plan({
    operation: "deploy",
    stack,
    stage,
    envFile: "/dev/null",
  });
  yield* gateNativeDeploymentPlan(plan.native);
  if (apply) return yield* Effect.asVoid(Alchemist.apply(plan));
});

if (import.meta.main) {
  BunRuntime.runMain(
    run(process.argv.slice(2)).pipe(
      // @effect-diagnostics-next-line strictEffectProvide:off -- Native release entry point.
      Effect.provide(Alchemist.layer()),
      Effect.scoped,
    ),
  );
}
