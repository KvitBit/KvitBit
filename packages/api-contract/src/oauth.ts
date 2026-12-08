/**
 * The OAuth 2.1 authorization server Better Auth runs for MCP clients (section 6.2). The
 * adapter configures Better Auth from these values and `/docs/auth` documents them.
 */

/** Grants and client authentication methods of the authorization server (section 6.2 step 3). */
export const OAUTH_GRANT_TYPES = ["authorization_code", "refresh_token"] as const;
export const OAUTH_TOKEN_ENDPOINT_AUTH_METHODS = ["none", "client_secret_basic"] as const;

/** Scope a dynamically registered client gets when it asks for none. */
export const OAUTH_DEFAULT_SCOPE = "kvitbit:read";

export const OAUTH_ACCESS_TOKEN_SECONDS = 60 * 60;
export const OAUTH_REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60;
/** Parallel refreshes within this many seconds get the same tokens (section 6.2 step 6). */
export const OAUTH_REFRESH_REUSE_SECONDS = 10;

/** RFC 8414 and RFC 9728 metadata documents; Better Auth serves the first, the MCP routes the second. */
export const OAUTH_AUTHORIZATION_SERVER_METADATA_PATH = "/.well-known/oauth-authorization-server";
export const OAUTH_PROTECTED_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";
