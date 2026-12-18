import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateId } from "@kvitbit/adapters/auth";
import {
  claimRequest,
  completeRequest,
  lockCounter,
  peekCounter,
  setCounter,
  transactionWithRetry,
  tryReserveNumber,
} from "@kvitbit/adapters/sql";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { type MigratedPglite, migratedPglite, seedWorkspace } from "./pglite";

let db: MigratedPglite;

beforeAll(async () => {
  db = await migratedPglite();
}, 60_000);

afterAll(async () => {
  await db.close();
});

const failure = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.orElseSucceed(() => "succeeded" as const),
  );

const transaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(effect);
  });

const counterOf = (seriesId: string, period: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ next_counter: number }>`
      select next_counter from numbering_counters where series_id = ${seriesId} and period = ${period}`;
    return rows[0]?.next_counter;
  });

describe("counters and reservations", () => {
  test("lockCounter upserts at 1, setCounter grows it, peekCounter reads without creating", async () => {
    const [unused, locked, grown, same, created] = await db.run(
      Effect.gen(function* () {
        const { workspaceId, seriesId } = yield* seedWorkspace;
        const key = { workspaceId, seriesId, period: "2026-05" };
        const unusedResult = yield* peekCounter(key);
        const createdResult = yield* counterOf(seriesId, "2026-05");
        const lockedResult = yield* transaction(lockCounter(key));
        yield* setCounter(key, 7);
        const grownResult = yield* peekCounter(key);
        yield* setCounter(key, 7);
        const sameResult = yield* peekCounter(key);
        return [unusedResult, lockedResult, grownResult, sameResult, createdResult] as const;
      }),
    );
    expect([unused, locked, grown, same]).toEqual([1, 1, 7, 7]);
    expect(created).toBeUndefined();
  });

  test("setCounter refuses to lower a counter or set a missing one", async () => {
    const lower = db.run(
      Effect.gen(function* () {
        const { workspaceId, seriesId } = yield* seedWorkspace;
        const key = { workspaceId, seriesId, period: "2026" };
        yield* transaction(lockCounter(key).pipe(Effect.andThen(setCounter(key, 7))));
        yield* setCounter(key, 3);
      }),
    );
    await expect(lower).rejects.toThrow("is missing or above 3");
    const missing = db.run(
      Effect.gen(function* () {
        const { workspaceId, seriesId } = yield* seedWorkspace;
        yield* setCounter({ workspaceId, seriesId, period: "2030" }, 2);
      }),
    );
    await expect(missing).rejects.toThrow("is missing or above 2");
  });

  test("lockCounter on another Workspace's series is RowNotFound, with or without its counter", async () => {
    const [before, after] = await db.run(
      Effect.gen(function* () {
        const a = yield* seedWorkspace;
        const b = yield* seedWorkspace;
        const foreign = { workspaceId: b.workspaceId, seriesId: a.seriesId, period: "2026" };
        const beforeResult = yield* failure(lockCounter(foreign));
        yield* lockCounter({ ...foreign, workspaceId: a.workspaceId });
        const storedRow = yield* failure(lockCounter(foreign));
        return [beforeResult, storedRow] as const;
      }),
    );
    expect(before).toMatchObject({ _tag: "RowNotFound", table: "numbering_series" });
    expect(after).toMatchObject({ _tag: "RowNotFound", table: "numbering_series" });
  });

  test("tryReserveNumber reports a taken number without aborting the transaction", async () => {
    const [first, second, afterwards, otherKind, otherWorkspace] = await db.run(
      Effect.gen(function* () {
        const a = yield* seedWorkspace;
        const b = yield* seedWorkspace;
        const reservation = { workspaceId: a.workspaceId, kind: "invoice" as const, number: "X-1" };
        return yield* transaction(
          Effect.gen(function* () {
            const firstWriter = yield* tryReserveNumber(reservation);
            const secondWriter = yield* tryReserveNumber(reservation);
            const afterwardsResult = yield* tryReserveNumber({ ...reservation, number: "X-2" });
            const otherKindResult = yield* tryReserveNumber({ ...reservation, kind: "proforma" });
            const otherWorkspaceResult = yield* tryReserveNumber({
              ...reservation,
              workspaceId: b.workspaceId,
            });
            return [
              firstWriter,
              secondWriter,
              afterwardsResult,
              otherKindResult,
              otherWorkspaceResult,
            ] as const;
          }),
        );
      }),
    );
    expect([first, second, afterwards, otherKind, otherWorkspace]).toEqual([
      true,
      false,
      true,
      true,
      true,
    ]);
  });
});

describe("request log", () => {
  const key = "key-1";
  const done = { requestKey: key, method: "Documents.issue", payloadHash: "h1" };
  const now = "2026-11-23T10:00:00.000Z";

  test("claims an unused key; after completion a second claim sees the entry", async () => {
    const [claimed, again] = await db.run(
      Effect.gen(function* () {
        const { workspaceId } = yield* seedWorkspace;
        const scope = { workspaceId };
        const claim = yield* transaction(
          claimRequest(scope, key, { now }).pipe(
            Effect.tap(() => completeRequest(scope, { ...done, result: { id: "doc-1" } })),
          ),
        );
        const replay = yield* transaction(claimRequest(scope, key, { now }));
        return [claim, replay] as const;
      }),
    );
    expect(claimed).toEqual({ _tag: "Claimed" });
    expect(again).toMatchObject({
      _tag: "Existing",
      entry: { method: "Documents.issue", payloadHash: "h1", result: { id: "doc-1" } },
    });
  });

  test("a rolled back claim leaves the key free", async () => {
    const reclaimed = await db.run(
      Effect.gen(function* () {
        const { workspaceId } = yield* seedWorkspace;
        const scope = { workspaceId };
        yield* claimRequest(scope, key, { now }).pipe(
          Effect.tap(() => completeRequest(scope, { ...done, result: "x" })),
          Effect.andThen(Effect.fail("work failed" as const)),
          transaction,
          failure,
        );
        return yield* transaction(claimRequest(scope, key, { now }));
      }),
    );
    expect(reclaimed._tag).toBe("Claimed");
  });

  test("an expired entry or a committed placeholder is taken over", async () => {
    const [expired, pending] = await db.run(
      Effect.gen(function* () {
        const ws1 = yield* seedWorkspace;
        const ws2 = yield* seedWorkspace;
        const old = { workspaceId: ws1.workspaceId };
        yield* transaction(
          claimRequest(old, key, { now: "2026-11-22T09:00:00Z" }).pipe(
            Effect.tap(() => completeRequest(old, { ...done, result: 1 })),
          ),
        );
        const expiredResult = yield* transaction(claimRequest(old, key, { now }));
        const abandoned = { workspaceId: ws2.workspaceId };
        yield* transaction(claimRequest(abandoned, key, { now }));
        const pendingResult = yield* transaction(claimRequest(abandoned, key, { now }));
        return [expiredResult, pendingResult] as const;
      }),
    );
    expect(expired._tag).toBe("Claimed");
    expect(pending._tag).toBe("Claimed");
  });

  test("an entry inside the TTL is not taken over", async () => {
    const outcome = await db.run(
      Effect.gen(function* () {
        const { workspaceId } = yield* seedWorkspace;
        const scope = { workspaceId };
        yield* transaction(
          claimRequest(scope, key, { now: "2026-11-22T11:00:00Z" }).pipe(
            Effect.tap(() => completeRequest(scope, { ...done, result: 1 })),
          ),
        );
        return yield* transaction(claimRequest(scope, key, { now }));
      }),
    );
    expect(outcome._tag).toBe("Existing");
  });

  test("keys are scoped per Workspace and per user", async () => {
    const outcomes = await db.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const ws1 = yield* seedWorkspace;
        const ws2 = yield* seedWorkspace;
        const userId = `user-${generateId()}`;
        yield* sql`insert into auth.user (id, name, email, email_verified)
          values (${userId}, 'U', ${`${userId}@example.test`}, true)`;
        const claimDone = (scope: { workspaceId: string } | { userId: string }) =>
          transaction(
            claimRequest(scope, key, { now }).pipe(
              Effect.tap(() => completeRequest(scope, { ...done, result: 1 })),
            ),
          );
        return [
          yield* claimDone({ workspaceId: ws1.workspaceId }),
          yield* claimDone({ workspaceId: ws2.workspaceId }),
          yield* claimDone({ userId }),
          yield* transaction(claimRequest({ userId }, key, { now })),
        ];
      }),
    );
    expect(Arr.map(outcomes, (outcome) => outcome._tag)).toEqual([
      "Claimed",
      "Claimed",
      "Claimed",
      "Existing",
    ]);
  });

  test("a claim belongs to its outermost transaction", async () => {
    const twice = db.run(
      Effect.gen(function* () {
        const { workspaceId } = yield* seedWorkspace;
        return yield* transaction(
          claimRequest({ workspaceId }, key, { now }).pipe(
            Effect.andThen(claimRequest({ workspaceId }, key, { now })),
          ),
        );
      }),
    );
    await expect(twice).rejects.toThrow("already claimed by this transaction");
    const nested = db.run(
      Effect.gen(function* () {
        const { workspaceId } = yield* seedWorkspace;
        return yield* claimRequest({ workspaceId }, key, { now }).pipe(transaction, transaction);
      }),
    );
    await expect(nested).rejects.toThrow("outermost transaction");
    const abandoned = db.run(
      Effect.gen(function* () {
        const { workspaceId } = yield* seedWorkspace;
        yield* transaction(claimRequest({ workspaceId }, key, { now }));
        return yield* transaction(completeRequest({ workspaceId }, { ...done, result: 1 }));
      }),
    );
    await expect(abandoned).rejects.toThrow("not claimed by this transaction");
  });

  test("taking over a Workspace row drops a stale user, so deleting that user keeps the entry", async () => {
    const replay = await db.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { workspaceId } = yield* seedWorkspace;
        const userId = `user-${generateId()}`;
        yield* sql`insert into auth.user (id, name, email, email_verified)
          values (${userId}, 'U', ${`${userId}@example.test`}, true)`;
        yield* sql`insert into request_log
            (workspace_id, user_id, request_key, method, payload_hash, result, created_at)
          values (${workspaceId}, ${userId}, ${key}, 'Old.op', 'old', '1'::jsonb,
            '2026-11-20T00:00:00Z')`;
        const scope = { workspaceId };
        yield* transaction(
          claimRequest(scope, key, { now }).pipe(
            Effect.tap(() => completeRequest(scope, { ...done, result: { id: "new" } })),
          ),
        );
        yield* sql`delete from auth.user where id = ${userId}`;
        return yield* transaction(claimRequest(scope, key, { now: "2026-11-23T11:00:00Z" }));
      }),
    );
    expect(replay).toMatchObject({ _tag: "Existing", entry: { result: { id: "new" } } });
  });

  test("a Workspace claim stores no user", async () => {
    const users = await db.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const { workspaceId } = yield* seedWorkspace;
        yield* transaction(
          claimRequest({ workspaceId }, key, { now }).pipe(
            Effect.tap(() => completeRequest({ workspaceId }, { ...done, result: 1 })),
          ),
        );
        return yield* sql<{ user_id: string | null }>`
          select user_id from request_log where workspace_id = ${workspaceId}`;
      }),
    );
    expect(users).toEqual([{ user_id: null }]);
  });

  test("claim and complete outside a transaction, or completing an unclaimed key, are defects", async () => {
    const scope = { workspaceId: generateId() };
    await expect(db.run(claimRequest(scope, key, { now }))).rejects.toThrow(
      "must run inside a transaction",
    );
    await expect(
      db.run(transaction(completeRequest(scope, { ...done, result: 1 }))),
    ).rejects.toThrow("is not claimed");
    const undefinedResult = db.run(
      Effect.gen(function* () {
        const { workspaceId } = yield* seedWorkspace;
        return yield* transaction(
          claimRequest({ workspaceId }, key, { now }).pipe(
            Effect.andThen(completeRequest({ workspaceId }, { ...done, result: undefined })),
          ),
        );
      }),
    );
    await expect(undefinedResult).rejects.toThrow("defined result");
  });
});

/** Fails the current statement with SQLSTATE `code`, as Postgres does on a lock conflict. */
const raise = (code: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.unsafe(`do $$ begin raise exception 'simulated' using errcode = '${code}'; end $$`);
  });

describe("transactionWithRetry", () => {
  test("commits a successful transaction", async () => {
    const count = await db.run(
      Effect.gen(function* () {
        const { workspaceId, seriesId } = yield* seedWorkspace;
        const key = { workspaceId, seriesId, period: "2026" };
        return yield* transactionWithRetry(
          lockCounter(key).pipe(
            Effect.tap((next) => setCounter(key, next + 1)),
            Effect.andThen(peekCounter(key)),
          ),
        );
      }),
    );
    expect(count).toBe(2);
  });

  test.each(["40P01", "40001"])("reruns the transaction after SQL error %s", async (code) => {
    let attempts = 0;
    const result = await db.run(
      transactionWithRetry(
        Effect.suspend(() => {
          attempts += 1;
          return attempts < 3 ? raise(code).pipe(Effect.as("raised")) : Effect.succeed("done");
        }),
      ),
    );
    expect(result).toBe("done");
    expect(attempts).toBe(3);
  });

  test("gives up after the retry budget with the SqlError", async () => {
    let attempts = 0;
    const error = await db.run(
      failure(
        transactionWithRetry(
          Effect.suspend(() => {
            attempts += 1;
            return raise("40001");
          }),
          { retries: 2 },
        ),
      ),
    );
    expect(error).toMatchObject({ _tag: "SqlError", reason: { _tag: "SerializationError" } });
    expect(attempts).toBe(3);
  });

  test("does not retry domain failures or other SQL errors", async () => {
    let attempts = 0;
    const errors = await db.run(
      Effect.all(
        [
          Effect.suspend(() => {
            attempts += 1;
            return Effect.fail("nope" as const);
          }).pipe(transactionWithRetry, failure),
          Effect.suspend(() => {
            attempts += 1;
            return raise("23505");
          }).pipe(transactionWithRetry, failure),
        ],
        { concurrency: 1 },
      ),
    );
    expect(errors[0]).toBe("nope");
    expect(errors[1]).toMatchObject({ _tag: "SqlError" });
    expect(attempts).toBe(2);
  });

  test("runs READ COMMITTED even when the session default is stricter", async () => {
    const level = await db.run(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`set default_transaction_isolation = 'repeatable read'`;
        const rows = yield* transactionWithRetry(
          sql<{ transaction_isolation: string }>`show transaction_isolation`,
        ).pipe(Effect.ensuring(sql`reset default_transaction_isolation`.pipe(Effect.orDie)));
        return rows[0]?.transaction_isolation;
      }),
    );
    expect(level).toBe("read committed");
  });

  test("inside another transaction it is a defect", async () => {
    await expect(db.run(Effect.void.pipe(transactionWithRetry, transaction))).rejects.toThrow(
      "outermost transaction",
    );
  });
});
