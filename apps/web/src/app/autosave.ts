/**
 * Web bridge for the ui-port autosave machine (`@kvitbit/ui-port/view-models` `Autosave`). Pages
 * keep `AutosaveModel` in their Model, run each step's directive with `autosaveCommands`, and feed
 * write results and outbox reads back through the helpers below.
 */

import { Command } from "@effect/ui";
import type { IntentKind, WriteValue } from "@kvitbit/ui-port/local";
import {
  Autosave,
  type AutosaveDirective,
  type AutosaveGate,
  type AutosaveHoldReason,
  AutosaveSchema,
  type AutosaveWriteOutcome,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import { Failure, type WriteHandlers } from "./api";
import type { PageCommand } from "./commands";
import type { PendingEdit } from "./pending";

/** The autosave field of a page Model; failures carry the page's `Failure`. */
export const AutosaveModel = AutosaveSchema(Failure);
export type AutosaveModel = Autosave<Failure>;

/** A write outcome inside a page Message. */
export const AutosaveOutcome = Schema.Union([
  Schema.TaggedStruct("Confirmed", {}),
  Schema.TaggedStruct("Queued", { intentId: Schema.optional(Schema.String) }),
  Schema.TaggedStruct("PendingSync", {}),
  Schema.TaggedStruct("Stale", {}),
  Schema.TaggedStruct("Failed", { error: Failure }),
]);
export type AutosaveOutcome = AutosaveWriteOutcome<Failure>;

/** The outbox rows an editor's writes queue behind: one record's edits, or a singleton's kinds. */
export type AutosaveTarget =
  | { readonly _tag: "Record"; readonly id: string }
  | { readonly _tag: "Kinds"; readonly kinds: ReadonlyArray<IntentKind> };

export interface AutosaveRun<M> {
  /** Names the debounce timer; a newer schedule under the same name replaces the older one. */
  readonly timer: string;
  readonly due: (seq: number) => M;
  /** Sends the current draft; its result message carries `seq` back to `Autosave.settle`. */
  readonly write: (seq: number) => PageCommand<M>;
}

const autosaveCommandsImpl = <M>(
  directive: AutosaveDirective,
  run: AutosaveRun<M>,
): ReadonlyArray<PageCommand<M>> => {
  switch (directive._tag) {
    case "Schedule":
      return [debounceCommand(run.timer, directive.delayMs, run.due(directive.seq))];
    case "Write":
      return [run.write(directive.seq)];
    case "None":
      return [];
  }
};

/** The commands for one autosave step: a debounce timer, a write, or nothing. */
export const autosaveCommands: {
  <M>(run: AutosaveRun<M>): (directive: AutosaveDirective) => ReadonlyArray<PageCommand<M>>;
  <M>(directive: AutosaveDirective, run: AutosaveRun<M>): ReadonlyArray<PageCommand<M>>;
} = Fn.dual(2, autosaveCommandsImpl);

/**
 * A failed write as the machine sees it: PendingSync waits for the outbox to drain, a stale
 * revision (412, Conflict{revision_changed}) waits for Reload, anything else offers Retry.
 */
export const autosaveFailure = (failure: Failure): AutosaveOutcome => {
  if (failure.tag === "PendingSync") return { _tag: "PendingSync" };
  return failure.staleRevision ? { _tag: "Stale" } : { _tag: "Failed", error: failure };
};

/**
 * `queuedWrite` handlers for an autosave write. `confirmed` gets the server's value (the page
 * applies it and settles `Confirmed`); queued and failed writes settle with their outcome.
 * `queuedWrite` still withdraws a 412 or refused intent, so it never wedges the aggregate.
 */
export const autosaveHandlers = <K extends IntentKind, M>(on: {
  readonly confirmed: (value: WriteValue<K>) => M;
  readonly settled: (outcome: AutosaveOutcome) => M;
}): WriteHandlers<K, M> => ({
  confirmed: on.confirmed,
  queued: (edit) => on.settled({ _tag: "Queued", intentId: edit.intentId }),
  failed: (failure) => on.settled(autosaveFailure(failure)),
});

/**
 * Why the next write must wait (replaces `saveUnlessPending` and `pendingBlocksEdit`): a row this
 * editing session did not queue, or one that waits on the user. Own queued rows chain behind the
 * outbox FIFO and never hold. `null` means the write may go.
 */
export const pendingHoldReason: {
  (
    pending: ReadonlyArray<PendingEdit>,
    target: AutosaveTarget,
  ): (state: AutosaveModel) => AutosaveHoldReason | null;
  (
    state: AutosaveModel,
    pending: ReadonlyArray<PendingEdit>,
    target: AutosaveTarget,
  ): AutosaveHoldReason | null;
} = Fn.dual(
  3,
  (state: AutosaveModel, pending: ReadonlyArray<PendingEdit>, target: AutosaveTarget) =>
    Autosave.holdReason(state, autosavePending(pending, target)),
);

/** The gate a step checks: the draft's validity and the target's outbox rows. */
export const autosaveGate = (options: {
  readonly valid: boolean;
  readonly hint?: string | undefined;
  readonly pending: ReadonlyArray<PendingEdit>;
  readonly target: AutosaveTarget;
}): AutosaveGate => ({
  valid: options.valid,
  hint: options.hint,
  pending: autosavePending(options.pending, options.target),
});

/** The page's pending edits that belong to `target`. */
export const autosavePending: {
  (target: AutosaveTarget): (pending: ReadonlyArray<PendingEdit>) => ReadonlyArray<PendingEdit>;
  (pending: ReadonlyArray<PendingEdit>, target: AutosaveTarget): ReadonlyArray<PendingEdit>;
} = Fn.dual(2, (pending: ReadonlyArray<PendingEdit>, target: AutosaveTarget) =>
  Arr.filter(pending, (edit) =>
    target._tag === "Record" ? edit.targetId === target.id : target.kinds.includes(edit.kind),
  ),
);

const debounceCommand = <M>(name: string, ms: number, message: M): PageCommand<M> =>
  Command.make(name, { args: {}, mode: "switch" }, () =>
    Effect.as(Effect.sleep(ms), message),
  ).make();
