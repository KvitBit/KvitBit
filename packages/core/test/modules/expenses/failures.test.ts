import { expect, test } from "bun:test";
import { Conflict, CurrencyCode, Expenses, Forbidden, Unavailable } from "@kvitbit/domain/contract";
import { BlobStorage, BlobUnavailable } from "@kvitbit/domain/ports";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import { ExpenseSuppliers, ExpensesRepo, makeExpenses } from "../../../src/modules/expenses";
import { FxFixings } from "../../../src/shared/fx";
import { StoreUnavailable, UniqueViolation } from "../../../src/store/CoreStore";
import { MemoryBlobStorage, member } from "../../helpers";
import {
  asCaller,
  attachmentFields,
  bytesOf,
  czkInput,
  expenseId,
  HEIC_HEAD,
  record,
  scenario,
} from "./fixtures";

const owner = member("owner");
const database = Unavailable.make({ dependency: "database" });
const down = () => Effect.fail(StoreUnavailable.make({}));
const pdf = (text: string) => ({
  name: "receipt.pdf",
  contentType: "application/pdf",
  bytes: bytesOf(`%PDF-${text}`),
});
const receipt = Effect.gen(function* () {
  const expenses = yield* Expenses;
  const saved = yield* record(czkInput);
  const id = expenseId(saved);
  const attached = yield* expenses.attach(owner, id, pdf("original"));
  const file = yield* attachmentFields(attached);
  return { expenses, id, file };
});
const withRepo = (patch: Partial<ExpensesRepo["Service"]>) =>
  Effect.gen(function* () {
    const repo = yield* ExpensesRepo;
    return yield* makeExpenses().pipe(Effect.provideService(ExpensesRepo, { ...repo, ...patch }));
  });
const defect = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit) && exit.cause.pipe(Cause.findDefect, Result.getOrUndefined);

test("contacts-only tokens cannot read expenses or download or detach receipts", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const { expenses, id, file } = yield* receipt;
      const outsider = member("member", { scopes: ["contacts:read"] });
      const denied = asCaller(outsider);
      const get = yield* expenses.get(outsider, id).pipe(denied, Effect.flip);
      const read = yield* expenses.attachment(outsider, id, file.id).pipe(denied, Effect.flip);
      const detach = yield* expenses.detach(outsider, id, file.id).pipe(denied, Effect.flip);
      expect(get).toEqual(Forbidden.make({ action: "expense.read" }));
      expect(read).toEqual(Forbidden.make({ action: "expense.attachment.read" }));
      expect(detach).toEqual(Forbidden.make({ action: "expense.write" }));
      yield* expenses.attachment(owner, id, file.id);
    }),
  );
  expect(exit).toEqual(Exit.succeed(undefined));
});

test("supplier errors block recording and editing without changing the saved expense", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const expenses = yield* Expenses;
      const original = yield* record(czkInput);
      const id = expenseId(original);
      const invalid = yield* Effect.flip(
        expenses.record(owner, { ...czkInput, supplier: { ico: "27074359" } }),
      );
      expect(invalid).toMatchObject({
        _tag: "Invalid",
        issues: [{ code: "ico.checksum", path: ["supplier", "ico"] }],
      });
      const registry = Unavailable.make({ dependency: "company_registry" });
      const suppliers = yield* ExpenseSuppliers;
      const offline = yield* makeExpenses().pipe(
        Effect.provideService(ExpenseSuppliers, {
          ...suppliers,
          fromIco: () => Effect.fail(registry),
        }),
      );
      const supplier = { ico: "27074358" };
      const create = yield* Effect.flip(offline.record(owner, { ...czkInput, supplier }));
      const edit = yield* Effect.flip(offline.edit(owner, id, { supplier }, 1));
      expect(create).toEqual(registry);
      expect(edit).toEqual(registry);
      const current = yield* expenses.get(owner, id);
      expect(current).toEqual(original);
      const page = yield* expenses.list(owner, {});
      expect(page.items).toHaveLength(1);
    }),
  );
  expect(exit).toEqual(Exit.succeed(undefined));
});

test("fixing and attachment lookup outages roll back new and edited expenses", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const expenses = yield* Expenses;
      const original = yield* record(czkInput);
      const id = expenseId(original);
      const rates = yield* makeExpenses().pipe(Effect.provideService(FxFixings, { fixing: down }));
      const fx = yield* Effect.flip(
        rates.record(owner, { ...czkInput, currency: CurrencyCode.make("EUR") }),
      );
      expect(fx).toEqual(database);
      const offline = yield* withRepo({ attachmentsOf: down });
      const create = yield* Effect.flip(offline.record(owner, czkInput));
      const edit = yield* Effect.flip(offline.edit(owner, id, { note: "changed" }, 1));
      expect(create).toEqual(database);
      expect(edit).toEqual(database);
      const current = yield* expenses.get(owner, id);
      expect(current).toEqual(original);
      const page = yield* expenses.list(owner, {});
      expect(page.items).toHaveLength(1);
    }),
  );
  expect(exit).toEqual(Exit.succeed(undefined));
});

test("unavailable expense reads and locks cannot acknowledge a removal or upload", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const { expenses, id, file } = yield* receipt;
      const offline = yield* withRepo({ detail: down, page: down, get: down, lock: down });
      const errors = [
        yield* Effect.flip(offline.get(owner, id)),
        yield* Effect.flip(offline.list(owner, {})),
        yield* Effect.flip(offline.remove(owner, id, file.expenseRevision)),
        yield* Effect.flip(offline.attach(owner, id, pdf("another"))),
        yield* Effect.flip(offline.edit(owner, id, { note: "changed" }, file.expenseRevision)),
      ];
      for (const error of errors) expect(error).toEqual(database);
      yield* expenses.attachment(owner, id, file.id);
    }),
  );
  expect(exit).toEqual(Exit.succeed(undefined));
});

test("receipt operations distinguish database outages from blob outages", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const { expenses, id, file } = yield* receipt;
      const offline = yield* withRepo({ findAttachment: down });
      const read = yield* Effect.flip(offline.attachment(owner, id, file.id));
      const detach = yield* Effect.flip(offline.detach(owner, id, file.id));
      expect(read).toEqual(database);
      expect(detach).toEqual(database);
      const blobs = yield* BlobStorage;
      const unavailable = yield* makeExpenses().pipe(
        Effect.provideService(BlobStorage, {
          ...blobs,
          get: () => Effect.fail(BlobUnavailable.make({})),
        }),
      );
      const download = yield* Effect.flip(unavailable.attachment(owner, id, file.id));
      expect(download).toEqual(Unavailable.make({ dependency: "blob_storage" }));
      yield* expenses.attachment(owner, id, file.id);
    }),
  );
  expect(exit).toEqual(Exit.succeed(undefined));
});

test("unexpected uniqueness failures retain the original defect and roll back writes", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const { expenses, id, file } = yield* receipt;
      const before = yield* expenses.get(owner, id);
      const violation = UniqueViolation.make({ collection: "expenses", constraint: "unexpected" });
      const fail = () => Effect.fail(violation);
      const failing = yield* withRepo({ insert: fail, update: fail });
      const failures = [
        yield* Effect.exit(failing.record(owner, czkInput)),
        yield* Effect.exit(failing.edit(owner, id, { note: "new" }, file.expenseRevision)),
        yield* Effect.exit(failing.remove(owner, id, file.expenseRevision)),
        yield* Effect.exit(failing.attach(owner, id, pdf("another"))),
        yield* Effect.exit(failing.detach(owner, id, file.id)),
      ];
      for (const failure of failures) expect(failure.pipe(defect)).toEqual(violation);
      const after = yield* expenses.get(owner, id);
      expect(after).toEqual(before);
      yield* expenses.attachment(owner, id, file.id);
    }),
  );
  expect(exit).toEqual(Exit.succeed(undefined));
});

test("a conflict under the expense lock preserves the receipt and discards the new upload", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const { expenses, id, file } = yield* receipt;
      const blobs = yield* MemoryBlobStorage;
      const before = yield* Ref.get(blobs.blobs);
      const conflict = Conflict.make({
        reason: "revision_changed",
        currentRevision: file.expenseRevision,
      });
      const failing = yield* withRepo({ update: () => Effect.fail(conflict) });
      const attach = yield* Effect.exit(failing.attach(owner, id, pdf("another")));
      const detach = yield* Effect.exit(failing.detach(owner, id, file.id));
      expect(attach.pipe(defect)).toEqual(conflict);
      expect(detach.pipe(defect)).toEqual(conflict);
      const after = yield* Ref.get(blobs.blobs);
      expect(after).toEqual(before);
      yield* expenses.attachment(owner, id, file.id);
    }),
  );
  expect(exit).toEqual(Exit.succeed(undefined));
});

test("a HEIC stream ending midway through a compatible brand is rejected", async () => {
  const exit = await scenario(
    Effect.gen(function* () {
      const expenses = yield* Expenses;
      const saved = yield* record(czkInput);
      const id = expenseId(saved);
      const rejected = yield* Effect.flip(
        expenses.attach(owner, id, {
          name: "short.heic",
          contentType: "image/heic",
          bytes: Stream.make(HEIC_HEAD.slice(0, -1)),
        }),
      );
      expect(rejected).toMatchObject({
        _tag: "Invalid",
        issues: [{ code: "attachment.type_rejected" }],
      });
      const blobs = yield* MemoryBlobStorage;
      const remaining = yield* Ref.get(blobs.blobs);
      expect(remaining.size).toBe(0);
    }),
  );
  expect(exit).toEqual(Exit.succeed(undefined));
});
