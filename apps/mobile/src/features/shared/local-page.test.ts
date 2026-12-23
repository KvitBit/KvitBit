import { describe, expect, test } from "bun:test";
import { ok, Paged } from "@kvitbit/ui-port/api";
import { pageContinuation, pageHasContinuation } from "./local-page";

describe("mobile local page continuation", () => {
  test("keeps local offsets separate from opaque server cursors", () => {
    const first = Paged.init<{ readonly id: string }, { readonly text?: string }>({
      text: "needle",
    });
    const ready = Paged.receive(
      first.paged,
      first.paged.seq,
      ok({ value: { items: [{ id: "one" }], nextCursor: null } }),
    ).paged;

    expect(pageHasContinuation(ready, 25)).toBe(true);
    expect(pageContinuation(ready, 25)).toEqual({
      step: {
        paged: { ...ready, status: "loading_more", seq: ready.seq + 1 },
        fetch: { seq: ready.seq + 1, query: { text: "needle", limit: 50 } },
      },
      localOffset: 25,
    });
  });
});
