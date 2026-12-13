import type { CaptureJob, CaptureScope } from "../../features/expenses/capture-journal";

/**
 * One stored row per capture job, keyed by `job.key` inside an exact scope.
 *
 * `list` returns the scope's jobs in insertion order, optionally restricted to one key. `change` applies one transaction: a key only
 * in `previous` is deleted, a key only in `next` is inserted, and a key whose job differs is
 * updated. Each touched row must still equal its `previous` value (an inserted key must be absent),
 * otherwise nothing is applied and the promise rejects. Untouched rows are not compared.
 * Shared-device (ephemeral) mode must reject `change` like the legacy `save`.
 */
export interface CaptureRows {
  readonly list: (scope: CaptureScope, key?: string) => Promise<readonly CaptureJob[]>;
  readonly change: (
    scope: CaptureScope,
    previous: readonly CaptureJob[],
    next: readonly CaptureJob[],
  ) => Promise<void>;
}

export interface CaptureStorage {
  readonly select?: () => CaptureStorage;
  readonly load: (scope: string) => Promise<string | null>;
  readonly save: (scope: string, value: string, previous: string) => Promise<void>;
  readonly lock: <T>(scope: string, work: () => Promise<T>) => Promise<T>;
  /**
   * When present, jobs live in rows and their receipt files are collected by the adapter once
   * unreferenced, so the queue removes a reference before deleting its file. Rejected-receipt lists
   * stay in `load`/`save`.
   */
  readonly rows?: CaptureRows | undefined;
}
