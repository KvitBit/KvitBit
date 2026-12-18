/**
 * WebhookSender and WebhookSecretCipher adapters (ADR-0011): HMAC-SHA256 signed HTTPS POSTs
 * with a connect-time SSRF guard, disabled/console/capture senders and the AES-256-GCM cipher.
 */
export {
  DEV_WEBHOOK_SECRET_KEY,
  layerUnconfiguredWebhookSecretCipher,
  layerWebhookSecretCipher,
  makeWebhookSecretCipher,
} from "./cipher";
export { makeHttpWebhookSender } from "./http";
export {
  type CaptureWebhookSender,
  disabledWebhookSender,
  layerDisabledWebhooks,
  makeCaptureWebhookSender,
  makeConsoleWebhookSender,
} from "./local";
export { generateWebhookSecret, signedHeaders, verifyWebhookSignature } from "./sign";
