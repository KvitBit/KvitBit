import { describe, expect, test } from "bun:test";
import { Html, HtmlServer } from "@effect/ui/html";
import { createSend, renderActions, type Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Autosave, type AutosaveStatus as Status } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Failure, FailureTag } from "../../src/app/api";
import {
  AutosaveModel,
  AutosaveOutcome,
  autosaveCommands,
  autosaveFailure,
  autosaveGate,
  autosaveHandlers,
  autosavePending,
  pendingHoldReason,
} from "../../src/app/autosave";
import { AutosaveStatus } from "../../src/app/autosave-view";
import type { PageCommand } from "../../src/app/commands";
import type { PendingEdit } from "../../src/app/pending";
import type { Markup } from "../../src/ui/html";

const failure = (tag: FailureTag, staleRevision = false): Failure => ({
  tag,
  surface: "banner",
  text: { key: "error.unexpected" },
  issues: [],
  retryable: false,
  staleRevision,
  freshBotProof: false,
  requestId: null,
});

const edit = (intentId: string, overrides: Partial<PendingEdit> = {}): PendingEdit => ({
  intentId,
  kind: "contacts.update",
  targetId: "c1",
  attention: false,
  ...overrides,
});

const withStatus = (status: Status<Failure>, mode: "debounced" | "blurOnly" = "debounced") => ({
  ...Autosave.init<Failure>(mode),
  status,
});

describe("autosaveFailure", () => {
  test("PendingSync waits, a stale revision waits for Reload, the rest fail", () => {
    expect(autosaveFailure(failure("PendingSync"))).toEqual({ _tag: "PendingSync" });
    expect(autosaveFailure(failure("PreconditionFailed", true))).toEqual({ _tag: "Stale" });
    expect(autosaveFailure(failure("Conflict", true))).toEqual({ _tag: "Stale" });
    const offline = failure("Offline");
    expect(autosaveFailure(offline)).toEqual({ _tag: "Failed", error: offline });
  });
});

describe("autosaveHandlers", () => {
  const handlers = autosaveHandlers<"contacts.update", AutosaveOutcome | "confirmed">({
    confirmed: () => "confirmed",
    settled: (outcome) => outcome,
  });

  test("a queued write settles with its intent id", () => {
    expect(handlers.queued(edit("i1"))).toEqual({ _tag: "Queued", intentId: "i1" });
  });

  test("failures map through autosaveFailure", () => {
    expect(handlers.failed(failure("PreconditionFailed", true))).toEqual({ _tag: "Stale" });
    expect(handlers.failed(failure("PendingSync"))).toEqual({ _tag: "PendingSync" });
  });
});

describe("autosaveCommands", () => {
  const writes: Array<number> = [];
  const dues: Array<number> = [];
  const written = (seq: number): PageCommand<string> => {
    writes.push(seq);
    const [cmd] = autosaveCommands({ _tag: "Schedule", seq, delayMs: 0 }, run);
    if (cmd === undefined) throw new Error("expected schedule command");
    return cmd;
  };
  const run = {
    timer: "AutosaveTimer",
    due: (seq: number) => {
      dues.push(seq);
      return `due-${seq}`;
    },
    write: written,
  };

  test("None runs nothing; Schedule starts one timer for its seq; Write sends once", () => {
    expect(autosaveCommands({ _tag: "None" }, run)).toEqual([]);
    expect(autosaveCommands({ _tag: "Schedule", seq: 3, delayMs: 1200 }, run)).toHaveLength(1);
    expect(dues).toEqual([3]);
    expect(autosaveCommands(run)({ _tag: "Write", seq: 4 })).toHaveLength(1);
    expect(writes).toEqual([4]);
  });
});

describe("pending holds", () => {
  const record = { _tag: "Record", id: "c1" } as const;
  const kinds = { _tag: "Kinds", kinds: ["workspace.updateSettings"] } as const;

  test("autosavePending keeps the target's rows", () => {
    const rows = [
      edit("a"),
      edit("b", { targetId: "c2" }),
      edit("c", { kind: "workspace.updateSettings", targetId: null }),
    ];
    expect(Arr.map(autosavePending(rows, record), (row) => row.intentId)).toEqual(["a"]);
    expect(Arr.map(autosavePending(kinds)(rows), (row) => row.intentId)).toEqual(["c"]);
  });

  test("own-session rows chain; foreign and attention rows hold", () => {
    const own = Autosave.recordIntent(Autosave.init<Failure>(), "mine");
    expect(pendingHoldReason(own, [edit("mine"), edit("x", { targetId: "c2" })], record)).toBe(
      null,
    );
    expect(pendingHoldReason(own, [edit("old")], record)).toBe("foreign");
    expect(pendingHoldReason([edit("mine", { attention: true })], record)(own)).toBe("attention");
  });

  test("autosaveGate filters rows and carries validity", () => {
    const gate = autosaveGate({
      valid: false,
      hint: "issue.form.required",
      pending: [edit("a"), edit("b", { targetId: "c2" })],
      target: record,
    });
    expect(gate).toEqual({ valid: false, hint: "issue.form.required", pending: [edit("a")] });
    const step = Autosave.flush(Autosave.edit(Autosave.init<Failure>()).state, gate);
    expect(step.state.status).toEqual({ _tag: "ValidationError", hint: "issue.form.required" });
  });
});

describe("schemas", () => {
  test("AutosaveModel and AutosaveOutcome types are the machine's", () => {
    const state: AutosaveModel = withStatus({ _tag: "Failed", error: failure("Offline") });
    const encoded = Schema.encodeEffect(AutosaveModel)(state).pipe(
      Effect.flatMap(Schema.decodeEffect(AutosaveModel)),
      Effect.runSync,
    );
    expect(encoded).toEqual(state);
    const outcome: AutosaveOutcome = { _tag: "Queued", intentId: "i1" };
    const back: AutosaveOutcome = Schema.decodeEffect(AutosaveOutcome)(outcome).pipe(
      Effect.runSync,
    );
    expect(back).toEqual(outcome);
  });
});

const Message = Schema.Union([Schema.TaggedStruct("Retry", {}), Schema.TaggedStruct("Reload", {})]);
type Message = typeof Message.Type;

const renderHtml = async (markup: (send: Send<Message>) => Markup): Promise<string> => {
  const content = markup(createSend<Message>(Symbol("test")));
  const fixture = Html.component({
    name: "AutosaveFixture",
    model: Schema.Null,
    message: Message,
  }).make({
    init: () => null,
    update: () => null,
    view: (h) => renderActions(h, content),
  });
  return (await Effect.runPromise(HtmlServer.renderToHtml(fixture, {}))).html;
};

const renderStatus = (status: Status<Failure>, mode: "debounced" | "blurOnly" = "debounced") =>
  renderHtml((send) =>
    AutosaveStatus({
      locale: "en",
      state: withStatus(status, mode),
      onRetry: send(Message.members[0].make({})),
      onReload: send(Message.members[1].make({})),
    }),
  );

describe("AutosaveStatus", () => {
  test("keeps an empty live region mounted while Clean", async () => {
    const html = await renderStatus({ _tag: "Clean" });
    expect(html).toContain('role="status"');
    expect(html).toContain('data-testid="autosave-status"');
    expect(html).toContain('data-autosave="Clean"');
    expect(html).not.toContain("<button");
  });

  test("labels progress and outcomes", async () => {
    expect(await renderStatus({ _tag: "Saving", seq: 1, trailing: "None" })).toContain("Saving…");
    expect(await renderStatus({ _tag: "Saved" })).toContain(">Saved<");
    expect(await renderStatus({ _tag: "WaitingToSync", reason: "Queued" })).toContain(
      "Waiting to sync",
    );
    expect(await renderStatus({ _tag: "ValidationError", hint: null })).toContain("Check fields");
    expect(
      await renderStatus({ _tag: "BlockedByPending", attention: false, held: true }),
    ).toContain("Waiting for earlier changes");
    expect(await renderStatus({ _tag: "Dirty" }, "blurOnly")).toContain("Unsaved changes");
  });

  test("Failed offers Retry and Stale offers Reload", async () => {
    const failed = await renderStatus({ _tag: "Failed", error: failure("Offline") });
    expect(failed).toContain("Could not save");
    expect(failed).toContain('data-testid="autosave-retry"');
    expect(failed).toContain("Try again");
    const stale = await renderStatus({ _tag: "Stale" });
    expect(stale).toContain("Updated elsewhere");
    expect(stale).toContain('data-testid="autosave-reload"');
    expect(stale).not.toContain("autosave-retry");
  });
});
