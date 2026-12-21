/**
 * Gated deploys of the `KvitbitFoundation` stack (`foundation.run.ts`).
 *
 * Before #869 the foundation resources lived in the `Kvitbit` stack's state. The first deploy
 * after the split moves their rows (same instance IDs, so no cloud resource changes identity)
 * into `KvitbitFoundation`, applies the foundation plan, and only then drops the moved rows from
 * `Kvitbit`, whose plan gate would otherwise see them as removals.
 *
 * Edge resources went the other way: the foundation declared them until they moved back to the
 * workload, whose edge-activation gate retires them. Their rows return to `Kvitbit` before the
 * foundation plans, so its gate never sees them as removals.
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
  workloadEdgeFqns,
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

/**
 * Moves `KvitbitFoundation` rows for workload-owned FQNs to `Kvitbit` without touching the cloud
 * resource. A row the workload already holds wins: both name the same IAM binding or API.
 */
export const handBackWorkloadRows = Effect.fn("Foundation.handBackWorkloadRows")(function* (
  state: State.StateService,
  stage: string,
  fqns: ReadonlyArray<string>,
) {
  const handed: Array<string> = [];
  for (const fqn of fqns) {
    const owned = yield* resourceRow(state, KVITBIT_FOUNDATION_STACK_NAME, stage, fqn);
    if (owned === undefined) continue;
    if (!settledStatuses.has(owned.status)) {
      return yield* failure(`Cannot hand back ${fqn} while its state is '${owned.status}'`);
    }
    if ((yield* resourceRow(state, KVITBIT_STACK_NAME, stage, fqn)) === undefined) {
      yield* state
        .set({ stack: KVITBIT_STACK_NAME, stage, fqn, value: { ...owned, downstream: [] } })
        .pipe(Effect.mapError(() => failure(`Cannot write workload state ${fqn}`)));
    }
    yield* state
      .delete({ stack: KVITBIT_FOUNDATION_STACK_NAME, stage, fqn })
      .pipe(Effect.mapError(() => failure(`Cannot release foundation state ${fqn}`)));
    handed.push(fqn);
  }
  return handed;
});

/** Foundation rows that a deploy hands back to the workload before it plans. */
export const pendingHandBack = Effect.fn("Foundation.pendingHandBack")(function* (
  state: State.StateService,
  stage: string,
  fqns: ReadonlyArray<string>,
) {
  const pending: Array<string> = [];
  for (const fqn of fqns) {
    if ((yield* resourceRow(state, KVITBIT_FOUNDATION_STACK_NAME, stage, fqn)) !== undefined) {
      pending.push(fqn);
    }
  }
  return pending;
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

type StateAccess = <A, E>(
  use: (state: State.StateService) => Effect.Effect<A, E>,
) => Effect.Effect<A, E>;

/**
 * Deploy order: the plan must see every moved row in its owning stack, so rows move in both
 * directions before `apply` plans, and moved workload rows are released only after it applies.
 */
export const deployFoundation = Effect.fn("Foundation.deploy")(function* <E, R>(
  withStore: StateAccess,
  stage: string,
  owned: { readonly fqns: ReadonlyArray<string>; readonly edgeFqns: ReadonlyArray<string> },
  apply: Effect.Effect<void, E, R>,
) {
  const copied = yield* withStore((state) => copyFoundationRows(state, stage, owned.fqns));
  yield* Console.log(`Moved ${copied.length} state rows into KvitbitFoundation.`);
  const handed = yield* withStore((state) => handBackWorkloadRows(state, stage, owned.edgeFqns));
  yield* Console.log(`Handed ${handed.length} edge state rows back to Kvitbit.`);
  yield* apply;
  const dropped = yield* withStore((state) => dropMovedRows(state, stage, owned.fqns));
  yield* Console.log(`Released ${dropped.length} moved state rows from Kvitbit.`);
});

// A plan cannot move state rows, so it waits for the deploy that moves them.
const planOnly = Effect.fn("Foundation.plan")(function* (
  stage: string,
  edgeFqns: ReadonlyArray<string>,
) {
  if (!(yield* withState((state) => foundationDeployed(state, stage)))) {
    return yield* Console.log(
      "KvitbitFoundation has no state yet; a deploy moves its rows from Kvitbit.",
    );
  }
  const pending = yield* withState((state) => pendingHandBack(state, stage, edgeFqns));
  if (pending.length > 0) {
    return yield* Console.log(
      `KvitbitFoundation still holds workload rows (${Arr.join(pending, ", ")}); a deploy hands them back to Kvitbit before planning.`,
    );
  }
  return yield* planAndApply(stage, false);
});

const run = Effect.fn("Foundation.run")(function* (action: "plan" | "deploy") {
  const stackConfig = yield* loadAlchemyFoundationConfig.pipe(
    Effect.mapError(() => failure("Invalid foundation stack configuration")),
  );
  const stage = stackConfig.stage;
  const fqns = yield* foundationFqns(stackConfig);
  const edgeFqns = workloadEdgeFqns(stackConfig);
  if (Arr.some(edgeFqns, (fqn) => fqns.includes(fqn))) {
    return yield* failure("The foundation declares a workload-owned edge resource");
  }
  if (action === "plan") return yield* planOnly(stage, edgeFqns);
  return yield* deployFoundation(withState, stage, { fqns, edgeFqns }, planAndApply(stage, true));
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
