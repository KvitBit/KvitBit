/**
 * Operator System Notices (ADR-0009) against `DATABASE_URL`; there is no admin HTTP API or UI.
 *
 *   bun run notice add --cs <text> --en <text> [--severity info|warning|critical]
 *     [--starts-at <ISO>] [--ends-at <ISO>] [--no-dismiss]
 *   bun run notice list
 *   bun run notice expire <id>
 */
import * as BunRuntime from "@effect/platform-bun/BunRuntime";
import * as Arr from "effect/Array";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import * as SqlClient from "effect/sql/SqlClient";
import { PgWorkerDatabaseLive } from "../apps/server/src/persistence/database";

class NoticeCliError extends Schema.TaggedError<
  NoticeCliError,
  { readonly brand: unique symbol }
>()("NoticeCliError", { message: Schema.String }) {}

const USAGE =
  "usage: notice add --cs <text> --en <text> [--pl <text>] [--sk <text>] [--uk <text>] [--vi <text>] " +
  "[--severity info|warning|critical] [--starts-at <ISO>] [--ends-at <ISO>] [--no-dismiss] | notice list | notice expire <id>";

const Severity = Schema.Literals(["info", "warning", "critical"]);
const decodeSeverity = Schema.decodeUnknownEffect(Severity);
const Uuid = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
);
const decodeUuid = Schema.decodeUnknownEffect(Uuid);

const fail = (message: string) => Effect.fail(NoticeCliError.make({ message }));

/** Value after `--name`, if present. */
const flag = (args: ReadonlyArray<string>, name: string): Option.Option<string> =>
  Option.flatMap(
    Arr.findFirstIndex(args, (a) => a === `--${name}`),
    (i) => Arr.get(args, i + 1),
  );

const instant = (args: ReadonlyArray<string>, name: string) =>
  Option.match(flag(args, name), {
    onNone: () => Effect.succeed<string | null>(null),
    onSome: (raw) =>
      Option.match(DateTime.make(raw), {
        onNone: () => fail(`--${name} must be an ISO 8601 instant`),
        onSome: (at) => at.pipe(DateTime.formatIso, Effect.succeed),
      }),
  });

const required = (args: ReadonlyArray<string>, name: string) =>
  flag(args, name).pipe(
    Option.map(Str.trim),
    Option.filter(Str.isNonEmpty),
    Option.match({
      onNone: () => fail(`--${name} is required`),
      onSome: Effect.succeed,
    }),
  );

const optionalText = (args: ReadonlyArray<string>, name: string): string | undefined =>
  flag(args, name).pipe(Option.map(Str.trim), Option.filter(Str.isNonEmpty), Option.getOrUndefined);

const encodeBodies = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String)),
);

const add = Effect.fn("notice.add")(function* (args: ReadonlyArray<string>) {
  const cs = yield* required(args, "cs");
  const en = yield* required(args, "en");
  const entries: Array<readonly [string, string]> = [
    ["cs", cs],
    ["en", en],
  ];
  for (const locale of ["pl", "sk", "uk", "vi"] as const) {
    const value = optionalText(args, locale);
    if (value !== undefined) entries.push([locale, value]);
  }
  const extra = Rec.fromEntries(entries);
  const severity = yield* flag(args, "severity").pipe(
    Option.getOrElse(() => "info"),
    decodeSeverity,
  );
  const startsAt = yield* instant(args, "starts-at");
  const endsAt = yield* instant(args, "ends-at");
  const dismissible = !args.includes("--no-dismiss");
  const bodiesJson = yield* encodeBodies(extra).pipe(Effect.orDie);
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    INSERT INTO system_notices (id, severity, body_cs, body_en, bodies, starts_at, ends_at, dismissible)
    VALUES (gen_random_uuid(), ${severity}::alert_severity, ${cs}, ${en}, ${bodiesJson}::jsonb,
      coalesce(${startsAt}::timestamptz, now()), ${endsAt}::timestamptz, ${dismissible})
    RETURNING id::text AS id`;
  yield* Console.table(rows);
});

const list = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT id::text AS id, severity::text AS severity, starts_at::text AS starts_at,
      ends_at::text AS ends_at, dismissible,
      (starts_at <= now() AND (ends_at IS NULL OR ends_at > now())) AS active,
      body_en, body_cs
    FROM system_notices ORDER BY created_at DESC`;
  yield* Console.table(rows);
});

const expire = Effect.fn("notice.expire")(function* (raw: string | undefined) {
  const id = yield* decodeUuid(raw);
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    UPDATE system_notices SET ends_at = now()
    WHERE id = ${id}::uuid AND (ends_at IS NULL OR ends_at > now())
    RETURNING id::text AS id`;
  if (rows.length === 0) {
    return yield* fail(`no active or scheduled notice ${id}`);
  }
  yield* Console.log(`expired ${id}`);
});

/** Runs one `notice` subcommand; exported for tests. */
export const run = (args: ReadonlyArray<string>) => {
  switch (args[0]) {
    case "add":
      return add(args.slice(1));
    case "list":
      return list;
    case "expire":
      return expire(args[1]);
    default:
      return fail(USAGE);
  }
};

if (import.meta.main) {
  BunRuntime.runMain(run(Bun.argv.slice(2)).pipe(Effect.provide(PgWorkerDatabaseLive)));
}
