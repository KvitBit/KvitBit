import { expect, test } from "bun:test";
import { executeImportBundle, inspectImportFiles } from "@kvitbit/adapters/importers";
import { Caller, UserId, Workspaces } from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { coordinate } from "../../src/imports/coordinator";
import { maintainImports } from "../../src/imports/reconciliation";
import { DiagnosticSink, DiagnosticSinkError } from "../../src/logging/diagnostics";
import { ISDOC_XML } from "../import-fixture";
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

test("an invoice number protects a legacy import after its request expired before migration", async () => {
  const owner = {
    userId: UserId.make("01950000-0000-7000-8000-000000000011"),
    name: "Owner",
    email: "owner@example.test",
  };
  const source = {
    provider: "other" as const,
    files: [{ name: "invoice.isdoc", content: ISDOC_XML }],
  };
  const { bundle } = inspectImportFiles(source);
  const result = await runSqlCore({
    options: { users: [owner] },
    effect: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const caller = yield* (yield* Workspaces).create(
        Caller.account({ ...owner, channel: "mobile", locale: "cs" }),
        { name: "Test", taxRegime: "vat_payer" },
      );
      // No coordinator on the legacy write, hence no durable import witness.
      yield* executeImportBundle({ caller, bundle });
      yield* sql`delete from request_log`;
      const snapshot = sql`select
        (select count(*)::int from documents) as documents,
        (select count(*)::int from number_reservations) as reservations,
        (select sum(next_counter)::int from numbering_counters) as counter,
        (select count(*)::int from import_effects) as effects`;
      const before = yield* snapshot;
      expect(before).toMatchObject([{ documents: 1, reservations: 2, effects: 0 }]);
      const run = coordinate(sql, caller, source, ["document.issue"], (observe) =>
        executeImportBundle({ caller, bundle, observe }),
      );
      for (let attempt = 0; attempt < 2; attempt++) {
        const duplicate = yield* Effect.flip(run);
        expect(duplicate).toMatchObject({ _tag: "Conflict", reason: "duplicate" });
        const after = yield* snapshot;
        expect(after).toEqual(before);
      }
      const corrected = {
        ...source,
        files: [
          { name: "invoice.isdoc", content: Str.replace("ISDOC-2025-01", "corrected")(ISDOC_XML) },
        ],
      };
      const next = inspectImportFiles(corrected).bundle;
      const retry = coordinate(sql, caller, corrected, ["document.issue"], (observe) =>
        executeImportBundle({ caller, bundle: next, observe }),
      );
      expect((yield* retry).outcome).toMatchObject({ committed: 1, created: 1 });
      expect((yield* retry).outcome).toMatchObject({ committed: 0, replayed: 1 });
      const saved = yield* snapshot;
      expect(saved).toMatchObject([{ documents: 2, reservations: 4, effects: 1 }]);
      const changed = yield* Effect.flip(run);
      expect(changed).toMatchObject({
        _tag: "Conflict",
        reason: "idempotency_mismatch",
      });
    }),
  });
  if (Exit.isFailure(result)) throw result.cause;
}, 30000);
