/**
 * Preflight & deploy-variable validation for GCP Alchemy deploys
 * (`.github/workflows/deploy.yml` and `infra/alchemy/src/config.ts`).
 *
 * Consumes canonical typed-mode literals, validators, and opt-out guards from
 * `@kvitbit/config-contract` and models deployment targets as Alchemy 2.0's two native stacks
 * (`foundation` vs. `workload`) rather than mutually exclusive bootstrap boolean flags.
 */

import {
  ALCHEMY_PROD_PUSH_MODES,
  BLOB_DRIVERS,
  type BlobDriver,
  BOT_PROTECTION_MODES,
  type BotProtectionMode,
  EMAIL_MODES,
  type EmailMode,
  FORBIDDEN_OPT_OUT_ENV_VARS,
  findForbiddenOptOutFlag,
  isAlchemyProdPushMode,
  isBlobDriver,
  isBotProtectionMode,
  isEmailMode,
  isForbiddenOptOutPrefixKey,
  isProdBotProtectionMode,
  isProdEmailMode,
  isPushMode,
  isValidDomain,
  isValidEmailFrom,
  PROD_BOT_PROTECTION_MODES,
  PROD_EMAIL_MODES,
  PROD_WEBHOOK_MODES,
  PUSH_MODES,
  type PushMode,
  parseCsvDomainList,
  parseOptionalBoolean,
  trimOptional,
  validateOriginUrl,
  WEBHOOK_MODES,
  type WebhookMode,
} from "@kvitbit/config-contract";
import * as Arr from "effect/Array";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

export {
  ALCHEMY_PROD_PUSH_MODES,
  BLOB_DRIVERS,
  type BlobDriver,
  BOT_PROTECTION_MODES,
  type BotProtectionMode,
  EMAIL_MODES,
  type EmailMode,
  FORBIDDEN_OPT_OUT_ENV_VARS,
  findForbiddenOptOutFlag,
  isAlchemyProdPushMode,
  isBlobDriver,
  isBotProtectionMode,
  isEmailMode,
  isForbiddenOptOutPrefixKey,
  isProdBotProtectionMode,
  isProdEmailMode,
  isPushMode,
  isValidDomain,
  isValidEmailFrom,
  PROD_BOT_PROTECTION_MODES,
  PROD_EMAIL_MODES,
  PROD_WEBHOOK_MODES as ALCHEMY_PROD_WEBHOOK_MODES,
  PUSH_MODES,
  type PushMode,
  parseCsvDomainList,
  parseOptionalBoolean,
  trimOptional,
  validateOriginUrl,
  WEBHOOK_MODES,
  type WebhookMode,
};

export const isWebhookMode = Schema.is(Schema.Literals(WEBHOOK_MODES));
export const isAlchemyProdWebhookMode = Schema.is(Schema.Literals(PROD_WEBHOOK_MODES));

const digitsOnlyPattern = /^\d+$/;
const cloudflareAccountIdPattern = /^[a-f0-9]{32}$/i;

export const DEPLOY_STAGES = ["prod", "staging"] as const;

/** Native Alchemy 2.0 stack targets (`foundation.run.ts` vs `alchemy.run.ts`). */
export const DEPLOY_STACKS = ["foundation", "workload"] as const;
export type DeployStack = (typeof DEPLOY_STACKS)[number];

/** Alias kept for deploy-config parity checks. */
export { DEPLOY_STACKS as DEPLOY_MODES };

export const SECRET_FLAG_ENV_VARS = [
  "KVITBIT_ENABLE_RESEND_SECRET",
  "KVITBIT_ENABLE_SMTP_SECRET",
  "KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET",
  "KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET",
  "KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET",
  "KVITBIT_ENABLE_TURBO_CACHE",
  "KVITBIT_ENABLE_SECRETS_KEYS_SECRET",
  "KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET",
] as const;
type SecretFlagEnvVar = (typeof SECRET_FLAG_ENV_VARS)[number];

export const REQUIRED_GCP_VARS = [
  "GCP_PROJECT_ID",
  "GCP_PROJECT_NUMBER",
  "GCP_REGION",
  "GCP_ZONE",
  "GCP_WORKLOAD_IDENTITY_PROVIDER",
  "GCP_DEPLOYER_SERVICE_ACCOUNT",
  "ALCHEMY_STATE_BUCKET",
] as const;

const LEGACY_BOOTSTRAP_FLAGS = [
  "BOOTSTRAP_FOUNDATION",
  "BOOTSTRAP_FEEDBACK_SECRET",
  "BOOTSTRAP_ALTCHA_SECRET",
  "BOOTSTRAP_RESEND_SECRET",
  "BOOTSTRAP_TURBO_CACHE_SECRET",
  "BOOTSTRAP_MOBILE_SIGNING_KEY_SECRET",
] as const;

type DeployPreflightSuccess = {
  readonly ok: true;
  readonly stack: DeployStack;
  readonly deployMode: DeployStack;
  readonly normalizedBooleans: Readonly<Record<SecretFlagEnvVar, boolean>>;
};

type DeployPreflightFailure = {
  readonly ok: false;
  readonly field: string;
  readonly message: string;
};

export type DeployPreflightResult = DeployPreflightSuccess | DeployPreflightFailure;

const failPreflight = (field: string, message: string): DeployPreflightFailure => ({
  ok: false,
  field,
  message,
});

type DeployEnv = Readonly<Record<string, string | undefined>>;
type SecretFlags = Record<SecretFlagEnvVar, boolean>;

const parseDeployStack = (
  env: DeployEnv,
): DeployPreflightFailure | { readonly ok: true; readonly stack: DeployStack } => {
  for (const legacy of LEGACY_BOOTSTRAP_FLAGS) {
    if (trimOptional(env[legacy]) !== undefined) {
      return failPreflight(
        legacy,
        `${legacy} has been retired; select KVITBIT_DEPLOY_STACK=foundation or workload instead.`,
      );
    }
  }
  const raw = trimOptional(env["KVITBIT_DEPLOY_STACK"]) ?? "workload";
  if (raw !== "foundation" && raw !== "workload") {
    return failPreflight(
      "KVITBIT_DEPLOY_STACK",
      `Expected 'foundation' or 'workload' (got '${raw}').`,
    );
  }
  return { ok: true, stack: raw };
};

/** Pure validator run by the deploy workflow before authenticating to GCP. */
export const validateDeployPreflight = (env: DeployEnv): DeployPreflightResult => {
  const stage = trimOptional(env["KVITBIT_STAGE"]);
  if (stage !== "prod") {
    return failPreflight(
      "KVITBIT_STAGE",
      `deploy.yml is strictly production-only until an isolated staging environment exists (got KVITBIT_STAGE=${env["KVITBIT_STAGE"] ?? ""})`,
    );
  }

  const stackCheck = parseDeployStack(env);
  if (!stackCheck.ok) return stackCheck;

  const invalidProject = validateGcpVars(env);
  if (invalidProject !== undefined) return invalidProject;

  const secrets = parseSecretFlags(env);
  if (!secrets.ok) return secrets;
  const normalizedBooleans = secrets.value;

  const invalidOptOut = validateOptOutFlags(env);
  if (invalidOptOut !== undefined) return invalidOptOut;

  const modes = validateProductionModes(env);
  if (!modes.ok) return modes;

  const preStack =
    validateSecretsKeyring(env, normalizedBooleans) ?? validateBankMail(env, normalizedBooleans);
  if (preStack !== undefined) return preStack;

  const edgeProvider = trimOptional(env["KVITBIT_EDGE_PROVIDER"]);
  if (edgeProvider !== undefined && edgeProvider !== "gcp" && edgeProvider !== "cloudflare") {
    return failPreflight("KVITBIT_EDGE_PROVIDER", "Expected gcp or cloudflare.");
  }

  if (stackCheck.stack === "foundation") {
    return {
      ok: true,
      stack: "foundation",
      deployMode: "foundation",
      normalizedBooleans,
    };
  }

  return (
    validateProductionResources(env) ??
    validateCloudflarePreflight(env, edgeProvider) ??
    validateProductionSecrets(modes.emailMode, normalizedBooleans) ?? {
      ok: true,
      stack: "workload",
      deployMode: "workload",
      normalizedBooleans,
    }
  );
};

const validateGcpVars = (env: DeployEnv): DeployPreflightFailure | undefined => {
  for (const name of REQUIRED_GCP_VARS) {
    if (trimOptional(env[name]) === undefined) {
      return failPreflight(name, `Missing required repository variable: ${name}`);
    }
  }

  const projectId = trimOptional(env["GCP_PROJECT_ID"]) ?? "";
  const projectNumber = trimOptional(env["GCP_PROJECT_NUMBER"]) ?? "";
  const region = trimOptional(env["GCP_REGION"]) ?? "";
  const zone = trimOptional(env["GCP_ZONE"]) ?? "";
  const deployerSa = trimOptional(env["GCP_DEPLOYER_SERVICE_ACCOUNT"]) ?? "";

  if (!digitsOnlyPattern.test(projectNumber)) {
    return failPreflight(
      "GCP_PROJECT_NUMBER",
      `GCP_PROJECT_NUMBER must be numeric (got '${projectNumber}')`,
    );
  }
  if (!Str.startsWith(`${region}-`)(zone)) {
    return failPreflight("GCP_ZONE", `GCP_ZONE '${zone}' must belong to GCP_REGION '${region}'`);
  }
  if (!Str.endsWith(`@${projectId}.iam.gserviceaccount.com`)(deployerSa)) {
    return failPreflight(
      "GCP_DEPLOYER_SERVICE_ACCOUNT",
      `GCP_DEPLOYER_SERVICE_ACCOUNT must belong to ${projectId}`,
    );
  }
  return undefined;
};

const parseSecretFlags = (
  env: DeployEnv,
): DeployPreflightFailure | { readonly ok: true; readonly value: SecretFlags } => {
  const normalizedBooleans: Record<SecretFlagEnvVar, boolean> = EffectRecord.fromEntries(
    Arr.map(SECRET_FLAG_ENV_VARS, (flag) => [flag, false] as const),
  );
  for (const flag of SECRET_FLAG_ENV_VARS) {
    const parsed = parseOptionalBoolean(env[flag], false);
    if (!parsed.ok) {
      return failPreflight(flag, `Invalid boolean value for ${flag}: ${parsed.reason}`);
    }
    normalizedBooleans[flag] = parsed.value;
  }
  return { ok: true, value: normalizedBooleans };
};

const validateOptOutFlags = (env: DeployEnv): DeployPreflightFailure | undefined => {
  const forbiddenFlag = findForbiddenOptOutFlag(env);
  if (forbiddenFlag !== undefined) {
    return failPreflight(
      forbiddenFlag,
      `Opt-out flag ${forbiddenFlag} is forbidden in production deploys.`,
    );
  }
  const repoVarsJson = trimOptional(env["KVITBIT_REPO_VARS_JSON"]);
  return repoVarsJson === undefined ? undefined : validateRepositoryOptOutFlags(repoVarsJson);
};

const validateRepositoryOptOutFlags = (
  repoVarsJson: string,
): DeployPreflightFailure | undefined => {
  const decoded = Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(repoVarsJson);
  if (Result.isFailure(decoded)) {
    return failPreflight(
      "KVITBIT_REPO_VARS_JSON",
      "KVITBIT_REPO_VARS_JSON must be a valid JSON object.",
    );
  }
  const parsedVars = decoded.success;
  if (!Schema.is(Schema.JsonObject)(parsedVars)) {
    return failPreflight("KVITBIT_REPO_VARS_JSON", "KVITBIT_REPO_VARS_JSON must be a JSON object.");
  }
  const repoVarsMap: Record<string, string | undefined> = {};
  for (const [k, v] of EffectRecord.toEntries(parsedVars)) {
    if (v !== null && v !== undefined) {
      repoVarsMap[k] = String(v);
    }
  }
  const forbiddenRepoVar = findForbiddenOptOutFlag(repoVarsMap);
  if (forbiddenRepoVar !== undefined) {
    return failPreflight(
      forbiddenRepoVar,
      `Opt-out repository variable ${forbiddenRepoVar} is forbidden in production deploys.`,
    );
  }
  return undefined;
};

const validateProductionModes = (
  env: DeployEnv,
): DeployPreflightFailure | { readonly ok: true; readonly emailMode: EmailMode | undefined } => {
  const kvitbitEnv = trimOptional(env["KVITBIT_ENV"]);
  if (kvitbitEnv !== undefined && kvitbitEnv !== "production") {
    return failPreflight(
      "KVITBIT_ENV",
      `Non-production KVITBIT_ENV='${kvitbitEnv}' is forbidden in production deploys.`,
    );
  }

  const emailMode = trimOptional(env["KVITBIT_EMAIL_MODE"]);
  if (emailMode !== undefined && !isProdEmailMode(emailMode)) {
    return failPreflight(
      "KVITBIT_EMAIL_MODE",
      `Non-production or invalid KVITBIT_EMAIL_MODE='${emailMode}' is forbidden in production deploys (expected resend, smtp, or resend+smtp).`,
    );
  }

  const blobDriver = trimOptional(env["KVITBIT_BLOB_DRIVER"]);
  if (blobDriver !== undefined && blobDriver !== "gcs") {
    return failPreflight(
      "KVITBIT_BLOB_DRIVER",
      `Non-production or invalid KVITBIT_BLOB_DRIVER='${blobDriver}' is forbidden in production deploys (expected gcs).`,
    );
  }

  const botProtectionMode = trimOptional(env["KVITBIT_BOT_PROTECTION_MODE"]);
  if (botProtectionMode !== undefined && !isProdBotProtectionMode(botProtectionMode)) {
    return failPreflight(
      "KVITBIT_BOT_PROTECTION_MODE",
      `Non-production or invalid KVITBIT_BOT_PROTECTION_MODE='${botProtectionMode}' is forbidden in production deploys (expected altcha).`,
    );
  }

  const pushMode = trimOptional(env["KVITBIT_PUSH_MODE"]);
  if (pushMode !== undefined && !isAlchemyProdPushMode(pushMode)) {
    return failPreflight(
      "KVITBIT_PUSH_MODE",
      `Unsupported or non-production KVITBIT_PUSH_MODE='${pushMode}' in GCP production deploys (expected disabled or fcm).`,
    );
  }

  const webhookMode = trimOptional(env["KVITBIT_WEBHOOK_MODE"]);
  if (webhookMode !== undefined && !isAlchemyProdWebhookMode(webhookMode)) {
    return failPreflight(
      "KVITBIT_WEBHOOK_MODE",
      `Unsupported or non-production KVITBIT_WEBHOOK_MODE='${webhookMode}' in GCP production deploys (expected disabled or http).`,
    );
  }
  return { ok: true, emailMode };
};

const validateProductionResources = (env: DeployEnv): DeployPreflightFailure | undefined => {
  const originCheck = validateOriginUrl(env["APP_ORIGIN"], { requireHttpsNonLocalhost: true });
  if (!originCheck.ok) {
    return failPreflight("APP_ORIGIN", `Invalid production APP_ORIGIN: ${originCheck.reason}`);
  }

  if (!isValidEmailFrom(env["EMAIL_FROM"])) {
    return failPreflight(
      "EMAIL_FROM",
      `Production deploys require a valid EMAIL_FROM address (got '${env["EMAIL_FROM"] ?? ""}')`,
    );
  }

  const edgeDomains = parseCsvDomainList(env["KVITBIT_EDGE_DOMAINS"]);
  if (edgeDomains.length === 0) {
    return failPreflight(
      "KVITBIT_EDGE_DOMAINS",
      "Production deploys require at least one domain in KVITBIT_EDGE_DOMAINS.",
    );
  }
  for (const domain of edgeDomains) {
    if (!isValidDomain(domain)) {
      return failPreflight(
        "KVITBIT_EDGE_DOMAINS",
        `Invalid domain in KVITBIT_EDGE_DOMAINS: '${domain}'`,
      );
    }
  }
  return undefined;
};

const validateCloudflarePreflight = (
  env: DeployEnv,
  provider: string | undefined,
): DeployPreflightFailure | undefined => {
  if (provider !== "cloudflare") return undefined;
  if (!cloudflareAccountIdPattern.test(trimOptional(env["CLOUDFLARE_ACCOUNT_ID"]) ?? "")) {
    return failPreflight("CLOUDFLARE_ACCOUNT_ID", "Cloudflare requires a 32-character account ID.");
  }
  if (trimOptional(env["CLOUDFLARE_API_TOKEN"]) === undefined) {
    return failPreflight("CLOUDFLARE_API_TOKEN", "Cloudflare requires an API token.");
  }
  const origin = validateOriginUrl(env["APP_ORIGIN"], { requireHttpsNonLocalhost: true });
  const domains = parseCsvDomainList(env["KVITBIT_EDGE_DOMAINS"]);
  if (!(origin.ok && domains.includes(new URL(origin.origin).hostname))) {
    return failPreflight(
      "APP_ORIGIN",
      "Cloudflare requires an HTTPS APP_ORIGIN on an edge domain.",
    );
  }
  return undefined;
};

const validateSecretsKeyring = (
  env: DeployEnv,
  normalizedBooleans: SecretFlags,
): DeployPreflightFailure | undefined =>
  normalizedBooleans.KVITBIT_ENABLE_SECRETS_KEYS_SECRET &&
  trimOptional(env["KVITBIT_SECRETS_ACTIVE_KID"]) === undefined
    ? failPreflight(
        "KVITBIT_SECRETS_ACTIVE_KID",
        "KVITBIT_ENABLE_SECRETS_KEYS_SECRET=true requires the KVITBIT_SECRETS_ACTIVE_KID repository variable.",
      )
    : undefined;

const validateBankMail = (
  env: DeployEnv,
  normalizedBooleans: SecretFlags,
): DeployPreflightFailure | undefined => {
  const domain = trimOptional(env["KVITBIT_BANK_MAIL_DOMAIN"]);
  const enableSecret = normalizedBooleans.KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET;
  if (domain === undefined && !enableSecret) return undefined;
  if (domain === undefined) {
    return failPreflight(
      "KVITBIT_BANK_MAIL_DOMAIN",
      "KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET=true requires KVITBIT_BANK_MAIL_DOMAIN.",
    );
  }
  if (!isValidDomain(domain)) {
    return failPreflight(
      "KVITBIT_BANK_MAIL_DOMAIN",
      `Invalid domain in KVITBIT_BANK_MAIL_DOMAIN: '${domain}'`,
    );
  }
  if (!enableSecret) {
    return failPreflight(
      "KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET",
      "KVITBIT_BANK_MAIL_DOMAIN requires KVITBIT_ENABLE_BANK_MAIL_WEBHOOK_SECRET=true.",
    );
  }
  return undefined;
};

const validateProductionSecrets = (
  emailMode: EmailMode | undefined,
  normalizedBooleans: SecretFlags,
): DeployPreflightFailure | undefined => {
  const enableResend = normalizedBooleans.KVITBIT_ENABLE_RESEND_SECRET;
  const enableSmtp = normalizedBooleans.KVITBIT_ENABLE_SMTP_SECRET;
  if (!(enableResend || enableSmtp)) {
    return failPreflight(
      "KVITBIT_ENABLE_RESEND_SECRET",
      "Production deploys require at least one real email provider secret enabled (KVITBIT_ENABLE_RESEND_SECRET=true and/or KVITBIT_ENABLE_SMTP_SECRET=true).",
    );
  }
  if ((emailMode === "resend" || emailMode === "resend+smtp") && !enableResend) {
    return failPreflight(
      "KVITBIT_ENABLE_RESEND_SECRET",
      `KVITBIT_EMAIL_MODE=${emailMode} requires KVITBIT_ENABLE_RESEND_SECRET=true.`,
    );
  }
  if ((emailMode === "smtp" || emailMode === "resend+smtp") && !enableSmtp) {
    return failPreflight(
      "KVITBIT_ENABLE_SMTP_SECRET",
      `KVITBIT_EMAIL_MODE=${emailMode} requires KVITBIT_ENABLE_SMTP_SECRET=true.`,
    );
  }
  if (!normalizedBooleans.KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET) {
    return failPreflight(
      "KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET",
      "Production deploys require KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET=true so Cloud Run receives ALTCHA_HMAC_KEY.",
    );
  }
  return undefined;
};
