import { CurrencyCode, WorkspaceId, WorkspaceSlug } from "@kvitbit/domain/contract";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Effect from "effect/Effect";
import { type CaptureJob, encodeCaptureJournal } from "../src/features/expenses/capture-journal";
import { currentBinding } from "../src/platform/capture/capture-binding";
import { prefix } from "../src/platform/capture/capture-keys";
import { onCaptureSessionActivate } from "../src/platform/capture/capture-session";
import { readReceiptBytes, saveReceiptBytes } from "../src/platform/capture/receipt-files";
import { fromMobilePromise } from "../src/runtime/request-intent";

const scope = {
  principalId: "benchmark",
  workspaceId: WorkspaceId.make("01937c7a-0000-7000-8000-000000000001"),
  workspaceSlug: WorkspaceSlug.make("sample"),
};
const activate = fromMobilePromise(() => onCaptureSessionActivate({ userId: scope.principalId }));
const bytes = new Uint8Array([37, 80, 68, 70]);
export const seedReceipt = Effect.gen(function* () {
  yield* activate;
  const ref = yield* fromMobilePromise(() => saveReceiptBytes("receipt", "sample.pdf", bytes));
  const job: CaptureJob = {
    key: "job",
    scope,
    expenseId: null,
    targetExpenseId: null,
    files: [
      {
        key: "receipt",
        file: {
          ref,
          name: "sample.pdf",
          contentType: "application/pdf",
          size: bytes.length,
          sha256: "synthetic",
        },
        sources: [],
      },
    ],
    submission: {
      fields: { currency: "CZK", total: "", supplierName: "", note: "" },
      payload: { status: "incomplete", currency: CurrencyCode.make("CZK") },
    },
  };
  const rows = currentBinding()?.storage.rows;
  if (rows !== undefined) return yield* fromMobilePromise(() => rows.change(scope, [], [job]));
  const slot = yield* encodeCaptureJournal([scope.principalId, scope.workspaceId]);
  const body = yield* encodeCaptureJournal([job]);
  yield* fromMobilePromise(() => AsyncStorage.setItem(prefix + slot, body));
});

export const verifyReceipt = Effect.gen(function* () {
  yield* activate;
  const rows = currentBinding()?.storage.rows;
  if (rows === undefined) return yield* Effect.fail("binding");
  const jobs = yield* fromMobilePromise(() => rows.list(scope));
  const ref = jobs[0]?.files[0]?.file.ref;
  if (ref === undefined || jobs.length !== 1 || jobs[0]?.key !== "job")
    return yield* Effect.fail("job");
  const data = yield* fromMobilePromise(() => readReceiptBytes(ref, bytes.length));
  if (data?.length !== bytes.length || !bytes.every((value, i) => data[i] === value))
    return yield* Effect.fail("bytes");
});
