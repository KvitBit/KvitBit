import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const digitsOnlyPattern = /^\d+$/;
const normalizedPattern = /\.+$/;
const validateOriginUrlImplPattern = /^\/*$/;
const isValidEmailFromPattern = /[\r\n]/;
const bracketMatchPattern = /^[^<>]*<([^<>]+)>$/;

/**
 * Pure, zero-dependency preflight & shared config validation helpers for GCP Alchemy deploys
 * (`.github/workflows/deploy.yml` and `infra/alchemy/src/config.ts`).
 *
 * Intentionally imports zero third-party packages so `.github/workflows/deploy.yml` can execute
 * `bun infra/alchemy/src/preflight-cli.ts` immediately after checkout/setup-bun, before
 * `bun install`, GCP OIDC auth, Docker build, or database migrations.
 */

export const DEPLOY_STAGES = ["prod", "staging"] as const;

const EMAIL_MODES = ["resend", "smtp", "resend+smtp", "capture", "console", "disabled"] as const;
export type EmailMode = (typeof EMAIL_MODES)[number];

const PROD_EMAIL_MODES = ["resend", "smtp", "resend+smtp"] as const;

const BLOB_DRIVERS = ["gcs", "local"] as const;
export type BlobDriver = (typeof BLOB_DRIVERS)[number];

export const BOT_PROTECTION_MODES = ["altcha", "none", "disabled"] as const;
export type BotProtectionMode = (typeof BOT_PROTECTION_MODES)[number];

export const PROD_BOT_PROTECTION_MODES = ["altcha"] as const;

export const PUSH_MODES = [
  "disabled",
  "console",
  "capture",
  "fcm",
  "web-push",
  "fcm+web-push",
] as const;
export type PushMode = (typeof PUSH_MODES)[number];

export const ALCHEMY_PROD_PUSH_MODES = ["disabled", "fcm"] as const;

export const WEBHOOK_MODES = ["disabled", "console", "capture", "http"] as const;
export type WebhookMode = (typeof WEBHOOK_MODES)[number];

export const ALCHEMY_PROD_WEBHOOK_MODES = ["disabled", "http"] as const;

export const DEPLOY_MODES = [
  "normal",
  "bootstrap_foundation",
  "bootstrap_feedback_secret",
  "bootstrap_altcha_secret",
  "bootstrap_resend_secret",
  "bootstrap_turbo_cache_secret",
  "bootstrap_mobile_signing_key_secret",
] as const;
type DeployMode = (typeof DEPLOY_MODES)[number];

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

const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const IPV4_LOOPBACK_PATTERN =
  /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const IPV4_ADDR_PATTERN = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_HEXTET_PATTERN = /^[0-9a-f]{1,4}$/;
const EMAIL_LOCAL_ATOM = "[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+";
const EMAIL_ADDR_PATTERN = new RegExp(
  `^${EMAIL_LOCAL_ATOM}(?:\\.${EMAIL_LOCAL_ATOM})*@(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?\\.)+(?:[a-zA-Z]{2,63}|xn--[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,57}[a-zA-Z0-9])?)$`,
);
const FORBIDDEN_OPT_OUT_PATTERN = /^KVITBIT_(?:PREVIEW_)?DISABLE_/;

const parseIpv6Words = (raw: string): ReadonlyArray<number> | undefined => {
  const withoutZone = Str.split(raw, "%")[0] ?? raw;
  if (!Str.includes(":")(withoutZone)) return undefined;
  const halves = Str.split(withoutZone, "::");
  if (halves.length > 2) return undefined;

  if (halves.length === 1) {
    const words = parseIpv6Side(halves[0] ?? "", true);
    return words !== undefined && words.length === 8 ? words : undefined;
  }
  const left = parseIpv6Side(halves[0] ?? "", false);
  const right = parseIpv6Side(halves[1] ?? "", true);
  if (left === undefined || right === undefined) return undefined;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return undefined;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
};

const parseIpv6Side = (side: string, allowIpv4Tail: boolean): Array<number> | undefined => {
  if (side === "") return [];
  const parts = Str.split(side, ":");
  const words: Array<number> = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (Str.includes(".")(part)) {
      if (!allowIpv4Tail || i !== parts.length - 1 || !IPV4_ADDR_PATTERN.test(part)) {
        return undefined;
      }
      const octets = Arr.map(Str.split(part, "."), (o) => Number.parseInt(o, 10));
      words.push(((octets[0] ?? 0) << 8) | (octets[1] ?? 0));
      words.push(((octets[2] ?? 0) << 8) | (octets[3] ?? 0));
    } else {
      if (!IPV6_HEXTET_PATTERN.test(part)) return undefined;
      words.push(Number.parseInt(part, 16));
    }
  }
  return words;
};

const isLoopbackOrUnspecifiedIpv6 = (words: ReadonlyArray<number>): boolean => {
  const w0 = words[0] ?? 0;
  const w1 = words[1] ?? 0;
  const w2 = words[2] ?? 0;
  const w3 = words[3] ?? 0;
  const w4 = words[4] ?? 0;
  const w5 = words[5] ?? 0;
  const w6 = words[6] ?? 0;
  const w7 = words[7] ?? 0;
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0 && w6 === 0) {
    return w7 === 0 || w7 === 1;
  }
  const embeddedLoopbackOrUnspecified = w6 >> 8 === 127 || (w6 === 0 && w7 === 0);
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0xffff) {
    return embeddedLoopbackOrUnspecified;
  }
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return embeddedLoopbackOrUnspecified;
  }
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0xffff && w5 === 0) {
    return embeddedLoopbackOrUnspecified;
  }
  return false;
};

const trimOptional = (raw: string | undefined): string | undefined => {
  if (raw === undefined) return undefined;
  const trimmed = Str.trim(raw);
  return trimmed.length > 0 ? trimmed : undefined;
};

export const isValidDomain = (domain: string): boolean => {
  const normalized = Str.toLowerCase(Str.trim(domain));
  if (!DOMAIN_PATTERN.test(normalized) || normalized.length > 253) {
    return false;
  }
  const labels: ReadonlyArray<string> = Str.split(normalized, ".");
  if (Arr.some(labels, (label) => label.length > 63)) {
    return false;
  }
  return !digitsOnlyPattern.test(labels[labels.length - 1] ?? "");
};

const isLocalhostHostname = (hostname: string): boolean => {
  const normalized = Str.replace(
    normalizedPattern,
    "",
  )(Str.toLowerCase(Str.trim(Str.replace(/^\[|\]$/g, "")(hostname))));
  if (
    normalized === "localhost" ||
    Str.endsWith(".localhost")(normalized) ||
    normalized === "localhost.localdomain" ||
    normalized === "0.0.0.0" ||
    IPV4_LOOPBACK_PATTERN.test(normalized)
  ) {
    return true;
  }
  const ipv6Words = parseIpv6Words(normalized);
  return ipv6Words !== undefined && isLoopbackOrUnspecifiedIpv6(ipv6Words);
};

const validateOriginUrlImpl = (
  raw: string | undefined,
  options: { readonly requireHttpsNonLocalhost: boolean },
):
  | { readonly ok: true; readonly origin: string }
  | { readonly ok: false; readonly reason: string } => {
  const trimmed = trimOptional(raw);
  if (trimmed === undefined) {
    return { ok: false, reason: "must be explicitly set" };
  }
  const parsed = URL.parse(trimmed);
  if (parsed === null) {
    return { ok: false, reason: `invalid URL '${trimmed}'` };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, reason: `must use http or https protocol (got '${parsed.protocol}')` };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "must not contain credentials" };
  }
  if (
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !validateOriginUrlImplPattern.test(parsed.pathname)
  ) {
    return {
      ok: false,
      reason: `must be an origin without path, query, or fragment (got '${trimmed}')`,
    };
  }
  if (options.requireHttpsNonLocalhost) {
    if (parsed.protocol !== "https:") {
      return { ok: false, reason: `production origin must use https (got '${parsed.origin}')` };
    }
    if (isLocalhostHostname(parsed.hostname)) {
      return {
        ok: false,
        reason: `production origin must not point to localhost or loopback (got '${parsed.origin}')`,
      };
    }
  }
  return { ok: true, origin: parsed.origin };
};

export const validateOriginUrl: {
  (options: {
    readonly requireHttpsNonLocalhost: boolean;
  }): (
    raw: string | undefined,
  ) =>
    | { readonly ok: true; readonly origin: string }
    | { readonly ok: false; readonly reason: string };
  (
    raw: string | undefined,
    options: { readonly requireHttpsNonLocalhost: boolean },
  ):
    | { readonly ok: true; readonly origin: string }
    | { readonly ok: false; readonly reason: string };
} = Fn.dual(2, validateOriginUrlImpl);

export const isValidEmailFrom = (raw: string | undefined): boolean => {
  const trimmed = trimOptional(raw);
  if (trimmed === undefined || isValidEmailFromPattern.test(trimmed)) {
    return false;
  }
  const bracketMatch = bracketMatchPattern.exec(trimmed);
  const address = Str.trim(bracketMatch?.[1] ?? trimmed);
  if (address.length > 254) {
    return false;
  }
  const atIndex = Option.getOrElse(Str.indexOf("@")(address), () => -1);
  if (atIndex <= 0 || atIndex > 64) {
    return false;
  }
  const domain = Str.slice(atIndex + 1)(address);
  if (domain.length > 253) {
    return false;
  }
  const labels = Str.split(domain, ".");
  if (labels.length < 2 || Arr.some(labels, (label) => label.length === 0 || label.length > 63)) {
    return false;
  }
  return EMAIL_ADDR_PATTERN.test(address);
};

const parseOptionalBooleanImpl = (
  raw: string | undefined,
  defaultValue: boolean,
):
  | { readonly ok: true; readonly value: boolean }
  | { readonly ok: false; readonly reason: string } => {
  const trimmed = trimOptional(raw);
  if (trimmed === undefined) {
    return { ok: true, value: defaultValue };
  }
  const normalized = Str.toLowerCase(trimmed);
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
    return { ok: true, value: true };
  }
  if (normalized === "false" || normalized === "0" || normalized === "no" || normalized === "off") {
    return { ok: true, value: false };
  }
  return {
    ok: false,
    reason: `expected boolean ('true'/'1'/'yes'/'on' or 'false'/'0'/'no'/'off'), got '${raw ?? ""}'`,
  };
};

export const parseOptionalBoolean: {
  (
    defaultValue: boolean,
  ): (
    raw: string | undefined,
  ) =>
    | { readonly ok: true; readonly value: boolean }
    | { readonly ok: false; readonly reason: string };
  (
    raw: string | undefined,
    defaultValue: boolean,
  ):
    | { readonly ok: true; readonly value: boolean }
    | { readonly ok: false; readonly reason: string };
} = Fn.dual(2, parseOptionalBooleanImpl);

export const parseCsvDomainList = (raw: string | undefined): ReadonlyArray<string> => {
  const trimmed = trimOptional(raw);
  if (trimmed === undefined) return [];
  return Arr.filter(
    Arr.map(Str.split(trimmed, ","), (part) => Str.toLowerCase(Str.trim(part))),
    (part) => part.length > 0,
  );
};

export const isEmailMode = Schema.is(Schema.Literals(EMAIL_MODES));

export const isProdEmailMode = Schema.is(Schema.Literals(PROD_EMAIL_MODES));

export const isBlobDriver = Schema.is(Schema.Literals(BLOB_DRIVERS));

export const isBotProtectionMode = Schema.is(Schema.Literals(BOT_PROTECTION_MODES));

export const isProdBotProtectionMode = Schema.is(Schema.Literals(PROD_BOT_PROTECTION_MODES));

export const isPushMode = Schema.is(Schema.Literals(PUSH_MODES));

export const isAlchemyProdPushMode = Schema.is(Schema.Literals(ALCHEMY_PROD_PUSH_MODES));

export const isWebhookMode = Schema.is(Schema.Literals(WEBHOOK_MODES));

export const isAlchemyProdWebhookMode = Schema.is(Schema.Literals(ALCHEMY_PROD_WEBHOOK_MODES));

export const isForbiddenOptOutPrefixKey = (key: string): boolean =>
  FORBIDDEN_OPT_OUT_PATTERN.test(key);

const isForbiddenOptOutKey = (key: string): boolean =>
  isForbiddenOptOutPrefixKey(key) || Arr.some(FORBIDDEN_OPT_OUT_ENV_VARS, (flag) => flag === key);

export const findForbiddenOptOutFlag = (
  env: Readonly<Record<string, string | undefined>>,
): string | undefined => {
  // Prefer reporting an active (non-empty) forbidden flag before an explicitly empty one.
  for (const [key, value] of EffectRecord.toEntries(env)) {
    if (isForbiddenOptOutKey(key) && trimOptional(value) !== undefined) {
      return key;
    }
  }
  for (const [key, value] of EffectRecord.toEntries(env)) {
    if (isForbiddenOptOutKey(key) && value !== undefined) {
      return key;
    }
  }
  return undefined;
};

type DeployPreflightSuccess = {
  readonly ok: true;
  readonly deployMode: DeployMode;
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

const bootstrapFlags = [
  { field: "BOOTSTRAP_FOUNDATION", deployMode: "bootstrap_foundation" },
  {
    field: "BOOTSTRAP_FEEDBACK_SECRET",
    deployMode: "bootstrap_feedback_secret",
    requiredFlag: "KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET",
    reason:
      "Set the KVITBIT_ENABLE_FEEDBACK_GITHUB_TOKEN_SECRET repository variable to true before bootstrapping the feedback token container.",
  },
  {
    field: "BOOTSTRAP_ALTCHA_SECRET",
    deployMode: "bootstrap_altcha_secret",
    requiredFlag: "KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET",
    reason:
      "Set the KVITBIT_ENABLE_ALTCHA_HMAC_KEY_SECRET repository variable to true before bootstrapping the ALTCHA HMAC key container.",
  },
  {
    field: "BOOTSTRAP_RESEND_SECRET",
    deployMode: "bootstrap_resend_secret",
    requiredFlag: "KVITBIT_ENABLE_RESEND_SECRET",
    reason:
      "Set the KVITBIT_ENABLE_RESEND_SECRET repository variable to true before bootstrapping the Resend API key container.",
  },
  {
    field: "BOOTSTRAP_TURBO_CACHE_SECRET",
    deployMode: "bootstrap_turbo_cache_secret",
    requiredFlag: "KVITBIT_ENABLE_TURBO_CACHE",
    reason:
      "Set the KVITBIT_ENABLE_TURBO_CACHE repository variable to true before bootstrapping the Turborepo cache token container.",
  },
  {
    field: "BOOTSTRAP_MOBILE_SIGNING_KEY_SECRET",
    deployMode: "bootstrap_mobile_signing_key_secret",
    requiredFlag: "KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET",
    reason:
      "Set the KVITBIT_ENABLE_MOBILE_SIGNING_KEY_SECRET repository variable to true before bootstrapping the mobile updates signing key container.",
  },
] as const;

type BootstrapFlag = (typeof bootstrapFlags)[number];
type SecretFlags = Record<SecretFlagEnvVar, boolean>;

/** Pure validator run by the deploy workflow before authenticating to GCP. */
export const validateDeployPreflight = (env: DeployEnv): DeployPreflightResult => {
  const stage = trimOptional(env["KVITBIT_STAGE"]);
  if (stage !== "prod") {
    return failPreflight(
      "KVITBIT_STAGE",
      `deploy.yml is strictly production-only until an isolated staging environment exists (got KVITBIT_STAGE=${env["KVITBIT_STAGE"] ?? ""})`,
    );
  }

  const bootstrap = parseBootstrapMode(env);
  if (!bootstrap.ok) return bootstrap;

  const invalidProject = validateGcpVars(env);
  if (invalidProject !== undefined) return invalidProject;

  const secrets = parseSecretFlags(env);
  if (!secrets.ok) return secrets;
  const normalizedBooleans = secrets.value;

  const invalidOptOut = validateOptOutFlags(env);
  if (invalidOptOut !== undefined) return invalidOptOut;

  const modes = validateProductionModes(env);
  if (!modes.ok) return modes;

  // The Alchemy stack check rejects an enabled keyring without a kid or a half-configured bank
  // mail feed in every mode, bootstraps too.
  const preBootstrap =
    validateSecretsKeyring(env, normalizedBooleans) ?? validateBankMail(env, normalizedBooleans);
  if (preBootstrap !== undefined) return preBootstrap;

  const edgeProvider = trimOptional(env["KVITBIT_EDGE_PROVIDER"]);
  if (edgeProvider !== undefined && edgeProvider !== "gcp" && edgeProvider !== "cloudflare") {
    return failPreflight("KVITBIT_EDGE_PROVIDER", "Expected gcp or cloudflare.");
  }

  const target = bootstrap.target;
  if (target !== undefined) return validateBootstrapPreflight(target, normalizedBooleans);

  return (
    validateProductionResources(env) ??
    validateCloudflarePreflight(env, edgeProvider) ??
    validateProductionSecrets(modes.emailMode, normalizedBooleans) ?? {
      ok: true,
      deployMode: "normal",
      normalizedBooleans,
    }
  );
};

const parseBootstrapMode = (
  env: DeployEnv,
): DeployPreflightFailure | { ok: true; target: BootstrapFlag | undefined } => {
  const active: Array<BootstrapFlag> = [];
  for (const flag of bootstrapFlags) {
    const parsed = parseOptionalBoolean(env[flag.field], false);
    if (!parsed.ok) {
      return failPreflight(flag.field, `Invalid boolean value for ${flag.field}: ${parsed.reason}`);
    }
    if (parsed.value) active.push(flag);
  }
  if (active.length > 1) {
    return failPreflight(
      active.at(-1)?.field ?? "BOOTSTRAP_FEEDBACK_SECRET",
      "Select only one of bootstrap_foundation, bootstrap_feedback_secret, bootstrap_altcha_secret, bootstrap_resend_secret, bootstrap_turbo_cache_secret, and bootstrap_mobile_signing_key_secret.",
    );
  }
  return { ok: true, target: active[0] };
};

const validateBootstrapPreflight = (
  target: BootstrapFlag,
  normalizedBooleans: SecretFlags,
): DeployPreflightResult => {
  if ("requiredFlag" in target && !normalizedBooleans[target.requiredFlag]) {
    return failPreflight(target.requiredFlag, target.reason);
  }
  return { ok: true, deployMode: target.deployMode, normalizedBooleans };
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
): DeployPreflightFailure | { ok: true; value: SecretFlags } => {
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
  // Zero opt-outs or non-prod modes are allowed in production deploys (even during bootstrap).
  // Inspect both process env and the full GitHub Actions repository `vars` JSON when provided.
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
): DeployPreflightFailure | { ok: true; emailMode: EmailMode | undefined } => {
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

const cloudflareAccountIdPattern = /^[a-f0-9]{32}$/i;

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
