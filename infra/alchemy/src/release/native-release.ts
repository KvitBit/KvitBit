import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as Alchemist from "alchemy/Alchemist";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import { gateNativeAdoptionPlan, gateNativeDeploymentPlan } from "./plan-gate";
import { DirectDatabaseBinding, releaseConfigurationFingerprint } from "./replay-config";
import { failure } from "./support";

const run = Effect.fn(function* (args: readonly string[]) {
  const binding = args[4];
  if (binding !== "shared" && binding !== "runner-only") {
    return yield* failure("Invalid release database binding");
  }
  return yield* execute(args).pipe(Effect.provideService(DirectDatabaseBinding, binding));
});

const execute = Effect.fn(function* (args: readonly string[]) {
  const [action, stage, expected, targetProvider] = args;
  const fingerprint = yield* releaseConfigurationFingerprint();
  if (action === "seal") {
    yield* Console.log(fingerprint);
    return;
  }
  if (fingerprint !== expected) {
    return yield* failure("Effective release configuration differs from the stored manifest");
  }
  if (action === "verify") return;
  if ((action !== "plan" && action !== "apply" && action !== "adopt") || stage === undefined) {
    return yield* failure("Invalid native release command");
  }
  const stack = yield* Alchemist.importStack("alchemy.run.ts");
  return yield* executeReleasePlan(
    stack,
    stage,
    action !== "plan",
    action === "adopt",
    targetProvider === "cloudflare" || targetProvider === "gcp" ? targetProvider : undefined,
  );
});

export const executeReleasePlan = Effect.fn(function* <A, R>(
  stack: Alchemist.ConfiguredStack<A, R>,
  stage: string,
  apply: boolean,
  adopting = false,
  edgeActivation?: "cloudflare" | "gcp",
) {
  const plan = yield* Alchemist.plan({
    operation: "deploy",
    adopt: adopting,
    stack,
    stage,
    envFile: "/dev/null",
  });
  yield* adopting
    ? gateNativeAdoptionPlan(plan.native)
    : gateNativeDeploymentPlan(plan.native, edgeActivation);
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
