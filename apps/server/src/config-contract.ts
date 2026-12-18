/**
 * Runtime configuration loaders for `@kvitbit/server`, backed directly by `@kvitbit/config-contract`.
 */

import {
  type KvitbitEnv,
  liftValidation,
  optionalEnvString,
  type ResolvedBotProtectionConfig,
  resolveBotProtectionConfig,
  resolveEdgeConfig,
  resolveKvitbitEnv,
  resolveOAuthPair,
  validateAppOrigin,
} from "@kvitbit/config-contract";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

export {
  BANK_MAIL_ENV_VARS,
  BLOB_DRIVERS,
  type BlobDriver,
  BOT_PROTECTION_MODES,
  bankMailConfigFromEnv,
  composeRawEnvLayers as composeRuntimeEnvLayers,
  DATABASE_ROLE_ENV_VARS,
  DATABASE_ROLES,
  type DatabaseRole,
  EDGE_PROVIDERS,
  EMAIL_MODES,
  FORBIDDEN_OPT_OUT_ENV_VARS,
  InvalidRuntimeConfig,
  KVITBIT_ENVS,
  type KvitbitEnv,
  LEGACY_DATABASE_ROLE_ENV_VARS,
  liftValidation,
  loadBootRuntimeConfig,
  makeRawEnvLayer as makeRuntimeEnvLayer,
  optionalDatabaseRoleUrl,
  PROD_BOT_PROTECTION_MODES,
  PROD_EMAIL_MODES,
  PROD_PUSH_MODES,
  PROD_WEBHOOK_MODES,
  PUSH_ENV_VARS,
  PUSH_MODES,
  type PushMode,
  pushConfigFromEnv,
  type RawBankMailConfig,
  RawEnv as RuntimeEnv,
  type RawPushConfig,
  type RawWebhookConfig,
  RESOLVED_BOT_PROTECTION_MODES,
  RESOLVED_EMAIL_MODES,
  type ResolvedBankMailConfig,
  type ResolvedBankMailDomain,
  type ResolvedBlobConfig,
  type ResolvedBotProtectionConfig,
  type ResolvedEdgeConfig,
  type ResolvedEmailConfig,
  type ResolvedFcmCredentials,
  type ResolvedPushConfig,
  type ResolvedVapidCredentials,
  type ResolvedWebhookCipher,
  type ResolvedWebhookConfig,
  requireDatabaseRoleUrl,
  resolveBankMailConfig,
  resolveBankMailDomain,
  resolveBlobConfig,
  resolveBotProtectionConfig,
  resolveEdgeConfig,
  resolveEmailConfig,
  resolveKvitbitEnv,
  resolvePushConfig,
  resolveWebhookConfig,
  SERVER_WORKLOADS,
  type ServerWorkload,
  toConfigError,
  type ValidatedRuntimeEnv,
  type ValidationResult,
  validateServerRuntimeEnv,
  WEBHOOK_ENV_VARS,
  WEBHOOK_MODES,
  type WebhookMode,
  webhookConfigFromEnv,
} from "@kvitbit/config-contract";

const loadOAuthPair = Effect.fn("loadOAuthPair")(function* (
  idKey: string,
  secretKey: string,
  label: string,
) {
  const clientId = yield* optionalEnvString(idKey);
  const secret = yield* Config.option(Config.Redacted(secretKey));
  return yield* liftValidation(
    resolveOAuthPair(`${idKey}/${secretKey}`, label, clientId, Option.getOrUndefined(secret)),
  );
});

export const loadGoogleOAuth = loadOAuthPair("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "Google");
export const loadGitHubOAuth = loadOAuthPair("GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GitHub");
export const loadGitLabOAuth = loadOAuthPair("GITLAB_CLIENT_ID", "GITLAB_CLIENT_SECRET", "GitLab");
export const loadChatGptOAuth = loadOAuthPair(
  "CHATGPT_CLIENT_ID",
  "CHATGPT_CLIENT_SECRET",
  "ChatGPT",
);

/** Reads and resolves `KvitbitEnv` from the active Effect `ConfigProvider`. */
export const loadKvitbitEnv: Effect.Effect<KvitbitEnv, Config.ConfigError> = Effect.gen(
  function* () {
    const kvitbitEnv = yield* optionalEnvString("KVITBIT_ENV");
    const nodeEnv = yield* optionalEnvString("NODE_ENV");
    return yield* liftValidation(resolveKvitbitEnv({ kvitbitEnv, nodeEnv }));
  },
);

/** Reads and validates `APP_ORIGIN` from the active Effect `ConfigProvider`. */
export const loadValidatedAppOrigin: Effect.Effect<string, Config.ConfigError> = Effect.gen(
  function* () {
    const env = yield* loadKvitbitEnv;
    const rawAppOrigin = yield* optionalEnvString("APP_ORIGIN");
    return yield* liftValidation(validateAppOrigin(env, rawAppOrigin));
  },
);

/** Reads and validates HTTP edge settings from the active Effect `ConfigProvider`. */
export const loadEdgeConfig = Effect.gen(function* () {
  const env = yield* loadKvitbitEnv;
  const provider = yield* optionalEnvString("KVITBIT_EDGE_PROVIDER");
  const secret = yield* Config.option(Config.Redacted("KVITBIT_EDGE_ORIGIN_SECRET"));
  const originSecret = secret.pipe(Option.map(Redacted.value), Option.getOrUndefined);
  return yield* liftValidation(resolveEdgeConfig(env, { provider, originSecret }));
});

/** Reads and validates HTTP bot-protection settings from the active Effect `ConfigProvider`. */
export const loadBotProtectionConfig: Effect.Effect<
  ResolvedBotProtectionConfig,
  Config.ConfigError
> = Effect.gen(function* () {
  const env = yield* loadKvitbitEnv;
  const mode = yield* optionalEnvString("KVITBIT_BOT_PROTECTION_MODE");
  const hmacKey = yield* Config.Redacted("ALTCHA_HMAC_KEY").pipe(
    Config.option,
    Effect.map((opt) => opt.pipe(Option.map(Redacted.value), Option.getOrUndefined)),
  );
  return yield* liftValidation(resolveBotProtectionConfig(env, { mode, hmacKey }));
});
