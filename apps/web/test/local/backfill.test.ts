import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { olderDetails } from "../../../../packages/ui-port/test/local/backfill.testkit";
import { layer } from "../../src/local/idb/persistence";
import { fakeIndexedDb } from "./fixtures";

test("IndexedDB resumes a failed detail batch and opens older expenses and drafts offline", async () => {
  const result = await layer(fakeIndexedDb().environment).pipe(olderDetails, Effect.runPromise);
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
