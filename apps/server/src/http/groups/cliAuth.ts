/**
 * `cliAuth` group handlers: OAuth-style secret-URL browser approval that mints a Workspace
 * `kvb_` API key in `public.workspace_api_keys` (ceremonies in `public.auth_ceremonies`),
 * `whoami` for workspace auto-discovery, and `revoke` for CLI logout self-revocation (ADR-0017).
 */

import { generateApiKey } from "@kvitbit/adapters/auth";
import { transactionWithRetry } from "@kvitbit/adapters/sql";
import {
  AccessMode,
  Api,
  ApiKeyId,
  CurrentPrincipal,
  expandAccess,
  RATE_LIMITS,
  RequestCaller,
  Unauthorized,
} from "@kvitbit/api-contract";
import { Credentials, can, roleScopeCeiling } from "@kvitbit/core";
import {
  type Caller,
  Forbidden,
  Invalid,
  NotFound,
  Scope,
  Unavailable,
  WorkspaceId,
  Workspaces,
} from "@kvitbit/domain/contract";
import { CryptoHasher } from "bun";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { Analytics } from "../../runtime/analytics";
import { HttpConfig, type HttpConfigShape } from "../config";
import { enterWorkspace } from "../edge/middleware";
import { RateLimiter } from "../edge/RateLimiter";
import { consumeRestRateLimit } from "../edge/rateLimitHeaders";
import { clientIp } from "../edge/request";
import { dbUnavailable, enforceRoleScopeCap } from "./credentials/helpers";

const CLI_AUTH_TTL_MS = 10 * 60 * 1000;
const CLI_AUTH_POLL_INTERVAL_MS = 2_000;
const MAX_DEVICE_NAME_LENGTH = 80;
const MAX_KEY_NAME_LENGTH = 120;
const EXPIRED_PURGE_BATCH = 100;
// The URL token is a bearer secret: errors name a fixed id so bodies and logs never echo it.
const SESSION_NOT_FOUND_ID = "cli-auth-session";

const ApprovedPayload = Schema.Struct({
  apiKey: Schema.String,
  workspaceId: WorkspaceId,
  workspaceName: Schema.String,
  keyId: ApiKeyId,
  keyName: Schema.String,
  access: AccessMode,
  scopes: Schema.Array(Scope),
});
type ApprovedPayload = typeof ApprovedPayload.Type;
const ApprovedPayloadJson = Schema.fromJsonString(ApprovedPayload);

const StoredSession = Schema.Union([
  Schema.TaggedStruct("Pending", { deviceName: Schema.String }),
  Schema.TaggedStruct("Denied", {}),
  Schema.TaggedStruct("Approved", {
    iv: Schema.String,
    ciphertext: Schema.String,
  }),
]);
type StoredSession = typeof StoredSession.Type;
const StoredSessionJson = Schema.fromJsonString(StoredSession);

const CeremonyPayload = Schema.Struct({
  pollId: Schema.String,
  state: StoredSession,
});
type CeremonyPayload = typeof CeremonyPayload.Type;
const CeremonyPayloadJson = Schema.fromJsonString(CeremonyPayload);

const randomToken = (): string => {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString("base64url");
};

const hashToken = (token: string): string => CryptoHasher.hash("sha256", token, "base64url");
const sessionRowId = (urlToken: string): string => `cli-auth:${hashToken(urlToken)}`;
const pollIdentifier = (pollToken: string): string => `cli-auth-poll:${hashToken(pollToken)}`;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const fromBase64Url = (value: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Buffer.from(value, "base64url"));

const deriveAesKey = Effect.fn("cliAuth.deriveAesKey")(function* (
  secret: Redacted.Redacted<string>,
) {
  const keyBytes = new Uint8Array(
    CryptoHasher.hash("sha256", `kvitbit-cli-auth:${Redacted.value(secret)}`),
  );
  return yield* Effect.tryPromise({
    try: () =>
      crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]),
    catch: () => Unavailable.make({ dependency: "database" }),
  });
});

const sealPayload = Effect.fn("cliAuth.sealPayload")(function* (
  secret: Redacted.Redacted<string>,
  rowId: string,
  payload: ApprovedPayload,
) {
  const plaintext = yield* Schema.encodeEffect(ApprovedPayloadJson)(payload).pipe(Effect.orDie);
  const key = yield* deriveAesKey(secret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encrypted = yield* Effect.tryPromise({
    try: () =>
      crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: textEncoder.encode(rowId) },
        key,
        textEncoder.encode(plaintext),
      ),
    catch: () => Unavailable.make({ dependency: "database" }),
  });
  return {
    _tag: "Approved" as const,
    iv: Buffer.from(iv).toString("base64url"),
    ciphertext: Buffer.from(encrypted).toString("base64url"),
  };
});

const unsealPayload = Effect.fn("cliAuth.unsealPayload")(function* (
  secret: Redacted.Redacted<string>,
  rowId: string,
  sealed: Extract<StoredSession, { readonly _tag: "Approved" }>,
) {
  const key = yield* deriveAesKey(secret);
  const decrypted = yield* Effect.tryPromise({
    try: () =>
      crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: fromBase64Url(sealed.iv),
          additionalData: textEncoder.encode(rowId),
        },
        key,
        fromBase64Url(sealed.ciphertext),
      ),
    catch: () => Unavailable.make({ dependency: "database" }),
  });
  const json = textDecoder.decode(decrypted);
  return yield* Schema.decodeEffect(ApprovedPayloadJson)(json).pipe(
    Effect.mapError(() => Unavailable.make({ dependency: "database" })),
  );
});

const stripControlChars = Str.replace(/\p{Cc}+/gu, " ");

const sanitizeDeviceName = (raw: string | undefined): string => {
  if (raw === undefined) return "Kvitbit CLI";
  const cleaned = Str.trim(stripControlChars(raw));
  if (cleaned.length === 0) return "Kvitbit CLI";
  return Str.slice(0, MAX_DEVICE_NAME_LENGTH)(cleaned);
};

const defaultKeyName = (deviceName: string): string =>
  deviceName === "Kvitbit CLI" ? "Kvitbit CLI" : `CLI (${deviceName})`;

const toEpochMs = (value: Date | string): number =>
  DateTime.toEpochMillis(DateTime.makeUnsafe(value));

const isManagerRole = (role: string): boolean => role === "owner" || role === "admin";

type CeremonySource = "ceremony" | "legacy";

interface CeremonyRow {
  readonly id: string;
  readonly payload: string;
  readonly expires_at: Date | string;
  readonly source: CeremonySource;
}

const decodeCeremony = (raw: string, source: CeremonySource) =>
  source === "ceremony"
    ? Schema.decodeEffect(CeremonyPayloadJson)(raw).pipe(Effect.option)
    : Schema.decodeEffect(StoredSessionJson)(raw).pipe(
        Effect.map((state): CeremonyPayload => ({ pollId: "", state })),
        Effect.option,
      );

const sessionNotFound = () => NotFound.make({ entity: "CliAuthSession", id: SESSION_NOT_FOUND_ID });

const purgeExpiredSessions = (sql: SqlClient.SqlClient, now: Date) =>
  Effect.all(
    [
      sql`
        delete from auth_ceremonies
        where id in (
          select id from auth_ceremonies
          where kind = 'cli_auth' and expires_at <= ${now}
          limit ${EXPIRED_PURGE_BATCH}
          for update skip locked
        )
      `,
      sql`
        delete from workspace_api_keys
        where id in (
          select id from workspace_api_keys
          where enabled = false and expires_at <= ${now}
          limit ${EXPIRED_PURGE_BATCH}
          for update skip locked
        )
      `,
      sql`
        delete from auth.apikey
        where id in (
          select id from auth.apikey
          where enabled = false and expires_at <= ${now}
          limit ${EXPIRED_PURGE_BATCH}
          for update skip locked
        )
      `,
    ],
    { concurrency: 1, discard: true },
  ).pipe(
    Effect.tapError(() => Effect.logWarning("cliAuth: expired session purge failed")),
    Effect.ignore,
  );

const deleteCeremonyRow = (sql: SqlClient.SqlClient, row: CeremonyRow) =>
  row.source === "ceremony"
    ? sql`delete from auth_ceremonies where id = ${row.id} and kind = 'cli_auth'`
    : sql`delete from auth.verification where id = ${row.id}`;

const updateCeremonyState = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  row: CeremonyRow,
  pollId: string,
  state: StoredSession,
  now: Date,
) {
  if (row.source === "ceremony") {
    const encoded = yield* Schema.encodeEffect(CeremonyPayloadJson)({ pollId, state }).pipe(
      Effect.orDie,
    );
    yield* sql`
      update auth_ceremonies
      set payload = ${encoded}, updated_at = ${now}
      where id = ${row.id} and kind = 'cli_auth'
    `;
    return;
  }
  const encoded = yield* Schema.encodeEffect(StoredSessionJson)(state).pipe(Effect.orDie);
  yield* sql`
    update auth.verification
    set value = ${encoded}, updated_at = ${now}
    where id = ${row.id}
  `;
});

const lockPollRow = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, ident: string) {
  const ceremonies = yield* sql<{ id: string; payload: string; expires_at: Date | string }>`
    select id, payload, expires_at
    from auth_ceremonies
    where kind = 'cli_auth'
      and (payload::jsonb)->>'pollId' = ${ident}
    limit 1
    for update
  `;
  if (ceremonies[0] !== undefined) {
    return { ...ceremonies[0], source: "ceremony" as const };
  }
  // Expand-phase fallback for pre-cutover in-flight CLI ceremonies in auth.verification.
  const legacy = yield* sql<{ id: string; value: string; expires_at: Date | string }>`
    select id, value, expires_at
    from auth.verification
    where identifier = ${ident}
    limit 1
    for update
  `;
  if (legacy[0] === undefined) return;
  return {
    id: legacy[0].id,
    payload: legacy[0].value,
    expires_at: legacy[0].expires_at,
    source: "legacy" as const,
  };
});

const findSessionRow = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  rowId: string,
  forUpdate: boolean,
) {
  const ceremonies = forUpdate
    ? yield* sql<{ id: string; payload: string; expires_at: Date | string }>`
        select id, payload, expires_at
        from auth_ceremonies
        where id = ${rowId} and kind = 'cli_auth'
        limit 1
        for update
      `
    : yield* sql<{ id: string; payload: string; expires_at: Date | string }>`
        select id, payload, expires_at
        from auth_ceremonies
        where id = ${rowId} and kind = 'cli_auth'
        limit 1
      `;
  if (ceremonies[0] !== undefined) {
    return { ...ceremonies[0], source: "ceremony" as const };
  }
  const legacy = forUpdate
    ? yield* sql<{ id: string; value: string; expires_at: Date | string }>`
        select id, value, expires_at
        from auth.verification
        where id = ${rowId}
        limit 1
        for update
      `
    : yield* sql<{ id: string; value: string; expires_at: Date | string }>`
        select id, value, expires_at
        from auth.verification
        where id = ${rowId}
        limit 1
      `;
  if (legacy[0] === undefined) return;
  return {
    id: legacy[0].id,
    payload: legacy[0].value,
    expires_at: legacy[0].expires_at,
    source: "legacy" as const,
  };
});

const startHandler = (
  sql: SqlClient.SqlClient,
  limiter: RateLimiter["Service"],
  config: HttpConfigShape,
) =>
  HttpApiBuilder.handler(
    Api,
    "cliAuth",
    "start",
    Effect.fnUntraced(function* ({ payload }) {
      const request = yield* HttpServerRequest.HttpServerRequest;
      yield* consumeRestRateLimit(
        limiter,
        { name: "cli-auth-start", rule: RATE_LIMITS.cliAuthStart },
        clientIp(request, config),
      );
      const deviceName = sanitizeDeviceName(payload.deviceName);
      const urlToken = randomToken();
      const pollToken = randomToken();
      const nowMs = yield* Clock.currentTimeMillis;
      const now = DateTime.toDateUtc(DateTime.makeUnsafe(nowMs));
      const expiresAt = DateTime.toDateUtc(DateTime.makeUnsafe(nowMs + CLI_AUTH_TTL_MS));
      const stored = yield* Schema.encodeEffect(CeremonyPayloadJson)({
        pollId: pollIdentifier(pollToken),
        state: { _tag: "Pending", deviceName },
      }).pipe(Effect.orDie);

      yield* purgeExpiredSessions(sql, now);
      yield* dbUnavailable(
        sql`
          insert into auth_ceremonies (id, kind, payload, expires_at, created_at, updated_at)
          values (${sessionRowId(urlToken)}, 'cli_auth', ${stored}, ${expiresAt}, ${now}, ${now})
        `,
      );

      const query = new URLSearchParams({ token: urlToken });
      return {
        authorizeUrl: `${config.appOrigin}/cli/authorize?${query}`,
        pollToken,
        expiresAt: expiresAt.toISOString(),
        pollIntervalMs: CLI_AUTH_POLL_INTERVAL_MS,
      };
    }),
  );

const enableCliKey = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  keyId: string,
  now: Date,
) {
  const enabled = yield* sql`
    update workspace_api_keys set enabled = true, expires_at = ${null}, updated_at = ${now}
    where id = ${keyId} and enabled = false
    returning id
  `;
  if (enabled.length > 0) return true;
  // Expand-phase fallback for pre-cutover CLI keys inserted into auth.apikey.
  const legacy = yield* sql`
    update auth.apikey set enabled = true, expires_at = ${null}, updated_at = ${now}
    where id = ${keyId} and enabled = false
    returning id
  `;
  return legacy.length > 0;
});

const consumePollRow = Effect.fn("cliAuth.consumePollRow")(function* (
  sql: SqlClient.SqlClient,
  config: HttpConfigShape,
  ident: string,
) {
  const row = yield* lockPollRow(sql, ident);
  if (row === undefined) return { _tag: "Expired" as const };
  // Read after the lock, so a poll that waited on it never delivers past `expires_at`.
  const nowMs = yield* Clock.currentTimeMillis;
  const decoded = yield* decodeCeremony(row.payload, row.source);
  if (toEpochMs(row.expires_at) <= nowMs || Option.isNone(decoded)) {
    yield* deleteCeremonyRow(sql, row);
    return { _tag: "Expired" as const };
  }
  const { state } = decoded.value;
  if (state._tag === "Pending") return { _tag: "Pending" as const };
  yield* deleteCeremonyRow(sql, row);
  if (state._tag === "Denied") return { _tag: "Denied" as const };
  const approved = yield* unsealPayload(config.visitorSecret, row.id, state);
  const now = DateTime.toDateUtc(DateTime.makeUnsafe(nowMs));
  const enabled = yield* enableCliKey(sql, approved.keyId, now);
  if (!enabled) return { _tag: "Expired" as const };
  return { _tag: "Approved" as const, ...approved };
});

const pollHandler = (
  sql: SqlClient.SqlClient,
  limiter: RateLimiter["Service"],
  config: HttpConfigShape,
) =>
  HttpApiBuilder.handler(
    Api,
    "cliAuth",
    "poll",
    Effect.fnUntraced(function* ({ payload }) {
      const request = yield* HttpServerRequest.HttpServerRequest;
      yield* consumeRestRateLimit(
        limiter,
        { name: "cli-auth-poll", rule: RATE_LIMITS.cliAuthPoll },
        clientIp(request, config),
      );
      return yield* consumePollRow(sql, config, pollIdentifier(payload.pollToken)).pipe(
        transactionWithRetry,
        Effect.provideService(SqlClient.SqlClient, sql),
        dbUnavailable,
      );
    }),
  );

const getSessionHandler = (sql: SqlClient.SqlClient, workspaces: Workspaces["Service"]) =>
  HttpApiBuilder.handler(
    Api,
    "cliAuth",
    "getSession",
    Effect.fnUntraced(function* ({ params }) {
      const caller = yield* RequestCaller;
      const nowMs = yield* Clock.currentTimeMillis;
      const notFound = sessionNotFound();
      const row = yield* dbUnavailable(findSessionRow(sql, sessionRowId(params.token), false));
      if (row === undefined || toEpochMs(row.expires_at) <= nowMs) return yield* notFound;
      const decoded = yield* decodeCeremony(row.payload, row.source);
      if (Option.isNone(decoded) || decoded.value.state._tag !== "Pending") return yield* notFound;

      const mine = yield* workspaces.listMine(caller);
      const eligible = Arr.map(
        Arr.filter(mine, (ws) => isManagerRole(ws.role)),
        (ws) => ({
          id: ws.id,
          name: ws.name,
          role: ws.role,
          grantableScopes: [...roleScopeCeiling(ws.role)],
        }),
      );

      return {
        deviceName: decoded.value.state.deviceName,
        defaultKeyName: defaultKeyName(decoded.value.state.deviceName),
        expiresAt: DateTime.formatIso(DateTime.makeUnsafe(row.expires_at)),
        workspaces: eligible,
      };
    }),
  );

const insertCliApiKey = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  workspaces: Workspaces["Service"],
  params: {
    readonly workspaceId: WorkspaceId;
    readonly userId: string;
    readonly name: string;
    readonly granted: ReturnType<typeof expandAccess>;
    readonly issued: ReturnType<typeof generateApiKey>;
    readonly now: Date;
    readonly expiresAt: Date;
    readonly member: Effect.Success<ReturnType<Workspaces["Service"]["enter"]>>;
  },
) {
  const { workspaceId, userId, name, granted, issued, now, expiresAt, member } = params;
  // Inert until the CLI polls it (consumePollRow enables it); expires with the session otherwise.
  yield* sql`
    insert into workspace_api_keys (
      id, workspace_id, name, prefix, key_hash, access, scopes,
      created_by, enabled, created_at, updated_at, expires_at
    ) values (
      ${issued.keyId}, ${workspaceId}, ${name}, ${issued.start}, ${issued.hash},
      ${granted.access}::access_mode, ${[...granted.scopes]}::text[],
      ${userId}, false, ${now}, ${now}, ${expiresAt}
    )
  `;
  yield* workspaces.recordAccessEvent(member, {
    action: "apiKey.create",
    subject: { entity: "ApiKey", id: issued.keyId, name },
  });
});

const lockPendingRow = Effect.fn("cliAuth.lockPendingRow")(function* (
  sql: SqlClient.SqlClient,
  rowId: string,
) {
  const row = yield* findSessionRow(sql, rowId, true);
  if (row === undefined) return yield* sessionNotFound();
  const decoded = yield* decodeCeremony(row.payload, row.source);
  if (Option.isNone(decoded) || decoded.value.state._tag !== "Pending") {
    return yield* sessionNotFound();
  }
  return { row, pollId: decoded.value.pollId };
});

// Reads the clock after the decision's last lock, so time spent waiting on a lock counts against
// `expires_at`.
const liveNow = Effect.fn("cliAuth.liveNow")(function* (row: CeremonyRow) {
  const nowMs = yield* Clock.currentTimeMillis;
  if (toEpochMs(row.expires_at) <= nowMs) return yield* sessionNotFound();
  return DateTime.toDateUtc(DateTime.makeUnsafe(nowMs));
});

type DecidePayload = HttpApiEndpoint.Request<typeof Api.groups.cliAuth.endpoints.decide>["payload"];

const applyDecision = Effect.fn("cliAuth.applyDecision")(function* (params: {
  readonly sql: SqlClient.SqlClient;
  readonly workspaces: Workspaces["Service"];
  readonly config: HttpConfigShape;
  readonly caller: Caller;
  readonly channel: "web" | "mobile" | "api" | "mcp";
  readonly rowId: string;
  readonly payload: DecidePayload;
}) {
  const { sql, workspaces, config, caller, channel, rowId, payload } = params;
  const { row, pollId } = yield* lockPendingRow(sql, rowId);

  if (payload._tag === "Deny") {
    const now = yield* liveNow(row);
    yield* updateCeremonyState(sql, row, pollId, { _tag: "Denied" }, now);
    return { _tag: "Denied" as const };
  }

  const wsRows = yield* sql<{ id: string; name: string }>`
    select id, name from workspaces
    where id = ${payload.workspace} and closed_at is null
    for update
  `;
  const ws = wsRows[0];
  if (ws === undefined) return yield* sessionNotFound();
  const now = yield* liveNow(row);

  const member = yield* workspaces.enter(caller, payload.workspace, { scopes: "all", channel });
  if (!can(member, "apiKey.manage")) return yield* Forbidden.make({ action: "apiKey.manage" });
  const granted = expandAccess(payload.grant);
  yield* enforceRoleScopeCap(member.role, granted.scopes, "apiKey.manage");

  const keyName = Str.trim(payload.name);
  const issued = generateApiKey();
  yield* insertCliApiKey(sql, workspaces, {
    workspaceId: payload.workspace,
    userId: member.userId,
    name: keyName,
    granted,
    issued,
    now,
    expiresAt: DateTime.toDateUtc(DateTime.makeUnsafe(row.expires_at)),
    member,
  });

  const sealed = yield* sealPayload(config.visitorSecret, rowId, {
    apiKey: issued.token,
    workspaceId: payload.workspace,
    workspaceName: ws.name,
    keyId: issued.keyId,
    keyName,
    access: granted.access,
    scopes: granted.scopes,
  });
  yield* updateCeremonyState(sql, row, pollId, sealed, now);
  return {
    _tag: "Approved" as const,
    workspaceId: payload.workspace,
    workspaceName: ws.name,
    keyName,
    userId: member.userId,
    access: granted.access,
  };
});

const decideHandler = (
  sql: SqlClient.SqlClient,
  workspaces: Workspaces["Service"],
  analytics: Analytics["Service"],
  config: HttpConfigShape,
) =>
  HttpApiBuilder.handler(
    Api,
    "cliAuth",
    "decide",
    Effect.fnUntraced(function* ({ params, payload }) {
      const caller = yield* RequestCaller;
      const principal = yield* CurrentPrincipal;

      if (payload._tag === "Approve") {
        const trimmedName = Str.trim(payload.name);
        if (trimmedName.length === 0 || trimmedName.length > MAX_KEY_NAME_LENGTH) {
          return yield* Invalid.make({ issues: [{ path: ["name"], code: "request.malformed" }] });
        }
      }

      const result = yield* applyDecision({
        sql,
        workspaces,
        config,
        caller,
        channel: principal.channel,
        rowId: sessionRowId(params.token),
        payload,
      }).pipe(transactionWithRetry, Effect.provideService(SqlClient.SqlClient, sql), dbUnavailable);

      if (result._tag === "Denied") return result;
      yield* analytics.capture({
        event: "api_key_created",
        userId: result.userId,
        workspaceId: result.workspaceId,
        access: result.access,
      });
      return {
        _tag: "Approved" as const,
        workspaceId: result.workspaceId,
        workspaceName: result.workspaceName,
        keyName: result.keyName,
      };
    }),
  );

const whoamiHandler = (sql: SqlClient.SqlClient) =>
  HttpApiBuilder.handler(
    Api,
    "cliAuth",
    "whoami",
    Effect.fnUntraced(function* () {
      const principal = yield* CurrentPrincipal;
      if (principal.credential._tag !== "ApiKey") {
        return yield* Unauthorized.make({ reason: "credential_not_allowed" });
      }
      const cred = principal.credential;
      const rows = yield* dbUnavailable(
        sql<{ id: string; name: string }>`
          select id, name from workspaces
          where id = ${cred.workspaceId} and closed_at is null
          limit 1
        `,
      );
      const ws = rows[0];
      if (ws === undefined) {
        return yield* NotFound.make({ entity: "Workspace", id: cred.workspaceId });
      }
      return {
        workspaceId: cred.workspaceId,
        workspaceName: ws.name,
        keyId: ApiKeyId.make(cred.keyId),
        keyName: cred.keyName,
        scopes: [...cred.scopes],
      };
    }),
  );

const revokeHandler = (
  workspaces: Workspaces["Service"],
  credentials: Credentials["Service"],
  analytics: Analytics["Service"],
) =>
  HttpApiBuilder.handler(
    Api,
    "cliAuth",
    "revoke",
    Effect.fnUntraced(function* () {
      const principal = yield* CurrentPrincipal;
      const account = yield* RequestCaller;
      if (principal.credential._tag !== "ApiKey") {
        return yield* Unauthorized.make({ reason: "credential_not_allowed" });
      }
      const member = yield* enterWorkspace(
        workspaces,
        account,
        principal,
        principal.credential.workspaceId,
      );
      const { access } = yield* credentials.revokeCurrentApiKey(member);
      yield* analytics.capture({
        event: "api_key_revoked",
        userId: member.userId,
        workspaceId: member.workspaceId,
        access,
      });
    }),
  );

export const CliAuthGroupLive = HttpApiBuilder.group(
  Api,
  "cliAuth",
  Effect.fnUntraced(function* (handlers) {
    const sql = yield* SqlClient.SqlClient;
    const workspaces = yield* Workspaces;
    const credentials = yield* Credentials;
    const limiter = yield* RateLimiter;
    const config = yield* HttpConfig;
    const analytics = yield* Analytics;

    return handlers
      .handle("start", startHandler(sql, limiter, config))
      .handle("poll", pollHandler(sql, limiter, config))
      .handle("getSession", getSessionHandler(sql, workspaces))
      .handle("decide", decideHandler(sql, workspaces, analytics, config))
      .handle("whoami", whoamiHandler(sql))
      .handle("revoke", revokeHandler(workspaces, credentials, analytics));
  }),
);
