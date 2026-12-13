/**
 * Edge rate limits (http-mcp-contracts section 2.5). The server enforces these rules,
 * the OpenAPI description quotes them and `/docs/api` tabulates them. Each counter allows
 * at most `max` admissions in any trailing `windowSeconds`.
 */

export interface RateRule {
  readonly max: number;
  readonly windowSeconds: number;
}

export interface RateLimitSpec extends RateRule {
  /** What one counter tracks. */
  readonly per: "API key" | "user" | "OAuth grant" | "IP address";
  /** Requests the counter applies to, as integrator-facing prose. */
  readonly applies: string;
  /** HTTP status of a rejected request. CardDAV clients expect 503 rather than 429. */
  readonly status: 429 | 503;
}

export const RATE_LIMITS = {
  publicMetadata: {
    max: 120,
    windowSeconds: 60,
    per: "IP address",
    applies: "Public config, the OpenAPI document, the webhook JSON Schema and the API reference",
    status: 429,
  },
  apiKey: {
    max: 600,
    windowSeconds: 60,
    per: "API key",
    applies: "REST requests authenticated with an API key",
    status: 429,
  },
  session: {
    max: 1200,
    windowSeconds: 60,
    per: "user",
    applies: "REST requests from a signed-in session",
    status: 429,
  },
  mcpGrant: {
    max: 300,
    windowSeconds: 60,
    per: "OAuth grant",
    applies: "Remote MCP calls",
    status: 429,
  },
  botChallenge: {
    max: 30,
    windowSeconds: 60,
    per: "IP address",
    applies: "Bot-protection challenges",
    status: 429,
  },
  registry: {
    max: 20,
    windowSeconds: 60,
    per: "user",
    applies: "ARES registry lookups, including creating a contact from an IČO",
    status: 429,
  },
  themeResolve: {
    max: 60,
    windowSeconds: 60,
    per: "user",
    applies: "Theme resolution",
    status: 429,
  },
  previewPdf: {
    max: 30,
    windowSeconds: 60,
    per: "user",
    applies: "Branding PDF previews",
    status: 429,
  },
  shareLink: {
    max: 120,
    windowSeconds: 60,
    per: "IP address",
    applies: "Public document share links",
    status: 429,
  },
  invitationPeek: {
    max: 30,
    windowSeconds: 60,
    per: "IP address",
    applies: "Invitation previews",
    status: 429,
  },
  feedback: {
    max: 12,
    windowSeconds: 60,
    per: "user",
    applies: "In-app feedback submissions",
    status: 429,
  },
  analyticsProxy: {
    max: 120,
    windowSeconds: 60,
    per: "IP address",
    applies: "The first-party analytics proxy",
    status: 429,
  },
  dav: {
    max: 120,
    windowSeconds: 60,
    per: "API key",
    applies: "CardDAV requests",
    status: 503,
  },
  cliAuthStart: {
    max: 20,
    windowSeconds: 60,
    per: "IP address",
    applies: "CLI browser sign-in starts",
    status: 429,
  },
  cliAuthPoll: {
    max: 60,
    windowSeconds: 60,
    per: "IP address",
    applies: "CLI browser sign-in polls",
    status: 429,
  },
} as const satisfies Record<string, RateLimitSpec>;

export type RateLimitName = keyof typeof RATE_LIMITS;

/** `600` per `60` seconds as "600 per minute"; other windows name their seconds. */
export const rateLimitText = ({ max, windowSeconds }: RateRule): string =>
  `${max.toLocaleString("en-US")} per ${windowSeconds === 60 ? "minute" : `${windowSeconds} seconds`}`;

export const restQuotaGuide =
  "Metered REST responses report the tightest applicable quota when the counter is available. In `RateLimit-Policy`, `q` is the request limit and `w` is the trailing window in seconds. In `RateLimit`, `a` is the remaining request count and `w` is the seconds until the oldest counted request expires, rounded up. Capacity returns incrementally. On HTTP 429 the headers identify the rejecting policy and `Retry-After` gives the same wait in seconds. Requests rejected before metering, such as missing credentials, have no quota headers.";
