/**
 * Authentication adapters: the Better Auth configuration and `kvb_` Workspace API Keys.
 * Better Auth stays at the edge and hands core only a `UserId` (core-ports section 6).
 */

export {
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
  SecurityNotice,
} from "./better-auth";
export {
  API_KEY_PLUGIN_PATHS,
  AUTH_CLIENT_IP_HEADER,
  authOptions,
  authTables,
  CLIENT_METADATA_GUARD_MAX_BYTES,
  FRESH_SESSION_MAX_AGE_SECONDS,
  guardClientMetadataFetch,
  isSessionFresh,
  makeAuth,
  SHARED_DEVICE_HEADER,
  securityNoticeHook,
} from "./better-auth";
export type { EmailRateLimiter } from "./email-rate-limit";
export {
  EmailRateLimitUnavailable,
  emailRateLimitKey,
  makeEmailRateLimiter,
} from "./email-rate-limit";
export { generateId } from "./ids";
