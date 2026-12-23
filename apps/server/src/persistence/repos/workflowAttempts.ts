/**
 * Postgres persistence repository for J1a `workflow_attempt` tracking across `deliveries`,
 * `alert_events`, and `notification_deliveries`. Keeps SQL out of `wiring/workflows.ts`.
 */

import type {
  AlertEventId,
  DeliveryId,
  NotificationDeliveryId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

interface WorkflowAttemptRow {
  readonly workflow_attempt: number;
}

export const makeWorkflowAttemptsRepo = (sql: SqlClient.SqlClient) => {
  const activeDeliveryAttempt = Effect.fn("WorkflowAttemptsRepo.activeDeliveryAttempt")(
    (workspaceId: WorkspaceId, deliveryId: DeliveryId) =>
      sql<WorkflowAttemptRow>`
        SELECT workflow_attempt FROM deliveries
        WHERE workspace_id = ${workspaceId} AND id = ${deliveryId}
          AND status IN ('queued', 'sending')
      `,
  );

  const claimNextDeliveryAttempt = Effect.fn("WorkflowAttemptsRepo.claimNextDeliveryAttempt")(
    (workspaceId: WorkspaceId, deliveryId: DeliveryId, attempt: number) =>
      sql`
        UPDATE deliveries SET workflow_attempt = workflow_attempt + 1
        WHERE workspace_id = ${workspaceId} AND id = ${deliveryId}
          AND status IN ('queued', 'sending') AND workflow_attempt = ${attempt}
      `,
  );

  const activeAlertEventAttempt = Effect.fn("WorkflowAttemptsRepo.activeAlertEventAttempt")(
    (workspaceId: WorkspaceId, alertEventId: AlertEventId) =>
      sql<WorkflowAttemptRow>`
        SELECT workflow_attempt FROM alert_events
        WHERE workspace_id = ${workspaceId} AND id = ${alertEventId}
          AND status IN ('pending', 'fanning_out')
      `,
  );

  const claimNextAlertEventAttempt = Effect.fn("WorkflowAttemptsRepo.claimNextAlertEventAttempt")(
    (workspaceId: WorkspaceId, alertEventId: AlertEventId, attempt: number) =>
      sql`
        UPDATE alert_events SET workflow_attempt = workflow_attempt + 1, updated_at = now()
        WHERE workspace_id = ${workspaceId} AND id = ${alertEventId}
          AND status IN ('pending', 'fanning_out') AND workflow_attempt = ${attempt}
      `,
  );

  const activeNotificationDeliveryAttempt = Effect.fn(
    "WorkflowAttemptsRepo.activeNotificationDeliveryAttempt",
  )(
    (workspaceId: WorkspaceId, deliveryId: NotificationDeliveryId) =>
      sql<WorkflowAttemptRow>`
        SELECT workflow_attempt FROM notification_deliveries
        WHERE workspace_id = ${workspaceId} AND id = ${deliveryId}
          AND status IN ('queued', 'sending')
      `,
  );

  const claimNextNotificationDeliveryAttempt = Effect.fn(
    "WorkflowAttemptsRepo.claimNextNotificationDeliveryAttempt",
  )(
    (workspaceId: WorkspaceId, deliveryId: NotificationDeliveryId, attempt: number) =>
      sql`
        UPDATE notification_deliveries SET workflow_attempt = workflow_attempt + 1
        WHERE workspace_id = ${workspaceId} AND id = ${deliveryId}
          AND status IN ('queued', 'sending') AND workflow_attempt = ${attempt}
      `,
  );

  return {
    activeDeliveryAttempt,
    claimNextDeliveryAttempt,
    activeAlertEventAttempt,
    claimNextAlertEventAttempt,
    activeNotificationDeliveryAttempt,
    claimNextNotificationDeliveryAttempt,
  };
};
