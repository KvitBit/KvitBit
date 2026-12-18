/**
 * `SystemNoticesRepoSql` over `system_notices` (ADR-0009 + ADR-0013 expand-phase dual-write):
 * reads the additive 6-locale JSONB `bodies` column with fallback to legacy `body_cs`/`body_en`,
 * and dual-writes `body_cs`, `body_en`, and `bodies` on insert.
 */
import { type NotificationsModule, SystemNoticesRepo } from "@kvitbit/core";
import { AlertSeverity } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { decodeStored, encodeJson } from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow } from "../table";

type SystemNoticeRecord = NotificationsModule.SystemNoticeRecord;
type SystemNoticeBodies = NotificationsModule.SystemNoticeBodies;

const text = decodeStored(Schema.String);
const nullableText = decodeStored(Schema.NullOr(Schema.String));

const BodiesSchema = Schema.Struct({
  cs: Schema.optional(Schema.String),
  en: Schema.optional(Schema.String),
  pl: Schema.optional(Schema.String),
  sk: Schema.optional(Schema.String),
  uk: Schema.optional(Schema.String),
  vi: Schema.optional(Schema.String),
});
const decodeBodiesJson = Schema.decodeUnknownOption(BodiesSchema);

const resolveBodies = (row: DbRow): SystemNoticeBodies => {
  const cs = text(row["body_cs"]);
  const en = text(row["body_en"]);
  const parsed = Option.getOrUndefined(decodeBodiesJson(row["bodies"]));
  return {
    cs: parsed?.cs ?? cs,
    en: parsed?.en ?? en,
    ...(parsed?.pl === undefined ? undefined : { pl: parsed.pl }),
    ...(parsed?.sk === undefined ? undefined : { sk: parsed.sk }),
    ...(parsed?.uk === undefined ? undefined : { uk: parsed.uk }),
    ...(parsed?.vi === undefined ? undefined : { vi: parsed.vi }),
  };
};

const COLUMNS = Arr.join(", ")([
  "id::text AS id",
  "severity::text AS severity",
  "body_cs",
  "body_en",
  "bodies",
  col.instant("starts_at"),
  col.instant("ends_at"),
  "dismissible",
  col.instant("created_at"),
]);

const decodeRow = (row: DbRow): SystemNoticeRecord => ({
  id: text(row["id"]),
  severity: decodeStored(AlertSeverity)(row["severity"]),
  bodies: resolveBodies(row),
  startsAt: text(row["starts_at"]),
  endsAt: nullableText(row["ends_at"] ?? null),
  dismissible: row["dismissible"] === true,
  createdAt: text(row["created_at"]),
});

export const SystemNoticesRepoSql: Layer.Layer<SystemNoticesRepo, never, SqlClient.SqlClient> =
  Layer.effect(
    SystemNoticesRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const cols = sql.unsafe(COLUMNS);
      return SystemNoticesRepo.of({
        listActive: Effect.fn("SystemNoticesRepo.listActive")(function* (at?: string) {
          const rows =
            at === undefined
              ? yield* sql<DbRow>`
                  SELECT ${cols}
                  FROM system_notices
                  WHERE starts_at <= now()
                    AND (ends_at IS NULL OR ends_at > now())
                  ORDER BY system_notices.severity DESC, created_at DESC
                `.pipe(unavailable)
              : yield* sql<DbRow>`
                  SELECT ${cols}
                  FROM system_notices
                  WHERE starts_at <= ${at}::timestamptz
                    AND (ends_at IS NULL OR ends_at > ${at}::timestamptz)
                  ORDER BY system_notices.severity DESC, created_at DESC
                `.pipe(unavailable);
          return Arr.map(rows, decodeRow);
        }),
        insert: Effect.fn("SystemNoticesRepo.insert")(function* (row) {
          yield* sql`
            INSERT INTO system_notices (
              id, severity, body_cs, body_en, bodies, starts_at, ends_at, dismissible, created_at
            )
            VALUES (
              ${row.id}::uuid, ${row.severity}::alert_severity,
              ${row.bodies.cs}, ${row.bodies.en}, ${encodeJson(row.bodies)}::jsonb,
              ${row.startsAt}::timestamptz, ${row.endsAt}::timestamptz,
              ${row.dismissible}, ${row.createdAt}::timestamptz
            )
          `.pipe(unavailable);
          return row;
        }),
      });
    }),
  );
