/**
 * The `ImportSessionWorkflow` (ADR 0019), keyed `sessionId:wake`. Each round is one journaled step
 * of the session's worker. Every fact lives in the session's rows, so a replayed or repeated step is
 * harmless, and a run that gives up leaves the session for the next read or the daily safety net.
 */
import type { ImportSessionWake } from "@kvitbit/core";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Activity from "effect/workflow/Activity";
import * as DurableClock from "effect/workflow/DurableClock";
import * as Workflow from "effect/workflow/Workflow";
import { stepSession } from "../imports/sessions/run";

export const ImportSessionWorkflow = Workflow.make("kvitbit/ImportSession", {
  payload: {
    workspaceId: WorkspaceId,
    sessionId: Schema.String,
    wake: Schema.Finite,
  },
  idempotencyKey: ({ sessionId, wake }) => `${sessionId}:${wake}`,
  success: Schema.Literals(["done", "gave_up"]),
});

const Step = Schema.Union([
  Schema.TaggedStruct("Done", {}),
  Schema.TaggedStruct("Again", {}),
  Schema.TaggedStruct("Wait", { seconds: Schema.Finite, lease: Schema.String }),
  /** The database or another dependency did not answer, or the run lost its lease. */
  Schema.TaggedStruct("Failed", {}),
]);
type Step = typeof Step.Type;

/** About four hours of backoff in all, then the daily safety net takes over. */
const MAX_FAILURES = 24;
const MAX_BACKOFF_SECONDS = 15 * 60;
const backoffSeconds = (failures: number): number =>
  Math.min(MAX_BACKOFF_SECONDS, 5 * 2 ** (failures - 1));

const step = (wake: ImportSessionWake, round: number, lease: string | null) =>
  Activity.make({
    name: `step/${round}`,
    success: Step,
    execute: SqlClient.SqlClient.pipe(
      Effect.flatMap((sql) => stepSession(sql, wake, lease)),
      Effect.catchCause(
        (cause): Effect.Effect<Step> =>
          Cause.hasInterrupts(cause)
            ? Effect.interrupt
            : // The attempt's own diagnostics carry the class of the failure. A cause can quote data.
              Effect.logWarning("An import session step failed").pipe(
                Effect.annotateLogs({ round }),
                Effect.as({ _tag: "Failed" }),
              ),
      ),
    ),
  });

const pause = (round: number, seconds: number) =>
  DurableClock.sleep({
    name: `wait/${round}`,
    duration: Duration.seconds(seconds),
    // Short looks stay in memory; a longer wait must survive the worker.
    inMemoryThreshold: Duration.seconds(10),
  });

/** The workflow handler: steps until the session needs nobody or somebody else. */
const runImportSession = Effect.fn("ImportSessionWorkflow.run")(function* (
  wake: ImportSessionWake,
) {
  let lease: string | null = null;
  let failures = 0;
  for (let round = 0; ; round += 1) {
    const result: Step = yield* step(wake, round, lease);
    if (result._tag === "Done") return "done" as const;
    lease = result._tag === "Wait" ? result.lease : null;
    failures = result._tag === "Failed" ? failures + 1 : 0;
    if (failures > MAX_FAILURES) return "gave_up" as const;
    if (result._tag === "Wait") yield* pause(round, result.seconds);
    if (result._tag === "Failed") yield* pause(round, backoffSeconds(failures));
  }
});

export const ImportSessionWorkflowLive = ImportSessionWorkflow.toLayer(runImportSession);
