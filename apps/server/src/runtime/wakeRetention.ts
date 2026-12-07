/**
 * Retention for completed exact-time wake executions (core-ports J3a). Each wake leaves its run,
 * activity and clock rows in `cluster_messages`/`cluster_replies`; without pruning they grow
 * every day. Effect's `MessageRetention` must not run on workflow entities, so an execution is
 * cleared only after `WorkflowEngine.poll` reports it `Complete` (never a suspended sleeper).
 * Re-running a pruned key is safe: every wake re-checks its row before acting.
 */
import * as MachineId from "effect/cluster/MachineId";
import * as Snowflake from "effect/cluster/Snowflake";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Workflow from "effect/workflow/Workflow";
import * as WorkflowEngine from "effect/workflow/WorkflowEngine";

/** Durable clocks are keyed by the execution id they wake (`ClusterWorkflowEngine` ClockEntity). */
const CLOCK_ENTITY_TYPE = "Workflow/-/DurableClock";
const PRUNE_BATCH_SIZE = 500;

const isComplete = (result: Option.Option<Workflow.Result<unknown, unknown>>) =>
  Option.isSome(result) && result.value._tag === "Complete";

/** Execution ids whose run request has a final-kind reply older than `bound`, skipping known sleepers. */
const candidates = (sql: SqlClient.SqlClient, entityType: string, bound: string, after: string) =>
  sql<{ readonly entity_id: string }>`
    SELECT DISTINCT m.entity_id
    FROM cluster_messages m
    JOIN cluster_replies r ON r.request_id = m.id AND r.kind = 0
    WHERE m.entity_type = ${entityType}
    AND m.tag = 'run'
    AND m.processed = TRUE
    AND r.id < ${bound}::bigint
    AND m.entity_id > ${after}
    ORDER BY m.entity_id
    LIMIT ${PRUNE_BATCH_SIZE}
  `;

const clearExecution = (sql: SqlClient.SqlClient, entityType: string, executionId: string) =>
  sql.withTransaction(
    sql`
      DELETE FROM cluster_replies WHERE request_id IN (
        SELECT id FROM cluster_messages
        WHERE entity_type IN (${entityType}, ${CLOCK_ENTITY_TYPE}) AND entity_id = ${executionId}
      )
    `.pipe(
      Effect.andThen(sql`
        DELETE FROM cluster_messages
        WHERE entity_type IN (${entityType}, ${CLOCK_ENTITY_TYPE}) AND entity_id = ${executionId}
      `),
    ),
  );

/** Clears one completed execution; returns whether it was pruned. */
const pruneExecution = Effect.fn("pruneExecution")(function* <
  N extends string,
  P extends Workflow.AnyStructSchema,
  S extends Schema.Top,
  E extends Schema.Top,
>(workflow: Workflow.Workflow<N, P, S, E>, executionId: string) {
  const engine = yield* WorkflowEngine.WorkflowEngine;
  const sql = (yield* SqlClient.SqlClient).withoutTransforms();
  const result = yield* engine.poll(workflow, executionId);
  if (!isComplete(result)) return false;
  yield* clearExecution(sql, `Workflow/${workflow._tag}`, executionId);
  return true;
});

/**
 * Deletes every completed execution of `workflow` whose final reply is older than
 * `completedBefore` (epoch ms), with its durable clock rows; returns the number pruned. Keyset
 * batches keep suspended sleepers from stalling the scan.
 */
export const pruneCompletedWorkflow = Effect.fn("pruneCompletedWorkflow")(function* <
  N extends string,
  P extends Workflow.AnyStructSchema,
  S extends Schema.Top,
  E extends Schema.Top,
>(workflow: Workflow.Workflow<N, P, S, E>, completedBefore: number) {
  const sql = (yield* SqlClient.SqlClient).withoutTransforms();
  const bound = String(
    Snowflake.make({ timestamp: completedBefore, machineId: MachineId.make(0), sequence: 0 }),
  );
  let after = "";
  let pruned = 0;
  let batch = 0;
  do {
    const rows = yield* candidates(sql, `Workflow/${workflow._tag}`, bound, after);
    batch = rows.length;
    for (const row of rows) {
      const cleared = yield* pruneExecution(workflow, row.entity_id);
      if (cleared) pruned += 1;
      after = row.entity_id;
    }
  } while (batch === PRUNE_BATCH_SIZE);
  return pruned;
});
