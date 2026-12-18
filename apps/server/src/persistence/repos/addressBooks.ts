/**
 * `AddressBooksRepo` over `address_books` + `address_book_health_states`, and
 * `ContactsBackendRepo` over `workspace_contacts_backend` (carddav-design §1, §8).
 */
import { AddressBooksModule, AddressBooksRepo, ContactsBackendRepo } from "@kvitbit/core";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { decodeStored } from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow, makeTable, type TableSpec } from "../table";

type AddressBookRow = AddressBooksModule.AddressBookRow;

const decodeRow = decodeStored(AddressBooksModule.AddressBookRowSchema);

interface HealthStateDbRow {
  readonly address_book_id: string;
  readonly health: string;
  readonly outage_id: string | null;
  readonly unstable_since: string | null;
  readonly consecutive_failures: number;
  readonly probe_attempt: number;
  readonly last_probe_at: string | null;
  readonly next_probe_at: string | null;
}

const decodeBooks: TableSpec<AddressBookRow>["decode"] = Effect.fn("AddressBooksRepo.decode")(
  function* (rows: ReadonlyArray<DbRow>) {
    if (!Arr.isReadonlyArrayNonEmpty(rows)) return [];
    const sql = yield* SqlClient.SqlClient;
    const ids = Arr.map(rows, (row) => String(row["id"]));
    const healthRows = yield* sql<HealthStateDbRow>`
      select
        address_book_id::text as address_book_id,
        health,
        outage_id,
        to_char(unstable_since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as unstable_since,
        consecutive_failures,
        probe_attempt,
        to_char(last_probe_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_probe_at,
        to_char(next_probe_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as next_probe_at
      from address_book_health_states
      where address_book_id in ${sql.in(ids)}
    `;
    const byId = new Map<string, HealthStateDbRow>();
    for (const h of healthRows) byId.set(h.address_book_id, h);
    return Arr.map(rows, (row) => {
      const h = byId.get(String(row["id"]));
      return decodeRow(
        h === undefined
          ? row
          : {
              ...row,
              health: h.health,
              outageId: h.outage_id,
              unstableSince: h.unstable_since,
              consecutiveFailures: Number(h.consecutive_failures),
              probeAttempt: Number(h.probe_attempt),
              lastProbeAt: h.last_probe_at,
              nextProbeAt: h.next_probe_at,
            },
      );
    });
  },
);

const syncHealthState: NonNullable<TableSpec<AddressBookRow>["writeChildren"]> = Effect.fn(
  "AddressBooksRepo.writeChildren",
)(function* (row) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    insert into address_book_health_states (
      workspace_id, address_book_id, health, outage_id, unstable_since,
      consecutive_failures, probe_attempt, last_probe_at, next_probe_at, updated_at
    )
    values (
      ${row.workspaceId}, ${row.id}::uuid, ${row.health}::address_book_health, ${row.outageId},
      ${row.unstableSince}::timestamptz, ${row.consecutiveFailures},
      ${row.probeAttempt}, ${row.lastProbeAt}::timestamptz, ${row.nextProbeAt}::timestamptz, now()
    )
    on conflict (workspace_id, address_book_id) do update set
      health = excluded.health,
      outage_id = excluded.outage_id,
      unstable_since = excluded.unstable_since,
      consecutive_failures = excluded.consecutive_failures,
      probe_attempt = excluded.probe_attempt,
      last_probe_at = excluded.last_probe_at,
      next_probe_at = excluded.next_probe_at,
      updated_at = now()
  `;
});

const BOOK_SELECT = Arr.join(
  [
    "b.id::text as id",
    `b.workspace_id::text as "workspaceId"`,
    "b.revision",
    "b.name",
    "b.kind",
    "b.url",
    `b.auth_ciphertext as "authCiphertext"`,
    "b.health",
    `b.outage_id as "outageId"`,
    col.instant("b.unstable_since", "unstableSince"),
    `b.consecutive_failures as "consecutiveFailures"`,
    `b.probe_attempt as "probeAttempt"`,
    col.instant("b.last_probe_at", "lastProbeAt"),
    col.instant("b.next_probe_at", "nextProbeAt"),
    col.instant("b.created_at", "createdAt"),
    col.instant("b.updated_at", "updatedAt"),
  ],
  ", ",
);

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
  decode: decodeBooks,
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
  writeChildren: syncHealthState,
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
        writeHealth: Effect.fn("AddressBooksRepo.writeHealth")((workspaceId, id, patch) =>
          unavailable(
            sql.withTransaction(
              Effect.gen(function* () {
                yield* sql`
                  insert into address_book_health_states (
                    workspace_id, address_book_id, health, outage_id, unstable_since,
                    consecutive_failures, probe_attempt, last_probe_at, next_probe_at, updated_at
                  )
                  select
                    workspace_id, id, ${patch.health}::address_book_health, ${patch.outageId},
                    ${patch.unstableSince}::timestamptz, ${patch.consecutiveFailures},
                    ${patch.probeAttempt}, ${patch.lastProbeAt}::timestamptz,
                    ${patch.nextProbeAt}::timestamptz, now()
                  from address_books
                  where workspace_id = ${workspaceId} and id = ${id}::uuid
                  on conflict (workspace_id, address_book_id) do update set
                    health = excluded.health,
                    outage_id = excluded.outage_id,
                    unstable_since = excluded.unstable_since,
                    consecutive_failures = excluded.consecutive_failures,
                    probe_attempt = excluded.probe_attempt,
                    last_probe_at = excluded.last_probe_at,
                    next_probe_at = excluded.next_probe_at,
                    updated_at = now()
                `;
                // ADR-0013 expand dual-write: mirror health columns without bumping address_books.revision.
                yield* sql`
                  update address_books
                  set health = ${patch.health}::address_book_health,
                      outage_id = ${patch.outageId},
                      unstable_since = ${patch.unstableSince}::timestamptz,
                      consecutive_failures = ${patch.consecutiveFailures},
                      probe_attempt = ${patch.probeAttempt},
                      last_probe_at = ${patch.lastProbeAt}::timestamptz,
                      next_probe_at = ${patch.nextProbeAt}::timestamptz
                  where workspace_id = ${workspaceId} and id = ${id}::uuid
                `;
              }),
            ),
          ).pipe(Effect.asVoid),
        ),
        remove: table.remove,
        list: Effect.fn("AddressBooksRepo.list")((workspaceId) =>
          table.select(workspaceId, undefined, sql`order by name collate "C", id`),
        ),
        listDue: Effect.fn("AddressBooksRepo.listDue")(function* (now) {
          const rows = yield* unavailable(
            sql<DbRow>`
              select ${sql.unsafe(BOOK_SELECT)}
              from address_books b
              left join address_book_health_states h
                on h.workspace_id = b.workspace_id and h.address_book_id = b.id
              where coalesce(h.next_probe_at, b.next_probe_at) <= ${now}::timestamptz
              order by coalesce(h.next_probe_at, b.next_probe_at), b.id
            `,
          );
          return yield* unavailable(
            decodeBooks(rows).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
          );
        }),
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
              from workspace_contacts_backend where workspace_id = ${workspaceId}`,
          ).pipe(
            Effect.map(([row]) =>
              row?.backend === "byo" && row.address_book_id !== null
                ? decodeBackend({ backend: "byo", addressBookId: row.address_book_id })
                : decodeBackend({ backend: "builtin" }),
            ),
          ),
        ),
        // Dedicated bookkeeping table + ADR-0013 expand dual-write to legacy `workspaces` columns
        // (keeps workspaces_address_book_fk, exports, and rollbacks consistent without bumping revision).
        set: Effect.fn("ContactsBackendRepo.set")((workspaceId, setting) => {
          const bookId = setting.backend === "byo" ? setting.addressBookId : null;
          return unavailable(
            sql.withTransaction(
              Effect.gen(function* () {
                yield* sql`insert into workspace_contacts_backend (
                    workspace_id, contacts_backend, address_book_id, updated_at
                  )
                  values (
                    ${workspaceId},
                    ${setting.backend},
                    ${bookId}::uuid,
                    now()
                  )
                  on conflict (workspace_id) do update set
                    contacts_backend = excluded.contacts_backend,
                    address_book_id = excluded.address_book_id,
                    updated_at = now()`;
                yield* sql`update workspaces
                  set contacts_backend = ${setting.backend},
                      address_book_id = ${bookId}::uuid
                  where id = ${workspaceId}`;
              }),
            ),
          ).pipe(Effect.asVoid);
        }),
      });
    }),
  );
