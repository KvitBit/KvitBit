# Invoicing Provider Import (Export-Only Architecture)

## Goal

Allow Czech and EU businesses migrating to Kvitbit to import their Contacts, Issued Documents (Invoices, Proformas), Payments, and Expenses from their existing invoicing provider using **explicit file exports only** (no third-party API credentials or OAuth tokens).

## Supported Providers & Formats

| Provider | Recommended Export | Parser |
|---|---|---|
| **Fakturoid** | Fakturoid XML (contacts, invoices, expenses) | `FakturoidXmlParser` |
| **iDoklad** | Pohoda XML (invoices, expenses) + CSV (contacts) | `PohodaXmlParser`, `ContactsCsvParser` |
| **Vyfakturuj.cz** | Pohoda XML | `PohodaXmlParser` |
| **mPohoda / Pohoda** | Pohoda XML | `PohodaXmlParser` |
| **SuperFaktura** | Pohoda XML + CSV (contacts) | `PohodaXmlParser`, `ContactsCsvParser` |
| **FakturaOnline** | Pohoda XML + CSV (contacts) | `PohodaXmlParser`, `ContactsCsvParser` |
| **Another app or file** | ISDOC (`.isdoc`), Pohoda XML, CSV, vCard (`.vcf`) | `IsdocParser`, `PohodaXmlParser`, `ContactsCsvParser`, `VcardParser` |

## Architecture (`@kvitbit/adapters/importers`)

1. **Format Sniffer (`sniffer.ts`)**: Auto-detects each uploaded file's format (`fakturoid_xml`, `pohoda_xml`, `isdoc_xml`, `contacts_csv`, `vcard`, or lossy `fakturoid_invoices_csv`) and emits a `LossyFormatWarning` if a file lacks line items.
2. **Canonical `ImportBundle` (`types.ts`)**: Normalizes all providers into `contacts`, `documents`, `expenses`, and `warnings`.
3. **Dry-Run Preview (`previewImportBundle`)**: Computes counts, matches existing Contacts by IČO, and lists skipped/flagged items without writing.
4. **Idempotent Execution (`executeImportBundle`)**: Writes in dependency order (Contacts → Documents with original number preservation → Payments → Expenses) using deterministic `RequestKey`s (`import:<provider>:<entity>:<externalId>`).

## Implementation

- Parsers & runner: `packages/adapters/src/importers/`
- Tests: `packages/adapters/test/importers/importers.test.ts` (`bun run --filter @kvitbit/adapters test:importers`)
- Approved 4-step wizard UI specs: Desktop Web, Mobile Web, and Android App (Current app → Export & upload → Preview → Import).
