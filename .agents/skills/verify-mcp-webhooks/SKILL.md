---
name: verify-mcp-webhooks
description: Model-check MCP Streamable HTTP resource subscriptions (session binding, user isolation, scope recheck, single-stream generation fence, closed-session silence) and webhook lifecycle invariants (dual-signature secret rotation grace window, document.paid single-fire transition, personal webhook J3 eligibility, quiet-hours deferral, account-deletion hard purge) with TLC, and replay traces on the real MCP routes, WebhooksLive, PersonalWebhooksLive, and Notifications steps. Use before merging any change to apps/server/src/mcp/{routes,transport,resources,sessions,sse}.ts, packages/core/src/modules/notifications/{webhooks,webhooks-live,webhook-steps,personal-webhooks,personal-webhooks-live}.ts, packages/adapters/src/webhook/**, or formal/mcp-webhooks/**.
---

# Verify MCP Subscriptions and Webhook Lifecycle

ADR-0016 Tier 1 checks for MCP Streamable HTTP resource subscriptions and expanded/hardened webhooks.

- `mcp-webhooks.subscriptions`: bounded TLC model `formal/mcp-webhooks/McpSubscriptions.tla` plus five mutants.
- `mcp-webhooks.webhooks`: bounded TLC model `formal/mcp-webhooks/WebhookLifecycle.tla` plus five mutants.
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

### `WebhookLifecycle.tla`

| Property | Promise | Mutant |
|---|---|---|
| `NoExpiredSignature` | Outbound signing includes `previousSecret` only while `now < previousSecretExpiresAt`. | `sign-expired-grace` |
| `DocumentPaidSingleFire` | `document.paid` fires only on `!isPaid(before) && isPaid(after)` (`paid \| overpaid`), never on `paid <-> overpaid`. | `double-fire-overpaid` |
| `PersonalDeferredNotSentEarly` | Deferred quiet-hours personal webhook rows are never dispatched before `releaseDeferred`. | `send-personal-deferred-early` |
| `PersonalNoIneligibleSend` | Personal webhook delivery skips if membership, account, enabled state, or workspace filter fails at claim time. | `send-personal-ineligible` |
| `DeletedUserHasNoHook` | Account deletion hard-purges all `personal_webhooks` rows and secrets. | `leak-after-delete` |

## Bounds

- `McpSubscriptions`: base (`Grants = {"g1", "g2"}`, `Uris = {"notif", "doc"}`, `MaxSeq = 2`, 443,584 distinct states), wide (`MaxSeq = 3`, 1,843,264 distinct states).
- `WebhookLifecycle`: base (`MaxTime = 2`, 17,936 distinct states), wide (`MaxTime = 3`, 28,320 distinct states).
