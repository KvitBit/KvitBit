/**
 * `PushDevicesRepo` over `push_devices` (ADR-0010). Rows are user-level, not Workspace data;
 * account deletion removes them through the `auth.user` foreign key (ON DELETE CASCADE).
 */
import { PushDevicesRepo } from "@kvitbit/core";
import { PushDeviceId, PushPlatform, UserId } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { decodeStored } from "../codec";
import { unavailable } from "../errors";
import { col, type DbRow } from "../table";

type Repo = PushDevicesRepo["Service"];
type PushDeviceRecord = Parameters<Repo["upsert"]>[0];

const text = decodeStored(Schema.String);
const nullableText = decodeStored(Schema.NullOr(Schema.String));

const COLUMNS = Arr.join(", ")([
  "id::text AS id",
  "user_id",
  "platform::text AS platform",
  "token_ciphertext",
  "token_hash",
  "device_label",
  col.instant("last_seen_at"),
  col.instant("revoked_at"),
  col.instant("created_at"),
]);

const decodeDevice = (row: DbRow): PushDeviceRecord => ({
  id: PushDeviceId.make(text(row["id"])),
  userId: UserId.make(text(row["user_id"])),
  platform: decodeStored(PushPlatform)(row["platform"]),
  tokenCiphertext: text(row["token_ciphertext"]),
  tokenHash: text(row["token_hash"]),
  deviceLabel: text(row["device_label"]),
  lastSeenAt: text(row["last_seen_at"]),
  revokedAt: nullableText(row["revoked_at"] ?? null),
  createdAt: text(row["created_at"]),
});

export const PushDevicesRepoSql: Layer.Layer<PushDevicesRepo, never, SqlClient.SqlClient> =
  Layer.effect(
    PushDevicesRepo,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const columns = sql.unsafe(COLUMNS);
      return PushDevicesRepo.of({
        upsert: Effect.fn("PushDevicesRepo.upsert")((row: PushDeviceRecord) =>
          sql<DbRow>`INSERT INTO push_devices (id, user_id, platform, token_ciphertext, token_hash,
              device_label, last_seen_at, revoked_at, created_at)
            VALUES (${row.id}, ${row.userId}, ${row.platform}, ${row.tokenCiphertext},
              ${row.tokenHash}, ${row.deviceLabel}, ${row.lastSeenAt}::timestamptz, NULL,
              ${row.createdAt}::timestamptz)
            ON CONFLICT (user_id, token_hash) DO UPDATE SET
              token_ciphertext = excluded.token_ciphertext,
              device_label = excluded.device_label,
              last_seen_at = excluded.last_seen_at,
              revoked_at = NULL
            RETURNING ${columns}`.pipe(
            Effect.map((rows) => Arr.map(rows, decodeDevice)),
            Effect.flatMap((rows) => Arr.head(rows).pipe(Effect.fromOption, Effect.orDie)),
            unavailable,
          ),
        ),
        activeOfUser: Effect.fn("PushDevicesRepo.activeOfUser")((userId) =>
          sql<DbRow>`SELECT ${columns} FROM push_devices
            WHERE user_id = ${userId} AND revoked_at IS NULL
            ORDER BY last_seen_at DESC, id DESC`.pipe(
            Effect.map(Arr.map(decodeDevice)),
            unavailable,
          ),
        ),
        findOwn: Effect.fn("PushDevicesRepo.findOwn")((userId, id) =>
          sql<DbRow>`SELECT ${columns} FROM push_devices
            WHERE id = ${id} AND user_id = ${userId}`.pipe(
            Effect.map((rows) => Arr.head(Arr.map(rows, decodeDevice))),
            unavailable,
          ),
        ),
        revoke: Effect.fn("PushDevicesRepo.revoke")((id, at) =>
          sql<DbRow>`UPDATE push_devices SET revoked_at = ${at}::timestamptz
            WHERE id = ${id} AND revoked_at IS NULL
            RETURNING id`.pipe(
            Effect.map((rows) => rows.length > 0),
            unavailable,
          ),
        ),
      });
    }),
  );
