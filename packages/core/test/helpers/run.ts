/** Runners for one-line tests. */
import type { Caller } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as EffectFunction from "effect/Function";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import type { TestCoreOptions, TestCoreServices } from "../../src/testing";
import { TestCore } from "../../src/testing";
import { TestCaller } from "./callerContext";
import { TEST_NOW } from "./runTest";

export { asCaller, runTest, TEST_NOW, withoutStackTrace } from "./runTest";

/**
 * Runs `effect` as `caller` on a fresh `TestCore` (all nine modules on real layers over memory
 * ports and fakes) and a TestClock at `TEST_NOW`. `options` seed the registry records and CNB
 * fixings (`InMemoryPortsOptions`) and the directory users. Every fake control is reachable
 * from `effect`: `StartedDeliveries` (delivery jobs), `CaptureEmailSender`,
 * `CaptureInvitationDelivery`, `FakeExportWorkflow`, `FakeReportPdfRenderer`,
 * `DocumentFixtures.renders`, `MemoryBlobStorage`; move time with `TestClock.adjust`.
 */
export const runCore: {
  <A, E>(
    effect: Effect.Effect<A, E, TestCoreServices | TestCaller>,
    options?: TestCoreOptions,
  ): (caller: Caller) => Promise<Exit.Exit<A, E>>;
  <A, E>(
    caller: Caller,
    effect: Effect.Effect<A, E, TestCoreServices | TestCaller>,
    options?: TestCoreOptions,
  ): Promise<Exit.Exit<A, E>>;
} = EffectFunction.dual(
  (args) => !Effect.isEffect(args[0]),
  <A, E>(
    caller: Caller,
    effect: Effect.Effect<A, E, TestCoreServices | TestCaller>,
    options: TestCoreOptions = {},
  ): Promise<Exit.Exit<A, E>> =>
    TestClock.setTime(TEST_NOW).pipe(
      Effect.andThen(effect),
      Effect.provideService(TestCaller, caller),
      Effect.provide(Layer.merge(TestCore(options), TestClock.layer())),
      Effect.runPromiseExit,
    ),
);
