/**
 * Shared Cloud Logging contract between the Compute Engine cluster worker (`apps/server`) and
 * Cloud Monitoring log-based metrics (`infra/alchemy`). Keeping the log ID, log name, and
 * monitored resource type in one place ensures worker-emitted diagnostics always match alerts.
 */

export const WORKER_DIAGNOSTIC_LOG_ID_ENV = "KVITBIT_WORKER_DIAGNOSTIC_LOG_ID" as const;

export const WORKER_DIAGNOSTIC_RESOURCE_TYPE = "global" as const;

export const workerDiagnosticLogId = (prefix: string): string => `${prefix}-worker-diagnostics`;

export const workerDiagnosticLogName = ({
  projectId,
  logId,
}: {
  readonly projectId: string;
  readonly logId: string;
}): string => `projects/${projectId}/logs/${logId}`;
