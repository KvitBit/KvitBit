# MCP Resource Subscriptions, Personal Webhooks, and Hardened Workspace Webhooks

Accepted 2026-12-18. Extends [ADR-0009](0009-alerting-and-notifications.md), [ADR-0010](0010-push-notifications.md), [ADR-0011](0011-digests-quiet-hours-webhooks.md), and [ADR-0014](0014-local-first-indexeddb-state.md).

This ADR specifies two notification delivery surfaces and the unified domain event model they share:

1. **MCP Streamable HTTP Resource Subscriptions**: stateful `MCP-Session-Id` sessions backed by Postgres, Cloud Run-safe `GET /mcp` Server-Sent Events (`Last-Event-ID` resumability, 240 s rollover, 60 s auth/membership/scope recheck), `DELETE /mcp`, `resources/subscribe` / `resources/unsubscribe`, and `notifications/resources/updated` across `kvitbit://notifications`, existing JSON domain resources, and subscribable collection URIs (`kvitbit://documents`, `kvitbit://contacts`, `kvitbit://expenses`), plus workspace-scoped MCP notification tools.
2. **Expanded & Hardened Webhooks**: account-wide **Personal Webhooks** (following personal topic preferences, per-Workspace overrides, quiet hours deferral via `notification_deliveries`, and J3 send-time eligibility), **Workspace Webhook** hardening (30-day delivery log with manual redeliver, dual-signature secret rotation with grace window, Alchemy & deploy-preflight production wiring), non-session management via API keys, CLI, and MCP behind a dedicated `webhooks` scope, and **9 new business/domain `AlertTopic`s** unified across Member Alerts, webhooks, and MCP notifications.

---

## 1. Access Scopes and Authorization Policy

### 1.1 New Scope Areas (`packages/domain/src/scope.ts`)

`SCOPE_AREAS` grows from 10 to 12 areas (24 total scopes):

- `notifications` → `notifications:read`, `notifications:write` (OAuth: `kvitbit:notifications:read`, `kvitbit:notifications:write`). Satisfies [ADR-0009](0009-alerting-and-notifications.md) ("A later API or MCP read needs a dedicated `notifications:read` scope").
- `webhooks` → `webhooks:read`, `webhooks:write` (OAuth: `kvitbit:webhooks:read`, `kvitbit:webhooks:write`).

### 1.2 Role × Action Policy (`packages/core/src/policy/table.ts`)

| Action | Roles | Scope | Session-only | Notes |
|---|---|---|---|---|
| `webhook.read` | `owner`, `admin` | `webhooks:read` | No | List workspace webhooks and 30-day delivery history. |
| `webhook.manage` | `owner`, `admin` | `webhooks:write` | No | Create, update, delete, test, rotate/expire secret, redeliver. Moves from `workspace:write` + `sessionOnly` to `webhooks:write`. |
| `notification.read` | `owner`, `admin`, `member`, `accountant` | `notifications:read` | No | Read caller's own Member Alerts strictly within the granted Workspace (MCP resource & tools). |
| `notification.write` | `owner`, `admin`, `member`, `accountant` | `notifications:write` | No | Mark caller's own Member Alerts read within the granted Workspace. |

Account-level notification preferences, push devices, and **Personal Webhooks** remain session-only (`SessionOnly`), owned by `caller.userId`.

### 1.3 Stored Credential Preset Safety & HTTP Group Split

- **No silent privilege escalation**: `PrincipalResolverLive` enforces stored `scopes` / `granted_scopes` verbatim. `normalizeStoredAccess` (`apps/server/src/http/groups/credentials/helpers.ts`) must verify that the stored scope array actually contains every scope of the `"read"` or `"read_write"` preset; pre-existing credentials lacking `notifications:*` or `webhooks:*` downgrade to `{ access: "custom", scopes }` on display so the UI never advertises scopes that return `403` at runtime.
- **HTTP API split**: Move Workspace webhook endpoints out of `SessionOnly` `WorkspaceNotificationsGroup` into `WorkspaceWebhooksGroup` (without `SessionOnly`), keeping exact HTTP URL paths (`/api/v1/workspaces/:workspaceId/webhooks*`) so OpenAPI backward compatibility is preserved.
- **MCP webhook tools**: In `packages/api-contract/src/mcpDiscovery.ts`, expose `listWebhooks` and `listWebhookDeliveries` as `read("webhook.read")`, and mutating/sensitive webhook operations (`createWebhook`, `updateWebhook`, `deleteWebhook`, `rotateWebhookSecret`, `expireWebhookPreviousSecret`, `testWebhook`, `redeliverWebhookDelivery`) behind `confirm("webhook.manage", true)` so agents always run Kvitbit's two-step preview-then-confirm flow before changing outbound URLs or rotating signing secrets. Preview responses never contain secrets.
- **Exhaustive scope verification (`verify-money-access`)**: Update `packages/api-contract/test/access.property.test.ts` to derive bit widths from `SCOPE_AREAS.length` (12 areas / 24 scopes) and preserve exhaustive verification within CI budgets by factoring independent per-area checks plus full closed-set and two-half (`6 + 6`) enumeration.

---

## 2. Unified Business/Domain `AlertTopic`s

Nine business/domain topics join the existing seven operational/security `AlertTopic`s (16 total):

| Topic | Severity | Default Enabled (Personal Channels) | Target Roles | Dedupe Key | Mutation Seam(s) |
|---|---|---|---|---|---|
| `document.issued` | `info` | `false` (opt-in) | All (`owner`, `admin`, `member`, `accountant`) | `document.issued:${doc.id}` | `Documents.issue`, `Documents.issueFinalInvoice`, `Documents.issueCreditNote`, `DocumentPayments.issuePaymentTaxDocument` |
| `document.cancelled` | `info` | `false` | All | `document.cancelled:${doc.id}` | `Documents.cancel` (both tax storno via Credit Note and non-tax status transition) |
| `document.paid` | `info` | `false` | All | `document.paid:${doc.id}:${next.revision}` | All 4 settlement transitions where `!isPaid(before) && isPaid(after)` (`paid \| overpaid`): `DocumentPayments.settle`, `Documents.edit` (`editIssued`), `Documents.issueCreditNote`, `Documents.issueFinalInvoice` (when advances cover gross) |
| `payment.recorded` | `info` | `false` | All | `payment.recorded:${payment.id}` | `Payments.record` (document & expense branches) |
| `payment.removed` | `info` | `false` | All | `payment.removed:${payment.id}` | `Payments.remove` (document & expense branches; already idempotent on `removedAt !== null`) |
| `expense.created` | `info` | `false` | All | `expense.created:${expense.id}` | `Expenses.record` |
| `expense.deleted` | `info` | `false` | All | `expense.deleted:${expense.id}` | `Expenses.remove` |
| `contact.created` | `info` | `false` | All | `contact.created:${contact.id}` | `Contacts.save` (create), `Contacts.fromIco` (post-savepoint insert) |
| `contact.updated` | `info` | `false` | All | `contact.updated:${contact.id}:${updated.revision}` | `Contacts.save` (edit, after `sameContent` guard), `Contacts.fromIco` (refresh) |

### Invariants & Edge Rules

- **Opt-in default everywhere**: `TopicPolicy` carries `defaultEnabled: boolean` (`true` for the original 7 operational topics, `false` for all 9 business topics). Both core (`packages/core/src/modules/notifications/settings.ts`) and shared UI view-models (`packages/ui-port/src/view-models/{notifications,notification-settings}.ts`) resolve missing preference rows via `topicDefaultEnabled(topic)`. Existing users receive zero surprise inbox/email/push noise on upgrade.
- **No double-firing on `document.paid`**: Transitions between `paid` and `overpaid` never fire because `!isPaid(before)` is false. Keying on `document.paid:${doc.id}:${next.revision}` blocks retry duplicates while still firing if a mistaken payment is removed (`paid -> unpaid`) and the document is later genuinely paid.
- **Bulk import suppression**: `executeImportBundle` (`apps/server/src/http/groups/imports.ts`) runs inside an `Alerts` suppression scope (`suppressBusinessAlerts`) so importing historical records never floods Member Alerts or webhooks. CardDAV anchor sync (`addressBooks/anchors.ts`) continues bypassing `Contacts.save` and stays quiet.
- **PII-free push copy (ADR-0010)**: All 9 new topics provide 6-locale (`cs`, `en`, `pl`, `sk`, `uk`, `vi`) templates in `packages/core/src/modules/notifications/render.ts` and `packages/ui-port/src/i18n/catalog/`; OS push payloads carry only generic topic wording without contact names, emails, or monetary amounts.

---

## 3. Webhook Secret Rotation & 30-Day Delivery Log

### 3.1 Dual-Signature Wire Contract

- Header format: comma-separated RFC 9110 list in `X-Kvitbit-Signature`:
  - Normal (not rotating): `sha256=<current_hex>` (byte-identical to ADR-0011).
  - During rotation grace window (`previous_secret_expires_at > now`): `sha256=<current_hex>, sha256=<previous_hex>`.
- **Rotation operation** (`POST .../rotate-secret`):
  - Accepts `{ gracePeriodSeconds?: number }`, default `86_400` (24 h, matching `WEBHOOK_RETRY.windowSeconds`), minimum `0` (immediate cutover for compromise response or legacy single-sig receivers), maximum `604_800` (7 days).
  - Moves `secret_ciphertext` → `previous_secret_ciphertext` and sets `previous_secret_expires_at = now + gracePeriodSeconds` when `gracePeriodSeconds > 0`, else clears both previous fields immediately.
  - Generates a fresh 32-byte base64url secret, encrypts under `KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY`, writes an AuditEntry (Workspace webhooks) without secrets, and returns `{ webhook, secret, previousSecretExpiresAt }`.
- **Early expiry** (`POST .../expire-previous-secret`): clears `previous_secret_ciphertext` and `previous_secret_expires_at` immediately (audited for Workspace webhooks).
- **Dynamic evaluation at send/retry time**: Every send, retry, test, and manual redeliver checks `previous_secret_expires_at > now` at attempt time so retries never sign with an expired previous secret.
- **Verifier hardening (`packages/api-contract/src/docs/pages/webhooks.ts`, `packages/adapters/src/webhook/sign.ts`)**: Validate `x-kvitbit-timestamp` against `/^\d+$/`, enforce ±300 s replay window, split `x-kvitbit-signature` on `,` (max 8 tokens), and check every 71-byte `sha256=<64-hex>` candidate with `timingSafeEqual` without short-circuiting.

### 3.2 Workspace Webhook 30-Day Delivery Log & Manual Redeliver

New Workspace-scoped table `workspace_webhook_deliveries` (excluded from `EXPORT_TABLES`, purged after 30 days by `runHousekeeping`):

- Columns: `id uuid PK`, `workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, `webhook_id uuid NOT NULL`, `alert_event_id uuid` (nullable for `webhook.test`), `event_id text NOT NULL`, `topic text NOT NULL`, `status text NOT NULL CHECK (status IN ('delivered', 'failed', 'rejected'))`, `http_status integer`, `attempt integer NOT NULL DEFAULT 1 CHECK (attempt >= 1)`, `duration_ms integer CHECK (duration_ms >= 0)`, `payload_json jsonb NOT NULL`, `error text`, `redelivered_from_id uuid`, `delivered_at timestamptz`, `created_at timestamptz NOT NULL DEFAULT now()`.
- S7 composite FK: `(workspace_id, webhook_id) REFERENCES workspace_webhooks(workspace_id, id) ON DELETE CASCADE`.
- Indexes: `(workspace_id, webhook_id, created_at DESC)`, `(created_at)` for 30-day housekeeping purge.
- `workspace_webhooks` adds `previous_secret_ciphertext text`, `previous_secret_expires_at timestamptz`, with `CHECK ((previous_secret_ciphertext IS NULL) = (previous_secret_expires_at IS NULL))`.
- **Manual redeliver** (`POST /api/v1/workspaces/:workspaceId/webhooks/:webhookId/deliveries/:deliveryId/redeliver`): verifies ownership, executes a signed delivery of the stored `payload_json` (re-checking SSRF, `WebhookSender.enabled`, and current/grace secrets at send time), updates `last_delivered_at`/`last_error`, records a new `workspace_webhook_deliveries` row with `redelivered_from_id = deliveryId`, and writes an AuditEntry.

---

## 4. Account-Wide Personal Webhooks

Personal Webhooks let any signed-in Member deliver their own Member Alerts to personal HTTPS endpoints across all or selected Workspaces.

### 4.1 Schema (`personal_webhooks`)

Account-scoped global table (added to `migration.test.ts`'s `global` allowlist; excluded from `EXPORT_TABLES`):

- Columns: `id uuid PK`, `user_id text NOT NULL REFERENCES auth.user(id) ON DELETE CASCADE`, `name text NOT NULL`, `url text NOT NULL CHECK (url LIKE 'https://%')`, `secret_ciphertext text NOT NULL`, `previous_secret_ciphertext text`, `previous_secret_expires_at timestamptz`, `workspace_filter_ids uuid[]` (`NULL` = all member Workspaces; non-null array = restricted subset), `topics text[] NOT NULL`, `enabled boolean NOT NULL DEFAULT true`, `last_delivered_at timestamptz`, `last_error text`, `created_at timestamptz NOT NULL`, `updated_at timestamptz NOT NULL`.
- `CHECK ((previous_secret_ciphertext IS NULL) = (previous_secret_expires_at IS NULL))`.
- Account deletion cascades via `user_id REFERENCES auth.user(id) ON DELETE CASCADE`, hard-purging all personal webhook rows and encrypted secrets atomically.

### 4.2 Delivery & Quiet Hours Reuse of `notification_deliveries`

Personal webhook deliveries reuse `notification_deliveries` with `channel = 'webhook'` and `target_address = personal_webhook.id` (Postgres already allows `'webhook'` in `notification_channel` and checks `channel <> 'in_app'`):

1. `PERSONAL_CHANNELS` in `packages/core/src/modules/notifications/inbox.ts` adds `"webhook"`, allowing personal preferences (`notification_preferences`) and per-Workspace overrides (`workspace_notification_preferences`) for the `"webhook"` channel.
2. During `AlertFanout`, if a recipient's effective `"webhook"` channel preference for `(workspaceId, topic)` is enabled and `WebhookSender.enabled` is true, fan-out loads the user's enabled `personal_webhooks` whose `topics` include `event.topic` and whose `workspace_filter_ids` is `NULL` or contains `workspaceId`.
3. Fan-out inserts one `notification_deliveries` row per matching personal webhook (`idempotency_key = notification:${notification.id}:webhook:${personalWebhook.id}`), setting `status = 'deferred'` and `deliver_after` if the event is non-critical and falls in the user's quiet window (ADR-0011).
4. At claim/dispatch time (`NotificationDispatchWorkflow`), the J3 re-check verifies: live membership (`removedAt === null`), topic still targets the member's role, user not deleted, `WebhookSender.enabled`, personal webhook still exists and `enabled === true`, and `workspace_filter_ids` still permits `workspaceId`. If any check fails, the row transitions to `skipped` without sending.
5. Dispatch decrypts current + optional active grace secret, signs with `X-Kvitbit-Signature` / `X-Kvitbit-Timestamp` / `X-Kvitbit-Event-Id`, sends through the exact same SSRF-guarded `WebhookSender`, and updates `personal_webhooks.last_delivered_at` / `last_error`.
6. Session-only HTTP routes live under `/api/v1/notifications/webhooks` (`list`, `create`, `update`, `delete`, `test`, `rotate-secret`, `expire-previous-secret`, `list-deliveries`, `redeliver`). Personal delivery history reads from `notification_deliveries` joined to `notifications` and `alert_events` (90-day retention aligned with ADR-0009), and redeliver re-sends the reconstructed `WebhookEvent` payload with live J3 + SSRF checks.

---

## 5. MCP Streamable HTTP Resource Subscriptions

### 5.1 Protocol & Session Lifecycle

Supports MCP protocol revisions `2025-11-25`, `2025-06-18`, and `2025-03-26`:

- **Capabilities**: `initialize` advertises `capabilities: { tools: { listChanged: false }, resources: { subscribe: true, listChanged: false } }`.
- **Session minting**: `POST /mcp` `initialize` creates a Postgres `mcp_sessions` row bound to `(grantId, userId, workspaceId, protocolVersion)` with a CSPRNG visible-ASCII ID (`mcps_<32-byte-base64url>`) and returns `MCP-Session-Id` on the response. Idle TTL is 24 hours (`expires_at = last_seen_at + 24h`).
- **Hybrid stateless compatibility**:
  - `POST /mcp` stateless methods (`ping`, `tools/*`, `resources/list`, `resources/templates/list`, `resources/read`, client notifications) continue working without `MCP-Session-Id`. If `MCP-Session-Id` IS supplied, it is validated against `(grantId, userId, workspaceId)` (`404 Not Found` on unknown/expired/closed/cross-grant) and `last_seen_at` is touched.
  - Stateful operations (`GET /mcp`, `DELETE /mcp`, `POST` `resources/subscribe`, `POST` `resources/unsubscribe`) require `MCP-Session-Id`: `400 Bad Request` when absent, `404 Not Found` when unknown/expired/closed/cross-grant.
- **`POST /mcp` stays JSON-only** (`application/json`, `202 Accepted` for client notifications, liberal on `Accept`).
- **`GET /mcp` SSE stream**:
  - Requires Bearer auth (`401`), `MCP-Session-Id` (`400`/`404`), and `Accept` containing `text/event-stream` (`406 Not Acceptable` if absent — never `405`).
  - Response headers: `Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, `MCP-Session-Id: <id>`.
  - **Single active stream per session**: Opening `GET /mcp` atomically increments `mcp_sessions.stream_generation`; any prior open `GET /mcp` stream for the same session checks its generation on wake/heartbeat and exits cleanly when superseded (avoiding stale-socket `409` lockouts across Cloud Run instances while ensuring at-most-one stream delivers per session).
  - **Version-gated priming event**: Only when negotiated/`MCP-Protocol-Version >= 2025-11-25` does the server immediately emit `id: <session-seq>\nretry: 2000\ndata: \n\n`. For `2025-06-18` and `2025-03-26` clients, empty-data priming is omitted to prevent `JSON.parse("")` crashes; real notifications carry `id: <seq>`, and a standalone `retry: 2000\n\n` precedes clean close.
  - **Cloud Run rollover & liveness**: Emits `: keepalive\n\n` every 20 s, re-verifies Bearer grant + `Workspaces.enter` + session active + `stream_generation` every 60 s (terminating immediately on revocation/removal/superseding), and closes cleanly with `retry: 2000\n\n` at ~240 s (+ 0–10 s jitter).
  - **`Last-Event-ID` replay**: On reconnect, subscribes to `SyncBroadcaster` *before* querying `mcp_resource_events` (`seq > lastSeq`), deduplicates any live event with `seq <= maxReplayedSeq`, filters every event through live `authorizeResourceUri(caller, uri)` (never leaking revoked or cross-user resources), and emits `event: message\nid: <seq>\ndata: {"jsonrpc":"2.0","method":"notifications/resources/updated","params":{"uri":"..."}}\n\n`. If a valid cursor aged past retention, emits synthetic `notifications/resources/updated` for each currently authorized subscribed URI and advances to the current max sequence.
- **`DELETE /mcp`**: Validates Bearer + `MCP-Session-Id` ownership, marks `closed_at = now()` and deletes `mcp_subscriptions`, and returns `204 No Content`.
- **CORS**: Allow `MCP-Session-Id`, `MCP-Protocol-Version`, `Last-Event-ID`; expose `MCP-Session-Id`, `MCP-Protocol-Version`.

### 5.2 Subscribable URIs, Collection Resources & Notification Tools

Subscribable URIs (cap: 100 per session; idempotent subscribe/unsubscribe; `-32602` on invalid/non-subscribable URI, `-32002` with `data.uri` when reading/subscribing a missing resource):

| URI / Template | Required Action / Scope | Backing Change Trigger(s) |
|---|---|---|
| `kvitbit://notifications` | `notification.read` (`notifications:read`) | `notifications` (`user_id = NEW.user_id`) |
| `kvitbit://workspace` | `workspace.read` (`workspace:read`) | `workspaces` (including branding columns), `issuing_entities`, `tax_regime_periods`, `bank_accounts`, `numbering_series` |
| `kvitbit://templates` | `template.read` (`templates:read`) | `templates`, `template_lines`, `schedules` |
| `kvitbit://price-list` | `catalog.read` (`catalog:read`) | `price_list_items` |
| `kvitbit://documents` | `document.read` (`documents:read`) | `documents`, `document_lines`, `document_relations`, `payments` |
| `kvitbit://documents/{documentId}` | `document.read` (`documents:read`) | Same as above (specific `document_id`) |
| `kvitbit://contacts` | `contact.read` (`contacts:read`) | `contacts`, `contact_preferred_series` |
| `kvitbit://contacts/{contactId}` | `contact.read` (`contacts:read`) | Same as above (specific `contact_id`) |
| `kvitbit://expenses` | `expense.read` (`expenses:read`) | `expenses`, `payments` |
| `kvitbit://expenses/{expenseId}` | `expense.read` (`expenses:read`) | Same as above (specific `expense_id`) |

Binary resources (`documents/{id}/pdf`, `expenses/{id}/attachments/{attachmentId}`) and `kvitbit://guide` are explicitly non-subscribable (`-32602`).

- **Collection reads (`resources/read`)**: `kvitbit://notifications`, `kvitbit://documents`, `kvitbit://contacts`, `kvitbit://expenses` return bounded JSON pages (limit 50 + `nextCursor`), with `kvitbit://notifications` strictly filtered to `(caller.userId, caller.workspaceId)`.
- **Curated MCP notification tools**:
  - `list_notifications` (`notifications:read`): lists the authenticated member's notifications strictly for the grant's `workspaceId` (`unreadOnly`, `limit`, `cursor`).
  - `mark_notification_read` (`notifications:write`): marks one notification read only if it belongs to `(caller.userId, caller.workspaceId)`.
  - `mark_all_notifications_read` (`notifications:write`): marks all unread notifications read only within `(caller.userId, caller.workspaceId)`.

### 5.3 Postgres Change Event Table (`mcp_resource_events`)

- `mcp_sessions`, `mcp_subscriptions` (S7 composite FK `(workspace_id, session_id)`), and `mcp_resource_events (seq bigint GENERATED ALWAYS AS IDENTITY PK, workspace_id uuid NOT NULL, user_id text, uri text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`. All excluded from `EXPORT_TABLES`; `mcp_sessions` and `mcp_resource_events` are purged after 24 h by `runHousekeeping`, which atomically advances `sync_watermarks.mcp_purged_seq` per Workspace so `Last-Event-ID` aging (`cursor < mcp_purged_seq`) stays exact even after a full purge and `latestEventSeq` stays monotonic.
- Triggers on all backing tables check `EXISTS (SELECT 1 FROM mcp_subscriptions WHERE workspace_id = ...)` before inserting into `mcp_resource_events` and emit `pg_notify('kvitbit_sync', workspace_id)` so `SyncBroadcaster` wakes SSE streams with zero extra Postgres LISTEN connections and zero write amplification on workspaces without MCP subscribers.

---

## 6. Alchemy Production Wiring

Mirror the existing `pushMode` / `pushTokenEncryptionKeySecretBinding` contract 1:1 across `infra/alchemy/src/{config,env,deploy-preflight,bootstrap,resources/foundation}.ts`, `.github/workflows/deploy.yml`, and `apps/server/test/runtime/deploy-config.exhaustive.test.ts`:

- `KVITBIT_WEBHOOK_MODE`: `"disabled" | "console" | "capture" | "http"` (default `"disabled"`; production allows `"disabled" | "http"` only).
- `KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY`: 32-byte base64 Secret Manager secret, required when `KVITBIT_WEBHOOK_MODE=http` in production, bound to **both** `server` and `worker` Cloud Run services.

---

## 7. Formal Verification (`formal/mcp-webhooks/` and Existing Skills)

1. **New formal suite `formal/mcp-webhooks/`** (registered in `formal/manifest.json`, `package.json`, `turbo.json`, `AGENTS.md`, and `.agents/skills/verify-mcp-webhooks/SKILL.md`):
   - **`McpSubscriptions.tla`** + mutants + replay harness:
     - `SessionOwnershipBound`: no cross-grant, cross-user, or cross-workspace session access or subscription mutation.
     - `NoUnauthorizedNotification`: no SSE event (live or replayed via `Last-Event-ID`) is delivered for a URI the caller lacks current read scope/membership for, or for another user's `kvitbit://notifications`.
     - `SingleActiveStreamDelivery`: superseding generation prevents duplicate delivery across concurrent `GET /mcp` connections.
     - `NoEventLossAcrossRollover`: across 240 s clean rollover and reconnect with `Last-Event-ID`, every subscribed change either replays in order or triggers a synthetic invalidation refresh.
     - `ClosedSessionSilent`: after `DELETE /mcp` or expiry, no further subscriptions succeed and no events emit.
   - **`WebhookLifecycle.tla`** + mutants + replay harness:
     - `DualSignatureGraceInvariant`: signing includes `previousSecret` iff `now < previousSecretExpiresAt` and `previousSecret != null`; after expiry or `expire-previous`, only the current secret signs.
     - `DocumentPaidSingleFire`: `document.paid` fires only on `!isPaid(before) && isPaid(after)` transitions, never on `paid <-> overpaid`, and can fire again only after leaving paid (`payment.removed`) and re-entering paid.
     - `PersonalWebhookJ3AndQuietHours`: non-critical personal webhook deliveries in quiet hours enter `deferred` (never `queued`), and no personal webhook send reaches a removed member, deleted user, disabled webhook, or filtered-out workspace.
     - `RedeliverCreatesAuditTrail`: manual redeliver never overwrites original delivery history and re-checks current/grace signing secrets at send time (SSRF, `WebhookSender.enabled`, and live J3 checks are verified by replay and core unit tests).
2. **Existing verification skills**: Run and keep green `verify-auth-policy`, `verify-money-access`, `verify-outbox-recurring`, `verify-document-lifecycle`, `verify-numbering`, `verify-idempotency-cas`, `verify-vat-numbering-math`, `verify-deploy-config`, and `verify-web-tea`. Commit verification & digest updates separately from product code per `AGENTS.md`.
