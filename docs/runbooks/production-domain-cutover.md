# Production domain architecture (`kvitbit.com`)

Production is cut over to `https://kvitbit.com` as the canonical origin (`APP_ORIGIN=https://kvitbit.com`).

## Edge redirect behavior

- `kvitbit.com` serves the application (`HTTP 200`).
- All HTTP (`:80`) traffic redirects `301` to HTTPS first.
- Every other configured production edge domain (`www.kvitbit.com`, `kvitbit.cz`, `www.kvitbit.cz`, `kvitbit.app`, `www.kvitbit.app`, `kvitbit.eu`, `www.kvitbit.eu`, `kvitbit.dev`, `www.kvitbit.dev`, and any future non-`kvitbit.com` host in `KVITBIT_EDGE_DOMAINS`) redirects `301` to `https://kvitbit.com` on all paths, preserving path and query string.
- The temporary `kvitbit.cz/api/auth/callback/*` passthrough used during the initial cutover has been removed.

## Dependencies to check when changing domains

| Dependency | Source and notes |
|---|---|
| Edge and TLS | `infra/alchemy/src/resources/edge.ts` builds the HTTPS URL map (`edgeUrlMapProps`) and Google-managed TLS certificate from `KVITBIT_EDGE_DOMAINS`. `infra/alchemy/src/resources/dns.ts` manages apex and `www` records in Cloud DNS zones (`KVITBIT_DNS_ZONES`). |
| Public URLs | `apps/server/src/http/static.ts` passes `APP_ORIGIN` to HTML metadata. `apps/server/src/http/site/routes.ts` uses it for discovery, `robots.txt`, sitemap, and `llms.txt`. `packages/core/src/modules/sharelinks/ports.ts` documents public share links. |
| Email | `.github/workflows/deploy.yml` supplies `EMAIL_FROM` independently using the verified `kvitbit.com` Resend identity (SPF, DKIM, DMARC, and `rsend.kvitbit.com` CNAME in `infra/alchemy/src/resources/dns.ts`). `apps/server/src/auth/AuthServerLive.ts` derives security email links from `APP_ORIGIN`, and `apps/server/src/runtime/workflows.ts` covers invitation links. |
| Passkeys, cookies, CORS | `apps/server/src/auth/AuthServerLive.ts` derives Better Auth's relying party ID (`rpID`), base URL, and trusted origins from `APP_ORIGIN`. Passkeys and browser cookies are scoped to `kvitbit.com`. Check `KVITBIT_TRUSTED_ORIGINS` and `KVITBIT_CORS_ORIGINS` in `apps/server/src/http/config.ts` if explicit overrides exist. |
| Google OAuth | `KvitBit web` OAuth client in `kvitbit-prod` authorizes `https://kvitbit.com` (and local dev `http://localhost:8080`). See [Google OAuth setup](google-oauth-setup.md). |
| MCP and OAuth clients | `apps/server/src/mcp/caller.ts` publishes `APP_ORIGIN` as the MCP resource and authorization server. `apps/server/src/http/groups/oauthConsent.ts` matches registered redirect URIs. |
| Mobile and Firebase | `apps/mobile/app.config.ts` defaults to `kvitbit.com`, `apps/mobile/app.json` declares Android App Links hosts, and `apps/server/src/http/mobile/routes.ts` serves `assetlinks.json`. Firebase authorized domains are managed in the Firebase console. |
| Webhooks | `packages/core/src/modules/notifications/webhooks-repo.ts` stores workspace-managed target URLs independently of `APP_ORIGIN`. |
| Search Console and analytics | `infra/alchemy/src/resources/dns.ts` includes the `kvitbit.com` Search Console verification TXT record. PostHog allowed domains/filters and Search Console sitemaps are managed in their consoles; `apps/server/src/http/analyticsProxy.ts` consults trusted and CORS origins. |
