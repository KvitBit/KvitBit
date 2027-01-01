# Kvitbit

An invoicing and expense management domain for Czech and EU businesses, supporting multi-currency issuing, tax compliance, recurring billing, and received expense tracking.

## Language

### Organization and access

**Workspace**:
An isolated tenant representing one legal issuing entity, owning its contacts, documents, numbering series, templates, expenses, and team members.
_Avoid_: Account, organization, company tenant

**Issuing Entity**:
The legal subject (OSVČ or company with an IČO) that issues documents and receives expenses within a Workspace, including its tax regime, bank accounts, branding, and statutory footer.
_Avoid_: Supplier profile, seller, my company

**Member**:
A user granted access to a Workspace under one of four roles: `owner`, `admin`, `member`, or `accountant` (read-only and downloads).
_Avoid_: Team user, collaborator, seat

**Tax Regime**:
The Czech VAT status of an Issuing Entity: `non_vat_payer` (neplátce DPH), `vat_payer` (plátce DPH), or `identified_person` (identifikovaná osoba).
_Avoid_: VAT mode, tax type

**VAT Treatment**:
The VAT class of a line item: standard rate, reduced rate, exempt intra-EU supply of goods, reverse charge, or outside the scope of VAT.
_Avoid_: VAT code, tax rate, VAT type

**Rate Bucket**:
The group of a document's lines sharing one VAT Treatment and rate, on which the tax base and VAT are totalled and rounded.
_Avoid_: VAT group, tax line, rate summary

### Counterparties and catalog

**Contact**:
A customer or supplier saved in a Workspace, optionally populated from the Czech ARES business register by IČO.
_Avoid_: Subject, client, vendor, counterparty

**Price List Item**:
A reusable line-item catalog entry holding a default description, unit, unit price, currency, and VAT rate.
_Avoid_: Product, SKU, catalog item

### Issued documents

**Invoice**:
A regular payment and tax document (`faktura`) issued to a Contact for delivered goods or services.
_Avoid_: Bill, regular bill, payment request

**Proforma**:
A non-tax advance payment request (`zálohová faktura`) issued before delivery or payment.
_Avoid_: Advance invoice, deposit request

**Payment Tax Document**:
A tax document (`daňový doklad k přijaté platbě`) issued by a VAT payer upon receiving payment against a Proforma.
_Avoid_: Deposit receipt, tax receipt

**Final Invoice**:
The Invoice issued after a paid Proforma that bills the full supply and deducts the advance already paid, including VAT already declared on its Payment Tax Documents.
_Avoid_: Settlement invoice, final bill, closing invoice

**Credit Note**:
A corrective tax document (`opravný daňový doklad` or `dobropis`) that partially or fully offsets an issued Invoice.
_Avoid_: Refund invoice, corrective bill

**Cancellation**:
Voiding an issued document without deleting it: a tax document is offset by a full Credit Note, and a non-tax document is marked cancelled while keeping its number.
_Avoid_: Delete, void, storno

**Numbering Series**:
A named Workspace rule defining the sequential number pattern (such as `YYYY-NNNN`) and counter per document kind.
_Avoid_: Sequence, counter rule, format mask

**Invoice Template**:
A reusable blueprint of recipient, line items, currency, and terms used either for manual document creation or scheduled recurring issuance.
_Avoid_: Blueprint, recurring rule, preset

**Recurring Schedule**:
A cadence attached to an Invoice Template that automatically creates, issues, and optionally emails documents on a defined interval.
_Avoid_: Subscription, auto-invoice, cron job

**Occurrence**:
One calendar date on which a Recurring Schedule is due to produce a document; each Occurrence produces at most one document.
_Avoid_: Run, cycle, iteration

**Document Lock**:
An explicit state on an issued document that prevents further edits; unlocked issued documents remain editable with an audit history.
_Avoid_: Finalized, frozen, closed

**Audit Entry**:
An immutable record of one change to a Workspace record, naming who or which automated job made it, when, what changed, and why.
_Avoid_: Log line, change log, history item

**Public Share Link**:
A tokenized web URL for an issued document where the recipient views details, scans the QR Platba code, and downloads the PDF while recording view events.
_Avoid_: Web invoice, guest link, preview link

**Delivery**:
One attempt to email an issued document to recipients, such as the initial send, a payment reminder, or a Payment Tax Document, with its outcome.
_Avoid_: Email job, send, notification

**Member Alert**:
A Workspace-scoped event (operational, security, or opt-in business lifecycle) shown to the Members its topic targets, in their in-app inbox and optionally delivered via email, push, Personal Webhook, or MCP Subscription ([ADR-0009](docs/adr/0009-alerting-and-notifications.md), [ADR-0016](docs/adr/0016-mcp-subscriptions-and-webhooks.md)).
_Avoid_: Notification, activity, Delivery

**Personal Webhook**:
An account-scoped HTTPS endpoint registered by a Member to receive their own signed Member Alerts across all or selected Workspaces, following personal preferences, per-Workspace overrides, quiet hours, and live membership checks ([ADR-0016](docs/adr/0016-mcp-subscriptions-and-webhooks.md)).
_Avoid_: User hook, Workspace webhook

**Webhook Delivery**:
One recorded outbound HTTP delivery attempt (initial, retried, test, or manual redeliver) for a Workspace webhook or Personal Webhook, capturing status, HTTP code, error, and timestamp without exposing signing secrets ([ADR-0016](docs/adr/0016-mcp-subscriptions-and-webhooks.md)).
_Avoid_: Delivery (reserved for customer document emails), webhook log

**MCP Subscription**:
A session-bound subscription created by an MCP client via `resources/subscribe` for `kvitbit://notifications` or a Workspace JSON/collection resource, delivering `notifications/resources/updated` over resumable Streamable HTTP SSE ([ADR-0016](docs/adr/0016-mcp-subscriptions-and-webhooks.md)).
_Avoid_: SSE channel, webhook subscription, stream listener

**System Notice**:
A banner about the deployment or the Workspace's current state, read from configuration or derived from Workspace data; it has no per-user read state.
_Avoid_: Announcement, Member Alert, toast

**Payment Reminder**:
A Delivery sent automatically after the due date of an unpaid document, following the Workspace's reminder policy.
_Avoid_: Dunning, overdue notice, nag

### Expenses and payments

**Expense**:
A received invoice or receipt (`náklad`) recorded by a Workspace, with supplier details, dates, VAT breakdown, currency, category, payment status, and file attachments.
_Avoid_: Cost, bill, purchase, received invoice

**Payment**:
A recorded settlement event (full or partial) applied to an issued document or an Expense, with amount, currency, date, and method.
_Avoid_: Transaction, settlement, transfer

**Bank Mail Feed**:
A rotatable per-Bank-Account receiving email address and authentication policy that accepts automated bank movement notifications for a Workspace, along with its short-lived log of non-payment or rejected inbound emails.
_Avoid_: Bank inbox, payment alias, bank webhook

**Bank Movement**:
One incoming or outgoing transfer parsed from a Bank Mail Feed notification, tracked independently from Payments until automatically or manually matched (in full or split) to issued documents or Expenses, or ignored.
_Avoid_: Bank transaction, bank record, statement line

**QR Platba**:
A Czech SPAYD-formatted payment QR code embedded on issued documents and public share links for instant bank transfer scanning.
_Avoid_: Payment barcode, bank QR

**EPC QR**:
The European SEPA credit transfer QR code embedded on EUR documents, the counterpart of QR Platba for euro payments.
_Avoid_: SEPA QR, GiroCode, euro QR

**Exchange Rate Fixing**:
The Czech National Bank daily rate valid on a document's tax point, stored on the document and used to state VAT in CZK.
_Avoid_: FX rate, conversion rate, kurz

### Language and locale

**Locale**:
One of the languages Kvitbit speaks: Czech (`cs`), English (`en`), Polish (`pl`), Slovak (`sk`), Ukrainian (`uk`), and Vietnamese (`vi`). It sets the UI language of a viewer and, separately, the Document Language. Every Locale is complete; none falls back to another.
_Avoid_: Language code, translation, culture

**Document Language**:
The Locale a document prints, shares, and emails in, resolved Document → Contact → Workspace default. It is independent of the issuer's and recipient's UI Locale; statutory wording stays Czech law rendered in that language.
_Avoid_: PDF language, print locale

### Tax reporting

**Tax Export**:
An EPO XML file for one Finanční správa form and tax period (DPHDP3 VAT return, DPHKH1 control statement, DPHSHV EC sales list, DPFDP7 personal income tax return), recomputed from issued documents and complete Expenses and uploaded by the user through MOJE daně "Načíst ze souboru". Kvitbit never submits it.
_Avoid_: filing, submission, podání (the user files; Kvitbit only exports)

**Tax Profile**:
Optional facts about the Workspace's taxpayer (a sole trader) that the DPFDP7 return needs beyond the books: their own name and rodné číslo, filing defaults, CZ-NACE, the spouse and dependent children, and per tax year their invalidity, each child's order and the months each fact held, §15 deductions, and advances paid. No profile means none of them apply. It holds personal and health data, so only owners and admins (`workspace.settings`) read or edit it, and its audit entries name changed fields without values.
_Avoid_: customer profile, tax settings (it describes the taxpayer, not a Contact)

### Importing

**Import Session**:
A durable import of files exported from another provider, started by one Member and open until every item is settled. It continues in the background and on any device, and only that Member can see it or act on it.
_Avoid_: Import job, import attempt (one run of the worker), migration

**Import Item**:
One contact, document, expense or payment read from the files of an Import Session. A document depends on its contact, and a payment on its document or expense.
_Avoid_: Row, record (the saved result)

**Held**:
Of an Import Item: waiting for the Member's decision, together with the items that depend on it. Nothing about it is saved until the decision.
_Avoid_: Failed, error, skipped

**Matched**:
Of an Import Item: tied to a record that already exists, by the Member or by proof from an earlier import. The record does not change.
_Avoid_: Merged, linked, deduplicated

**Already Recorded**:
Of an imported payment: the target document already has it, so it is left out.
_Avoid_: Duplicate payment
