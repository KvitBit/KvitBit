import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import {
  bankMailConfigFromEnv,
  fail,
  InvalidRuntimeConfig,
  liftValidation,
  ok,
  pushConfigFromEnv,
  type ResolvedBankMailConfig,
  type ResolvedBlobConfig,
  type ResolvedBotProtectionConfig,
  type ResolvedEdgeConfig,
  type ResolvedEmailConfig,
  type ResolvedPushConfig,
  type ResolvedWebhookConfig,
  resolveBankMailConfig,
  resolveBlobConfig,
  resolveBotProtectionConfig,
  resolveEdgeConfig,
  resolveEmailConfig,
  resolveKvitbitEnv,
  resolvePushConfig,
  resolveWebhookConfig,
  toConfigError,
  type ValidationResult,
  validateAppOrigin,
  validateBotProtectionMode,
  validateWorkloadDatabaseRoles,
  webhookConfigFromEnv,
} from "./drivers";
import {
  BANK_MAIL_ENV_VARS,
  DATABASE_ROLE_ENV_VARS,
  type DatabaseRole,
  FORBIDDEN_OPT_OUT_ENV_VARS,
  type KvitbitEnv,
  LEGACY_DATABASE_ROLE_ENV_VARS,
  PUSH_ENV_VARS,
  type ServerWorkload,
  WEBHOOK_ENV_VARS,
} from "./modes";
import { findForbiddenOptOutFlag, trimOptional } from "./validators";

export type EnvMap = Readonly<Record<string, string | undefined>>;

export interface ValidatedRuntimeEnv {
  readonly env: KvitbitEnv;
  readonly workload: ServerWorkload;
  readonly appOrigin: string;
  readonly edge: ResolvedEdgeConfig;
  readonly email: ResolvedEmailConfig;
  readonly blob: ResolvedBlobConfig;
  readonly botProtection: ResolvedBotProtectionConfig | undefined;
  readonly push: ResolvedPushConfig;
  readonly webhook: ResolvedWebhookConfig;
  readonly bankMail: ResolvedBankMailConfig;
}

export interface OAuthCredentials {
  readonly clientId: string;
  readonly clientSecret: Redacted.Redacted<string>;
}

const redactOptional = (value: string | undefined): Redacted.Redacted<string> | undefined =>
  value === undefined ? undefined : Redacted.make(value);

const resolveOAuthPairImpl = (
  envKey: string,
  label: string,
  rawClientId: string | undefined,
  rawClientSecret: Redacted.Redacted<string> | undefined,
): ValidationResult<OAuthCredentials | undefined> => {
  const clientId = trimOptional(rawClientId);
  const hasSecret =
    rawClientSecret !== undefined &&
    rawClientSecret.pipe(Redacted.value, trimOptional) !== undefined;
  if (clientId === undefined && !hasSecret) return ok(undefined);
  if (clientId === undefined || !hasSecret) {
    return fail(envKey, `Set both ${label} OAuth credentials together`);
  }
  return ok({ clientId, clientSecret: rawClientSecret });
};

export const resolveOAuthPair: {
  (
    label: string,
    rawClientId: string | undefined,
    rawClientSecret: Redacted.Redacted<string> | undefined,
  ): (envKey: string) => ValidationResult<OAuthCredentials | undefined>;
  (
    envKey: string,
    label: string,
    rawClientId: string | undefined,
    rawClientSecret: Redacted.Redacted<string> | undefined,
  ): ValidationResult<OAuthCredentials | undefined>;
} = Fn.dual(4, resolveOAuthPairImpl);

const OAUTH_PAIRS = [
  ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "Google"],
  ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GitHub"],
  ["GITLAB_CLIENT_ID", "GITLAB_CLIENT_SECRET", "GitLab"],
  ["CHATGPT_CLIENT_ID", "CHATGPT_CLIENT_SECRET", "ChatGPT"],
] as const;

const validateOAuthEnv = (envMap: EnvMap): ValidationResult<void> => {
  for (const [idKey, secretKey, label] of OAUTH_PAIRS) {
    const checked = resolveOAuthPair(
      `${idKey}/${secretKey}`,
      label,
      envMap[idKey],
      redactOptional(envMap[secretKey]),
    );
    if (!checked.ok) return checked;
  }
  return ok(undefined);
};

const validateBootPrerequisites = (
  env: KvitbitEnv,
  envMap: EnvMap,
  workload: ServerWorkload,
): ValidationResult<void> => {
  const forbiddenKey = findForbiddenOptOutFlag(envMap);
  if (forbiddenKey !== undefined) {
    return fail(
      forbiddenKey,
      env === "production"
        ? `opt-out flag ${forbiddenKey} is forbidden when KVITBIT_ENV=production`
        : `boolean opt-out flag ${forbiddenKey} is not supported; declare typed modes (KVITBIT_EMAIL_MODE, KVITBIT_BLOB_DRIVER, KVITBIT_BOT_PROTECTION_MODE) instead`,
    );
  }
  const db = validateWorkloadDatabaseRoles(envMap, workload);
  if (!db.ok) return db;
  if (trimOptional(envMap["BETTER_AUTH_SECRET"]) === undefined) {
    return fail("BETTER_AUTH_SECRET", "BETTER_AUTH_SECRET must be non-empty");
  }
  return ok(undefined);
};

const resolveWorkloadBotProtection = (
  env: KvitbitEnv,
  envMap: EnvMap,
  workload: ServerWorkload,
): ValidationResult<ResolvedBotProtectionConfig | undefined> => {
  const mode = envMap["KVITBIT_BOT_PROTECTION_MODE"];
  if (workload === "server") {
    return resolveBotProtectionConfig(env, { mode, hmacKey: envMap["ALTCHA_HMAC_KEY"] });
  }
  const checked = validateBotProtectionMode(env, trimOptional(mode));
  return checked.ok ? ok(undefined) : checked;
};

const validateServerRuntimeEnvImpl = (
  envMap: EnvMap,
  workload: ServerWorkload = "server",
): ValidationResult<ValidatedRuntimeEnv> => {
  const envResult = resolveKvitbitEnv({
    kvitbitEnv: envMap["KVITBIT_ENV"],
    nodeEnv: envMap["NODE_ENV"],
  });
  if (!envResult.ok) return envResult;
  const env = envResult.value;

  const prerequisites = validateBootPrerequisites(env, envMap, workload);
  if (!prerequisites.ok) return prerequisites;
  const oauth = validateOAuthEnv(envMap);
  if (!oauth.ok) return oauth;
  const appOrigin = validateAppOrigin(env, envMap["APP_ORIGIN"]);
  if (!appOrigin.ok) return appOrigin;

  const email = resolveEmailConfig(env, {
    emailMode: envMap["KVITBIT_EMAIL_MODE"],
    emailFrom: envMap["EMAIL_FROM"],
    resendApiKey: envMap["RESEND_API_KEY"],
    smtpUrl: envMap["KVITBIT_SMTP_URL"],
  });
  if (!email.ok) return email;

  const blob = resolveBlobConfig(env, {
    driver: envMap["KVITBIT_BLOB_DRIVER"],
    bucket: envMap["KVITBIT_BLOB_BUCKET"],
    localDir: envMap["KVITBIT_BLOB_DIR"],
    gcsProject: envMap["KVITBIT_GCS_PROJECT"],
  });
  if (!blob.ok) return blob;

  const botProtection = resolveWorkloadBotProtection(env, envMap, workload);
  if (!botProtection.ok) return botProtection;
  const push = resolvePushConfig(env, pushConfigFromEnv(envMap));
  if (!push.ok) return push;
  const webhook = resolveWebhookConfig(env, webhookConfigFromEnv(envMap));
  if (!webhook.ok) return webhook;
  const bankMail = resolveBankMailConfig(bankMailConfigFromEnv(envMap), workload);
  if (!bankMail.ok) return bankMail;
  const edge = resolveEdgeConfig(
    env,
    {
      provider: envMap["KVITBIT_EDGE_PROVIDER"],
      originSecret: envMap["KVITBIT_EDGE_ORIGIN_SECRET"],
    },
    workload,
  );
  if (!edge.ok) return edge;

  return ok({
    env,
    workload,
    edge: edge.value,
    appOrigin: appOrigin.value,
    email: email.value,
    blob: blob.value,
    botProtection: botProtection.value,
    push: push.value,
    webhook: webhook.value,
    bankMail: bankMail.value,
  });
};

export const validateServerRuntimeEnv: {
  (workload?: ServerWorkload): (envMap: EnvMap) => ValidationResult<ValidatedRuntimeEnv>;
  (envMap: EnvMap, workload?: ServerWorkload): ValidationResult<ValidatedRuntimeEnv>;
} = Fn.dual((args) => Predicate.isObject(args[0]), validateServerRuntimeEnvImpl);

// --- Lossless Raw Environment Layer (replaces raw ConfigProvider tree crawlers) -------------

export class RawEnv extends Context.Service<RawEnv, EnvMap>()(
  "@kvitbit/config-contract/runtime/RawEnv",
) {}

const mergeEnvSourcesImpl = (
  primary: EnvMap,
  fallback: EnvMap,
): Record<string, string | undefined> => {
  const merged: Record<string, string | undefined> = {};
  for (const key of new Set([...EffectRecord.keys(primary), ...EffectRecord.keys(fallback)])) {
    const p = primary[key];
    const f = fallback[key];
    if (p !== undefined && p !== "") merged[key] = p;
    else if (f !== undefined && f !== "") merged[key] = f;
    else if (p !== undefined) merged[key] = p;
    else if (f !== undefined) merged[key] = f;
  }
  return merged;
};

export const mergeEnvSources: {
  (fallback: EnvMap): (primary: EnvMap) => Record<string, string | undefined>;
  (primary: EnvMap, fallback: EnvMap): Record<string, string | undefined>;
} = Fn.dual(2, mergeEnvSourcesImpl);

export const definedEnvRecord = (env: EnvMap): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [key, value] of EffectRecord.toEntries(env)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
};

export const makeRawEnvLayer = (env: EnvMap): Layer.Layer<RawEnv> =>
  ConfigProvider.fromEnv({ env: definedEnvRecord(env) }).pipe(
    ConfigProvider.layer,
    Layer.merge(Layer.succeed(RawEnv, env)),
  );

const composeRawEnvLayersImpl = (primary: EnvMap, fallback: EnvMap): Layer.Layer<RawEnv> =>
  makeRawEnvLayer(mergeEnvSources(primary, fallback));

export const composeRawEnvLayers: {
  (fallback: EnvMap): (primary: EnvMap) => Layer.Layer<RawEnv>;
  (primary: EnvMap, fallback: EnvMap): Layer.Layer<RawEnv>;
} = Fn.dual(2, composeRawEnvLayersImpl);

// --- Standard Effect Config Readers ---------------------------------------------------------

export const optionalEnvString = (
  name: string,
): Effect.Effect<string | undefined, Config.ConfigError> =>
  Config.String(name).pipe(Config.option, Effect.map(Option.getOrUndefined));

export const requireDatabaseRoleUrl = (
  role: DatabaseRole,
): Effect.Effect<Redacted.Redacted<string>, Config.ConfigError> =>
  Effect.gen(function* () {
    const primaryName = DATABASE_ROLE_ENV_VARS[role];
    const legacyName = LEGACY_DATABASE_ROLE_ENV_VARS[role];
    const primary = yield* Config.option(Config.Redacted(primaryName));
    const chosen =
      Option.isSome(primary) && primary.value.pipe(Redacted.value, Str.trim).length > 0
        ? primary.value
        : yield* Config.Redacted(legacyName);
    if (chosen.pipe(Redacted.value, Str.trim).length === 0) {
      return yield* Fn.pipe(
        toConfigError(
          InvalidRuntimeConfig.make({
            field: primaryName,
            reason: `${primaryName} (or ${legacyName}) must be non-empty`,
          }),
        ),
        Effect.fail,
      );
    }
    return chosen;
  });

export const optionalDatabaseRoleUrl = (
  role: DatabaseRole,
): Effect.Effect<Option.Option<Redacted.Redacted<string>>, Config.ConfigError> =>
  Effect.gen(function* () {
    const primary = yield* Config.option(Config.Redacted(DATABASE_ROLE_ENV_VARS[role]));
    if (Option.isSome(primary) && primary.value.pipe(Redacted.value, Str.trim).length > 0) {
      return primary;
    }
    const legacy = yield* Config.option(Config.Redacted(LEGACY_DATABASE_ROLE_ENV_VARS[role]));
    return Option.filter(legacy, (secret) => secret.pipe(Redacted.value, Str.trim).length > 0);
  });

const BOOT_RUNTIME_KEYS: ReadonlyArray<string> = [
  "KVITBIT_ENV",
  "NODE_ENV",
  DATABASE_ROLE_ENV_VARS.APP_POOL,
  DATABASE_ROLE_ENV_VARS.APP_DIRECT_LISTEN,
  DATABASE_ROLE_ENV_VARS.RUNNER_DIRECT,
  "DATABASE_URL",
  "SERVER_DATABASE_URL_DIRECT",
  "KVITBIT_RUNNER_MODE",
  "DATABASE_URL_UNPOOLED",
  "BETTER_AUTH_SECRET",
  "APP_ORIGIN",
  "KVITBIT_EMAIL_MODE",
  "EMAIL_FROM",
  "RESEND_API_KEY",
  "KVITBIT_SMTP_URL",
  "KVITBIT_BLOB_DRIVER",
  "KVITBIT_BLOB_BUCKET",
  "KVITBIT_BLOB_DIR",
  "KVITBIT_GCS_PROJECT",
  "KVITBIT_BOT_PROTECTION_MODE",
  "ALTCHA_HMAC_KEY",
  "KVITBIT_EDGE_PROVIDER",
  "KVITBIT_EDGE_ORIGIN_SECRET",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GITHUB_CLIENT_ID",
  "GITHUB_CLIENT_SECRET",
  "GITLAB_CLIENT_ID",
  "GITLAB_CLIENT_SECRET",
  "CHATGPT_CLIENT_ID",
  "CHATGPT_CLIENT_SECRET",
  ...PUSH_ENV_VARS,
  ...WEBHOOK_ENV_VARS,
  ...BANK_MAIL_ENV_VARS,
  ...FORBIDDEN_OPT_OUT_ENV_VARS,
];

/**
 * Loads and validates boot runtime configuration from `RawEnv` when provided (lossless key map),
 * or reads the declared contract keys directly from Effect's `ConfigProvider`.
 */
export const loadBootRuntimeConfig = (
  workload: ServerWorkload,
): Effect.Effect<ValidatedRuntimeEnv, Config.ConfigError> =>
  Effect.gen(function* () {
    const rawEnv = yield* Effect.serviceOption(RawEnv);
    if (Option.isSome(rawEnv)) {
      return yield* liftValidation(validateServerRuntimeEnv(rawEnv.value, workload));
    }
    const envMap: Record<string, string | undefined> = {};
    for (const key of BOOT_RUNTIME_KEYS) {
      envMap[key] = yield* optionalEnvString(key);
    }
    return yield* liftValidation(validateServerRuntimeEnv(envMap, workload));
  });
