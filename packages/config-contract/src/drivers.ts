import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  BLOB_DRIVERS,
  type BlobDriver,
  DATABASE_ROLE_ENV_VARS,
  type DatabaseRole,
  isBlobDriver,
  isBotProtectionMode,
  isEmailMode,
  isKvitbitEnv,
  isProdBotProtectionMode,
  isProdEmailMode,
  isProdPushMode,
  isProdWebhookMode,
  isPushMode,
  isWebhookMode,
  KVITBIT_ENVS,
  type KvitbitEnv,
  LEGACY_DATABASE_ROLE_ENV_VARS,
  PUSH_MODES,
  type PushMode,
  RESOLVED_BOT_PROTECTION_MODES,
  RESOLVED_EMAIL_MODES,
  type ResolvedBotProtectionMode,
  type ResolvedEmailMode,
  type ServerWorkload,
  WEBHOOK_MODES,
  type WebhookMode,
} from "./modes";
import {
  base64UrlByteLength,
  encodeJsonString,
  type FcmServiceAccount,
  isDirectPostgresUrl,
  isValidBase64Key32,
  isValidDomain,
  isValidEmailFrom,
  isValidSmtpUrl,
  parseFcmServiceAccount,
  trimOptional,
  validateOriginUrl,
} from "./validators";

export const DEFAULT_DEV_APP_ORIGIN = "http://localhost:8080";
export const DEFAULT_DEV_EMAIL_FROM = "Kvitbit <noreply@kvitbit.cz>";
export const DEFAULT_BLOB_DIR = "/var/lib/kvitbit/blobs";

export class InvalidRuntimeConfig extends Schema.TaggedError<
  InvalidRuntimeConfig,
  { readonly brand: unique symbol }
>()("InvalidRuntimeConfig", {
  field: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `Invalid runtime config (${this.field}): ${this.reason}`;
  }
}

export type ValidationResult<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: InvalidRuntimeConfig };

export const ok = <A>(value: A): ValidationResult<A> => ({ ok: true, value });
const failImpl = (field: string, reason: string): ValidationResult<never> => ({
  ok: false,
  error: InvalidRuntimeConfig.make({ field, reason }),
});

export const fail: {
  (reason: string): (field: string) => ValidationResult<never>;
  (field: string, reason: string): ValidationResult<never>;
} = Fn.dual(2, failImpl);

export const toConfigError = (error: InvalidRuntimeConfig): Config.ConfigError =>
  new Config.ConfigError(new ConfigProvider.SourceError({ message: error.message }));

export const liftValidation = <A>(
  result: ValidationResult<A>,
): Effect.Effect<A, Config.ConfigError> =>
  result.ok ? Effect.succeed(result.value) : Fn.pipe(toConfigError(result.error), Effect.fail);

const localRuntime = (env: KvitbitEnv): boolean => env === "development" || env === "test";

/** Resolves `KvitbitEnv` from `KVITBIT_ENV` (preferred) and `NODE_ENV` (fail-closed fallback). */
export const resolveKvitbitEnv = (raw: {
  readonly kvitbitEnv?: string | undefined;
  readonly nodeEnv?: string | undefined;
}): ValidationResult<KvitbitEnv> => {
  const explicit = trimOptional(raw.kvitbitEnv);
  if (explicit !== undefined) {
    if (!isKvitbitEnv(explicit)) {
      return fail(
        "KVITBIT_ENV",
        `must be one of ${Arr.join(KVITBIT_ENVS, ", ")} (got ${encodeJsonString(explicit)})`,
      );
    }
    return ok(explicit);
  }
  const nodeEnv = trimOptional(raw.nodeEnv);
  if (nodeEnv !== undefined) {
    if (!isKvitbitEnv(nodeEnv)) {
      return fail(
        "NODE_ENV",
        `must be one of ${Arr.join(KVITBIT_ENVS, ", ")} when KVITBIT_ENV is unset (got ${encodeJsonString(nodeEnv)})`,
      );
    }
    return ok(nodeEnv);
  }
  return ok("development");
};

const validateAppOriginImpl = (
  env: KvitbitEnv,
  rawAppOrigin: string | undefined,
): ValidationResult<string> => {
  const trimmed = trimOptional(rawAppOrigin);
  if (trimmed === undefined) {
    return localRuntime(env)
      ? ok(DEFAULT_DEV_APP_ORIGIN)
      : fail("APP_ORIGIN", `APP_ORIGIN must be explicitly set when KVITBIT_ENV=${env}`);
  }
  const checked = validateOriginUrl(trimmed, {
    requireHttpsNonLocalhost: env === "production",
  });
  return checked.ok ? ok(checked.origin) : fail("APP_ORIGIN", checked.reason);
};

export const validateAppOrigin: {
  (rawAppOrigin: string | undefined): (env: KvitbitEnv) => ValidationResult<string>;
  (env: KvitbitEnv, rawAppOrigin: string | undefined): ValidationResult<string>;
} = Fn.dual(2, validateAppOriginImpl);

// --- Discriminated Email Config -------------------------------------------------------------

export type ResolvedEmailConfig =
  | { readonly mode: "console"; readonly from: string }
  | { readonly mode: "capture"; readonly from: string }
  | {
      readonly mode: "resend";
      readonly from: string;
      readonly resendApiKey: Redacted.Redacted<string>;
    }
  | {
      readonly mode: "smtp";
      readonly from: string;
      readonly smtpUrl: Redacted.Redacted<string>;
    }
  | {
      readonly mode: "resend+smtp";
      readonly from: string;
      readonly resendApiKey: Redacted.Redacted<string>;
      readonly smtpUrl: Redacted.Redacted<string>;
    };

export interface RawEmailConfig {
  readonly emailMode?: string | undefined;
  readonly emailFrom?: string | undefined;
  readonly resendApiKey?: string | undefined;
  readonly smtpUrl?: string | undefined;
}

const resolveExplicitEmailMode = (
  env: KvitbitEnv,
  mode: string,
): ValidationResult<ResolvedEmailMode> => {
  if (!isEmailMode(mode)) {
    return fail(
      "KVITBIT_EMAIL_MODE",
      `must be one of ${Arr.join(RESOLVED_EMAIL_MODES, ", ")} (got ${encodeJsonString(mode)})`,
    );
  }
  if (mode === "disabled") {
    return fail(
      "KVITBIT_EMAIL_MODE",
      "KVITBIT_EMAIL_MODE=disabled is forbidden; configure a real transport (resend, smtp, resend+smtp) or capture/console in non-production",
    );
  }
  if (env === "production" && !isProdEmailMode(mode)) {
    return fail(
      "KVITBIT_EMAIL_MODE",
      `non-production email mode '${mode}' is forbidden when KVITBIT_ENV=production`,
    );
  }
  return ok(mode);
};

const inferEmailMode = (
  env: KvitbitEnv,
  hasResend: boolean,
  hasSmtp: boolean,
): ValidationResult<ResolvedEmailMode> => {
  if (localRuntime(env)) return ok(env === "test" || hasResend || hasSmtp ? "capture" : "console");
  if (hasResend && hasSmtp) return ok("resend+smtp");
  if (hasResend) return ok("resend");
  if (hasSmtp) return ok("smtp");
  return fail(
    "KVITBIT_EMAIL_MODE",
    env === "production"
      ? "production requires RESEND_API_KEY and/or KVITBIT_SMTP_URL"
      : `${env} requires RESEND_API_KEY and/or KVITBIT_SMTP_URL unless KVITBIT_EMAIL_MODE=capture or KVITBIT_EMAIL_MODE=console is explicitly set`,
  );
};

const resolveEmailFrom = (
  env: KvitbitEnv,
  mode: ResolvedEmailMode,
  emailFrom: string | undefined,
): ValidationResult<string> => {
  if (emailFrom === undefined) {
    return mode === "capture" || mode === "console" || localRuntime(env)
      ? ok(DEFAULT_DEV_EMAIL_FROM)
      : fail("EMAIL_FROM", `EMAIL_FROM must be explicitly set when KVITBIT_ENV=${env}`);
  }
  return isValidEmailFrom(emailFrom)
    ? ok(emailFrom)
    : fail("EMAIL_FROM", `invalid EMAIL_FROM address: ${encodeJsonString(emailFrom)}`);
};

const requireValidSmtpUrl = (
  mode: ResolvedEmailMode,
  smtpUrl: string | undefined,
): ValidationResult<Redacted.Redacted<string>> => {
  if (smtpUrl === undefined) {
    return fail("KVITBIT_SMTP_URL", `KVITBIT_SMTP_URL is required when KVITBIT_EMAIL_MODE=${mode}`);
  }
  if (!isValidSmtpUrl(smtpUrl)) {
    return fail("KVITBIT_SMTP_URL", "KVITBIT_SMTP_URL must be a valid smtp:// or smtps:// URL");
  }
  return ok(Redacted.make(smtpUrl));
};

const buildDiscriminatedEmail = (
  mode: ResolvedEmailMode,
  from: string,
  resendApiKey: string | undefined,
  smtpUrl: string | undefined,
): ValidationResult<ResolvedEmailConfig> => {
  if (mode === "console" || mode === "capture") return ok({ mode, from });
  if (mode === "resend") {
    return resendApiKey === undefined
      ? fail("RESEND_API_KEY", "RESEND_API_KEY is required when KVITBIT_EMAIL_MODE=resend")
      : ok({ mode, from, resendApiKey: Redacted.make(resendApiKey) });
  }
  if (mode === "smtp") {
    const smtp = requireValidSmtpUrl(mode, smtpUrl);
    return smtp.ok ? ok({ mode, from, smtpUrl: smtp.value }) : smtp;
  }
  if (resendApiKey === undefined) {
    return fail("RESEND_API_KEY", "RESEND_API_KEY is required when KVITBIT_EMAIL_MODE=resend+smtp");
  }
  const smtp = requireValidSmtpUrl(mode, smtpUrl);
  return smtp.ok
    ? ok({ mode, from, resendApiKey: Redacted.make(resendApiKey), smtpUrl: smtp.value })
    : smtp;
};

const resolveEmailConfigImpl = (
  env: KvitbitEnv,
  raw: RawEmailConfig,
): ValidationResult<ResolvedEmailConfig> => {
  const rawMode = trimOptional(raw.emailMode);
  const emailFrom = trimOptional(raw.emailFrom);
  const resendApiKey = trimOptional(raw.resendApiKey);
  const smtpUrl = trimOptional(raw.smtpUrl);
  const mode =
    rawMode === undefined
      ? inferEmailMode(env, resendApiKey !== undefined, smtpUrl !== undefined)
      : resolveExplicitEmailMode(env, rawMode);
  if (!mode.ok) return mode;
  // Validate credentials before EMAIL_FROM to preserve diagnostic order.
  const prebuilt = buildDiscriminatedEmail(
    mode.value,
    DEFAULT_DEV_EMAIL_FROM,
    resendApiKey,
    smtpUrl,
  );
  if (!prebuilt.ok) return prebuilt;
  const from = resolveEmailFrom(env, mode.value, emailFrom);
  if (!from.ok) return from;
  return ok({ ...prebuilt.value, from: from.value });
};

export const resolveEmailConfig: {
  (raw: RawEmailConfig): (env: KvitbitEnv) => ValidationResult<ResolvedEmailConfig>;
  (env: KvitbitEnv, raw: RawEmailConfig): ValidationResult<ResolvedEmailConfig>;
} = Fn.dual(2, resolveEmailConfigImpl);

// --- Discriminated Blob Config --------------------------------------------------------------

export type ResolvedBlobConfig =
  | { readonly driver: "local"; readonly localDir: string }
  | { readonly driver: "gcs"; readonly bucket: string; readonly gcsProject?: string | undefined };

export interface RawBlobConfig {
  readonly driver?: string | undefined;
  readonly bucket?: string | undefined;
  readonly localDir?: string | undefined;
  readonly gcsProject?: string | undefined;
}

const resolveBlobDriver = (
  env: KvitbitEnv,
  rawDriver: string | undefined,
): ValidationResult<BlobDriver> => {
  if (rawDriver !== undefined && !isBlobDriver(rawDriver)) {
    return fail(
      "KVITBIT_BLOB_DRIVER",
      `must be one of ${Arr.join(BLOB_DRIVERS, ", ")} (got ${encodeJsonString(rawDriver)})`,
    );
  }
  const driver: BlobDriver | undefined = rawDriver ?? (localRuntime(env) ? "local" : undefined);
  if (driver === undefined) {
    return fail(
      "KVITBIT_BLOB_DRIVER",
      env === "production"
        ? "KVITBIT_BLOB_DRIVER=gcs is required when KVITBIT_ENV=production"
        : `KVITBIT_BLOB_DRIVER must be explicitly set to 'gcs' or 'local' when KVITBIT_ENV=${env}`,
    );
  }
  if (env === "production" && driver !== "gcs") {
    return fail(
      "KVITBIT_BLOB_DRIVER",
      `non-production blob driver '${driver}' is forbidden when KVITBIT_ENV=production`,
    );
  }
  return ok(driver);
};

const resolveBlobConfigImpl = (
  env: KvitbitEnv,
  raw: RawBlobConfig,
): ValidationResult<ResolvedBlobConfig> => {
  const driverResult = resolveBlobDriver(env, trimOptional(raw.driver));
  if (!driverResult.ok) return driverResult;
  if (driverResult.value === "local") {
    return ok({ driver: "local", localDir: trimOptional(raw.localDir) ?? DEFAULT_BLOB_DIR });
  }
  const bucket = trimOptional(raw.bucket);
  if (bucket === undefined) {
    return fail(
      "KVITBIT_BLOB_BUCKET",
      "KVITBIT_BLOB_BUCKET is required when KVITBIT_BLOB_DRIVER=gcs",
    );
  }
  return ok({ driver: "gcs", bucket, gcsProject: trimOptional(raw.gcsProject) });
};

export const resolveBlobConfig: {
  (raw: RawBlobConfig): (env: KvitbitEnv) => ValidationResult<ResolvedBlobConfig>;
  (env: KvitbitEnv, raw: RawBlobConfig): ValidationResult<ResolvedBlobConfig>;
} = Fn.dual(2, resolveBlobConfigImpl);

// --- Discriminated Bot Protection Config ----------------------------------------------------

export type ResolvedBotProtectionConfig =
  | { readonly mode: "none" }
  | { readonly mode: "altcha"; readonly hmacKey: Redacted.Redacted<string> };

const validateBotProtectionModeImpl = (
  env: KvitbitEnv,
  rawMode: string | undefined,
): ValidationResult<ResolvedBotProtectionMode | undefined> => {
  if (rawMode === undefined) return ok(undefined);
  if (!isBotProtectionMode(rawMode)) {
    return fail(
      "KVITBIT_BOT_PROTECTION_MODE",
      `must be one of ${Arr.join(RESOLVED_BOT_PROTECTION_MODES, ", ")} (got ${encodeJsonString(rawMode)})`,
    );
  }
  if (rawMode === "disabled") {
    return fail(
      "KVITBIT_BOT_PROTECTION_MODE",
      "KVITBIT_BOT_PROTECTION_MODE=disabled is forbidden; configure ALTCHA_HMAC_KEY or KVITBIT_BOT_PROTECTION_MODE=none in non-production",
    );
  }
  if (env === "production" && !isProdBotProtectionMode(rawMode)) {
    return fail(
      "KVITBIT_BOT_PROTECTION_MODE",
      `non-production bot protection mode '${rawMode}' is forbidden when KVITBIT_ENV=production`,
    );
  }
  return ok(rawMode);
};

export const validateBotProtectionMode: {
  (
    rawMode: string | undefined,
  ): (env: KvitbitEnv) => ValidationResult<ResolvedBotProtectionMode | undefined>;
  (
    env: KvitbitEnv,
    rawMode: string | undefined,
  ): ValidationResult<ResolvedBotProtectionMode | undefined>;
} = Fn.dual(2, validateBotProtectionModeImpl);

const resolveBotProtectionKey = (
  env: KvitbitEnv,
  rawMode: ResolvedBotProtectionMode | undefined,
  hmacKey: string | undefined,
): ValidationResult<ResolvedBotProtectionConfig> => {
  if (env === "production") {
    return hmacKey === undefined
      ? fail("ALTCHA_HMAC_KEY", "ALTCHA_HMAC_KEY must be non-empty when KVITBIT_ENV=production")
      : ok({ mode: "altcha", hmacKey: Redacted.make(hmacKey) });
  }
  if (rawMode === "none") return ok({ mode: "none" });
  if (hmacKey !== undefined) return ok({ mode: "altcha", hmacKey: Redacted.make(hmacKey) });
  if (localRuntime(env) && rawMode === undefined) return ok({ mode: "none" });
  return fail(
    "ALTCHA_HMAC_KEY",
    rawMode === "altcha"
      ? "ALTCHA_HMAC_KEY is required when KVITBIT_BOT_PROTECTION_MODE=altcha"
      : `ALTCHA_HMAC_KEY must be non-empty when KVITBIT_ENV=${env} unless KVITBIT_BOT_PROTECTION_MODE=none is explicitly set`,
  );
};

const resolveBotProtectionConfigImpl = (
  env: KvitbitEnv,
  raw: { readonly mode?: string | undefined; readonly hmacKey?: string | undefined },
): ValidationResult<ResolvedBotProtectionConfig> => {
  const mode = validateBotProtectionMode(env, trimOptional(raw.mode));
  if (!mode.ok) return mode;
  return resolveBotProtectionKey(env, mode.value, trimOptional(raw.hmacKey));
};

export const resolveBotProtectionConfig: {
  (raw: {
    readonly mode?: string | undefined;
    readonly hmacKey?: string | undefined;
  }): (env: KvitbitEnv) => ValidationResult<ResolvedBotProtectionConfig>;
  (
    env: KvitbitEnv,
    raw: { readonly mode?: string | undefined; readonly hmacKey?: string | undefined },
  ): ValidationResult<ResolvedBotProtectionConfig>;
} = Fn.dual(2, resolveBotProtectionConfigImpl);

// --- Discriminated Push Config --------------------------------------------------------------

export interface ResolvedFcmCredentials {
  readonly projectId: string;
  readonly serviceAccount?: Redacted.Redacted<FcmServiceAccount> | undefined;
}

export interface ResolvedVapidCredentials {
  readonly publicKey: string;
  readonly privateKey: string;
  readonly subject: string;
}

export type ResolvedPushConfig =
  | { readonly mode: "disabled"; readonly tokenKey?: string | undefined }
  | {
      readonly mode: "console";
      readonly tokenKey?: string | undefined;
      readonly vapid?: ResolvedVapidCredentials | undefined;
    }
  | {
      readonly mode: "capture";
      readonly tokenKey?: string | undefined;
      readonly vapid?: ResolvedVapidCredentials | undefined;
    }
  | {
      readonly mode: "fcm";
      readonly tokenKey: string;
      readonly fcm: ResolvedFcmCredentials;
      readonly vapid?: ResolvedVapidCredentials | undefined;
    }
  | {
      readonly mode: "web-push";
      readonly tokenKey: string;
      readonly vapid: ResolvedVapidCredentials;
    }
  | {
      readonly mode: "fcm+web-push";
      readonly tokenKey: string;
      readonly fcm: ResolvedFcmCredentials;
      readonly vapid: ResolvedVapidCredentials;
    };

export interface RawPushConfig {
  readonly mode?: string | undefined;
  readonly tokenKey?: string | undefined;
  readonly fcmServiceAccountJson?: string | undefined;
  readonly fcmProjectId?: string | undefined;
  readonly vapidPublicKey?: string | undefined;
  readonly vapidPrivateKey?: string | undefined;
  readonly vapidSubject?: string | undefined;
}

const VAPID_SUBJECT_PATTERN = /^(?:mailto:\S+@\S+|https:\/\/\S+)$/;
const usesFcm = (mode: PushMode): boolean => mode === "fcm" || mode === "fcm+web-push";
const usesWebPush = (mode: PushMode): boolean => mode === "web-push" || mode === "fcm+web-push";

const resolvePushMode = (env: KvitbitEnv, raw: string | undefined): ValidationResult<PushMode> => {
  if (raw === undefined) return ok("disabled");
  if (!isPushMode(raw)) {
    return fail(
      "KVITBIT_PUSH_MODE",
      `must be one of ${Arr.join(PUSH_MODES, ", ")} (got ${encodeJsonString(raw)})`,
    );
  }
  if (env === "production" && !isProdPushMode(raw)) {
    return fail(
      "KVITBIT_PUSH_MODE",
      `non-production push mode '${raw}' is forbidden when KVITBIT_ENV=production`,
    );
  }
  return ok(raw);
};

const resolvePushTokenKey = (
  mode: PushMode,
  raw: string | undefined,
): ValidationResult<string | undefined> => {
  if (raw === undefined) {
    return usesFcm(mode) || usesWebPush(mode)
      ? fail(
          "KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY",
          `KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY is required when KVITBIT_PUSH_MODE=${mode}`,
        )
      : ok(undefined);
  }
  return isValidBase64Key32(raw)
    ? ok(raw)
    : fail("KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY", "must be 32 bytes of base64");
};

const resolveFcmCredentials = (
  mode: PushMode,
  json: string | undefined,
  projectOverride: string | undefined,
): ValidationResult<ResolvedFcmCredentials | undefined> => {
  if (!usesFcm(mode)) return ok(undefined);
  if (json === undefined) {
    return projectOverride === undefined
      ? fail(
          "KVITBIT_FCM_PROJECT_ID",
          `set KVITBIT_FCM_PROJECT_ID (for Cloud Run ADC) or KVITBIT_FCM_SERVICE_ACCOUNT_JSON when KVITBIT_PUSH_MODE=${mode}`,
        )
      : ok({ projectId: projectOverride });
  }
  const account = parseFcmServiceAccount(json);
  if (Option.isNone(account)) {
    return fail(
      "KVITBIT_FCM_SERVICE_ACCOUNT_JSON",
      "must be service-account JSON with client_email and private_key",
    );
  }
  const projectId = projectOverride ?? trimOptional(account.value.project_id);
  return projectId === undefined
    ? fail(
        "KVITBIT_FCM_PROJECT_ID",
        "set KVITBIT_FCM_PROJECT_ID or project_id in the service account",
      )
    : ok({ projectId, serviceAccount: Redacted.make(account.value) });
};

const resolveVapidCredentials = (
  mode: PushMode,
  raw: RawPushConfig,
): ValidationResult<ResolvedVapidCredentials | undefined> => {
  const publicKey = trimOptional(raw.vapidPublicKey);
  const privateKey = trimOptional(raw.vapidPrivateKey);
  const subject = trimOptional(raw.vapidSubject);
  if (!usesWebPush(mode) && publicKey === undefined) return ok(undefined);
  if (publicKey === undefined || base64UrlByteLength(publicKey) !== 65) {
    return fail("KVITBIT_VAPID_PUBLIC_KEY", "must be a 65-byte uncompressed P-256 key, base64url");
  }
  if (privateKey === undefined || base64UrlByteLength(privateKey) !== 32) {
    return fail("KVITBIT_VAPID_PRIVATE_KEY", "must be a 32-byte P-256 private key, base64url");
  }
  if (subject === undefined || !VAPID_SUBJECT_PATTERN.test(subject)) {
    return fail("KVITBIT_VAPID_SUBJECT", "must be a mailto: or https:// contact");
  }
  return ok({ publicKey, privateKey, subject });
};

const buildDiscriminatedPush = (
  mode: PushMode,
  tokenKey: string | undefined,
  fcm: ResolvedFcmCredentials | undefined,
  vapid: ResolvedVapidCredentials | undefined,
): ResolvedPushConfig => {
  if (mode === "disabled") return { mode, tokenKey };
  if (mode === "console" || mode === "capture") return { mode, tokenKey, vapid };
  if (mode === "fcm" && tokenKey !== undefined && fcm !== undefined) {
    return { mode, tokenKey, fcm, vapid };
  }
  if (mode === "web-push" && tokenKey !== undefined && vapid !== undefined) {
    return { mode, tokenKey, vapid };
  }
  if (
    mode === "fcm+web-push" &&
    tokenKey !== undefined &&
    fcm !== undefined &&
    vapid !== undefined
  ) {
    return { mode, tokenKey, fcm, vapid };
  }
  return { mode: "disabled" };
};

const resolvePushConfigImpl = (
  env: KvitbitEnv,
  raw: RawPushConfig,
): ValidationResult<ResolvedPushConfig> => {
  const mode = resolvePushMode(env, trimOptional(raw.mode));
  if (!mode.ok) return mode;
  const tokenKey = resolvePushTokenKey(mode.value, trimOptional(raw.tokenKey));
  if (!tokenKey.ok) return tokenKey;
  const fcm = resolveFcmCredentials(
    mode.value,
    trimOptional(raw.fcmServiceAccountJson),
    trimOptional(raw.fcmProjectId),
  );
  if (!fcm.ok) return fcm;
  const vapid = resolveVapidCredentials(mode.value, raw);
  if (!vapid.ok) return vapid;
  return ok(buildDiscriminatedPush(mode.value, tokenKey.value, fcm.value, vapid.value));
};

export const resolvePushConfig: {
  (raw: RawPushConfig): (env: KvitbitEnv) => ValidationResult<ResolvedPushConfig>;
  (env: KvitbitEnv, raw: RawPushConfig): ValidationResult<ResolvedPushConfig>;
} = Fn.dual(2, resolvePushConfigImpl);

export const pushConfigFromEnv = (
  envMap: Readonly<Record<string, string | undefined>>,
): RawPushConfig => ({
  mode: envMap["KVITBIT_PUSH_MODE"],
  tokenKey: envMap["KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY"],
  fcmServiceAccountJson: envMap["KVITBIT_FCM_SERVICE_ACCOUNT_JSON"],
  fcmProjectId: envMap["KVITBIT_FCM_PROJECT_ID"],
  vapidPublicKey: envMap["KVITBIT_VAPID_PUBLIC_KEY"],
  vapidPrivateKey: envMap["KVITBIT_VAPID_PRIVATE_KEY"],
  vapidSubject: envMap["KVITBIT_VAPID_SUBJECT"],
});

// --- Discriminated Webhook Config -----------------------------------------------------------

export type ResolvedWebhookCipher =
  | { readonly _tag: "key"; readonly secretKey: string }
  | { readonly _tag: "dev-fallback" }
  | { readonly _tag: "unconfigured" };

export type ResolvedWebhookConfig =
  | { readonly mode: "disabled"; readonly cipher: ResolvedWebhookCipher }
  | { readonly mode: "console"; readonly cipher: ResolvedWebhookCipher }
  | { readonly mode: "capture"; readonly cipher: ResolvedWebhookCipher }
  | { readonly mode: "http"; readonly cipher: ResolvedWebhookCipher };

export interface RawWebhookConfig {
  readonly mode?: string | undefined;
  readonly secretKey?: string | undefined;
}

const resolveWebhookMode = (
  env: KvitbitEnv,
  raw: string | undefined,
): ValidationResult<WebhookMode> => {
  if (raw === undefined) return ok("disabled");
  if (!isWebhookMode(raw)) {
    return fail(
      "KVITBIT_WEBHOOK_MODE",
      `must be one of ${Arr.join(WEBHOOK_MODES, ", ")} (got ${encodeJsonString(raw)})`,
    );
  }
  if (env === "production" && !isProdWebhookMode(raw)) {
    return fail(
      "KVITBIT_WEBHOOK_MODE",
      `non-production webhook mode '${raw}' is forbidden when KVITBIT_ENV=production`,
    );
  }
  return ok(raw);
};

const resolveWebhookCipher = (
  env: KvitbitEnv,
  mode: WebhookMode,
  raw: string | undefined,
): ValidationResult<ResolvedWebhookCipher> => {
  if (raw === undefined) {
    if (env === "production" && mode === "http") {
      return fail(
        "KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY",
        "KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY is required when KVITBIT_WEBHOOK_MODE=http in production",
      );
    }
    return ok(env === "production" ? { _tag: "unconfigured" } : { _tag: "dev-fallback" });
  }
  return isValidBase64Key32(raw)
    ? ok({ _tag: "key", secretKey: raw })
    : fail("KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY", "must be 32 bytes of base64");
};

const resolveWebhookConfigImpl = (
  env: KvitbitEnv,
  raw: RawWebhookConfig,
): ValidationResult<ResolvedWebhookConfig> => {
  const mode = resolveWebhookMode(env, trimOptional(raw.mode));
  if (!mode.ok) return mode;
  const cipher = resolveWebhookCipher(env, mode.value, trimOptional(raw.secretKey));
  if (!cipher.ok) return cipher;
  return ok({ mode: mode.value, cipher: cipher.value });
};

export const resolveWebhookConfig: {
  (raw: RawWebhookConfig): (env: KvitbitEnv) => ValidationResult<ResolvedWebhookConfig>;
  (env: KvitbitEnv, raw: RawWebhookConfig): ValidationResult<ResolvedWebhookConfig>;
} = Fn.dual(2, resolveWebhookConfigImpl);

export const webhookConfigFromEnv = (
  envMap: Readonly<Record<string, string | undefined>>,
): RawWebhookConfig => ({
  mode: envMap["KVITBIT_WEBHOOK_MODE"],
  secretKey: envMap["KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY"],
});

// --- Discriminated Bank Mail & Secrets Config -----------------------------------------------

export type ResolvedBankMailDomain =
  | { readonly configured: false }
  | { readonly configured: true; readonly domain: string };

export const resolveBankMailDomain = (raw: string | null | undefined): ResolvedBankMailDomain => {
  const trimmed = trimOptional(raw ?? undefined);
  return trimmed === undefined
    ? { configured: false }
    : { configured: true, domain: Str.toLowerCase(trimmed) };
};

export type ResolvedBankMailConfig =
  | { readonly enabled: false }
  | {
      readonly enabled: true;
      readonly domain: string;
      readonly webhookSecret?: Redacted.Redacted<string>;
    };

export interface RawBankMailConfig {
  readonly domain?: string | undefined;
  readonly webhookSecret?: string | undefined;
}

const resolveBankMailConfigImpl = (
  raw: RawBankMailConfig,
  workload: ServerWorkload = "server",
): ValidationResult<ResolvedBankMailConfig> => {
  const domainRaw = trimOptional(raw.domain);
  const secret = trimOptional(raw.webhookSecret);
  if (domainRaw === undefined && secret === undefined) return ok({ enabled: false });
  if (domainRaw === undefined) {
    return fail(
      "KVITBIT_BANK_MAIL_DOMAIN",
      "KVITBIT_BANK_MAIL_DOMAIN is required when KVITBIT_BANK_MAIL_WEBHOOK_SECRET is set",
    );
  }
  const domain = Str.toLowerCase(domainRaw);
  if (!isValidDomain(domain)) {
    return fail(
      "KVITBIT_BANK_MAIL_DOMAIN",
      "KVITBIT_BANK_MAIL_DOMAIN must be a valid domain name (e.g. kvitbit.com)",
    );
  }
  if (workload === "worker") return ok({ enabled: true, domain });
  if (secret === undefined) {
    return fail(
      "KVITBIT_BANK_MAIL_WEBHOOK_SECRET",
      "KVITBIT_BANK_MAIL_WEBHOOK_SECRET is required when KVITBIT_BANK_MAIL_DOMAIN is set",
    );
  }
  return ok({ enabled: true, domain, webhookSecret: Redacted.make(secret) });
};

export const resolveBankMailConfig: {
  (workload?: ServerWorkload): (raw: RawBankMailConfig) => ValidationResult<ResolvedBankMailConfig>;
  (raw: RawBankMailConfig, workload?: ServerWorkload): ValidationResult<ResolvedBankMailConfig>;
} = Fn.dual((args) => Predicate.isObject(args[0]), resolveBankMailConfigImpl);

export const bankMailConfigFromEnv = (
  envMap: Readonly<Record<string, string | undefined>>,
): RawBankMailConfig => ({
  domain: envMap["KVITBIT_BANK_MAIL_DOMAIN"],
  webhookSecret: envMap["KVITBIT_BANK_MAIL_WEBHOOK_SECRET"],
});

// --- Discriminated Edge Config --------------------------------------------------------------

export type ResolvedEdgeConfig =
  | { readonly provider: "gcp" }
  | { readonly provider: "cloudflare"; readonly originSecret?: Redacted.Redacted<string> };

export interface EdgeConfigInput {
  readonly provider?: string | undefined;
  readonly originSecret?: string | undefined;
}

const resolveEdgeConfigImpl = (
  env: KvitbitEnv,
  raw: EdgeConfigInput,
  workload: ServerWorkload = "server",
): ValidationResult<ResolvedEdgeConfig> => {
  const provider = trimOptional(raw.provider) ?? "gcp";
  if (provider === "gcp") return ok({ provider });
  if (provider !== "cloudflare") {
    return fail("KVITBIT_EDGE_PROVIDER", "KVITBIT_EDGE_PROVIDER must be gcp or cloudflare");
  }
  if (workload === "worker") return ok({ provider });
  const originSecret = trimOptional(raw.originSecret);
  if (originSecret !== undefined) {
    return ok({ provider, originSecret: Redacted.make(originSecret) });
  }
  if (env === "production") {
    return fail(
      "KVITBIT_EDGE_ORIGIN_SECRET",
      "KVITBIT_EDGE_ORIGIN_SECRET is required for the production Cloudflare edge",
    );
  }
  return ok({ provider });
};

export const resolveEdgeConfig: {
  (
    raw: EdgeConfigInput,
    workload?: ServerWorkload,
  ): (env: KvitbitEnv) => ValidationResult<ResolvedEdgeConfig>;
  (
    env: KvitbitEnv,
    raw: EdgeConfigInput,
    workload?: ServerWorkload,
  ): ValidationResult<ResolvedEdgeConfig>;
} = Fn.dual((args) => Predicate.isString(args[0]), resolveEdgeConfigImpl);

// --- Explicit 4-Role Database Resolution ----------------------------------------------------

/** Reads a database connection URL for `role`, preferring the explicit role variable over legacy names. */
const readDatabaseRoleEnvImpl = (
  envMap: Readonly<Record<string, string | undefined>>,
  role: DatabaseRole,
): string | undefined =>
  trimOptional(envMap[DATABASE_ROLE_ENV_VARS[role]]) ??
  trimOptional(envMap[LEGACY_DATABASE_ROLE_ENV_VARS[role]]);

export const readDatabaseRoleEnv: {
  (
    role: DatabaseRole,
  ): (envMap: Readonly<Record<string, string | undefined>>) => string | undefined;
  (envMap: Readonly<Record<string, string | undefined>>, role: DatabaseRole): string | undefined;
} = Fn.dual(2, readDatabaseRoleEnvImpl);

/** Validates database connection roles for a `server` or `worker` workload. */
const validateWorkloadDatabaseRolesImpl = (
  envMap: Readonly<Record<string, string | undefined>>,
  workload: ServerWorkload,
): ValidationResult<void> => {
  const appPool = readDatabaseRoleEnv(envMap, "APP_POOL");
  if (workload === "server") {
    if (appPool === undefined) {
      return fail(
        "DATABASE_URL",
        `${DATABASE_ROLE_ENV_VARS.APP_POOL} (or DATABASE_URL) must be non-empty`,
      );
    }
    if (
      envMap["KVITBIT_RUNNER_MODE"] === "cluster" &&
      !isDirectPostgresUrl(readDatabaseRoleEnv(envMap, "APP_DIRECT_LISTEN"))
    ) {
      return fail(
        "SERVER_DATABASE_URL_DIRECT",
        `Cluster HTTP servers require a direct Postgres URL in ${DATABASE_ROLE_ENV_VARS.APP_DIRECT_LISTEN} (or SERVER_DATABASE_URL_DIRECT) for LISTEN`,
      );
    }
    return ok(undefined);
  }
  const runnerDirect = readDatabaseRoleEnv(envMap, "RUNNER_DIRECT");
  if (runnerDirect === undefined && appPool === undefined) {
    return fail(
      "DATABASE_URL",
      `${DATABASE_ROLE_ENV_VARS.RUNNER_DIRECT}, DATABASE_URL_UNPOOLED, or DATABASE_URL must be non-empty`,
    );
  }
  return ok(undefined);
};

export const validateWorkloadDatabaseRoles: {
  (
    workload: ServerWorkload,
  ): (envMap: Readonly<Record<string, string | undefined>>) => ValidationResult<void>;
  (
    envMap: Readonly<Record<string, string | undefined>>,
    workload: ServerWorkload,
  ): ValidationResult<void>;
} = Fn.dual(2, validateWorkloadDatabaseRolesImpl);
