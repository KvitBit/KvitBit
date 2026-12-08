# Legislation and EPO XSD watch

Kvitbit tracks upstream Czech tax law and Finanční správa EPO schema changes in [legislation-manifest.json](../../formal/legislation-manifest.json) and scans them weekly in [.github/workflows/legislation-watch.yml](../../.github/workflows/legislation-watch.yml).

## What it watches

1. **Statutory sections (`lexifina/czechia-law`).** Section-level SHA-256 hashes of the specific `§` blocks Kvitbit implements in `235/2004 Sb.` (VAT), `586/1992 Sb.` (Income Tax), and `280/2009 Sb.` (Tax Code), plus mirror freshness (alerts if the mirror has not committed in `maxStaleDays`).
2. **Finanční správa EPO XSDs (`adisspr.mfcr.cz`).** SHA-256 hashes of `dphdp3_epo2.xsd`, `dphkh1_epo2.xsd`, `dphshv_epo2.xsd`, and `dpfdp7_epo2.xsd`, plus probes for upcoming forms (`dpfdp8_epo2.xsd`).
3. **Annual government decrees.** Starting in `rolloverCheckMonth` (October), alerts when `annualConstants.latestCoveredYear` does not yet cover the upcoming tax year (`currentYear + 1`) for average-wage (23% DPFO bracket) and minimum-wage (child tax bonus) decrees.

## How tickets flow through issue-pool

- Each finding files (or updates) one deduplicated GitHub issue labeled `approval-needed`, keyed by `<!-- kvitbit-legislation-watch:<key> -->`.
- `issue-pool` routes statutory, tax, and accounting changes to `role-council` as `agent-decision` so Council validates the change directly against the primary law text and official XSD.
- On consensus, the ticket moves to `planned` and a worker implements it in an effective-dated / year-tabled manner (keeping prior tax years intact for corrective filings).

## Commands

- Offline integrity check (runs in CI): `bun scripts/legislation-watch/scan.ts --check-local`
- Live drift scan (prints JSON): `bun scripts/legislation-watch/scan.ts`
- Refresh pinned hashes after shipping a compliance PR: `bun scripts/legislation-watch/scan.ts --update`
