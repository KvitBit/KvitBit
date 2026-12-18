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
import { defineCollection, MemoryTables } from "../../store/tables";
import type { AddressBookRow, ContactsBackendSetting } from "./model";
import { AddressBookRowSchema } from "./model";
import { ContactsBackend } from "./ports";

// EntityKind has no AddressBook yet (packages/domain/src/vocabulary.ts is formally guarded);
// a missing book is reported as a Workspace setting that does not exist.
export const AddressBooksTable = defineCollection<AddressBookRow>({
  name: "address_books",
  entity: "Workspace",
  schema: AddressBookRowSchema,
  view: true,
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
    /** Keeps the revision: health bookkeeping only. */
    readonly overwrite: (
      next: AddressBookRow,
    ) => Effect.Effect<AddressBookRow, NotFound | StoreUnavailable>;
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

/** `workspaces.contacts_backend` and `workspaces.address_book_id`. */
export class ContactsBackendRepo extends Context.Service<
  ContactsBackendRepo,
  {
    readonly get: (
      workspaceId: WorkspaceId,
    ) => Effect.Effect<ContactsBackendSetting, StoreUnavailable>;
    /** Writes the setting without bumping the Workspace revision. */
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
      const table = (yield* MemoryTables).collection(AddressBooksTable);
      return {
        get: Effect.fn("AddressBooksRepo.get")((workspaceId, id) => table.get(workspaceId, id)),
        lock: Effect.fn("AddressBooksRepo.lock")((workspaceId, id) => table.lock(workspaceId, id)),
        getForUpdate: Effect.fn("AddressBooksRepo.getForUpdate")(
          (workspaceId, id, expectedRevision) =>
            table.getForUpdate(workspaceId, id, expectedRevision),
        ),
        insert: Effect.fn("AddressBooksRepo.insert")((row) => table.insert(row)),
        update: Effect.fn("AddressBooksRepo.update")((next, expectedRevision) =>
          table.update(next, expectedRevision),
        ),
        overwrite: Effect.fn("AddressBooksRepo.overwrite")((next) =>
          table.overwrite(next).pipe(Effect.catchTag("UniqueViolation", (e) => Effect.die(e))),
        ),
        remove: Effect.fn("AddressBooksRepo.remove")((workspaceId, id, expectedRevision) =>
          table.remove(workspaceId, id, expectedRevision),
        ),
        list: Effect.fn("AddressBooksRepo.list")((workspaceId) =>
          table.list(workspaceId, { orderBy: ["name"] }),
        ),
        listDue: Effect.fn("AddressBooksRepo.listDue")((now) =>
          Effect.map(table.listGlobal(), (rows) =>
            EffectArray.filter(rows, (row) => row.nextProbeAt !== null && row.nextProbeAt <= now),
          ),
        ),
      };
    }),
  );

const BackendRowSchema = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  backend: ContactsBackend,
  addressBookId: Schema.NullOr(Schema.String),
});

// In memory the two workspaces columns are a side table keyed by the Workspace id.
const BackendTable = defineCollection({
  name: "workspace_contacts_backend",
  entity: "Workspace",
  schema: BackendRowSchema,
  view: true,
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
                .overwrite(row)
                .pipe(Effect.catchTags({ NotFound: Effect.die, UniqueViolation: Effect.die }))
            : table.insert(row).pipe(Effect.catchTag("UniqueViolation", (e) => Effect.die(e)));
        }),
      };
    }),
  );
