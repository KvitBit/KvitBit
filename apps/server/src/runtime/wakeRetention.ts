/**
 * Retention for settled exact-time wake executions (core-ports J3a). Each wake leaves its run,
 * activity and clock rows in `cluster_messages`/`cluster_replies`; without pruning they grow
 * every day. Effect's `MessageRetention` must not run on workflow entities, so only executions
 * whose stored run reply is final are cleared: a `Complete` result or a failed exit, never a
 * `Suspended` sleeper. Re-running a pruned key is safe: every wake re-checks its row first.
 */

import * as Arr from "effect/Array";
import * as MachineId from "effect/cluster/MachineId";
import * as Snowflake from "effect/cluster/Snowflake";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Workflow from "effect/workflow/Workflow";

/** Durable clocks are keyed by the execution id they wake (`ClusterWorkflowEngine` ClockEntity). */
const CLOCK_ENTITY_TYPE = "Workflow/-/DurableClock";
const PRUNE_BATCH_SIZE = 500;

/**
 * Executions whose run request has a final-kind reply older than `bound` that settles the run.
 * The reply payload is Effect's encoded exit of `Workflow.Result`: `Success` wrapping
 * `{_tag: "Complete" | "Suspended"}`, or a failed exit (a defect, or an undecodable payload).
 */
const settledExecutions = (sql: SqlClient.SqlClient, entityType: string, bound: string) =>
  sql<{ readonly entity_id: string }>`
    SELECT DISTINCT m.entity_id
    FROM cluster_messages m
    JOIN cluster_replies r ON r.request_id = m.id AND r.kind = 0
    WHERE m.entity_type = ${entityType}
    AND m.tag = 'run'
    AND m.processed = TRUE
    AND r.id < ${bound}::bigint
    AND (
      r.payload::jsonb ->> '_tag' <> 'Success'
      OR r.payload::jsonb #>> '{value,_tag}' = 'Complete'
    )
    LIMIT ${PRUNE_BATCH_SIZE}
  `;

const clearExecutions = (
  sql: SqlClient.SqlClient,
  entityType: string,
  executionIds: Arr.NonEmptyReadonlyArray<string>,
) =>
  sql.withTransaction(
    sql`
      DELETE FROM cluster_replies WHERE request_id IN (
        SELECT id FROM cluster_messages
        WHERE entity_type IN (${entityType}, ${CLOCK_ENTITY_TYPE})
        AND ${sql.in("entity_id", executionIds)}
      )
    `.pipe(
      Effect.andThen(sql`
        DELETE FROM cluster_messages
        WHERE entity_type IN (${entityType}, ${CLOCK_ENTITY_TYPE})
        AND ${sql.in("entity_id", executionIds)}
      `),
    ),
  );

/**
 * Deletes every settled execution of `workflow` whose final reply is older than
 * `completedBefore` (epoch ms), with its durable clock rows; returns the number pruned.
 */
export const pruneCompletedWorkflow = Effect.fn("pruneCompletedWorkflow")(function* (
  workflow: Workflow.Any,
  completedBefore: number,
) {
  const sql = (yield* SqlClient.SqlClient).withoutTransforms();
  const entityType = `Workflow/${workflow._tag}`;
  const bound = String(
    Snowflake.make({ timestamp: completedBefore, machineId: MachineId.make(0), sequence: 0 }),
  );
  let pruned = 0;
  let batch = 0;
  do {
    const rows = yield* settledExecutions(sql, entityType, bound);
    batch = rows.length;
    const ids = Arr.map(rows, (row) => row.entity_id);
    if (Arr.isReadonlyArrayNonEmpty(ids)) yield* clearExecutions(sql, entityType, ids);
    pruned += batch;
  } while (batch === PRUNE_BATCH_SIZE);
  return pruned;
});
