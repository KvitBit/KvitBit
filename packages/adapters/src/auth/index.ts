/**
 * Authentication adapters: the Better Auth configuration and `kvb_` Workspace API Keys.
 * Better Auth stays at the edge and hands core only a `UserId` (core-ports section 6).
 */

export type {
  ApiKeyId,
  ApiKeyParts,
  ApiKeyRejection,
  ApiKeyToken,
  IssuedApiKey,
} from "./api-key";
export {
  API_KEY_PREFIX,
  API_KEY_SECRET_BYTES,
  apiKeyMatches,
  generateApiKey,
  hashApiKey,
  isApiKeyBearer,
  parseApiKey,
  verifyApiKey,
} from "./api-key";
export type {
  Auth,
  AuthConfig,
  BeforeHook,
  ChatGptOAuthCredentials,
  OAuthPairCredentials,
  SecurityEvent,
  SecurityNotice,
} from "./better-auth";
export {
  AUTH_CLIENT_IP_HEADER,
  authOptions,
  authTables,
  BOT_PROOF_HEADER,
  BOT_PROTECTED_PATHS,
  botProtectionHook,
  CLIENT_METADATA_GUARD_MAX_BYTES,
  CLIENT_METADATA_MAX_BYTES,
  emailRateLimitHook,
  FRESH_SESSION_MAX_AGE_SECONDS,
  guardClientMetadataFetch,
  isSessionFresh,
  makeAuth,
  OAUTH_CONSENT_DISABLED_PATHS,
  oauthAuthorizeHook,
  oauthRegisterHook,
  resetSignInHook,
  SHARED_DEVICE_HEADER,
  securityNoticeHook,
} from "./better-auth";
export type {
  EmailRateLimitDecision,
  EmailRateLimiter,
  EmailRateLimitRule,
} from "./email-rate-limit";
export {
  EMAIL_RATE_LIMIT,
  EmailRateLimitUnavailable,
  emailRateLimitKey,
  makeEmailRateLimiter,
} from "./email-rate-limit";
export { generateId } from "./ids";
