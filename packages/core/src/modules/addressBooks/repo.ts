/**
 * Repository ports of the address book module (conventions in src/store/tables.ts) and their
 * in-memory implementations. `address_books` is operational data: it holds sealed credentials
 * and stays out of the Workspace export.
 */
import type { Conflict, NotFound } from "@kvitbit/domain/contract";
import { WorkspaceId } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { StoreUnavailable, UniqueViolation } from "../../store/CoreStore";
import { type Collection, defineCollection, MemoryTables } from "../../store/tables";
import type { AddressBookHealthPatch } from "./healthRepo";
import type { AddressBookRow, ContactsBackendSetting } from "./model";
import { AddressBookRowSchema } from "./model";
import { AddressBookHealth, ContactsBackend } from "./ports";

// EntityKind has no AddressBook yet (packages/domain/src/vocabulary.ts is formally guarded);
// a missing book is reported as a Workspace setting that does not exist.
export const AddressBooksTable = defineCollection<AddressBookRow>({
  name: "address_books",
  entity: "Workspace",
  schema: AddressBookRowSchema,
});

const HealthStateSchema = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  health: AddressBookHealth,
  outageId: Schema.NullOr(Schema.String),
  unstableSince: Schema.NullOr(Schema.String),
  consecutiveFailures: Schema.Int,
  probeAttempt: Schema.Int,
  lastProbeAt: Schema.NullOr(Schema.String),
  nextProbeAt: Schema.NullOr(Schema.String),
});
type HealthStateRow = typeof HealthStateSchema.Type;

const AddressBookHealthTable = defineCollection<HealthStateRow>({
  name: "address_book_health_states",
  entity: "Workspace",
  schema: HealthStateSchema,
});

const mergeHealth = (row: AddressBookRow, health: Option.Option<HealthStateRow>): AddressBookRow =>
  Option.match(health, {
    onNone: () => row,
    onSome: (h) => ({
      ...row,
      health: h.health,
      outageId: h.outageId,
      unstableSince: h.unstableSince,
      consecutiveFailures: h.consecutiveFailures,
      probeAttempt: h.probeAttempt,
      lastProbeAt: h.lastProbeAt,
      nextProbeAt: h.nextProbeAt,
    }),
  });

const healthPatchOf = (row: AddressBookRow): AddressBookHealthPatch => ({
  health: row.health,
  outageId: row.outageId,
  unstableSince: row.unstableSince,
  consecutiveFailures: row.consecutiveFailures,
  probeAttempt: row.probeAttempt,
  lastProbeAt: row.lastProbeAt,
  nextProbeAt: row.nextProbeAt,
});

export class AddressBooksRepo extends Context.Service<
  AddressBooksRepo,
  {
    readonly get: (
      workspaceId: WorkspaceId,
      id: string,
    ) => Effect.Effect<AddressBookRow, NotFound | StoreUnavailable>;
    readonly lock: (
      workspaceId: WorkspaceId,
      id: string,
    ) => Effect.Effect<AddressBookRow, NotFound | StoreUnavailable>;
    readonly getForUpdate: (
      workspaceId: WorkspaceId,
      id: string,
      expectedRevision: number,
    ) => Effect.Effect<AddressBookRow, NotFound | Conflict | StoreUnavailable>;
    readonly insert: (
      row: AddressBookRow,
    ) => Effect.Effect<AddressBookRow, UniqueViolation | StoreUnavailable>;
    /** Compare-and-set, revision + 1 (user edits). */
    readonly update: (
      next: AddressBookRow,
      expectedRevision: number,
    ) => Effect.Effect<AddressBookRow, NotFound | Conflict | UniqueViolation | StoreUnavailable>;
    /** Persists server health bookkeeping in `address_book_health_states` without bumping `address_books.revision`. */
    readonly writeHealth: (
      workspaceId: WorkspaceId,
      id: string,
      patch: AddressBookHealthPatch,
    ) => Effect.Effect<void, StoreUnavailable>;
    readonly remove: (
      workspaceId: WorkspaceId,
      id: string,
      expectedRevision: number,
    ) => Effect.Effect<void, NotFound | Conflict | StoreUnavailable>;
    /** The Workspace's books by name then id. */
    readonly list: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<ReadonlyArray<AddressBookRow>, StoreUnavailable>;
    /** Books of every Workspace with `nextProbeAt <= now` (core-internal probe workflow). */
    readonly listDue: (
      now: string,
    ) => Effect.Effect<ReadonlyArray<AddressBookRow>, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/addressBooks/repo/AddressBooksRepo") {}

/** `workspace_contacts_backend`: per-workspace BYO address book pointer. */
export class ContactsBackendRepo extends Context.Service<
  ContactsBackendRepo,
  {
    readonly get: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<ContactsBackendSetting, StoreUnavailable>;
    /** Writes the pointer in `workspace_contacts_backend` without mutating `workspaces`. */
    readonly set: (
      workspaceId: WorkspaceId,
      setting: ContactsBackendSetting,
    ) => Effect.Effect<void, StoreUnavailable>;
  }
>()("@kvitbit/core/modules/addressBooks/repo/ContactsBackendRepo") {}

export const AddressBooksRepoMemory: Layer.Layer<AddressBooksRepo, never, MemoryTables> =
  Layer.effect(
    AddressBooksRepo,
    Effect.gen(function* () {
      const tables = yield* MemoryTables;
      const table = tables.collection(AddressBooksTable);
      const healthTable = tables.collection(AddressBookHealthTable);
      const hydrate = hydrateBook(healthTable);
      const upsertHealth = upsertHealthState(healthTable);
      return {
        get: Effect.fn("AddressBooksRepo.get")((workspaceId, id) =>
          Effect.flatMap(table.get(workspaceId, id), hydrate),
        ),
        lock: Effect.fn("AddressBooksRepo.lock")((workspaceId, id) =>
          Effect.flatMap(table.lock(workspaceId, id), hydrate),
        ),
        getForUpdate: Effect.fn("AddressBooksRepo.getForUpdate")(
          (workspaceId, id, expectedRevision) =>
            Effect.flatMap(table.getForUpdate(workspaceId, id, expectedRevision), hydrate),
        ),
        insert: Effect.fn("AddressBooksRepo.insert")(function* (row) {
          const inserted = yield* table.insert(row);
          yield* upsertHealth(inserted.workspaceId, inserted.id, healthPatchOf(inserted));
          return inserted;
        }),
        update: Effect.fn("AddressBooksRepo.update")(function* (next, expectedRevision) {
          const updated = yield* table.update(next, expectedRevision);
          yield* upsertHealth(updated.workspaceId, updated.id, healthPatchOf(updated));
          return updated;
        }),
        writeHealth: Effect.fn("AddressBooksRepo.writeHealth")(function* (workspaceId, id, patch) {
          const existing = yield* table.find(workspaceId, id);
          if (Option.isNone(existing)) return;
          yield* upsertHealth(workspaceId, id, patch);
        }),
        remove: removeBookAndHealth(table, healthTable),
        list: Effect.fn("AddressBooksRepo.list")((workspaceId) =>
          Effect.flatMap(table.list(workspaceId, { orderBy: ["name"] }), (rows) =>
            Effect.forEach(rows, hydrate, { concurrency: 1 }),
          ),
        ),
        listDue: Effect.fn("AddressBooksRepo.listDue")((now) =>
          Effect.flatMap(table.listGlobal(), (rows) =>
            Effect.map(Effect.forEach(rows, hydrate, { concurrency: 1 }), (hydrated) =>
              EffectArray.filter(hydrated, isBookDue(now)),
            ),
          ),
        ),
      };
    }),
  );

type BookCollection = Collection<AddressBookRow>;
type HealthCollection = Collection<HealthStateRow>;

function hydrateBook(healthTable: HealthCollection) {
  return (row: AddressBookRow) =>
    Effect.map(healthTable.find(row.workspaceId, row.id), (h) => mergeHealth(row, h));
}

function upsertHealthState(healthTable: HealthCollection) {
  return Effect.fnUntraced(function* (
    workspaceId: WorkspaceId,
    id: string,
    patch: AddressBookHealthPatch,
  ) {
    const existing = yield* healthTable.find(workspaceId, id);
    if (Option.isSome(existing)) {
      yield* healthTable.update({ ...existing.value, ...patch }, existing.value.revision).pipe(
        Effect.catchTags({
          NotFound: Effect.die,
          Conflict: Effect.die,
          UniqueViolation: Effect.die,
        }),
      );
      return;
    }
    yield* healthTable
      .insert({ id, workspaceId, revision: 1, ...patch })
      .pipe(Effect.catchTag("UniqueViolation", (e) => Effect.die(e)));
  });
}

function isBookDue(now: string) {
  return (row: AddressBookRow): boolean => row.nextProbeAt !== null && row.nextProbeAt <= now;
}

function removeBookAndHealth(table: BookCollection, healthTable: HealthCollection) {
  return Effect.fn("AddressBooksRepo.remove")(function* (
    workspaceId: WorkspaceId,
    id: string,
    expectedRevision: number,
  ) {
    yield* table.remove(workspaceId, id, expectedRevision);
    const existing = yield* healthTable.find(workspaceId, id);
    if (Option.isNone(existing)) return;
    yield* healthTable
      .remove(workspaceId, id, existing.value.revision)
      .pipe(Effect.catchTags({ NotFound: () => Effect.void, Conflict: Effect.die }));
  });
}

const BackendRowSchema = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  backend: ContactsBackend,
  addressBookId: Schema.NullOr(Schema.String),
});

const BackendTable = defineCollection({
  name: "workspace_contacts_backend",
  entity: "Workspace",
  schema: BackendRowSchema,
});

export const ContactsBackendRepoMemory: Layer.Layer<ContactsBackendRepo, never, MemoryTables> =
  Layer.effect(
    ContactsBackendRepo,
    Effect.gen(function* () {
      const table = (yield* MemoryTables).collection(BackendTable);
      return {
        get: Effect.fn("ContactsBackendRepo.get")((workspaceId) =>
          Effect.map(
            table.find(workspaceId, workspaceId),
            Option.match({
              onNone: (): ContactsBackendSetting => ({ backend: "builtin" }),
              onSome: (row): ContactsBackendSetting =>
                row.backend === "byo" && row.addressBookId !== null
                  ? { backend: "byo", addressBookId: row.addressBookId }
                  : { backend: "builtin" },
            }),
          ),
        ),
        set: Effect.fn("ContactsBackendRepo.set")(function* (workspaceId, setting) {
          const row = {
            id: workspaceId,
            workspaceId,
            revision: 1,
            backend: setting.backend,
            addressBookId: setting.backend === "byo" ? setting.addressBookId : null,
          };
          const existing = yield* table.find(workspaceId, workspaceId);
          yield* Option.isSome(existing)
            ? table
                .update({ ...row, revision: existing.value.revision }, existing.value.revision)
                .pipe(
                  Effect.catchTags({
                    NotFound: Effect.die,
                    Conflict: Effect.die,
                    UniqueViolation: Effect.die,
                  }),
                )
            : table.insert(row).pipe(Effect.catchTag("UniqueViolation", (e) => Effect.die(e)));
        }),
      };
    }),
  );
