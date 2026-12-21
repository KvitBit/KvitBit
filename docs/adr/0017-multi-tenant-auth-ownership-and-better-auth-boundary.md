# Multi-tenant auth ownership and the Better Auth boundary

**Status:** Accepted on 2026-12-18 (synthesized from Wayfinder decisions #834 and #840).

## Decision

1. **Constrain Better Auth (`auth.*`) to user identity, credentials, passkeys, sessions, and stock OAuth 2.1/CIMD transport.**
   Better Auth owns `auth.user`, `auth.session` (with native `additionalFields.sharedDevice`), `auth.account`, `auth.passkey`, Better Auth's own `auth.verification` / `auth.rate_limit`, and stock OAuth 2.1 tables (`oauth_client`, `oauth_resource`, `oauth_client_resource`, `oauth_client_assertion`, `oauth_access_token` using stock `reference_id`, `oauth_refresh_token` using stock `reference_id`, and stock `oauth_consent`). All `OAUTH_SCOPES_SUPPORTED` are registered with `@better-auth/oauth-provider`, Better Auth's built-in consent endpoints (`/oauth2/{get-consent,get-consents,update-consent,delete-consent}`) are added to `disabledPaths`, the `@better-auth/api-key` plugin is removed, and the duplicate `betterAuth()` instance previously used for invitation sign-up is deleted in favor of a single `AuthServer` instance and explicit transactional sign-up + invitation redemption.

2. **Own every multi-tenant Kvitbit auth concept in `public.*` tables and typed Effect services.**
   - `public.workspace_api_keys` replaces `@better-auth/api-key` and `auth.apikey`, storing workspace-scoped SHA-256 hashed tokens (`kvb_...`), creator metadata, access presets, and explicit scopes.
   - `public.mcp_workspace_grants` owns `(user_id, workspace_id, client_id)` MCP workspace grants, preserving `id = oauth_consent.id` during the ADR-0013 expand phase, passing `grant.id` as Better Auth's native `referenceId` on access and refresh tokens, and repointing `mcp_confirmations.(workspace_id, grant_id)` via a `NOT VALID` + `VALIDATE CONSTRAINT` composite foreign key.
   - `public.auth_ceremonies` owns CLI auth, mobile Google auth, and OAuth consent ceremonies with typed `kind`, `key`, JSONB `payload`, and `expires_at`, eliminating `auth.verification` prefix hijacking and sweep races while maintaining an expand-phase read fallback for pre-cutover rows.
   - `public.rate_limit_events` owns Kvitbit email and HTTP/MCP edge sliding-window rate limits (`scope = 'email' | 'edge'`), eliminating `auth.rate_limit` key-prefix hijacking.

3. **Unify credential resolution and make CSRF protection transport-driven.**
   - `PrincipalCredential.Session` carries `transport: "cookie" | "bearer"`. CSRF origin checks key on `transport === "cookie"` rather than `channel === "web"`.
   - Every credential-bearing entry point — REST API (`fromApiRequest`), MCP bearer (`fromMcpBearer`), CardDAV Basic API keys (`fromApiKey`), SSR and feedback session cookies (`fromSessionCookie`), and signed MCP download/transfer links (`fromMcpGrant`) — resolves identity through typed methods on `PrincipalResolver`.

4. **Unify authorization policy, transactional write checks, and Core credential ownership.**
   - `ActionRule` (`packages/core/src/policy/table.ts`) is a discriminated union by caller class (`WorkspaceScoped`, `SessionOnly`, `Holder`) with explicit per-`SystemJob` allowlists covering `RecurringIssuance`, `PaymentReminders`, `DocumentDelivery`, `DataExport` (strictly read-only), `BankMailFeed`, and `AddressBookHealth`, plus `"import.run"` (`owner`/`admin`, `workspace:write`).
   - Authentication context (`Principal` / `Caller`) is separated from transactional write authorization: `authorizeWorkspaceWrite` re-checks active membership and current role inside the transaction so revoked or downgraded members cannot commit stale writes.
   - `roleScopeCeiling("member")` is locked at 17 scopes (`READ_SCOPES` plus 7 member write areas, excluding `workspace:write`, `members:write`, and `reports:write`) uniformly across API keys and OAuth grants. Pure `roleCan(role, action)` and `roleScopeCeiling(role)` predicates are exported from `@kvitbit/core/contract` for shared client/server enforcement.
   - Workspace API-key and MCP grant lifecycle management, scope-ceiling enforcement, member-removal revocation (`MemberCredentialsRevoker`), and API-key self-revocation (`POST /api/v1/cli-auth/revoke`, invoked by CLI logout) live in Core's `Credentials` module.

## Consequences

- `WeakMap` and `AsyncLocalStorage` monkey-patches between Better Auth hooks and Kvitbit handlers are eliminated; OAuth token rows carry `grant.id` via stock `reference_id` (with `coalesce(reference_id, consent_id)` read compatibility during expand).
- Expand-phase migrations backfill `workspace_api_keys`, `mcp_workspace_grants`, and `reference_id` idempotently without dropping `auth.apikey`, `auth.oauth_consent`, or custom columns until post-soak ADR-0013 contraction.
- Formal verification (`verify-auth-policy`, `verify-money-access`, `verify-cli-auth`) guards the policy table, scope ceiling, and CLI auth lifecycle against regressions.
