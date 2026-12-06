import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SqlClient from "effect/sql/SqlClient";
import { PgliteTestDatabase } from "../apps/server/src/persistence/database";
import { run } from "./system-notice";

/** Runs the CLI against a fresh migrated PGlite and returns the failure message, if any. */
const failureOf = <A, E>(setup: Effect.Effect<A, E, SqlClient.SqlClient>, args: string[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* setup;
      const exit = yield* Effect.exit(run(args));
      if (Exit.isSuccess(exit)) return null;
      return String(exit.cause);
    }).pipe(Effect.provide(PgliteTestDatabase)),
  );

const nothing = Effect.void;

test("add requires non-empty --cs and --en", async () => {
  expect(await failureOf(nothing, ["add", "--en", "Maintenance"])).toContain("--cs is required");
  expect(await failureOf(nothing, ["add", "--cs", "Údržba", "--en", "  "])).toContain(
    "--en is required",
  );
}, 30_000);

test("add rejects an unknown severity and a bad instant", async () => {
  expect(
    await failureOf(nothing, ["add", "--cs", "a", "--en", "b", "--severity", "fatal"]),
  ).toContain('Expected "info" | "warning" | "critical"');
  expect(
    await failureOf(nothing, ["add", "--cs", "a", "--en", "b", "--ends-at", "soon"]),
  ).toContain("--ends-at must be an ISO 8601 instant");
}, 30_000);

test("add inserts an active notice", async () => {
  const rows = await Effect.runPromise(
    Effect.gen(function* () {
      yield* run(["add", "--cs", "Údržba", "--en", "Maintenance", "--severity", "warning"]);
      const sql = yield* SqlClient.SqlClient;
      return yield* sql`SELECT severity::text AS severity, dismissible, ends_at FROM system_notices`;
    }).pipe(Effect.provide(PgliteTestDatabase)),
  );
  expect(rows).toEqual([{ severity: "warning", dismissible: true, ends_at: null }]);
}, 30_000);

test("expire rejects a malformed id and an already ended notice", async () => {
  expect(await failureOf(nothing, ["expire", "not-a-uuid"])).toContain(
    "Expected a string matching the RegExp ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
  );
  const ended = Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO system_notices (id, severity, body_cs, body_en, starts_at, ends_at)
      VALUES ('00000000-0000-4000-8000-000000000001', 'info', 'Konec', 'Ended',
        now() - interval '2 hours', now() - interval '1 hour')`,
  );
  expect(await failureOf(ended, ["expire", "00000000-0000-4000-8000-000000000001"])).toContain(
    "no active or scheduled notice",
  );
}, 30_000);

test("expire ends an active notice and an unknown subcommand prints usage", async () => {
  const active = Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO system_notices (id, severity, body_cs, body_en)
      VALUES ('00000000-0000-4000-8000-000000000002', 'info', 'Teď', 'Now')`,
  );
  expect(await failureOf(active, ["expire", "00000000-0000-4000-8000-000000000002"])).toBeNull();
  expect(await failureOf(nothing, ["bogus"])).toContain("usage: notice");
}, 30_000);
