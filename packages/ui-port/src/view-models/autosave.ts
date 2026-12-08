/**
 * Autosave for editors without Save and Cancel (ADR-0014 local-first writes). The machine is pure:
 * each step returns the next state and one directive (schedule a timer, start a write), and the
 * Web and Mobile bridges run the directive and feed timers, write outcomes and outbox reads back.
 *
 * The write error type is a parameter so this module does not depend on the api area's
 * `UiError`; bridges instantiate it with their failure shape.
 */

import * as Arr from "effect/Array";
import * as Schema from "effect/Schema";

import type { MessageKey } from "../i18n";

/** `debounced` saves after a pause; `blurOnly` (sensitive settings) saves only on `flush`. */
export type AutosaveMode = "debounced" | "blurOnly";

/** Text inputs wait for a typing pause; selects, toggles and chips save almost at once. */
export type AutosaveInput = "text" | "discrete";

export const AUTOSAVE_DELAY_MS = {
  text: 1200,
  discrete: 150,
} satisfies { readonly [I in AutosaveInput]: number };

/** An outbox row of the edited aggregate, as the bridge read it. */
export interface AutosavePendingRow {
  readonly intentId: string;
  /** Stale, Blocked, Unconfirmed or NeedsSignIn: waits on the user and never drains by itself. */
  readonly attention: boolean;
}

/** What a commit checks: the current draft and every outbox row of the edited aggregate. */
export interface AutosaveGate {
  /** The draft decodes and passes the client rules. */
  readonly valid: boolean;
  /** Shown with `ValidationError`, e.g. the first issue's message key. */
  readonly hint?: string | undefined;
  readonly pending: ReadonlyArray<AutosavePendingRow>;
}

/** How a write ended, as the bridge maps its transport or LocalStore result. */
export type AutosaveWriteOutcome<E> =
  | { readonly _tag: "Confirmed" }
  /** Accepted into the outbox (offline or a slow drain); already durable on the device. */
  | { readonly _tag: "Queued"; readonly intentId?: string | undefined }
  /** An online-only write refused because the aggregate has undrained outbox rows. */
  | { readonly _tag: "PendingSync" }
  /** 412 or Conflict{revision_changed}: never resent by itself (ADR-0014). */
  | { readonly _tag: "Stale" }
  | { readonly _tag: "Failed"; readonly error: E };

/** Edits made while a write is in flight: none, some, or some followed by a flush. */
export type AutosaveTrailing = "None" | "Edited" | "Flushed";

export type AutosaveStatus<E> =
  | { readonly _tag: "Clean" }
  /** Edited; waits for its timer (debounced) or a flush (blurOnly). */
  | { readonly _tag: "Dirty" }
  /** `seq` is the write's own; `trailing` edits trigger a follow-up when it settles. */
  | { readonly _tag: "Saving"; readonly seq: number; readonly trailing: AutosaveTrailing }
  | { readonly _tag: "Saved" }
  /** Queued: durable in the outbox. PendingSync: unsent until the aggregate's outbox drains. */
  | { readonly _tag: "WaitingToSync"; readonly reason: "Queued" | "PendingSync" }
  | { readonly _tag: "ValidationError"; readonly hint: string | null }
  | { readonly _tag: "Failed"; readonly error: E }
  /** Changed elsewhere; edits stay local until the editor reloads. */
  | { readonly _tag: "Stale" }
  /** A foreign or attention row holds writes; `held` means edits wait behind it. */
  | { readonly _tag: "BlockedByPending"; readonly attention: boolean; readonly held: boolean };

export interface Autosave<E> {
  readonly mode: AutosaveMode;
  readonly status: AutosaveStatus<E>;
  /** Bumped by every edit and reload; a timer for an older seq is ignored. */
  readonly seq: number;
  /** Intents this editing session queued; its later writes chain behind them (outbox FIFO). */
  readonly sessionIntents: ReadonlyArray<string>;
}

export type AutosaveDirective =
  | { readonly _tag: "None" }
  /** Start (or restart) the debounce timer; deliver `due(seq)` when it fires. */
  | { readonly _tag: "Schedule"; readonly seq: number; readonly delayMs: number }
  /** Send the current draft now; deliver `settle(seq, outcome)` when it ends. */
  | { readonly _tag: "Write"; readonly seq: number };

export interface AutosaveStep<E> {
  readonly state: Autosave<E>;
  readonly directive: AutosaveDirective;
}

/** Why outbox rows hold a write: one waits on the user, or one this session did not queue. */
export type AutosaveHoldReason = "attention" | "foreign";

export type AutosaveTone = "neutral" | "busy" | "success" | "warning" | "danger";

/** The persistent status line both platforms render; `label: null` renders an empty region. */
export interface AutosaveView {
  readonly label: MessageKey | null;
  readonly tone: AutosaveTone;
  readonly action: { readonly _tag: "Retry" | "Reload"; readonly label: MessageKey } | null;
}

const NONE: AutosaveDirective = { _tag: "None" };
const CLEAN = { _tag: "Clean" } as const;
const DIRTY = { _tag: "Dirty" } as const;
const SAVED = { _tag: "Saved" } as const;
const RETRY = { _tag: "Retry", label: "common.action.retry" } as const;
const RELOAD = { _tag: "Reload", label: "common.action.reload" } as const;

const VIEWS = {
  Clean: { label: null, tone: "neutral", action: null },
  Dirty: { label: null, tone: "neutral", action: null },
  Saving: { label: "common.state.saving", tone: "busy", action: null },
  Saved: { label: "common.state.saved", tone: "success", action: null },
  WaitingToSync: { label: "common.state.waitingToSync", tone: "neutral", action: null },
  ValidationError: { label: "common.state.checkFields", tone: "warning", action: null },
  Failed: { label: "common.state.saveFailed", tone: "danger", action: RETRY },
  Stale: { label: "common.state.updatedElsewhere", tone: "warning", action: RELOAD },
  BlockedByPending: { label: "common.state.waitingForEarlier", tone: "neutral", action: null },
} satisfies { readonly [T in AutosaveStatus<unknown>["_tag"]]: AutosaveView };

const UNSAVED: AutosaveView = { label: "common.state.unsaved", tone: "neutral", action: null };

const init = <E>(mode: AutosaveMode = "debounced"): Autosave<E> => ({
  mode,
  status: CLEAN,
  seq: 0,
  sessionIntents: [],
});

const edit = <E>(state: Autosave<E>, input: AutosaveInput = "text"): AutosaveStep<E> => {
  const next = { ...state, seq: state.seq + 1 };
  const kept = keptEdit(next, state.status);
  if (kept !== null) return kept;
  const dirty: Autosave<E> = { ...next, status: DIRTY };
  if (state.mode === "blurOnly") return stay(dirty);
  const delayMs = AUTOSAVE_DELAY_MS[input];
  return { state: dirty, directive: { _tag: "Schedule", seq: next.seq, delayMs } };
};

const due = <E>(state: Autosave<E>, seq: number, gate: AutosaveGate): AutosaveStep<E> => {
  if (seq !== state.seq || state.mode === "blurOnly") return stay(state);
  return state.status._tag === "Dirty" ? commit(state, gate) : stay(state);
};

const flush = <E>(state: Autosave<E>, gate: AutosaveGate): AutosaveStep<E> => {
  const status = state.status;
  if (status._tag === "Dirty" || status._tag === "ValidationError") return commit(state, gate);
  if (status._tag !== "Saving" || status.trailing !== "Edited") return stay(state);
  return withStatus(state, { ...status, trailing: "Flushed" });
};

const settle = <E>(
  state: Autosave<E>,
  seq: number,
  outcome: AutosaveWriteOutcome<E>,
  gate: AutosaveGate,
): AutosaveStep<E> => {
  const status = state.status;
  if (status._tag !== "Saving" || status.seq !== seq) return stay(state);
  switch (outcome._tag) {
    case "Stale":
      return withStatus(state, { _tag: "Stale" });
    case "Failed":
      return withStatus(state, { _tag: "Failed", error: outcome.error });
    case "PendingSync":
      return withStatus(state, { _tag: "WaitingToSync", reason: "PendingSync" });
    case "Queued":
      return landedQueued(state, status.trailing, outcome.intentId, gate);
    case "Confirmed":
      return landed(state, status.trailing, SAVED, gate);
  }
};

const retry = <E>(state: Autosave<E>, gate: AutosaveGate): AutosaveStep<E> => {
  const status = state.status;
  if (status._tag === "Failed") return commit(state, gate);
  const pendingSync = status._tag === "WaitingToSync" && status.reason === "PendingSync";
  return pendingSync ? commit(state, gate) : stay(state);
};

const pendingChanged = <E>(state: Autosave<E>, gate: AutosaveGate): AutosaveStep<E> => {
  const status = state.status;
  switch (status._tag) {
    case "Clean":
    case "Saved":
      return idlePending(state, gate);
    case "BlockedByPending":
      return blockedPending(state, status.held, gate);
    case "WaitingToSync":
      return waitingPending(state, status.reason, gate);
    default:
      return stay(state);
  }
};

const reloaded = <E>(state: Autosave<E>): Autosave<E> => ({
  ...state,
  seq: state.seq + 1,
  status: CLEAN,
});

const needsLeaveGuard = <E>(state: Autosave<E>): boolean => {
  const status = state.status;
  switch (status._tag) {
    case "Saving":
    case "Failed":
    case "ValidationError":
    case "Stale":
      return true;
    case "WaitingToSync":
      return status.reason === "PendingSync";
    case "BlockedByPending":
      return status.held;
    default:
      return false;
  }
};

const view = <E>(state: Autosave<E>): AutosaveView =>
  state.status._tag === "Dirty" && state.mode === "blurOnly" ? UNSAVED : VIEWS[state.status._tag];

/** An edit that does not start a timer: it rides on a write, waits for Reload, or stays held. */
const keptEdit = <E>(next: Autosave<E>, status: AutosaveStatus<E>): AutosaveStep<E> | null => {
  switch (status._tag) {
    case "Saving": {
      const trailing = status.trailing === "Flushed" ? "Flushed" : "Edited";
      return withStatus(next, { ...status, trailing });
    }
    case "Stale":
      return stay(next);
    case "BlockedByPending":
      return withStatus(next, { ...status, held: true });
    case "WaitingToSync":
      return status.reason === "PendingSync" ? stay(next) : null;
    default:
      return null;
  }
};

/** A queued write joins the session, so the next write chains behind it. */
const landedQueued = <E>(
  state: Autosave<E>,
  trailing: AutosaveTrailing,
  intentId: string | undefined,
  gate: AutosaveGate,
): AutosaveStep<E> => {
  const recorded = intentId === undefined ? state : recordIntent(state, intentId);
  return landed(recorded, trailing, { _tag: "WaitingToSync", reason: "Queued" }, gate);
};

/** A write landed (confirmed or queued); edits made meanwhile go out next. */
const landed = <E>(
  state: Autosave<E>,
  trailing: AutosaveTrailing,
  settled: AutosaveStatus<E>,
  gate: AutosaveGate,
): AutosaveStep<E> => {
  if (trailing === "None") return withStatus(state, settled);
  if (trailing === "Edited" && state.mode === "blurOnly") return withStatus(state, DIRTY);
  return commit(state, gate);
};

/** A Clean or Saved editor becomes blocked when a foreign or stuck row appears. */
const idlePending = <E>(state: Autosave<E>, gate: AutosaveGate): AutosaveStep<E> => {
  const hold = holdReason(state, gate.pending);
  return hold === null ? stay(state) : blocked(state, hold, false);
};

const blockedPending = <E>(
  state: Autosave<E>,
  held: boolean,
  gate: AutosaveGate,
): AutosaveStep<E> => {
  const hold = holdReason(state, gate.pending);
  if (hold !== null) return blocked(state, hold, held);
  return held ? commit(state, gate) : withStatus(state, CLEAN);
};

const waitingPending = <E>(
  state: Autosave<E>,
  reason: "Queued" | "PendingSync",
  gate: AutosaveGate,
): AutosaveStep<E> => {
  if (reason === "Queued") return queuedPending(state, gate);
  return gate.pending.length === 0 ? commit(state, gate) : stay(state);
};

/** Own rows of a queued write: drained means Saved; stuck means held until the user acts. */
const queuedPending = <E>(state: Autosave<E>, gate: AutosaveGate): AutosaveStep<E> => {
  const own = Arr.filter(gate.pending, (row) => state.sessionIntents.includes(row.intentId));
  if (own.length === 0) return idlePending({ ...state, status: SAVED }, gate);
  return Arr.some(own, (row) => row.attention) ? blocked(state, "attention", false) : stay(state);
};

/** Starts a write when the draft is valid and nothing foreign or stuck waits ahead of it. */
const commit = <E>(state: Autosave<E>, gate: AutosaveGate): AutosaveStep<E> => {
  if (!gate.valid) return withStatus(state, { _tag: "ValidationError", hint: gate.hint ?? null });
  const hold = holdReason(state, gate.pending);
  if (hold !== null) return blocked(state, hold, true);
  return {
    state: { ...state, status: { _tag: "Saving", seq: state.seq, trailing: "None" } },
    directive: { _tag: "Write", seq: state.seq },
  };
};

const blocked = <E>(state: Autosave<E>, hold: AutosaveHoldReason, held: boolean) =>
  withStatus(state, { _tag: "BlockedByPending", attention: hold === "attention", held });

const holdReason = <E>(
  state: Autosave<E>,
  pending: ReadonlyArray<AutosavePendingRow>,
): AutosaveHoldReason | null => {
  if (Arr.some(pending, (row) => row.attention)) return "attention";
  return Arr.some(pending, (row) => !state.sessionIntents.includes(row.intentId))
    ? "foreign"
    : null;
};

const recordIntent = <E>(state: Autosave<E>, intentId: string): Autosave<E> =>
  state.sessionIntents.includes(intentId)
    ? state
    : { ...state, sessionIntents: [...state.sessionIntents, intentId] };

const withStatus = <E>(state: Autosave<E>, status: AutosaveStatus<E>): AutosaveStep<E> =>
  stay({ ...state, status });

const stay = <E>(state: Autosave<E>): AutosaveStep<E> => ({ state, directive: NONE });

export const Autosave = {
  init,
  /**
   * The draft changed. Debounced editors get a timer; edits during a write ride on it; a Stale
   * editor keeps them local until Reload; a blocked or PendingSync wait keeps holding them.
   */
  edit,
  /** The debounce timer for `seq` fired; a superseded timer (or any in `blurOnly`) does nothing. */
  due,
  /** Blur, back or unmount: saves pending edits now (the only trigger in `blurOnly` mode). */
  flush,
  /**
   * The write for `seq` ended. A queued intent joins the session so later edits chain behind it.
   * Stale and Failed wait for the user (Reload, Retry) even when newer edits wait too.
   */
  settle,
  /** Explicit Retry after a failure, or before the outbox drains on a PendingSync wait. */
  retry,
  /**
   * A fresh outbox read for the aggregate. Releases a hold (sending held edits), finishes a
   * queued wait, resends after a PendingSync wait, or blocks an idle editor behind a new row.
   */
  pendingChanged,
  /** The editor replaced its draft with the server's record (Reload after Stale). */
  reloaded,
  /** Adds an intent this session queued by other means, so later writes chain behind it. */
  recordIntent,
  /** `null` when every row is this session's own and none waits on the user. */
  holdReason,
  /**
   * Whether leaving would lose edits. Queued writes are durable in the outbox; a PendingSync
   * wait or held edits live only in memory. Call `flush` first: a Dirty editor saves on leave.
   */
  needsLeaveGuard,
  view,
};

const statusSchema = <E extends Schema.Top>(error: E) =>
  Schema.Union([
    Schema.TaggedStruct("Clean", {}),
    Schema.TaggedStruct("Dirty", {}),
    Schema.TaggedStruct("Saving", {
      seq: Schema.Int,
      trailing: Schema.Literals(["None", "Edited", "Flushed"]),
    }),
    Schema.TaggedStruct("Saved", {}),
    Schema.TaggedStruct("WaitingToSync", { reason: Schema.Literals(["Queued", "PendingSync"]) }),
    Schema.TaggedStruct("ValidationError", { hint: Schema.NullOr(Schema.String) }),
    Schema.TaggedStruct("Failed", { error }),
    Schema.TaggedStruct("Stale", {}),
    Schema.TaggedStruct("BlockedByPending", { attention: Schema.Boolean, held: Schema.Boolean }),
  ]);

/** The state as a Schema for TEA models; `Type` is `Autosave<E["Type"]>`. */
export const AutosaveSchema = <E extends Schema.Top>(error: E) =>
  Schema.Struct({
    mode: Schema.Literals(["debounced", "blurOnly"]),
    status: statusSchema(error),
    seq: Schema.Int,
    sessionIntents: Schema.Array(Schema.String),
  });
