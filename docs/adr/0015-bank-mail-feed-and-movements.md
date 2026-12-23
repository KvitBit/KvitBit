---
status: accepted
date: 2026-12-18
---

# ADR-0015: Bank Mail Feed and Automatic Payment Detection

Kvitbit detects incoming and outgoing bank transfers by provisioning one rotatable, dot-prefixed inbound email address (`bank.<token>@<domain>`) per Bank Account on our existing Always-Free GCP SMTP ingress (`mail-forwarder`), verifying SPF and DKIM over exact wire bytes at the SMTP edge, posting HMAC-SHA256-signed payloads to `apps/server` without archiving raw `.eml` bytes to GCS, parsing per-transaction movement notifications from seven Czech banks into a dedicated **Bank Movement** aggregate, auto-recording unambiguous Variable Symbol matches against issued Documents and complete Expenses, and syncing Bank Movements through Kvitbit's local-first IndexedDB store with full Web, Mobile, HTTP API, MCP, and CLI parity.

## Context

Czech SMEs and sole traders (OSVČ) want near-real-time payment reconciliation without configuring per-bank OAuth/PSD2 aggregators or paying third-party SaaS fees. Major Czech banks (Fio banka, Air Bank, Česká spořitelna, ČSOB, Komerční banka, Raiffeisenbank, Moneta Money Bank) emit immediate per-transaction notification emails on incoming and outgoing movements ([czech-bank-email-notifications.md](../research/czech-bank-email-notifications.md)). Kvitbit already operates an Effect-based receive-only SMTP server (`infra/alchemy/src/mail-forwarder/`) on `mx.kvitbit.com` and an Effect hexagonal core (`@kvitbit/core`) with idempotent `Payments.record`, Proforma Payment Tax Document auto-issuance/auto-send, Member Alerts (ADR-0009/0010/0011), and local-first IndexedDB sync (ADR-0014) ([bank-mail-feed-codebase-audit.md](../research/bank-mail-feed-codebase-audit.md)).

## Decisions

### 1. Inbound Address Format, Token Security, and Transport

- **Per-Bank-Account dot-prefixed address:** Each enabled Bank Account gets a unique receiving address `bank.<token>@<domain>` reusing the existing apex MX (`mx.kvitbit.com`), requiring zero new DNS MX records in hosted or self-hosted deployments. Dot-prefixing (`bank.<token>`) avoids `+` subaddressing, which legacy Czech bank notification forms reject.
- **Zero-plaintext derived routing tokens:** Tokens are 32-character lowercase alphanumeric strings (`[a-z0-9]{32}`, 160 bits, immune to bank case-folding) derived via HKDF-SHA256 from `BETTER_AUTH_SECRET` (`kvitbit/bank-mail-token/v1`) and `(feedId, tokenEpoch)` through a `BankMailTokens` port (mirroring `ShareLinkKeys` and `InvitationTokens`). Postgres stores only `token_hash` (SHA-256 hex, `UNIQUE`) and `token_epoch`; rotation increments `token_epoch` and immediately invalidates the old hash. `bank_mail_feeds` is excluded from `EXPORT_TABLES`.
- **Strict privacy isolation in `mail-forwarder`:** `SmtpSession.addRecipient` accepts static aliases plus strictly matched `^bank\.[a-z0-9]{32}@<domain>$` addresses (rejecting everything else with `550 5.1.1` to preserve zero open relay; mixed static-alias + bank-feed `RCPT TO` lists are partitioned cleanly). Bank-feed messages bypass GCS `.eml` archival and Resend `forwardTo` completely so financial PII never reaches operator buckets or personal inboxes.
- **Signed internal webhook:** `mail-forwarder` runs zero-dependency RFC 7208 (SPF) and RFC 6376 / RFC 8301 (DKIM) verification over exact raw wire bytes (`node:dns/promises`, `node:crypto`, `node:net`, staying well below GCE's 200 KB gzipped-base64 metadata cap), parses MIME (`charset` decoding including `windows-1250` / `iso-8859-2` for ČSOB Moje info, single-pass quoted-printable decode), and POSTs a bounded JSON envelope signed with `HMAC-SHA256(secret, "${timestamp}.${rawBody}")` to `${appOrigin}/api/internal/bank-mail/ingest` (outside public `Api` OpenAPI/MCP; flowing naturally through Cloudflare `OriginGuardLive`). Transient 5xx/timeout/DNS-`temperror` returns SMTP `451` so bank MTAs retry; 2xx/permanent outcomes return SMTP `250` (anti-enumeration). Self-hosted deployments use the same signed webhook endpoint with `KVITBIT_BANK_MAIL_DOMAIN` + `KVITBIT_BANK_MAIL_WEBHOOK_SECRET`.

### 2. Authentication Policy & 14-Day Inbound Log

- **SPF + DKIM verification rules:**
  - Reject `rsa-sha1` and `l=` (body-length) DKIM signatures; accept RSA >= 1024-bit (required for live Air Bank, KB+, ČSOB, RB, ČS, and Moneta keys) and Ed25519; join multi-chunk DNS TXT records; enforce single-copy critical headers (`From`, `Subject`, `Date`, `Content-Type`) unless oversigned; ignore inbound `Authentication-Results`; enforce RFC 7208 limits (<= 10 DNS lookups, <= 2 void lookups).
  - **Default mode (`allowForwarded = false`):** Require DKIM pass aligned with a known bank domain (`fio.cz`, `airbank.cz`, `csas.cz`, `csob.cz`, `kb.cz`, `kbinfo.cz`, `rb.cz`, `moneta.cz`) OR direct SPF pass for that bank domain when the `From` address matches the bank. Note that DKIM survives Gmail/Seznam auto-forwarding intact.
  - **Forwarded mode (`allowForwarded = true`):** Also accept mail where SPF or DKIM passes for the forwarding sender's domain (and matches any user-configured `allowedSenders` addresses/domains), plus DKIM-verified (`d=google.com`) Gmail forwarding confirmation messages (`forwarding-noreply@google.com`).
  - **Failed auth handling:** Accepted at SMTP (`250 OK` to avoid probing), recorded in `bank_mail_inbound_logs` as `auth_rejected`, never parsed into a Bank Movement, and emits a `bank_payment.unmatched` warning alert.
- **No raw `.eml` storage; 14-day inbound log:** Successfully parsed emails store only structured Bank Movement fields + dedup hash in Postgres (no raw email body). Non-payment, forwarding-verification (extracting Gmail `requesterEmail`, optional `confirmationCode`, and `/mail/vf-...` approve URL while excluding `/mail/uf-...` cancel URLs), unparseable, and `auth_rejected` emails record sender, subject, outcome, error code, and a bounded plain-text preview in `bank_mail_inbound_logs`. `runHousekeeping` (`apps/server/src/runtime/crons.ts`) purges logs older than 14 days; `bank_movements.inbound_log_id` uses PostgreSQL 15+ column-targeted `ON DELETE SET NULL ("inbound_log_id")` so pruning never nulls `workspace_id`.

### 3. Pluggable Czech Bank Parser Registry

Pure Effect parsers under `@kvitbit/core` (`packages/core/src/modules/bankMovements/parsers/`) behind a registry ordered by sender/header/subject detection:

1. **Fio banka (`2010`):** Long CZ (`Fio banka - příjem/výdaj na účtu`, `zmena zustatku`), Long EN (`new income/expense on account`, US `M/D/YYYY`, currency-first), Legacy 6–8 line (`prijem/vydaj na konte`, account-currency & `Date`-header fallback). Enforces state-machine line order to block message-injected fields; ignores `Typ pohybu: Platba kartou` `VS: 9133` as a document VS; dedups by `ID pokynu` when present.
2. **Air Bank (`3030`):** `Zvýšení/Snížení zůstatku`, strips trailing `U+FEFF` BOM on outgoing `Kód transakce`, handles `Zpráva pro příjemce` / `Zpráva pro plátce`, cross-checks opening amount vs `Částka:`, dedups by 12-digit `Kód transakce`.
3. **Česká spořitelna (`0800`):** George HTML flattened to lines, both `Z účtu`/`Na účet` and `Číslo účtu`/`Číslo účtu protistrany` layouts, NBSP + `Kč -> CZK`, direction from `Směr platby` + opening verb, optional `Date` fallback, rejects `Platba kartou` / `Zůstatek`.
4. **ČSOB (`0300`):** Both CEB plain-text (multi-transaction emails with payer-field blanking and mandatory `balance[i-1] + amount[i] === balance[i]` chain verification) and Moje info HTML/text (`WINDOWS-1250` decoded, 13-digit zero-padded VS normalized to <=10 digits).
5. **Komerční banka (`0100`):** Both KB+ (`servis@kbinfo.cz`, ~90 KB bilingual CZ+EN HTML with cross-validation) and MojeBanka (`info@kb.cz` / `oznameni@kb.cz`, bilingual HTML table gated strictly on `Stav platby: Zaúčtováno / Booked` — rejects `NEPROVEDENO`).
6. **Raiffeisenbank (`5500`):** `Pohyb na účtě` HTML, European dot thousands (`+1.234,56 CZK`), splits glued `<account>/<bank><HolderName>`, swaps `Na účet`/`Z účtu` by direction.
7. **Moneta Money Bank (`0600`):** `Přišly peníze` / `Odešly peníze` HTML, validates visible prefix/suffix of masked account (`238***891`) against the feed's Bank Account when possible, extracts `VS:` from `Popis:` (refuses auto-match if multiple `VS:` tokens appear), `Kč -> CZK`, discloses 100 Kč bank floor in setup UI.

Non-payment balance/terms notices return `{ _tag: "IgnoredNonPayment" }` and are logged cleanly without failing.

### 4. Domain Model, Matching Rules, Split Allocation, and S4 Lock Order

- **`Expense.variableSymbol`:** Add optional `variableSymbol` (nullable text, digits 1–10 chars, partial index) to `expenses` across DB, core, API, MCP, CLI, delta repair, Web, and Mobile. Outgoing movements match normalized VS (digits-only, leading zeros stripped) against `Expense.variableSymbol` first, falling back to digits-only `supplierDocumentNumber` when `Expense.variableSymbol` is null.
- **Bank Movement aggregate (`bank_movements`, included in `EXPORT_TABLES`):**
  - Direction `"in" | "out"`; status `"unmatched" | "partially_matched" | "matched" | "ignored"`; `reviewReason` (`null | "unmatched" | "ambiguous_match" | "currency_mismatch" | "target_not_payable" | "possible_duplicate" | "manual_reopen"`).
  - Deduplication: `UNIQUE(workspace_id, bank_account_id, fingerprint)` where `fingerprint` is `sha256("provider:" + bank + ":" + providerRef)` when a bank transaction ID exists (`ID pokynu`, `Kód transakce`, `Číslo transakce ČSOB`), else `sha256("msg:" + signedMessageId + ":" + blockIndex)` or canonical tuple hash (`direction`, `amount`, `currency`, `bookedOn`, `vs`, `counterpartyAccount`, `balanceAfter`, `blockIndex`).
  - `payments.bank_movement_id` (nullable composite FK `(workspace_id, bank_movement_id) -> bank_movements(workspace_id, id) ON DELETE RESTRICT`) is the single source of truth linking allocated Payments to a Bank Movement (`allocatedAmount = sum(live payments.amount)`).
- **Auto-matching under sealed `SystemCaller` (`SystemJob.BankMailFeed`):**
  - Incoming (`"in"`) matches issued, non-credited Invoices and Proformas (Proforma with Final Invoice settles on Final Invoice per D8; Proforma payment triggers existing PTD auto-issuance & `paymentTaxDocumentAutoSend` via `POLICY["payment.write"].system = true` and `POLICY["document.send"].system = true`).
  - Outgoing (`"out"`) matches complete, non-removed Expenses.
  - Exact normalized VS + same currency + single candidate:
    - If target already has a live manual Payment (`bankMovementId === null`) with the exact same `amount` and `|paidOn - bookedOn| <= 2 days`, queue as `unmatched` with `reviewReason = "possible_duplicate"`.
    - Otherwise auto-record the full movement amount (full, partial, or overpayment, even onto an already-paid target).
  - Missing VS, zero matches, multiple VS matches (`ambiguous_match`), currency mismatch (`currency_mismatch`), or draft/credited/incomplete target (`target_not_payable`) queues the movement as `unmatched`.
- **Manual resolution & Payment-removal reopen:**
  - `allocate(movementId, allocations, expectedRevision, requestKey)` supports 1-to-1 and multi-target split allocations (`sum(amounts) <= remainingAmount`, direction matches target kind, currency matches target). Movement transitions `unmatched -> partially_matched` (if remainder > 0) or `matched` (if remainder === 0).
  - `ignore(movementId, reason, expectedRevision)` transitions an unallocated movement (`allocatedAmount === 0`, status `unmatched`) to `ignored`.
  - `ignoreRemainder(movementId, reason, expectedRevision)` closes the unallocated remainder of a `partially_matched` movement by recording `ignoredAmount = amount - allocatedAmount`, satisfying `allocatedAmount + ignoredAmount === amount` and transitioning the movement to `matched`.
  - `reopen(movementId, expectedRevision)` resets `ignoredAmount = 0` and returns `ignored` to `unmatched`, or returns a remainder-closed `matched` movement back to `partially_matched`.
  - Removing any Payment where `bankMovementId !== null` (`Payments.remove`) locks the Bank Movement first (S4 order), checks P3 `removalBlocked`, soft-deletes the Payment, settles the target, and invokes `BankMovementPayments.onPaymentRemoved` inside the same transaction to decrement `allocatedAmount` and reopen status (`matched -> partially_matched` or `unmatched`, clearing `ignoredAmount = 0` so the released amount is back in pending review).
- **Canonical S4 Lock Hierarchy (deadlock-free):**
  1. `bank_movements` (always locked FIRST in `allocate`, `ignore`, `reopen`, AND `Payments.remove` when `peek.bankMovementId !== null`)
  2. Targets (`DocumentPayments.lock` — Proforma -> requested -> Final Invoice — or `ExpensePayables.lock`), sorted deterministically by `(targetKind, id)` for split allocations
  3. `payments` row (`PaymentsRepo.lock`)
  4. `numbering_counters` (Proforma PTD issuance)
  5. `sync_watermarks` (deferred constraint trigger at `COMMIT`)
- **Bank Account archival:** Archiving a Bank Account revokes/disables its `bank_mail_feeds` row inside the same transaction.

### 5. Permissions, Alerts, Local-First Sync, and Surfaces

- **Permissions (`SCOPE_AREAS` stays at 10):**
  - Bank Mail Feed config, token read/rotation, and 14-day inbound log: `workspace.settings` (`owner`, `admin`, `workspace:write`).
  - View Bank Movements: `payment.read` (all roles including `accountant` + `System`).
  - Match / ignore / reopen Bank Movements: `payment.write` (`owner`, `admin`, `member` + `System` for auto-matching via `SystemJob.BankMailFeed`).
  - Keeping `SCOPE_AREAS` at 10 preserves existing API keys, OAuth grants, and `verify-money-access` bitmask oracles without migration.
- **Two Member Alert topics (ADR-0009/0010/0011):**
  - `bank_payment.matched` (`severity: "info"`, `targetRoles: ["owner", "admin", "member"]`, `mandatoryInApp: false`)
  - `bank_payment.unmatched` (`severity: "warning"`, `targetRoles: ["owner", "admin", "member"]` matching `POLICY["payment.write"].roles`, `mandatoryInApp: false`) covering unmatched, ambiguous, `possible_duplicate`, parse failure, and `auth_rejected` events.
  - Both topics have dedicated **PII-free** fixed strings in `renderPush` across all 6 locales (`cs`, `en`, `pl`, `sk`, `uk`, `vi`).
- **Local-first IndexedDB sync (ADR-0014):**
  - Append `"bankMovements"` to `SYNC_COLLECTIONS` (bit 4) for offline-first list + detail browsing and live SSE updates (`sync_change` triggers on `bank_movements` and `payments.bank_movement_id`).
  - Keep `allocate`, `ignore`, `ignoreRemainder`, and `reopen` online-only (`authority: "server"`) with a `PendingSync` guard in `facade.ts` covering every target Document/Expense ID in an allocation request.
  - Bank Mail Feed reads (`listFeeds`, `getFeed`, `listInboundLogs`) use `snapshot` invalidated by `sync_view_change`; `updateFeed` queues as an idempotent per-account intent (`bankMovements.updateFeed`), while `rotateFeed` remains online-only guarded against pending feed edits.
- **Full surface parity (all 6 locales):**
  - Web (`apps/web`): Per-bank-account Bank Mail Feed card in Settings → Bank accounts (enable, copy address, rotate dialog, allow-forwarded toggle + allowed senders, bank setup tips incl. Moneta 100 Kč floor, 14-day inbound log with safe Gmail `/mail/vf-` confirmation surface); new `/w/:ws/bank-movements` & `/w/:ws/bank-movements/:id` pages (filters, match candidates, split-allocation editor, ignore/reopen); Expense `variableSymbol` field.
  - Mobile (`apps/mobile`): Expo Router routes `bank-movements/index.tsx` & `[id].tsx`, Bank Accounts feed config section, Expense `variableSymbol` editor/view.
  - HTTP API, MCP (auto-generated via `httpEndpointPolicies`, omitting secret feed token/rotate from OAuth MCP), and CLI (`kvitbit bank-movements ...` + `variableSymbol` via `kvitbit expenses create`/`update --input`).

### 6. Formal Verification

- **New Tier 1 TLA+ model & replay (`formal/bank-movements/`):** `BankMovements.tla`, `.cfg`, `_wide.cfg`, mutant configs (`no-fingerprint-dedupe`, `allow-over-allocation`, `remove-skips-reopen`, `ignore-allocated-movement`, `wrong-direction-target`, `reopen-despite-p3-block`, `accept-rotated-token`), `bankMovements.replay.test.ts`, `.agents/skills/verify-bank-movements/SKILL.md`, registered in `formal/manifest.json` and `AGENTS.md`.
- **Existing verify skills updated/re-verified:** `verify-auth-policy` (default + wide for `BankMailFeed` `SystemJob` & `payment.write` `system: true`), `verify-deploy-config` (bank-mail env pair), `verify-document-lifecycle`, `verify-outbox-recurring`, `verify-local-outbox`, `verify-web-tea`, `verify-money-access`, `verify-vat-numbering-math`. Verification & digest updates land in a separate commit from product changes.

## Considered Options

- **Cloudflare Email Routing + Email Worker instead of `mail-forwarder`:** Rejected because Kvitbit already runs a hardened Alchemy-managed SMTP server on `mx.kvitbit.com`, and extending it avoids Cloudflare-specific vendor lock-in while giving self-hosters a single reusable webhook contract.
- **Bundling `mailauth` in `mail-forwarder`:** Rejected because `mailauth@8.2.1` pulls 10 runtime dependencies (`tldts`, `joi`, `nodemailer`, etc., 1.87 MB unpacked) and violates the 200 KB base64-gzipped GCE metadata budget.
- **Archiving raw bank `.eml` files in GCS:** Rejected to minimize sensitive financial PII blast radius; only parsed movement fields + dedup hash persist in Postgres, with a 14-day purged inbound log for diagnostics and forwarding verification.
- **Adding an 11th `ScopeArea` (`bankMovements`):** Rejected to avoid migrating stored `GrantedAccess` tokens and doubling the `verify-auth-policy` $4^N$ wide enumeration; `payments` and `workspace` scopes already express the exact intended boundaries.
