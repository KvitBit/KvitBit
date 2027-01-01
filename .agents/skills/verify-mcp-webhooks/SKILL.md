---
name: verify-mcp-webhooks
description: Model-check MCP Streamable HTTP resource subscriptions (session binding, user isolation, scope recheck, single-stream generation fence, closed-session silence, commit-ordered rollover & empty-purge refresh) and webhook lifecycle invariants (bidirectional dual-signature rotation grace window, immutable redeliver audit trail, document.paid single-fire transition, personal webhook J3 eligibility, quiet-hours deferral, account-deletion hard purge) with TLC, and replay traces on the real MCP routes, McpSessionsRepo, WebhooksLive, PersonalWebhooksLive, and Notifications steps. Use before merging any change to apps/server/src/mcp/{routes,transport,resources,sessions,sse}.ts, apps/server/src/persistence/repos/mcpSessions.ts, packages/db/drizzle/20261218011532_mcp_subscriptions_and_webhooks/migration.sql, packages/core/src/modules/notifications/{webhooks,webhooks-live,webhook-steps,personal-webhooks,personal-webhooks-live}.ts, packages/adapters/src/webhook/**, or formal/mcp-webhooks/**.
---

# Verify MCP Subscriptions and Webhook Lifecycle

ADR-0016 Tier 1 checks for MCP Streamable HTTP resource subscriptions and expanded/hardened webhooks.

- `mcp-webhooks.subscriptions`: bounded TLC model `formal/mcp-webhooks/McpSubscriptions.tla` plus seven mutants.
- `mcp-webhooks.webhooks`: bounded TLC model `formal/mcp-webhooks/WebhookLifecycle.tla` plus seven mutants.
- `mcp-webhooks.replay`: `formal/mcp-webhooks/mcpWebhooks.replay.test.ts` replays model traces on the real MCP transport/session store, `WebhooksLive`, `PersonalWebhooksLive`, `signWebhook`, and `Notifications` steps.

Terms: bounded TLC passes are verification within the stated bounds; the replay suite is a set of trace tests against the real code.

## Run

```sh
bun run verify:formal --only mcp-webhooks.subscriptions --only mcp-webhooks.webhooks --only mcp-webhooks.replay
```

Wide bounds (nightly / sync-commit moves):

```sh
bun run verify:formal --wide --only mcp-webhooks.subscriptions --only mcp-webhooks.webhooks
```

## Covered files

Exact sha256 coverage lives in `formal/manifest.json`:

- `apps/server/src/mcp/{routes,transport,resources,sessions,sse}.ts`
- `apps/server/src/persistence/repos/mcpSessions.ts`
- `packages/db/drizzle/20261218011532_mcp_subscriptions_and_webhooks/migration.sql`
- `packages/core/src/modules/notifications/{webhooks,webhooks-live,webhook-steps,personal-webhooks,personal-webhooks-live}.ts`
- `packages/adapters/src/webhook/{sign,http,local}.ts`
- `formal/mcp-webhooks/**`

## Properties and Mutants

### `McpSubscriptions.tla`

| Property | Promise | Mutant |
|---|---|---|
| `SessionOwnershipBound` | No non-owner grant can subscribe, open SSE, or delete another grant's session. | `no-session-binding` |
| `NoCrossUserNotification` | User-scoped `kvitbit://notifications` events never leak across users in the same Workspace. | `no-user-isolation` |
| `NoUnauthorizedDelivery` | Revoked grants and downgraded URI read scopes receive no further SSE events. | `no-scope-recheck` |
| `SingleActiveStreamDelivery` | A superseded `GET /mcp` stream (`streamGen < sessionGen`) stops delivering. | `no-generation-fence` |
| `ClosedSessionSilent` | After `DELETE /mcp`, no further subscriptions or SSE deliveries occur. | `deliver-closed` |
| `NoEventLossAcrossRollover` | Serialized `sync_watermarks` commits never get skipped by an advancing SSE cursor, and aged-out / empty-table purges emit synthetic refresh. | `no-commit-lock`, `miss-empty-purge` |

### `WebhookLifecycle.tla`

| Property | Promise | Mutant |
|---|---|---|
| `DualSignatureGraceInvariant` | Outbound signing includes `previousSecret` if and only if `prevKey != null && now < previousSecretExpiresAt`. | `sign-expired-grace`, `drop-active-grace` |
| `RedeliverCreatesAuditTrail` | Manual redeliver appends a linked delivery row without mutating original history and signs with live current/grace secrets. | `overwrite-on-redeliver` |
| `DocumentPaidSingleFire` | `document.paid` fires only on `!isPaid(before) && isPaid(after)` (`paid \| overpaid`), never on `paid <-> overpaid`. | `double-fire-overpaid` |
| `PersonalDeferredNotSentEarly` | Deferred quiet-hours personal webhook rows are never dispatched before `releaseDeferred`. | `send-personal-deferred-early` |
| `PersonalNoIneligibleSend` | Personal webhook delivery skips if membership, account, enabled state, or workspace filter fails at claim time. | `send-personal-ineligible` |
| `DeletedUserHasNoHook` | Account deletion hard-purges all `personal_webhooks` rows and secrets. | `leak-after-delete` |

## Bounds

- `McpSubscriptions`: base (`Grants = {"g1", "g2"}`, `Uris = {"notif", "doc"}`, `MaxSeq = 2`, 1,613,504 distinct states), wide (`MaxSeq = 3`, 12,436,544 distinct states).
- `WebhookLifecycle`: base (`MaxTime = 2`, 71,744 distinct states), wide (`MaxTime = 3`, 113,280 distinct states).

## Coverage record

- The subscription model and replay remain in sync at `a6769f6ff`. An unrecognized URI still fails authorization and a parsed target still requires its action. The bounded model, mutants and replay passed. Denying every target broke the live SSE delivery test in `subscriptions.test.ts`. Restoring the predicate passed.

- In sync at `11460db0b` (merge of `origin/main` `b5558038a`): `apps/server/src/mcp/resources.ts` combines Biome 2.6.11 union formatting with our decode-error logging without altering MCP session ownership, user isolation, scope recheck, generation fence, closed-session silence, or rollover; `mcp-webhooks.subscriptions` (`1,613,504` distinct states + 7 mutants) and `mcp-webhooks.replay` (`9` pass, `0` fail) rerun green.
- In sync at `b12dfea60`: `apps/server/src/mcp/{transport,resources}.ts` annotate sanitized defect types or log decode errors, and `packages/core/src/modules/notifications/{webhooks-live,webhook-steps,personal-webhooks-live}.ts` use `Effect.fromOption` or log caught errors/defects for `no-dropped-error-argument` without altering MCP session ownership, user isolation, scope rechecks, generation fences, webhook dual-signature grace, redeliver audit trails, or personal webhook eligibility/deferral/purge; `mcp-webhooks.subscriptions`, `mcp-webhooks.webhooks`, and `mcp-webhooks.replay` rerun green.
- In sync at `24d6b0531` (merge of `#874`). `apps/server/src/mcp/routes.ts` adds `TrustedTracingDisabledLive` and pre-admission logging on `PUT`/`PATCH` 405 responses without altering session ownership, user isolation, scope recheck, generation fence, closed-session silence, or rollover. `mcp-webhooks.subscriptions` (`1,613,504` distinct states + 7 mutants) and `mcp-webhooks.replay` (`9` pass, `0` fail) passed.
