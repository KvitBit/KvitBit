/**
 * WebhookSender and WebhookSecretCipher adapters (ADR-0011): HMAC-SHA256 signed HTTPS POSTs
 * with a connect-time SSRF guard, disabled/console/capture senders and the AES-256-GCM cipher.
 */
export { isForbiddenAddress } from "./address";
export {
  DEV_WEBHOOK_SECRET_KEY,
  layerUnconfiguredWebhookSecretCipher,
  layerWebhookSecretCipher,
  makeWebhookSecretCipher,
} from "./cipher";
export { makeHttpWebhookSender, validateWebhookUrl } from "./http";
export {
  type CaptureWebhookSender,
  disabledWebhookSender,
  layerDisabledWebhooks,
  makeCaptureWebhookSender,
  makeConsoleWebhookSender,
  type WebhookSenderService,
} from "./local";
export {
  EVENT_ID_HEADER,
  generateWebhookSecret,
  SIGNATURE_HEADER,
  type SignInput,
  signedHeaders,
  signWebhook,
  TIMESTAMP_HEADER,
  type VerifyWebhookInput,
  verifyWebhookSignature,
} from "./sign";
