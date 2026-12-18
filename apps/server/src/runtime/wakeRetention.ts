/**
 * Retention for settled exact-time wake executions (core-ports J3a). Each wake leaves its run,
 * activity and clock rows in `cluster_messages`/`cluster_replies`; without pruning they grow
 * every day. Effect's `MessageRetention` must not run on workflow entities, so only executions
 * whose stored run reply is final are cleared: a `Complete` result or a failed exit, never a
 * `Suspended` sleeper. Re-running a pruned key is safe: every wake re-checks its row first.
 *
 * Delegates all `cluster_*` SQL queries to `NeonClusterStorage`.
 */

import * as Arr from "effect/Array";
import * as MachineId from "effect/cluster/MachineId";
import * as Snowflake from "effect/cluster/Snowflake";
import * as Effect from "effect/Effect";
import type * as Workflow from "effect/workflow/Workflow";
import { resolveNeonClusterStorage } from "./neonClusterStorage";

/** Durable clocks are keyed by the execution id they wake (`ClusterWorkflowEngine` ClockEntity). */
const CLOCK_ENTITY_TYPE = "Workflow/-/DurableClock";
const PRUNE_BATCH_SIZE = 500;

/**
 * Deletes every settled execution of `workflow` whose final reply is older than
 * `completedBefore` (epoch ms), with its durable clock rows; returns the number pruned.
 */
export const pruneCompletedWorkflow = Effect.fn("pruneCompletedWorkflow")(function* (
  workflow: Workflow.Any,
  completedBefore: number,
) {
  const clusterStorage = yield* resolveNeonClusterStorage;
  const entityType = `Workflow/${workflow._tag}`;
  const boundSnowflake = String(
    Snowflake.make({ timestamp: completedBefore, machineId: MachineId.make(0), sequence: 0 }),
  );
  let pruned = 0;
  let batch = 0;
  do {
    const ids = yield* clusterStorage.findSettledWorkflowExecutions({
      entityType,
      boundSnowflake,
      limit: PRUNE_BATCH_SIZE,
    });
    batch = ids.length;
    if (Arr.isReadonlyArrayNonEmpty(ids)) {
      yield* clusterStorage.deleteWorkflowExecutions({
        entityType,
        clockEntityType: CLOCK_ENTITY_TYPE,
        executionIds: ids,
      });
    }
    pruned += batch;
  } while (batch === PRUNE_BATCH_SIZE);
  return pruned;
});
