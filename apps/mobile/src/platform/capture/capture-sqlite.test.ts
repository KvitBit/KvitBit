import { expect, test } from "bun:test";
import { CurrencyCode, ExpenseId, WorkspaceId, WorkspaceSlug } from "@kvitbit/domain/contract";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type { CaptureJob } from "../../features/expenses/capture-journal";
import { encodeCaptureJournal } from "../../features/expenses/capture-journal";
import { makeCaptureQueue } from "../../features/expenses/capture-queue";
import { initialize, transaction } from "../../local/sqlite-store";
import { database } from "../../testing/sqlite";
import { makeSqliteLocks } from "../sqlite-lock-factory";
import { done, fileUriRef, type SavedFileRef } from "../transfer/http";
import { newest } from "./capture-keys";
import { captureRows, valueAt } from "./capture-rows";
import {
  onCaptureSessionActivate,
  onCaptureSessionLost,
  onCaptureSessionSignOut,
  sweepCaptureRetention,
} from "./capture-session";
import { openCapture } from "./capture-sqlite";

const scope = {
  principalId: "member",
  workspaceId: WorkspaceId.make("01937c7a-0000-7000-8000-000000000001"),
  workspaceSlug: WorkspaceSlug.make("sample"),
};
const receipt = (key: string, contentType = "image/jpeg") => ({
  key,
  file: {
    ref: fileUriRef("member/" + key),
    name: key,
    contentType,
    size: 8,
    sha256: "hash-" + key,
  },
  sources: [],
});
const pdf: CaptureJob = {
  key: "pdf",
  scope,
  expenseId: null,
  targetExpenseId: null,
  files: [receipt("file", "application/pdf")],
  submission: {
    fields: { currency: "CZK", total: "", supplierName: "", note: "" },
    payload: { status: "incomplete", currency: CurrencyCode.make("CZK") },
  },
};
const photos: CaptureJob = {
  ...pdf,
  key: "photos",
  expenseId: ExpenseId.make("01937c7a-0000-7000-8000-000000000002"),
  files: [{ ...receipt("one"), result: { kind: "uploaded" } }, receipt("two")],
};
const valid = (owner: string, key: string, ref: SavedFileRef) =>
  Promise.resolve(ref._tag === "FileUri" && ref.uri === owner + "/" + key);
let held = false;
const locks = makeSqliteLocks({
  tryAcquire: (name) => {
    if (held || name !== "receipt-capture") return Promise.reject(new Error("Unexpected lock"));
    held = true;
    return Promise.resolve(true);
  },
  release: () => {
    held = false;
    return Promise.resolve();
  },
});
const options = (refs: Set<string>) => ({
  locks,
  valid,
  run: <A, E>(work: Effect.Effect<A, E>) => work,
  collect: (_user: string, kept: ReadonlySet<string>) => {
    for (const ref of kept) refs.add(ref);
    return Promise.resolve();
  },
});

test("SQLite capture persists jobs, retention and references across reopen", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const refs = new Set<string>();
      const deps = options(refs);
      const first = yield* openCapture(a, deps);
      yield* Effect.promise(() =>
        onCaptureSessionActivate({ userId: "member", now: 200, binding: first }),
      );
      const firstRows = first.storage.rows;
      if (firstRows === undefined) return yield* Effect.die("Missing rows");
      yield* Effect.promise(() => firstRows.change(scope, [], [pdf, photos]));
      const second = yield* openCapture(b, deps);
      yield* Effect.promise(() =>
        onCaptureSessionActivate({ userId: "member", now: 300, binding: second }),
      );
      const rows = second.storage.rows;
      if (rows === undefined) return yield* Effect.die("Missing rows");
      const listed = yield* Effect.promise(() => rows.list(scope));
      expect(listed).toEqual([pdf, photos]);
      const claimed = yield* Effect.promise(() => rows.list(scope, "photos"));
      expect(claimed).toEqual([photos]);
      expect(refs).toEqual(new Set(["member/file", "member/one", "member/two"]));
      yield* Effect.promise(() => onCaptureSessionLost({ now: 400, binding: second }));
      const early = yield* Effect.promise(() =>
        sweepCaptureRetention({ now: 500, binding: second }),
      );
      expect(early).toBe(false);
      const now = yield* Clock.currentTimeMillis;
      const expired = yield* Effect.promise(() =>
        sweepCaptureRetention({ now: now + 168 * 3600000 + 10_000, binding: second }),
      );
      expect(expired).toBe(true);
      const files = yield* a`SELECT * FROM capture_file`;
      expect(files).toEqual([]);
      yield* Effect.promise(() => onCaptureSessionSignOut({ binding: second }));
    }),
  ));

test("row updates compare only touched jobs and roll back stale changes atomically", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      yield* initialize(a);
      yield* initialize(b);
      const rows = captureRows({ sql: a, valid });
      const other = captureRows({ sql: b, valid });
      yield* transaction(a)(rows.change(scope, [], [pdf, photos]));
      const updated = { ...photos, done: true as const };
      yield* transaction(b)(other.change(scope, [photos], [updated]));
      yield* transaction(a)(rows.change(scope, [pdf, photos], [photos]));
      const afterDelete = yield* other.list(scope);
      expect(afterDelete).toEqual([updated]);
      const stale = yield* transaction(a)(rows.change(scope, [photos], [pdf, updated])).pipe(
        Effect.flip,
      );
      expect(stale._tag).toBe("StorageAborted");
      const afterRollback = yield* other.list(scope);
      expect(afterRollback).toEqual([updated]);
      yield* transaction(b)(other.change(scope, [updated], []));
      const remaining = yield* a`SELECT * FROM capture_file`;
      expect(remaining).toEqual([]);
    }),
  ));

test("session changes fence late workers, shared devices and rejected names", () =>
  database(
    Effect.fnUntraced(function* (a) {
      const rejectedSlot = yield* encodeCaptureJournal([
        "rejected",
        scope.principalId,
        scope.workspaceId,
        photos.expenseId,
      ]);
      const binding = yield* openCapture(a, options(new Set()));
      const rows = binding.storage.rows;
      if (rows === undefined) return yield* Effect.die("Missing rows");
      const activate = (userId: string, ephemeral = false) =>
        Effect.promise(() => onCaptureSessionActivate({ userId, ephemeral, binding }));
      yield* activate("member");
      yield* Effect.promise(() => binding.storage.save(rejectedSlot, "[]", "[]"));
      const loaded = yield* Effect.promise(() => binding.storage.load(rejectedSlot));
      expect(loaded).toBe("[]");
      const { submission: _, ...draft } = pdf;
      yield* Effect.promise(() => rows.change(scope, [], [draft]));
      const stamp = yield* valueAt(a, newest);
      expect(stamp).not.toBeNull();
      const refused = () =>
        Effect.tryPromise({
          try: () => rows.change(scope, [draft], []),
          catch: () => "refused" as const,
        }).pipe(Effect.flip);
      yield* activate("member", true);
      yield* refused();
      yield* activate("member");
      const preserved = yield* Effect.promise(() => rows.list(scope));
      expect(preserved).toEqual([draft]);
      yield* activate("other");
      yield* refused();
      const removed = yield* valueAt(a, rejectedSlot);
      expect(removed).toBeNull();
      yield* activate("member");
      const empty = yield* Effect.promise(() => rows.list(scope));
      expect(empty).toEqual([]);
      yield* Effect.promise(() => onCaptureSessionSignOut({ binding }));
    }),
  ));

test("SQLite replay drains queued receipts and removes completed jobs", () =>
  database(
    Effect.fnUntraced(function* (sql) {
      const expense = ExpenseId.make("01937c7a-0000-7000-8000-000000000002");
      const sent: string[] = [];
      const read: string[] = [];
      const binding = yield* openCapture(sql, options(new Set()));
      const queue = makeCaptureQueue({
        storage: binding.storage,
        saveBytes: () => Promise.reject(new Error("Unexpected write")),
        removeBytes: () => Promise.resolve(),
        read: (file) => {
          read.push(file.ref._tag === "FileUri" ? file.ref.uri : file.ref._tag);
          return Promise.resolve({
            file: { ...file, sha256: `hash-${file.name}` },
            bytes: new Uint8Array(8),
          });
        },
      });
      yield* Effect.promise(() => onCaptureSessionActivate({ userId: "member", binding }));
      const rows = binding.storage.rows;
      if (rows === undefined) return yield* Effect.die("Missing rows");
      yield* Effect.promise(() => rows.change(scope, [], [pdf, photos]));
      yield* Effect.promise(() =>
        queue.drain(
          { scope, canWrite: () => true },
          {
            record: (_scope, key) => {
              sent.push(key);
              return Promise.resolve(done(expense));
            },
            upload: ({ file }) => {
              sent.push(file.ref._tag === "FileUri" ? file.ref.uri : file.ref._tag);
              return Promise.resolve(done({}));
            },
          },
        ),
      );
      expect(read).toEqual(["member/file", "member/two"]);
      expect(sent).toEqual(["pdf", "member/file", "member/two"]);
      const remaining = yield* Effect.promise(() => queue.load(scope));
      expect(remaining).toEqual([]);
      yield* Effect.promise(() => onCaptureSessionSignOut({ binding }));
    }),
  ));
