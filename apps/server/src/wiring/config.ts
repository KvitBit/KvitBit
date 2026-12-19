/**
 * Environment configuration for driven-port adapters (`apps/server/src/wiring/**`).
 */

import {
  InvalidRuntimeConfig,
  liftValidation,
  type ResolvedBankMailDomain,
  resolveBankMailDomain,
  resolveBlobConfig,
  toConfigError,
} from "@kvitbit/config-contract";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Str from "effect/String";
import { loadKvitbitEnv, loadValidatedAppOrigin } from "../config-contract";

export interface EmailWiringConfig {
  readonly mode?: string | undefined;
  readonly from?: string | undefined;
  readonly resendApiKey: Option.Option<Redacted.Redacted<string>>;
  readonly smtpUrl: Option.Option<Redacted.Redacted<string>>;
}

export type BlobWiringConfig =
  | { readonly driver: "local"; readonly localDir: string }
  | {
      readonly driver: "gcs";
      readonly bucket: string;
      /** Projection for `AttachmentInventoryLive` without modifying files outside WS-03B1 scope. */
      readonly gcsBucket: Option.Option<string>;
      readonly gcsProject: Option.Option<string>;
    };

export interface ShareSecretsConfig {
  readonly authSecret: Redacted.Redacted<string>;
  readonly shareKeyVersion: number;
  readonly appOrigin: string;
  readonly bankMail: ResolvedBankMailDomain;
}

export interface PdfWiringConfig {
  readonly chromiumPath: string;
}

const optionalTrimmedString = (
  name: string,
): Effect.Effect<string | undefined, Config.ConfigError> =>
  Config.String(name).pipe(
    Config.option,
    Effect.map((opt) =>
      opt.pipe(
        Option.flatMap((v) => {
          const trimmed = Str.trim(v);
          return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
        }),
        Option.getOrUndefined,
      ),
    ),
  );

const optionalNonEmptyRedacted = (
  name: string,
): Effect.Effect<Option.Option<Redacted.Redacted<string>>, Config.ConfigError> =>
  Config.Redacted(name).pipe(
    Config.option,
    Effect.map((opt) =>
      Option.flatMap(opt, (secret) =>
        secret.pipe(Redacted.value, Str.trim).length > 0 ? Option.some(secret) : Option.none(),
      ),
    ),
  );

export const EmailWiringConfigSchema: Effect.Effect<EmailWiringConfig, Config.ConfigError> =
  Effect.gen(function* () {
    const mode = yield* optionalTrimmedString("KVITBIT_EMAIL_MODE");
    const from = yield* optionalTrimmedString("EMAIL_FROM");
    const resendApiKey = yield* optionalNonEmptyRedacted("RESEND_API_KEY");
    const smtpUrl = yield* optionalNonEmptyRedacted("KVITBIT_SMTP_URL");
    return { mode, from, resendApiKey, smtpUrl } satisfies EmailWiringConfig;
  });

export const BlobWiringConfigSchema: Effect.Effect<BlobWiringConfig, Config.ConfigError> =
  Effect.gen(function* () {
    const env = yield* loadKvitbitEnv;
    const driver = yield* optionalTrimmedString("KVITBIT_BLOB_DRIVER");
    const localDir = yield* optionalTrimmedString("KVITBIT_BLOB_DIR");
    const bucket = yield* optionalTrimmedString("KVITBIT_BLOB_BUCKET");
    const gcsProject = yield* optionalTrimmedString("KVITBIT_GCS_PROJECT");
    const resolved = yield* liftValidation(
      resolveBlobConfig(env, { driver, bucket, localDir, gcsProject }),
    );
    return resolved.driver === "local"
      ? resolved
      : {
          driver: "gcs",
          bucket: resolved.bucket,
          gcsBucket: Option.some(resolved.bucket),
          gcsProject: Option.fromUndefinedOr(resolved.gcsProject),
        };
  });

export const ShareSecretsConfigSchema: Effect.Effect<ShareSecretsConfig, Config.ConfigError> =
  Effect.gen(function* () {
    const authSecret = yield* Config.Redacted("BETTER_AUTH_SECRET");
    if (authSecret.pipe(Redacted.value, Str.trim).length === 0) {
      return yield* Fn.pipe(
        toConfigError(
          InvalidRuntimeConfig.make({
            field: "BETTER_AUTH_SECRET",
            reason: "BETTER_AUTH_SECRET must be non-empty",
          }),
        ),
        Effect.fail,
      );
    }
    const shareKeyVersion = yield* Config.Int("KVITBIT_SHARE_KEY_VERSION").pipe(
      Config.withDefault(1),
    );
    const appOrigin = yield* loadValidatedAppOrigin;
    const rawDomain = yield* optionalTrimmedString("KVITBIT_BANK_MAIL_DOMAIN");
    return {
      authSecret,
      shareKeyVersion,
      appOrigin,
      bankMail: resolveBankMailDomain(rawDomain),
    } satisfies ShareSecretsConfig;
  });

export const PdfWiringConfigSchema: Config.Config<PdfWiringConfig> = Config.all({
  chromiumPath: Config.String("KVITBIT_CHROMIUM_PATH").pipe(
    Config.withDefault("/usr/bin/chromium"),
  ),
});

export const SecretBoxConfigSchema = Effect.gen(function* () {
  const keys = yield* Config.option(Config.Redacted("KVITBIT_SECRETS_KEYS"));
  const activeKid = yield* Config.option(Config.String("KVITBIT_SECRETS_ACTIVE_KID"));
  const presentKeys = Option.filter(keys, (value) =>
    Str.isNonEmpty(value.pipe(Redacted.value, Str.trim)),
  );
  const presentKid = activeKid.pipe(Option.map(Str.trim), Option.filter(Str.isNonEmpty));
  if (Option.isNone(presentKeys)) {
    return Option.none();
  }
  if (Option.isNone(presentKid)) {
    return yield* Fn.pipe(
      InvalidRuntimeConfig.make({
        field: "KVITBIT_SECRETS_ACTIVE_KID",
        reason: "KVITBIT_SECRETS_ACTIVE_KID must be set when KVITBIT_SECRETS_KEYS is set",
      }),
      toConfigError,
      Effect.fail,
    );
  }
  return Option.some({ keys: presentKeys.value, activeKid: presentKid.value });
});
