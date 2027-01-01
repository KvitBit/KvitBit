import type { KvitbitE2EFlowId } from "./flows.mjs";

export interface PullRequestFile {
  readonly filename: string;
  readonly previous_filename?: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly contents_url: string;
  readonly patch?: string;
}

export declare const KVITBIT_E2E_TABLE_FLOWS: Readonly<Record<string, KvitbitE2EFlowId>>;
export declare function computeMandatoryFlows(
  files: ReadonlyArray<PullRequestFile>,
  expected: { readonly changedFiles: number; readonly headSha: string },
): {
  readonly flows: ReadonlyArray<KvitbitE2EFlowId>;
  readonly reasons: ReadonlyArray<{ readonly path: string; readonly flows: string }>;
};
