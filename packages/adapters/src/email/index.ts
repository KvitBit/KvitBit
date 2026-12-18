/**
 * EmailSender adapters (core-ports section 6): Resend, SMTP, fallback, allowlist guard,
 * capture (tests) and console (dev).
 */
export { makeAllowlistEmailSender } from "./allowlist";
export { CAPTURE_PROVIDER, layerCapture, makeCaptureEmailSender } from "./capture";
export { CONSOLE_PROVIDER, makeConsoleEmailSender } from "./console";
export { makeFallbackEmailSender } from "./fallback";
export { layerResend, makeResendEmailSender, RESEND_PROVIDER } from "./resend";
export type { EmailSenderService } from "./shared";
export {
  layerSmtp,
  makeSmtpEmailSender,
  SMTP_DEFAULT_TIMEOUTS,
  SMTP_PROVIDER,
  type SmtpTransportOptions,
} from "./smtp";
