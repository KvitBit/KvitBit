import { expect, test } from "bun:test";
import { persistenceLayer, WEB_NAMESPACE } from "@kvitbit/local-adapters/browser";
import { olderDetails } from "@kvitbit/ui-port/testing";
import * as Effect from "effect/Effect";
import { fakeIndexedDb } from "./fixtures";

test("IndexedDB resumes a failed detail batch and opens older expenses and drafts offline", async () => {
  const result = await persistenceLayer({
    namespace: WEB_NAMESPACE,
    environment: fakeIndexedDb().environment,
  }).pipe(olderDetails, Effect.runPromise);
  expect(result).toEqual({
    offset: 50,
    firstOnSecondPage: { id: "0193a000-0000-7000-8000-000005000005", status: "complete" },
    cursor: null,
    draft: "0193a000-0000-7000-8000-000000000108",
    source: "cache",
    status: "complete",
    total: 99,
    firstReads: 1,
    quota: { denial: "Forbidden", offline: "Offline", checkpoint: true, status: "quota" },
  });
}, 30000);
