import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
/**
 * Live `EmailSender` port wiring under the typed-mode contract:
 * - `production`: real transport (`resend`, `smtp`, or `resend+smtp`) + explicit `EMAIL_FROM`
 *   required at boot, wrapped with structured delivery-failure logging. Non-prod modes (`capture`,
 *   `console`, `disabled`) and missing config fail fast at layer construction — there is no
 *   runtime reject-stub.
 * - `staging` / `preview`: real transport + explicit `EMAIL_FROM` required unless
 *   `KVITBIT_EMAIL_MODE=capture` or `KVITBIT_EMAIL_MODE=console` is explicitly declared.
 * - `development` / `test`: zero-config local DX (`console`/`capture`).
 */

import {
  CONSOLE_PROVIDER,
  layerSmtp,
  makeCaptureEmailSender,
  makeFallbackEmailSender,
  makeResendEmailSender,
  SMTP_DEFAULT_TIMEOUTS,
  type SmtpTransportOptions,
} from "@kvitbit/adapters/email";
import { EmailRejected, EmailSender } from "@kvitbit/domain/ports";
import type * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Redacted from "effect/Redacted";
import {
  BootRuntimeConfig,
  type KvitbitEnv,
  liftValidation,
  type ResolvedEmailConfig,
  resolveEmailConfig,
  resolveKvitbitEnv,
} from "../config-contract";
import type { EmailWiringConfig } from "./config";

const emailKinds: Readonly<Record<string, string>> = {
  E01: "verification",
  E02: "magic-link",
  E03: "password-reset",
  E04: "invitation",
  E07: "change-email",
};

const authEmailKind = (template: string | undefined): string | undefined =>
  template !== undefined && EffectRecord.has(emailKinds, template)
    ? emailKinds[template]
    : undefined;

const makeConsoleEmailSender = (): EmailSender["Service"] =>
  EmailSender.of({
    send: Effect.fn("EmailSender.send")((message, { idempotencyKey }) =>
      Effect.logInfo("Email (not sent)").pipe(
        Effect.annotateLogs({
          emailKind: authEmailKind(message.tags["template"]) ?? "other",
        }),
        Effect.as({ provider: CONSOLE_PROVIDER, providerMessageId: idempotencyKey }),
      ),
    ),
  });

const logDeliveryFailures = (sender: EmailSender["Service"]): EmailSender["Service"] => {
  const send: EmailSender["Service"]["send"] = Effect.fn("EmailSender.send")((message, options) =>
    sender.send(message, options).pipe(
      Effect.tapError((error) => {
        const emailKind = authEmailKind(message.tags["template"]);
        if (emailKind === undefined) return Effect.void;
        return Effect.logError(
          Schema.is(EmailRejected)(error) ? "Email delivery rejected" : "Email delivery failed",
        ).pipe(
          Effect.annotateLogs({
            event: error._tag,
            emailKind,
            reason: "Email provider failed to deliver",
          }),
        );
      }),
    ),
  );
  return EmailSender.of({ send });
};

/** Parses `smtp://` or `smtps://` URL into nodemailer transport options. */
export const parseSmtpUrl = (
  rawUrl: string,
): {
  readonly transport: SmtpTransportOptions;
  readonly domain: string;
} => {
  const url = new URL(rawUrl);
  const secure = url.protocol === "smtps:";
  const defaultPort = secure ? 465 : 587;
  const port = url.port !== "" ? Number.parseInt(url.port, 10) : defaultPort;
  const auth =
    url.username !== "" || url.password !== ""
      ? {
          user: decodeURIComponent(url.username),
          pass: decodeURIComponent(url.password),
        }
      : undefined;
  const authFields = auth !== undefined ? { auth } : {};
  return {
    transport: {
      ...SMTP_DEFAULT_TIMEOUTS,
      host: url.hostname,
      port,
      secure,
      ...authFields,
    },
    domain: url.hostname || "kvitbit.local",
  };
};

const acquireSmtpSender = (rawUrl: Redacted.Redacted<string> | undefined, from: string) => {
  const { transport, domain } = parseSmtpUrl(rawUrl === undefined ? "" : Redacted.value(rawUrl));
  return Layer.build(layerSmtp(transport, { from, messageIdDomain: domain })).pipe(
    Effect.flatMap((ctx) => Effect.provide(EmailSender, ctx)),
  );
};

const acquireResendSender = ({ resendApiKey, from }: ResolvedEmailConfig) =>
  makeResendEmailSender({ apiKey: resendApiKey ?? Redacted.make(""), from });

const acquireEmailSender = Effect.fnUntraced(function* (resolved: ResolvedEmailConfig) {
  switch (resolved.mode) {
    case "console":
      return makeConsoleEmailSender();
    case "capture":
      return yield* makeCaptureEmailSender;
    case "resend":
      return yield* acquireResendSender(resolved);
    case "smtp":
      return yield* acquireSmtpSender(resolved.smtpUrl, resolved.from);
    case "resend+smtp": {
      const resend = yield* acquireResendSender(resolved);
      const smtp = yield* acquireSmtpSender(resolved.smtpUrl, resolved.from);
      return makeFallbackEmailSender({ primary: resend, secondary: smtp });
    }
  }
});

/**
 * Builds an `EmailSender` layer from explicit config and environment (used by live wiring and
 * tests). Fails fast with `Config.ConfigError` whenever the typed-mode contract is violated.
 */
const makeEmailSenderLayerImpl = (
  config: EmailWiringConfig,
  envOrNodeEnv: KvitbitEnv | string = "development",
): Layer.Layer<EmailSender, Config.ConfigError> =>
  Layer.effect(
    EmailSender,
    Effect.gen(function* () {
      const env = yield* liftValidation(resolveKvitbitEnv({ kvitbitEnv: envOrNodeEnv }));
      const resolved = yield* liftValidation(
        resolveEmailConfig(env, {
          emailMode: config.mode,
          emailFrom: config.from,
          resendApiKey: Option.isSome(config.resendApiKey)
            ? Redacted.value(config.resendApiKey.value)
            : undefined,
          smtpUrl: Option.isSome(config.smtpUrl) ? Redacted.value(config.smtpUrl.value) : undefined,
        }),
      );

      const sender = yield* acquireEmailSender(resolved);
      return env === "production" ? logDeliveryFailures(sender) : sender;
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));

export const makeEmailSenderLayer: {
  (env?: string): (config: EmailWiringConfig) => ReturnType<typeof makeEmailSenderLayerImpl>;
  (config: EmailWiringConfig, env?: string): ReturnType<typeof makeEmailSenderLayerImpl>;
} = Fn.dual((args) => Predicate.isObject(args[0]), makeEmailSenderLayerImpl);

/** Live `EmailSender` configured from validated `BootRuntimeConfig`. */
export const EmailSenderLive: Layer.Layer<EmailSender, Config.ConfigError, BootRuntimeConfig> =
  BootRuntimeConfig.pipe(
    Effect.map((boot) =>
      makeEmailSenderLayer(
        {
          mode: boot.email.mode,
          from: boot.email.from,
          resendApiKey: Option.fromUndefinedOr(boot.email.resendApiKey),
          smtpUrl: Option.fromUndefinedOr(boot.email.smtpUrl),
        },
        boot.env,
      ),
    ),
    Layer.unwrap,
  );
