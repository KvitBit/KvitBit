import { describe, expect, test } from "bun:test";
import { DocumentId, NotFound, NumberingSeriesId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { CoreStore, StoreUnavailable, UniqueViolation } from "../src/store/CoreStore";
import { defineCollection, MemoryTables } from "../src/store/tables";
import { ensureDocumentRow, member, runTest, WORKSPACE_A, WORKSPACE_B } from "./helpers";
import { successOf } from "./modules/contacts/harness";

const Contact = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  email: Schema.String,
});
const Contacts = defineCollection<typeof Contact.Type>({
  name: "store_contacts",
  entity: "Contact",
  schema: Contact,
  unique: [{ name: "contact_email", scope: "workspace", key: (row) => [row.email] }],
});
const contact = (id: string) => ({
  id,
  workspaceId: WORKSPACE_A,
  revision: 0,
  email: `${id}@example.cz`,
});

describe("in-memory store failures", () => {
  test("update reports foreign rows as missing and preserves the row on a unique conflict", async () => {
    const exit = await runTest(
      member("owner"),
      Effect.gen(function* () {
        const store = yield* CoreStore;
        const contacts = (yield* MemoryTables).collection(Contacts);
        const first = yield* store.transaction(contacts.insert(contact("first")));
        const second = yield* store.transaction(contacts.insert(contact("second")));
        const foreign = yield* Effect.flip(
          store.transaction(
            contacts.update({ ...first, workspaceId: WORKSPACE_B }, first.revision),
          ),
        );
        const duplicate = yield* Effect.flip(
          store.transaction(
            Effect.gen(function* () {
              const locked = yield* contacts.lock(WORKSPACE_A, first.id);
              return yield* contacts.update({ ...locked, email: second.email }, locked.revision);
            }),
          ),
        );
        const saved = yield* contacts.get(WORKSPACE_A, first.id);
        return { foreign, duplicate, saved, first };
      }),
    );
    const { foreign, duplicate, saved, first } = successOf(exit);
    expect(foreign).toEqual(NotFound.make({ entity: "Contact", id: first.id }));
    expect(duplicate).toEqual(
      UniqueViolation.make({ collection: Contacts.name, constraint: "contact_email" }),
    );
    expect(saved).toEqual(first);
  });

  test("a write outside a transaction identifies the offending operation", async () => {
    const exit = await runTest(
      member("owner"),
      Effect.gen(function* () {
        const contacts = (yield* MemoryTables).collection(Contacts);
        return yield* contacts.insert(contact("outside"));
      }),
    );
    const defect = Exit.isFailure(exit) && exit.cause.pipe(Cause.findDefect, Result.getOrUndefined);
    expect(defect).toBeInstanceOf(Error);
    expect(defect).toMatchObject({
      message: expect.stringContaining("insert outside a transaction"),
    });
  });

  test("a counter write outage rolls back the reservation so a retry gets the same number", async () => {
    const exit = await runTest(
      member("owner"),
      Effect.gen(function* () {
        const store = yield* CoreStore;
        const documentId = DocumentId.make("01900000-0000-7000-8000-0000000df001");
        const key = {
          workspaceId: WORKSPACE_A,
          seriesId: NumberingSeriesId.make("01900000-0000-7000-8000-000000005001"),
          period: "2026",
        };
        yield* store.transaction(ensureDocumentRow(WORKSPACE_A, documentId));
        const allocate = Effect.gen(function* () {
          const activeStore = yield* CoreStore;
          const sequence = yield* activeStore.counters.lock(key);
          const number = `INV-${sequence}`;
          yield* activeStore.reservations.tryReserve({
            workspaceId: key.workspaceId,
            kind: "invoice",
            number,
            seriesId: key.seriesId,
            documentId,
          });
          yield* activeStore.counters.set(key, sequence + 1);
          return { sequence, number };
        });
        const outage = StoreUnavailable.make({});
        const broken = allocate.pipe(
          Effect.provideService(CoreStore, {
            ...store,
            counters: { ...store.counters, set: () => Effect.fail(outage) },
          }),
        );
        const failure = yield* Effect.flip(store.transaction(broken));
        const next = yield* store.counters.peek(key);
        const retry = yield* store.transaction(allocate);
        return { failure, next, retry };
      }),
    );
    const { failure, next, retry } = successOf(exit);
    expect(failure).toEqual(StoreUnavailable.make({}));
    expect(next).toBe(1);
    expect(retry).toEqual({ sequence: 1, number: "INV-1" });
  });
});
