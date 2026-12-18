/**
 * Workspace API key persistence (`auth.apikey`): list, create (under workspace lock with
 * role-scope cap enforcement), and revoke with access-event auditing.
 */

import { generateApiKey } from "@kvitbit/adapters/auth";
import { transactionWithRetry } from "@kvitbit/adapters/sql";
import {
  type AccessMode,
  type Api,
  ApiKeyId,
  type ApiKeyView,
  apiKeyDisplayPrefix,
  expandAccess,
  type GrantedAccess,
  type Principal,
  RequestCaller,
} from "@kvitbit/api-contract";
import {
  Caller,
  Invalid,
  type MemberCaller,
  NotFound,
  UserId,
  Workspaces,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as Layer from "effect/Layer";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import {
  authorizeMember,
  dbUnavailable,
  enforceRoleScopeCap,
  normalizeStoredAccess,
  toIsoString,
  toNullableIsoString,
} from "../http/groups/credentials/helpers";

interface ApiKeyRow {
  readonly id: string;
  readonly name: string | null;
  readonly start: string | null;
  readonly access: AccessMode;
  readonly scopes: ReadonlyArray<string>;
  readonly created_by: string;
  readonly creator_name: string | null;
  readonly created_at: Date | string;
  readonly last_request: Date | string | null;
  readonly expires_at: Date | string | null;
}

const toApiKeyView = (row: ApiKeyRow): ApiKeyView => {
  const id = ApiKeyId.make(row.id);
  const granted = normalizeStoredAccess({ access: row.access, scopes: row.scopes });
  return {
    id,
    name: row.name ?? "",
    prefix: row.start ?? apiKeyDisplayPrefix(id),
    access: granted.access,
    scopes: granted.scopes,
    createdBy: {
      userId: UserId.make(row.created_by),
      name: row.creator_name ?? "",
    },
    createdAt: toIsoString(row.created_at),
    lastUsedAt: toNullableIsoString(row.last_request),
    expiresAt: toNullableIsoString(row.expires_at),
  };
};

interface NewApiKey {
  readonly trimmedName: string;
  readonly issued: ReturnType<typeof generateApiKey>;
  readonly granted: GrantedAccess;
  readonly expiresAt: Date | null;
  readonly now: Date;
}

export type CreateApiKeyPayload = HttpApiEndpoint.Request<
  typeof Api.groups.apiKeys.endpoints.createApiKey
>["payload"];

const storeApiKey = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  workspaces: Workspaces["Service"],
  caller: MemberCaller,
  principal: Principal,
  key: NewApiKey,
) {
  const { trimmedName, issued, granted, expiresAt, now } = key;
  yield* sql`select id from workspaces where id = ${caller.workspaceId} for update`;
  const account = Caller.account({
    userId: principal.userId,
    email: principal.email,
    locale: principal.locale,
    channel: principal.channel,
  });
  const current = yield* workspaces.enter(account, caller.workspaceId, {
    scopes: caller.scopes,
    channel: caller.channel,
  });
  yield* authorizeMember("apiKey.manage").pipe(Effect.provideService(RequestCaller, current));
  yield* enforceRoleScopeCap(current.role, granted.scopes, "apiKey.manage");
  const inserted = yield* sql<{ creator_name: string | null }>`
    with ins as (
      insert into auth.apikey (
        id,
        config_id,
        name,
        start,
        prefix,
        key,
        reference_id,
        enabled,
        rate_limit_enabled,
        request_count,
        expires_at,
        created_at,
        updated_at,
        workspace_id,
        created_by,
        access,
        scopes
      ) values (
        ${issued.keyId},
        'default',
        ${trimmedName},
        ${issued.start},
        ${issued.prefix},
        ${issued.hash},
        ${caller.userId},
        true,
        true,
        0,
        ${expiresAt},
        ${now},
        ${now},
        ${caller.workspaceId},
        ${caller.userId},
        ${granted.access},
        ${[...granted.scopes]}
      )
      returning created_by
    )
    select u.name as creator_name
    from ins
    left join auth."user" u on u.id = ins.created_by
  `;
  yield* workspaces.recordAccessEvent(caller, {
    action: "apiKey.create",
    subject: { entity: "ApiKey", id: issued.keyId, name: trimmedName },
  });
  return inserted[0]?.creator_name ?? "";
});

const makeListApiKeys = (sql: SqlClient.SqlClient) =>
  Effect.fn("ApiKeysService.list")(function* (caller: MemberCaller) {
    const rows = yield* dbUnavailable(
      sql<ApiKeyRow>`
        select
          k.id,
          k.name,
          k.start,
          k.access,
          k.scopes,
          k.created_by,
          u.name as creator_name,
          k.created_at,
          k.last_request,
          k.expires_at
        from auth.apikey k
        left join auth."user" u on u.id = k.created_by
        where k.workspace_id = ${caller.workspaceId}
          and k.enabled = true
        order by k.created_at desc, k.id desc
      `,
    );
    return Arr.map(rows, toApiKeyView);
  });

const makeCreateApiKey = (sql: SqlClient.SqlClient, workspaces: Workspaces["Service"]) =>
  Effect.fn("ApiKeysService.create")(function* (
    caller: MemberCaller,
    principal: Principal,
    payload: CreateApiKeyPayload,
  ) {
    const trimmedName = Str.trim(payload.name);
    if (trimmedName.length === 0) {
      return yield* Invalid.make({
        issues: [{ path: ["name"], code: "request.malformed" }],
      });
    }

    const nowMillis = yield* Clock.currentTimeMillis;
    const now = DateTime.toDateUtc(DateTime.makeUnsafe(nowMillis));
    const expiresAt =
      payload.expiresOn === undefined
        ? null
        : DateTime.toDateUtc(DateTime.makeUnsafe(`${payload.expiresOn}T23:59:59.999Z`));
    if (expiresAt !== null && (Number.isNaN(expiresAt.getTime()) || expiresAt <= now)) {
      return yield* Invalid.make({
        issues: [{ path: ["expiresOn"], code: "request.malformed" }],
      });
    }

    const granted = expandAccess(payload);
    const issued = generateApiKey();
    const creatorName = yield* dbUnavailable(
      storeApiKey(sql, workspaces, caller, principal, {
        trimmedName,
        issued,
        granted,
        expiresAt,
        now,
      }).pipe(transactionWithRetry, Effect.provideService(SqlClient.SqlClient, sql)),
    );

    return {
      key: {
        id: issued.keyId,
        name: trimmedName,
        prefix: issued.start,
        access: granted.access,
        scopes: granted.scopes,
        createdBy: { userId: caller.userId, name: creatorName },
        createdAt: now.toISOString(),
        lastUsedAt: null,
        expiresAt: expiresAt === null ? null : expiresAt.toISOString(),
      },
      secret: issued.token,
    };
  });

const makeRevokeApiKey = (sql: SqlClient.SqlClient, workspaces: Workspaces["Service"]) =>
  Effect.fn("ApiKeysService.revoke")((caller: MemberCaller, keyId: ApiKeyId) =>
    dbUnavailable(
      sql.withTransaction(
        Effect.gen(function* () {
          const deleted = yield* sql<{
            id: string;
            name: string | null;
            access: AccessMode;
          }>`
            delete from auth.apikey
            where id = ${keyId}
              and workspace_id = ${caller.workspaceId}
            returning id, name, access
          `;
          const row = deleted[0];
          if (row === undefined) {
            return yield* NotFound.make({ entity: "ApiKey", id: keyId });
          }
          yield* workspaces.recordAccessEvent(caller, {
            action: "apiKey.revoke",
            subject: { entity: "ApiKey", id: row.id, name: row.name ?? "" },
          });
          return row.access;
        }),
      ),
    ),
  );

export interface ApiKeysServiceShape {
  readonly list: ReturnType<typeof makeListApiKeys>;
  readonly create: ReturnType<typeof makeCreateApiKey>;
  readonly revoke: ReturnType<typeof makeRevokeApiKey>;
}

export class ApiKeysService extends Context.Service<ApiKeysService, ApiKeysServiceShape>()(
  "@kvitbit/server/auth/apiKeysService",
) {}

export const ApiKeysServiceLive: Layer.Layer<
  ApiKeysService,
  never,
  SqlClient.SqlClient | Workspaces
> = Layer.effect(
  ApiKeysService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const workspaces = yield* Workspaces;
    return ApiKeysService.of({
      list: makeListApiKeys(sql),
      create: makeCreateApiKey(sql, workspaces),
      revoke: makeRevokeApiKey(sql, workspaces),
    });
  }),
);
