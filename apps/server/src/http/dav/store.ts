/**
 * Direct SQL reads for the /dav server (design section 7): listings select only `(id, revision)`
 * so a Depth-1 PROPFIND stays cheap. Every query is scoped to one Workspace and active Contacts.
 */
import type { VCardContact } from "@kvitbit/adapters/vcard";
import type { ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export interface CardEtag {
  readonly id: string;
  readonly revision: number;
}

interface CardRow extends CardEtag {
  readonly roles: ReadonlyArray<string> | null;
  readonly name: string;
  readonly ico: string | null;
  readonly dic: string | null;
  readonly legal_form: string | null;
  readonly street: string | null;
  readonly city: string | null;
  readonly postal_code: string | null;
  readonly country: string | null;
  readonly billing_emails: ReadonlyArray<string> | null;
  readonly phone: string | null;
  readonly note: string | null;
  readonly rev: string | null;
}

export interface DavCard {
  readonly id: string;
  readonly revision: number;
  readonly vcard: VCardContact;
}

/** The strong entity tag of a card: its Contact revision. */
export const cardEtag = (revision: number): string => `"${revision}"`;

const toCard = (row: CardRow): DavCard => ({
  id: row.id,
  revision: row.revision,
  vcard: {
    uid: `urn:uuid:${row.id}`,
    name: row.name,
    organization: row.ico === null && row.dic === null && row.legal_form === null ? null : row.name,
    street: row.street,
    city: row.city,
    postalCode: row.postal_code,
    country: row.country,
    emails: row.billing_emails ?? [],
    phone: row.phone,
    note: row.note,
    revision: row.rev,
    ico: row.ico,
    dic: row.dic,
    legalForm: row.legal_form,
    roles: row.roles ?? [],
    extra: [],
  },
});

export const makeDavStore = (sql: SqlClient.SqlClient) => {
  const bookName = Effect.fn("DavStore.bookName")(function* (workspaceId: WorkspaceId) {
    const rows = yield* sql<{ readonly name: string }>`
      select name from workspaces where id = ${workspaceId} limit 1`;
    return rows[0]?.name ?? "Kvitbit";
  });

  // ctag: a digest of every active (id, revision) pair, so any edit, create or archive changes it.
  const ctag = Effect.fn("DavStore.ctag")(function* (workspaceId: WorkspaceId) {
    const rows = yield* sql<{ readonly tag: string | null }>`
      select md5(coalesce(string_agg(id::text || ':' || revision::text, ',' order by id), '')) as tag
      from contacts where workspace_id = ${workspaceId} and archived_at is null`;
    return rows[0]?.tag ?? "";
  });

  const etags = Effect.fn("DavStore.etags")(function* (workspaceId: WorkspaceId) {
    return yield* sql<CardEtag>`
      select id::text as id, revision from contacts
      where workspace_id = ${workspaceId} and archived_at is null
      order by id`;
  });

  const cards = Effect.fn("DavStore.cards")(function* (
    workspaceId: WorkspaceId,
    ids: ReadonlyArray<ContactId>,
  ) {
    if (ids.length === 0) return [];
    const rows = yield* sql<CardRow>`
      select id::text as id, revision, roles::text[] as roles, name, ico, dic, legal_form,
        street, city, postal_code, country, billing_emails, phone, note,
        to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as rev
      from contacts
      where workspace_id = ${workspaceId} and archived_at is null and id in ${sql.in(ids)}`;
    return Arr.map(rows, toCard);
  });

  return { bookName, ctag, etags, cards };
};

export type DavStore = ReturnType<typeof makeDavStore>;
