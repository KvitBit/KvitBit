/**
 * Unified credential resolution boundary (`PrincipalResolver`, ADR-0017).
 * Every credential-bearing entry point — REST API (`fromApiRequest`), MCP bearer (`fromMcpBearer`),
 * CardDAV Basic API key (`fromApiKey`), browser SSR & feedback cookies (`fromSessionCookie`), and
 * signed MCP capability links (`fromMcpGrant`) — resolves identity through this port.
 */
import type { Principal, Unauthorized } from "@kvitbit/api-contract";
import type { Scope, Unavailable, UserId, WorkspaceId } from "@kvitbit/domain/contract";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type * as Option from "effect/Option";

export interface SessionCookieIdentity {
  readonly userId: UserId;
  readonly email: string;
  readonly name: string | null;
  readonly emailVerified: boolean;
  readonly sharedDevice: boolean;
}

export interface SessionCookieOptions {
  readonly disableCookieCache?: boolean;
  readonly disableRefresh?: boolean;
}

export interface McpGrantIdentity {
  readonly email: string;
  readonly scopes: ReadonlyArray<Scope>;
  readonly clientId: string;
  readonly clientName: string;
}

export interface PrincipalResolverService {
  /** Session cookie, session bearer or `kvb_` API key -> principal (channel web|mobile|api). */
  readonly fromApiRequest: (request: Request) => Effect.Effect<Principal, Unauthorized>;
  /**
   * OAuth 2.1 access token bound to the `/mcp` audience -> principal with a `McpGrant`
   * credential (channel mcp). Anything else is `Unauthorized`.
   */
  readonly fromMcpBearer: (request: Request) => Effect.Effect<Principal, Unauthorized>;
  /** Raw `kvb_` API key -> principal with `ApiKey` credential (e.g. CardDAV Basic auth). */
  readonly fromApiKey: (
    token: string,
    acceptLanguage?: string,
  ) => Effect.Effect<Principal, Unauthorized>;
  /**
   * Browser session cookie -> verified session identity (SSR, feedback).
   * Returns `Option.none()` when anonymous/expired/deleted; fails `Unavailable` on store errors.
   */
  readonly fromSessionCookie: (
    cookieHeader: string,
    options?: SessionCookieOptions,
  ) => Effect.Effect<Option.Option<SessionCookieIdentity>, Unavailable>;
  /**
   * Live MCP grant lookup by `(grantId, workspaceId, userId)` (signed MCP download/transfer links).
   */
  readonly fromMcpGrant: (input: {
    readonly grantId: string;
    readonly workspaceId: WorkspaceId;
    readonly userId: UserId;
  }) => Effect.Effect<Option.Option<McpGrantIdentity>, Unavailable>;
}

export class PrincipalResolver extends Context.Service<
  PrincipalResolver,
  PrincipalResolverService
>()("@kvitbit/server/auth/PrincipalResolver") {}
