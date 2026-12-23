# Czech Bank Email Notification Research (Wayfinder #818)

Research checked 2026-12-18. Covers per-transaction account movement notification emails across 7 Czech banks (Fio banka, Air Bank, Česká spořitelna, ČSOB, Komerční banka, Raiffeisenbank, Moneta Money Bank), Gmail and Seznam auto-forwarding mechanics, and RFC 7208 (SPF) + RFC 6376 (DKIM) verification architecture for Kvitbit's `mail-forwarder`.

> **Evidence grading:** Live DNS records (SPF, DMARC, MX, DKIM TXT, DNSSEC DS) were queried directly via `dig` on 2026-12-18. Bank templates and header details distinguish between **real `.eml`-verified** captures (from [landsman/bank-java](https://github.com/landsman/bank-java) and [radekhulan/myinvoice](https://github.com/radekhulan/myinvoice)) and **OSS sample-reconstructed** formats (from [tomaj/bank-mails-parser](https://github.com/tomaj/bank-mails-parser), [RikudouSage/CzechBankMailParser](https://github.com/RikudouSage/CzechBankMailParser), [Joey7500/Mobile-Finance-App](https://github.com/Joey7500/Mobile-Finance-App), [Hadatko/ha-banking](https://github.com/Hadatko/ha-banking), [Dokladně](https://wiki.dokladne.cz/avizo-adresa), and [Foresi](https://foresi.app/docs/bank-pairing/)). Where a bank's live transactional DKIM selector has not been publicly observed in a raw `.eml`, that gap is stated explicitly.

---

## 1. Cross-Bank Comparison Matrix

| Bank (Code) | Sender Address(es) | DKIM `d=` / Observed Selector | DMARC / DNSSEC | Direct Arbitrary Recipient? | Format / MIME | Transaction ID? | Own Account in Body? | Major Quirk |
|---|---|---|---|---|---|---|---|---|
| **Fio banka** (`2010`) | `automat@fio.cz` (`noreply@fio.cz` for terms) | `fio.cz` / `20160512` (RSA-2048, verified) | `p=reject` / DNSSEC | Yes (*Jiný email*) | `text/plain` UTF-8 QP (4 templates: long CZ/EN, short, 1-sentence, legacy 6-line) | Long format only (`ID pokynu`) | Yes (no `/2010` suffix) | Legacy format omits date & currency; card payments carry `VS: 9133`; `Message-ID` unsigned |
| **Air Bank** (`3030`) | `info@airbank.cz` | `airbank.cz` / `ab` (RSA-1024, verified) | `p=quarantine` / DNSSEC | Yes (*Jiný kontakt*, web IB only) | `text/plain` UTF-8 8bit | Yes (`Kód transakce`, 12 digits) | Yes (`<acc>/3030`) | Outgoing `Kód transakce` ends with `U+FEFF`; `Message-ID` is `<hex@localhost.localdomain>` (unsigned); label flips `Zpráva pro příjemce` vs `Zpráva pro plátce` |
| **Česká spořitelna** (`0800`) | `ceskasporitelna@csas.cz` (legacy/regex also `automat@csas.cz`) | `csas.cz` (selectors `mail`, `selector1`/`2`, `google`, `csas`; transactional selector unpinned) | `p=reject` / DNSSEC | Single contact email in George (forwarding typical) | HTML-only (`text/html`) | No | Yes (`<acc>/0800`) | NBSP (`&nbsp;`) in amounts; 2 template variants (`Číslo účtu` vs `Z účtu`/`Na účet`); sometimes omits date in body; marketing URLs contain `=XX` sequences |
| **ČSOB** (`0300`) | `noreply@csob.cz` (Moje info); CEB Info from `@csob.cz` | `csob.cz` (`s1`, `s2`, `m1` -> `*cz.dkim.csob.cz`; historical `alpha` retired) | `p=reject` / DNSSEC | Yes (CEB & Moje info) | CEB: `text/plain` (multi-tx per email); Moje info: HTML/text, often `WINDOWS-1250` | SEPA/foreign CEB only (`Číslo transakce ČSOB`) | Yes (CEB omits `/0300`; Moje info includes `/0300`) | CEB bundles multiple transactions per email (requires balance-chain check); Moje info zero-pads VS to 13 digits and uses `WINDOWS-1250` |
| **Komerční banka** (`0100`) | KB+: `servis@kbinfo.cz`; MojeBanka: `info@kb.cz` (official list also `oznameni@kb.cz`, `noreply-nis@kb.cz`, `vypisy@kb.cz`) | KB+: `kbinfo.cz` / `scph0521` (RSA-1024, verified, SparkPost); MojeBanka: `kb.cz` (unpinned) | `p=quarantine` (both) / DNSSEC (both) | MojeBanka: Yes; **KB+: No** (main contact email only -> must auto-forward) | HTML-only (`text/html` UTF-8 QP, ~90 KB for KB+); bilingual CZ+EN in one email | No (KB+ signs `Message-ID`) | Yes (`<acc>/0100`) | KB+ sends **incoming only**, no business KB+ notifications, no counterparty name, U+00A0 in amounts, U+2007/U+FEFF/U+034F preheader; MojeBanka includes `NEPROVEDENO` / status |
| **Raiffeisenbank** (`5500`) | `info@rb.cz` | `rb.cz` (`default`, `rb`, `selector1`/`2`; transactional selector unpinned) | `p=reject` / DNSSEC | Yes (*Informuj mě*) | HTML-only (`text/html`) | No | Yes (`<acc>/5500`) | Dot thousand separator (`+1.234,56 CZK`); account & holder name glued with no separator (`123456789/5500Firma s.r.o.`); own account swaps `Na účet` / `Z účtu` / `Účet` |
| **Moneta Money Bank** (`0600`) | `infoservis@moneta.cz` (also `Evypis@moneta.cz`) | `moneta.cz` (`email`, `s1`/`s2` SendGrid, `selector1`/`2`; transactional selector unpinned) | `p=reject` / DNSSEC | Yes (*Info Servis*) | HTML (`text/html`, label/value on separate lines) | No | **Masked** (`238***891`, no `/0600`) | **100 Kč minimum floor** (smaller payments never notify); VS embedded inside free-text `Popis:`; currency written `Kč` |

---

## 2. Per-Bank Specifications

### 2.1 Fio banka (`2010`) — Highest Priority

Fio banka is the dominant Czech developer/SME bank for automated reconciliation. Although Fio also provides a free read-only API token (`ib.fio.cz`), many users configure email notifications under *Nastavení → Oznámení → Uživatelská oznámení → Pohyby → Přidat oznámení* (*Add a new account transaction notification*). One rule is configured per account (CZK and foreign-currency accounts require separate rules); *Vyberte kontaktní e-mail → Jiný email* accepts any address directly without confirmation ([fio.cz/bankovni-sluzby/oznameni](https://www.fio.cz/bankovni-sluzby/oznameni), [landsman/bank-java setup.md](https://github.com/landsman/bank-java/blob/main/.docs/setup.md#fio-banka-cz)).

#### Sender, Authentication, and Live DNS (2026-12-18)

- **Official sender:** `automat@fio.cz` (non-payment contract/terms notices come from `noreply@fio.cz` with subject `Oznámení o vyhlášení nové dokumentace`).
- **Observed DKIM (`landsman/bank-java`, real `.eml` Oct–Nov 2026):**
  - `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=fio.cz; s=20160512; h=Date:From:To:Subject;` (no `l=` body-length tag; full body and `Subject` are signed; `Message-ID` `<...@sap.private.fio.cz>` is **not** signed).
  - Live `20160512._domainkey.fio.cz` TXT (multi-string, 3 chunks): `v=DKIM1; k=rsa; h=sha256; p=MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A...` (RSA 2048-bit).
- **Live SPF (`fio.cz` & `fio.sk`):**
  - `fio.cz` TXT: `"v=spf1 include:_spf.fio.cz -all"`
  - `_spf.fio.cz` TXT: `"v=spf1 include:_ip4.fio.cz -all"`
  - `_ip4.fio.cz` TXT: `"v=spf1 ip4:92.38.6.18 ip4:92.38.6.19 ip4:92.38.6.20 ip4:92.38.6.12 ip4:92.38.6.14 -all"`
- **Live DMARC (`_dmarc.fio.cz`):** `"v=DMARC1; p=reject; sp=none; rua=mailto:dmarc@fio.cz; ruf=mailto:dmarc@fio.cz"`
- **Live DNSSEC (`fio.cz` DS):** Present (`6031 5 2 FDC919CF...`).
- **MIME:** `text/plain; charset=UTF-8`, `Content-Transfer-Encoding: quoted-printable`, CRLF line endings, single part. Trailing space (`=20`) is common on body lines.

#### Subject Patterns

Fio has **four** distinct movement notification formats (three selectable in the current IB *Informace v oznámení* dropdown, plus a legacy 6-line format still actively emitted for older accounts):

| Format | Direction | Exact Subject (CZ) | Exact Subject (EN) | Recommendation |
|---|---|---|---|---|
| **A. Long prose (recommended)** | Incoming | `Fio banka - příjem na účtu` | `Fio banka - new income on account` | **Primary target** — carries `ID pokynu`, currency, date/time, counterparty, all symbols |
| **A. Long prose (recommended)** | Outgoing | `Fio banka - výdaj na účtu` | `Fio banka - new expense on account` | **Primary target** |
| **A. Long prose (directionless variant)** | Either | `Fio banka - zmena zustatku` | *(unobserved)* | Parse direction from body (`zvýšil` vs `snížil`) |
| **B. Legacy 6-line (`prijem/vydaj na konte`)** | Incoming | `Fio banka - prijem na konte` (no diacritics; parser should also accept `příjem na kontě`) | *(CZ only)* | Parse if user has legacy setting; warn about missing `ID pokynu`, date, and currency |
| **B. Legacy 6-line** | Outgoing | `Fio banka - vydaj na konte` (also accept `výdaj na kontě` / `Výdaj z konta`) | *(CZ only)* | Same caveats as incoming legacy |
| **C. Short format** | Incoming / Outgoing | `Nový příjem na účtu` / `Nový výdaj na účtu` | *(mirrors CZ)* | Lacks `ID pokynu` — reject or flag as `UNSUPPORTED_FORMAT` with instructions to switch to long format |
| **D. One-sentence format** | Incoming / Outgoing | `Nový příjem na účtu` | *(mirrors CZ)* | Lacks counterparty and `ID pokynu` — reject as `UNSUPPORTED_FORMAT` |
| **Non-payment (must reject)** | Balance / Docs | `Fio banka - zůstatek na účtu`, `Zůstatek na účtu`, `Oznámení o vyhlášení nové dokumentace` | — | Ignore (`NOT_A_PAYMENT`) |

#### Exact Body Templates & Field Labels

**Template A1 — Czech Long Prose (Incoming Transfer, real `.eml` verified):**
```text
Dobrý den,

zůstatek účtu 1234567899 se 03.11.2026 v 10:49 zvýšil o 42 000,00 CZK.

Další parametry
Typ pohybu: Bezhotovostní příjem
Protistrana: 4242424007/5500 (wayne enterprises s.r.o.)
ID pokynu: 10000000002
Variabilní symbol: 20260042
Konstantní symbol: 0
Uživatelský symbol: Wayne Enterprises
Zpráva pro příjemce: WAYNE ENTERPRISES S R O

Aktuální zůstatek: 54 345,67 CZK

Pokud si již nepřejete dostávat tyto informace, můžete si jejich zasílání kdykoli vypnout v nastavení našich aplikací.

Fio banka
```

**Template A2 — Czech Long Prose (Outgoing Transfer & Card Payment, real `.eml` verified):**
```text
Dobrý den,

zůstatek účtu 1234567899 se 06.11.2026 v 14:08 snížil o 2 768,00 CZK.

Další parametry
Typ pohybu: Bezhotovostní platba
Protistrana: 1939000008/5500
ID pokynu: 10000000003
Zpráva pro příjemce: Ošetření psa Ace

Aktuální zůstatek: 51 577,67 CZK
```
Card payment variant (`Typ pohybu: Platba kartou`): omits `Protistrana:`, always sets `Variabilní symbol: 9133` (Fio's internal card-settlement constant, **not** a merchant invoice VS), and puts merchant/location/purchase date/original amount in both `Uživatelský symbol:` and `Zpráva pro příjemce:` (e.g., `Nákup: Letec espresso bar,  Simackova 90817,, Hlavni mesto, 170 00, CZE, dne 7.11.2026, částka  500.00 CZK`). Direct debits emit `Typ pohybu: Inkaso`.

Observed `Typ pohybu` values:
- Transfers: `Bezhotovostní příjem`, `Okamžitá příchozí platba`, `Příjem převodem uvnitř banky`, `Bezhotovostní platba`, `Odchozí platba`.
- Cards: `Platba kartou`.
- Direct debit: `Inkaso`.

**Template A3 — English Long Prose (from `myinvoice` #291; Fio can emit EN on some accounts and CZ on others):**
```text
Dear Client,

the balance of account 2901618111 has increased by CZK 1.00 on 10/25/2026 at 10:37.

Additional details
Transaction type: Credit transfers within the bank
Counterparty: 1234567890/2010 (Novák, Jan)
Instruction ID: 4711
Variable symbol: 123456
Constant symbol: 0308
Message for beneficiary: Faktura 123456

Current balance: CZK 1,234.75
```
Outgoing EN uses `has decreased by EUR 5,000.00 on 9/1/2026 at 8:05.` — note **currency-first**, **comma thousands + dot decimal**, and **US `M/D/YYYY` date order** (validate with strict month/day check).

**Template B — Legacy 6-to-8-Line Format (`Fio banka - prijem na konte` / `vydaj na konte`, real `.eml` verified):**
```text
Příjem na kontě: 1234567899
Částka: 41 000,00
VS: 20260041
Zpráva příjemci: WAYNE ENTERPRISES S R O
Aktuální zůstatek: 12 345,00
Protiúčet: 4242424007/5500
SS:
KS: 0
```
Outgoing legacy uses:
- `Výdaj na kontě: 1234560005` (no minus sign on `Částka: 5 000,00` — direction is carried purely by the label and subject).
- `US: Najem skladovych prostor` instead of `Zpráva příjemci:`.
- `Příjem na kontě:` can include a parenthesized internal/alias account number in older captures, e.g. `80155454(1903540123)`.

#### Foreign Currency & Quirks

- **Own account lacks bank code:** Always append `/2010` when matching against Kvitbit bank accounts.
- **Foreign currency (EUR, USD, GBP, CHF, PLN, etc. — Fio offers 14 currencies):**
  - Long format prints the ISO 4217 currency code directly in the opening sentence and balance line (`1 250,00 EUR`, or `EUR 5,000.00` in EN). Watch for 0-decimal currencies like `JPY` if matching `,\d{2}`.
  - **Legacy format omits currency completely** on CZK *and* foreign-currency accounts (`myinvoice` #160 had to infer currency from the mapped account's configured currency, only overriding if an explicit ISO code appears after `Částka:`).
- **Missing booking date in legacy format:** Legacy body has no date at all; fallback to the signed `Date:` header (converted to `Europe/Prague`). Long format gives `DD.MM.YYYY` (or `D. M. YYYY` with spaces) in Prague time.
- **Overnight batching:** When *Posílat online* is off, Fio holds notifications from `00:00` to `08:00` and delivers them around `08:06–08:16` (so `Date` header can be the next day compared to card purchase date).
- **Leading zeros & `KS: 0`:** Fio prints `KS: 0` / `Konstantní symbol: 0` literally when unset, and preserves leading zeros on `VS` (e.g., `08111111`); normalize VS by stripping leading zeros when matching invoices, but preserve raw digits for display/audit.
- **Anti-smuggling ordering:** In the long format, `ID pokynu:` immediately follows `Protistrana:` (or `Typ pohybu:` on card payments), and only `Uživatelský symbol:` / `Zpráva pro příjemce:` / `Aktuální zůstatek:` may follow payer-controlled fields. Enforce this state-machine order so a payer's newline-injected `Variabilní symbol:` inside a message cannot spoof fields.
- **Deduplication:** `Message-ID` is unsigned (`h=Date:From:To:Subject`). Deduplicate long-format messages by `(bank="fio", idPokynu)`. Legacy format has no transaction ID — require composite dedup or advise users to switch to the long format.

---

### 2.2 Air Bank (`3030`)

Configured only in desktop web banking (not My Air mobile): *Účty a karty → [account] → Možnosti → Info o dění na účtu → Jiný kontakt* → enable *Informace o změně zůstatku* via email with minimum threshold `0` or `1` Kč ([fakturoid.cz/podpora/parovani/air](https://www.fakturoid.cz/podpora/parovani/air), [landsman/bank-java airbank](https://github.com/landsman/bank-java/blob/main/.docs/banks/cz/airbank/README.md)). Accepts an arbitrary third-party address directly without confirmation.

#### Sender, Authentication, and Live DNS (2026-12-18)

- **Official sender:** `Air Bank<info@airbank.cz>` (relayed by `mx10.airbank.cz`, `X-Mailer: PHPMailer 5.1`).
- **Observed DKIM (`landsman/bank-java`, real `.eml` Nov 2026):**
  - `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=airbank.cz; s=ab; h=Date:To:From:Subject;` (no `l=`; whole body signed; `Message-ID` is `<hex@localhost.localdomain>` and **unsigned**).
  - Live `ab._domainkey.airbank.cz` TXT: `"v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCiZgEM..."` (RSA **1024-bit** — verifier must accept 1024-bit RSA per RFC 8301).
  - Additional corporate selectors in DNS: `selector1`/`selector2` (Microsoft 365), `key1` (`click4survey.cz`).
- **Live SPF (`airbank.cz`):** Multi-chunk TXT: `"v=spf1 ip4:185.33.156.100/28  ip4:80.188.97.69 ip4:80.188.97.68 ip4:193.165.169.163 ip4:193.165.201.45 ip4:193.165.201.44 ip4:88.103.247.170 ip4:185.33.158.0/27 ip4:90.181.164.130 ip4:90.181.164.157 include:eu.sparkpostmail.com include:spf.protection.outlook.com mx -all"`
- **Live DMARC (`_dmarc.airbank.cz`):** `"v=DMARC1; p=quarantine; sp=quarantine; rua=mailto:dmarc@airbank.cz; ruf=mailto:dmarc@airbank.cz; rf=afrf; pct=100; ri=86400; fo=0"`
- **Live DNSSEC (`airbank.cz` DS):** Present (`17242 8 2 86931AE0...`).
- **MIME:** `text/plain; charset="utf-8"`, `Content-Transfer-Encoding: 8bit`, CRLF, single part, Czech only (Air Bank IB has no English notification template).

#### Subject Patterns

- **Incoming:** `Zvýšení zůstatku na účtu <account nickname>` (footer template ID `132/22/01`).
- **Outgoing:** `Snížení zůstatku na účtu <account nickname>` (footer template ID `134/22/01`).
- **Non-payment daily balance (must reject):** `Váš dostupný zůstatek na účtu <account nickname>` (sent just after midnight, footer `333/22/01`, signed with the same `s=ab` key).

#### Exact Body Templates (Real `.eml` Verified)

**Incoming:**
```text
Dobrý den,

zůstatek na účtu Podnikatelský účet CZK číslo 1000000005/3030 se zvýšil o částku 1,00 CZK. Dostupný zůstatek k 10.11.2026 v 18:54 je 512,30 CZK.

Pro úplnost uvádíme detaily této úhrady:

Příchozí úhrada z účtu Novák, Jan číslo 9876543211/2010
Částka: 1,00 CZK
Datum zaúčtování: 10.11.2026
Variabilní symbol: 1337
Konstantní symbol: 1234
Specifický symbol: 123456789
Zpráva pro příjemce: hello gotham!
Kód transakce: 100000000003
```

**Outgoing:**
```text
Dobrý den,

zůstatek na účtu Hlavni číslo 1234567899/3030 se snížil o částku 1,00 CZK. Dostupný zůstatek k 10.11.2026 v 14:41 je 511,30 CZK.

Pro úplnost uvádíme detaily této úhrady:

Odchozí úhrada na účet číslo 9876543211/2010
Částka: 1,00 CZK
Datum zaúčtování: 10.11.2026
Variabilní symbol: 7331
Zpráva pro plátce: test email airbank
Kód transakce: 100000000002<U+FEFF>
```

#### Known Quirks

- **Trailing BOM (`U+FEFF`) on outgoing `Kód transakce:`:** Real outgoing emails append an invisible `U+FEFF` after the 12-digit transaction code before `\r\n`. Strip `U+FEFF` during normalization, otherwise `\d+$` fails.
- **Message label flips by direction:** `Zpráva pro příjemce:` on incoming, `Zpráva pro plátce:` on outgoing.
- **Optional counterparty name on outgoing:** When the beneficiary is saved in the address book, Air Bank prints `Odchozí úhrada na účet <name> číslo <acc>/<bank>`; otherwise `Odchozí úhrada na účet číslo <acc>/<bank>`.
- **Optional lines omitted completely:** `Variabilní symbol:`, `Konstantní symbol:`, `Specifický symbol:`, and the message line do not appear when empty.
- **Multi-currency accounts:** EUR/USD accounts use the same template with `EUR` / `USD` (e.g. `12,50 EUR`).
- **Direction & amount cross-check:** Require `se zvýšil` + `Příchozí úhrada` (or `se snížil` + `Odchozí úhrada`) and opening-sentence amount == `Částka:` line to match.
- **Deduplication:** Use `Kód transakce` (12 digits), never the unsigned `<hex@localhost.localdomain>` `Message-ID`.
- **1st-of-month delay:** Delivery is typically < 1 minute, except on the 1st of the month during bulk statement runs.

---

### 2.3 Česká spořitelna — George / George Business (`0800`)

Configured in desktop George (*Ozubené kolo → Informační zprávy → Příchozí platby / Odchozí platby → Aktivovat → E-mail*; not configurable from the mobile George app). **Crucial setup constraint:** George normally sends all notifications to a **single** contact email address on the client profile; to avoid losing other bank emails, users keep their personal email in George and configure an automatic forwarding rule in Gmail/Seznam ([fakturoid.cz/podpora/parovani/cs](https://www.fakturoid.cz/podpora/parovani/cs), [wiki.dokladne.cz/avizo-adresa](https://wiki.dokladne.cz/avizo-adresa)).

#### Sender, Authentication, and Live DNS (2026-12-18)

- **Official sender:** `ceskasporitelna@csas.cz` (George *Informační zprávy*, confirmed across Dokladně, Dveřník, Hadatko/ha-banking, and FinExpert). Older/alternate systems also referenced `automat@csas.cz` (`myinvoice` tests) and marketing/info subdomain `info.csas.cz`.
- **Live DKIM (`csas.cz`):** Active keys exist at `mail._domainkey.csas.cz` (RSA-1024), `selector1`/`selector2._domainkey.csas.cz` (`erstegroup.onmicrosoft.com`), `google._domainkey.csas.cz`, and `csas._domainkey.csas.cz` (note `t=y` test flag on `csas`!). *No public raw `.eml` has confirmed which selector `ceskasporitelna@csas.cz` uses — verify against DNS dynamically rather than hard-pinning.*
- **Live SPF:**
  - `csas.cz` TXT: `"v=spf1 ip4:194.50.240.33 ip4:194.50.240.161 ip4:194.50.240.41 ip4:194.50.240.248/30 include:_spf.csas.cz include:_spf.google.com include:spf.protection.outlook.com -all exp=explain._spf.csas.cz."`
  - `_spf.csas.cz` TXT: `"v=spf1 ip4:161.71.71.180 ip4:194.50.240.33 ip4:194.50.240.41 ip4:194.50.240.161 ip4:194.50.240.176/31 ip4:194.50.240.248/30 -all exp=explain._spf.csas.cz."`
  - `info.csas.cz` TXT: includes `cust-spf.exacttarget.com` + `_spf.csas.cz` + Outlook `-all`.
- **Live DMARC (`_dmarc.csas.cz`):** `"v=DMARC1; p=reject; rua=mailto:dmarc@csas.cz; ruf=mailto:dmarc@csas.cz; fo=1"`
- **Live DNSSEC (`csas.cz` DS):** Present (`31090 13 2 D779817E...`).
- **MIME:** **HTML-only** (`text/html`, UTF-8, quoted-printable).

#### Subject Patterns

- **Incoming:** `Přišla platba` (older/legacy variant: `Avízo o pohybu na účtu`).
- **Outgoing:** `Odešla platba`.
- **Non-transfer (must distinguish/reject for invoice pairing):** `Platba kartou` (or `Platba kartou u <merchant>`), `Zůstatek na účtu` (daily balance).

#### Exact Body Templates (Reconstructed from `Joey7500/Mobile-Finance-App`, `myinvoice`, `landsman/bank-java`, and official ČS forum confirmation)

**Variant 1 — Newer George `Z účtu` / `Na účet` layout (HTML flattened to lines):**
```text
Dobrý den, pane Nováku,

na účet Jan Novák 6509175329/0800 právě dorazila platba ve výši 6 500,00 Kč.
Na účtu je nově k dispozici 25 380,40 Kč (včetně kontokorentu 1 000,00 Kč).

Vaše Česká spořitelna

Informace o transakci
Datum a čas platby: 28. 11. 2026 08:03
Směr platby: příchozí
Z účtu: 5550001/9997
Název protiúčtu: Jan Novák
Na účet: 6509175329/0800
Částka v měně transakce: 6 500,00 Kč
Částka v měně účtu: 6 500,00 Kč
Variabilní symbol: 0001126
Konstantní symbol: 0
Specifický symbol: 0
Zpráva pro příjemce: nájem listopad
```

**Variant 2 — Older/Alternate `Číslo účtu` / `Číslo účtu protistrany` layout (often omits `Datum a čas platby`):**
```text
Informace o transakci
Směr platby: příchozí
Číslo účtu: 6509175329/0800
Číslo účtu protistrany: 2801836907/2010
Název protistrany: Firma Demo s.r.o.
Částka v měně transakce: 10,00 Kč
Částka v měně účtu: 10,00 Kč
Variabilní symbol: 123456789
Konstantní symbol: 0
```

**Outgoing opening sentence & card template:**
- Outgoing transfer: `z účtu <NAME> <own>/0800 (právě )?odešla platba ve výši 1 400,00 Kč.` + `Na účtu zůstává k dispozici 19 880,40 Kč (včetně kontokorentu 1 000,00 Kč).` + `Směr platby: odchozí`.
- Card payment (`Platba kartou`): `potvrzujeme platbu kartou 1111 ve výši 58,40 Kč ze dne 20. 11. 2026 u NYX*FAKEFOODsro.` — no `Informace o transakci` block, account lacks `/0800`.

#### Known Quirks

- **Unsigned amount — direction from text only:** `Částka v měně účtu:` has **no `+`/`-` sign** (`1 234,50 Kč` even for outgoing). Direction must come from `Směr platby: příchozí|odchozí` cross-checked with `přišla`/`dorazila` vs `odešla`.
- **Two account-label schemas:** Must support both (`Číslo účtu` + `Číslo účtu protistrany`) **and** (`Z účtu` + `Na účet`, where own vs counterparty swaps based on `Směr platby`), plus fallback to the opening sentence (`myinvoice` #110, #147).
- **Counterparty name variations:** Appears as `Název protiúčtu:` or `Název protistrany:` on incoming; often absent on outgoing or business templates.
- **NBSP (`&nbsp;` / `U+00A0`) and `Kč`:** Amounts use `&nbsp;` for thousands (`1&nbsp;400,00 Kč`) and `Kč` rather than `CZK`.
- **Optional date:** Some George templates omit `Datum a čas platby:` (`myinvoice` #147); fallback to email `Date` header. When present, date uses spaces (`20. 11. 2026 10:12`).
- **Footer marketing URL QP trap (`myinvoice` #158):** ČS footers contain tracking query params like `?web-api-key=142c39...&source-id=aauesx...` where `=aa` looks like a quoted-printable byte if a parser runs QP-decode a second time on already-decoded UTF-8. Decode transfer-encoding strictly once per MIME `Content-Transfer-Encoding`.
- **No transaction ID:** Deduplicate on a DKIM-signed `Message-ID` (or canonical hash of signed headers + body if `Message-ID` is unsigned).

---

### 2.4 ČSOB (`0300`)

ČSOB operates **two completely different** notification engines that both send from `@csob.cz`:
1. **ČSOB CEB (*CEB Info* — corporate/business banking):** Plain-text `Label: value`, can bundle **multiple transactions in a single email** (`tomaj/bank-mails-parser` has 43 Czech fixtures).
2. **ČSOB Moje info (*Moje info - Avízo* — retail/SME internet banking):** HTML/text table layout where each label is on its own line above its value (`myinvoice` production parser).

#### Sender, Authentication, and Live DNS (2026-12-18)

- **Official senders:** `ČSOB <noreply@csob.cz>` (Moje info Avízo); CEB Info also sends from `@csob.cz`. Marketing/informational subdomain `info.csob.cz` uses Mailkit/SmartEmailing (not transactional movement mail).
- **Live DKIM (`csob.cz`):** Active CNAME-delegated keys at:
  - `s1._domainkey.csob.cz` → `s1cz.dkim.csob.cz` (RSA-1024)
  - `s2._domainkey.csob.cz` → `s2cz.dkim.csob.cz` (RSA-1024)
  - `m1._domainkey.csob.cz` → `m1cz.dkim.csob.cz` (RSA-1024)
  - `key1`/`key2._domainkey.csob.cz` → Salesforce (`custdkim.salesforce.com`, RSA-2048).
  - Historical 2020 CEB `.eml` (`remp2020/crm-payments-module`) was signed `d=csob.cz; s=alpha` (including `Message-ID`), now rotated.
- **Live SPF (`csob.cz`):**
  - `csob.cz` TXT: `"v=spf1 include:spf.csob.cz -all"`
  - `spf.csob.cz` TXT: `"v=spf1 ip4:193.245.32.64/27 ip4:193.245.32.128/27 ip4:193.245.36.0/27"` (note: included record has no `-all`; parent has `-all`).
- **Live DMARC (`_dmarc.csob.cz`):** `"v=DMARC1; p=reject; pct=100; fo=0; ri=3600; rua=mailto:93445853@inbox.ondmarc.com; ruf=mailto:93445853@inbox.ondmarc.com;"`
- **Live DNSSEC (`csob.cz` DS):** Present (`26439 13 2 BB3A7318...`).

#### Subject Patterns

- **ČSOB CEB:** `CEB Info: Zaúčtování platby`
- **ČSOB Moje info:** `Moje info - Avízo` (diacritic-folded: `Moje info - Avizo`)

#### Exact Body Templates

**Template 1 — ČSOB CEB (Domestic, Multi-Transaction, SEPA, Foreign, Card — from `tomaj/bank-mails-parser`):**
```text
Vážený kliente,

toto je automaticky generovaný e-mail ze služby ČSOB CEB, neodpovídejte na něj.

Dne 18.8.2022 byla na účtu 123456789 zaúčtována transakce typu: Příchozí úhrada okamžitá.

Název smlouvy: CRM International a.s.
Číslo smlouvy: 87654321
Majitel smlouvy: Shmelina a.s.
Účet: 123456789, CZK, CRM INTERNATION
Částka: +414,00 CZK
Účet protistrany: 1122334455/9999
Název protistrany: Capi Hnizdo a.s.
Variabilní symbol: 23456789
Konstantní symbol: 3456
Specifický symbol: 4545454545
Zpráva příjemci: VS23456789

Zůstatek na účtu po zaúčtování transakce: +1 234 567,89 CZK.

S přáním krásného dne
Vaše ČSOB
```

CEB opening-line variants:
- Domestic: `Dne DD.M.YYYY[ HH:MM] byla na účtu <acc> zaúčtován[aá] transakce typu: (Došlá platba|Došlá úhrada|Příchozí úhrada|Příchozí úhrada okamžitá|Odchozí úhrada...).`
- Card: `Dne DD.M.YYYY byla na účtu <acc> zaúčtována transakce platební kartou.` (with `Z účtu: /`).
- SEPA: `Dne DD.M.YYYY byl na účtu <acc> zaúčtovaný SEPA převod.` — adds `Zaslaná částka platby: 150,00 EUR`, `Kurz: 23,878`, `Částka: +3 581,70 CZK`, `Účet protistrany: NL56 ABNA 1234 5678 90`, `Adresa protistrany:`, `Číslo transakce ČSOB: 9876543210`, `Reference plátce:`, `Identifikace:`, `Účel platby:`.
- Foreign SWIFT: `Dne DD.M.YYYY byla na účtu <acc> zaúčtována zahraniční transakce.` — uses `Účet protistrany/IBAN:`, `BIC: CEKOCZPP`, `BIC/SWIFT:`, `Kód poplatku: SHA`, `Číslo transakce ČSOB:`, `Reference plátce:`, `Účel platby:`.

**Template 2 — ČSOB Moje info - Avízo (from `myinvoice`):**
```text
Dobrý den,
dne 31.5.2026 byla na účtu 123456789 zaúčtována transakce typu: Odchozí úhrada okamžitá.

Parametry platby
Účet
123456789/0300
Účet protistrany
35-4544230267/0100
Název protistrany
PLÁTCE DEMO
Datum účtování
31.5.2026
Částka
-10 000,00 CZK
Variabilní symbol
0009002567593
Konstantní symbol
1120
Zůstatek na účtu po zaúčtování transakce: +0,00 CZK.

Přejeme příjemný den.
Vaše ČSOB
```

#### Known Quirks

- **Multi-transaction CEB emails + injection attack vector (`tomaj/bank-mails-parser`):** A single CEB email can repeat `Dne ... byla na účtu ...` multiple times. Because `Název protistrany`, `Adresa protistrany`, `Zpráva příjemci`, `Účel platby`, `Identifikace`, and `Reference plátce` are payer-controlled free text, an attacker can craft a payment message containing a fake `Dne ...` block! **Defense (proven in `tomaj` and `bank-java`):**
  - Blank out free-text fields before splitting blocks;
  - When multiple blocks appear, **require** `Zůstatek na účtu po zaúčtování transakce:` on every block and verify `balance[i-1] + amount[i] === balance[i]`. Refuse multi-block emails that lack balances.
- **`WINDOWS-1250` charset (`myinvoice` #58):** Moje info notices frequently arrive encoded in `WINDOWS-1250` (especially when forwarded). Never decode blindly as UTF-8 with replacement characters (which turns `Částka` into `stka` and `Avízo` into `Avzo`); respect MIME `charset=` and fall back to `windows-1250` / `iso-8859-2` decoding.
- **13-digit zero-padded Variable Symbols:** Moje info can emit `0009002567593` (13 digits with 3 leading zeros for a 10-digit VS). Strip leading zeros when normalizing to Czech max-10-digit VS; reject >10 non-zero digits.
- **Signed amounts (`+` / `-`):** Both CEB and Moje info explicitly prefix `Částka` with `+` or `-`; cross-check against `Příchozí`/`Došlá` vs `Odchozí`.
- **Line-break / whitespace quirks:** `tomaj/bank-mails-parser` explicitly guards against `U+00A0`, `U+2009` (thin space), `U+202F` (narrow NBSP), and lone CR / `U+2028` / `U+2029` inside payer messages.

---

### 2.5 Komerční banka — KB+ & MojeBanka (`0100`)

Komerční banka has **two active banking platforms** with **different sender domains, subjects, layouts, and capabilities** ([kb.cz/cs/podpora/bezpecnost/.../seznam-emailovych-adres](https://www.kb.cz/cs/podpora/bezpecnost/desatero-bezpecnosti/aktivni-odkazy-v-kb/seznam-emailovych-adres), [wiki.dokladne.cz/avizo-adresa](https://wiki.dokladne.cz/avizo-adresa), [foresi.app/docs/bank-pairing](https://foresi.app/docs/bank-pairing/), [landsman/bank-java kb](https://github.com/landsman/bank-java/blob/main/.docs/banks/cz/kb/README.md)):

1. **KB+ (new digital banking, `plus.kb.cz`):** Sends from **`servis@kbinfo.cz`** via SparkPost. **Incoming payments only**, **personal accounts only** (KB+ business accounts do not emit payment emails as of late 2026), and **only to the user's primary contact email** (requires Gmail/Seznam auto-forwarding). Note also KB's December 2026 rollout notice (*Vylepšujeme oznámení v KB+*) that reset existing KB+ email notification toggles, requiring users to re-enable them.
2. **MojeBanka / MojeBanka Business (legacy corporate/SME platform):** Sends from **`info@kb.cz`** (KB's official sender list also names `oznameni@kb.cz`, `noreply-nis@kb.cz`, `vypisy@kb.cz`). Supports **arbitrary third-party recipient addresses** (*Adresář příjemců oznámení*), both incoming and outgoing, and **failed/pending payment statuses**.

Both platforms send **bilingual Czech + English in a single email** ([kb.cz/cs/podpora/ucty-a-platby/jak-vyuzit-notifikace-o-platbach](https://www.kb.cz/cs/podpora/ucty-a-platby/jak-vyuzit-notifikace-o-platbach): *"E-mailovou notifikaci dostanete vždy v češtině i angličtině"*).

#### Sender, Authentication, and Live DNS (2026-12-18)

- **KB+ (`kbinfo.cz`):**
  - `From: =?utf-8?B?S29tZXLEjW7DrSBiYW5rYSA=?= <servis@kbinfo.cz>`, `Reply-To: <kbplus@kb.cz>`, `Message-ID: <...@...mta3vrest.sd.prd.sparkpost>`.
  - **Observed DKIM (`landsman/bank-java`, real `.eml` Nov 2026):** `DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; d=kbinfo.cz; s=scph0521; i=@kbinfo.cz; h=Content-Type:To:Message-ID:Date:Subject:From:From:To:Cc:Subject:Feedback-Id;` (no `l=`; signs `Subject`, `Message-ID`, oversigns `From`/`To`/`Subject`; does **not** sign `Content-Transfer-Encoding`).
  - Live `scph0521._domainkey.kbinfo.cz` TXT (multi-string, 3 chunks): `v=DKIM1; k=rsa; h=sha256; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDFeowRz...` (RSA **1024-bit**).
  - Live SPF (`kbinfo.cz`, multi-chunk TXT): `"v=spf1 ip4:195.47.102.32 ip4:195.47.102.250 ip4:194.228.113.32 ip4:194.228.113.250 ip4:46.234.117.100/27 ip4:91.239.201.7 ip4:109.123.222.159 ip4:54.240.50.109 include:mailgun.org include:sas.mail.e.sparkpost.com include:smtpx.accelerate.cz include:_spf.elasticemail.com -all"`
  - Live DMARC (`_dmarc.kbinfo.cz`): `"v=DMARC1; p=quarantine; sp=quarantine; rua=mailto:dmarc_rua@kbinfo.cz"`
  - Live DNSSEC (`kbinfo.cz` DS): Present (`50763 13 2 F844C8F9...`).
- **MojeBanka (`kb.cz`):**
  - `From: info@kb.cz` (also allowlist `oznameni@kb.cz`, `noreply-nis@kb.cz` if observed).
  - Live SPF (`kb.cz`): `"v=spf1 mx ip4:194.228.113.0/24 ip4:195.47.102.0/24 -all"`
  - Live DMARC (`_dmarc.kb.cz`): `"v=DMARC1; p=quarantine; rua=mailto:dmarc_rua@kb.cz"`
  - Live DNSSEC (`kb.cz` DS): Present (`30367 13 2 0FD67B31...`).
  - DKIM selector for `kb.cz`: not matched among common guesses (`default`, `s1`, `selector1`, etc.) and no public raw MojeBanka `.eml` captured; verify dynamically via `s=` in `DKIM-Signature`.

#### Subject Patterns

- **KB+ Incoming:** `Servisní zpráva: Přijali jsme platbu na Váš účet`
- **KB+ Non-payment (must reject):** `Servisní zpráva: Informace o pojištění vkladů` (and any other `Servisní zpráva:` not matching payment receipt).
- **MojeBanka / MojeBanka Business:** `Oznámení o platbách` (both incoming and outgoing).

#### Exact Body Templates

**Template 1 — KB+ (`servis@kbinfo.cz`, HTML-only ~90 KB UTF-8 QP, real `.eml` verified):**
Flattened to one line per table cell (empty cells omitted):
```text
For English scroll down
Přijali jsme platbu 1 700,00 Kč na Váš účet
Splatnost: 07. 11. 2026
Z účtu
9876543211/2010
Na účet
1234567899/0100
Zpráva pro příjemce
Variabilní symbol
Konstantní symbol
Specifický symbol
Chcete s něčím poradit?
...
We have received the payment 1,700.00 CZK to your account
Due date: 11-07-2026
From account
9876543211/2010
To account
1234567899/0100
Message for beneficiary
Variable symbol
Constant symbol
Specific symbol
We are here to help
```
Raw HTML details from real `.eml`:
- Amount in heading uses UTF-8 NBSP (`1=C2=A0700,00 K=C4=8D na&nbsp;V=C3=A1=C5=A1 =C3=BA=C4=8Det`).
- Hidden preheader contains `Podívejte se na podrobnosti o přijaté platbě.` followed by dozens of `&#8199;&#65279;&#847;` (`U+2007` Figure Space, `U+FEFF` BOM, `U+034F` Combining Grapheme Joiner).
- `Z účtu` value cell begins with `<br>9876543211/2010` (no counterparty name in personal KB+ notices).
- Empty fields still render their label `<tr>` followed by an empty `<font></font>` value `<tr>`.

**Template 2 — MojeBanka / MojeBanka Business (`info@kb.cz`, HTML `<td><span>` pairs — from `RikudouSage/CzechBankMailParser`, `Foresi`, and KB MojeBanka docs):**
- Section headings: `Příchozí platba` / `Incoming payment` or `Odchozí platba` / `Outgoing payment`.
- Bilingual `<td><span>` label → adjacent cell value pairs:
  - `Číslo vašeho účtu` / `Your account number`: `115-1433667668/0100`
  - `Protiúčet` / `Counter-account` (number and name)
  - `Částka a měna` / `Amount and currency`: `1 234,56 CZK` (comma decimal, space thousands)
  - `Splatnost` / `Due date`
  - `Stav platby` / `Status`: **must check `Zaúčtováno` / `Booked`** — MojeBanka also sends notifications for `NEPROVEDENO` / rejected / pending-authorization payments!
  - `Variabilní symbol` / `Variable symbol`
  - `Konstantní symbol` / `Constant symbol`
  - `Specifický symbol` / `Specific symbol`
  - `Zpráva pro příjemce` / `Message for beneficiary`

#### Known Quirks

- **KB+ size (~90 KB HTML):** Inline CSS for light/dark mode pushes a single KB+ email to ~90 KB. Do not set raw-email verification caps below 256 KiB (Kvitbit's `mail-forwarder` already caps SMTP DATA at 10 MiB, and parser-side auth caps should allow >= 256 KiB).
- **Cross-validate CZ and EN blocks:** Both KB+ and MojeBanka repeat every field in Czech (`1 700,00 Kč`, `07. 11. 2026`) and English (`1,700.00 CZK`, `11-07-2026` MM-DD-YYYY). Require both blocks to agree — any mismatch fails visibly instead of silently misparsing a template update.
- **No balance & no transaction ID in KB+:** Deduplicate KB+ using the DKIM-signed `Message-ID`.
- **Mandatory auto-forwarding on KB+:** Verified live (`landsman/bank-java`, Nov 2026) that a Gmail filter auto-forwarding `servis@kbinfo.cz` preserves `d=kbinfo.cz` DKIM intact (only prepends headers above the signed set). Manual user forwarding breaks DKIM and changes `From`.
- **MojeBanka status gating:** Never record a MojeBanka notification as paid unless status is booked (`Zaúčtováno`).

---

### 2.6 Raiffeisenbank (`5500`)

Configured in desktop web banking (*Nastavení → Upozornění Informuj mě → Nové upozornění → Pohyb na účtu*; choose *Příchozí* or *Všechny*, *Částka od: 0*, *Způsob odeslání: E-mail*, optionally check *Včetně zůstatku*; authorize with RB klíč). Free via email (SMS is paid) and accepts an arbitrary recipient address directly ([fakturoid.cz/podpora/parovani/rb](https://www.fakturoid.cz/podpora/parovani/rb), [fakturago.cz](https://fakturago.cz), [myinvoice](https://github.com/radekhulan/myinvoice/blob/master/api/src/Service/Bank/EmailNotice/Parser/RaiffeisenbankEmailNoticeParser.php)).

#### Sender, Authentication, and Live DNS (2026-12-18)

- **Official sender:** `Raiffeisenbank <info@rb.cz>`.
- **Live DKIM (`rb.cz`):** Active keys at `default._domainkey.rb.cz` (RSA-1024), `rb._domainkey.rb.cz` (RSA-1024), and `selector1`/`selector2._domainkey.rb.cz` (`rbinternational.onmicrosoft.com`, RSA-1024 / RSA-2048). *Transactional selector for `info@rb.cz` has not been publicly archived in a raw `.eml`; resolve dynamically.*
- **Live SPF (`rb.cz`, multi-chunk TXT):** `"v=spf1 ip4:82.99.163.210 ip4:62.168.7.100 ip4:82.99.162.232 ip4:62.168.6.253 ip4:62.168.7.111 ip4:82.99.163.197 ip4:62.168.7.193 ip4:62.168.7.109 ip4:82.99.163.207 ip4:82.99.163.206 ip4:62.168.7.20 ip4:62.168.6.149 ip4:82.99.163.199 ip4:3.66.248.99 ip4:3.121.187.196 ip4:18.185.207.145 ip4:3.74.55.255 ip4:3.127.181.81 ip4:35.158.173.137 ip4:185.250.73.19 ip4:185.250.72.23 include:spf.protection.outlook.com -all"`
- **Live DMARC (`_dmarc.rb.cz`):** CNAME to `dmarc.rb.cz.eu-lok2jnsf.e1.dmarcmanager.app.` → `"v=DMARC1; p=reject; rua=mailto:lok2jnsf@ag.eu.dmarcadvisor.com; ruf=mailto:lok2jnsf@fr.eu.dmarcadvisor.com"`
- **Live DNSSEC (`rb.cz` DS):** Present (`2371 13 2 F4FBF170...`).
- **MIME:** **HTML-only** (`text/html`, UTF-8), rendered as table rows where labels have **no trailing colon** and values sit in the next row/cell.

#### Subject Patterns

- **Incoming, Outgoing, and Card payments:** `Pohyb na účtě` (note Czech locative `účtě`, not `účtu`; match diacritic-folded `pohyb na ucte` too).

#### Exact Body Templates (Reconstructed from `myinvoice` production parser & `landsman/bank-java`)

**Incoming Transfer (HTML flattened to lines):**
```text
Vážená klientko, vážený kliente,
na účtě byla provedena následující příchozí platba:
Datum a čas
01. 06. 2026 10:15
Na účet
123456789/5500Firma Test s.r.o.
Částka v měně účtu
+1.234,56 CZK
Z účtu
987654321/5500Plátce Demo s.r.o.
Variabilní symbol
2606001
Konstantní symbol
308
Zpráva pro příjemce
Faktura 2606001
Disponibilní zůstatek po pohybu
+99.999,99 CZK
```

**Outgoing Transfer:**
- Opening line: `na účtě byla provedena následující odchozí platba:`
- Own account moves to `Z účtu`, counterparty moves to `Na účet`, adds `Typ pohybu` (`Odchozí úhrada`), and `Částka v měně účtu` is negative (`-1.234,56 CZK`).

**Outgoing Card Payment (including FX):**
```text
Vážená klientko, vážený kliente,
na účtě byla provedena následující odchozí karetní transakce:
Datum a čas
19. 08. 2026 04:41
Účet
1000000005/5500Firma Test s.r.o.
Debetní karta
123456XXXXXX7890
Částka v měně účtu
-1.234,56 CZK
Původní částka a měna
-49,99 EUR
Kurz
24,70
Kategorie pohybu
Platba kartou
Typ pohybu
Platba kartou
Konstantní symbol
1178
Detaily
DEMO SOFTWARE; PRAHA; CZE
Disponibilní zůstatek po pohybu
+98.765,43 CZK
```

#### Known Quirks

- **Dot as thousands separator (`+1.234,56 CZK`):** Unique among the 7 Czech banks! Never strip commas or treat `.` as decimal when a trailing `,dd` exists — use last-separator detection (`.` before `,` = European thousands dot).
- **Glued account number and holder name:** In the HTML (`<td>123456789/5500<span>Firma Test s.r.o.</span></td>`), stripping tags glues the account and name with zero whitespace (`123456789/5500Firma Test s.r.o.`). Extract `^([0-9-]+/[0-9]{4})\s*(.*)$`.
- **Role swapping by direction:** Incoming puts own account under `Na účet` and counterparty under `Z účtu`; outgoing reverses them; card payments use `Účet` (and omit `Z účtu`/`Na účet` and `Variabilní symbol`).
- **Dual-currency FX fields on cards/foreign payments:** Always distinguish `Částka v měně účtu` (account currency) from `Původní částka a měna` + `Kurz`.
- **No transaction ID:** Deduplicate on signed `Message-ID` (or signed body hash + timestamp + balance).

---

### 2.7 Moneta Money Bank (`0600`)

Configured in Internet Banka (*Nastavení → Upozornění - Info Servis → Přidat upozornění → Účty → Příchozí / Odchozí platba → E-mail*). Accepts an arbitrary third-party address directly ([fakturoid.cz/podpora/parovani/moneta](https://www.fakturoid.cz/podpora/parovani/moneta), [myinvoice](https://github.com/radekhulan/myinvoice/blob/master/api/src/Service/Bank/EmailNotice/Parser/MonetaBankEmailNoticeParser.php)).

#### Sender, Authentication, and Live DNS (2026-12-18)

- **Official senders:** `infoservis@moneta.cz` (also `Evypis@moneta.cz` observed in `myinvoice`).
- **Live DKIM (`moneta.cz`):** Active keys at:
  - `email._domainkey.moneta.cz` (RSA-1024)
  - `s1._domainkey.moneta.cz` → `s1.domainkey.u2582088.wl089.sendgrid.net` (RSA-2048, `t=s` strict alignment)
  - `s2._domainkey.moneta.cz` → `s2.domainkey.u2582088.wl089.sendgrid.net` (RSA-1024, `t=s`)
  - `selector1`/`selector2._domainkey.moneta.cz` (`monetacz.onmicrosoft.com`).
  - *Exact selector used by `infoservis@moneta.cz` has not been publicly archived in a raw `.eml`; resolve dynamically.*
- **Live SPF (`moneta.cz`, multi-chunk TXT):** `"v=spf1 ip4:217.66.162.21 ip4:217.66.162.22 ip4:194.228.23.145 ip4:194.228.23.146 ip4:185.211.123.108 ip4:167.89.102.148 ip4:95.80.219.91 ip4:137.116.229.185 ip4:84.244.76.87 ip4:80.250.3.18 ip4:31.7.247.78 include:spfhost.messageprovider.com ip4:185.4.4.17 ip4:185.4.4.74 include:spf.protection.outlook.com include:moneta.spf.smartemailing.cz include:spf.chub.tatrabilling.sk include:amazonses.com include:email-messaging.com include:_spf.salesforce.com -all"` (note: 7 `include:` directives — verify total lookup count stays within RFC 7208's 10-lookup limit during recursive expansion!).
- **Live DMARC (`_dmarc.moneta.cz`):** `"v=DMARC1; p=reject; rua=mailto:dmarc@moneta.cz; ruf=mailto:dmarc@moneta.cz; fo=1"`
- **Live DNSSEC (`moneta.cz` DS):** Present (`2371 13 2 3F56EEA9...`).
- **MIME:** HTML (`text/html`, UTF-8), flattened to `Label:\nValue` pairs.

#### Subject Patterns

- **Incoming:** `Přišly peníze` (diacritic-folded: `Prisly penize`).
- **Outgoing:** `Odešly peníze` (diacritic-folded: `Odesly penize`).

#### Exact Body Templates (Reconstructed from `myinvoice` production parser & `landsman/bank-java`)

**Incoming:**
```text
Dobrý den,
zasíláme Vám nové upozornění. Na tento e-mail prosím neodpovídejte, jedná se o automaticky generovaný e-mail.
Přišly peníze

Účet:
238***891

Datum:
01.07.2026

Částka:
35 000,00 Kč

Popis:
OKAMŽITÁ ÚHRADA, DOM-AVIZO:202600009 FIRMA DEMO S.R.O., VS: 202600009

Od:
264555317/0300

Disponibilní zůstatek:
64 831,42 Kč

Účetní zůstatek:
64 831,42 Kč
```

**Outgoing:** Uses heading/subject `Odešly peníze`, positive `Částka:` (no minus sign — direction comes from `Odešly peníze`), and `Od:` (or counterparty account line).

#### Known Quirks

- **100 Kč hard minimum floor:** Moneta Info Servis **does not send email notifications for payments under 100 Kč** ([fapi.cz](https://fapi.cz), [fakturoid.cz/podpora/parovani/moneta](https://www.fakturoid.cz/podpora/parovani/moneta), [landsman/bank-java](https://github.com/landsman/bank-java/blob/main/.docs/banks/cz/moneta/README.md)). Users with sub-100 Kč invoices must use Moneta's free token API or statement import instead.
- **Masked own account number:** `Účet:` masks the middle digits (`238***891`) and omits `/0600`. Kvitbit must route ownership primarily via the per-account/per-workspace inbound recipient address and validate the visible prefix/suffix mask (`238` + `891`) against the registered Moneta account.
- **VS is embedded inside free-text `Popis:`:** There is no dedicated `Variabilní symbol:` field — `VS: 202600009` appears inside `Popis:`, which also contains payer text. If `Popis:` contains more than one `VS:` match, refuse auto-matching (possible spoofing); always require exact amount match as well.
- **No transaction ID & no time-of-day:** Only `DD.MM.YYYY` date is present; deduplicate on signed `Message-ID` when available.
- **Currency written as `Kč`:** Normalize `Kč` / `Kc` → `CZK`.

---

## 3. Auto-Forwarding Confirmation Emails & Authentication Mechanics

Because **Komerční banka (KB+)** and **Česká spořitelna (George)** restrict notifications to the user's primary contact email, Kvitbit users will routinely auto-forward bank emails from **Gmail** or **Seznam.cz** to their unique Kvitbit inbound address.

### 3.1 Gmail (`forwarding-noreply@google.com`)

When a user adds a Kvitbit inbound address under *Gmail Settings → Forwarding and POP/IMAP → Add a forwarding address*, Google sends a verification email to the Kvitbit inbound address before any mail can be forwarded ([support.google.com/mail/answer/10957](https://support.google.com/mail/answer/10957), [answer/9414102](https://support.google.com/mail/answer/9414102)).

- **Sender & Envelope:**
  - `From: Gmail Team <forwarding-noreply@google.com>` (localized display name in CZ, e.g. `Tým Gmail <forwarding-noreply@google.com>`).
  - `MAIL FROM` / `Return-Path`: `forwarding-noreply@google.com` (or a Google bounce subdomain under `*.bounces.google.com`).
- **Authentication (Live DNS 2026-12-18):**
  - **DKIM:** `d=google.com` (active 2026 selector verified live: `20260707._domainkey.google.com`, RSA-2048; historical `20120113`, `20161025`, `20210112`, `20221208`, `20230601` are revoked `p=`). Signs `mime-version:date:message-id:subject:from:to:content-type`. **Note:** `google.com` is **not** DNSSEC-signed (`DS: NONE`), so DKIM verification must not require DNSSEC on `google.com`.
  - **SPF:** `google.com` TXT `"v=spf1 include:_spf.google.com ~all"`; `_spf.google.com` authorizes `74.125.0.0/16`, `192.178.47.0/24`, `192.179.92.22`, `209.85.128.0/17`, and Google IPv6 blocks.
  - **DMARC:** `_dmarc.google.com` → `"v=DMARC1; p=reject; rua=mailto:mailauth-reports@google.com"`.
- **Subject Patterns (3 observed variants):**
  - Classic EN (with 9-digit code): `(#715115876) Gmail Forwarding Confirmation - Receive Mail from user@gmail.com` (also `Receive Emails from ...` or Google Workspace org name, e.g. `Virginia Tech Forwarding Confirmation`).
  - **2025+ EN code-less variant** (observed Jan & Aug 2025): `(Gmail Forwarding Confirmation - Receive Mail from user@gmail.com` (missing `(#code)` and sometimes even unclosed leading parenthesis; **only the confirmation URL is in the body**).
  - Classic CZ: `(#37767894) Potvrzení o přeposílání ve službě Gmail - Příjem e-mailu od odesílatele user@gmail.com` (also seen as `Potvrzení přeposílání Gmailu`).
- **Body Extraction (EN & CZ):**
  - **Confirmation code (optional in 2025+):** `Confirmation code: <7–9 digits>` / `Potvrzovací kód: <7–9 digits>` (also in subject `(#\d+)`).
  - **Approve URL:** `https://mail-settings.google.com/mail/vf-<token>` (older messages also used `https://mail.google.com/mail/vf-...` or `https://isolated.mail.google.com/mail/vf-...`).
  - **Cancel URL (do NOT auto-click or confuse with approve URL):** `https://mail-settings.google.com/mail/uf-<token>` — distinguished strictly by `/mail/vf-` (verify) vs `/mail/uf-` (unverify/cancel).
- **Recommended Kvitbit UX:** When `mail-forwarder` / server receives a **DKIM-verified (`d=google.com`)** email from `forwarding-noreply@google.com` addressed to a workspace's bank-inbox alias, do **not** silently discard it as "unknown bank" and do **not** auto-click the link blindly (which would allow an attacker to forward arbitrary mail into a workspace). Instead, surface the extracted `requesterEmail`, `confirmationCode` (if present), and `verifyUrl` (`/mail/vf-...`) in the workspace's bank-pairing setup UI so the authenticated user clicks/copies it themselves.

### 3.2 Seznam.cz / Email.cz / Post.cz

- **Confirmation email:** **None.** Per official Seznam help ([o-seznam.cz/napoveda/email/moznosti-nastaveni/pravidla-pro-zpracovani-zprav/presmerovani-zprav](https://o-seznam.cz/napoveda/email/moznosti-nastaveni/pravidla-pro-zpracovani-zprav/presmerovani-zprav/)), automatic forwarding is configured via *Nastavení → Pravidla → Vytvořit nové pravidlo → Proveď tuto akci: Pošli kopii* (keeps copy) or *Přesměruj a smaž* (deletes copy). Seznam activates the rule immediately upon clicking *Uložit* and sends **no** verification email to the target address. (Seznam only sends verification emails for "send-as" external sender aliases, not inbound forwarding rules.)
- **Live DNS (2026-12-18):**
  - `seznam.cz`, `email.cz`, `post.cz` SPF: `"v=spf1 mx ip4:77.75.78.0/23 ip4:77.75.76.0/23 ip6:2a02:598::/32 ?all"` (note `?all` neutral!).
  - `seznam.cz` DMARC: `"v=DMARC1; p=none; sp=reject; rua=mailto:abuse@seznam.cz"`.
  - `seznam.cz` DKIM: `szn1._domainkey.seznam.cz` and `szn2._domainkey.seznam.cz` (RSA-2048, multi-chunk TXT); `seznam.cz` is DNSSEC-signed (`38221 13 2 F6532647...`).
  - Seznam Email Profi custom domains without DNS delegation sign with `d=emailprofi.seznam.cz; s=beta`. Internal Seznam-to-Seznam messages omit DKIM (`o-seznam.cz` docs).

### 3.3 How Auto-Forwarding Affects SPF, DKIM, and ARC on Bank Emails

| Mechanism | Direct Bank → Kvitbit MX | Auto-Forwarded via Gmail Filter | Auto-Forwarded via Seznam Rule | Manual User "Forward" (`FW:`) |
|---|---|---|---|---|
| **SMTP `MAIL FROM` / SPF** | Passes for bank domain (`fio.cz`, `airbank.cz`, etc.) | Gmail rewrites `MAIL FROM` via SRS (`user+caf_=...@gmail.com`) → SPF passes for `gmail.com`, **not** aligned with bank `From:` | Seznam rewrites `Return-Path` via SRS / `postmaster@seznam.cz` (or preserves original → SPF **fails** because Seznam IP is not in bank SPF!) | Rewritten to user's domain; bank SPF does not apply |
| **Bank `DKIM-Signature`** | **Passes** (`d=<bank>`) | **Survives and passes** (`d=<bank>`) — Gmail only prepends headers (`Received`, `ARC-*`, `X-Forwarded-*`) above signed headers (verified Nov 2026 on KB+ `d=kbinfo.cz`) | **Usually survives** (`d=<bank>`) if Seznam does not mutate MIME body/headers | **Broken / Absent** — mail client constructs a brand-new message signed by user's provider |
| **ARC (`RFC 8617`)** | Not present | Gmail adds `ARC-Seal` (`d=google.com; s=arc-20260327`), `ARC-Message-Signature`, `ARC-Authentication-Results` recording original bank SPF/DKIM/DMARC verdicts | Not guaranteed | Not applicable |

**Key architectural takeaway:**
- **DKIM (`d=<bank domain>`, verified over raw wire bytes)** is the **primary authenticity proof** for bank notifications because it survives automatic mailbox forwarding (required for KB+ and ČS George) and works even when SPF is unaligned or broken by a forwarder.
- **SPF (`RFC 7208`)** is a **secondary defense-in-depth signal at the SMTP border** (valuable for direct-delivery senders like Fio/Air Bank/ČSOB/RB/Moneta, for authenticating `forwarding-noreply@google.com` alongside DKIM, and for spam/DoS scoring), **never** a sole rejection gate for forwarded bank emails!
- **Reject manual `FW:` forwards** for automatic invoice pairing (or quarantine them as unverified requiring manual user approval), because they lack a bank DKIM signature.

---

## 4. RFC 7208 (SPF) & RFC 6376 (DKIM) Implementation Architecture in Bun / `mail-forwarder`

### 4.1 Hard Constraints in Kvitbit's `mail-forwarder`

Inspecting the repository reveals strict architectural and packaging constraints:
1. **256 KB GCE instance metadata ceiling (200 KB test gate):** [infra/alchemy/src/resources/mail.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/src/resources/mail.ts#L104-L150) bundles `infra/alchemy/src/mail-forwarder/server.ts` via `Bun.build({ target: "bun", format: "esm", minify: true })`, gzip-9 compresses it, base64-encodes it, and deploys it inside GCE VM metadata. [infra/alchemy/test/mail-forwarder.test.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/test/mail-forwarder.test.ts#L1383-L1393) enforces `scriptB64Gz.length < 200 * 1024`.
2. **Zero third-party mail dependencies:** [infra/alchemy/package.json](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/package.json#L21-L31) contains only Alchemy + Effect (`effect`, `@effect/platform-bun`, `@effect/platform-node`). Both [smtp.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/src/mail-forwarder/smtp.ts) and [mime.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/src/mail-forwarder/mime.ts) are already hand-rolled in pure Effect using only Node/Bun built-ins (`node:net`, `node:tls`, `node:crypto`, `node:url`, `node:util`).
3. **Effect & Biome lint rules:** Production code forbids bare `async`/`Promise`/`throw`/`try/catch` (`tsconfig.effect.json` and `lint/*.grit`) and enforces `<= 15` static complexity per unit.
4. **Why SPF *must* run at `mail-forwarder`:** Only the edge SMTP server ([smtp.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/src/mail-forwarder/smtp.ts)) sees the real peer `remoteIp`, `helo`, and `mailFrom` envelope before archival/relay. Downstream webhooks or GCS archive readers cannot run SPF retroactively.

### 4.2 Evaluating `mailauth` vs. Lightweight Effect-Wrapped Pure Verifier

Direct inspection of `mailauth@8.2.1` from the npm registry tarball (`1,871,994` bytes unpacked, 276 files):
- Runtime dependencies in `mailauth/package.json`: `joi`, `tldts`, `undici`, `nodemailer`, `libmime`, `ipaddr.js`, `punycode.js`, `fast-xml-parser`, `@postalsys/vmc`, `commander`.
- **Deep imports do NOT avoid the bloat:** Inspecting `dist/esm/spf/index.js` and `dist/esm/dkim/dkim-verifier.js` shows both import `../tools.js`, which unconditionally imports:
  - `tldts` (bundles the entire Mozilla Public Suffix List),
  - `joi` (full schema validation runtime),
  - `libmime` and `punycode.js`,
  - plus `ipaddr.js` (from `spf/syntax.js`) and `nodemailer/lib/addressparser` (from `dkim/dkim-verifier.js`).
- **Verdict:** **Do NOT bundle `mailauth` into `infra/alchemy/src/mail-forwarder/`.** It would blow past the 200 KB base64-gzipped GCE metadata limit (and introduce 10 non-Effect third-party packages into a hardened, zero-mail-dep edge binary).
- **Recommended hybrid strategy:**
  1. **Production runtime (`mail-forwarder` and/or shared `@kvitbit/core` package):** Implement a **lightweight, pure Effect verifier** (~400–600 LOC, ~5–8 KB gzipped) built strictly on `node:dns/promises`, `node:crypto`, `node:net`, and `node:url` (`domainToASCII`, already imported in `mime.ts`).
  2. **Test oracle (devDependency only, never bundled):** Optionally install `mailauth` strictly in `devDependencies` (or run RFC 7208 YAML / RFC 6376 test suites in `test/`) to differential-test our pure Effect SPF + DKIM implementation against `mailauth` across real anonymized Czech bank `.eml` fixtures!
  3. **Alternative if DKIM runs in `apps/server` (Cloud Run):** Because `apps/server` runs in a full container without the 200 KB GCE metadata limit, DKIM re-verification on archived raw `.eml` bytes *could* run in `apps/server` (or share the same pure Effect module), while SPF must still be evaluated at `mail-forwarder` on ingress and passed forward via an authenticated internal envelope/header.

### 4.3 Concrete RFC 7208 (SPF) Implementation Checklist (`node:dns/promises` + `node:net`)

Wrap `dns.resolveTxt`, `dns.resolve4`, `dns.resolve6`, `dns.resolveMx` in an injectable `DnsResolver` Effect service (`Effect.tryPromise` with per-query timeout, e.g., 3s, and overall budget 10s) so unit tests never touch live DNS:

1. **Identity selection (RFC 7208 §2.3–2.4):** Check `MAIL FROM` domain; if `MAIL FROM` is empty (`<>`, bounce), fall back to `HELO`/`EHLO` domain. Reject non-FQDN / IP-literal domains as `none`.
2. **TXT record assembly (critical for Czech banks!):** `dns.resolveTxt(domain)` returns `string[][]`. **Join each record's chunks (`chunks.join("")`) with no separator** before matching `/^v=spf1(?:[ \t]|$)/i` — live queries confirmed multi-chunk SPF TXT records on `airbank.cz`, `rb.cz`, `moneta.cz`, and `kbinfo.cz`. If >1 `v=spf1` record exists → `permerror` (§4.5).
3. **Hard RFC 7208 §4.6.4 limits (DoS protection):**
   - Max **10 DNS-querying mechanisms/modifiers** (`include`, `a`, `mx`, `ptr`, `exists`, `redirect`) across the entire recursive evaluation → exceed = `permerror`.
   - Max **2 void lookups** (`NXDOMAIN` / `NODATA`) → exceed = `permerror`.
   - Max **10 MX hostnames** per `mx` mechanism (§4.6.4).
   - Cap recursion depth (e.g., 10) and track visited domains to prevent loops.
4. **Mechanisms to support:**
   - Qualifiers: `+` (default `pass`), `-` (`fail`), `~` (`softfail`), `?` (`neutral`).
   - `ip4:<addr>[/<prefix>]` and `ip6:<addr>[/<prefix>]`: implement IPv4 (32-bit `Uint32`) and IPv6 (128-bit `BigInt`) CIDR matching directly in ~40 lines using `net.isIP()` (zero `ipaddr.js` needed). Handle IPv4-mapped IPv6 (`::ffff:a.b.c.d`, already stripped by `normalizeIp` in `smtp.ts:81`).
   - `include:<domain>`: recursive evaluation; only `pass` matches; `temperror` propagates `temperror`; `permerror`/`none` propagates `permerror` (§5.2).
   - `a[:<domain>][/<v4>[//<v6>]]` and `mx[:<domain>][/<v4>[//<v6>]]`: resolve A/AAAA (or MX → A/AAAA) and CIDR-match.
   - `all`: always matches with its qualifier.
   - `redirect=<domain>`: evaluated only if no mechanism matched and no `all` was present (§6.1).
   - `exists:<domain>` & macro expansion (`%{i}`, `%{s}`, `%{l}`, `%{o}`, `%{d}`, `%{h}`, `%{v}`, `%{c}`, `%{r}`, `%{t}` — §7): implement basic macro expansion for `include`/`exists`/`redirect` targets; **do not** perform `ptr` lookups (deprecated in §5.5; treat as non-matching or skip after counting lookup).
5. **DNS error handling:** `SERVFAIL`/`TIMEOUT`/`EAI_AGAIN` → `temperror` (do not permanently reject); `ENOTFOUND`/`ENODATA` → `none` (or void lookup).

### 4.4 Concrete RFC 6376 + RFC 8301 (DKIM) Implementation Checklist (`node:crypto` + `node:dns/promises`)

1. **Operate strictly on exact raw wire bytes (`InboundMessage.rawBytes`):** Run DKIM verification **before** any MIME decoding, line-ending conversion, or header unfolding (`parseEmail` in `mime.ts` converts `\r\n` → `\n` and decodes text — never verify against its output!).
2. **Split raw headers and raw body at first `\r\n\r\n`:** Preserve exact raw header lines (folded with CRLF) and exact raw body bytes.
3. **DoS & resource caps (aligned with `landsman/bank-java`):**
   - Cap total header block (e.g., 64 KiB), cap `DKIM-Signature` headers evaluated per message (e.g., max 5 matching candidate domains, ignore signatures for unrelated domains before DNS lookup), cap `h=` field list length.
4. **Parse `DKIM-Signature` tag=value list (RFC 6376 §3.5):**
   - Require `v=1`, `a=` in `{rsa-sha256, ed25519-sha256}` (RFC 8301 deprecates `rsa-sha1` — reject `rsa-sha1`), non-empty `d=`, `s=`, `h=`, `bh=`, `b=`.
   - **Reject `l=` (body length tag):** A signature with `l=` leaves trailing bytes unsigned, enabling body-append spoofing of bank payment amounts/VS.
   - Check `x=` expiration timestamp if present (allowing small clock skew, e.g., 5 min).
5. **Header-coverage and anti-spoofing invariants:**
   - `h=` **must** include `from` (RFC 6376 §5.4) and, for Czech bank parsers whose direction/template depends on the subject, **`subject`**.
   - **Single-copy header guard (RFC 6376 §5.4 / oversigning defense):** Because DKIM binds header occurrences from **bottom to top** while parsers read from top to bottom, verify that security-critical headers (`From`, `Subject`, `Date`, `Message-ID`, `Content-Type`, `Content-Transfer-Encoding`) appear **at most once** in the message (unless oversigned by listing the header name $N+1$ times in `h=`). Specifically: if `From` appears twice and `h=` lists `from` once, reject!
   - **Domain alignment:** Verify `d=` equals (or is an allowed domain for) the expected bank domain (`fio.cz`, `airbank.cz`, `csas.cz`, `csob.cz`, `kb.cz`, `kbinfo.cz`, `rb.cz`, `moneta.cz`, or `google.com` for Gmail forwarding confirmations).
6. **Canonicalization (RFC 6376 §3.4):**
   - Parse `c=<header>/<body|simple>` (defaults to `simple/simple`; all observed Czech banks use `relaxed/relaxed`).
   - **Body `simple` (§3.4.3):** Strip trailing empty `\r\n` lines so body ends with a single `\r\n` (empty body → `\r\n`).
   - **Body `relaxed` (§3.4.4):** For each line, strip trailing WSP (`[ \t]+`), collapse internal WSP runs to a single `0x20`, strip trailing empty lines, ensure non-empty body ends with `\r\n` (empty body → `""`).
   - Hash canonicalized body with `crypto.createHash("sha256")` (for `rsa-sha256`/`ed25519-sha256`) and compare constant-time (`crypto.timingSafeEqual`) against base64-decoded `bh=`. Fail fast before DNS lookup if `bh=` mismatches!
   - **Header `relaxed` (§3.4.2):** Lowercase header name, unfold CRLF+WSP, collapse WSP runs to single space, trim leading/trailing WSP around `:`, append `\r\n`.
   - **Header `simple` (§3.4.1):** Exact raw bytes as received.
   - Select signed headers in the exact order listed in `h=`, consuming matching message headers **bottom-to-top** (each occurrence used at most once), then append the canonicalized `DKIM-Signature` header itself with its `b=` value emptied (keeping `b=`, no trailing `\r\n`).
7. **DNS key fetch & cryptographic verification (`node:crypto`):**
   - Query `dns.resolveTxt(`${s}._domainkey.${d}`)` and **join chunks** (`chunks.join("")` — mandatory for `20160512._domainkey.fio.cz`, `scph0521._domainkey.kbinfo.cz`, `szn1._domainkey.seznam.cz`).
   - Parse key record: reject empty `p=` (revoked key), reject `t=y` (testing mode — note `csas._domainkey.csas.cz` has `t=y`!), check `h=` and `k=` compatibility (`k=` defaults to `rsa`), check `s=` service type (`email` or `*`).
   - Construct public key via `crypto.createPublicKey({ key: Buffer.from(p, "base64"), format: "der", type: "spki" })` (for RSA) or raw 32-byte Ed25519 SPKI prefix (`302a300506032b6570032100` + key bytes).
   - **Key strength (RFC 8301 §3.2):** Enforce `asymmetricKeyDetails.modulusLength >= 1024` for RSA (**must allow 1024-bit** because Air Bank `s=ab`, KB+ `s=scph0521`, ČSOB `s1`/`s2`/`m1`, RB `default`/`rb`, ČS `mail`, and Moneta `email` all publish active 1024-bit RSA keys!).
   - Verify signature via `crypto.verify("RSA-SHA256", signingInput, publicKey, sigBytes)` (or `crypto.verify(null, signingInput, publicKey, sigBytes)` for Ed25519).
8. **Distinguish `TemporaryFailure` vs `Unverified`:** DNS timeout / `SERVFAIL` during DKIM key lookup must trigger SMTP `451` (or deferred retry from GCS archive), never permanently mark a legitimate bank email as forged.
9. **Never trust inbound `Authentication-Results` headers:** Strip or ignore any pre-existing `Authentication-Results` headers sent by remote peers; compute SPF/DKIM freshly and record Kvitbit's own signed/internal auth verdict alongside the archived raw `.eml`.

---

## 5. Open Edge Cases & Verification Gaps

1. **Unarchived live transactional DKIM selectors:** For 4 of the 7 banks (**Česká spořitelna** `ceskasporitelna@csas.cz`, **ČSOB** `noreply@csob.cz` / CEB, **Raiffeisenbank** `info@rb.cz`, **Moneta** `infoservis@moneta.cz`) plus legacy **KB MojeBanka** (`info@kb.cz`), public OSS repositories do not include raw `.eml` captures with live `DKIM-Signature` headers from 2026. Dynamic DNS lookup of `s=` (with bank-domain `d=` enforcement) handles all of them cleanly without selector pinning; collecting one real `.eml` per bank during beta testing will confirm whether any omit `Subject` or `Message-ID` from `h=`.
2. **Fio foreign-currency & non-CZK legacy edge cases:** Real `.eml` samples for Fio's long format in EUR/USD/HUF/JPY and SEPA/SWIFT transfers have not been publicly archived in `landsman/bank-java` (#13). In particular, check whether Fio prints `,00` for `JPY` or `HUF` and how IBAN counterparties format in `Protistrana:`.
3. **Air Bank card payments & >= 1,000 CZK formatting:** Public real `.eml` samples for Air Bank only cover 1 CZK transfers (`landsman/bank-java` #5); thousands-separator space vs NBSP (`9 500,00` vs `9\u00A0500,00`) and card-payment wording should be treated permissively (`[ \u00A0\u202F]`).
4. **Moneta 100 Kč floor & masked account:** Payments below 100 Kč never generate an email from Moneta, and own account is masked (`238***891`). Kvitbit's UI should explicitly disclose the 100 Kč limitation on Moneta setup and bind account matching to the dedicated per-account inbound address.
5. **KB+ incoming-only & business-account gap:** KB+ currently sends notifications only for personal accounts and incoming payments; business KB customers still use MojeBanka Business (`info@kb.cz`) or statements/API.
6. **Gmail 2025+ code-less forwarding confirmation:** Newer Gmail forwarding confirmations omit the 9-digit confirmation code and require clicking `https://mail-settings.google.com/mail/vf-...`. Kvitbit's forwarding-confirmation detector must extract the `/mail/vf-` URL even when `Confirmation code:` is absent, while strictly excluding `/mail/uf-` cancel links.
7. **DNSSEC validation in Bun:** Node's `node:dns/promises` does not expose raw DNSSEC `AD`/`RRSIG` flags directly. All 8 Czech bank domains (`fio.cz`, `airbank.cz`, `csas.cz`, `csob.cz`, `kb.cz`, `kbinfo.cz`, `rb.cz`, `moneta.cz`) and `seznam.cz` are DNSSEC-signed, while `google.com` is not. On GCP Compute Engine (`169.254.169.254` / Cloud DNS or `1.1.1.1` / `8.8.8.8`), the recursive resolver already enforces DNSSEC validation and returns `SERVFAIL` on bogus signatures — relying on a DNSSEC-validating resolver avoids bundling a DNS wire parser while staying within the 200 KB `mail-forwarder` bundle cap.

---

## 6. Primary Sources & Citations

- **Official bank & provider docs:**
  - Fio banka notifications: [fio.cz/bankovni-sluzby/oznameni](https://www.fio.cz/bankovni-sluzby/oznameni), [fio.cz/bank-services/notifications](https://www1.fio.cz/bank-services/notifications)
  - Komerční banka official sender list: [kb.cz — Seznam e-mailových adres](https://www.kb.cz/cs/podpora/bezpecnost/desatero-bezpecnosti/aktivni-odkazy-v-kb/seznam-emailovych-adres)
  - Komerční banka payment notifications & KB+ rollout: [jak-vyuzit-notifikace-o-platbach](https://www.kb.cz/cs/podpora/ucty-a-platby/jak-vyuzit-notifikace-o-platbach), [vylepsujeme-oznameni-v-kb](https://www.kb.cz/cs/podpora/mobilni-aplikace/vylepsujeme-oznameni-v-kb), [mojebanka.kb.cz/help_cz/a94.htm](https://mojebanka.kb.cz/help_cz/a94.htm)
  - Česká spořitelna George notifications: [csas.cz — Co jsou to Informační zprávy v Georgi](https://www.csas.cz/cs/caste-dotazy/co-jsou-to-informacni-zpravy-v-georgi)
  - Google Gmail automatic forwarding: [support.google.com/mail/answer/10957](https://support.google.com/mail/answer/10957), [answer/9414102](https://support.google.com/mail/answer/9414102), [ARC email authentication](https://knowledge.workspace.google.com/admin/security/arc-email-authentication)
  - Seznam Email.cz forwarding, SPF, and DKIM: [Přesměrování zpráv](https://o-seznam.cz/napoveda/email/moznosti-nastaveni/pravidla-pro-zpracovani-zprav/presmerovani-zprav/), [SPF](https://o-seznam.cz/napoveda/email/profi/zaznamy-pro-autentifikaci-posty/spf/), [DKIM](https://o-seznam.cz/napoveda/email/profi/zaznamy-pro-autentifikaci-posty/dkim/)
- **Open-source Czech bank email parsers & verified `.eml` fixtures:**
  - [landsman/bank-java](https://github.com/landsman/bank-java) (`.docs/banks/cz/{fio,airbank,ceskasporitelna,csob,kb,raiffeisenbank,moneta}/README.md`, `.docs/setup.md`, `.docs/verification.md`, real anonymized `.eml` fixtures, `KeyCheckLiveTest.java`)
  - [radekhulan/myinvoice](https://github.com/radekhulan/myinvoice) (`api/src/Service/Bank/EmailNotice/Parser/{Fio,AirBank,Csob,Moneta,Raiffeisenbank,Regex}BankEmailNoticeParser.php`, `EmailNoticeTextNormalizer.php`, `EmailCharsetNormalizer.php`, unit tests)
  - [tomaj/bank-mails-parser](https://github.com/tomaj/bank-mails-parser) (`src/Parser/Csob/CsobMailParser.php`, `docs/guide/csob-cz.md`, 43 `tests/fixtures/csob-cz/` fixtures)
  - [RikudouSage/CzechBankMailParser](https://github.com/RikudouSage/CzechBankMailParser) (`src/Providers/{AirBankProvider,KomercniBankaProvider}.ts`)
  - [Joey7500/Mobile-Finance-App](https://github.com/Joey7500/Mobile-Finance-App) (`PaymentDetailsParserTest.kt` for Česká spořitelna)
  - [Hadatko/ha-banking](https://github.com/Hadatko/ha-banking) (Air Bank & Česká spořitelna email patterns)
  - Czech invoicing guides: [Dokladně — Adresa pro avíza z banky](https://wiki.dokladne.cz/avizo-adresa), [Foresi — Payments and bank pairing](https://foresi.app/docs/bank-pairing/), [Fakturoid podpora](https://www.fakturoid.cz/podpora/banka)
- **Standards & Kvitbit codebase:**
  - [RFC 7208 — Sender Policy Framework (SPF)](https://www.rfc-editor.org/rfc/rfc7208)
  - [RFC 6376 — DomainKeys Identified Mail (DKIM) Signatures](https://www.rfc-editor.org/rfc/rfc6376)
  - [RFC 8301 — Cryptographic Algorithm and Key Usage Update to DKIM](https://www.rfc-editor.org/rfc/rfc8301)
  - [RFC 8617 — Authenticated Received Chain (ARC)](https://www.rfc-editor.org/rfc/rfc8617)
  - `mailauth@8.2.1` npm tarball (`https://registry.npmjs.org/mailauth/-/mailauth-8.2.1.tgz`)
  - Kvitbit `mail-forwarder`: [mail.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/src/resources/mail.ts#L104-L150), [mail-forwarder.test.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/test/mail-forwarder.test.ts#L1383-L1393), [package.json](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/package.json), [smtp.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/src/mail-forwarder/smtp.ts), [mime.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-fed7f7ce-39f3b7defd8cd2c1/infra/alchemy/src/mail-forwarder/mime.ts)
