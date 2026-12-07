/** `ContactsRepo` over `contacts` and `contact_preferred_series`. */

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
import * as Str from "effect/String";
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

const matchesText = (row: ContactRow, folded: string): boolean =>
  Arr.some(
    [row.name, row.ico, row.dic, ...row.billingEmails],
    (value) => value !== null && Str.includes(folded)(foldText(value)),
  );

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

const writeContactPreferredSeries: NonNullable<TableSpec<ContactRow>["writeChildren"]> = Effect.fn(
  "ContactsRepo.writeChildren",
)(function* (row, mode) {
  const sql = yield* SqlClient.SqlClient;
  if (mode === "update") {
    yield* sql`
          delete from contact_preferred_series
          where workspace_id = ${row.workspaceId} and contact_id = ${row.id}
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
const decodeRemote = (row: StoredContact): { remote?: ContactRemote } =>
  Predicate.isNullish(row.remote_uid)
    ? {}
    : {
        remote: {
          bookId: row.book_id ?? "",
          uid: row.remote_uid,
          uidSynthetic: row.uid_synthetic ?? false,
          href: row.remote_href ?? "",
          etag: row.remote_etag ?? null,
          particularsAt: row.particulars_at ?? null,
          missingAt: row.remote_missing_at ?? null,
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

const decodeContact = (
  row: typeof StoredContactRow.Type,
  preferredSeries: Partial<Record<DocumentKind, NumberingSeriesId>>,
): ContactRow => ({
  id: ContactId.make(row.id),
  workspaceId: decodeWorkspaceId(row.workspace_id),
  revision: Number(row.revision),
  roles: row.roles,
  name: row.name,
  ico: row.ico ?? null,
  dic: row.dic ?? null,
  legalForm: row.legal_form ?? null,
  address: {
    street: row.street ?? null,
    city: row.city ?? null,
    postalCode: row.postal_code ?? null,
    country: row.country,
  },
  billingEmails: asStringArray(row.billing_emails),
  phone: row.phone ?? null,
  note: row.note ?? null,
  defaults: decodeDefaults(row, preferredSeries),
  registryFetchedAt: row.registry_fetched_at ?? null,
  ...decodeRemote(row),
  archivedAt: row.archived_at ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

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
  const prefRows = yield* sql<{
    contact_id: string;
    kind: DocumentKind;
    series_id: string;
  }>`
        select contact_id, kind, series_id
        from contact_preferred_series
        where workspace_id = ${workspaceId} and contact_id in ${sql.in(ids)}
      `;
  const byContact = new Map<string, Partial<Record<DocumentKind, NumberingSeriesId>>>();
  for (const p of prefRows) {
    let map = byContact.get(p.contact_id);
    if (map === undefined) {
      map = {};
      byContact.set(p.contact_id, map);
    }
    map[p.kind] = NumberingSeriesId.make(p.series_id);
  }
  return Arr.map(stored, (row) => decodeContact(row, byContact.get(row.id) ?? {}));
});

const spec: TableSpec<ContactRow> = {
  table: "contacts",
  collection: "contacts",
  entity: "Contact",
  select: Arr.join(
    [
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
    ],
    ", ",
  ),
  decode: decodeContacts,
  encode: encodeContact,
  writeChildren: writeContactPreferredSeries,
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
      overwrite: table.overwrite,
      findByRemoteUid: Effect.fn("ContactsRepo.findByRemoteUid")((workspaceId, bookId, uid) =>
        table.first(workspaceId, sql`book_id = ${bookId}::uuid and remote_uid = ${uid}`),
      ),
      anchorsOf: anchorsOf(sql),
      anchorsOnBook: anchorsOnBook(sql),
      hasAnchors: hasAnchors(sql),
      search: Effect.fn("ContactsRepo.search")((workspaceId, query) =>
        Effect.map(
          table.select(
            workspaceId,
            query.after === undefined
              ? sql`archived_at is null`
              : sql`archived_at is null and (name collate "C" > ${query.after[0]} collate "C" or (name collate "C" = ${query.after[0]} collate "C" and id > ${query.after[1]}::uuid))`,
            sql`order by name collate "C" asc, id asc`,
          ),
          (rows) => {
            const folded = query.text === undefined ? "" : foldText(query.text);
            return Arr.filter(
              rows,
              (row) =>
                (query.role === undefined || row.roles.includes(query.role)) &&
                (folded === "" || matchesText(row, folded)),
            ).slice(0, query.limit);
          },
        ),
      ),
    });
  }),
);

type Repo = ContactsRepo["Service"];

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
