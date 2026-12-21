/**
 * Postgres read repository for the `/dav` CardDAV projection (design section 7): listings select
 * only `(id, revision)` so Depth-1 PROPFIND stays cheap. Keeps SQL out of `http/dav/`.
 */

import type { ContactId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

export interface DavCardEtagRow {
  readonly id: string;
  readonly revision: number;
}

export interface DavCardRow extends DavCardEtagRow {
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

export const makeDavContactsRepo = (sql: SqlClient.SqlClient) => {
  const bookName = Effect.fn("DavContactsRepo.bookName")(function* (workspaceId: WorkspaceId) {
    const rows = yield* sql<{ readonly name: string }>`
      select name from workspaces where id = ${workspaceId} limit 1`;
    return rows[0]?.name ?? "Kvitbit";
  });

  // ctag: a digest of every active (id, revision) pair, so any edit, create or archive changes it.
  const ctag = Effect.fn("DavContactsRepo.ctag")(function* (workspaceId: WorkspaceId) {
    const rows = yield* sql<{ readonly tag: string | null }>`
      select md5(coalesce(string_agg(id::text || ':' || revision::text, ',' order by id), '')) as tag
      from contacts where workspace_id = ${workspaceId} and archived_at is null`;
    return rows[0]?.tag ?? "";
  });

  const etags = Effect.fn("DavContactsRepo.etags")(function* (workspaceId: WorkspaceId) {
    return yield* sql<DavCardEtagRow>`
      select id::text as id, revision from contacts
      where workspace_id = ${workspaceId} and archived_at is null
      order by id`;
  });

  const cards = Effect.fn("DavContactsRepo.cards")(function* (
    workspaceId: WorkspaceId,
    ids: ReadonlyArray<ContactId>,
  ) {
    if (ids.length === 0) return [];
    return yield* sql<DavCardRow>`
      select id::text as id, revision, roles::text[] as roles, name, ico, dic, legal_form,
        street, city, postal_code, country, billing_emails, phone, note,
        to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as rev
      from contacts
      where workspace_id = ${workspaceId} and archived_at is null and id in ${sql.in(ids)}`;
  });

  return { bookName, ctag, etags, cards };
};

export type DavContactsRepo = ReturnType<typeof makeDavContactsRepo>;
