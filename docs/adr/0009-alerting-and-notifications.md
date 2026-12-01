# Alerting and notifications

Accepted 2026-11-30.

Kvitbit tells people about events through four surfaces. Each has its own storage, audience, and failure model. Keep them separate:

- **Ephemeral UI feedback**: toasts and inline errors for the request in progress. Existing; nothing is stored.
- **Customer Deliveries**: email to a Contact about a document ([core ports](../design/core-ports.md) section 7). Existing and unchanged.
- **System Notices**: banners about the deployment or the Workspace's state. Operator notices live in the global `system_notices` table (bilingual body, severity, `starts_at`/`ends_at` window, `dismissible`). `GET /api/v1/system-notices` reads the active rows on every request, so a change shows without a deploy. Operators manage them with `bun run notice add|list|expire` against `DATABASE_URL`; there is no admin HTTP API or UI. Housekeeping deletes rows 90 days after `ends_at`. The table is not Workspace data and stays out of `EXPORT_TABLES`. Dismissal is per browser or app session, keyed by notice id and text, with no server read state. Banners derived from current Workspace state, such as a missing Issuing Entity field, have no table.
- **Member Alerts**: Workspace-scoped events for Members, shown in an in-app inbox and optionally sent as instant email.

A Member Alert is never a Delivery. Alert email goes to Members, not Contacts, and is not recorded as document history.

## Security email is not a Member Alert

`password_changed`, `passkey_added`, and account deletion send mandatory transactional email from the auth edge to `auth.user.email`. They bypass preferences and core business transactions because they concern the account, not a Workspace. `SystemCaller` keeps its `workspaceId` seal, and no Member Alert is ever emitted without a Workspace.

`workspace.api_key_created` is a Member Alert. `Workspaces.recordAccessEvent` emits it because the key belongs to a Workspace.

## Intent row and fan-out

Alerts follow the outbox shape of J1 to J4:

1. The business transaction writes one `alert_events` row through the host `CoreStore` transaction. It uses `ON CONFLICT (workspace_id, dedupe_key) DO NOTHING` and carries `status`, `workflow_attempt`, and `updated_at`. A row that cannot fan out ends in `SuspendOnFailure`.
2. `afterCommit` starts `AlertFanoutWorkflow`. It resolves recipients from the topic policy and inserts `notifications` rows plus one `notification_deliveries` row per external channel. Delivery rows mirror `deliveries` (`updated_at`, `revision`, `workflow_attempt`). In-app reads need no delivery row.
3. `NotificationDispatchWorkflow` sends each external delivery. Before sending, it re-checks J3 live eligibility: the membership has `removedAt === null`, the topic still targets the Member's role, and the user is not deleted. If any check fails, the row ends as skipped without sending.
4. `OutboxReconcile` restarts stale `alert_events` and stale `notification_deliveries` from their intent state, as it does for `deliveries`.

The workflow never starts inside the transaction. A rollback leaves no event, and a crash after commit leaves a row for reconcile to restart.

### Inbox uniqueness

`notifications` is unique on `(user_id, alert_event_id)`.

`alert_events` already deduplicates the event on `(workspace_id, dedupe_key)`, so each logical event has one row. Keying the inbox on that row lets a retried fan-out reuse `ON CONFLICT DO NOTHING` without copying the dedupe key into every recipient row. The foreign key ties every inbox row to the event it renders. Keying the inbox on `(workspace_id, user_id, dedupe_key)` would duplicate the event's identity, and the two keys could drift. Both tables share the 90-day TTL, so a dedupe key reused after a purge creates a new event and a new inbox row. Accept that.

## Topics and recipients

Phase 1 topics:

| Topic | Recipients | Notes |
|---|---|---|
| `document.delivery_failed` | Roles that can send | In-app is mandatory |
| `recurring.failed` | Roles that manage Recurring Schedules | |
| `export.failed` | The requesting user only | |
| `member.joined` | `owner`, `admin` | |
| `workspace.api_key_created` | `owner`, `admin` | |

A static policy table in core holds `targetRoles` and `includeActor` for each topic. Recipient resolution reads only that table. Add a topic by adding a row and a params schema.

`AlertTopic` is a typed literal union. `params_json` decodes through a versioned Schema union per topic. A row whose topic or version this build does not know renders a generic fallback and is never dropped. Email renders in `user_preferences.locale` and falls back to the Workspace language.

## Preferences

Phase 1 preferences are user-level, keyed by `(user_id, topic, channel)`. They have no `workspace_id` column. Phase 1 has no Workspace notification settings page, and changing a preference writes no Audit Entry. If per-Workspace overrides arrive later, they go in a separate table with `workspace_id NOT NULL`. Do not add a nullable column to the existing table.

## Transport

The inbox is session-only in Phase 1: web cookies and mobile bearer sessions. API keys and MCP cannot read it. A later API or MCP read needs a dedicated `notifications:read` scope.

Do not add SSE in any phase. Cloud Run closes requests at 300 s, the Neon pooled endpoint rules out `LISTEN`, and workers have no broker to push through. Clients poll the unread count with an ETag and refresh on window or app focus.

## Retention and tenancy

- `notifications` and fanned-out `alert_events` expire after 90 days. This is a documented exception to J3a, next to `exports`. `notification_deliveries` cascade from `notifications`.
- `alert_events.actor_user_id` is `ON DELETE SET NULL`. Account deletion hard-purges the user's notifications, deliveries, and preferences.
- All three tables are excluded from `EXPORT_TABLES`. They are operational state, not tax records.
- `workspace_id` is `NOT NULL`, and `notifications` and `notification_deliveries` use S7 composite foreign keys.

## Verification

Extend the outbox model ([ADR-0005](0005-formal-verification.md)) with bounded TLC and a replay harness for these invariants:

- `OneInboxRowPerUserDedupe`: at most one inbox row per user per event.
- `StartedOnlyCommitted`: fan-out starts only for committed events.
- `NoLostAlert`: every committed event reaches fan-out or a terminal status.
- `NoDeliveryToIneligible`: no external send reaches a removed Member, a deleted user, or a role the topic does not target.

The change falls under both `verify-outbox-recurring` and `verify-deploy-config`. If it touches `store/{CoreStore,memory,tables}.ts`, commit the digest refresh separately.

## Later phases

- Push (Phase 2): [ADR-0010](0010-push-notifications.md). Optional and disabled by default. Payloads carry no PII, and device tokens are encrypted at rest.
- Digests, quiet hours, per-Workspace overrides and webhooks (Phase 3): [ADR-0011](0011-digests-quiet-hours-webhooks.md). Deferred rows use the `deferred` status and `deliver_after`, never `queued`.
- Webhooks: own ADR.
- `document.viewed` and `document.paid` are out of Phase 1.
