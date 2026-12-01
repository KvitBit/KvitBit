/**
 * `AddressBooksRepo` over `address_books` and `ContactsBackendRepo` over the
 * `workspaces.contacts_backend`/`address_book_id` columns (carddav-design §1, §8).
 */
import { AddressBooksModule, AddressBooksRepo, ContactsBackendRepo } from "@kvitbit/core";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { decodeStored } from "../codec";
import { unavailable } from "../errors";
import { col, decodeEach, makeTable, type TableSpec } from "../table";

type AddressBookRow = AddressBooksModule.AddressBookRow;

const decodeRow = decodeStored(AddressBooksModule.AddressBookRowSchema);

const spec: TableSpec<AddressBookRow> = {
  table: "address_books",
  collection: "address_books",
  // Matches AddressBooksTable: EntityKind has no AddressBook yet.
  entity: "Workspace",
  select: Arr.join(
    [
      "id::text as id",
      `workspace_id::text as "workspaceId"`,
      "revision",
      "name",
      "kind",
      "url",
      `auth_ciphertext as "authCiphertext"`,
      "health",
      `outage_id as "outageId"`,
      col.instant("unstable_since", "unstableSince"),
      `consecutive_failures as "consecutiveFailures"`,
      `probe_attempt as "probeAttempt"`,
      col.instant("last_probe_at", "lastProbeAt"),
      col.instant("next_probe_at", "nextProbeAt"),
      col.instant("created_at", "createdAt"),
      col.instant("updated_at", "updatedAt"),
    ],
    ", ",
  ),
  decode: decodeEach(decodeRow),
  encode: (row) => ({
    id: row.id,
    workspace_id: row.workspaceId,
    name: row.name,
    kind: row.kind,
    url: row.url,
    auth_ciphertext: row.authCiphertext,
    health: row.health,
    outage_id: row.outageId,
    unstable_since: row.unstableSince,
    consecutive_failures: row.consecutiveFailures,
    probe_attempt: row.probeAttempt,
    last_probe_at: row.lastProbeAt,
    next_probe_at: row.nextProbeAt,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  }),
};

export const AddressBooksRepoSql: Layer.Layer<AddressBooksRepo, never, SqlClient.SqlClient> =
  Layer.effect(
    AddressBooksRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const table = makeTable(sql, spec);
      return AddressBooksRepo.of({
        get: table.get,
        lock: table.lock,
        getForUpdate: table.getForUpdate,
        insert: table.insert,
        update: table.update,
        // No unique constraint other than the key covers columns an overwrite changes.
        overwrite: Effect.fn("AddressBooksRepo.overwrite")((next) =>
          table.overwrite(next).pipe(Effect.catchTag("UniqueViolation", (e) => Effect.die(e))),
        ),
        remove: table.remove,
        list: Effect.fn("AddressBooksRepo.list")((workspaceId) =>
          table.select(workspaceId, undefined, sql`order by name collate "C", id`),
        ),
        listDue: Effect.fn("AddressBooksRepo.listDue")((now) =>
          table.selectGlobal(
            sql`next_probe_at <= ${now}::timestamptz`,
            sql`order by next_probe_at, id`,
          ),
        ),
      });
    }),
  );

const decodeBackend = decodeStored(AddressBooksModule.ContactsBackendSettingSchema);

export const ContactsBackendRepoSql: Layer.Layer<ContactsBackendRepo, never, SqlClient.SqlClient> =
  Layer.effect(
    ContactsBackendRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return ContactsBackendRepo.of({
        get: Effect.fn("ContactsBackendRepo.get")((workspaceId) =>
          unavailable(
            sql<{ backend: string; address_book_id: string | null }>`
              select contacts_backend as backend, address_book_id::text as address_book_id
              from workspaces where id = ${workspaceId}`,
          ).pipe(
            Effect.map(([row]) =>
              row?.backend === "byo" && row.address_book_id !== null
                ? decodeBackend({ backend: "byo", addressBookId: row.address_book_id })
                : decodeBackend({ backend: "builtin" }),
            ),
          ),
        ),
        // Leaves `revision` and `updated_at`: the setting is not a Workspace edit.
        set: Effect.fn("ContactsBackendRepo.set")((workspaceId, setting) =>
          unavailable(
            sql`update workspaces
              set contacts_backend = ${setting.backend},
                address_book_id = ${setting.backend === "byo" ? setting.addressBookId : null}
              where id = ${workspaceId}`,
          ).pipe(Effect.asVoid),
        ),
      });
    }),
  );
