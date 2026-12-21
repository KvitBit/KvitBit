/**
 * Gated deploys of the `KvitbitFoundation` stack (`foundation.run.ts`).
 *
 * Before #869 the foundation resources lived in the `Kvitbit` stack's state. The first deploy
 * after the split moves their rows (same instance IDs, so no cloud resource changes identity)
 * into `KvitbitFoundation`, applies the foundation plan, and only then drops the moved rows from
 * `Kvitbit`, whose plan gate would otherwise see them as removals.
 */

import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as Alchemist from "alchemy/Alchemist";
import * as Stack from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import * as State from "alchemy/State";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import { foundationStateLayer, loadAlchemyFoundationConfig } from "../foundation.run";
import {
  declareKvitbitFoundationStack,
  KVITBIT_FOUNDATION_STACK_NAME,
  KVITBIT_STACK_NAME,
} from "./bootstrap";
import type { KvitbitStackConfig } from "./config";
import { gateFoundationPlan } from "./release/plan-gate";
import { failure } from "./release/support";

const settledStatuses = new Set(["created", "updated"]);

const rowAt = (state: State.StateService, stack: string, stage: string, fqn: string) =>
  state.get({ stack, stage, fqn }).pipe(Effect.mapError(() => failure(`Cannot read state ${fqn}`)));

const resourceRow = Effect.fn(function* (
  state: State.StateService,
  stack: string,
  stage: string,
  fqn: string,
) {
  const row = yield* rowAt(state, stack, stage, fqn);
  if (row === undefined) return;
  if (!State.isResourceState(row)) {
    return yield* failure(`State row ${stack}/${fqn} is not a resource`);
  }
  return row;
});

/** Whether `KvitbitFoundation` has completed a deploy at `stage`. */
export const foundationDeployed = Effect.fn(function* (state: State.StateService, stage: string) {
  const output = yield* state
    .getOutput({ stack: KVITBIT_FOUNDATION_STACK_NAME, stage })
    .pipe(Effect.mapError(() => failure("Cannot read the foundation stack output")));
  return output !== undefined && output !== null;
});

/**
 * Copies settled `Kvitbit` rows for foundation FQNs into `KvitbitFoundation`. Persisted
 * `downstream` edges are narrowed to foundation FQNs so the new stack never waits on workloads.
 */
export const copyFoundationRows = Effect.fn("Foundation.copyRows")(function* (
  state: State.StateService,
  stage: string,
  fqns: ReadonlyArray<string>,
) {
  const foundation = new Set(fqns);
  const copied: Array<string> = [];
  for (const fqn of fqns) {
    const legacy = yield* resourceRow(state, KVITBIT_STACK_NAME, stage, fqn);
    if (legacy === undefined) continue;
    const existing = yield* resourceRow(state, KVITBIT_FOUNDATION_STACK_NAME, stage, fqn);
    if (existing !== undefined) {
      if (existing.instanceId !== legacy.instanceId) {
        return yield* failure(`Both stacks claim different instances of ${fqn}`);
      }
      continue;
    }
    if (!settledStatuses.has(legacy.status)) {
      return yield* failure(`Cannot move ${fqn} while its state is '${legacy.status}'`);
    }
    yield* state
      .set({
        stack: KVITBIT_FOUNDATION_STACK_NAME,
        stage,
        fqn,
        value: { ...legacy, downstream: Arr.filter(legacy.downstream, (id) => foundation.has(id)) },
      })
      .pipe(Effect.mapError(() => failure(`Cannot write foundation state ${fqn}`)));
    copied.push(fqn);
  }
  return copied;
});

/** Drops `Kvitbit` rows that `KvitbitFoundation` now owns under the same instance ID. */
export const dropMovedRows = Effect.fn("Foundation.dropMovedRows")(function* (
  state: State.StateService,
  stage: string,
  fqns: ReadonlyArray<string>,
) {
  if (!(yield* foundationDeployed(state, stage))) {
    return yield* failure("Deploy the foundation stack before releasing workload state rows");
  }
  const dropped: Array<string> = [];
  for (const fqn of fqns) {
    const legacy = yield* resourceRow(state, KVITBIT_STACK_NAME, stage, fqn);
    if (legacy === undefined) continue;
    const owned = yield* resourceRow(state, KVITBIT_FOUNDATION_STACK_NAME, stage, fqn);
    if (owned?.instanceId !== legacy.instanceId) {
      return yield* failure(`Foundation does not own the workload instance of ${fqn}`);
    }
    yield* state
      .delete({ stack: KVITBIT_STACK_NAME, stage, fqn })
      .pipe(Effect.mapError(() => failure(`Cannot drop workload state ${fqn}`)));
    dropped.push(fqn);
  }
  return dropped;
});

/** FQNs the foundation program declares for `config`, compiled without state or providers. */
export const foundationFqns = Effect.fn("Foundation.fqns")(function* (config: KvitbitStackConfig) {
  const compiled = yield* Stack.Stack(
    KVITBIT_FOUNDATION_STACK_NAME,
    { state: State.inMemoryState(), providers: Layer.empty },
    declareKvitbitFoundationStack(config).pipe(Effect.orDie),
  ).pipe(Effect.provideService(Stage, config.stage), Effect.scoped);
  return Record.keys(compiled.resources);
});

const FoundationAction = Schema.Literals(["plan", "deploy"]);

// Each store holds its stage leases until it closes, and Alchemist takes the same leases to plan.
const withState = <A, E>(use: (state: State.StateService) => Effect.Effect<A, E>) =>
  Effect.flatten(State.State).pipe(
    Effect.flatMap(use),
    // @effect-diagnostics-next-line strictEffectProvide:off -- Closing the store releases its leases.
    Effect.provide(foundationStateLayer),
  );

const planAndApply = (stage: string, apply: boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const stack = yield* Alchemist.importStack("foundation.run.ts");
      const plan = yield* Alchemist.plan({
        operation: "deploy",
        stack,
        stage,
        envFile: "/dev/null",
      });
      yield* gateFoundationPlan(plan.native);
      if (apply) return yield* Effect.asVoid(Alchemist.apply(plan));
    }),
  );

const run = Effect.fn("Foundation.run")(function* (action: "plan" | "deploy") {
  const stackConfig = yield* loadAlchemyFoundationConfig.pipe(
    Effect.mapError(() => failure("Invalid foundation stack configuration")),
  );
  const stage = stackConfig.stage;
  const fqns = yield* foundationFqns(stackConfig);
  if (action === "plan") {
    if (!(yield* withState((state) => foundationDeployed(state, stage)))) {
      yield* Console.log(
        "KvitbitFoundation has no state yet; a deploy moves its rows from Kvitbit.",
      );
      return;
    }
    return yield* planAndApply(stage, false);
  }
  const copied = yield* withState((state) => copyFoundationRows(state, stage, fqns));
  yield* Console.log(`Moved ${copied.length} state rows into KvitbitFoundation.`);
  yield* planAndApply(stage, true);
  const dropped = yield* withState((state) => dropMovedRows(state, stage, fqns));
  yield* Console.log(`Released ${dropped.length} moved state rows from Kvitbit.`);
});

if (import.meta.main) {
  BunRuntime.runMain(
    Schema.decodeUnknownEffect(FoundationAction)(process.argv[2]).pipe(
      Effect.mapError(() => failure("Usage: foundation-deploy.ts <plan|deploy>")),
      Effect.flatMap(run),
      // @effect-diagnostics-next-line strictEffectProvide:off -- Foundation deploy entry point.
      Effect.provide(Alchemist.layer()),
      Effect.scoped,
    ),
  );
}
