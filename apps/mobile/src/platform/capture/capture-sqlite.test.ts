import { expect, test } from "bun:test";
import { ExpenseId, WorkspaceId, WorkspaceSlug } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import type { CaptureJob } from "../../features/expenses/capture-journal";
import { encodeCaptureJournal } from "../../features/expenses/capture-journal";
import { makeCaptureQueue } from "../../features/expenses/capture-queue";
import { initialize, transaction } from "../../local/sqlite-store";
import { database } from "../../testing/sqlite";
import { makeSqliteLocks } from "../sqlite-lock-factory";
import { done, fileUriRef, type SavedFileRef } from "../transfer/http";
import { lost, newest, prefix, unavailableRef } from "./capture-keys";
import { captureRows, valueAt } from "./capture-rows";
import {
  onCaptureSessionActivate,
  onCaptureSessionLost,
  onCaptureSessionSignOut,
  sweepCaptureRetention,
} from "./capture-session";
import { openCapture } from "./capture-sqlite";
import { captureStorage } from "./capture-storage";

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
    payload: { status: "incomplete", currency: "CZK" },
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
const slot = prefix + Effect.runSync(encodeCaptureJournal([scope.principalId, scope.workspaceId]));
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
const options = (values: Map<string, string>, refs: Set<string>) => ({
  locks,
  valid,
  run: <A, E>(work: Effect.Effect<A, E>) => work,
  collect: (_user: string, kept: ReadonlySet<string>) => {
    for (const ref of kept) refs.add(ref);
    return Promise.resolve();
  },
  source: {
    getAllKeys: () => Promise.resolve([...values.keys()]),
    getItem: (key: string) => Promise.resolve(values.get(key) ?? null),
    removeItem: (key: string) => {
      values.delete(key);
      return Promise.resolve();
    },
  },
});

test("real upgrade preserves order, partial progress, retention and references across reopen", () =>
  database(
    Effect.fnUntraced(function* (a, b) {
      const values = new Map([
        [slot, yield* encodeCaptureJournal([pdf, photos])],
        [lost, "100"],
        [newest, "200"],
      ]);
      const refs = new Set<string>();
      const deps = options(values, refs);
      yield* initialize(a);
      yield* Effect.scoped(openCapture(a, deps));
      expect(values.size).toBe(0);
      const loss = yield* valueAt(a, lost);
      expect(loss).toBe("100");
      const activity = yield* valueAt(a, newest);
      expect(activity).toBe("200");
      yield* initialize(b);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* openCapture(b, deps);
          yield* Effect.promise(() => onCaptureSessionActivate({ userId: "member", now: 300 }));
          const rows = captureStorage.rows;
          if (rows === undefined) return yield* Effect.die("Missing rows");
          const listed = yield* Effect.promise(() => rows.list(scope));
          expect(listed).toEqual([pdf, photos]);
          const claimed = yield* Effect.promise(() => rows.list(scope, "photos"));
          expect(claimed).toEqual([photos]);
          expect(refs).toEqual(new Set(["member/file", "member/one", "member/two"]));
          yield* Effect.promise(() => onCaptureSessionLost(400));
          const early = yield* Effect.promise(() => sweepCaptureRetention(500));
          expect(early).toBe(false);
          const expired = yield* Effect.promise(() => sweepCaptureRetention(200 + 168 * 3600000));
          expect(expired).toBe(true);
          const files = yield* a`SELECT * FROM capture_file`;
          expect(files).toEqual([]);
          yield* Effect.promise(() => onCaptureSessionSignOut());
        }),
      );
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

test("wrong owner, workspace, duplicate keys and impossible partial progress preserve legacy input", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* initialize(a);
      for (const broken of [
        { ...pdf, scope: { ...scope, principalId: "other" } },
        {
          ...pdf,
          scope: {
            ...scope,
            workspaceId: WorkspaceId.make("01937c7a-0000-7000-8000-000000000003"),
          },
        },
        { ...pdf, files: [receipt("one"), receipt("one")] },
        { ...photos, expenseId: null },
      ]) {
        const legacy = yield* encodeCaptureJournal([broken]);
        const values = new Map([[slot, legacy]]);
        const error = yield* Effect.scoped(openCapture(a, options(values, new Set()))).pipe(
          Effect.flip,
        );
        expect(error._tag).toBe("StorageAborted");
        expect(values.get(slot)).toBe(legacy);
        const jobs = yield* a`SELECT * FROM capture_job`;
        expect(jobs).toEqual([]);
      }
    }),
  ));

test("session changes fence late workers, shared devices and rejected names", () =>
  database(
    Effect.fnUntraced(function* (a) {
      yield* initialize(a);
      const rejectedSlot = yield* encodeCaptureJournal([
        "rejected",
        scope.principalId,
        scope.workspaceId,
        photos.expenseId,
      ]);
      const values = new Map([[prefix + rejectedSlot, "[]"]]);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const binding = yield* openCapture(a, options(values, new Set()));
          const rows = binding.storage.rows;
          if (rows === undefined) return yield* Effect.die("Missing rows");
          const activate = (userId: string, ephemeral = false) =>
            Effect.promise(() => onCaptureSessionActivate({ userId, ephemeral }));
          yield* activate("member");
          const loaded = yield* Effect.promise(() => binding.storage.load(rejectedSlot));
          expect(loaded).toBe("[]");
          yield* Effect.promise(() => binding.storage.save(rejectedSlot, "[]", "[]"));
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
          yield* Effect.promise(() => onCaptureSessionSignOut());
        }),
      );
    }),
  ));

test("SQLite replay isolates historical unowned paths and resumes valid siblings", () =>
  database(
    Effect.fnUntraced(function* (sql) {
      const expense = ExpenseId.make("01937c7a-0000-7000-8000-000000000002");
      const old = (key: string, path: string) => ({
        ...receipt(key),
        file: { ...receipt(key).file, ref: fileUriRef(`file:///files/expense-capture/${path}`) },
      });
      const mixed = {
        ...photos,
        files: [
          ...photos.files,
          old("three", "anon/three/scan.jpg"),
          old("four", "four/photo.jpg"),
          old("five", "other/five/photo.jpg"),
        ],
      };
      const text = yield* encodeCaptureJournal([pdf, mixed]);
      const values = new Map([[slot, text]]);
      const sent: string[] = [];
      const read: string[] = [];
      const queue = makeCaptureQueue({
        storage: captureStorage,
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
      yield* initialize(sql);
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* openCapture(sql, options(values, new Set()));
          yield* Effect.promise(() => onCaptureSessionActivate({ userId: "member" }));
          const jobs = yield* Effect.promise(() => queue.load(scope));
          expect(jobs[1]?.files[2]?.file.ref).toEqual(unavailableRef("three"));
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
          const rejected = yield* Effect.promise(() => queue.loadRejected(scope, expense));
          expect(rejected).toHaveLength(3);
          const remaining = yield* Effect.promise(() => queue.load(scope));
          expect(remaining).toEqual([]);
          yield* Effect.promise(() => onCaptureSessionSignOut());
        }),
      );
    }),
  ));
