/**
 * SQL implementation of Core's `CredentialsRepo` over `public.workspace_api_keys` and
 * `public.mcp_workspace_grants` (ADR-0017).
 *
 * During the ADR-0013 expand phase, `upsertMcpGrant` also maintains the stock `auth.oauth_consent`
 * row (`id = reference_id = grant.id`, Kvitbit custom columns NULL) so Better Auth's stock
 * `findConsent` and `mcp_confirmations`'s legacy FK remain satisfied, while deletes clean both
 * Kvitbit tables and legacy `auth.*` token/consent/apikey rows.
 */
import { type CredentialsModule, CredentialsRepo } from "@kvitbit/core";
import { StoreUnavailable } from "@kvitbit/core/ports";
import { Scope, UserId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";

type WorkspaceApiKeyRow = CredentialsModule.WorkspaceApiKeyRow;
type McpWorkspaceGrantRow = CredentialsModule.McpWorkspaceGrantRow;
type AccessMode = CredentialsModule.CredentialAccessMode;

const isScope = Schema.is(Scope);

type PgTextArray = ReadonlyArray<string> | string | null;

interface SqlApiKeyRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly name: string;
  readonly prefix: string;
  readonly key_hash: string;
  readonly access: AccessMode;
  readonly scopes: PgTextArray;
  readonly created_by: string;
  readonly creator_name: string | null;
  readonly created_at: Date | string;
  readonly last_used_at: Date | string | null;
  readonly expires_at: Date | string | null;
  readonly enabled: boolean;
}

interface SqlGrantRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly user_id: string;
  readonly client_id: string;
  readonly client_name: string | null;
  readonly redirect_uris: PgTextArray;
  readonly member_name: string | null;
  readonly access: AccessMode;
  readonly scopes: PgTextArray;
  readonly wire_scopes: PgTextArray;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
  readonly last_used_at: Date | string | null;
}

export const CredentialsRepoSql: Layer.Layer<CredentialsRepo, never, SqlClient.SqlClient> =
  Layer.effect(
    CredentialsRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      return CredentialsRepo.of({
        listApiKeys: makeListApiKeysSql(sql),
        insertApiKey: makeInsertApiKeySql(sql),
        deleteApiKey: makeDeleteApiKeySql(sql),
        listMcpGrants: makeListMcpGrantsSql(sql),
        findMcpGrant: makeFindMcpGrantSql(sql),
        upsertMcpGrant: makeUpsertMcpGrantSql(sql),
        deleteMcpGrant: makeDeleteMcpGrantSql(sql),
        revokeForMember: makeRevokeForMemberSql(sql),
      });
    }),
  );

const makeListApiKeysSql = (sql: SqlClient.SqlClient) =>
  Effect.fn("CredentialsRepoSql.listApiKeys")((workspaceId: WorkspaceId) =>
    sql<SqlApiKeyRow>`
      select
        k.id, k.workspace_id, k.name, k.prefix, k.key_hash,
        k.access, k.scopes, k.created_by, u.name as creator_name,
        k.created_at, k.last_used_at, k.expires_at, k.enabled
      from workspace_api_keys k
      left join auth."user" u on u.id = k.created_by
      where k.workspace_id = ${workspaceId}
        and k.enabled = true
      order by k.created_at desc, k.id desc
    `.pipe(Effect.mapBoth({ onSuccess: Arr.map(decodeApiKeyRow), onFailure: storeError })),
  );

const makeInsertApiKeySql = (sql: SqlClient.SqlClient) =>
  Effect.fn("CredentialsRepoSql.insertApiKey")(
    function* (row: WorkspaceApiKeyRow) {
      const createdAt = toUtcDate(row.createdAt);
      const lastUsedAt = toNullableUtcDate(row.lastUsedAt);
      const expiresAt = toNullableUtcDate(row.expiresAt);
      const rows = yield* sql<SqlApiKeyRow>`
        with ins as (
          insert into workspace_api_keys (
            id, workspace_id, name, prefix, key_hash, access, scopes,
            created_by, enabled, created_at, updated_at, last_used_at, expires_at
          ) values (
            ${row.id}, ${row.workspaceId}, ${row.name}, ${row.prefix}, ${row.keyHash},
            ${row.access}::access_mode, ${[...row.scopes]}::text[], ${row.createdBy},
            ${row.enabled}, ${createdAt}, ${createdAt}, ${lastUsedAt}, ${expiresAt}
          )
          returning *
        )
        select ins.*, u.name as creator_name
        from ins
        left join auth."user" u on u.id = ins.created_by
      `;
      const inserted = rows[0];
      if (inserted === undefined) {
        return yield* storeError(new Error("insertApiKey returned no row"));
      }
      return decodeApiKeyRow(inserted);
    },
    Effect.mapError((cause) => (cause._tag === "StoreUnavailable" ? cause : storeError(cause))),
  );

const makeDeleteApiKeySql = (sql: SqlClient.SqlClient) =>
  Effect.fn("CredentialsRepoSql.deleteApiKey")(function* (workspaceId: WorkspaceId, keyId: string) {
    const rows = yield* sql<SqlApiKeyRow>`
      delete from workspace_api_keys
      where id = ${keyId}
        and workspace_id = ${workspaceId}
      returning *, null::text as creator_name
    `;
    // Expand-phase cleanup of any legacy row in auth.apikey.
    yield* sql`
      delete from auth.apikey
      where id = ${keyId}
        and workspace_id = ${workspaceId}
    `;
    return rows[0] === undefined ? Option.none() : Option.some(decodeApiKeyRow(rows[0]));
  }, Effect.mapError(storeError));

const makeListMcpGrantsSql = (sql: SqlClient.SqlClient) =>
  Effect.fn("CredentialsRepoSql.listMcpGrants")((workspaceId: WorkspaceId, userId?: UserId) =>
    (userId === undefined
      ? sql<SqlGrantRow>`
          select
            g.id, g.workspace_id, g.user_id, g.client_id,
            cl.name as client_name, cl.redirect_uris, u.name as member_name,
            g.access, g.scopes, g.wire_scopes,
            g.created_at, g.updated_at, g.last_used_at
          from mcp_workspace_grants g
          inner join auth.oauth_client cl on cl.client_id = g.client_id
          left join auth."user" u on u.id = g.user_id
          where g.workspace_id = ${workspaceId}
          order by g.created_at desc, g.id desc
        `
      : sql<SqlGrantRow>`
          select
            g.id, g.workspace_id, g.user_id, g.client_id,
            cl.name as client_name, cl.redirect_uris, u.name as member_name,
            g.access, g.scopes, g.wire_scopes,
            g.created_at, g.updated_at, g.last_used_at
          from mcp_workspace_grants g
          inner join auth.oauth_client cl on cl.client_id = g.client_id
          left join auth."user" u on u.id = g.user_id
          where g.workspace_id = ${workspaceId}
            and g.user_id = ${userId}
          order by g.created_at desc, g.id desc
        `
    ).pipe(Effect.mapBoth({ onSuccess: Arr.map(decodeGrantRow), onFailure: storeError })),
  );

const makeFindMcpGrantSql = (sql: SqlClient.SqlClient) =>
  Effect.fn("CredentialsRepoSql.findMcpGrant")((workspaceId: WorkspaceId, grantId: string) =>
    sql<SqlGrantRow>`
      select
        g.id, g.workspace_id, g.user_id, g.client_id,
        cl.name as client_name, cl.redirect_uris, u.name as member_name,
        g.access, g.scopes, g.wire_scopes,
        g.created_at, g.updated_at, g.last_used_at
      from mcp_workspace_grants g
      left join auth.oauth_client cl on cl.client_id = g.client_id
      left join auth."user" u on u.id = g.user_id
      where g.id = ${grantId}
        and g.workspace_id = ${workspaceId}
      for update of g
    `.pipe(
      Effect.mapBoth({
        onSuccess: (rows) =>
          rows[0] === undefined ? Option.none() : Option.some(decodeGrantRow(rows[0])),
        onFailure: storeError,
      }),
    ),
  );

const makeUpsertMcpGrantSql = (sql: SqlClient.SqlClient) =>
  Effect.fn("CredentialsRepoSql.upsertMcpGrant")(
    function* (row: McpWorkspaceGrantRow) {
      const createdAt = toUtcDate(row.createdAt);
      const updatedAt = toUtcDate(row.updatedAt);
      const rows = yield* sql<SqlGrantRow>`
        insert into mcp_workspace_grants (
          id, workspace_id, user_id, client_id,
          access, scopes, wire_scopes, created_at, updated_at
        ) values (
          ${row.id}, ${row.workspaceId}, ${row.userId}, ${row.clientId},
          ${row.access}::access_mode, ${[...row.scopes]}::text[], ${[...row.wireScopes]}::text[],
          ${createdAt}, ${updatedAt}
        )
        on conflict (client_id, user_id, workspace_id) do update set
          access = excluded.access,
          scopes = excluded.scopes,
          wire_scopes = excluded.wire_scopes,
          updated_at = excluded.updated_at
        returning *, null::text as client_name, null::text[] as redirect_uris, null::text as member_name
      `;
      const saved = rows[0];
      if (saved === undefined) {
        return yield* storeError(new Error("upsertMcpGrant returned no row"));
      }
      // Expand-phase stock Better Auth consent mirror (Kvitbit custom columns stay NULL).
      yield* sql`
        insert into auth.oauth_consent (
          id, reference_id, client_id, user_id, scopes, created_at, updated_at
        ) values (
          ${saved.id}, ${saved.id}, ${saved.client_id}, ${saved.user_id},
          ${[...row.wireScopes]}::text[], ${createdAt}, ${updatedAt}
        )
        on conflict (id) do update set
          reference_id = excluded.reference_id,
          scopes = excluded.scopes,
          updated_at = excluded.updated_at
      `;
      return decodeGrantRow(saved);
    },
    Effect.mapError((cause) => (cause._tag === "StoreUnavailable" ? cause : storeError(cause))),
  );

const makeDeleteMcpGrantSql = (sql: SqlClient.SqlClient) =>
  Effect.fn("CredentialsRepoSql.deleteMcpGrant")(function* (
    workspaceId: WorkspaceId,
    grantId: string,
  ) {
    yield* deleteGrantTokensSql(sql, grantId);
    const deleted = yield* sql<SqlGrantRow>`
      delete from mcp_workspace_grants
      where id = ${grantId}
        and workspace_id = ${workspaceId}
      returning *, null::text as client_name, null::text[] as redirect_uris, null::text as member_name
    `;
    yield* sql`delete from auth.oauth_consent where id = ${grantId}`;
    return deleted[0] === undefined ? Option.none() : Option.some(decodeGrantRow(deleted[0]));
  }, Effect.mapError(storeError));

const makeRevokeForMemberSql = (sql: SqlClient.SqlClient) =>
  Effect.fn("CredentialsRepoSql.revokeForMember")(function* (
    workspaceId: WorkspaceId,
    userId: UserId,
  ) {
    yield* sql`
      delete from workspace_api_keys
      where workspace_id = ${workspaceId} and created_by = ${userId}
    `;
    yield* sql`
      delete from auth.apikey
      where workspace_id = ${workspaceId} and created_by = ${userId}
    `;
    const grants = yield* sql<{ id: string }>`
      select id from mcp_workspace_grants
      where workspace_id = ${workspaceId} and user_id = ${userId}
    `;
    for (const grant of grants) {
      yield* deleteGrantTokensSql(sql, grant.id);
      yield* sql`delete from auth.oauth_consent where id = ${grant.id}`;
    }
    yield* sql`
      delete from mcp_workspace_grants
      where workspace_id = ${workspaceId} and user_id = ${userId}
    `;
    yield* sql`
      delete from auth.oauth_consent
      where workspace_id = ${workspaceId} and user_id = ${userId}
    `;
  }, Effect.mapError(storeError));

const deleteGrantTokensSql = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  grantId: string,
) {
  yield* sql`
    delete from auth.oauth_access_token
    where reference_id = ${grantId} or consent_id = ${grantId}
  `;
  yield* sql`
    delete from auth.oauth_refresh_token
    where reference_id = ${grantId} or consent_id = ${grantId}
  `;
});

function storeError(cause: unknown) {
  return StoreUnavailable.make({ cause });
}

const toUtcDate = (iso: string): Date => DateTime.toDateUtc(DateTime.makeUnsafe(iso));
const toNullableUtcDate = (iso: string | null): Date | null =>
  iso === null ? null : toUtcDate(iso);

const toIso = (value: Date | string): string => DateTime.formatIso(DateTime.makeUnsafe(value));
const toNullableIso = (value: Date | string | null | undefined): string | null =>
  value === null || value === undefined ? null : toIso(value);

const toStringArray = (value: PgTextArray): ReadonlyArray<string> => {
  if (Arr.isArray(value)) return Arr.filter(value, Predicate.isString);
  if (Predicate.isString(value) && Str.startsWith("{")(value) && Str.endsWith("}")(value)) {
    const inner = Str.slice(1, -1)(value);
    if (inner.length === 0) return [];
    return Arr.map(Str.split(inner, ","), (item) => Str.replace(/^"|"$/g, "")(item));
  }
  return [];
};

const decodeApiKeyRow = (row: SqlApiKeyRow): WorkspaceApiKeyRow => ({
  id: row.id,
  workspaceId: WorkspaceId.make(row.workspace_id),
  revision: 1,
  name: row.name,
  prefix: row.prefix,
  keyHash: row.key_hash,
  access: row.access,
  scopes: Arr.filter(toStringArray(row.scopes), isScope),
  createdBy: UserId.make(row.created_by),
  creatorName: row.creator_name,
  createdAt: toIso(row.created_at),
  lastUsedAt: toNullableIso(row.last_used_at),
  expiresAt: toNullableIso(row.expires_at),
  enabled: row.enabled,
});

const decodeGrantRow = (row: SqlGrantRow): McpWorkspaceGrantRow => ({
  id: row.id,
  workspaceId: WorkspaceId.make(row.workspace_id),
  revision: 1,
  userId: UserId.make(row.user_id),
  clientId: row.client_id,
  clientName: row.client_name,
  redirectUris: toStringArray(row.redirect_uris),
  memberName: row.member_name,
  access: row.access,
  scopes: Arr.filter(toStringArray(row.scopes), isScope),
  wireScopes: toStringArray(row.wire_scopes),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
  lastUsedAt: toNullableIso(row.last_used_at),
});
