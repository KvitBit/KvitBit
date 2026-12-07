import { expect, test } from "bun:test";
import * as Option from "effect/Option";
import { CLAIM_RECHECK_DELAY_MS, earliestDelay } from "../../src/runtime/deliverAtWakeup";

test("earliestDelay parks the timer when no future or claimed row exists", () => {
  expect(earliestDelay({ deliver_in_ms: null, reclaim_in_ms: null })).toEqual(Option.none());
});

test("earliestDelay picks the next deliver_at and accepts pg numeric strings", () => {
  expect(earliestDelay({ deliver_in_ms: "1500", reclaim_in_ms: null })).toEqual(Option.some(1500));
});

test("earliestDelay rechecks an open claim soon instead of at its 10-minute reclaim", () => {
  expect(earliestDelay({ deliver_in_ms: 3_600_000, reclaim_in_ms: 599_000 })).toEqual(
    Option.some(CLAIM_RECHECK_DELAY_MS),
  );
  expect(earliestDelay({ deliver_in_ms: null, reclaim_in_ms: 4_000 })).toEqual(Option.some(4_000));
  expect(earliestDelay({ deliver_in_ms: 2_000, reclaim_in_ms: 599_000 })).toEqual(
    Option.some(2_000),
  );
});
