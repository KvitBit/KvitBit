import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Who a request key belongs to (core-ports.md C3). Workspace-scoped keys are unique per
 * Workspace and stored without a user, so deleting a user never frees them; account-level calls
 * without a Workspace use the user id.
 */
export type RequestScope =
  | { readonly workspaceId: string; readonly userId?: undefined }
  | { readonly workspaceId?: undefined; readonly userId: string };

/** A completed request: what a replay with the same key compares against and returns. */
export interface RequestLogEntry {
  readonly requestKey: string;
  /** Operation name, e.g. `Documents.issue`. */
  readonly method: string;
  readonly payloadHash: string;
  readonly result: unknown;
  /** ISO 8601 instant of the claim. */
  readonly createdAt: string;
}

/**
 * `Claimed`: this transaction owns the key until it ends and must `completeRequest` before
 * committing. `Existing`: an earlier, unexpired call completed it; compare its method and
 * payload hash and replay its result instead of doing the work.
 */
export type ClaimOutcome =
  | { readonly _tag: "Claimed" }
  | { readonly _tag: "Existing"; readonly entry: RequestLogEntry };

export interface ClaimOptions {
  /** ISO 8601 instant of this call; rows claimed `ttlHours` before it count as expired. */
  readonly now: string;
  /** Default 24 (core-ports.md C3). */
  readonly ttlHours?: number;
}

/**
 * A claim row has explicit `status = 'pending'` and `claim_txid = txid_current()` until
 * `completeRequest` sets `status = 'completed'` and clears `claim_txid`.
 */
type RequestLogStatus = "pending" | "completed";

interface LogRow {
  readonly status: RequestLogStatus;
  readonly method: string;
  readonly payload_hash: string;
  readonly result: unknown;
  readonly created_at: string;
  readonly expired: boolean;
  readonly mine: boolean;
}

const encodeResult = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const scopeWhere = (sql: SqlClient.SqlClient, scope: RequestScope, requestKey: string) =>
  scope.workspaceId !== undefined
    ? sql`workspace_id = ${scope.workspaceId} and request_key = ${requestKey}`
    : sql`workspace_id is null and user_id = ${scope.userId} and request_key = ${requestKey}`;

const toEntry = (requestKey: string, row: LogRow): RequestLogEntry => ({
  requestKey,
  method: row.method,
  payloadHash: row.payload_hash,
  result: row.result,
  createdAt: row.created_at,
});

const requireTransaction = Effect.fn("Sql.requireTransaction")(function* (
  operation: string,
  outermost: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  const transaction = yield* Effect.serviceOption(sql.transactionService);
  if (Option.isNone(transaction)) {
    return yield* Effect.die(new Error(`sql: ${operation} must run inside a transaction`));
  }
  // The service holds [connection, depth]; depth 0 is the outermost transaction.
  if (outermost && transaction.value[1] !== 0) {
    return yield* Effect.die(new Error(`sql: ${operation} must run in the outermost transaction`));
  }
});

/**
 * Claims a request key before the work it guards (core-ports.md C3, S2), so two calls with one
 * key never both run. The claim is a `status = 'pending'` row inside the caller's transaction:
 * a concurrent claim of the same key waits for that transaction, then sees the completed entry
 * (`Existing`) or, after a rollback, claims the key itself. An expired entry, or a pending row
 * committed without `completeRequest`, is taken over. Run it in the outermost transaction;
 * anywhere else, or claiming one key twice in a transaction, is a defect.
 */
export const claimRequest = Effect.fn("Sql.claimRequest")(function* (
  scope: RequestScope,
  requestKey: string,
  options: ClaimOptions,
) {
  yield* requireTransaction("claimRequest", true);
  const sql = yield* SqlClient.SqlClient;
  const ttlSeconds = (options.ttlHours ?? 24) * 3600;

  // A row deleted by housekeeping between the conflict and the read makes the insert succeed
  // on the next pass; two passes cover it, the third is a safety margin.
  for (let pass = 0; pass < 3; pass++) {
    const inserted = yield* insertClaim(sql, scope, requestKey, options.now);
    if (inserted.length > 0) return { _tag: "Claimed" } as const;

    const outcome = yield* resolveClaimConflict(sql, scope, requestKey, options.now, ttlSeconds);
    if (outcome !== undefined) return outcome;
  }
  return yield* Effect.die(new Error(`sql: could not claim request key ${requestKey}`));
});

const insertClaim = (
  sql: SqlClient.SqlClient,
  scope: RequestScope,
  requestKey: string,
  now: string,
) => {
  const userId = scope.workspaceId !== undefined ? null : scope.userId;
  const values = sql`(${scope.workspaceId ?? null}, ${userId}, ${requestKey},
      'pending', txid_current(), '', '', 'null'::jsonb, ${now}::timestamptz)`;
  const conflict =
    scope.workspaceId !== undefined
      ? sql`(workspace_id, request_key) where workspace_id is not null`
      : sql`(user_id, request_key) where workspace_id is null`;

  return sql`
        insert into request_log (workspace_id, user_id, request_key, status, claim_txid, method,
          payload_hash, result, created_at)
        values ${values}
        on conflict ${conflict} do nothing
        returning request_key`;
};

const resolveClaimConflict = Effect.fn("Sql.resolveClaimConflict")(function* (
  sql: SqlClient.SqlClient,
  scope: RequestScope,
  requestKey: string,
  now: string,
  ttlSeconds: number,
) {
  const userId = scope.workspaceId !== undefined ? null : scope.userId;
  const rows = yield* sql<LogRow>`
      select status, method, payload_hash, result, to_json(created_at) #>> '{}' as created_at,
        created_at <= ${now}::timestamptz - make_interval(secs => ${ttlSeconds}) as expired,
        claim_txid is not distinct from txid_current() as mine
      from request_log where ${scopeWhere(sql, scope, requestKey)}
      for update`;
  const row = rows[0];
  if (row === undefined) return;
  if (row.status === "pending" && row.mine) {
    return yield* Effect.die(
      new Error(`sql: request key ${requestKey} is already claimed by this transaction`),
    );
  }
  if (row.status === "completed" && !row.expired) {
    return { _tag: "Existing", entry: toEntry(requestKey, row) } as const;
  }
  yield* sql`
      update request_log
      set status = 'pending', claim_txid = txid_current(), method = '', payload_hash = '',
        result = 'null'::jsonb, user_id = ${userId}, created_at = ${now}::timestamptz
      where ${scopeWhere(sql, scope, requestKey)}`;
  return { _tag: "Claimed" } as const;
});

export interface RequestCompletion {
  readonly requestKey: string;
  readonly method: string;
  readonly payloadHash: string;
  /** JSON-serializable result returned to replays; `undefined` is a defect, use `null`. */
  readonly result: unknown;
}

/**
 * Stores the outcome under a key this transaction claimed, just before commit. Completing a key
 * this transaction did not claim, including an abandoned claim of another, is a defect.
 */
export const completeRequest = Effect.fn("Sql.completeRequest")(function* (
  scope: RequestScope,
  completion: RequestCompletion,
) {
  yield* requireTransaction("completeRequest", false);
  const sql = yield* SqlClient.SqlClient;
  const { requestKey, method, payloadHash } = completion;
  if (method === "" || completion.result === undefined) {
    return yield* Effect.die(
      new Error(`sql: request ${requestKey} needs a method and a defined result`),
    );
  }
  const result = yield* encodeResult(completion.result).pipe(Effect.orDie);
  const updated = yield* sql`
      update request_log
      set status = 'completed', claim_txid = null, method = ${method}, payload_hash = ${payloadHash},
        result = ${result}::jsonb
      where ${scopeWhere(sql, scope, requestKey)} and status = 'pending'
        and claim_txid = txid_current()
      returning request_key`;
  if (updated.length === 0) {
    return yield* Effect.die(
      new Error(`sql: request key ${requestKey} is not claimed by this transaction`),
    );
  }
});

/**
 * The completed entry for a key, if any, without locking or claiming it. When `options` is given,
 * entries older than `ttlHours` (default 24) count as expired and return `None`.
 */
export const lookupRequest = Effect.fn("Sql.lookupRequest")(function* (
  scope: RequestScope,
  requestKey: string,
  options?: ClaimOptions,
) {
  const sql = yield* SqlClient.SqlClient;
  const ttlSeconds = (options?.ttlHours ?? 24) * 3600;
  const expiryClause =
    options === undefined
      ? sql``
      : sql` and created_at > ${options.now}::timestamptz - make_interval(secs => ${ttlSeconds})`;
  const rows = yield* sql<LogRow>`
      select status, method, payload_hash, result, to_json(created_at) #>> '{}' as created_at,
        false as expired, false as mine
      from request_log
      where ${scopeWhere(sql, scope, requestKey)} and status = 'completed'${expiryClause}`;
  const row = rows[0];
  return row === undefined ? Option.none() : Option.some(toEntry(requestKey, row));
});
