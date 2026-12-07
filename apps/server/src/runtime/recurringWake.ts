/**
 * The `RecurringIssuanceWorkflow` body (core-ports 7.2). A wake keyed
 * `${scheduleId}:${occurrence}:${revision}` sleeps on the durable clock until the occurrence's
 * Prague midnight plus a margin, checks the schedule is still at its revision, then runs the
 * occurrence. A current wake never ends without issuing, so its key never blocks a later run.
 */
import { type RecurringWake, wakeDueAt } from "@kvitbit/core";
import { recurringJob } from "@kvitbit/core/runtime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Activity from "effect/workflow/Activity";
import { retryWakeStep, sleepUntil } from "./sleepUntil";

export const RecurringOutcome = Schema.Literals(["issued", "paused", "skipped", "superseded"]);
export type RecurringOutcome = typeof RecurringOutcome.Type;

/** The journaled "check": what to do, and when to look again if the wake was early. */
const WakeCheck = Schema.Struct({
  status: Schema.Literals(["Due", "Early", "Superseded"]),
  retryAtMs: Schema.Finite,
});

const check = (wake: RecurringWake, round: number) =>
  Activity.make({
    name: `check/${round}`,
    success: WakeCheck,
    execute: Effect.map(recurringJob.check(wake), (s) => ({
      status: s._tag,
      retryAtMs: s._tag === "Early" ? s.dueAtMs : 0,
    })).pipe(retryWakeStep, Effect.orDie),
  });

/** Sleeps until the occurrence is due; an early wake (clock skew) sleeps again. */
const awaitDue = Effect.fnUntraced(function* (wake: RecurringWake) {
  let dueAtMs = wakeDueAt(wake.occurrence);
  for (let round = 0; ; round += 1) {
    yield* sleepUntil(`wake/${round}`, dueAtMs);
    const checked = yield* check(wake, round);
    if (checked.status !== "Early") return checked.status;
    dueAtMs = checked.retryAtMs;
  }
});

const runOccurrence = (wake: RecurringWake) =>
  Activity.make({
    name: "run",
    success: RecurringOutcome,
    execute: recurringJob.run(wake.workspaceId, wake.scheduleId, wake.occurrence).pipe(
      Effect.map((res): RecurringOutcome => {
        switch (res.issue._tag) {
          case "Issued":
            return "issued";
          case "Paused":
            return "paused";
          default:
            return "skipped";
        }
      }),
      retryWakeStep,
      Effect.orDie,
    ),
  });

/** The workflow handler: wait, re-check the revision, run. */
export const runWake = (wake: RecurringWake) =>
  Effect.flatMap(awaitDue(wake), (status) =>
    status === "Superseded" ? Effect.succeed("superseded" as const) : runOccurrence(wake),
  );
