# Shared pure domain engines and aggregate-vs-bookkeeping persistence boundaries

**Status:** Accepted on 2026-12-18 (synthesized from Wayfinder decisions #836 and #837).

## Decision

1. **Shared pure domain engines live in `@kvitbit/domain/engines`.**
   All deterministic Czech invoicing and business-calendar calculations (`calendar`, `decimal`, `fx`, `numbering`, `schedules`, `statutory`, `vat`, decoupled `transitions`, provenance-aware `overrides`, pure `BigDecimal` expense-VAT math, and Czech IČO mod-11 validation) live under `packages/domain/src/engines/` with zero Node/server dependencies and a static browser/Hermes import-graph guard. `packages/core/src/engines/*` remains a thin re-export layer so core modules and formal verification suites share the exact same verified implementations as PDF rendering, `@kvitbit/ui-port`, web, and mobile adapters.

2. **Operational bookkeeping is separated from revisioned domain aggregates.**
   User-editable aggregates (`contacts`, `address_books`, `workspaces`, `bank_accounts`) use strict optimistic compare-and-set (`revision`) and never bypass CAS via `Collection.overwrite`. Background operational bookkeeping (`contact_sync_state`, `address_book_health_states`, `workspace_contacts_backend`, `workspace_default_bank_accounts`) lives in dedicated tables with its own lifecycle so background sync/health writes never suppress or corrupt aggregate revision counters. During the ADR-0013 expand phase, repositories dual-write the legacy columns without bumping aggregate revisions so rollbacks, `EXPORT_TABLES`, and direct SQL readers stay consistent until Wave 4 contraction.

3. **Soft-deleted `memberships.removed_at` stays with explicit trigger, index, and preference guards.**
   Preserving `memberships.removed_at` keeps rule C6 `setRole(null)` idempotency and GDPR data-export completeness intact. Both workspace view-change sync triggers (`sync_record_user_profile_view_change`, `sync_record_user_preference_view_change`) and the active-owner uniqueness constraint (`memberships_one_active_owner`) filter `removed_at IS NULL`, and `removeMembership` explicitly deletes `workspace_notification_preferences` inside the same transaction (rule S7).

4. **JSONB is authoritative for embedded snapshot structures (`templates.body`, `expenses.figures`).**
   When a row stores a canonical JSONB payload that persistence hydrates exclusively on read, adapters do not maintain write-only relational mirror tables/columns (`template_lines`, `expenses` FX mirrors). Retired mirrors are dropped in a post-soak ADR-0013 contraction migration verified by table-scoped column reference scanning in `scripts/check-migration-compat.ts`.

## Consequences

- `packages/adapters/src/pdf/statutory.ts`, duplicate FX caches (`packages/adapters/src/fx/SqlCache.ts`), `Collection.overwrite`, orphaned `packages/core/src/store/numbering.ts`, `request_log` sentinel strings, `RegistryNeeded` rollback probes, and ambient Fiber persistence refs (`ExplicitPdfTemplate`, `CurrentReportArchivePage`) are permanently removed.
- Formal verification (`formal/manifest.json`) guards both `packages/domain/src/engines/*` and the thin `packages/core` re-exports under `verify-vat-numbering-math` and `verify-document-lifecycle`.
- Adapters (`@kvitbit/adapters`, `@kvitbit/ui-port`, `apps/web`, `apps/mobile`) must consume `@kvitbit/domain/engines` instead of re-implementing VAT, FX, numbering, statutory copy, IČO, or document transition math.
