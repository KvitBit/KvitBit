/**
 * CLI secret-URL sign-in persistence and state machine (`auth.verification` + `auth.apikey`),
 * plus API-key workspace lookup for `whoami`.
 *
 * Guarded by `verify-cli-auth` (`CliAuthSession.tla` and `cliAuthSession.replay.test.ts`):
 * - `purgeExpiredSessions`: expired `cli-auth:*` rows, then disabled keys past `expires_at` (`skip locked`);
 * - `consumePollRow`: lock row (`for update`), read clock after lock, enable key (`where enabled = false`);
 * - `lockPendingRow`, `liveNow`, `applyDecision`, `insertCliApiKey`: lock row + workspace, check clock
 *   after the last lock, mint inert disabled key expiring with the session.
 */

import { generateApiKey } from "@kvitbit/adapters/auth";
import { importAesGcmKey, openAesGcm, sealAesGcm } from "@kvitbit/adapters/crypto";
import { transactionWithRetry } from "@kvitbit/adapters/sql";
import {
  AccessMode,
  type Api,
  ApiKeyId,
  expandAccess,
  type Principal,
  Unauthorized,
} from "@kvitbit/api-contract";
import { can } from "@kvitbit/core";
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
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpConfig, type HttpConfigShape } from "../http/config";
import {
  dbUnavailable,
  enforceRoleScopeCap,
  roleGrantableScopes,
} from "../http/groups/credentials/helpers";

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
  return yield* importAesGcmKey(keyBytes).pipe(
    Effect.mapError(() => Unavailable.make({ dependency: "database" })),
  );
});

const sealPayload = Effect.fn("cliAuth.sealPayload")(function* (
  secret: Redacted.Redacted<string>,
  rowId: string,
  payload: ApprovedPayload,
) {
  const plaintext = yield* Schema.encodeEffect(ApprovedPayloadJson)(payload).pipe(Effect.orDie);
  const key = yield* deriveAesKey(secret);
  const { iv, ciphertext } = yield* sealAesGcm({
    key,
    plaintext: textEncoder.encode(plaintext),
    aad: textEncoder.encode(rowId),
  }).pipe(Effect.mapError(() => Unavailable.make({ dependency: "database" })));
  return {
    _tag: "Approved" as const,
    iv: Buffer.from(iv).toString("base64url"),
    ciphertext: Buffer.from(ciphertext).toString("base64url"),
  };
});

const unsealPayload = Effect.fn("cliAuth.unsealPayload")(function* (
  secret: Redacted.Redacted<string>,
  rowId: string,
  sealed: Extract<StoredSession, { readonly _tag: "Approved" }>,
) {
  const key = yield* deriveAesKey(secret);
  const decrypted = yield* openAesGcm({
    key,
    iv: fromBase64Url(sealed.iv),
    ciphertext: fromBase64Url(sealed.ciphertext),
    aad: textEncoder.encode(rowId),
  }).pipe(Effect.mapError(() => Unavailable.make({ dependency: "database" })));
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

interface VerificationRow {
  readonly id: string;
  readonly value: string;
  readonly expires_at: Date | string;
}

const decodeStoredSession = (raw: string) =>
  Schema.decodeEffect(StoredSessionJson)(raw).pipe(Effect.option);

const sessionNotFound = () => NotFound.make({ entity: "Workspace", id: SESSION_NOT_FOUND_ID });

// Best-effort and bounded: every read re-checks `expires_at`, so a skipped purge only delays cleanup
// of abandoned Pending/Denied/Approved rows and of approved keys nobody polled (still disabled).
// Better Auth's own cleanup may delete an expired row first, so keys are reclaimed by their own
// `expires_at`, not through the row. SKIP LOCKED leaves rows a concurrent poll or purge holds.
const purgeExpiredSessions = (sql: SqlClient.SqlClient, now: Date) =>
  Effect.all(
    [
      sql`
        delete from auth.verification
        where id in (
          select id from auth.verification
          where id like 'cli-auth:%' and expires_at <= ${now}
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

const consumePollRow = Effect.fn("cliAuth.consumePollRow")(function* (
  sql: SqlClient.SqlClient,
  config: HttpConfigShape,
  ident: string,
) {
  const rows = yield* sql<VerificationRow>`
    select id, value, expires_at
    from auth.verification
    where identifier = ${ident}
    limit 1
    for update
  `;
  const row = rows[0];
  if (row === undefined) return { _tag: "Expired" as const };
  // Read after the lock, so a poll that waited on it never delivers past `expires_at`.
  const nowMs = yield* Clock.currentTimeMillis;
  const decoded = yield* decodeStoredSession(row.value);
  if (toEpochMs(row.expires_at) <= nowMs || Option.isNone(decoded)) {
    yield* sql`delete from auth.verification where id = ${row.id}`;
    return { _tag: "Expired" as const };
  }
  const state = decoded.value;
  if (state._tag === "Pending") return { _tag: "Pending" as const };
  yield* sql`delete from auth.verification where id = ${row.id}`;
  if (state._tag === "Denied") return { _tag: "Denied" as const };
  const approved = yield* unsealPayload(config.visitorSecret, row.id, state);
  // The key stays disabled until this delivery; none left means it was revoked meanwhile.
  const now = DateTime.toDateUtc(DateTime.makeUnsafe(nowMs));
  const enabled = yield* sql`
    update auth.apikey set enabled = true, expires_at = ${null}, updated_at = ${now}
    where id = ${approved.keyId} and enabled = false
    returning id
  `;
  if (enabled.length === 0) return { _tag: "Expired" as const };
  return { _tag: "Approved" as const, ...approved };
});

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
    insert into auth.apikey (
      id, config_id, name, start, prefix, key, reference_id,
      enabled, rate_limit_enabled, request_count, expires_at,
      created_at, updated_at, workspace_id, created_by, access, scopes
    ) values (
      ${issued.keyId}, 'default', ${name}, ${issued.start}, ${issued.prefix}, ${issued.hash},
      ${userId}, false, true, 0, ${expiresAt},
      ${now}, ${now}, ${workspaceId}, ${userId}, ${granted.access}, ${[...granted.scopes]}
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
  const rows = yield* sql<VerificationRow>`
    select id, value, expires_at
    from auth.verification
    where id = ${rowId}
    limit 1
    for update
  `;
  const row = rows[0];
  if (row === undefined) return yield* sessionNotFound();
  const decoded = yield* decodeStoredSession(row.value);
  if (Option.isNone(decoded) || decoded.value._tag !== "Pending") return yield* sessionNotFound();
  return row;
});

// Reads the clock after the decision's last lock, so time spent waiting on a lock counts against
// `expires_at`.
const liveNow = Effect.fn("cliAuth.liveNow")(function* (row: VerificationRow) {
  const nowMs = yield* Clock.currentTimeMillis;
  if (toEpochMs(row.expires_at) <= nowMs) return yield* sessionNotFound();
  return DateTime.toDateUtc(DateTime.makeUnsafe(nowMs));
});

export type CliAuthDecidePayload = HttpApiEndpoint.Request<
  typeof Api.groups.cliAuth.endpoints.decide
>["payload"];

const applyDecision = Effect.fn("cliAuth.applyDecision")(function* (params: {
  readonly sql: SqlClient.SqlClient;
  readonly workspaces: Workspaces["Service"];
  readonly config: HttpConfigShape;
  readonly caller: Caller;
  readonly channel: "web" | "mobile" | "api" | "mcp";
  readonly rowId: string;
  readonly payload: CliAuthDecidePayload;
}) {
  const { sql, workspaces, config, caller, channel, rowId, payload } = params;
  const row = yield* lockPendingRow(sql, rowId);

  if (payload._tag === "Deny") {
    const now = yield* liveNow(row);
    const deniedJson = yield* Schema.encodeEffect(StoredSessionJson)({ _tag: "Denied" }).pipe(
      Effect.orDie,
    );
    yield* sql`
      update auth.verification set value = ${deniedJson}, updated_at = ${now} where id = ${rowId}
    `;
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
  const approvedJson = yield* Schema.encodeEffect(StoredSessionJson)(sealed).pipe(Effect.orDie);
  yield* sql`
    update auth.verification set value = ${approvedJson}, updated_at = ${now} where id = ${rowId}
  `;
  return {
    _tag: "Approved" as const,
    workspaceId: payload.workspace,
    workspaceName: ws.name,
    keyName,
    userId: member.userId,
    access: granted.access,
  };
});

const makeStart = (sql: SqlClient.SqlClient, config: HttpConfigShape) =>
  Effect.fn("CliAuthService.start")(function* (deviceNameInput: string | undefined) {
    const deviceName = sanitizeDeviceName(deviceNameInput);
    const urlToken = randomToken();
    const pollToken = randomToken();
    const nowMs = yield* Clock.currentTimeMillis;
    const now = DateTime.toDateUtc(DateTime.makeUnsafe(nowMs));
    const expiresAt = DateTime.toDateUtc(DateTime.makeUnsafe(nowMs + CLI_AUTH_TTL_MS));
    const stored = yield* Schema.encodeEffect(StoredSessionJson)({
      _tag: "Pending",
      deviceName,
    }).pipe(Effect.orDie);

    yield* purgeExpiredSessions(sql, now);
    yield* dbUnavailable(
      sql`
        insert into auth.verification (id, identifier, value, expires_at, created_at, updated_at)
        values (${sessionRowId(urlToken)}, ${pollIdentifier(pollToken)}, ${stored}, ${expiresAt}, ${now}, ${now})
      `,
    );

    const query = new URLSearchParams({ token: urlToken });
    return {
      authorizeUrl: `${config.appOrigin}/cli/authorize?${query}`,
      pollToken,
      expiresAt: expiresAt.toISOString(),
      pollIntervalMs: CLI_AUTH_POLL_INTERVAL_MS,
    };
  });

const makePoll = (sql: SqlClient.SqlClient, config: HttpConfigShape) =>
  Effect.fn("CliAuthService.poll")((pollToken: string) =>
    consumePollRow(sql, config, pollIdentifier(pollToken)).pipe(
      transactionWithRetry,
      Effect.provideService(SqlClient.SqlClient, sql),
      dbUnavailable,
    ),
  );

const makeGetSession = (sql: SqlClient.SqlClient, workspaces: Workspaces["Service"]) =>
  Effect.fn("CliAuthService.getSession")(function* (caller: Caller, token: string) {
    const nowMs = yield* Clock.currentTimeMillis;
    const notFound = sessionNotFound();
    const rows = yield* dbUnavailable(
      sql<VerificationRow>`
        select id, value, expires_at
        from auth.verification
        where id = ${sessionRowId(token)}
        limit 1
      `,
    );
    const row = rows[0];
    if (row === undefined || toEpochMs(row.expires_at) <= nowMs) return yield* notFound;
    const decoded = yield* decodeStoredSession(row.value);
    if (Option.isNone(decoded) || decoded.value._tag !== "Pending") return yield* notFound;

    const mine = yield* workspaces.listMine(caller);
    const eligible = Arr.map(
      Arr.filter(mine, (ws) => isManagerRole(ws.role)),
      (ws) => ({
        id: ws.id,
        name: ws.name,
        role: ws.role,
        grantableScopes: [...roleGrantableScopes(ws.role)],
      }),
    );

    return {
      deviceName: decoded.value.deviceName,
      defaultKeyName: defaultKeyName(decoded.value.deviceName),
      expiresAt: DateTime.formatIso(DateTime.makeUnsafe(row.expires_at)),
      workspaces: eligible,
    };
  });

const makeDecide = (
  sql: SqlClient.SqlClient,
  workspaces: Workspaces["Service"],
  config: HttpConfigShape,
) =>
  Effect.fn("CliAuthService.decide")(function* (
    caller: Caller,
    channel: Principal["channel"],
    token: string,
    payload: CliAuthDecidePayload,
  ) {
    if (payload._tag === "Approve") {
      const trimmedName = Str.trim(payload.name);
      if (trimmedName.length === 0 || trimmedName.length > MAX_KEY_NAME_LENGTH) {
        return yield* Invalid.make({ issues: [{ path: ["name"], code: "request.malformed" }] });
      }
    }

    return yield* applyDecision({
      sql,
      workspaces,
      config,
      caller,
      channel,
      rowId: sessionRowId(token),
      payload,
    }).pipe(transactionWithRetry, Effect.provideService(SqlClient.SqlClient, sql), dbUnavailable);
  });

const makeWhoami = (sql: SqlClient.SqlClient) =>
  Effect.fn("CliAuthService.whoami")(function* (principal: Principal) {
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
  });

export interface CliAuthServiceShape {
  readonly start: ReturnType<typeof makeStart>;
  readonly poll: ReturnType<typeof makePoll>;
  readonly getSession: ReturnType<typeof makeGetSession>;
  readonly decide: ReturnType<typeof makeDecide>;
  readonly whoami: ReturnType<typeof makeWhoami>;
}

export class CliAuthService extends Context.Service<CliAuthService, CliAuthServiceShape>()(
  "@kvitbit/server/auth/cliAuthService",
) {}

export const CliAuthServiceLive: Layer.Layer<
  CliAuthService,
  never,
  SqlClient.SqlClient | Workspaces | HttpConfig
> = Layer.effect(
  CliAuthService,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const workspaces = yield* Workspaces;
    const config = yield* HttpConfig;
    return CliAuthService.of({
      start: makeStart(sql, config),
      poll: makePoll(sql, config),
      getSession: makeGetSession(sql, workspaces),
      decide: makeDecide(sql, workspaces, config),
      whoami: makeWhoami(sql),
    });
  }),
);
