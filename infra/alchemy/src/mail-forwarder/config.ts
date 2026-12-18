import * as Arr from "effect/Array";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

const trailingDotPattern = /\.$/;

export type MailRelayMode = "archive-only" | "resend";

export interface BankMailConfig {
  readonly domain: string;
  readonly webhookUrl: string;
  readonly webhookSecret: string;
}

export interface MailForwarderConfigValues {
  readonly domain: string;
  readonly mxHost: string;
  readonly forwardTo: string;
  readonly forwardFrom: string;
  readonly aliases: ReadonlyArray<string>;
  readonly allowedRecipients: ReadonlySet<string>;
  readonly archiveBucket: string;
  readonly relayMode: MailRelayMode;
  readonly resendApiKey: Option.Option<Redacted.Redacted<string>>;
  readonly smtpPort: number;
  readonly healthPort: number;
  readonly tlsCertPath: Option.Option<string>;
  readonly tlsKeyPath: Option.Option<string>;
  readonly bankMail?: BankMailConfig;
}

export class InvalidMailForwarderConfig extends Schema.TaggedError<
  InvalidMailForwarderConfig,
  { readonly brand: unique symbol }
>()("InvalidMailForwarderConfig", {
  field: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return `Invalid mail forwarder config (${this.field}): ${this.reason}`;
  }
}

const optionalNonEmpty = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(
      Option.flatMap((value) => {
        const trimmed = Str.trim(value);
        return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
      }),
    ),
  );

const rawMailForwarderConfig = Config.all({
  domain: Config.String("KVITBIT_MAIL_DOMAIN"),
  mxHost: optionalNonEmpty("KVITBIT_MAIL_MX_HOST"),
  forwardTo: Config.String("KVITBIT_MAIL_FORWARD_TO"),
  forwardFrom: optionalNonEmpty("KVITBIT_MAIL_FORWARD_FROM"),
  aliasesRaw: Config.String("KVITBIT_MAIL_ALIASES"),
  archiveBucket: Config.String("KVITBIT_MAIL_ARCHIVE_BUCKET"),
  relayMode: Config.Literals(["archive-only", "resend"] as const, "KVITBIT_MAIL_RELAY_MODE").pipe(
    Config.withDefault("archive-only" as const),
  ),
  resendApiKey: Config.option(Config.Redacted("RESEND_API_KEY")),
  smtpPort: Config.Int("KVITBIT_MAIL_PORT").pipe(Config.withDefault(2525)),
  healthPort: Config.Int("KVITBIT_MAIL_HEALTH_PORT").pipe(Config.withDefault(8081)),
  tlsCertPath: optionalNonEmpty("KVITBIT_MAIL_TLS_CERT_PATH"),
  tlsKeyPath: optionalNonEmpty("KVITBIT_MAIL_TLS_KEY_PATH"),
  bankMailDomain: optionalNonEmpty("KVITBIT_BANK_MAIL_DOMAIN"),
  bankMailWebhookUrl: optionalNonEmpty("KVITBIT_BANK_MAIL_WEBHOOK_URL"),
  bankMailWebhookSecret: optionalNonEmpty("KVITBIT_BANK_MAIL_WEBHOOK_SECRET"),
});

const resolveBankMailConfig = (raw: {
  readonly bankMailDomain: Option.Option<string>;
  readonly bankMailWebhookUrl: Option.Option<string>;
  readonly bankMailWebhookSecret: Option.Option<string>;
}): Effect.Effect<BankMailConfig | undefined, InvalidMailForwarderConfig> => {
  const hasDomain = Option.isSome(raw.bankMailDomain);
  const hasUrl = Option.isSome(raw.bankMailWebhookUrl);
  const hasSecret = Option.isSome(raw.bankMailWebhookSecret);
  if (!(hasDomain || hasUrl || hasSecret)) {
    return Effect.undefined;
  }
  if (!Option.isSome(raw.bankMailDomain)) {
    return Effect.fail(
      InvalidMailForwarderConfig.make({
        field: "KVITBIT_BANK_MAIL_DOMAIN",
        reason: "required when bank mail webhook env vars are set",
      }),
    );
  }
  if (!Option.isSome(raw.bankMailWebhookUrl)) {
    return Effect.fail(
      InvalidMailForwarderConfig.make({
        field: "KVITBIT_BANK_MAIL_WEBHOOK_URL",
        reason: "required when bank mail env vars are set",
      }),
    );
  }
  if (!Option.isSome(raw.bankMailWebhookSecret)) {
    return Effect.fail(
      InvalidMailForwarderConfig.make({
        field: "KVITBIT_BANK_MAIL_WEBHOOK_SECRET",
        reason: "required when bank mail env vars are set",
      }),
    );
  }
  const domain = Str.replace(trailingDotPattern, "")(Str.toLowerCase(raw.bankMailDomain.value));
  if (domain.length === 0) {
    return Effect.fail(
      InvalidMailForwarderConfig.make({
        field: "KVITBIT_BANK_MAIL_DOMAIN",
        reason: "must be non-empty",
      }),
    );
  }
  const webhookUrl = raw.bankMailWebhookUrl.value;
  const parsedUrl = Result.try(() => new URL(webhookUrl));
  if (
    Result.isFailure(parsedUrl) ||
    (parsedUrl.success.protocol !== "https:" && parsedUrl.success.protocol !== "http:")
  ) {
    return Effect.fail(
      InvalidMailForwarderConfig.make({
        field: "KVITBIT_BANK_MAIL_WEBHOOK_URL",
        reason: "must be a valid http(s) URL",
      }),
    );
  }
  return Effect.succeed({
    domain,
    webhookUrl,
    webhookSecret: raw.bankMailWebhookSecret.value,
  });
};

export const loadMailForwarderConfig: Effect.Effect<
  MailForwarderConfigValues,
  Config.ConfigError | InvalidMailForwarderConfig
> = Effect.gen(function* () {
  const raw = yield* rawMailForwarderConfig;
  const domain = Str.replace(trailingDotPattern, "")(Str.toLowerCase(Str.trim(raw.domain)));
  if (domain.length === 0) {
    return yield* InvalidMailForwarderConfig.make({
      field: "KVITBIT_MAIL_DOMAIN",
      reason: "must be non-empty",
    });
  }

  const mxHost = raw.mxHost.pipe(
    Option.getOrElse(() => `mx.${domain}`),
    Str.toLowerCase,
    Str.replace(trailingDotPattern, ""),
  );
  const forwardTo = Str.toLowerCase(Str.trim(raw.forwardTo));
  const forwardFrom = raw.forwardFrom.pipe(
    Option.getOrElse(() => `forwarder@${domain}`),
    Str.toLowerCase,
  );
  const archiveBucket = Str.trim(raw.archiveBucket);
  const aliases = [
    ...new Set(
      Arr.filter(
        Arr.map(Str.split(raw.aliasesRaw, ","), (item) => Str.toLowerCase(Str.trim(item))),
        (item) => item.length > 0,
      ),
    ),
  ];

  if (aliases.length === 0) {
    return yield* InvalidMailForwarderConfig.make({
      field: "KVITBIT_MAIL_ALIASES",
      reason: "must contain at least one explicit alias",
    });
  }
  if (raw.relayMode === "resend" && Option.isNone(raw.resendApiKey)) {
    return yield* InvalidMailForwarderConfig.make({
      field: "RESEND_API_KEY",
      reason: "required when KVITBIT_MAIL_RELAY_MODE=resend",
    });
  }

  const bankMail = yield* resolveBankMailConfig(raw);
  const allowedRecipients = new Set(Arr.map(aliases, (alias) => `${alias}@${domain}`));

  const base: MailForwarderConfigValues = {
    domain,
    mxHost,
    forwardTo,
    forwardFrom,
    aliases,
    allowedRecipients,
    archiveBucket,
    relayMode: raw.relayMode,
    resendApiKey: raw.resendApiKey,
    smtpPort: raw.smtpPort,
    healthPort: raw.healthPort,
    tlsCertPath: raw.tlsCertPath,
    tlsKeyPath: raw.tlsKeyPath,
  };
  return bankMail === undefined ? base : { ...base, bankMail };
});
