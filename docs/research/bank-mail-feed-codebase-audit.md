# Bank Mail Feed & Bank Movements — Codebase Audit

**Ticket:** Wayfinder Research #819  
**Date:** 2026-12-18  
**Scope:** End-to-end codebase seam map for per-Bank-Account rotatable `bank.<token>@<domain>` inbound email -> `mail-forwarder` SPF/DKIM verification + HMAC webhook -> `apps/server` -> Postgres/Drizzle + `@kvitbit/core` -> incoming Invoices/Proformas & outgoing Expenses (with new `Expense.variableSymbol`) -> split allocation & Payment-removal reopen -> IndexedDB local-first sync -> Web/Mobile/API/MCP/CLI + 6-locale i18n -> two Member Alert topics -> formal verification.

---

## 1. Mail Forwarder, Alchemy Infrastructure, Server Config & `verify-deploy-config`

### 1.1 Inbound Mail Forwarder (`infra/alchemy/src/mail-forwarder/`)

| File | Current Symbols & Behavior | Required Seam for Bank Mail Feed |
|---|---|---|
| `infra/alchemy/src/mail-forwarder/config.ts` | `MailForwarderConfigShape`, `rawMailForwarderConfig`, `loadMailForwarderConfig`. Loads `KVITBIT_MAIL_DOMAIN`, `KVITBIT_MAIL_MX_HOST`, `KVITBIT_MAIL_FORWARD_TO`, `KVITBIT_MAIL_FORWARD_FROM`, `KVITBIT_MAIL_ALIASES`, `KVITBIT_MAIL_ARCHIVE_BUCKET`, `KVITBIT_MAIL_RELAY_MODE` (`"archive-only" \| "resend"`), `RESEND_API_KEY`, `KVITBIT_MAIL_PORT` (2525), `KVITBIT_MAIL_HEALTH_PORT` (8081), `KVITBIT_MAIL_TLS_{CERT,KEY}_PATH`. Builds `allowedRecipients: ReadonlySet<string>` from explicit aliases only. | Add optional bank-feed webhook config: e.g. `bankFeedWebhookUrl` (`KVITBIT_MAIL_BANK_WEBHOOK_URL`), `bankFeedWebhookSecret` (`KVITBIT_MAIL_BANK_WEBHOOK_SECRET`, `Config.Redacted`), optional `bankFeedPrefix` (default `"bank."`), and strict validation (if URL is set, secret must be non-empty; `bank.*` must not collide with static aliases). |
| `infra/alchemy/src/mail-forwarder/smtp.ts` | `SmtpServerOptions`, `SmtpSession`, `startSmtpServer`. Enforces zero open relay at `SmtpSession.addRecipient` (line 436): checks `this.context.normalizedAllowed.has(parsed.address)` and rejects unknown addresses with `550 5.1.1 User unknown`. Hard caps: `DEFAULT_MAX_MESSAGE_BYTES = 10 MiB`, `maxConnections = 20`, `maxConnectionsPerIp = 5`, `maxMessagesPerIpWindow = 30 / 10 min`, `maxRecipients = 20`. Passes `InboundMessage` (`remoteIp`, `tls`, `helo`, `mailFrom`, `rcptTo`, `rawBytes`) to `onMessage`. | Extend `SmtpServerOptions` with a recipient predicate or pattern (e.g. `isAllowedRecipient?: (addr: string) => boolean` or `bankFeedDomain` + strict token regex `^bank\.[a-z0-9_-]{24,64}@<domain>$`). Keep strict rejection for all non-matching local parts (`550 5.1.1`) so zero-open-relay invariant holds. Consider enforcing single-recipient / non-mixed routing if an SMTP transaction mixes a static alias with a `bank.<token>` address (either split dispatch in `relay.ts` or reject mixed `RCPT TO` with `451`/`550`). Note `InboundMessage` already carries `remoteIp`, `helo`, `mailFrom`, `rcptTo`, and `rawBytes` — everything needed for SPF (`remoteIp` + `mailFrom`/`helo`) and DKIM (`rawBytes`) verification! |
| `infra/alchemy/src/mail-forwarder/mime.ts` | `parseEmail`, `ParsedEmail`, `extractAddress`, `decodeRfc2047`, `decodeQuotedPrintable`, `trimAsciiWsp`, `isValidMailbox`. Parses headers, text/html segments, and attachments (`MAX_MIME_DEPTH = 8`). | `parseHeaders` is currently module-private (line 71); `ParsedEmail` does not expose raw `DKIM-Signature`, `Authentication-Results`, or raw header block. Either export a dedicated header extractor or parse raw RFC 5322 headers directly from `rawBytes` in a new pure module `infra/alchemy/src/mail-forwarder/auth.ts` (SPF + DKIM verifier using `node:dns/promises` + `node:crypto`) so DKIM canonicalization (`relaxed`/`simple`) sees exact wire bytes before UTF-8/header unfolding loss. |
| `infra/alchemy/src/mail-forwarder/relay.ts` | `MailRelay`, `MailRelayConfig`, `layerMailRelay`, `handleMessage`, `computeDeliveryFingerprint`, `makeGcsArchive`, `makePostResend`. Currently archives **every** message to GCS (`inbound/by-hash/...`) BEFORE returning `250 OK`, then forwards to `forwardTo` via Resend when `relayMode === "resend"`. | **Critical privacy & routing split:** Bank notification emails contain sensitive customer/financial PII and MUST NOT be forwarded to the operator's `forwardTo` Gmail inbox or dumped into the general `KvitbitMailArchive` GCS bucket. In `handleMessage`, partition `rcptTo` into static-alias recipients vs `bank.<token>@<domain>` recipients. For bank recipients: (1) run SPF + DKIM verification (`node:dns/promises` + `node:crypto`), (2) parse MIME text/html/attachments (bounded size), (3) POST canonical JSON payload signed with `HMAC-SHA256` (`X-Kvitbit-Signature`, `X-Kvitbit-Timestamp`, `X-Kvitbit-Delivery-Id` / `deliveryFingerprint`) to `bankFeedWebhookUrl` using `HttpClient` + `Redacted` secret, (4) map 2xx -> SMTP `250`, permanent 4xx (invalid/revoked token, rejected auth) -> SMTP `550` (or `250` drop per anti-enumeration policy), transient 5xx/429/timeout -> SMTP `451` so sending bank MTAs retry cleanly. |
| `infra/alchemy/src/mail-forwarder/server.ts` | `MailForwarderLive`, `makeHealthRoutes` (`/healthz` on `127.0.0.1:8081`), `mailForwarderProgram`. | Thread bank-feed webhook config from `loadMailForwarderConfig` into `layerMailRelay` and `startSmtpServer`; expose `bankFeedEnabled: boolean` (never secret/URL) in `/healthz` and `mail_forwarder_started` log. |

### 1.2 Alchemy Provisioning & COS Startup Script (`infra/alchemy/src/resources/mail.ts`, `config.ts`, `env.ts`, `bootstrap.ts`, `deploy-preflight.ts`)

1. **GCE Metadata Bundle Size Cap (`infra/alchemy/src/resources/mail.ts:104-150`):**
   - `bundleMailForwarderScript` bundles `../mail-forwarder/server.ts` via `Bun.build({ target: "bun", format: "esm", minify: true })`, gzips at level 9 (with deterministic mtime/OS bytes), base64-encodes it, and embeds it in GCE instance metadata `kvitbit-mail-script-b64gz`.
   - **Hard constraint:** GCE total instance metadata has a 256 KB limit. Keep SPF/DKIM verification zero-dependency (pure Effect/TS + built-in `node:dns/promises` + `node:crypto`), avoiding large npm MIME/DKIM libraries.
2. **Custom `awk` Config Parser (`infra/alchemy/src/resources/mail.ts:390-480`):**
   - `buildMailForwarderStartupScript()` writes `/var/lib/kvitbit-mail/reconcile-mail.sh`, which parses `kvitbit-mail-config` JSON (`MailForwarderRuntimeConfig`) using a hand-written `awk` function `parse_mail_config` — NOT `jq` or `node`!
   - Any new fields added to `MailForwarderRuntimeConfig` (e.g. `bankWebhookUrl`, `bankWebhookSecretId`) MUST be added in four places inside `resources/mail.ts`:
     1. `MailForwarderRuntimeConfig` interface & `buildMailForwarderConfigImpl` (lines 57–89)
     2. `parse_mail_config` `awk` rules (lines 414–424)
     3. `while IFS=$'\t' read -r k v` shell assignment (lines 459–472)
     4. Secret Manager fetch block (mirroring `RESEND_SECRET_ID` at lines 519–536) writing `KVITBIT_MAIL_BANK_WEBHOOK_SECRET` + `KVITBIT_MAIL_BANK_WEBHOOK_URL` to tmpfs `$ENV_TMP` (`/run/kvitbit-mail/mail.env`, `umask 0177`, mode `0600`).
3. **IAM & Secret Manager Wiring (`infra/alchemy/src/resources/mail.ts:719-767`, `config.ts`, `env.ts`, `bootstrap.ts`):**
   - `KvitbitMailIngressSa` (`mailSa`) currently receives only `roles/storage.objectCreator` on `archiveBucket` and conditional `roles/secretmanager.secretAccessor` on `resendSecretName`.
   - For the shared HMAC secret (`KVITBIT_BANK_MAIL_WEBHOOK_SECRET`, secret id `kvitbit-${stage}-bank-mail-webhook-secret`), BOTH workloads need access:
     - `KvitbitMailIngressSa`: grant `roles/secretmanager.secretAccessor` in `declareMailForwarder` (and add to `afterResources([...])`).
     - Cloud Run `server`: add a `KvitbitSecretBinding` with `consumers: ["server"]` (NEVER `"runner"`, just like `ALTCHA_HMAC_KEY` and `KVITBIT_EDGE_ORIGIN_SECRET`).
   - **Plain env for display domain:** Cloud Run `server` needs to know the inbound mail domain (e.g. `KVITBIT_BANK_MAIL_DOMAIN` or passing `config.mail?.domain` via `optionalServerPlainEnv` in `infra/alchemy/src/env.ts:84-98`) so the API can format `bank.<token>@<domain>` for Bank Accounts!
   - **Container sandbox constraint:** `kvitbit-mail-forwarder.service` runs with `--read-only --cap-drop=ALL --security-opt=no-new-privileges:true --tmpfs /tmp:size=64m --user 1000:1000 --network host`. Outbound UDP/TCP 53 (DNS for SPF/DKIM) and outbound TCP 443 (HTTPS webhook to `APP_ORIGIN`) work under `--network host` with zero extra firewall rules (GCP allows egress by default).
4. **Cloudflare / Edge Origin Guard (`apps/server/src/http/edge/originGuard.ts`):**
   - When `KVITBIT_EDGE_PROVIDER=cloudflare`, `OriginGuardLive` rejects every request except `/healthz` that lacks `X-Kvitbit-Origin-Secret`.
   - **Seam:** If `mail-forwarder` posts to `${config.appOrigin}/api/internal/bank-mail/ingest` (through Cloudflare/public HTTPS), Cloudflare injects the origin secret automatically — no second secret on the mail VM, uniform across `gcp` and `cloudflare` edge modes. Check Cloudflare rate-limit rules in `infra/alchemy/src/resources/cloudflare.ts` to ensure the internal webhook path is not throttled by auth rate limits.

### 1.3 Server Runtime Config & `verify-deploy-config` Contract

- **Files:** `apps/server/src/config-contract.ts`, `apps/server/src/config.ts`, `apps/server/src/wiring/config.ts`, `infra/alchemy/src/config.ts`, `infra/alchemy/src/env.ts`, `infra/alchemy/src/deploy-preflight.ts`, `.github/workflows/deploy.yml`.
- **Recommended typed-mode contract (mirrors ADR-0010 Push / ADR-0011 Webhooks):**
  - Introduce an optional typed mode or optional pair, e.g. `BANK_MAIL_MODES = ["disabled", "enabled"]` (or derive enabled from `KVITBIT_BANK_MAIL_DOMAIN` + `KVITBIT_BANK_MAIL_WEBHOOK_SECRET` pair, like `resolveOAuthPair` in `config-contract.ts:1234-1249`!).
  - **Key invariant:** In `production`, setting `KVITBIT_BANK_MAIL_DOMAIN` without a valid >=32-byte `KVITBIT_BANK_MAIL_WEBHOOK_SECRET` (or vice versa) MUST fail fast at `server` boot (`validateServerRuntimeEnv`), while both absent defaults cleanly to disabled. In `development`/`test`, allow local testing without production restrictions.
- **`verify-deploy-config` Impact (`formal/manifest.json` id: `deploy-config.contract`):**
  - `apps/server/test/runtime/deploy-config.exhaustive.test.ts` asserts exact cardinalities on: `SECRET_FLAG_ENV_VARS` (currently 7), `DEPLOY_MODES` (currently 7), `KVITBIT_ENVS` (5), `SERVER_WORKLOADS` (2), etc.
  - Adding any new `KVITBIT_ENABLE_*` secret flag to `SECRET_FLAG_ENV_VARS` or `BOOTSTRAP_*` mode to `DEPLOY_MODES` in `infra/alchemy/src/deploy-preflight.ts` will immediately fail the cardinality guards in `deploy-config.exhaustive.test.ts` until the oracle & bounds in `verify-deploy-config` are updated in lockstep.
  - Using an externally managed secret binding gated by `config.mail !== undefined` (or a new opt-in flag following the `KVITBIT_ENABLE_GITHUB_OAUTH_SECRETS` / `KVITBIT_PUSH_MODE=fcm` pattern in `infra/alchemy/src/config.ts:1475-1478`) avoids exploding the $2^6$ bootstrap-flag bitmask unless a dedicated bootstrap mode is also required.

---

## 2. Database Schema, Drizzle Migrations, `EXPORT_TABLES`, `CoreStore` & SQL Persistence

### 2.1 Existing Tables & Required Schema Additions (`packages/db/src/schema/`)

| File | Existing Tables / Constraints | Required Changes |
|---|---|---|
| `packages/db/src/schema/workspaces.ts` | `bankAccounts` (`id`, `workspaceId`, `label`, `currency`, `accountNumber`, `bankCode`, `iban`, `bic`, `isDefault`, `archivedAt`, `revision`, `createdAt`, `updatedAt`). Has composite unique `bank_accounts_workspace_id_id_unique` on `(workspace_id, id)`. | Either add nullable feed columns on `bank_accounts` OR (cleaner, keeps secrets/operational token state out of `EXPORT_TABLES`!) create a dedicated table **`bank_mail_feeds`** (1:1 per `bank_accounts` row) with: `id`, `workspace_id`, `bank_account_id` (FK `(workspace_id, bank_account_id)` -> `bank_accounts`, `UNIQUE`), `token_hash` (SHA-256 hex, `UNIQUE` globally for O(1) inbound lookup without exposing raw token, OR sealed `SecretBox` ciphertext if the UI must redisplay the full `bank.<token>@<domain>` address anytime — **important design choice**: since users need to copy their `bank.<token>@<domain>` address into internet banking settings later, store `token_hash` (indexed unique for lookup) + `token_ciphertext` (sealed with existing `SecretBox` / AES-256-GCM) OR store the rotatable routing token encrypted while keeping `bank_mail_feeds` OUT of `EXPORT_TABLES`!), `enabled`, `auto_match` (boolean), `allowed_senders` (`text[]`), `last_received_at`, `rotated_at`, `revision`, `created_at`, `updated_at`. |
| `packages/db/src/schema/expenses.ts` | `expenses` has `supplierDocumentNumber`, `issuedOn`, `taxableSupplyOn`, `dueOn`, `currency`, `totalGross`, `paid`, `payments`, `removedAt`, `revision`. | Add nullable **`variableSymbol: text("variable_symbol")`** column + index `expenses_workspace_vs_idx` on `(workspace_id, variable_symbol) WHERE variable_symbol IS NOT NULL AND removed_at IS NULL` for fast outgoing-movement matching. Add CHECK constraint matching document variable symbol rules (e.g. digits only, max 10 chars `^[0-9]{1,10}$` or normalized digits per Czech banking standard). |
| `packages/db/src/schema/documents.ts` | `documents` already has `variableSymbol: text("variable_symbol")` (line 77), `bankAccountId`, `status`, `settlement`, `currency`, `totalGross`, `paidAmount`. `payments` (lines 269–310) has `id`, `workspaceId`, `documentId`, `expenseId`, `amount`, `currency`, `paidOn`, `method`, `note`, `taxDocumentId`, `removedAt`, `revision`, `createdAt`, `updatedAt`. CHECK `payments_one_target`: `num_nonnulls(document_id, expense_id) = 1`. | Add index on `documents (workspace_id, variable_symbol) WHERE status = 'issued' AND variable_symbol IS NOT NULL` for fast incoming-movement matching. On **`payments`**, add nullable **`bankMovementId: uuid("bank_movement_id")`** with composite FK `(workspace_id, bank_movement_id)` -> `bank_movements(workspace_id, id)` (`ON DELETE RESTRICT`) + index `payments_bank_movement_idx (workspace_id, bank_movement_id) WHERE bank_movement_id IS NOT NULL`. Storing `bank_movement_id` directly on `payments` means `Payments.remove`'s initial `repo.get(workspaceId, id)` immediately sees the movement back-reference (essential for S4 lock ordering — see §3.3), AND a movement's allocated total is authoritatively `SUM(payments.amount) WHERE bank_movement_id = $1 AND removed_at IS NULL` with zero split-brain duplication! |
| New `packages/db/src/schema/bankMovements.ts` (exported from `index.ts`) | — | Two new tables:<br>1. **`bank_movements`**: `id`, `workspace_id`, `bank_account_id` (composite FK -> `bank_accounts`), `direction` (`"in" \| "out"` pgEnum), `status` (`"unmatched" \| "partially_matched" \| "matched" \| "ignored"` pgEnum), `amount` (`money`, CHECK `> 0`), `currency`, `booked_on` (`date`), `variable_symbol`, `constant_symbol`, `specific_symbol`, `counterparty_name`, `counterparty_account`, `message` (remittance/note), `provider_ref` (bank transaction id if present), `fingerprint` (SHA-256 dedupe key, `UNIQUE(workspace_id, bank_account_id, fingerprint)` for idempotent webhook ingestion), `allocated_amount` (`decimal`, default `"0"`, CHECK `>= 0` and `<= amount`), `allocations_count` (`integer`, default `0`, CHECK `>= 0`), `source` (`"mail_feed" \| "manual"`), `inbound_log_id` (nullable FK -> `bank_mail_inbound_logs` `ON DELETE SET NULL` so 14-day log purge preserves movements!), `ignored_reason`, `ignored_at`, `revision`, `created_at`, `updated_at`.<br>2. **`bank_mail_inbound_logs`** (operational, 14-day TTL): `id`, `workspace_id` (nullable if token unknown? Prefer keeping workspace-scoped once token resolves, and log unknown-token drops only to structured server logs to avoid unauthenticated DB bloat!), `bank_account_id`, `delivery_id` (`UNIQUE(workspace_id, delivery_id)` for webhook replay dedupe), `envelope_from`, `header_from`, `subject`, `spf_result`, `dkim_result`, `dkim_domain`, `parser_id`, `outcome` (`"parsed" \| "duplicate" \| "unparsed" \| "auth_rejected" \| "sender_rejected"`), `error_code`, `movements_created` (`integer`), `received_at` (`instant`, indexed for 14-day purge). |
| `packages/db/src/schema/enums.ts` | Holds all `pgEnum` tuples pinned to `@kvitbit/domain` by `packages/db/test/domain-parity.test.ts`. Includes `entityKindValues`, `systemJobValues`, `scopeAreaValues`. | Add new enums (`bankMovementDirection`, `bankMovementStatus`, `bankMovementSource`, `bankMailAuthResult`, `bankMailOutcome`), append `"BankMovement"` (and `"BankMailFeed"` if audited) to `entityKindValues`, and append `"BankMailFeed"` to `systemJobValues` (keeping `packages/db/test/domain-parity.test.ts` in sync!). |
| `packages/db/src/schema/sync.ts` | `syncWatermarks` (`workspace_id`, `seq`, `view_seq`) and `syncChanges` (`CHECK (collection in ('contacts', 'priceListItems', 'expenses', 'documents'))`). | See §5.1 on whether `bankMovements` uses `sync_changes` (extending CHECK + adding deferred `sync_change` trigger) or `sync_view_change` (`view_seq` invalidation). In either case, add deferred `sync_view_change` triggers on `bank_accounts` (if feed status shows in workspace lookups), `bank_mail_feeds`, and `bank_movements` (if view-cached) or `sync_change` on `bank_movements` + `payments` (with `bank_movement_id` column). |

### 2.2 Drizzle Migrations & `EXPORT_TABLES`

- **Migration workflow (`packages/db/package.json`, `apps/server/src/migrate.ts`):**
  - Drizzle 1.0 RC uses folder-based migrations under `packages/db/drizzle/YYYYMMDDHHMMSS_<name>/migration.sql` + `snapshot.json` (`bun run --filter @kvitbit/db db:generate`).
  - `apps/server/src/migrate.ts` runs migrations via `DATABASE_URL_UNPOOLED`, tracking each migration by content hash in `drizzle.__drizzle_migrations` (never runs at server/worker boot).
  - **Triggers are hand-written:** Drizzle snapshots do NOT track PL/pgSQL functions or triggers (see `20261208013356_workspace_change_log/migration.sql` and `20261213160000_workspace_view_changes/migration.sql`). Any new `CREATE CONSTRAINT TRIGGER ... DEFERRABLE INITIALLY DEFERRED` must be appended to the generated `migration.sql` with `--> statement-breakpoint` separators.
  - **Required DB tests:** `bun run --filter @kvitbit/db test` runs `domain-parity.test.ts`, `migration.test.ts` (PGlite), `core-alignment.test.ts`, and `server-persistence-alignment.test.ts`.
- **`EXPORT_TABLES` (`apps/server/src/runtime/workflows.ts:262-293`):**
  - Workspace data exports dump every table listed in `EXPORT_TABLES` (30 tables currently).
  - **Include:** `bank_movements` (Workspace financial ledger data, references `bank_accounts` and referenced by `payments.bank_movement_id`).
  - **Exclude (operational / secret data — mirror `address_books`, `workspace_webhooks`, `alert_events`):**
    - `bank_mail_feeds` (contains routing token hash / encrypted token)
    - `bank_mail_inbound_logs` (operational 14-day TTL email metadata)

### 2.3 `CoreStore` & SQL Persistence (`packages/core/src/store/` & `apps/server/src/persistence/`)

- **Core repository pattern (`packages/core/src/store/tables.ts`):** Every core aggregate defines a `CollectionDef<A extends Row>` (`id`, `workspaceId`, `revision`, `unique`, `sync`, `view`) with an in-memory implementation built on `MemoryTables` (for `@kvitbit/core/testing` and formal replays) and a SQL implementation in `apps/server/src/persistence/repos/<name>.ts` built on `makeTable(sql, spec)` (`apps/server/src/persistence/table.ts`).
- **Registration points:**
  - `CoreRepos` union in `packages/core/src/compose/CoreLive.ts:130-147`
  - `CoreReposSql` & `PersistenceLive` in `apps/server/src/persistence/index.ts:34-68`
  - `TestCore` / `InMemoryPortsLive` in `packages/core/src/testing/`
  - Update `apps/server/src/persistence/repos/expenses.ts` (`variable_symbol` in `select`, `decode`, `encode`, plus a candidate-matching query `openForMatching(workspaceId, currency, variableSymbol?)`)
  - Update `apps/server/src/persistence/repos/documents.ts` (candidate-matching query `openForMatching(workspaceId, currency, variableSymbol?)`)
  - Update `apps/server/src/persistence/repos/payments.ts` (`bank_movement_id` in `select`, `decode`, `encode`, plus `liveForMovement(workspaceId, bankMovementId)`).
- **`CoreStoreSql` (`apps/server/src/persistence/CoreStoreSql.ts`):**
  - Runs outermost transactions at `READ COMMITTED` with `LOCK_RETRIES = 3` on deadlock (`40P01`) / serialization (`40001`). Nested `store.transaction` calls become SQL savepoints.
  - `actorColumns` (lines 63–82) writes `actor_system_job = actor.job._tag` (Postgres `system_job` enum!) and `actor_job = encodeJson(actor.job)` — so adding `"BankMailFeed"` to `SystemJob` requires `ALTER TYPE "public"."system_job" ADD VALUE 'BankMailFeed'` in the migration!

---

## 3. Domain, Policy, and Core Modules (`packages/domain`, `packages/core`)

### 3.1 Domain Vocabulary, IDs, Actions, Scopes, Caller & Errors (`packages/domain/src/`)

| File | Current State | Required Additions & Guard Constraints |
|---|---|---|
| `packages/domain/src/ids.ts` | All entity IDs are UUIDv7 branded schemas (`Uuid7.pipe(Schema.brand(...))`). | Add `BankMovementId`, `BankMailFeedId`, `BankMailInboundLogId` (UUIDv7) and `BankMailToken` (`NonEmpty` branded string). |
| `packages/domain/src/vocabulary.ts` | `EntityKind` (18 literals). | Add `"BankMovement"` (and `"BankMailFeed"` if audited separately; or audit feed changes on `"BankAccount"`!). **Touches `verify-auth-policy`, `verify-money-access`, `verify-vat-numbering-math` digests (`formal/manifest.json`).** |
| `packages/domain/src/action.ts` | `Action` (57 literals), `IssueCode` (41 literals). | Add actions: e.g. `"bankMovement.read"`, `"bankMovement.write"` (or reuse `"payment.read"` / `"payment.write"` — see below!), and `"bankFeed.manage"` (or reuse `"workspace.settings"` for `owner`/`admin`!). Add `IssueCode`s: e.g. `"bank_movement.amount_exceeded"`, `"bank_movement.direction_mismatch"`, `"bank_movement.currency_mismatch"`, `"bank_movement.already_settled"`, `"bank_movement.not_open"`, `"bank_feed.sender_invalid"`, `"expense.variable_symbol_invalid"`. Every new `IssueCode` and `EntityKind` is compile-checked against all 6 locales by `packages/ui-port/src/i18n/issues.ts`. |
| `packages/domain/src/scope.ts` | `SCOPE_AREAS` has exactly 10 areas (`workspace`, `members`, `contacts`, `catalog`, `documents`, `payments`, `expenses`, `templates`, `reports`, `share`). | **Strongly recommend NOT adding an 11th `ScopeArea`.** Map Bank Movements read/write actions to the existing `"payments"` area (`payments:read` / `payments:write`) and Bank Mail Feed settings to `"workspace"` (`workspace:write`). Adding an 11th area would break `ALL_SCOPES` (20 -> 22), invalidate stored `"read"`/`"read_write"` `GrantedAccess` rows, alter OAuth discovery, and require re-enumerating `4^11` (`verify-auth-policy` wide run) + `verify-money-access` bitmask oracles! |
| `packages/domain/src/caller.ts` | `SystemJob` union has 4 variants: `RecurringIssuance`, `PaymentReminders`, `DocumentDelivery`, `DataExport`. `SystemCaller` is sealed via private `SystemSeal` + `WeakSet` in `packages/core/src/internal/system.ts`. | Add `Schema.TaggedStruct("BankMailFeed", { bankAccountId: BankAccountId, inboundLogId: BankMailInboundLogId })` (or `{ deliveryId: Schema.String }`) to `SystemJob`. Core's `BankMailIngest` operation mints a sealed `systemCaller(workspaceId, { _tag: "BankMailFeed", ... })` inside `@kvitbit/core` so auto-matched payments and PTDs carry verifiable System audit attribution! **Touches `verify-auth-policy` (`can.property.test.ts` asserts exact `SystemJob` count = 4).** |
| `packages/core/src/policy/table.ts` | `POLICY` maps every `Action` to `{ area, level, roles, sessionOnly?, system?, holder? }`. Note `"document.send"` ALREADY has `system: true` (line 74), while `"payment.write"` is `write("payments", WRITERS)` (NO `system: true`!). | Add `"bankMovement.read": read("payments")` (ALL roles + System), `"bankMovement.write": { ...write("payments", WRITERS), system: true }` (owner, admin, member + System), and either grant `system: true` on `"payment.write"` (so `BankMovements` can call `Payments.record` directly as `SystemCaller`!) or route via an internal core seam. Granting `system: true` on `"payment.write"` is clean, explicit in `docs/design/core-ports.md` §2.3, and verifiable in `verify-auth-policy`. For feed token rotation/enable/disable: use `"workspace.settings"` (`owner`/`admin`, `workspace:write`) or a dedicated `"bankFeed.manage": { ...write("workspace", MANAGERS), sessionOnly: true }` (if token rotation should be session-only like `webhook.manage`). |

### 3.2 `Expense.variableSymbol` Seam (`packages/core/src/modules/expenses/`)

- `packages/core/src/modules/expenses/model.ts`:
  - Add `variableSymbol: optionalNullable(Schema.String)` to `ExpenseFields` (line 96) and `variableSymbol: Schema.NullOr(Schema.String)` to `ExpenseRow` (line 229).
  - Validate format (e.g., trim + digits 1–10 chars, matching `documents/compose.ts` variable symbol validation) in `validateComplete` / `decodeFields` (note: incomplete expenses should still validate syntax if non-null, or allow null).
  - Include `variableSymbol` in `ExpenseView` (`encodeView`) and `ExpenseSummary` (`encodeSummary`, plus mirror in `packages/ui-port/src/local/engine/delta.ts:26-40`!).
- `packages/core/src/modules/expenses/service.ts`: copy `variableSymbol` on `record` and patch + audit diff on `edit`.
- `packages/api-contract/src/mcp.ts`: update `McpExpenseInput` so MCP `expenses.record` / `expenses.edit` expose `variableSymbol`.

### 3.3 `Payments.record` & `Payments.remove` Integration, Split Allocation & Deadlock Safety

Inspecting `packages/core/src/modules/payments/service.ts` and `packages/core/src/modules/documents/payments.ts` reveals **five critical invariants** that Bank Movements MUST respect:

1. **Exact Lock Order (Rule S4 / P2a — AB-BA Deadlock Prevention):**
   - Currently:
     - `Payments.record` on Document calls `DocumentPayments.lock(workspaceId, id)`: locks **Proforma first** (if `requested` is a Final Invoice/PTD or Proforma) -> **requested Document** -> **Final Invoice** (if Proforma has one). Then inserts into `payments`, calls `DocumentPayments.settle`, then `issuePaymentTaxDocument` (which locks PTD `numbering_counters` AFTER the Proforma lock).
     - `Payments.remove` on Document: unlocked `repo.get(workspaceId, id)` -> `DocumentPayments.lock(workspaceId, documentId)` -> `repo.lock(workspaceId, id)` -> `removalBlocked` (P3) -> soft-delete payment -> `DocumentPayments.settle`.
     - `Payments.remove` on Expense: `ExpensePayables.lock(workspaceId, expenseId)` -> `repo.lock(workspaceId, id)` -> soft-delete payment -> `ExpensePayables.settle`.
   - **Deadlock trap:** If `BankMovements.allocate` locks a `bank_movements` row FIRST and then calls `Payments.record` (locking `documents` / `expenses`), while a concurrent `Payments.remove` locks `documents` / `expenses` FIRST and then locks `bank_movements` to reopen it, PostgreSQL will suffer **AB-BA deadlocks**!
   - **Canonical S4 Lock Hierarchy (fix):** Place `bank_movements` **STRICTLY BEFORE** `documents` / `expenses` / `payments` in the global lock order:
     1. `bank_movements` (locked first in BOTH `BankMovements.allocate`/`ignore`/`reopen` AND `Payments.remove` when `peek.bankMovementId !== null`!)
     2. Target (`DocumentPayments.lock`: Proforma -> requested -> Final Invoice; OR `ExpensePayables.lock`: Expense). For multi-target **split allocations** in one transaction, sort targets deterministically by `(targetKind, rootDocumentId/expenseId)` before locking so two concurrent split allocations over overlapping targets cannot AB-BA deadlock either!
     3. `payments` row (`repo.lock`)
     4. `numbering_counters` (when PTD is issued on a Proforma payment)
     5. `sync_watermarks` (deferred constraint trigger at `COMMIT`).
   - Note: In `Payments.remove`, if `peek.bankMovementId !== null`, locking the movement first and then failing P3 (`removalBlocked` -> `Conflict{illegal_transition, payment.has_tax_document}`) cleanly rolls back the transaction and releases the movement lock with zero state mutation.
2. **Payment-Removal Reopen Seam (Zero Cycles, `verify-document-lifecycle` Safe):**
   - In `packages/core/src/compose/CoreLive.ts`, `PaymentsLive` sits in `dependents` (the top tier). `BankMovementsLive` will depend on `Payments` (or `PaymentsLive` internals) to record payments and get PTD auto-issuance/auto-send for free.
   - To avoid a circular dependency AND keep `PaymentsLive`'s existing `PaymentsDeps` / `formal/lifecycle/lifecycle.replay.test.ts` intact:
     - Define a narrow seam port **`BankMovementPayments`** (e.g. in `packages/core/src/modules/payments/ports.ts`, mirroring `ExpensePayables` and `PaymentSettings`) with:
       - `lockMovement(workspaceId, bankMovementId): Effect<void, NotFound | StoreUnavailable>` (called in `Payments.remove` BEFORE target lock when `peek.bankMovementId !== null`), and
       - `onPaymentRemoved(caller, workspaceId, bankMovementId, paymentId, removedAmount, reason): Effect<void, NotFound | StoreUnavailable>` (called AFTER `settle` in the same transaction: recomputes `allocatedAmount` / `allocationsCount` from live payments or decrements, transitions `matched -> partially_matched` or `partially_matched -> unmatched` / `matched -> unmatched`, bumps movement `revision`, and appends an `AuditEntry` on `BankMovement`).
     - Implement `BankMovementPaymentsLive` at the **`repoSeams`** tier in `CoreLive.ts` directly over `BankMovementsRepo` + `PaymentsRepo` (zero dependency on `BankMovementsLive`!).
     - Provide a no-op default (`Effect.serviceOption(BankMovementPayments)` or `BankMovementPaymentsNoop`) so isolated `PaymentsLive` tests and `formal/lifecycle/lifecycle.replay.test.ts` work without change.
3. **`withIdempotency` (Rule C3) Outermost-Transaction Constraint:**
   - `CoreStore.requestLog.claim` MUST run in the outermost transaction before any row lock (`packages/core/src/shared/idempotency.ts:48`).
   - When `BankMovements.allocate` runs `withIdempotency` at its own outermost transaction and then calls `Payments.record` for each split leg inside that transaction, it MUST invoke `Payments.record` **without** a `requestKey` (`opts = undefined`) — `withIdempotency` with `key === undefined` simply opens a savepoint (`store.transaction(body)`, line 70) and does not touch `requestLog`.
   - Furthermore, passing `bankMovementId` into `Payments.record` should be an **internal core seam** (e.g. `PaymentRecorder` port or optional internal context/parameter not exposed on public `RecordPaymentInput` HTTP payload!) so arbitrary API callers cannot forge a `bankMovementId` on a manual `POST /payments` call without going through `BankMovements.allocate`'s remaining-amount and direction checks!
4. **PTD Auto-Issuance & Auto-Send (Rule P2 / 7.2):**
   - By delegating each split allocation leg to `Payments.record`'s core logic, an incoming movement matched (automatically or manually) to a `vat_payer` Proforma automatically issues the Payment Tax Document (`DocumentPayments.issuePaymentTaxDocument`), links `payments.tax_document_id`, and runs `autoSend` in a nested savepoint.
   - Because `POLICY["document.send"]` already has `system: true` (`packages/core/src/policy/table.ts:74`), auto-matched Proforma payments under `SystemCaller` (`BankMailFeed`) will honor `workspace.defaults.paymentTaxDocumentAutoSend` cleanly without skipping as `caller_cannot_send`.
   - And if a user later tries to remove a Bank Movement's Payment whose PTD is not yet credited or whose Final Invoice deducts the advance, `DocumentPayments.removalBlocked` (P3) blocks the removal with `Conflict{illegal_transition, payment.has_tax_document}` — preserving every `verify-document-lifecycle` invariant!
5. **Bank Account Archival (`packages/core/src/compose/bankAccounts.ts`):**
   - `Workspaces.removeBankAccount` checks `BankAccountReferences.count` (currently drafts + active templates) and soft-archives the account (`archivedAt`).
   - Decide & wire whether archiving a Bank Account automatically disables/revokes its `bank_mail_feeds` row (recommended: revoke feed token on archive inside the same transaction so inbound mail to an archived account stops immediately and never attaches movements to an archived account).

### 3.4 Two Member Alert Topics (`packages/domain/src/modules/notifications.ts`, `packages/core/src/modules/notifications/`)

- **Where to register (4 exact files in core/domain):**
  1. `packages/domain/src/modules/notifications.ts`: append the two new topics to `AlertTopic` (e.g. `"bank_feed.movement_unmatched"` and `"bank_feed.parse_failed"` — or `"bank_mail.unmatched_movement"` / `"bank_mail.unparsed_email"`), define versioned `v1(...)` schemas (`Schema.Struct({ topic, version: 1, bankAccountId, ... })`), and include them in `AlertParams`.
  2. `packages/core/src/modules/notifications/topics.ts`: add `TOPIC_POLICY` rows (`satisfies { readonly [T in AlertTopic]: TopicPolicy }`). Example:
     - Unmatched movement: `targetRoles: POLICY["payment.write"].roles` (`owner`, `admin`, `member`), `includeActor: false`, `mandatoryInApp: false`, `severity: "info"`.
     - Parse / auth failure: `targetRoles: ["owner", "admin"]`, `includeActor: false`, `mandatoryInApp: true` (or `false`), `severity: "warning"`.
  3. `packages/core/src/modules/notifications/render.ts`:
     - Add 6-locale (`Localized<string>`) `describe(...)` branches for `renderAlert` (email) and `renderDigest` (daily/weekly digest).
     - **Critical ADR-0010 constraint:** Update `renderPush` (lines 164–175) with dedicated **PII-free** fixed strings for BOTH new topics (no amounts, no counterparty names, no account numbers on lock screens!). Without explicit cases in `renderPush`, parameterized topics fall back to `GENERIC_ALERT`.
  4. Emit inside the Bank Mail ingestion transaction via `Alerts.emit({ workspaceId, params, actorUserId: null, resource, dedupeKey })` (`packages/core/src/modules/notifications/emit.ts`). Dedupe key: e.g. `bank_movement:${movementId}:unmatched` and `bank_mail:${inboundLogId}:parse_failed`. `AlertsLive` automatically writes `alert_events` in the same DB transaction and schedules `AlertFanoutWorkflow` via `store.afterCommit` (recovered by `OutboxReconcile` on lost starts!).

---

## 4. API Contract, HTTP, MCP, Workflows/Crons & CLI

### 4.1 API Contract (`packages/api-contract/src/`)

- **Workspace-scoped endpoints (`Api` in `packages/api-contract/src/api.ts`):**
  - Add a new `BankMovementsGroup` (or `BankFeedGroup` + `BankMovementsGroup`) under `/workspaces/:workspaceId`:
    - **Feed configuration (per Bank Account):**
      - `GET /workspaces/:workspaceId/bank-accounts/:bankAccountId/mail-feed` (current feed config + address `bank.<token>@<domain>` if enabled; `workspace.read` or `workspace.settings` — note: restrict reading the secret token address to `workspace.settings` / `owner`+`admin` so `accountant`/`member` cannot read/spoof inbound routing token!)
      - `PUT /workspaces/:workspaceId/bank-accounts/:bankAccountId/mail-feed` (enable/disable, `autoMatch`, `allowedSenders`; `If-Match` + `workspace.settings`)
      - `POST /workspaces/:workspaceId/bank-accounts/:bankAccountId/mail-feed/rotate` (mint new `bank.<token>`, invalidating old token immediately; `Idempotency-Key` + `workspace.settings`)
      - `GET /workspaces/:workspaceId/bank-accounts/:bankAccountId/mail-feed/logs` (14-day inbound log list; `workspace.settings` or `payment.read`)
    - **Bank Movements:**
      - `GET /workspaces/:workspaceId/bank-movements` (keyset-paginated list with filters: `status`, `direction`, `bankAccountId`, `from`, `to`, `text`, `cursor`, `limit`; `bankMovement.read`)
      - `GET /workspaces/:workspaceId/bank-movements/:movementId` (detail including linked `payments` allocations + suggested match candidates; `bankMovement.read`)
      - `POST /workspaces/:workspaceId/bank-movements/:movementId/allocate` (split allocation payload: `{ allocations: [{ target: { document } | { expense }, amount, note? }] }`, `If-Match` + `Idempotency-Key`; returns updated movement + created payments + any issued PTDs; `bankMovement.write` + `payment.write`)
      - `POST /workspaces/:workspaceId/bank-movements/:movementId/ignore` (`If-Match`, `{ reason }`; `bankMovement.write`)
      - `POST /workspaces/:workspaceId/bank-movements/:movementId/reopen` (`If-Match`; `bankMovement.write`)
  - **Expenses endpoints (`packages/api-contract/src/groups/records.ts`):** Expose `variableSymbol` on expense input/patch/view/summary schemas (already open structs on wire in domain, validated in `expenses/model.ts` and typed in `McpExpenseInput`).
  - **Rate limits (`packages/api-contract/src/rateLimits.ts`):** Workspace REST endpoints inherit `RATE_LIMITS.session` / `RATE_LIMITS.apiKey`. Add a dedicated rate limit or rely on HMAC authentication for the internal ingest webhook.

### 4.2 HTTP Edge & Internal HMAC Webhook (`apps/server/src/http/`)

- Mount the `BankMovementsGroupLive` handler in `ApiGroupsLive` (`apps/server/src/http/api.ts:54-84`).
- **Internal Mail-Forwarder Webhook Route:**
  - Mount as a standalone `HttpRouter` layer (e.g. `BankMailWebhookRoutesLive` in `apps/server/src/http/index.ts`, alongside `FeedbackRoutesLive` and `DavRoutesLive`, **outside** `Api` so it is NOT published in public OpenAPI or auto-generated into MCP tools).
  - Path: e.g. `POST /api/internal/bank-mail/ingest`.
  - Verification steps at the HTTP boundary:
    1. Reject if Bank Mail Feed is disabled (`503` or `404`).
    2. Enforce body size cap (e.g. 2 MiB for parsed webhook JSON).
    3. Read raw request body bytes, verify `X-Kvitbit-Timestamp` within replay window (e.g. ±5 min), verify `X-Kvitbit-Signature` using `crypto.timingSafeEqual` over `HMAC-SHA256(secret, "${timestamp}.${rawBody}")`.
    4. Decode payload strictly via `Schema.decodeUnknownEffect`.
    5. Call core `BankMailFeed.ingest(payload)` (which looks up `bank_mail_feeds` by `sha256(token)`, checks `enabled`, checks SPF/DKIM & sender policy, dedupes on `(workspace_id, delivery_id)` and `(workspace_id, bank_account_id, fingerprint)`, parses Czech/EU bank email formats, creates `bank_movements`, attempts auto-match under sealed `SystemCaller`, and emits Member Alerts via `Alerts.emit`).
    6. Return `200` on accepted/duplicate/unparsed-logged, `401` on bad HMAC, `404` on unknown/disabled token.

### 4.3 MCP Server (`packages/api-contract/src/mcpDiscovery.ts`, `apps/server/src/mcp/`)

- **Auto-generation seam:** `apps/server/src/mcp/httpToolsCatalog.ts` automatically generates MCP tools for every operation in `Api` that has an entry in `httpEndpointPolicies` (`packages/api-contract/src/mcpDiscovery.ts:311`).
  - Read endpoints (`list`, `get`, `logs`) -> `mode: "read"`, `action: "bankMovement.read"`.
  - Write endpoints (`allocate`, `ignore`, `reopen`) -> decide between `mode: "write"` (single-call with `idempotencyKey`) vs `mode: "confirm"` (two-step preview-then-confirm, recommended for `allocate` since it records payments and can auto-issue statutory PTDs, matching `payments.record`!).
  - Feed token rotation (`rotate`) -> omit from `httpEndpointPolicies` (or mark `sessionOnly`) so OAuth MCP clients cannot rotate or read the secret bank-mail routing address unless explicitly permitted.
- Update `apps/server/src/mcp/guide.ts` (6-locale or English agent guide) and `packages/api-contract/src/mcp.ts` (`McpExpenseInput` with `variableSymbol`, optional `kvitbit://bank-movements/{movementId}` resource in `MCP_RESOURCES`).

### 4.4 Background Workflows & Crons (`apps/server/src/runtime/`)

- **Alert Fan-out (`apps/server/src/runtime/workflows.ts`):**
  - `AlertFanoutWorkflow` and `NotificationDispatchWorkflow` are already generic over `AlertTopic` (`alert_events` -> `notifications` -> `notification_deliveries` for email/push/webhook + quiet-hours/digests). Adding the two topics to `AlertTopic`, `TOPIC_POLICY`, and `render.ts` wires them into all channels and `OutboxReconcile` (`reconcileStaleAlerts`) automatically with ZERO workflow changes!
- **14-Day Inbound Log Purge (`apps/server/src/runtime/crons.ts:372-468`):**
  - Add a step inside `runHousekeeping` (alongside the 90-day `system_notices` and `alertJob.purgeExpired()` deletions):
    ```sql
    DELETE FROM bank_mail_inbound_logs
    WHERE received_at < ${nowIso}::timestamptz - interval '14 days'
    ```
  - Because `bank_movements.inbound_log_id` uses `ON DELETE SET NULL`, purging 14-day logs never deletes or breaks `bank_movements` rows!
  - Note: `apps/server/src/runtime/crons.ts` is NOT in `verify-deploy-config`'s `coveredFiles` (only `workflows.ts` is), keeping config verification churn minimal.

### 4.5 CLI (`packages/api-contract/src/cliSpec.ts`, `packages/cli/src/`)

- **Spec-driven contract:** `packages/api-contract/src/cliSpec.ts` defines the CLI command tree (`CLI_GROUPS`) used to generate `/docs/cli`, README, and checked by parity tests in `packages/cli/test/`.
- Add:
  - `--variable-symbol <vs>` flag on `expenses record` / `expenses edit` in `cliSpec.ts` and `packages/cli/src/commands/expenses.ts`.
  - New `bank-movements` (or `bank`) command group in `cliSpec.ts` + `packages/cli/src/commands/bankMovements.ts`, registered in `packages/cli/src/cli.ts:28-39` (`list`, `get`, `allocate`, `ignore`, `reopen`, and optionally `feed status|rotate`).

---

## 5. Local-First Sync (`packages/ui-port/src/local`), Web, Mobile & 6-Locale i18n

### 5.1 Local-First IndexedDB Sync & `verify-local-outbox` Impact

**Critical architectural decision:** Look at `packages/ui-port/src/local/policy.ts`, `packages/ui-port/src/local/schema.ts`, and `packages/domain/src/modules/sync.ts`:

- Every endpoint in `Api` **MUST** be classified in `LOCAL_POLICY` (`packages/ui-port/src/local/policy.ts:53`, exhaustively typed by `LocalPolicy<ContractClient>`).
- **Two sync paths exist in ADR-0014:**
  1. **Path A — Full `SyncCollection` (`SYNC_COLLECTIONS` in `packages/domain/src/modules/sync.ts:13`):**
     - Appending `"bankMovements"` to `SYNC_COLLECTIONS` (bit 4 in the wire cursor mask) gives offline-first list + detail caching, delta repair, and backfill.
     - **Files touched:** `packages/domain/src/modules/sync.ts`, `packages/db/src/schema/sync.ts` (`sync_changes_collection` CHECK + deferred `sync_change` triggers on `bank_movements` and `payments.bank_movement_id`), `packages/core/src/modules/sync/live.ts` (`SYNC_READ_ACTION`), `packages/ui-port/src/local/specs.ts` (`COLLECTION_SCHEMAS`, `ListEndpoints`, `GETTABLE_COLLECTIONS`), `packages/ui-port/src/local/engine/delta.ts` (`summary()`), `packages/ui-port/src/local/schema.ts` (uses `SYNC_COLLECTIONS`), `packages/ui-port/src/local/policy.ts`.
     - **Formal impact:** Touches `schema.ts` and `engine/delta.ts` (covered by `local-cache.model` + `local-cache.replay` in `verify-local-outbox`), while **NOT** changing outbox reducer/session logic (`bankMovements` writes like `allocate`/`ignore`/`reopen` should stay **online-only** `{ kind: "write", authority: "server" }`, just like `payments.record`, `payments.remove`, and `documents.issue`, because allocation creates Payments and may issue statutory PTDs!).
     - **Bonus:** When `payments` changes due to a Bank Movement allocation or removal, the existing deferred `sync_change` triggers on `payments` ALREADY emit `sync_changes` entries for `documents` and `expenses`, AND a new `sync_change` trigger on `payments.bank_movement_id` will atomically emit a `sync_changes` entry for `bankMovements` in the same transaction + trigger `pg_notify('kvitbit_sync', ws)` so open Web/Mobile tabs update live over SSE!
  2. **Path B — Server Snapshot View (`snapshot(...)` in `LOCAL_POLICY` + `sync_view_change` trigger):**
     - Used today by `workspaceNotifications.getPreferences`, `documents.history`, `payments.listForDocument`, `reports`, etc.
     - Cached under `Checkpoint.views` and invalidated whenever `sync_watermarks.view_seq` bumps via `sync_view_change` deferred constraint trigger.
     - **Tradeoff:** Zero changes to `SYNC_COLLECTIONS`, `schema.ts`, or `delta.ts` (zero `verify-local-outbox` digest drift!), while still delivering live SSE invalidation via `pg_notify('kvitbit_sync', ws)` when an inbound bank email creates a movement or a payment is removed!
  - **Recommendation:**
    - Use **Path A (`SYNC_COLLECTIONS` append `"bankMovements"`, online-only writes)** if offline browsing/filtering of Bank Movements is a requirement.
    - Use **Path B (`snapshot` view + `sync_view_change` trigger on `bank_movements` and `bank_mail_feeds`)** for Bank Mail Feed settings & inbound logs (and optionally Bank Movements v1 if offline list browsing isn't required — though Path A only touches `schema.ts`/`delta.ts` as in-sync digest updates).
    - **PendingSync guard (`packages/ui-port/src/local/facade.ts`):** Just as `removePayment` guards against undrained offline edits on the parent `documentId` / `expenseId` (lines 90–105), `bankMovements.allocate` (online-only) should guard against undrained offline edits on any target `documentId` or `expenseId` in the allocation list!
    - **Expense `variableSymbol`:** Update `packages/ui-port/src/local/engine/delta.ts:26-40` (`expense` struct) if `ExpenseSummary` carries `variableSymbol`, so delta repair preserves it.

### 5.2 Web App (`apps/web/src/`) & `verify-web-tea` Guards

| Area | Exact Files & Seams |
|---|---|
| Routes & Access | `packages/ui-port/src/view-models/routes.ts`: add `Route` tags (e.g. `BankMovements` `/w/:ws/bank-movements`, `BankMovement` `/w/:ws/bank-movements/:id`), update `toPath`/`fromPath`. Update `apps/web/src/app/routing.ts`, `apps/web/src/app/pages.etsx`, `apps/web/src/app/route-skeleton.etsx`, and `apps/web/test/` route access exhaustive table (`verify-web-tea` enumerates every `Route` tag against all 5 session states!). |
| Navigation & Notifications | `apps/web/src/app/shell.etsx` (desktop sidebar & mobile More/nav items), `packages/ui-port/src/view-models/breadcrumbs.ts`, `packages/ui-port/src/view-models/notifications.ts` (`NotificationTarget` + `notificationRoute` so clicking the two new alerts navigates to the Bank Movement detail or Bank Accounts feed settings!). |
| Bank Account Feed Settings UI | `apps/web/src/page/settings/settings.ts` (state/commands around `bankAccounts`, lines 310–320, 1208–1780) and `apps/web/src/page/settings/views.etsx` (`viewBankAccounts`, lines 472–740). Add per-bank-account Bank Mail Feed panel: enable toggle, copyable `bank.<token>@<domain>` address, rotate button with confirmation dialog, `autoMatch` toggle, allowed sender list, and recent 14-day inbound log table. |
| Expense `variableSymbol` UI | `apps/web/src/page/records/expenses.etsx` (expense create/edit form + detail display). |
| New Bank Movements Page | `apps/web/src/page/records/bank-movements.etsx` (list with status/direction/account filters, detail drawer/page with match candidates, split-allocation editor, ignore/reopen actions, links to created Payments/Documents/Expenses). |
| `verify-web-tea` Constraints | 1. **Zero direct transport/storage globals** (`fetch`, `indexedDB`, `localStorage`, etc.) outside `transportAllowlist` — all API calls go through `LocalStore` (`RunApi` / `LocalRemote`).<br>2. **Import reachability (`import-reachability.test.ts`):** `apps/web/src/{page,ui}` cannot import `packages/ui-port/src/api/transport`, `apps/web/src/local`, or `apps/web/src/app/shell-commands`.<br>3. **No `Send` leaks** outside render functions; no imperative DOM access in pages (use Effect Commands).<br>4. **Modern web guidance:** Follow `.agents/skills/modern-web-guidance/SKILL.md` for dialogs/tables/forms/copy-to-clipboard.<br>5. **Complexity cap:** Keep every TS function ≤ 15 static complexity (Crapload). |

### 5.3 Mobile App (`apps/mobile/src/`)

| Area | Exact Files & Seams |
|---|---|
| Routes & Nav | `apps/mobile/src/navigation/routes.ts` (`STACK_TAB_ROOTS` / `FLAT_TAB_DESTINATIONS` / `hrefOf`), `apps/mobile/app/w/[ws]/_layout.tsx`, `apps/mobile/src/features/shell/more-screen.tsx`, new Expo Router files under `apps/mobile/app/w/[ws]/bank-movements/` (`index.tsx`, `[id].tsx`). |
| Bank Account Feed Settings UI | `apps/mobile/src/features/settings/bank-accounts-section.tsx` (currently loads via `store.lookup({ kind: "bankAccounts", ... })`). Add Bank Mail Feed config modal/section (copy address, rotate, toggles, inbound logs). |
| Expense `variableSymbol` UI | `apps/mobile/src/features/expenses/expense-editor.tsx` & `expense-detail-view.tsx`. |
| New Bank Movements Feature | `apps/mobile/src/features/bank-movements/` (list, detail, split-allocation modal, ignore/reopen). |
| Notifications Deep Link | `apps/mobile/src/features/notifications/` (routes via `notificationRoute` from `@kvitbit/ui-port/view-models`). |

### 5.4 Complete 6-Locale (`cs`, `en`, `pl`, `sk`, `uk`, `vi`) i18n Seam Map

All 6 locales are enforced at compile time via `LOCALES = ["cs", "en", "pl", "sk", "uk", "vi"]` (`packages/domain/src/vocabulary.ts:25`), `Localized<T>` (`packages/domain/src/locale.ts`), and `MessageKey` (`packages/ui-port/src/i18n/catalog/en.ts`):

1. **Shared UI Catalog (Web + Mobile):** `packages/ui-port/src/i18n/catalog/{cs,en,pl,sk,uk,vi}/`
   - `issues.ts`: every new `IssueCode` (`issue.<code_name>`) — compile-checked by `packages/ui-port/src/i18n/issues.ts`
   - `enums.ts`: `enum.entity.BankMovement` (and `BankMailFeed` if added), movement status/direction labels
   - `notifications.ts`: `notifications.topic.<topic>.{title,body}` + `account.notifications.topic.<topic>` for both new alert topics
   - `settings.ts`: Bank Mail Feed configuration, rotate confirmation, inbound log outcomes
   - `records.ts`: `variableSymbol` on expenses + Bank Movements list/detail/split-allocation copy
   - `app.ts` / `commands.ts`: navigation item, breadcrumbs, command palette entries
2. **Member Alert Emails, Digests & PII-Free Push:** `packages/core/src/modules/notifications/render.ts` (`Localized<string>` for both new topics in `describe(...)` and PII-free lines in `renderPush(...)`).
3. **Web Page-Local Copy (if not in `ui-port` catalog):** `apps/web/src/page/settings/copy.ts`, `apps/web/src/app/shell.etsx` (uses `copy({ cs, en, pl, sk, uk, vi })`).
4. **MCP Errors & Guide:** `apps/server/src/mcp/errors.ts` (localized/structured error guidance if new `IssueCode`s need specific hints) & `apps/server/src/mcp/guide.ts`.
5. **No changes needed to transactional document email templates** (`packages/adapters/src/templates/email/templates.ts`, `packages/core/src/modules/documents/deliveries/emailCopy.ts`) unless adding a dedicated standalone email template (Member Alerts already use `render.ts`).

---

## 6. Formal Verification (`formal/manifest.json`, Existing Skills & New `formal/bank-movements/`)

### 6.1 Repo Conventions (`formal/README.md`, `formal/idempotency/`, `formal/lifecycle/`)

- **Toolchain:** Pinned in `formal/toolchain/toolchain.json` (`tla2tools: "1.7.4"`, `java: 17`). Run via `bun run verify:formal [--only <id>] [--wide] [--check-digests] [--update-digests]`.
- **Directory layout for a new TLA+ area (`formal/bank-movements/`):**
  ```
  formal/bank-movements/BankMovements.tla                     # MODULE BankMovements (name = filename)
  formal/bank-movements/BankMovements.cfg                     # Base config: Bug = "none", must pass (>0 states)
  formal/bank-movements/BankMovements_wide.cfg                # Nightly wider bounds
  formal/bank-movements/BankMovements_mutant_<name>.cfg       # >=1 mutant configs, each setting Bug = "<name>"
  formal/bank-movements/bankMovements.replay.test.ts          # bun:test trace replay against real @kvitbit/core
  ```
- **Runner rules (`formal/README.md:46-93`):**
  - Never put `CHECK_DEADLOCK FALSE` in any `.cfg`; declare `"deadlock": "allow"` in `formal/manifest.json` instead.
  - Every mutant MUST declare `violates: { kind: "invariant" | "action" | "temporal" | "deadlock", name? }`, and that property name MUST appear in `INVARIANT(S)` / `PROPERTY` of BOTH base `.cfg` and `wideConfig` (not merely `CONSTRAINT`).
  - Replay harness runs with `bun test ./formal/bank-movements/bankMovements.replay.test.ts`, imports real `@kvitbit/core` via `formal/tsconfig.json` path mappings, and must have >=1 passing test with 0 skipped/todo tests.
  - `formal/manifest.json` (`schemaVersion: 1`) requires two entries per TLA+ area: `bank-movements.model` (`kind: "tlc"`, `tier: 1`, `skill: "verify-bank-movements"`) and `bank-movements.replay` (`kind: "replay"`, `tier: 1`, `skill: "verify-bank-movements"`). Add with empty `sha256` strings, run `bun run verify:formal --update-digests --only bank-movements.model --only bank-movements.replay`, and verify with `--only`.
  - Document the skill in `.agents/skills/verify-bank-movements/SKILL.md` and register its paths in `AGENTS.md`.
  - **Commit hygiene (`AGENTS.md`):** Put verification & digest updates (`--update-digests`) in a commit separate from product code changes.

### 6.2 Proposed Scope for `formal/bank-movements/BankMovements.tla`

Model the exact concurrency and accounting invariants unique to Bank Mail Feed & Bank Movements:
- **Processes / Actions:**
  1. `IngestWebhook(d, f)`: duplicate delivery id (`delivery_id`) and duplicate movement fingerprint (`fingerprint`) under concurrent retries, plus token rotation invalidating old tokens before lookup.
  2. `AutoMatch(m)` & `Allocate(m, legs)` (split allocation across 1–2 targets: Document/Proforma and/or Expense, with concurrent `Payments.record` / `Payments.remove`).
  3. `RemovePayment(p)` (soft-deleting a movement-backed Payment, respecting P3 `removalBlocked`, and atomically reopening `bank_movements.status` and reducing `allocatedAmount`).
  4. `Ignore(m)` / `Reopen(m)` (guarded by `expectedRevision` CAS; `Ignore` blocked if `allocatedAmount > 0`).
  5. `RotateToken` / `ArchiveBankAccount` racing with `IngestWebhook`.
- **Invariants:**
  - `NoDuplicateMovement`: at most one movement per `(bankAccount, fingerprint)`.
  - `NoOverAllocation`: for every movement, `0 <= allocatedAmount <= amount`, and `allocatedAmount == Sum(live payments linked to m)`.
  - `StatusMatchesAllocation`: `allocatedAmount == 0 <=> status \in {unmatched, ignored}`, `0 < allocatedAmount < amount <=> status == partially_matched`, `allocatedAmount == amount <=> status == matched`.
  - `DirectionMatchesTarget`: `"in"` movements allocate only to Documents; `"out"` movements allocate only to Expenses.
  - `NoDeadlockLockOrder`: every multi-row transaction acquires locks strictly in S4 order (`bank_movement < target < payment`).
  - `P3BlocksReopen`: removing a movement-backed Proforma payment whose PTD is open (or Final Invoice deducts it) leaves BOTH the Payment live AND the Bank Movement unchanged.
  - `RotatedTokenRejected`: after rotation/archive commits, no new ingest with the old token creates a movement.
- **Mutants:** `no-fingerprint-dedupe`, `allow-over-allocation`, `remove-skips-reopen`, `ignore-allocated-movement`, `wrong-direction-target`, `reopen-despite-p3-block`, `accept-rotated-token`.

### 6.3 Existing Formal Verification Skills Touched (Complete Impact Matrix)

| Skill | Manifest Check IDs | Covered Files Touched by This Feature | Expected Classification & Action |
|---|---|---|---|
| **`verify-deploy-config`** | `deploy-config.contract` | `apps/server/src/{config-contract,config,wiring/config}.ts`, `infra/alchemy/src/{config,env,deploy-preflight,bootstrap}.ts`, `.github/workflows/deploy.yml` | **Updated:** Add bank-mail webhook secret/domain validation to runtime & Alchemy oracles; update cardinality guards if adding any flag to `SECRET_FLAG_ENV_VARS` or `DEPLOY_MODES`. |
| **`verify-auth-policy`** | `auth-policy.can` | `packages/domain/src/{action,caller,vocabulary}.ts`, `packages/core/src/policy/table.ts`, `docs/design/core-ports.md` | **Updated:** Update `SPEC`, `AREA_OF_NOUN`, `READS`, Action count (57 + new actions), and `SystemJob` count (4 -> 5 for `BankMailFeed`) in `packages/core/test/policy/can.property.test.ts`; run default + wide (`KVITBIT_FORMAL_WIDE=1`) bounds. |
| **`verify-document-lifecycle`** | `lifecycle.model`, `lifecycle.replay` | `packages/core/src/modules/payments/service.ts` | **In sync (digest update):** Adding `bankMovementId` back-reference + `BankMovementPayments` lock/reopen hook to `Payments.remove` must preserve all Proforma/PTD/Final Invoice/P3 invariants; rerun `lifecycle.model` + `lifecycle.replay` and confirm zero regressions. |
| **`verify-outbox-recurring`** | `outbox.alerts`, `outbox.alerts-quiet`, `outbox.alerts-replay` | `packages/core/src/modules/notifications/topics.ts` (and `apps/server/src/runtime/workflows.ts` if `EXPORT_TABLES` changes!) | **In sync (digest update):** Adding two topics to `TOPIC_POLICY` and adding `bank_movements` to `EXPORT_TABLES` in `workflows.ts` does not alter alert fan-out state transitions; rerun `outbox.alerts*` checks and update digests. |
| **`verify-local-outbox`** | `local-cache.model`, `local-cache.replay` (only if Path A `SYNC_COLLECTIONS` or `delta.ts` changes) | `packages/ui-port/src/local/schema.ts`, `packages/ui-port/src/local/engine/delta.ts` | **In sync (digest update) or Untouched:** Untouched if Bank Movements uses Path B (`snapshot` view) and `delta.ts` is unchanged; in-sync digest update + rerun `local-cache.*` if Path A (`SYNC_COLLECTIONS`) or `ExpenseSummary.variableSymbol` updates `delta.ts`. |
| **`verify-web-tea`** | Tier 2 web suite (`apps/web/test/**`) | `apps/web/src/**`, `packages/ui-port/src/local/**` | **Updated:** Extend route-access exhaustive table for new Bank Movements route tags; verify zero transport-global/import-reachability violations; run `bun test apps/web` and production client+SSR build. |
| **`verify-money-access`** | `money.rounding`, `access.scopes` | `packages/domain/src/vocabulary.ts` (`EntityKind` lives in `vocabulary.ts`!) | **In sync (digest update):** `EntityKind` addition in `vocabulary.ts` triggers digest drift on `money.rounding`; `access.scopes` stays untouched if `SCOPE_AREAS` remains at 10. |
| **`verify-vat-numbering-math`** | `vat.buckets-czk` | `packages/domain/src/vocabulary.ts` | **In sync (digest update):** `EntityKind` addition in `vocabulary.ts` triggers digest drift; rerun `@kvitbit/core` property tests and update digest. |

---

## 7. High-Risk Constraints & Gotchas Checklist

1. **AB-BA deadlock between `BankMovements.allocate` and `Payments.remove`:** Enforce global S4 lock order `bank_movements` -> target (`DocumentPayments.lock` / `ExpensePayables.lock`) -> `payments` -> `numbering_counters`. Sort split-allocation targets deterministically.
2. **`withIdempotency` nesting:** Never pass `requestKey` into nested `Payments.record` calls inside `BankMovements.allocate`; apply `withIdempotency` once on the outermost `BankMovements.allocate` transaction.
3. **Never leak bank emails to `forwardTo` or `KvitbitMailArchive` GCS bucket:** Partition `bank.<token>@<domain>` in `mail-forwarder/relay.ts` completely away from static-alias GCS archival and Resend forwarding.
4. **GCE metadata 256 KB cap & `awk` config parser in `resources/mail.ts`:** Keep SPF/DKIM verification zero-dependency (`node:dns/promises` + `node:crypto`), and update all four shell/awk blocks in `reconcile-mail.sh`.
5. **Cloudflare `OriginGuardLive`:** Have `mail-forwarder` POST to `${appOrigin}/api/internal/bank-mail/ingest` so traffic flows through the configured edge cleanly.
6. **Keep `SCOPE_AREAS` at 10:** Map Bank Movements to `payments:read` / `payments:write` and Bank Mail Feed settings to `workspace:write` to avoid breaking existing API keys, OAuth grants, and `4^N` auth-policy enumeration.
7. **PII-free push notifications (ADR-0010):** Explicitly handle both new Member Alert topics in `packages/core/src/modules/notifications/render.ts` (`renderPush`) with fixed, parameter-free strings across all 6 locales.
8. **14-day inbound log retention vs permanent movements:** Keep `bank_mail_inbound_logs` operational (excluded from `EXPORT_TABLES`, purged in `crons.ts` `runHousekeeping`) and link `bank_movements.inbound_log_id` with `ON DELETE SET NULL`.
9. **Separate verification commits:** Per `AGENTS.md`, land product changes first, then update formal models/oracles/digests (`bun run verify:formal --update-digests`) in a dedicated maintenance commit.
