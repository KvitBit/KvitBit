/**
 * Postgres persistence repository for ClusterCron reconciliation and housekeeping queries
 * (`reminderSweep`, `outboxReconcile`, and `housekeeping`). Keeps raw SQL out of
 * `runtime/crons.ts`.
 */

import type { ExportId, InvitationId, WorkspaceId } from "@kvitbit/domain/contract";
import type { BlobKey } from "@kvitbit/domain/ports";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

interface StaleExportRow {
  readonly id: ExportId;
  readonly workspace_id: WorkspaceId;
}

interface StaleInvitationRow {
  readonly id: InvitationId;
  readonly workspace_id: WorkspaceId;
  readonly send_epoch: number;
  readonly expired: boolean;
}

export const makeHousekeepingRepo = (sql: SqlClient.SqlClient) => {
  const listActiveWorkspaceIds = Effect.fn("HousekeepingRepo.listActiveWorkspaceIds")(function* () {
    const rows = yield* sql<{ readonly id: WorkspaceId }>`
        SELECT id FROM workspaces WHERE closed_at IS NULL
      `;
    return Arr.map(rows, (row) => row.id);
  });

  const listStaleRunningExports = Effect.fn("HousekeepingRepo.listStaleRunningExports")(
    (cutoffIso: string) =>
      sql<StaleExportRow>`
        SELECT id, workspace_id
        FROM exports
        WHERE status = 'running' AND created_at < ${cutoffIso}::timestamptz
      `,
  );

  const listStalePendingInvitations = Effect.fn("HousekeepingRepo.listStalePendingInvitations")(
    (cutoffIso: string, now: Date) =>
      sql<StaleInvitationRow>`
        SELECT id, workspace_id, send_epoch, expires_at <= ${now} AS expired
        FROM invitations
        WHERE status = 'pending'
          AND updated_at < ${cutoffIso}::timestamptz
      `,
  );

  /** System Notices ended more than 90 days ago (ADR-0009). */
  const purgeEndedSystemNotices = Effect.fn("HousekeepingRepo.purgeEndedSystemNotices")(
    (nowIso: string) =>
      sql`
        DELETE FROM system_notices
        WHERE ends_at < ${nowIso}::timestamptz - interval '90 days'
      `.pipe(Effect.asVoid),
  );

  /** Bank Mail inbound diagnostic logs older than 14 days (ADR-0015). */
  const purgeOldBankMailInboundLogs = Effect.fn("HousekeepingRepo.purgeOldBankMailInboundLogs")(
    (nowIso: string) =>
      sql`
        DELETE FROM bank_mail_inbound_logs
        WHERE received_at < ${nowIso}::timestamptz - interval '14 days'
      `.pipe(Effect.asVoid),
  );

  /** Expired idempotency `request_log` rows (> 24h). */
  const purgeExpiredRequestLog = Effect.fn("HousekeepingRepo.purgeExpiredRequestLog")(
    (cutoffIso: string) =>
      sql`
        DELETE FROM request_log WHERE created_at < ${cutoffIso}::timestamptz
      `.pipe(Effect.asVoid),
  );

  /** Expired ALTCHA replay rows. */
  const purgeExpiredAltchaReplays = Effect.fn("HousekeepingRepo.purgeExpiredAltchaReplays")(
    (nowIso: string) =>
      sql`
        DELETE FROM altcha_replays WHERE expires_at < ${nowIso}::timestamptz
      `.pipe(Effect.asVoid),
  );

  /** Expired auth ceremony markers (OAuth consent replay guards, abandoned CLI/mobile auth flows). */
  const purgeExpiredAuthCeremonies = Effect.fn("HousekeepingRepo.purgeExpiredAuthCeremonies")(
    (nowIso: string) =>
      sql`
        DELETE FROM auth_ceremonies WHERE expires_at < ${nowIso}::timestamptz
      `.pipe(Effect.asVoid),
  );

  /** Keep consumed confirmations available while their core request result can still be replayed. */
  const purgeExpiredMcpConfirmations = Effect.fn("HousekeepingRepo.purgeExpiredMcpConfirmations")(
    (nowIso: string, requestLogCutoffIso: string) =>
      sql`
        DELETE FROM mcp_confirmations
        WHERE expires_at <= ${nowIso}::timestamptz
          AND (consumed_at IS NULL OR consumed_at <= ${requestLogCutoffIso}::timestamptz)
      `.pipe(Effect.asVoid),
  );

  const rollupShareViewEvents = Effect.fn("HousekeepingRepo.rollupShareViewEvents")(
    (utcDayStartIso: string) =>
      sql`
        INSERT INTO share_view_rollups AS existing (workspace_id, share_link_id, day, views, downloads)
        SELECT workspace_id, share_link_id, (at AT TIME ZONE 'UTC')::date,
          count(*) FILTER (WHERE kind = 'view'), count(*) FILTER (WHERE kind = 'download')
        FROM share_view_events
        WHERE at < ${utcDayStartIso}::timestamptz
        GROUP BY 1, 2, 3
        ON CONFLICT (workspace_id, share_link_id, day) DO UPDATE
        SET views = EXCLUDED.views, downloads = EXCLUDED.downloads
        WHERE (existing.views, existing.downloads) IS DISTINCT FROM (EXCLUDED.views, EXCLUDED.downloads)
      `.pipe(Effect.asVoid),
  );

  const hasAttachmentForBlobKey = Effect.fn("HousekeepingRepo.hasAttachmentForBlobKey")(function* (
    blobKey: BlobKey,
  ) {
    const rows = yield* sql`SELECT id FROM attachments WHERE blob_key = ${blobKey} LIMIT 1`;
    return rows.length > 0;
  });

  return {
    listActiveWorkspaceIds,
    listStaleRunningExports,
    listStalePendingInvitations,
    purgeEndedSystemNotices,
    purgeOldBankMailInboundLogs,
    purgeExpiredRequestLog,
    purgeExpiredAltchaReplays,
    purgeExpiredAuthCeremonies,
    purgeExpiredMcpConfirmations,
    rollupShareViewEvents,
    hasAttachmentForBlobKey,
  };
};

export type HousekeepingRepo = ReturnType<typeof makeHousekeepingRepo>;
