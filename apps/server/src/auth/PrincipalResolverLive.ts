/**
 * Live `PrincipalResolver` (http-mcp-contracts 2.1, 6.2-6.4; ADR-0017).
 *
 * - `fromApiRequest`: session cookie (`transport: "cookie"`), session bearer (`transport: "bearer"`),
 *   or `kvb_` Workspace API Key from `public.workspace_api_keys`.
 * - `fromMcpBearer`: opaque OAuth 2.1 access token bound strictly to `${appOrigin}/mcp`, joining
 *   `public.mcp_workspace_grants` via Better Auth's stock `reference_id` (falling back to
 *   `consent_id` for pre-cutover tokens).
 * - `fromApiKey`, `fromSessionCookie`, `fromMcpGrant`: typed entry points for CardDAV, SSR,
 *   feedback, and signed MCP capability links.
 */

import { type Auth, apiKeyMatches, isApiKeyBearer, parseApiKey } from "@kvitbit/adapters/auth";
import {
  accessFromOAuthScopes,
  normalizeScopes,
  OAuthScopeToken,
  type Principal,
  SESSION_COOKIE,
  Unauthorized,
} from "@kvitbit/api-contract";
import {
  type Locale,
  Scope,
  type Unavailable,
  UserId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { CryptoHasher } from "bun";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpConfig } from "../http/config";
import { bearerToken, resolveLocale } from "../http/edge/request";
import { failDatabaseUnavailable } from "../http/groups/credentials/helpers";
import { AuthServer } from "./AuthServer";
import { withDrizzleSqlContext } from "./drizzleBridge";
import {
  type McpGrantIdentity,
  PrincipalResolver,
  type SessionCookieIdentity,
  type SessionCookieOptions,
} from "./PrincipalResolver";

const isOAuthScopeToken = Schema.is(OAuthScopeToken);
const isCoreScope = Schema.is(Scope);
const decodeGrantScopes = Schema.decodeUnknownOption(Schema.Array(Scope));

const hashOpaqueToken = (token: string): string => CryptoHasher.hash("sha256", token, "base64url");

const hasSessionCookie = (cookieHeader: string | null): boolean => {
  if (cookieHeader === null) return false;
  return Arr.some(
    Arr.map(Str.split(cookieHeader, ";"), (part) => Str.trim(part)),
    (part) =>
      Str.startsWith(`${SESSION_COOKIE}=`)(part) || Str.startsWith("kvitbit.session_token=")(part),
  );
};

const isString = Schema.is(Schema.String);
const dateValue = Schema.is(Schema.Union([Schema.Date, Schema.String]));
const toDate = <A>(value: A) => (dateValue(value) ? Option.getOrNull(DateTime.make(value)) : null);

const toStringArray = <A>(value: A): ReadonlyArray<string> => {
  if (Arr.isArray(value)) return Arr.filter(value, isString);
  if (isString(value) && Str.startsWith("{")(value) && Str.endsWith("}")(value)) {
    const inner = Str.slice(1, -1)(value);
    if (inner.length === 0) return [];
    return Arr.map(Str.split(inner, ","), (item) => Str.replace(/^"|"$/g, "")(item));
  }
  return [];
};

// Callers see only the closed edge or domain error, so the logs keep the failure.
const failLogged =
  <F>(message: string, failure: F) =>
  <E>(error: E) =>
    Effect.logWarning(message, error).pipe(Effect.andThen(Effect.fail(failure)));

const invalidAfter = (message: string) =>
  Effect.catch(failLogged(message, Unauthorized.make({ reason: "invalid" })));

const databaseUnavailableAfter = (message: string) =>
  Effect.catch(failDatabaseUnavailable(message));

const userLocaleOf = (
  sql: SqlClient.SqlClient,
  userId: string,
  acceptLanguage: string | undefined,
): Effect.Effect<Locale> =>
  sql<{ locale: Locale | null }>`
    select locale from user_preferences where user_id = ${userId} limit 1`.pipe(
    Effect.map((rows) => resolveLocale(rows[0]?.locale, acceptLanguage)),
    Effect.catchCause((cause) =>
      Effect.logWarning("User locale lookup failed; using the request locale", cause).pipe(
        Effect.as(resolveLocale(undefined, acceptLanguage)),
      ),
    ),
  );

const resolveApiKey = Effect.fn("resolveApiKey")(function* (
  sql: SqlClient.SqlClient,
  bearer: string,
  acceptLanguage?: string,
) {
  const parts = parseApiKey(bearer);
  if (Option.isNone(parts)) return yield* Unauthorized.make({ reason: "invalid" });
  const keyId = parts.value.keyId;

  const rows = yield* sql<{
    id: string;
    name: string;
    key_hash: string;
    enabled: boolean;
    expires_at: Date | string | null;
    workspace_id: string;
    created_by: string;
    scopes: unknown;
    email: string;
    deleted_at: Date | string | null;
    locale: Locale | null;
  }>`
      select
        k.id, k.name, k.key_hash, k.enabled, k.expires_at,
        k.workspace_id, k.created_by, k.scopes,
        u.email, u.deleted_at, p.locale
      from workspace_api_keys k
      join auth."user" u on u.id = k.created_by
      left join user_preferences p on p.user_id = u.id
      where k.id = ${keyId}
      limit 1`.pipe(invalidAfter("API key lookup failed"));

  const row = rows[0];
  if (row === undefined || !row.enabled || row.deleted_at !== null) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }
  if (!apiKeyMatches(bearer, row.key_hash)) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }

  const nowMs = yield* Clock.currentTimeMillis;
  const expiresAt = toDate(row.expires_at);
  if (expiresAt !== null && DateTime.toEpochMillis(expiresAt) <= nowMs) {
    return yield* Unauthorized.make({ reason: "expired" });
  }

  const scopes = normalizeScopes(Arr.filter(toStringArray(row.scopes), isCoreScope));
  if (scopes.length === 0) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }

  // Best-effort last_used_at update; never fail authentication on it.
  yield* sql`
      update workspace_api_keys set last_used_at = ${DateTime.toDateUtc(DateTime.makeUnsafe(nowMs))} where id = ${keyId}`.pipe(
    Effect.ignore,
  );

  return {
    userId: UserId.make(row.created_by),
    email: row.email,
    channel: "api",
    locale: resolveLocale(row.locale, acceptLanguage),
    credential: {
      _tag: "ApiKey",
      keyId,
      keyName: row.name.length > 0 ? row.name : keyId,
      workspaceId: WorkspaceId.make(row.workspace_id),
      scopes,
    },
  } satisfies Principal;
});

const fromApiRequest = Effect.fn("fromApiRequest")(function* (
  auth: Auth,
  sql: SqlClient.SqlClient,
  request: Request,
) {
  const acceptLanguage = request.headers.get("accept-language") ?? undefined;
  const bearer = bearerToken(request.headers.get("authorization") ?? undefined);
  const hasCookie = hasSessionCookie(request.headers.get("cookie"));

  if (bearer === undefined && !hasCookie) {
    return yield* Unauthorized.make({ reason: "missing" });
  }

  // Rule A1: kvb_ prefix decides API Key lookup.
  if (bearer !== undefined && isApiKeyBearer(bearer)) {
    return yield* resolveApiKey(sql, bearer, acceptLanguage);
  }

  const sessionResult = yield* withDrizzleSqlContext(() =>
    auth.api.getSession({ headers: request.headers }),
  ).pipe(invalidAfter("Session lookup failed"));
  if (sessionResult === null || sessionResult === undefined) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }

  const { session, user } = sessionResult;
  const nowMs = yield* Clock.currentTimeMillis;
  const expiresAt = toDate(session.expiresAt);
  if (expiresAt !== null && DateTime.toEpochMillis(expiresAt) <= nowMs) {
    return yield* Unauthorized.make({ reason: "expired" });
  }

  // Reject soft-deleted users.
  const tombstone = yield* sql<{ deleted_at: Date | string | null }>`
      select deleted_at from auth."user" where id = ${user.id} limit 1`.pipe(
    invalidAfter("Session user lookup failed"),
  );
  if (tombstone[0] === undefined || tombstone[0].deleted_at !== null) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }

  const locale = yield* userLocaleOf(sql, user.id, acceptLanguage);
  const createdAt = toDate(session.createdAt) ?? DateTime.makeUnsafe(nowMs);
  const transport = bearer !== undefined ? ("bearer" as const) : ("cookie" as const);

  return {
    userId: UserId.make(user.id),
    email: user.email,
    channel: transport === "bearer" ? "mobile" : "web",
    locale,
    credential: {
      _tag: "Session",
      sessionId: session.id,
      transport,
      authenticatedAt: DateTime.formatIso(createdAt),
    },
  } satisfies Principal;
});

const fromSessionCookie = Effect.fn("fromSessionCookie")(function* (
  auth: Auth,
  sql: SqlClient.SqlClient,
  cookieHeader: string,
  options?: SessionCookieOptions,
): Effect.fn.Return<Option.Option<SessionCookieIdentity>, Unavailable> {
  if (Str.trim(cookieHeader) === "") return Option.none();
  const sessionResult = yield* withDrizzleSqlContext(() =>
    auth.api.getSession({
      headers: new Headers({ cookie: cookieHeader }),
      ...(options === undefined ? undefined : { query: options }),
    }),
  ).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
    databaseUnavailableAfter("Session cookie lookup failed"),
  );
  if (sessionResult === null || sessionResult === undefined) return Option.none();

  const { session, user } = sessionResult;
  const nowMs = yield* Clock.currentTimeMillis;
  const expiresAt = toDate(session.expiresAt);
  if (expiresAt !== null && DateTime.toEpochMillis(expiresAt) <= nowMs) {
    return Option.none();
  }

  const tombstone = yield* sql<{ deleted_at: Date | string | null }>`
    select deleted_at from auth."user" where id = ${user.id} limit 1
  `.pipe(databaseUnavailableAfter("Session cookie user lookup failed"));
  if (tombstone[0] === undefined || tombstone[0].deleted_at !== null) {
    return Option.none();
  }

  return Option.some<SessionCookieIdentity>({
    userId: UserId.make(user.id),
    email: user.email,
    name: user.name ?? null,
    emailVerified: user.emailVerified === true,
    sharedDevice: session.sharedDevice === true,
  });
});

const fromMcpBearer = Effect.fn("fromMcpBearer")(function* (
  sql: SqlClient.SqlClient,
  mcpAudience: string,
  request: Request,
) {
  const acceptLanguage = request.headers.get("accept-language") ?? undefined;
  const bearer = bearerToken(request.headers.get("authorization") ?? undefined);
  if (bearer === undefined) {
    return yield* Unauthorized.make({ reason: "missing" });
  }
  // Rule A1: API keys are never accepted on /mcp.
  if (isApiKeyBearer(bearer)) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }

  const digest = hashOpaqueToken(bearer);
  const rows = yield* sql<{
    token_id: string;
    token_scopes: unknown;
    token_resources: unknown;
    token_expires_at: Date | string | null;
    token_revoked: Date | string | null;
    grant_id: string | null;
    workspace_id: string | null;
    granted_scopes: unknown;
    client_id: string;
    client_name: string | null;
    client_disabled: boolean | null;
    user_id: string | null;
    email: string | null;
    deleted_at: Date | string | null;
    locale: Locale | null;
  }>`
      select
        t.id as token_id,
        t.scopes as token_scopes,
        t.resources as token_resources,
        t.expires_at as token_expires_at,
        t.revoked as token_revoked,
        g.id as grant_id,
        w.id as workspace_id,
        g.scopes as granted_scopes,
        cl.client_id,
        cl.name as client_name,
        cl.disabled as client_disabled,
        u.id as user_id,
        u.email,
        u.deleted_at,
        p.locale
      from auth.oauth_access_token t
      join auth.oauth_client cl on cl.client_id = t.client_id
      left join mcp_workspace_grants g
        on g.id = coalesce(t.reference_id, t.consent_id)
        and g.client_id = t.client_id
        and g.user_id = t.user_id
      left join workspaces w on w.id = g.workspace_id and w.closed_at is null
      left join auth."user" u on u.id = t.user_id
      left join user_preferences p on p.user_id = u.id
      where t.token = ${digest}
      limit 1`.pipe(invalidAfter("MCP access token lookup failed"));

  const row = rows[0];
  if (
    row === undefined ||
    row.token_revoked !== null ||
    row.client_disabled === true ||
    row.user_id === null ||
    row.email === null ||
    row.deleted_at !== null
  ) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }

  const nowMs = yield* Clock.currentTimeMillis;
  const expiresAt = toDate(row.token_expires_at);
  if (expiresAt === null || DateTime.toEpochMillis(expiresAt) <= nowMs) {
    return yield* Unauthorized.make({ reason: "expired" });
  }

  // Strict audience check (#887/#889): must include ${appOrigin}/mcp.
  const resources = toStringArray(row.token_resources);
  if (!resources.includes(mcpAudience)) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }

  // Bound grant row required (#889 / ADR-0017): workspace_id and scopes must be present.
  if (row.grant_id === null || row.workspace_id === null) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }
  const grantScopes = new Set(Arr.filter(toStringArray(row.granted_scopes), isCoreScope));
  if (grantScopes.size === 0) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }

  // Expand token OAuth wire scopes via access.ts and intersect with grant.scopes.
  const wireTokens = Arr.filter(toStringArray(row.token_scopes), isOAuthScopeToken);
  const parsed = accessFromOAuthScopes(wireTokens);
  if (parsed === undefined) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }
  const scopes = normalizeScopes(
    Arr.filter(parsed.access.scopes, (scope) => grantScopes.has(scope)),
  );
  if (scopes.length === 0) {
    return yield* Unauthorized.make({ reason: "invalid" });
  }

  // Best-effort last_used_at update on the grant.
  yield* sql`
      update mcp_workspace_grants set last_used_at = ${DateTime.toDateUtc(DateTime.makeUnsafe(nowMs))} where id = ${row.grant_id}`.pipe(
    Effect.ignore,
  );

  return {
    userId: UserId.make(row.user_id),
    email: row.email,
    channel: "mcp",
    locale: resolveLocale(row.locale, acceptLanguage),
    credential: {
      _tag: "McpGrant",
      grantId: row.grant_id,
      clientId: row.client_id,
      clientName: row.client_name ?? row.client_id,
      workspaceId: WorkspaceId.make(row.workspace_id),
      scopes,
    },
  } satisfies Principal;
});

const fromMcpGrant = Effect.fn("fromMcpGrant")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly grantId: string;
    readonly workspaceId: WorkspaceId;
    readonly userId: UserId;
  },
): Effect.fn.Return<Option.Option<McpGrantIdentity>, Unavailable> {
  const [grant] = yield* sql<{
    readonly email: string;
    readonly client_id: string;
    readonly client_name: string | null;
    readonly scopes: unknown;
  }>`
    select u.email, client.client_id, client.name as client_name, g.scopes
      from mcp_workspace_grants g
      join auth."user" u on u.id = g.user_id and u.deleted_at is null
      join auth.oauth_client client on client.client_id = g.client_id
     where g.id = ${input.grantId}
       and g.workspace_id = ${input.workspaceId}
       and g.user_id = ${input.userId}
       and client.disabled is not true
  `.pipe(databaseUnavailableAfter("MCP grant lookup failed"));
  if (grant === undefined) return Option.none();
  const scopes = decodeGrantScopes(grant.scopes);
  if (Option.isNone(scopes)) return Option.none();
  return Option.some<McpGrantIdentity>({
    email: grant.email,
    scopes: normalizeScopes(scopes.value),
    clientId: grant.client_id,
    clientName: grant.client_name ?? grant.client_id,
  });
});

export const PrincipalResolverLive = Layer.effect(
  PrincipalResolver,
  Effect.gen(function* () {
    const auth = yield* AuthServer;
    const sql = yield* SqlClient.SqlClient;
    const config = yield* HttpConfig;
    const mcpAudience = `${config.appOrigin}/mcp`;

    return PrincipalResolver.of({
      fromApiRequest: fromApiRequest.bind(undefined, auth, sql),
      fromMcpBearer: fromMcpBearer.bind(undefined, sql, mcpAudience),
      fromApiKey: resolveApiKey.bind(undefined, sql),
      fromSessionCookie: fromSessionCookie.bind(undefined, auth, sql),
      fromMcpGrant: fromMcpGrant.bind(undefined, sql),
    });
  }),
);
