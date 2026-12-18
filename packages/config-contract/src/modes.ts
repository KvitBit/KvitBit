import * as Schema from "effect/Schema";

/** Canonical runtime environment modes. */
export const KVITBIT_ENVS = ["production", "staging", "preview", "development", "test"] as const;
export type KvitbitEnv = (typeof KVITBIT_ENVS)[number];
export const KvitbitEnvSchema = Schema.Literals(KVITBIT_ENVS);

/** Canonical deploy stages in Alchemy / CI. */
export const DEPLOY_STAGES = ["prod", "staging"] as const;
export type KvitbitStage = (typeof DEPLOY_STAGES)[number];
export const KvitbitStageSchema = Schema.Literals(DEPLOY_STAGES);

/** Canonical Alchemy deploy stack targets (replaces the 6 retired bootstrap boolean flags). */
export const DEPLOY_STACKS = ["foundation", "workload"] as const;
export type DeployStack = (typeof DEPLOY_STACKS)[number];
export const DeployStackSchema = Schema.Literals(DEPLOY_STACKS);

/** Canonical email transport modes (input domain, including forbidden `disabled`). */
export const EMAIL_MODES = [
  "resend",
  "smtp",
  "resend+smtp",
  "capture",
  "console",
  "disabled",
] as const;
export type EmailMode = (typeof EMAIL_MODES)[number];
export const EmailModeSchema = Schema.Literals(EMAIL_MODES);

export const PROD_EMAIL_MODES = ["resend", "smtp", "resend+smtp"] as const;
export type ProdEmailMode = (typeof PROD_EMAIL_MODES)[number];

export const RESOLVED_EMAIL_MODES = [
  "resend",
  "smtp",
  "resend+smtp",
  "capture",
  "console",
] as const;
export type ResolvedEmailMode = (typeof RESOLVED_EMAIL_MODES)[number];

/** Canonical blob storage drivers. */
export const BLOB_DRIVERS = ["gcs", "local"] as const;
export type BlobDriver = (typeof BLOB_DRIVERS)[number];
export const BlobDriverSchema = Schema.Literals(BLOB_DRIVERS);

/** Canonical HTTP bot protection modes (input domain, including forbidden `disabled`). */
export const BOT_PROTECTION_MODES = ["altcha", "none", "disabled"] as const;
export type BotProtectionMode = (typeof BOT_PROTECTION_MODES)[number];
export const BotProtectionModeSchema = Schema.Literals(BOT_PROTECTION_MODES);

export const PROD_BOT_PROTECTION_MODES = ["altcha"] as const;

export const RESOLVED_BOT_PROTECTION_MODES = ["altcha", "none"] as const;
export type ResolvedBotProtectionMode = (typeof RESOLVED_BOT_PROTECTION_MODES)[number];

/** Canonical push transport modes (ADR-0010). */
export const PUSH_MODES = [
  "disabled",
  "console",
  "capture",
  "fcm",
  "web-push",
  "fcm+web-push",
] as const;
export type PushMode = (typeof PUSH_MODES)[number];
export const PushModeSchema = Schema.Literals(PUSH_MODES);

export const PROD_PUSH_MODES = ["disabled", "fcm", "web-push", "fcm+web-push"] as const;
export const ALCHEMY_PROD_PUSH_MODES = ["disabled", "fcm"] as const;

/** Canonical outbound webhook delivery modes (ADR-0011). */
export const WEBHOOK_MODES = ["disabled", "console", "capture", "http"] as const;
export type WebhookMode = (typeof WEBHOOK_MODES)[number];
export const WebhookModeSchema = Schema.Literals(WEBHOOK_MODES);

export const PROD_WEBHOOK_MODES = ["disabled", "http"] as const;

/** Canonical edge providers. */
export const EDGE_PROVIDERS = ["gcp", "cloudflare"] as const;
export type EdgeProvider = (typeof EDGE_PROVIDERS)[number];
export const EdgeProviderSchema = Schema.Literals(EDGE_PROVIDERS);

/** Canonical runtime server workloads. */
export const SERVER_WORKLOADS = ["server", "worker"] as const;
export type ServerWorkload = (typeof SERVER_WORKLOADS)[number];

/** Canonical Effect Cluster runner modes. */
export const RUNNER_MODES = ["single", "cluster"] as const;
export type RunnerMode = (typeof RUNNER_MODES)[number];
export const RunnerModeSchema = Schema.Literals(RUNNER_MODES);

/**
 * Explicit Postgres connection roles splitting the overloaded `DATABASE_URL` / `DATABASE_URL_UNPOOLED`
 * conventions across server, worker, and migrations:
 * - `APP_POOL`: pooled DML runtime connection for the HTTP server (`KVITBIT_DB_APP_POOL_URL`, legacy `DATABASE_URL`).
 * - `APP_DIRECT_LISTEN`: direct DML runtime connection for cluster HTTP `LISTEN` (`KVITBIT_DB_APP_DIRECT_LISTEN_URL`, legacy `SERVER_DATABASE_URL_DIRECT`).
 * - `RUNNER_DIRECT`: direct DML runtime connection for standalone cluster workers (`KVITBIT_DB_RUNNER_DIRECT_URL`, legacy `DATABASE_URL_UNPOOLED`).
 * - `MIGRATION_OWNER`: direct owner-role connection for schema migrations only (`KVITBIT_DB_MIGRATION_OWNER_URL`, legacy `DATABASE_URL_UNPOOLED`).
 */
export const DATABASE_ROLES = [
  "APP_POOL",
  "APP_DIRECT_LISTEN",
  "RUNNER_DIRECT",
  "MIGRATION_OWNER",
] as const;
export type DatabaseRole = (typeof DATABASE_ROLES)[number];
export const DatabaseRoleSchema = Schema.Literals(DATABASE_ROLES);

export const DATABASE_ROLE_ENV_VARS = {
  APP_POOL: "KVITBIT_DB_APP_POOL_URL",
  APP_DIRECT_LISTEN: "KVITBIT_DB_APP_DIRECT_LISTEN_URL",
  RUNNER_DIRECT: "KVITBIT_DB_RUNNER_DIRECT_URL",
  MIGRATION_OWNER: "KVITBIT_DB_MIGRATION_OWNER_URL",
} as const satisfies Record<DatabaseRole, string>;

export const LEGACY_DATABASE_ROLE_ENV_VARS = {
  APP_POOL: "DATABASE_URL",
  APP_DIRECT_LISTEN: "SERVER_DATABASE_URL_DIRECT",
  RUNNER_DIRECT: "DATABASE_URL_UNPOOLED",
  MIGRATION_OWNER: "DATABASE_URL_UNPOOLED",
} as const satisfies Record<DatabaseRole, string>;

export const FORBIDDEN_OPT_OUT_ENV_VARS = [
  "KVITBIT_PREVIEW_DISABLE_EMAIL",
  "KVITBIT_PREVIEW_DISABLE_BLOB",
  "KVITBIT_PREVIEW_DISABLE_BOT_PROTECTION",
  "KVITBIT_DISABLE_EMAIL",
  "KVITBIT_DISABLE_BLOB",
  "KVITBIT_DISABLE_BLOBS",
  "KVITBIT_DISABLE_BOT_PROTECTION",
  "KVITBIT_DISABLE_ORIGIN_CHECK",
  "KVITBIT_ALLOW_LOCAL_BLOBS",
] as const;

export const PUSH_ENV_VARS = [
  "KVITBIT_PUSH_MODE",
  "KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY",
  "KVITBIT_FCM_SERVICE_ACCOUNT_JSON",
  "KVITBIT_FCM_PROJECT_ID",
  "KVITBIT_VAPID_PUBLIC_KEY",
  "KVITBIT_VAPID_PRIVATE_KEY",
  "KVITBIT_VAPID_SUBJECT",
] as const;

export const WEBHOOK_ENV_VARS = [
  "KVITBIT_WEBHOOK_MODE",
  "KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY",
] as const;

export const BANK_MAIL_ENV_VARS = [
  "KVITBIT_BANK_MAIL_DOMAIN",
  "KVITBIT_BANK_MAIL_WEBHOOK_SECRET",
] as const;

export const isKvitbitEnv = Schema.is(KvitbitEnvSchema);
export const isKvitbitStage = Schema.is(KvitbitStageSchema);
export const isDeployStack = Schema.is(DeployStackSchema);
export const isEmailMode = Schema.is(EmailModeSchema);
export const isProdEmailMode = Schema.is(Schema.Literals(PROD_EMAIL_MODES));
export const isBlobDriver = Schema.is(BlobDriverSchema);
export const isBotProtectionMode = Schema.is(BotProtectionModeSchema);
export const isProdBotProtectionMode = Schema.is(Schema.Literals(PROD_BOT_PROTECTION_MODES));
export const isPushMode = Schema.is(PushModeSchema);
export const isProdPushMode = Schema.is(Schema.Literals(PROD_PUSH_MODES));
export const isAlchemyProdPushMode = Schema.is(Schema.Literals(ALCHEMY_PROD_PUSH_MODES));
export const isWebhookMode = Schema.is(WebhookModeSchema);
export const isProdWebhookMode = Schema.is(Schema.Literals(PROD_WEBHOOK_MODES));
export const isEdgeProvider = Schema.is(EdgeProviderSchema);
