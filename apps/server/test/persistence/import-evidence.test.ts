import { expect, test } from "bun:test";
import { Conflict, type MemberCaller, Unavailable, UserId } from "@kvitbit/domain/contract";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { ImportWrite, witnessCommit } from "../../src/imports/commit";
import { coordinate } from "../../src/imports/coordinator";
import { admit, journal, lookup, prepare } from "../../src/imports/journal";
import { runStore, seedWorkspace } from "./support";

const fixture = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const { workspaceId } = yield* seedWorkspace;
  const caller: MemberCaller = {
    _tag: "Member",
    role: "owner",
    scopes: "all",
    workspaceId,
    userId: UserId.make(SecureRandom.uuidV7Unsafe()),
    locale: "cs",
    channel: "web",
    client: null,
  };
  const source = {
    provider: "other" as const,
    files: [{ name: "private", content: "sensitive sentinel" }],
  };
  const { handle } = yield* prepare(sql, caller, source, ["document.issue"]);
  return { sql, caller, input: { ...source, handle } };
});
const started = {
  kind: "document",
  ordinal: 1,
  disposition: "in_progress",
  operation: "document.issue",
  effect: "started",
  key: "private-key",
} as const;
test(
  "a crash after the transaction preserves proof and fences late writes",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(sql, caller, input, ["document.issue"]);
        const log = journal({ sql, caller, id });
        yield* log.observe(started);
        const commit = sql
          .withTransaction(witnessCommit(sql, caller.workspaceId))
          .pipe(Effect.provideService(ImportWrite, log.write));
        yield* commit;
        const running = yield* lookup(sql, caller, input.handle);
        expect(running).toMatchObject({
          committed: 1,
          unknown: 0,
          state: "running",
        });
        const concurrent = yield* Effect.flip(admit(sql, caller, input, []));
        expect(concurrent).toMatchObject({
          _tag: "Conflict",
        });
        yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${id}`;
        const expired = yield* lookup(sql, caller, input.handle);
        expect(expired).toMatchObject({
          state: "unresolved",
          action: "reconcile",
          committed: 1,
          unknown: 0,
        });
        const fenced = yield* Effect.flip(commit);
        expect(fenced).toMatchObject({ _tag: "StoreUnavailable" });
        const stale = yield* Effect.flip(log.finish());
        expect(stale).toMatchObject({ _tag: "Conflict" });
        const fresh = yield* prepare(sql, caller, input, []);
        const blocked = yield* Effect.flip(admit(sql, caller, { ...input, ...fresh }, []));
        expect(blocked).toMatchObject({
          _tag: "Conflict",
        });
      }),
    ),
  30000,
);
test(
  "fatal edit after issuance leaves the invoice stopped and preserves conflict evidence",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const error = yield* Effect.flip(
          coordinate(sql, caller, input, ["document.issue"], (observe) =>
            Effect.gen(function* () {
              yield* observe(started);
              yield* observe({ ...started, effect: "committed" });
              yield* observe({ ...started, operation: "document.edit", key: "edit-key" });
              yield* observe({ ...started, operation: "document.edit", effect: "rejected" });
              return yield* Conflict.make({ reason: "duplicate" });
            }),
          ),
        );
        expect(error._tag).toBe("Conflict");
        const status = yield* lookup(sql, caller, input.handle);
        expect(status).toMatchObject({
          selected: 1,
          state: "stopped",
          stopped: 1,
          skipped: 0,
          committed: 1,
          unknown: 0,
          lastConfirmed: "document.issue",
          operation: "document.edit",
          reason: "duplicate",
        });
        expect(JSON.stringify(status)).not.toContain("private");
        yield* sql`create role responder_a`;
        yield* sql`create role responder_b`;
        yield* sql`grant execute on function public.import_diagnostics(uuid) to responder_a, responder_b`;
        yield* sql`set role responder_a`;
        const privileges =
          yield* sql`select has_table_privilege('import_events','select') as history,
          has_table_privilege('import_attempts','select') as attempts, has_table_privilege('import_effects','select') as claims`;
        expect(privileges).toEqual([{ history: false, attempts: false, claims: false }]);
        const [operator] =
          yield* sql`select public.import_diagnostics(${status.reference}) as evidence`;
        yield* sql`reset role`;
        yield* sql`set role responder_b`;
        const [second] =
          yield* sql`select public.import_diagnostics(${status.reference}) as evidence`;
        yield* sql`reset role`;
        expect(second).toEqual(operator);
        expect(operator).toMatchObject({
          evidence: {
            state: "stopped",
            reason: "duplicate",
            attemptId: status.attemptId,
            steps: [
              { operation: "document.issue", effect: "started" },
              { operation: "document.issue", effect: "committed" },
              { operation: "document.edit", effect: "started" },
              { operation: "document.edit", effect: "rejected" },
            ],
          },
        });
        expect(JSON.stringify(operator)).not.toContain("private");
        expect(JSON.stringify(operator)).not.toContain("edit-key");
        const revoked = yield* Effect.flip(lookup(sql, { ...caller, scopes: [] }, input.handle));
        expect(revoked).toMatchObject({ _tag: "Forbidden" });
        yield* sql`update import_attempts set updated_at=now()-interval '31 days'`;
        const unavailable =
          yield* sql`select public.import_diagnostics(${status.reference}) as evidence`;
        expect(unavailable).toEqual([{ evidence: null }]);
      }),
    ),
  30000,
);
test(
  "a missing acknowledgement stays unknown and preserves the actual dependency",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const error = yield* Effect.flip(
          coordinate(sql, caller, input, [], (observe) =>
            Effect.andThen(
              observe(started),
              Effect.fail(Unavailable.make({ dependency: "exchange_rates", retryAfterSeconds: 7 })),
            ),
          ),
        );
        expect(error).toMatchObject({ dependency: "exchange_rates", retryAfterSeconds: 7 });
        const uncertain = yield* lookup(sql, caller, input.handle);
        expect(uncertain).toMatchObject({
          state: "stopped",
          reason: "exchange_rates",
          retryAfterSeconds: 7,
          action: "reconcile",
          unknown: 1,
        });
      }),
    ),
  30000,
);

test(
  "reconciliation preserves a fatal observation even when the worker never finalized",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const { id } = yield* admit(sql, caller, input, ["document.issue"]);
        const log = journal({ sql, caller, id });
        yield* log.observe(started);
        yield* log.observe({
          ...started,
          disposition: "stopped",
          effect: "rejected",
          reason: "conflict.duplicate",
        });
        yield* sql`update import_attempts set lease=now()-interval '1 minute' where id=${id}`;
        const status = yield* lookup(sql, caller, input.handle);
        expect(status).toMatchObject({
          state: "stopped",
          reason: "duplicate",
          failureClass: "Conflict",
          stopped: 1,
          committed: 0,
        });
        const stale = yield* Effect.flip(log.finish());
        expect(stale._tag).toBe("Conflict");
      }),
    ),
  30000,
);

test(
  "failed finalization preserves fulfilled items and a fatal stop",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        yield* sql`alter table import_attempts add constraint simulate_failure check (state <> 'completed')`;
        const error = yield* Effect.flip(
          coordinate(sql, caller, input, ["document.issue"], (observe) =>
            Effect.gen(function* () {
              yield* observe(started);
              yield* observe({ ...started, disposition: "fulfilled", effect: "committed" });
            }),
          ),
        );
        expect(error).toMatchObject({ _tag: "Unavailable", dependency: "database" });
        const stopped = yield* lookup(sql, caller, input.handle);
        expect(stopped).toMatchObject({
          state: "stopped",
          fulfilled: 1,
          committed: 1,
          stopped: 0,
          reason: "database",
          action: "support",
        });
      }),
    ),
  30000,
);

test(
  "an unexpected defect preserves uncertainty without storing the exception",
  () =>
    runStore(
      Effect.gen(function* () {
        const { sql, caller, input } = yield* fixture;
        const result = yield* Effect.exit(
          coordinate(sql, caller, input, [], (observe) =>
            Effect.andThen(observe(started), Effect.die("private sentinel exception")),
          ),
        );
        expect(result._tag).toBe("Failure");
        const status = yield* lookup(sql, caller, input.handle);
        expect(status).toMatchObject({
          state: "stopped",
          failureClass: "Unexpected",
          reason: "unknown",
          unknown: 1,
          action: "reconcile",
        });
        const evidence = yield* sql`select public.import_diagnostics(${status.reference})`;
        expect(JSON.stringify([status, evidence])).not.toContain("private");
      }),
    ),
  30000,
);
