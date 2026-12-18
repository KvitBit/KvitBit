import * as Path from "node:path";
import {
  type KvitbitE2EFlowId,
  parseFlowsInput,
} from "../.github/actions/kvitbit-e2e-flows/flows.mjs";

export type E2EFlowId = KvitbitE2EFlowId;

export interface E2EEnvironment {
  readonly baseUrl: string;
  readonly mailpitUrl: string;
  readonly mailpitAuth: string;
  readonly bankMailDomain: string;
  readonly bankMailWebhookSecret: string;
  readonly runId: string;
  readonly selectedFlows: ReadonlyArray<E2EFlowId>;
  readonly artifactsDir: string;
  readonly runContextPath: string;
  readonly sharedSessionPath: string;
  readonly ci: boolean;
}

const trailingSlashPattern = /\/+$/;
const nonSlugCharPattern = /[^a-z0-9-]/gi;

const trimTrailingSlash = (url: string) => url.replace(trailingSlashPattern, "");

const readEnv = (key: string): string => process.env[key]?.trim() ?? "";

export const loadE2EEnvironment = (): E2EEnvironment => {
  const baseUrl = trimTrailingSlash(readEnv("KVITBIT_E2E_BASE_URL") || "http://127.0.0.1:8080");
  const mailpitUrl = trimTrailingSlash(
    readEnv("KVITBIT_E2E_MAILPIT_URL") || "http://127.0.0.1:8025",
  );
  const mailpitAuth = readEnv("KVITBIT_E2E_MAILPIT_AUTH");
  const bankMailDomain = readEnv("KVITBIT_E2E_BANK_MAIL_DOMAIN");
  const bankMailWebhookSecret = readEnv("KVITBIT_E2E_BANK_MAIL_WEBHOOK_SECRET");
  const runId = (readEnv("KVITBIT_E2E_RUN_ID") || `local-${Date.now().toString(36)}`).replace(
    nonSlugCharPattern,
    "-",
  );

  const rawFlows = readEnv("KVITBIT_E2E_FLOWS") || "all";
  const parsed = parseFlowsInput(rawFlows);
  if (!parsed.ok) {
    throw new Error(`Invalid KVITBIT_E2E_FLOWS='${rawFlows}': ${parsed.error}`);
  }

  const artifactsDir = Path.resolve(import.meta.dirname, "artifacts");
  return {
    baseUrl,
    mailpitUrl,
    mailpitAuth,
    bankMailDomain,
    bankMailWebhookSecret,
    runId,
    selectedFlows: parsed.selected,
    artifactsDir,
    runContextPath: Path.join(artifactsDir, "run-context.json"),
    sharedSessionPath: Path.resolve(import.meta.dirname, ".auth", `${runId}.json`),
    ci: readEnv("CI") !== "",
  };
};

export const syntheticEmail = (runId: string, lane: string, label: string): string =>
  `e2e+${runId}-${lane}-${label}@kvitbit.test`;
