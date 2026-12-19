import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import {
  olderDetails,
  reopenRedaction,
} from "../../../../packages/ui-port/test/local/backfill.testkit";
import { defaultLayer as keyValue } from "./key-value";
import { defaultLayer } from "./persistence";

test("native storage resumes a failed detail batch and opens older expenses and drafts offline", async () => {
  const result = await defaultLayer.pipe(olderDetails, Effect.runPromise);
  expect(result).toEqual({
    offset: 50,
    firstOnSecondPage: { id: "e-5-5", status: "complete", supplierContactId: null },
    cursor: null,
    draft: "0193a000-0000-7000-8000-000000000108",
    source: "cache",
    status: "complete",
    total: 99,
    firstReads: 1,
    quota: { denial: "Forbidden", offline: "Offline", checkpoint: true, status: "quota" },
  });
}, 30000);

test("native storage retains pending snapshot cleanup across engine restarts", async () => {
  const result = await keyValue.pipe(reopenRedaction, Effect.runPromise);
  expect(result).toEqual({ saved: true, before: false, after: true });
});
