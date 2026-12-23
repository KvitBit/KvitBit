import type { ImportEvent } from "@kvitbit/adapters/importers";
import type { ImportStatus } from "@kvitbit/api-contract";
import type { CoreError } from "@kvitbit/domain/contract";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { compact } from "../http/conventions";

type Status = typeof ImportStatus.Type;
export type State = Status["state"];
export interface Failure {
  phase?: "finalization";
  failureClass: string;
  retryAfterSeconds?: number;
  reason: string;
}
export const classify = (error: CoreError): Failure => {
  const failureClass = error._tag;
  switch (error._tag) {
    case "Conflict":
      return { failureClass, reason: error.reason };
    case "Invalid":
      return { failureClass, reason: error.issues[0].code };
    case "Unavailable":
      return {
        failureClass,
        reason: error.dependency,
        ...compact({ retryAfterSeconds: error.retryAfterSeconds }),
      };
    case "Forbidden":
      return { failureClass, reason: "forbidden" };
    case "NotFound":
      return { failureClass, reason: "not_found" };
  }
};
export const failureOf = (cause: Cause.Cause<CoreError>): Failure => {
  const error = Cause.findErrorOption(cause);
  if (Option.isSome(error)) return classify(error.value);
  return {
    failureClass: "Unexpected",
    reason: Cause.hasInterrupts(cause) ? "interrupted" : "unknown",
  };
};
const empty = () => ({
  selected: 0,
  fulfilled: 0,
  skipped: 0,
  blocked: 0,
  stopped: 0,
  pending: 0,
  inProgress: 0,
});
type Counts = ReturnType<typeof empty>;
const countItem = (counts: Counts, disposition: ImportEvent["disposition"]) => {
  counts.selected++;
  counts[disposition === "in_progress" ? "inProgress" : disposition]++;
};
export interface Evidence extends ImportEvent {
  readonly generated?: number;
  readonly proved?: boolean;
}
const guidance = (state: State, unknown: number, issues: number): Status["action"] => {
  if (state === "running" || state === "prepared") return "wait";
  if (unknown > 0 || state === "unresolved") return "reconcile";
  if (state === "completed") return issues > 0 ? "review" : "done";
  return "support";
};
const createsRecord = (operation: string | undefined) =>
  operation === "contact.save" ||
  operation === "document.import" ||
  operation === "document.issue" ||
  operation === "expense.record" ||
  operation === "payment.record";
interface Effects {
  created: number;
  committed: number;
  matched: number;
  replayed: number;
  unknown: number;
  lastConfirmed?: string;
}
const confirm = (totals: Effects, event: Evidence, active?: Evidence) => {
  const operation = event.operation ?? active?.operation;
  totals.committed++;
  const base = createsRecord(operation) ? 1 : 0;
  totals.created +=
    active?.proved === true ? base + (active.generated ?? 0) : (event.created ?? base);
  if (operation !== undefined) totals.lastConfirmed = operation;
};
const accountResult = (totals: Effects, event: Evidence, active?: Evidence) => {
  if (event.effect === "matched") totals.matched++;
  if (event.effect === "replayed") totals.replayed++;
  if (event.effect === "unknown" && active?.key !== undefined && active.proved !== true)
    totals.unknown++;
  if (event.effect === "committed" || active?.proved === true) confirm(totals, event, active);
};
const operationTotals = (events: readonly Evidence[], finalizing: boolean) => {
  const totals: Effects = { created: 0, committed: 0, matched: 0, replayed: 0, unknown: 0 };
  let active: Evidence | undefined;
  let step: Evidence | undefined;
  for (const event of events) {
    if (event.operation !== undefined) step = event;
    if (event.effect === undefined) continue;
    if (event.effect === "started") {
      active = event;
      continue;
    }
    accountResult(totals, event, active);
    active = undefined;
  }
  if (active?.proved === true) confirm(totals, active, active);
  else if (active?.key !== undefined) totals.unknown++;
  return {
    ...totals,
    ...(finalizing
      ? { operation: "import.finalize" }
      : compact({
          operation: step?.operation,
          itemKind: step?.kind,
          itemOrdinal: step?.ordinal,
        })),
  };
};
export const summarize = ({
  meta,
  events,
}: {
  meta: Pick<
    Status,
    | "phase"
    | "warnings"
    | "state"
    | "reference"
    | "attemptId"
    | "predecessor"
    | "updatedAt"
    | "failureClass"
    | "reason"
    | "parserRejections"
    | "retryAfterSeconds"
  >;
  events: readonly Evidence[];
}): Status => {
  const byKind = { contact: empty(), document: empty(), expense: empty(), payment: empty() };
  const totals = empty();
  const items = new Map<string, Evidence>();
  for (const event of events) items.set(`${event.kind}:${event.ordinal}`, event);
  const effects = operationTotals(events, meta.phase === "finalization");
  const skips = new Map<string, number>();
  for (const item of items.values()) {
    if (item.disposition === "skipped" && item.reason !== undefined)
      skips.set(item.reason, (skips.get(item.reason) ?? 0) + 1);
    const disposition =
      meta.state === "stopped" && item.disposition === "in_progress" ? "stopped" : item.disposition;
    countItem(totals, disposition);
    countItem(byKind[item.kind], disposition);
  }
  return {
    ...meta,
    ...totals,
    byKind,
    ...effects,
    skipReasons: Array.from(skips, ([reason, count]) => ({ reason, count })),
    action:
      meta.failureClass === "Conflict" && effects.unknown === 0
        ? "review"
        : guidance(
            meta.state,
            effects.unknown,
            totals.blocked + totals.skipped + (meta.parserRejections ?? 0),
          ),
  };
};
