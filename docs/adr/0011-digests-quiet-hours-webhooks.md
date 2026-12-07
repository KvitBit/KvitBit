# Digests, quiet hours and Workspace webhooks

Accepted 2026-12-01. Extends [ADR-0009](0009-alerting-and-notifications.md), Phase 3, and [ADR-0010](0010-push-notifications.md).

Phase 3 lets a member choose when personal alerts reach them, lets a member override their preferences per Workspace, and lets a Workspace send signed alert events to its own HTTPS endpoints.

## Timing settings live in their own table

`notification_settings` (user_id PK, FK cascade) holds the user's IANA `time_zone` (default `Europe/Prague`), `quiet_hours_enabled`, `quiet_hours_start` and `quiet_hours_end` (`HH:MM`, 24-hour). A window may wrap midnight (22:00–07:00); equal start and end means no quiet time. A missing row means the defaults. It is separate from `user_preferences` so notification edits do not bump the account preferences revision. The server rejects zones that `Intl` does not know.

`notification_preferences.digest_mode` (`instant | daily | weekly | off`, default `instant`) sets the email cadence per topic. Push, in-app and webhook ignore it and store `instant`.

## Deferred sends never wait in `queued`

OutboxReconcile treats a `queued` row older than two minutes as a lost workflow start and restarts it. A row that must wait hours therefore cannot sit in `queued`.

- Quiet hours: fan-out writes a non-critical email or push delivery that falls inside the recipient's quiet window with status `deferred` and `deliver_after` set to the window's end. `deferred` is a new `delivery_status` value used only by `notification_deliveries`; a CHECK keeps it off document `deliveries`, and another requires `deliver_after`. Reconcile only reads `queued` and `sending`, so it neither fires nor flags these rows. The J3 send-time re-check still applies when the row is released.
- Release: fan-out starts a release wake after commit that sleeps on the durable clock until `deliver_after`, then moves `deferred` rows with `deliver_after` at or before that instant to `queued` and starts their dispatch workflow after commit. From then on the row follows the ADR-0009 outbox rules. Digests run the same way, as one wake per user, kind and slot. Housekeeping's daily pass releases and sends whatever a lost wake missed.
- Critical alerts bypass quiet hours and digests.
- Digests are created at sweep time, not stored as waiting rows. Fan-out writes no email delivery for a topic whose effective mode is `daily`, `weekly` or `off`. The sweep sends a daily digest at 08:00 local time and a weekly one on Monday at 08:00, listing the user's inbox rows of digest topics since the previous digest, rendered in the user's locale. It claims each digest by compare-and-set on `last_daily_digest_at` or `last_weekly_digest_at` before sending. A crash after the claim loses that digest; the inbox still holds every alert, so a digest is at most once.

## Per-Workspace overrides use a separate table

`workspace_notification_preferences` has PK (workspace_id, user_id, topic, channel). `workspace_id` is NOT NULL, and a composite FK to `memberships (workspace_id, user_id)` deletes the overrides when the member leaves (S7). A nullable `workspace_id` on `notification_preferences` would have broken its primary key and made "no override" ambiguous.

Resolution for a recipient, topic and channel: the mandatory rule (mandatory in-app topics are always on), then the Workspace override, then the user preference, then the topic default. Overrides and timing settings are personal and write no AuditEntry.

## Workspace webhooks

`workspace_webhooks` (workspace_id NOT NULL with the S7 composite uniqueness, `name`, `url`, `secret_ciphertext`, `topics text[]`, `enabled`, `last_delivered_at`, `last_error`) is Workspace configuration but stays out of `EXPORT_TABLES`, because an export must not carry a credential.

- Owners and admins manage webhooks. Every create, update, delete and test writes an AuditEntry; the entry never contains the secret.
- The server generates a 32-byte secret, returns it once in the create response and stores it AES-256-GCM-encrypted under `KVITBIT_WEBHOOK_SECRET_ENCRYPTION_KEY`.
- `WebhookSender` is a domain port. `KVITBIT_WEBHOOK_MODE` selects `disabled` (default), `console`, `capture` or `http`; `console` and `capture` are rejected in production. With `disabled`, fan-out sends no webhooks.
- Each POST carries `X-Kvitbit-Event-Id`, `X-Kvitbit-Timestamp` and `X-Kvitbit-Signature: sha256=<hex>`, the HMAC-SHA256 of `<timestamp>.<body>` under the secret. Receivers dedupe on the event id, since delivery is at least once.
- SSRF: only `https` URLs are accepted. The adapter resolves the host inside the socket's `lookup` hook and refuses loopback, private, link-local, CGNAT, multicast and unspecified IPv4 and IPv6 addresses (including IPv4-mapped IPv6), so a DNS answer that changes between validation and connect (DNS rebinding) is still checked. Redirects are refused (`redirect: error`), and the request times out after 10 seconds.
- Webhooks follow the Workspace, not a recipient. AlertFanout sends one POST per enabled webhook whose `topics` contain the event's topic, as a durable workflow activity after the inbox rows commit. Quiet hours and digests do not apply. A non-2xx or network error retries with backoff; a refused address does not. The result updates `last_delivered_at` or `last_error`.
- The payload is the event id, Workspace id, topic, severity, `params` and resource. Unlike push it may carry `params`, because the Workspace owns the endpoint.

`webhook` joins the `notification_channel` enum so the domain vocabulary names it, but personal preferences reject it.
