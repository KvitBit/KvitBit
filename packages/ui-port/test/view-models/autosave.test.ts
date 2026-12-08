import { describe, expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { t } from "../../src/i18n";
import {
  AUTOSAVE_DELAY_MS,
  Autosave,
  type AutosaveGate,
  type AutosavePendingRow,
  AutosaveSchema,
  type AutosaveStatus,
  type AutosaveStep,
} from "../../src/view-models";

interface Err {
  readonly code: string;
}
type State = Autosave<Err>;

const ready: AutosaveGate = { valid: true, pending: [] };
const invalid: AutosaveGate = { valid: false, hint: "issue.form.required", pending: [] };
const row = (intentId: string, attention = false): AutosavePendingRow => ({ intentId, attention });
const withPending = (...pending: ReadonlyArray<AutosavePendingRow>): AutosaveGate => ({
  valid: true,
  pending,
});

const tag = (step: AutosaveStep<Err>) => step.state.status._tag;

/** Edits and lets the timer fire: the usual path into a write. */
const saving = (state: State = Autosave.init<Err>(), gate: AutosaveGate = ready) => {
  const edited = Autosave.edit(state);
  return Autosave.due(edited.state, edited.state.seq, gate);
};

/** Edits and blurs: the only path into a write in `blurOnly` mode. */
const flushing = (state: State) => Autosave.flush(Autosave.edit(state).state, ready);

const statusOf = (state: State, status: AutosaveStatus<Err>): State => ({ ...state, status });

describe("Autosave.edit", () => {
  test("a text edit marks the editor Dirty and schedules the text debounce", () => {
    const step = Autosave.edit(Autosave.init<Err>());
    expect(step.state.status).toEqual({ _tag: "Dirty" });
    expect(step.state.seq).toBe(1);
    expect(step.directive).toEqual({ _tag: "Schedule", seq: 1, delayMs: AUTOSAVE_DELAY_MS.text });
  });

  test("a discrete edit uses the short delay", () => {
    const step = Autosave.edit(Autosave.init<Err>(), "discrete");
    expect(step.directive).toEqual({ _tag: "Schedule", seq: 1, delayMs: 150 });
    expect(AUTOSAVE_DELAY_MS.text).toBe(1200);
  });

  test("blurOnly edits mark Dirty without a timer", () => {
    const step = Autosave.edit(Autosave.init<Err>("blurOnly"));
    expect(step.state.status).toEqual({ _tag: "Dirty" });
    expect(step.directive).toEqual({ _tag: "None" });
  });

  test("every edit bumps seq so earlier timers are superseded", () => {
    const first = Autosave.edit(Autosave.init<Err>());
    const second = Autosave.edit(first.state);
    expect(second.state.seq).toBe(2);
    expect(Autosave.due(second.state, 1, ready).directive).toEqual({ _tag: "None" });
    expect(Autosave.due(second.state, 2, ready).directive).toEqual({ _tag: "Write", seq: 2 });
  });

  test("edits after Saved, Failed, ValidationError and queued waits schedule a new save", () => {
    const from: ReadonlyArray<AutosaveStatus<Err>> = [
      { _tag: "Saved" },
      { _tag: "Failed", error: { code: "x" } },
      { _tag: "ValidationError", hint: null },
      { _tag: "WaitingToSync", reason: "Queued" },
    ];
    for (const status of from) {
      const step = Autosave.edit(statusOf(Autosave.init<Err>(), status));
      expect(tag(step)).toBe("Dirty");
      expect(step.directive._tag).toBe("Schedule");
    }
  });

  test("a Stale editor keeps edits local until Reload", () => {
    const step = Autosave.edit(statusOf(Autosave.init<Err>(), { _tag: "Stale" }));
    expect(tag(step)).toBe("Stale");
    expect(step.state.seq).toBe(1);
    expect(step.directive).toEqual({ _tag: "None" });
  });

  test("a blocked editor holds the edit", () => {
    const blocked = statusOf(Autosave.init<Err>(), {
      _tag: "BlockedByPending",
      attention: false,
      held: false,
    });
    const step = Autosave.edit(blocked);
    expect(step.state.status).toEqual({ _tag: "BlockedByPending", attention: false, held: true });
    expect(step.directive).toEqual({ _tag: "None" });
  });

  test("a PendingSync wait keeps the newest draft for its resend", () => {
    const waiting = statusOf(Autosave.init<Err>(), {
      _tag: "WaitingToSync",
      reason: "PendingSync",
    });
    const step = Autosave.edit(waiting);
    expect(step.state.status).toEqual({ _tag: "WaitingToSync", reason: "PendingSync" });
    expect(step.directive).toEqual({ _tag: "None" });
  });
});

describe("Autosave.due and write start", () => {
  test("Clean -> Dirty -> Saving -> Saved", () => {
    const write = saving();
    expect(write.state.status).toEqual({ _tag: "Saving", seq: 1, trailing: "None" });
    expect(write.directive).toEqual({ _tag: "Write", seq: 1 });
    const done = Autosave.settle(write.state, 1, { _tag: "Confirmed" }, ready);
    expect(done.state.status).toEqual({ _tag: "Saved" });
    expect(done.directive).toEqual({ _tag: "None" });
  });

  test("a timer that fires when the editor is not Dirty does nothing", () => {
    const write = saving();
    expect(Autosave.due(write.state, write.state.seq, ready)).toEqual({
      state: write.state,
      directive: { _tag: "None" },
    });
  });

  test("an invalid draft is not sent and shows its hint", () => {
    const step = saving(Autosave.init<Err>(), invalid);
    expect(step.state.status).toEqual({ _tag: "ValidationError", hint: "issue.form.required" });
    expect(step.directive).toEqual({ _tag: "None" });
    const noHint = saving(Autosave.init<Err>(), { valid: false, pending: [] });
    expect(noHint.state.status).toEqual({ _tag: "ValidationError", hint: null });
  });

  test("fixing the draft after a ValidationError saves again", () => {
    const rejected = saving(Autosave.init<Err>(), invalid);
    expect(tag(saving(rejected.state))).toBe("Saving");
  });
});

describe("Autosave.flush", () => {
  test("blurOnly saves only on flush, once valid", () => {
    const edited = Autosave.edit(Autosave.init<Err>("blurOnly"));
    expect(Autosave.due(edited.state, edited.state.seq, ready).directive._tag).toBe("None");
    const bad = Autosave.flush(edited.state, invalid);
    expect(tag(bad)).toBe("ValidationError");
    const good = Autosave.flush(bad.state, ready);
    expect(good.directive).toEqual({ _tag: "Write", seq: 1 });
  });

  test("flush saves a debounced Dirty draft before its timer", () => {
    const edited = Autosave.edit(Autosave.init<Err>());
    const flushed = Autosave.flush(edited.state, ready);
    expect(flushed.directive).toEqual({ _tag: "Write", seq: 1 });
    expect(Autosave.due(flushed.state, 1, ready).directive._tag).toBe("None");
  });

  test("flush with nothing to save does nothing", () => {
    const states: ReadonlyArray<State> = [
      Autosave.init<Err>(),
      statusOf(Autosave.init<Err>(), { _tag: "Saved" }),
      statusOf(Autosave.init<Err>(), { _tag: "Stale" }),
      saving().state,
    ];
    for (const state of states) expect(Autosave.flush(state, ready).state).toBe(state);
  });

  test("flush during a write marks trailing edits as flushed", () => {
    const write = flushing(Autosave.init<Err>("blurOnly"));
    const flushedWrite = Autosave.flush(Autosave.edit(write.state).state, ready);
    expect(flushedWrite.state.status).toEqual({ _tag: "Saving", seq: 1, trailing: "Flushed" });
  });
});

describe("Autosave.settle", () => {
  test("edits during a write trigger an immediate follow-up write", () => {
    const write = saving();
    const edited = Autosave.edit(write.state);
    expect(edited.state.status).toEqual({ _tag: "Saving", seq: 1, trailing: "Edited" });
    expect(edited.directive).toEqual({ _tag: "None" });
    const done = Autosave.settle(edited.state, 1, { _tag: "Confirmed" }, ready);
    expect(done.state.status).toEqual({ _tag: "Saving", seq: 2, trailing: "None" });
    expect(done.directive).toEqual({ _tag: "Write", seq: 2 });
  });

  test("a trailing follow-up still checks validity", () => {
    const edited = Autosave.edit(saving().state);
    const done = Autosave.settle(edited.state, 1, { _tag: "Confirmed" }, invalid);
    expect(tag(done)).toBe("ValidationError");
  });

  test("blurOnly trailing edits wait for a flush unless one came during the write", () => {
    const write = flushing(Autosave.init<Err>("blurOnly"));
    const edited = Autosave.edit(write.state);
    const waits = Autosave.settle(edited.state, 1, { _tag: "Confirmed" }, ready);
    expect(waits.state.status).toEqual({ _tag: "Dirty" });
    expect(waits.directive).toEqual({ _tag: "None" });
    const flushed = Autosave.flush(edited.state, ready);
    const sends = Autosave.settle(flushed.state, 1, { _tag: "Confirmed" }, ready);
    expect(sends.directive).toEqual({ _tag: "Write", seq: 2 });
  });

  test("edits after a flush during the write keep the flush", () => {
    const write = flushing(Autosave.init<Err>("blurOnly"));
    const flushed = Autosave.flush(Autosave.edit(write.state).state, ready);
    const again = Autosave.edit(flushed.state);
    expect(again.state.status).toEqual({ _tag: "Saving", seq: 1, trailing: "Flushed" });
  });

  test("a settle for another seq or outside Saving is ignored", () => {
    const write = saving();
    expect(Autosave.settle(write.state, 9, { _tag: "Confirmed" }, ready).state).toBe(write.state);
    const clean = Autosave.init<Err>();
    expect(Autosave.settle(clean, 0, { _tag: "Confirmed" }, ready).state).toBe(clean);
  });

  test("a queued write waits to sync and joins the session", () => {
    const done = Autosave.settle(saving().state, 1, { _tag: "Queued", intentId: "i1" }, ready);
    expect(done.state.status).toEqual({ _tag: "WaitingToSync", reason: "Queued" });
    expect(done.state.sessionIntents).toEqual(["i1"]);
    const again = Autosave.settle(
      saving(done.state).state,
      2,
      { _tag: "Queued", intentId: "i1" },
      ready,
    );
    expect(again.state.sessionIntents).toEqual(["i1"]);
    const anonymous = Autosave.settle(saving().state, 1, { _tag: "Queued" }, ready);
    expect(anonymous.state.sessionIntents).toEqual([]);
  });

  test("a trailing edit after a queued write chains behind the session's own intent", () => {
    const edited = Autosave.edit(saving().state);
    const gate = withPending(row("i1"));
    const done = Autosave.settle(edited.state, 1, { _tag: "Queued", intentId: "i1" }, gate);
    expect(done.directive).toEqual({ _tag: "Write", seq: 2 });
  });

  test("a stale write stops and never resends, even with trailing edits", () => {
    const edited = Autosave.edit(saving().state);
    const done = Autosave.settle(edited.state, 1, { _tag: "Stale" }, ready);
    expect(done.state.status).toEqual({ _tag: "Stale" });
    expect(done.directive).toEqual({ _tag: "None" });
    expect(Autosave.retry(done.state, ready).directive._tag).toBe("None");
    expect(Autosave.flush(done.state, ready).directive._tag).toBe("None");
  });

  test("a failed write keeps its error until Retry", () => {
    const done = Autosave.settle(
      saving().state,
      1,
      { _tag: "Failed", error: { code: "x" } },
      ready,
    );
    expect(done.state.status).toEqual({ _tag: "Failed", error: { code: "x" } });
    expect(done.directive).toEqual({ _tag: "None" });
    const retried = Autosave.retry(done.state, ready);
    expect(retried.state.status).toEqual({ _tag: "Saving", seq: 1, trailing: "None" });
    expect(retried.directive).toEqual({ _tag: "Write", seq: 1 });
  });

  test("retry outside Failed or a PendingSync wait does nothing", () => {
    const states: ReadonlyArray<State> = [
      Autosave.init<Err>(),
      statusOf(Autosave.init<Err>(), { _tag: "WaitingToSync", reason: "Queued" }),
    ];
    for (const state of states) expect(Autosave.retry(state, ready).state).toBe(state);
  });

  test("PendingSync waits for the outbox to drain, then resends", () => {
    const done = Autosave.settle(saving().state, 1, { _tag: "PendingSync" }, ready);
    expect(done.state.status).toEqual({ _tag: "WaitingToSync", reason: "PendingSync" });
    const stillQueued = Autosave.pendingChanged(done.state, withPending(row("other")));
    expect(stillQueued.state).toBe(done.state);
    const drained = Autosave.pendingChanged(done.state, ready);
    expect(drained.directive).toEqual({ _tag: "Write", seq: 1 });
    const manual = Autosave.retry(done.state, ready);
    expect(manual.directive).toEqual({ _tag: "Write", seq: 1 });
  });
});

describe("own-session chaining and holds", () => {
  test("holdReason: own rows chain, foreign rows hold, attention rows always hold", () => {
    const state = Autosave.recordIntent(Autosave.init<Err>(), "own");
    expect(Autosave.holdReason(state, [])).toBeNull();
    expect(Autosave.holdReason(state, [row("own")])).toBeNull();
    expect(Autosave.holdReason(state, [row("own"), row("old")])).toBe("foreign");
    expect(Autosave.holdReason(state, [row("own", true)])).toBe("attention");
    expect(Autosave.recordIntent(state, "own")).toBe(state);
  });

  test("a foreign pre-existing row blocks the write and holds the edit", () => {
    const step = saving(Autosave.init<Err>(), withPending(row("old")));
    expect(step.state.status).toEqual({ _tag: "BlockedByPending", attention: false, held: true });
    expect(step.directive).toEqual({ _tag: "None" });
  });

  test("an attention row blocks even when this session queued it", () => {
    const state = Autosave.recordIntent(Autosave.init<Err>(), "own");
    const step = saving(state, withPending(row("own", true)));
    expect(step.state.status).toEqual({ _tag: "BlockedByPending", attention: true, held: true });
  });

  test("held edits go out once the foreign row drains", () => {
    const blocked = saving(Autosave.init<Err>(), withPending(row("old")));
    const still = Autosave.pendingChanged(blocked.state, withPending(row("old", true)));
    expect(still.state.status).toEqual({ _tag: "BlockedByPending", attention: true, held: true });
    const released = Autosave.pendingChanged(still.state, ready);
    expect(released.directive).toEqual({ _tag: "Write", seq: 1 });
  });

  test("a block without held edits releases to Clean", () => {
    const opened = Autosave.pendingChanged(Autosave.init<Err>(), withPending(row("old")));
    expect(opened.state.status).toEqual({
      _tag: "BlockedByPending",
      attention: false,
      held: false,
    });
    const released = Autosave.pendingChanged(opened.state, ready);
    expect(released.state.status).toEqual({ _tag: "Clean" });
    expect(released.directive).toEqual({ _tag: "None" });
  });

  test("Saved and Clean stay put when only own rows are pending", () => {
    const state = statusOf(Autosave.recordIntent(Autosave.init<Err>(), "own"), { _tag: "Saved" });
    expect(Autosave.pendingChanged(state, withPending(row("own"))).state).toBe(state);
    expect(Autosave.pendingChanged(state, withPending(row("x"))).state.status._tag).toBe(
      "BlockedByPending",
    );
  });

  test("a queued wait ends Saved when the session's rows drain", () => {
    const queued = Autosave.settle(saving().state, 1, { _tag: "Queued", intentId: "i1" }, ready);
    const draining = Autosave.pendingChanged(queued.state, withPending(row("i1")));
    expect(draining.state).toBe(queued.state);
    const drained = Autosave.pendingChanged(queued.state, ready);
    expect(drained.state.status).toEqual({ _tag: "Saved" });
  });

  test("a queued wait that drained behind a new foreign row shows the block", () => {
    const queued = Autosave.settle(saving().state, 1, { _tag: "Queued", intentId: "i1" }, ready);
    const step = Autosave.pendingChanged(queued.state, withPending(row("tab2")));
    expect(step.state.status).toEqual({ _tag: "BlockedByPending", attention: false, held: false });
  });

  test("an own queued row that gets stuck shows an attention block", () => {
    const queued = Autosave.settle(saving().state, 1, { _tag: "Queued", intentId: "i1" }, ready);
    const step = Autosave.pendingChanged(queued.state, withPending(row("i1", true)));
    expect(step.state.status).toEqual({ _tag: "BlockedByPending", attention: true, held: false });
  });

  test("outbox reads leave active states alone", () => {
    const states: ReadonlyArray<State> = [
      Autosave.edit(Autosave.init<Err>()).state,
      saving().state,
      statusOf(Autosave.init<Err>(), { _tag: "Stale" }),
      statusOf(Autosave.init<Err>(), { _tag: "Failed", error: { code: "x" } }),
    ];
    for (const state of states) {
      expect(Autosave.pendingChanged(state, withPending(row("old"))).state).toBe(state);
    }
  });
});

describe("Autosave.reloaded", () => {
  test("Reload after Stale returns to Clean and supersedes old timers", () => {
    const stale = Autosave.settle(saving().state, 1, { _tag: "Stale" }, ready);
    const edited = Autosave.edit(stale.state);
    const reloaded = Autosave.reloaded(edited.state);
    expect(reloaded.status).toEqual({ _tag: "Clean" });
    expect(reloaded.seq).toBe(edited.state.seq + 1);
    expect(Autosave.due(reloaded, edited.state.seq, ready).directive._tag).toBe("None");
  });
});

describe("Autosave.needsLeaveGuard", () => {
  const guarded = (status: AutosaveStatus<Err>) =>
    Autosave.needsLeaveGuard(statusOf(Autosave.init<Err>(), status));

  test("guards unsent or unsaved work only", () => {
    expect(guarded({ _tag: "Saving", seq: 1, trailing: "None" })).toBe(true);
    expect(guarded({ _tag: "Failed", error: { code: "x" } })).toBe(true);
    expect(guarded({ _tag: "ValidationError", hint: null })).toBe(true);
    expect(guarded({ _tag: "Stale" })).toBe(true);
    expect(guarded({ _tag: "Clean" })).toBe(false);
    expect(guarded({ _tag: "Dirty" })).toBe(false);
    expect(guarded({ _tag: "Saved" })).toBe(false);
  });

  test("queued writes are durable; a PendingSync wait and held edits are not", () => {
    expect(guarded({ _tag: "WaitingToSync", reason: "Queued" })).toBe(false);
    expect(guarded({ _tag: "WaitingToSync", reason: "PendingSync" })).toBe(true);
    expect(guarded({ _tag: "BlockedByPending", attention: false, held: false })).toBe(false);
    expect(guarded({ _tag: "BlockedByPending", attention: true, held: true })).toBe(true);
  });
});

describe("Autosave.view", () => {
  const view = (status: AutosaveStatus<Err>, mode: "debounced" | "blurOnly" = "debounced") =>
    Autosave.view(statusOf(Autosave.init<Err>(mode), status));

  test("labels each state with existing or new catalog keys", () => {
    expect(view({ _tag: "Clean" }).label).toBeNull();
    expect(view({ _tag: "Dirty" }).label).toBeNull();
    expect(view({ _tag: "Dirty" }, "blurOnly").label).toBe("common.state.unsaved");
    expect(view({ _tag: "Saving", seq: 1, trailing: "None" })).toEqual({
      label: "common.state.saving",
      tone: "busy",
      action: null,
    });
    expect(view({ _tag: "Saved" }).label).toBe("common.state.saved");
    expect(view({ _tag: "WaitingToSync", reason: "Queued" }).label).toBe(
      "common.state.waitingToSync",
    );
    expect(view({ _tag: "ValidationError", hint: null }).label).toBe("common.state.checkFields");
    expect(view({ _tag: "BlockedByPending", attention: false, held: false }).label).toBe(
      "common.state.waitingForEarlier",
    );
  });

  test("Failed offers Retry and Stale offers Reload", () => {
    expect(view({ _tag: "Failed", error: { code: "x" } })).toEqual({
      label: "common.state.saveFailed",
      tone: "danger",
      action: { _tag: "Retry", label: "common.action.retry" },
    });
    expect(view({ _tag: "Stale" })).toEqual({
      label: "common.state.updatedElsewhere",
      tone: "warning",
      action: { _tag: "Reload", label: "common.action.reload" },
    });
  });

  test("the new keys are translated in every locale", () => {
    const keys = [
      "common.state.waitingToSync",
      "common.state.checkFields",
      "common.state.updatedElsewhere",
      "common.state.waitingForEarlier",
    ] as const;
    for (const locale of ["cs", "pl", "sk", "uk", "vi"] as const) {
      for (const key of keys) expect(t(locale, key)).not.toBe(t("en", key));
    }
    expect(t("en", "common.state.waitingForEarlier")).toBe("Waiting for earlier changes");
  });
});

describe("AutosaveSchema", () => {
  const schema = AutosaveSchema(Schema.Struct({ code: Schema.String }));

  test("its Type is the Autosave state", () => {
    const fromSchema: State = Schema.decodeEffect(schema)(Autosave.init<Err>()).pipe(
      Effect.runSync,
    );
    const toSchema: typeof schema.Type = fromSchema;
    expect(toSchema).toEqual(Autosave.init<Err>());
  });

  test("round-trips every status", () => {
    const statuses: ReadonlyArray<AutosaveStatus<Err>> = [
      { _tag: "Clean" },
      { _tag: "Dirty" },
      { _tag: "Saving", seq: 3, trailing: "Flushed" },
      { _tag: "Saved" },
      { _tag: "WaitingToSync", reason: "PendingSync" },
      { _tag: "ValidationError", hint: "x" },
      { _tag: "Failed", error: { code: "x" } },
      { _tag: "Stale" },
      { _tag: "BlockedByPending", attention: true, held: false },
    ];
    for (const status of statuses) {
      const state: State = { mode: "blurOnly", status, seq: 3, sessionIntents: ["a"] };
      const decoded = Schema.encodeEffect(schema)(state).pipe(
        Effect.flatMap(Schema.decodeEffect(schema)),
        Effect.runSync,
      );
      expect(decoded).toEqual(state);
    }
  });
});
