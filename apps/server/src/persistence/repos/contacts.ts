/** `ContactsRepo` over `contacts`, `contact_sync_state`, and `contact_preferred_series`. */

import { ContactsRepo } from "@kvitbit/core";
import {
  type ContactDefaults,
  ContactId,
  CurrencyCode,
  type DocumentKind,
  EmailTexts,
  Locale,
  NumberingSeriesId,
  PaymentMethod,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as Types from "effect/Types";
import {
  asNumberArray,
  asStringArray,
  decodeWorkspaceId,
  foldText,
  toJsonb,
  toPgArray,
} from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow, makeTable, type TableSpec } from "../table";

type ContactRow = Effect.Success<ReturnType<ContactsRepo["Service"]["get"]>>;

const contactSearchText = (
  name: string,
  ico: string | null,
  dic: string | null,
  billingEmails: ReadonlyArray<string>,
): string => foldText(Arr.join([name, ico ?? "", dic ?? "", ...billingEmails], "\n"));

const OptionalText = Schema.String.pipe(Schema.NullOr, Schema.optional);
const StoredContactRow = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  revision: Schema.Unknown,
  roles: Schema.NonEmptyArray(Schema.Literals(["customer", "supplier"])),
  name: Schema.String,
  ico: OptionalText,
  dic: OptionalText,
  legal_form: OptionalText,
  street: OptionalText,
  city: OptionalText,
  postal_code: OptionalText,
  country: Schema.String,
  billing_emails: Schema.optional(Schema.Json),
  phone: OptionalText,
  note: OptionalText,
  registry_fetched_at: OptionalText,
  default_currency: OptionalText,
  default_language: Locale.pipe(Schema.NullOr, Schema.optional),
  default_due_days: Schema.optional(Schema.Unknown),
  default_payment_method: PaymentMethod.pipe(Schema.NullOr, Schema.optional),
  default_note: OptionalText,
  default_email_texts: EmailTexts.pipe(Schema.NullOr, Schema.optional),
  reminder_policy_mode: Schema.Literals(["inherit", "disabled", "custom"]),
  reminder_offsets_days: Schema.optional(Schema.Json),
  archived_at: OptionalText,
  book_id: OptionalText,
  remote_uid: OptionalText,
  remote_href: OptionalText,
  remote_etag: OptionalText,
  particulars_at: OptionalText,
  remote_missing_at: OptionalText,
  uid_synthetic: Schema.optional(Schema.Boolean),
  created_at: Schema.String,
  updated_at: Schema.String,
});
const decodeRow = Schema.decodeUnknownOption(StoredContactRow);
type StoredContact = typeof StoredContactRow.Type;

interface SyncStateDbRow {
  readonly contact_id: string;
  readonly remote_href: string;
  readonly remote_etag: string | null;
  readonly particulars_at: string | null;
  readonly remote_missing_at: string | null;
  readonly cached_name: string | null;
  readonly cached_street: string | null;
  readonly cached_city: string | null;
  readonly cached_postal_code: string | null;
  readonly cached_country: string | null;
  readonly cached_phone: string | null;
  readonly cached_note: string | null;
  readonly updated_at: string;
}

const decodeDefaults = (
  row: StoredContact,
  preferred: Readonly<Partial<Record<DocumentKind, NumberingSeriesId>>>,
): ContactDefaults => {
  const mode = row.reminder_policy_mode;
  const reminderPolicy: ContactDefaults["reminderPolicy"] =
    mode === "custom"
      ? { mode: "custom", offsetsDays: asNumberArray(row.reminder_offsets_days) }
      : { mode };
  const defaults: Types.Mutable<ContactDefaults> = {};
  if (Predicate.isNotNullish(row.default_currency)) {
    defaults.currency = CurrencyCode.make(row.default_currency);
  }
  if (Predicate.isNotNullish(row.default_language)) defaults.language = row.default_language;
  if (Predicate.isNotNullish(row.default_due_days)) defaults.dueDays = Number(row.default_due_days);
  if (Predicate.isNotNullish(row.default_payment_method)) {
    defaults.paymentMethod = row.default_payment_method;
  }
  if (Predicate.isNotNullish(row.default_note)) defaults.defaultNote = row.default_note;
  if (Predicate.isNotNullish(row.default_email_texts)) {
    defaults.emailTexts = row.default_email_texts;
  }
  if (EffectRecord.keys<string, NumberingSeriesId>(preferred).length > 0)
    defaults.preferredSeriesByKind = preferred;
  defaults.reminderPolicy = reminderPolicy;
  return defaults;
};

const writeContactChildren: NonNullable<TableSpec<ContactRow>["writeChildren"]> = Effect.fn(
  "ContactsRepo.writeChildren",
)(function* (row, mode) {
  const sql = yield* SqlClient.SqlClient;
  if (mode === "update") {
    yield* sql`
          delete from contact_preferred_series
          where workspace_id = ${row.workspaceId} and contact_id = ${row.id}
        `;
    if (row.remote !== undefined) {
      const [sync] = yield* sql<{ cached_name: string | null }>`
        select cached_name from contact_sync_state
        where workspace_id = ${row.workspaceId} and contact_id = ${row.id}::uuid
      `;
      if (sync !== undefined && sync.cached_name !== null) {
        const cachedSearch = contactSearchText(
          sync.cached_name,
          row.ico,
          row.dic,
          row.billingEmails,
        );
        yield* sql`
          update contact_sync_state
          set cached_search_text = ${cachedSearch}
          where workspace_id = ${row.workspaceId} and contact_id = ${row.id}::uuid
        `;
      }
    }
  } else if (row.remote !== undefined) {
    yield* sql`
      insert into contact_sync_state (
        workspace_id, contact_id, remote_href, remote_etag,
        particulars_at, remote_missing_at, updated_at
      )
      values (
        ${row.workspaceId}, ${row.id}::uuid, ${row.remote.href}, ${row.remote.etag},
        ${row.remote.particularsAt}::timestamptz, ${row.remote.missingAt}::timestamptz,
        ${row.updatedAt}::timestamptz
      )
      on conflict (workspace_id, contact_id) do nothing
    `;
  }
  const preferred = row.defaults.preferredSeriesByKind;
  if (preferred === undefined) return;
  const entries = Arr.filter(
    EffectRecord.toEntries<string, NumberingSeriesId>(preferred),
    ([, v]) => v !== undefined,
  );
  const rowsToInsert = Arr.map(entries, ([kind, seriesId]) => ({
    workspace_id: row.workspaceId,
    contact_id: row.id,
    kind,
    series_id: seriesId,
  }));
  if (!Arr.isArrayNonEmpty(rowsToInsert)) return;
  yield* sql`insert into contact_preferred_series ${sql.insert(rowsToInsert)}`;
});

type ContactRemote = NonNullable<ContactRow["remote"]>;

const encodeRemote = (remote: ContactRemote | undefined): DbRow => ({
  book_id: remote?.bookId ?? null,
  remote_uid: remote?.uid ?? null,
  remote_href: remote?.href ?? null,
  remote_etag: remote?.etag ?? null,
  particulars_at: remote?.particularsAt ?? null,
  remote_missing_at: remote?.missingAt ?? null,
  uid_synthetic: remote?.uidSynthetic ?? false,
});

/** `remote` is absent when `remote_uid` is null (the check constraint ties the link columns). */
const decodeRemote = (
  row: StoredContact,
  sync: SyncStateDbRow | undefined,
): { remote?: ContactRemote } =>
  Predicate.isNullish(row.remote_uid)
    ? {}
    : {
        remote: {
          bookId: row.book_id ?? "",
          uid: row.remote_uid,
          uidSynthetic: row.uid_synthetic ?? false,
          href: sync?.remote_href ?? row.remote_href ?? "",
          etag: sync !== undefined ? sync.remote_etag : (row.remote_etag ?? null),
          particularsAt: sync !== undefined ? sync.particulars_at : (row.particulars_at ?? null),
          missingAt: sync !== undefined ? sync.remote_missing_at : (row.remote_missing_at ?? null),
        },
      };

const encodeContact: TableSpec<ContactRow>["encode"] = (row) => {
  const policy = row.defaults.reminderPolicy;
  const mode = policy?.mode ?? "inherit";
  const offsets = mode === "custom" && policy?.mode === "custom" ? [...policy.offsetsDays] : null;
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    roles: toPgArray(row.roles),
    name: row.name,
    ico: row.ico,
    dic: row.dic,
    legal_form: row.legalForm,
    street: row.address.street,
    city: row.address.city,
    postal_code: row.address.postalCode,
    country: row.address.country,
    billing_emails: [...row.billingEmails],
    phone: row.phone,
    note: row.note,
    search_text: contactSearchText(row.name, row.ico, row.dic, row.billingEmails),
    registry_fetched_at: row.registryFetchedAt,
    default_currency: row.defaults.currency ?? null,
    default_language: row.defaults.language ?? null,
    default_due_days: row.defaults.dueDays ?? null,
    default_payment_method: row.defaults.paymentMethod ?? null,
    default_note: row.defaults.defaultNote ?? null,
    default_email_texts:
      row.defaults.emailTexts !== undefined ? toJsonb(row.defaults.emailTexts) : null,
    reminder_policy_mode: mode,
    reminder_offsets_days: offsets,
    archived_at: row.archivedAt,
    ...encodeRemote(row.remote),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
};

const overlaySyncParticulars = (row: StoredContact, sync: SyncStateDbRow | undefined) => {
  const hasCached = sync !== undefined && sync.cached_name !== null;
  return {
    name: hasCached ? (sync.cached_name ?? row.name) : row.name,
    address: {
      street: hasCached ? sync.cached_street : (row.street ?? null),
      city: hasCached ? sync.cached_city : (row.city ?? null),
      postalCode: hasCached ? sync.cached_postal_code : (row.postal_code ?? null),
      country: hasCached ? (sync.cached_country ?? row.country) : row.country,
    },
    phone: hasCached ? sync.cached_phone : (row.phone ?? null),
    note: hasCached ? sync.cached_note : (row.note ?? null),
    updatedAt:
      sync !== undefined && sync.updated_at > row.updated_at ? sync.updated_at : row.updated_at,
  };
};

const decodeContact = (
  row: typeof StoredContactRow.Type,
  preferredSeries: Partial<Record<DocumentKind, NumberingSeriesId>>,
  sync: SyncStateDbRow | undefined,
): ContactRow => {
  const overlay = overlaySyncParticulars(row, sync);
  return {
    id: ContactId.make(row.id),
    workspaceId: decodeWorkspaceId(row.workspace_id),
    revision: Number(row.revision),
    roles: row.roles,
    name: overlay.name,
    ico: row.ico ?? null,
    dic: row.dic ?? null,
    legalForm: row.legal_form ?? null,
    address: overlay.address,
    billingEmails: asStringArray(row.billing_emails),
    phone: overlay.phone,
    note: overlay.note,
    defaults: decodeDefaults(row, preferredSeries),
    registryFetchedAt: row.registry_fetched_at ?? null,
    ...decodeRemote(row, sync),
    archivedAt: row.archived_at ?? null,
    createdAt: row.created_at,
    updatedAt: overlay.updatedAt,
  };
};

const decodeContacts: TableSpec<ContactRow>["decode"] = Effect.fn("ContactsRepo.decode")(function* (
  rows: ReadonlyArray<DbRow>,
) {
  const stored = Arr.map(rows, (row) =>
    Option.getOrThrow(decodeRow({ ...row, roles: asStringArray(row["roles"]) })),
  );
  if (!Arr.isArrayNonEmpty(stored)) return [];
  const sql = yield* SqlClient.SqlClient;
  const ids = Arr.map(stored, (row) => row.id);
  const workspaceId = stored[0].workspace_id;
  const [prefRows, syncRows] = yield* Effect.all(
    [
      sql<{ contact_id: string; kind: DocumentKind; series_id: string }>`
        select contact_id, kind, series_id
        from contact_preferred_series
        where workspace_id = ${workspaceId} and contact_id in ${sql.in(ids)}
      `,
      sql<SyncStateDbRow>`
        select
          contact_id::text as contact_id,
          remote_href,
          remote_etag,
          to_char(particulars_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as particulars_at,
          to_char(remote_missing_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as remote_missing_at,
          cached_name,
          cached_street,
          cached_city,
          cached_postal_code,
          cached_country,
          cached_phone,
          cached_note,
          to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as updated_at
        from contact_sync_state
        where workspace_id = ${workspaceId} and contact_id in ${sql.in(ids)}
      `,
    ],
    { concurrency: 1 },
  );
  const byContact = new Map<string, Partial<Record<DocumentKind, NumberingSeriesId>>>();
  for (const p of prefRows) {
    let map = byContact.get(p.contact_id);
    if (map === undefined) {
      map = {};
      byContact.set(p.contact_id, map);
    }
    map[p.kind] = NumberingSeriesId.make(p.series_id);
  }
  const syncByContact = new Map<string, SyncStateDbRow>();
  for (const s of syncRows) syncByContact.set(s.contact_id, s);
  return Arr.map(stored, (row) =>
    decodeContact(row, byContact.get(row.id) ?? {}, syncByContact.get(row.id)),
  );
});

const CONTACT_COLUMNS = [
  "id",
  "workspace_id",
  "revision",
  "roles::text[] as roles",
  "name",
  "ico",
  "dic",
  "legal_form",
  "street",
  "city",
  "postal_code",
  "country",
  "billing_emails",
  "phone",
  "note",
  col.instant("registry_fetched_at"),
  "default_currency",
  "default_language",
  "default_due_days",
  "default_payment_method",
  "default_note",
  "default_email_texts",
  "reminder_policy_mode",
  "reminder_offsets_days",
  col.instant("archived_at"),
  "book_id::text as book_id",
  "remote_uid",
  "remote_href",
  "remote_etag",
  col.instant("particulars_at"),
  col.instant("remote_missing_at"),
  "uid_synthetic",
  col.instant("created_at"),
  col.instant("updated_at"),
];

const CONTACT_SELECT_PREFIXED = Arr.join(
  [
    "c.id",
    "c.workspace_id",
    "c.revision",
    "c.roles::text[] as roles",
    "c.name",
    "c.ico",
    "c.dic",
    "c.legal_form",
    "c.street",
    "c.city",
    "c.postal_code",
    "c.country",
    "c.billing_emails",
    "c.phone",
    "c.note",
    col.instant("c.registry_fetched_at", "registry_fetched_at"),
    "c.default_currency",
    "c.default_language",
    "c.default_due_days",
    "c.default_payment_method",
    "c.default_note",
    "c.default_email_texts",
    "c.reminder_policy_mode",
    "c.reminder_offsets_days",
    col.instant("c.archived_at", "archived_at"),
    "c.book_id::text as book_id",
    "c.remote_uid",
    "c.remote_href",
    "c.remote_etag",
    col.instant("c.particulars_at", "particulars_at"),
    col.instant("c.remote_missing_at", "remote_missing_at"),
    "c.uid_synthetic",
    col.instant("c.created_at", "created_at"),
    col.instant("c.updated_at", "updated_at"),
  ],
  ", ",
);

const spec: TableSpec<ContactRow> = {
  table: "contacts",
  collection: "contacts",
  entity: "Contact",
  select: Arr.join(CONTACT_COLUMNS, ", "),
  decode: decodeContacts,
  encode: encodeContact,
  writeChildren: writeContactChildren,
};

export const ContactsRepoSql: Layer.Layer<ContactsRepo, never, SqlClient.SqlClient> = Layer.effect(
  ContactsRepo,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const table = makeTable(sql, spec);
    return ContactsRepo.of({
      get: Effect.fn("ContactsRepo.get")((workspaceId, id) => table.get(workspaceId, id)),
      getForUpdate: Effect.fn("ContactsRepo.getForUpdate")((workspaceId, id, expectedRevision) =>
        table.getForUpdate(workspaceId, id, expectedRevision),
      ),
      lock: Effect.fn("ContactsRepo.lock")((workspaceId, id) => table.lock(workspaceId, id)),
      findActiveByIco: Effect.fn("contacts.activeByIco")((workspaceId, ico) =>
        table.first(workspaceId, sql`archived_at is null and ico = ${ico}`),
      ),
      insert: table.insert,
      update: table.update,
      applyRemoteRefresh: applyRemoteRefreshSql(sql, table),
      markRemoteMissing: markRemoteMissingSql(sql, table),
      findByRemoteUid: Effect.fn("ContactsRepo.findByRemoteUid")((workspaceId, bookId, uid) =>
        table.first(workspaceId, sql`book_id = ${bookId}::uuid and remote_uid = ${uid}`),
      ),
      anchorsOf: anchorsOf(sql),
      anchorsOnBook: anchorsOnBook(sql),
      hasAnchors: hasAnchors(sql),
      search: searchContactsSql(sql),
    });
  }),
);

type Repo = ContactsRepo["Service"];

function upsertContactSyncWithParticulars(
  sql: SqlClient.SqlClient,
  current: ContactRow,
  patch: Parameters<Repo["applyRemoteRefresh"]>[2],
) {
  const p = patch.particulars;
  if (p === undefined) {
    return unavailable(
      sql`
        insert into contact_sync_state (
          workspace_id, contact_id, remote_href, remote_etag,
          particulars_at, remote_missing_at, updated_at
        )
        values (
          ${current.workspaceId}, ${current.id}::uuid, ${patch.href}, ${patch.etag},
          ${patch.particularsAt}::timestamptz, ${patch.missingAt}::timestamptz,
          ${patch.updatedAt}::timestamptz
        )
        on conflict (workspace_id, contact_id) do update set
          remote_href = excluded.remote_href,
          remote_etag = excluded.remote_etag,
          particulars_at = excluded.particulars_at,
          remote_missing_at = excluded.remote_missing_at,
          updated_at = excluded.updated_at
      `,
    );
  }
  const cachedSearch = contactSearchText(p.name, current.ico, current.dic, current.billingEmails);
  return unavailable(
    sql`
      insert into contact_sync_state (
        workspace_id, contact_id, remote_href, remote_etag,
        particulars_at, remote_missing_at,
        cached_name, cached_street, cached_city, cached_postal_code,
        cached_country, cached_phone, cached_note, cached_search_text, updated_at
      )
      values (
        ${current.workspaceId}, ${current.id}::uuid, ${patch.href}, ${patch.etag},
        ${patch.particularsAt}::timestamptz, ${patch.missingAt}::timestamptz,
        ${p.name}, ${p.address.street}, ${p.address.city}, ${p.address.postalCode},
        ${p.address.country}, ${p.phone}, ${p.note}, ${cachedSearch},
        ${patch.updatedAt}::timestamptz
      )
      on conflict (workspace_id, contact_id) do update set
        remote_href = excluded.remote_href,
        remote_etag = excluded.remote_etag,
        particulars_at = excluded.particulars_at,
        remote_missing_at = excluded.remote_missing_at,
        cached_name = excluded.cached_name,
        cached_street = excluded.cached_street,
        cached_city = excluded.cached_city,
        cached_postal_code = excluded.cached_postal_code,
        cached_country = excluded.cached_country,
        cached_phone = excluded.cached_phone,
        cached_note = excluded.cached_note,
        cached_search_text = excluded.cached_search_text,
        updated_at = excluded.updated_at
    `,
  );
}

function mirrorRemoteRefreshToContacts(
  sql: SqlClient.SqlClient,
  current: ContactRow,
  patch: Parameters<Repo["applyRemoteRefresh"]>[2],
) {
  const p = patch.particulars;
  // ADR-0013 expand dual-write: keep legacy `contacts` columns aligned for rollbacks, exports,
  // and DavStore without bumping `contacts.revision`.
  if (p === undefined) {
    return unavailable(
      sql`
        update contacts
        set remote_href = ${patch.href},
            remote_etag = ${patch.etag},
            particulars_at = ${patch.particularsAt}::timestamptz,
            remote_missing_at = ${patch.missingAt}::timestamptz,
            updated_at = ${patch.updatedAt}::timestamptz
        where workspace_id = ${current.workspaceId} and id = ${current.id}::uuid
      `,
    );
  }
  const cachedSearch = contactSearchText(p.name, current.ico, current.dic, current.billingEmails);
  return unavailable(
    sql`
      update contacts
      set remote_href = ${patch.href},
          remote_etag = ${patch.etag},
          particulars_at = ${patch.particularsAt}::timestamptz,
          remote_missing_at = ${patch.missingAt}::timestamptz,
          name = ${p.name},
          street = ${p.address.street},
          city = ${p.address.city},
          postal_code = ${p.address.postalCode},
          country = ${p.address.country},
          phone = ${p.phone},
          note = ${p.note},
          search_text = ${cachedSearch},
          updated_at = ${patch.updatedAt}::timestamptz
      where workspace_id = ${current.workspaceId} and id = ${current.id}::uuid
    `,
  );
}

function applyRemoteRefreshSql(
  sql: SqlClient.SqlClient,
  table: ReturnType<typeof makeTable<ContactRow>>,
): Repo["applyRemoteRefresh"] {
  return Effect.fn("ContactsRepo.applyRemoteRefresh")(function* (workspaceId, id, patch) {
    const current = yield* table.lock(workspaceId, id);
    if (current.remote === undefined) return current;
    yield* upsertContactSyncWithParticulars(sql, current, patch);
    yield* mirrorRemoteRefreshToContacts(sql, current, patch);
    return yield* table.get(workspaceId, id);
  });
}

function markRemoteMissingSql(
  sql: SqlClient.SqlClient,
  table: ReturnType<typeof makeTable<ContactRow>>,
): Repo["markRemoteMissing"] {
  return Effect.fn("ContactsRepo.markRemoteMissing")(function* (workspaceId, id, at) {
    const current = yield* table.lock(workspaceId, id);
    if (current.remote === undefined) return;
    const missingAt = current.remote.missingAt ?? at;
    yield* unavailable(
      sql`
        insert into contact_sync_state (
          workspace_id, contact_id, remote_href, remote_etag,
          particulars_at, remote_missing_at, updated_at
        )
        values (
          ${workspaceId}, ${id}::uuid, ${current.remote.href}, ${current.remote.etag},
          ${current.remote.particularsAt}::timestamptz, ${missingAt}::timestamptz,
          ${current.updatedAt}::timestamptz
        )
        on conflict (workspace_id, contact_id) do update set
          remote_missing_at = coalesce(contact_sync_state.remote_missing_at, excluded.remote_missing_at)
      `,
    );
    // ADR-0013 expand dual-write: mirror remote_missing_at without bumping contacts.revision.
    yield* unavailable(
      sql`
        update contacts
        set remote_missing_at = coalesce(remote_missing_at, ${missingAt}::timestamptz)
        where workspace_id = ${workspaceId} and id = ${id}::uuid
      `,
    );
  });
}

function searchContactsSql(sql: SqlClient.SqlClient): Repo["search"] {
  return Effect.fn("ContactsRepo.search")(function* (workspaceId, query) {
    const rows = yield* unavailable(
      sql<DbRow>`
        select ${sql.unsafe(CONTACT_SELECT_PREFIXED)}
        from contacts c
        left join contact_sync_state s
          on s.workspace_id = c.workspace_id and s.contact_id = c.id
        where ${contactSearchWhere(sql, workspaceId, query)}
        order by coalesce(s.cached_name, c.name) collate "C" asc, c.id asc
        limit ${query.limit}
      `,
    );
    return yield* unavailable(
      decodeContacts(rows).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
    );
  });
}

function contactSearchWhere(
  sql: SqlClient.SqlClient,
  workspaceId: Parameters<Repo["search"]>[0],
  query: Parameters<Repo["search"]>[1],
) {
  const folded = query.text === undefined ? "" : foldText(query.text);
  const conditions = Arr.filter(
    [
      sql`c.workspace_id = ${workspaceId}`,
      sql`c.archived_at is null`,
      query.role !== undefined ? sql`${query.role}::contact_role = any(c.roles)` : undefined,
      query.ico !== undefined ? sql`c.ico = ${query.ico}` : undefined,
      folded !== ""
        ? sql`strpos(
            coalesce(
              s.cached_search_text,
              c.search_text,
              lower(c.name || E'\n' || coalesce(c.ico, '') || E'\n' || coalesce(c.dic, '') || E'\n' || coalesce(c.billing_emails::text, ''))
            ),
            ${folded}
          ) > 0`
        : undefined,
      query.after !== undefined
        ? sql`(coalesce(s.cached_name, c.name) collate "C" > ${query.after[0]} collate "C"
            or (coalesce(s.cached_name, c.name) collate "C" = ${query.after[0]} collate "C" and c.id > ${query.after[1]}::uuid))`
        : undefined,
    ],
    Predicate.isNotUndefined,
  );
  return sql.and(conditions);
}

/** One query for the anchors of `uids`; an empty list skips the database. */
const anchorsOf = (sql: SqlClient.SqlClient): Repo["anchorsOf"] =>
  Effect.fn("ContactsRepo.anchorsOf")(function* (workspaceId, bookId, uids) {
    if (!Arr.isReadonlyArrayNonEmpty(uids)) return [];
    const rows = yield* unavailable(
      sql<{ uid: string; id: string }>`select remote_uid as uid, id::text as id
        from contacts
        where workspace_id = ${workspaceId} and book_id = ${bookId}::uuid
          and remote_uid in ${sql.in([...uids])}`,
    );
    return Arr.map(rows, (row) => ({ uid: row.uid, id: ContactId.make(row.id) }));
  });

const anchorsOnBook = (sql: SqlClient.SqlClient): Repo["anchorsOnBook"] =>
  Effect.fn("ContactsRepo.anchorsOnBook")(function* (workspaceId, bookId) {
    const rows = yield* unavailable(
      sql<{ id: string }>`select id from contacts
        where workspace_id = ${workspaceId} and book_id = ${bookId}::uuid`,
    );
    return Arr.map(rows, (row) => ContactId.make(row.id));
  });

const hasAnchors = (sql: SqlClient.SqlClient): Repo["hasAnchors"] =>
  Effect.fn("ContactsRepo.hasAnchors")(function* (workspaceId, bookId) {
    const rows = yield* unavailable(
      sql<{ found: boolean }>`select exists (
          select 1 from contacts where workspace_id = ${workspaceId} and book_id = ${bookId}::uuid
        ) as found`,
    );
    return rows[0]?.found === true;
  });
