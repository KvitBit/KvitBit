/**
 * `NotificationSettingsRepo` over `notification_settings` and
 * `workspace_notification_preferences` (ADR-0011). Rows are user-level; the `auth.user` and
 * membership foreign keys remove them with the account or membership.
 */
import { NotificationSettingsRepo, type WorkspacePreferenceRecord } from "@kvitbit/core";
import { DigestMode, NotificationChannel, UserId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { decodeStored, decodeWorkspaceId } from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow } from "../table";

type Repo = NotificationSettingsRepo["Service"];
type Settings = Effect.Success<ReturnType<Repo["settingsOf"]>>[number];
type Override = WorkspacePreferenceRecord;

const text = decodeStored(Schema.String);
const nullableText = decodeStored(Schema.NullOr(Schema.String));

// A disabled window may store no bounds; the core reads these defaults (settings.ts).
const DEFAULT_START = "22:00";
const DEFAULT_END = "07:00";

const SETTINGS_COLUMNS = Arr.join(", ")([
  "user_id",
  "time_zone",
  "quiet_hours_enabled",
  "quiet_hours_start",
  "quiet_hours_end",
  col.instant("last_daily_digest_at"),
  col.instant("last_weekly_digest_at"),
]);

const decodeSettings = (row: DbRow): Settings => ({
  userId: UserId.make(text(row["user_id"])),
  timeZone: text(row["time_zone"]),
  quietHours: {
    enabled: row["quiet_hours_enabled"] === true,
    start: nullableText(row["quiet_hours_start"] ?? null) ?? DEFAULT_START,
    end: nullableText(row["quiet_hours_end"] ?? null) ?? DEFAULT_END,
  },
  lastDailyDigestAt: nullableText(row["last_daily_digest_at"] ?? null),
  lastWeeklyDigestAt: nullableText(row["last_weekly_digest_at"] ?? null),
});

const decodeOverride = (row: DbRow): Override => ({
  workspaceId: decodeWorkspaceId(row["workspace_id"]),
  userId: UserId.make(text(row["user_id"])),
  topic: text(row["topic"]),
  channel: decodeStored(NotificationChannel)(row["channel"]),
  enabled: row["enabled"] === true,
  digestMode: decodeStored(DigestMode)(row["digest_mode"]),
  modeSince: text(row["updated_at"]),
});

/** `updated_at` doubles as the instant the override entered its digest mode (ADR-0011). */
const OVERRIDE_SELECT = `workspace_id, user_id, topic, channel, enabled, digest_mode, ${col.instant("updated_at")}`;

const OVERRIDE_COLUMNS = "workspace_id, user_id, topic, channel, enabled, digest_mode";

const STAMP_COLUMN = { daily: "last_daily_digest_at", weekly: "last_weekly_digest_at" } as const;

export const NotificationSettingsRepoSql: Layer.Layer<
  NotificationSettingsRepo,
  never,
  SqlClient.SqlClient
> = Layer.effect(
  NotificationSettingsRepo,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return NotificationSettingsRepo.of({ ...settingsOps(sql), ...overrideOps(sql) });
  }),
);

const settingsOps = (
  sql: SqlClient.SqlClient,
): Pick<Repo, "settingsOf" | "saveTiming" | "claimDigest"> => {
  const columns = sql.unsafe(SETTINGS_COLUMNS);
  return {
    settingsOf: Effect.fn("NotificationSettingsRepo.settingsOf")((userIds) =>
      userIds.length === 0
        ? Effect.succeed([])
        : sql<DbRow>`SELECT ${columns} FROM notification_settings
            WHERE user_id IN ${sql.in([...userIds])}`.pipe(
            Effect.map(Arr.map(decodeSettings)),
            unavailable,
          ),
    ),
    // An absent field keeps the stored value (or the column default on insert).
    saveTiming: Effect.fn("NotificationSettingsRepo.saveTiming")((userId, change) => {
      const tz = change.timeZone ?? null;
      const qh = change.quietHours;
      return sql`INSERT INTO notification_settings (user_id, time_zone, quiet_hours_enabled,
          quiet_hours_start, quiet_hours_end)
        VALUES (${userId}, COALESCE(${tz}::text, 'Europe/Prague'), ${qh?.enabled ?? false},
          ${qh?.start ?? null}, ${qh?.end ?? null})
        ON CONFLICT (user_id) DO UPDATE SET
          time_zone = COALESCE(${tz}::text, notification_settings.time_zone),
          ${
            qh === undefined
              ? sql``
              : sql`quiet_hours_enabled = excluded.quiet_hours_enabled,
                quiet_hours_start = excluded.quiet_hours_start,
                quiet_hours_end = excluded.quiet_hours_end,`
          }
          updated_at = now()`.pipe(Effect.asVoid, unavailable);
    }),
    // One statement: the upsert's WHERE is the compare-and-set, RETURNING says who won. A missing
    // row is inserted regardless of `expected`; callers pass the stamp they read (null for none).
    claimDigest: Effect.fn("NotificationSettingsRepo.claimDigest")((userId, kind, expected, at) => {
      const stamp = sql.unsafe(STAMP_COLUMN[kind]);
      return sql<DbRow>`INSERT INTO notification_settings (user_id, ${stamp})
        VALUES (${userId}, ${at}::timestamptz)
        ON CONFLICT (user_id) DO UPDATE SET ${stamp} = excluded.${stamp}, updated_at = now()
        WHERE notification_settings.${stamp} IS NOT DISTINCT FROM ${expected}::timestamptz
        RETURNING user_id`.pipe(
        Effect.map((rows) => rows.length > 0),
        unavailable,
      );
    }),
  };
};

const overrideOps = (
  sql: SqlClient.SqlClient,
): Pick<
  Repo,
  "digestUsers" | "overrides" | "overridesOfUser" | "setOverride" | "removeOverride"
> => {
  const columns = sql.unsafe(OVERRIDE_COLUMNS);
  return {
    digestUsers: Effect.fn("NotificationSettingsRepo.digestUsers")((kind) =>
      sql<DbRow>`SELECT DISTINCT user_id FROM workspace_notification_preferences
        WHERE channel = 'email' AND digest_mode = ${kind}`.pipe(
        Effect.map(Arr.map((row) => UserId.make(text(row["user_id"])))),
        unavailable,
      ),
    ),
    overrides: Effect.fn("NotificationSettingsRepo.overrides")((workspaceId, userIds, topic) =>
      userIds.length === 0
        ? Effect.succeed([])
        : sql<DbRow>`SELECT ${sql.unsafe(OVERRIDE_SELECT)} FROM workspace_notification_preferences
            WHERE workspace_id = ${workspaceId} AND user_id IN ${sql.in([...userIds])}
            ${topic === undefined ? sql`` : sql`AND topic = ${topic}`}`.pipe(
            Effect.map(Arr.map(decodeOverride)),
            unavailable,
          ),
    ),
    overridesOfUser: Effect.fn("NotificationSettingsRepo.overridesOfUser")((userId) =>
      sql<DbRow>`SELECT ${sql.unsafe(OVERRIDE_SELECT)} FROM workspace_notification_preferences
        WHERE user_id = ${userId}`.pipe(Effect.map(Arr.map(decodeOverride)), unavailable),
    ),
    setOverride: Effect.fn("NotificationSettingsRepo.setOverride")((r) =>
      sql`INSERT INTO workspace_notification_preferences (${columns})
        VALUES (${r.workspaceId}, ${r.userId}, ${r.topic}, ${r.channel}, ${r.enabled},
          ${r.digestMode})
        ON CONFLICT (workspace_id, user_id, topic, channel) DO UPDATE SET
          enabled = excluded.enabled, digest_mode = excluded.digest_mode,
          updated_at = CASE WHEN workspace_notification_preferences.digest_mode IS DISTINCT FROM
            excluded.digest_mode THEN now() ELSE workspace_notification_preferences.updated_at END`.pipe(
        Effect.asVoid,
        unavailable,
      ),
    ),
    removeOverride: Effect.fn("NotificationSettingsRepo.removeOverride")((k) =>
      sql`DELETE FROM workspace_notification_preferences
        WHERE workspace_id = ${k.workspaceId} AND user_id = ${k.userId}
          AND topic = ${k.topic} AND channel = ${k.channel}`.pipe(Effect.asVoid, unavailable),
    ),
  };
};
