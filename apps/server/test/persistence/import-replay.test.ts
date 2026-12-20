import { expect, test } from "bun:test";
import { executeImportBundle, inspectImportFiles } from "@kvitbit/adapters/importers";
import { Caller, UserId, Workspaces } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SqlClient from "effect/sql/SqlClient";
import { coordinate } from "../../src/imports/coordinator";
import { maintainImports } from "../../src/imports/reconciliation";
import { DiagnosticSink, DiagnosticSinkError } from "../../src/logging/diagnostics";
import { runSqlCore } from "./conformance/sqlCore";

test("SQL contact claims replay within the window and cannot recreate records after expiry", async () => {
  const owner = {
    userId: UserId.make("01950000-0000-7000-8000-000000000011"),
    name: "Owner",
    email: "owner@example.test",
  };
  const source = {
    provider: "other" as const,
    files: [{ name: "contacts.csv", content: "name;email\nJones;person@example.test" }],
  };
  const { bundle } = inspectImportFiles(source);
  const result = await runSqlCore({
    options: { users: [owner] },
    effect: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const caller = yield* (yield* Workspaces).create(
        Caller.account({ ...owner, channel: "web", locale: "cs" }),
        { name: "Test" },
      );
      const run = coordinate(sql, caller, source, ["contact.write"], (observe) =>
        executeImportBundle({ caller, bundle, observe }),
      );
      const first = yield* run.pipe(
        Effect.provideService(DiagnosticSink, {
          emit: () => Effect.fail(DiagnosticSinkError.make({ reason: "offline" })),
        }),
      );
      expect(first.outcome).toMatchObject({ committed: 1, state: "completed", fulfilled: 1 });
      const witnesses = yield* sql`select count(*)::int as n from import_effects`;
      expect(witnesses).toEqual([{ n: 1 }]);
      const replay = yield* run;
      expect(replay.outcome).toMatchObject({
        committed: 0,
        replayed: 1,
        predecessor: first.outcome.attemptId,
      });
      yield* sql`delete from request_log`;
      yield* sql`update import_attempts set updated_at=now()-interval '31 days'`;
      yield* maintainImports(sql);
      const retained = yield* sql`select (select count(*)::int from import_attempts) as attempts,
        (select count(*)::int from import_events) as events,
        (select count(*)::int from import_effects) as witnesses`;
      expect(retained).toEqual([{ attempts: 0, events: 0, witnesses: 1 }]);
      const duplicate = yield* Effect.flip(run);
      expect(duplicate).toMatchObject({
        _tag: "Conflict",
        reason: "idempotency_mismatch",
      });
      const records = yield* sql`select count(*)::int as n from contacts`;
      expect(records).toEqual([{ n: 1 }]);
    }),
  });
  if (Exit.isFailure(result)) throw result.cause;
}, 30000);
