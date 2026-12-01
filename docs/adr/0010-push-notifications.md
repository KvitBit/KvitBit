# Push notifications

Accepted 2026-12-01. Extends [ADR-0009](0009-alerting-and-notifications.md), Phase 2.

Member Alerts gain a third channel, `push`, which sends to the Android, iOS and Web Push endpoints a user registers. Push supplements the in-app inbox and email. It never replaces them, and nothing depends on it.

## Push is optional

`PushSender` is a domain port like `EmailSender`. `KVITBIT_PUSH_MODE` selects the adapter: `disabled`, `console`, `capture`, `fcm` or `web-push`. Unlike email, `disabled` is allowed in production and is the default when the variable is unset. A self-hoster needs no push configuration. `console` and `capture` are rejected in production, as their email counterparts are.

With `disabled`, `PushSender.enabled` is false and fan-out queues no push deliveries. `GET /api/v1/push/vapid-public-key` answers `{ enabled: false }`, and the clients hide the push toggle and device registration.

`verify-deploy-config` covers the push mode, its required variables and the production rules.

## Payloads carry no PII

A push leaves our infrastructure through Google, Apple or a browser vendor and appears on lock screens. Its title and body are generic localized text (cs/en, in the recipient's locale) chosen by topic and severity. Its data carries only `notificationId`, `resourceType` and `resourceId`. Amounts, Contact names, document numbers and alert `params` values never go into a payload. The app opens the in-app notification by id to show the details, and that read is authorized as usual.

The test push from Account settings follows the same rule.

## Tokens are encrypted at rest

`push_devices` holds one row per (user, token). It is user-level and global, like `notification_preferences`, and stays out of `EXPORT_TABLES`. Account deletion removes it by FK cascade.

- `token_ciphertext` is AES-256-GCM with a random 96-bit IV, keyed by `KVITBIT_PUSH_TOKEN_ENCRYPTION_KEY` (32 bytes, base64). The key is required whenever the mode sends to a real provider (`fcm`, `web-push`).
- `token_hash` is SHA-256 of the token. The unique (user_id, token_hash) constraint lets a client re-register the same token, which refreshes `last_seen_at` and clears `revoked_at`.
- The HTTP API never returns a token. Device endpoints are session-only, like the rest of the notifications group; API keys and MCP cannot reach them.

Rotating the key means re-registration. A client that re-registers stores fresh ciphertext, because `token_hash` is unkeyed. A delivery to a row that no longer decrypts revokes that device and fails without retry, like a dead token.

## One delivery per device

`notification_deliveries` is unique on (notification_id, channel, target_address). For push, `target_address` holds the `push_devices` id and the idempotency key is `notification:<id>:push:<deviceId>`. Each device retries and fails independently.

## Dispatch re-check and revocation

The J3 dispatch-time re-check also requires the target `push_devices` row to exist, belong to the recipient and have no `revoked_at`. A revoked or deleted device skips the delivery.

A permanent provider error (FCM `UNREGISTERED`, Web Push 404 or 410 Gone) maps to `PushTokenInvalid`. Dispatch then revokes the device and ends the delivery without retry. Throttling, 5xx and network errors map to `PushNotAccepted` and retry like transient email errors.

## Consequences

- Push adds no SSE or websocket channel; ADR-0009's no-SSE rule stands.
- Losing the encryption key loses only push reachability. Users re-register and nothing else is affected.
- There is no direct APNs transport. `ios_apns` devices are sent through FCM, so the iOS app registers its FCM token.
