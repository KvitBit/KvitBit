import { expect, test } from "bun:test";
import { ok } from "@kvitbit/ui-port/api";
import type { LocalSessionService } from "@kvitbit/ui-port/local";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { ApiRunner } from "../../runtime/api-runtime";
import { signOutWithConsent } from "./confirm-sign-out";

interface Answers {
  readonly confirm: boolean;
  readonly discard: boolean;
  /** Intents another screen queues while the plain confirmation is open. */
  readonly queuedDuringConfirm?: number;
}

// A durable outbox the fake session counts exactly like `LocalSession`.
const harness = (initial: number, answers: Answers) => {
  let unsynced = initial;
  const calls: Array<"keepUnsynced" | "discardUnsynced"> = [];
  const asked: number[] = [];
  const service: LocalSessionService = {
    activate: () => Effect.void,
    unsynced: Effect.sync(() => unsynced),
    signOut: (mode) =>
      Effect.suspend(() => {
        calls.push(mode);
        if (mode === "keepUnsynced" && unsynced > 0) {
          return Effect.fail({ _tag: "UnsyncedIntents", count: unsynced } as const);
        }
        unsynced = 0;
        return Effect.void;
      }),
    onSessionLost: Effect.void,
    status: Stream.empty,
    sync: () => Effect.void,
    export: Effect.succeed([]),
  };
  const session: ApiRunner["session"] = (call) =>
    Effect.runPromise(
      call(service).pipe(
        Effect.map((value) => ok({ value })),
        Effect.orDie,
      ),
    );
  const run = () =>
    Effect.runPromise(
      signOutWithConsent({
        session,
        confirm: Effect.sync(() => {
          unsynced += answers.queuedDuringConfirm ?? 0;
          return answers.confirm;
        }),
        confirmDiscard: (count) =>
          Effect.sync(() => {
            asked.push(count);
            return answers.discard;
          }),
      }),
    );
  return { calls, asked, run, remaining: () => unsynced };
};

test("with nothing unsynced, sign-out keeps unsynced data and never asks to discard", async () => {
  const h = harness(0, { confirm: true, discard: false });
  expect(await h.run()).toBe(true);
  expect(h.calls).toEqual(["keepUnsynced"]);
  expect(h.asked).toEqual([]);
});

test("a cancelled plain confirmation leaves the local session untouched", async () => {
  const h = harness(0, { confirm: false, discard: true });
  expect(await h.run()).toBe(false);
  expect(h.calls).toEqual([]);
});

test("unsynced work asks with the durable count and stays signed in on cancel", async () => {
  const h = harness(3, { confirm: true, discard: false });
  expect(await h.run()).toBe(false);
  expect(h.asked).toEqual([3]);
  expect(h.calls).toEqual([]);
  expect(h.remaining()).toBe(3);
});

test("unsynced work is discarded only after the user confirms the count", async () => {
  const h = harness(2, { confirm: false, discard: true });
  expect(await h.run()).toBe(true);
  expect(h.asked).toEqual([2]);
  expect(h.calls).toEqual(["discardUnsynced"]);
  expect(h.remaining()).toBe(0);
});

test("an intent queued during the plain confirmation still needs explicit consent", async () => {
  const refused = harness(0, { confirm: true, discard: false, queuedDuringConfirm: 1 });
  expect(await refused.run()).toBe(false);
  expect(refused.calls).toEqual(["keepUnsynced"]);
  expect(refused.asked).toEqual([1]);
  expect(refused.remaining()).toBe(1);

  const agreed = harness(0, { confirm: true, discard: true, queuedDuringConfirm: 1 });
  expect(await agreed.run()).toBe(true);
  expect(agreed.calls).toEqual(["keepUnsynced", "discardUnsynced"]);
});
