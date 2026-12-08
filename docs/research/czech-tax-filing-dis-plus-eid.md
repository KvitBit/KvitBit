# Czech eID sign-in and direct tax filing for Kvitbit

Research date: 7-8 December 2026. Primary sources were fetched directly unless marked `[2nd]`. This is a technical and regulatory feasibility study, not legal advice.

## Bottom line

Two hard walls block the naive version of "sign in with Identita občana and submit taxes through DIS+":

1. **Identita občana (NIA) is closed to Kvitbit.** Production access for private entities requires a statute that obliges the service to verify identity electronically (Act 250/2017 Sb. § 18(1), NIA SeP handbook v1.30 § 7.2). No such statute covers an invoicing SaaS.
2. **DIS+ (Moje daně) has no third-party API.** It is a browser portal for natural persons with the right scope. Signing a user into Kvitbit with BankID or MojeID gives Kvitbit a user identity and nothing else. Neither BankID, MojeID, nor NIA hands off a session or token to Finanční správa (FS) or ISDS.

Direct tax filing from a Czech cloud SaaS is still possible, just not through DIS+ APIs:

- **Shortest real path (what Fakturoid, iDoklad, and ABRA ship):** Generate XSD-valid EPO XML (`DPHDP3`, `DPHKH1`, `DPHSHV`, `DPFDP7`) in Kvitbit and let the user load it into DIS+ or EPO to send. The DIS+ user manual explicitly supports importing XML from third-party accounting software.
- **Most promising "click Send in Kvitbit" path:** ISDS **Odesílací brána** (Sending Gateway). Kvitbit prepares the data-box message with the EPO XML addressed to the taxpayer's competent Finanční úřad, hands it to ISDS, and the user approves it inside ISDS. Kvitbit stores no ISDS credentials. Its spec (`OdesilaciBrana_ISDS.pdf`) and registration flow still need to be obtained from DIA.
- **Blocked or heavy alternatives:** Storing user ISDS passwords or Mobile key codes in a cloud app conflicts with § 9(2) of Act 300/2008 Sb. per ISDS Operating Rules § 2. The DIA § 14a access interface requires 100 million CZK turnover for 3 years, 100 million CZK liability insurance, and ISO 27001. Direct EPO HTTP (`mojedane.gov.cz/dpr/epo_podani`) requires a qualified electronic signature (ZAREP / PKCS#7) on every submission, including test calls.

---

## 1. Identita občana, BankID, and MojeID

### Identita občana (NIA)

- **Eligibility.** Act 250/2017 Sb. § 18(1) defines a qualified service provider (SeP) as an entity enabling proof of identity where a statute or public-authority function requires it ([zakonyprolidi.cz](https://www.zakonyprolidi.cz/cs/2017-250), copy dated 1 April 2023). The NIA SeP handbook, rev. 1.30 (20 May 2026), § 7.2 limits production access for private-law entities to those obliged by statute to verify identity electronically, and requires citing that statute and the required assurance level ([SeP handbook](https://info.identita.gov.cz/download/SeP_PriruckaKvalifikovanehoPoskytovatele.pdf)).
- **Test access.** § 7.3 of the same handbook allows private entities building their own software to access the test environment, but that does not open production.
- **Protocols.** NIA supports SAML 2.0, WS-Federation, and OpenID Connect (assurance level passed via scope or `acr`, § 8.4.3). Registration uses a data-box login (§ 7.1). Neither the handbook nor the [NIA operating rules](https://info.identita.gov.cz/download/Provozni_rad_NIA.pdf) documents any token hand-off to FS or ISDS.
- **Verdict for Kvitbit.** Not eligible for production sign-in unless a statute requires Kvitbit to verify identity electronically. Even if Kvitbit qualified, an NIA login to Kvitbit would not authenticate the user to DIS+.

### BankID (Bankovní identita, a.s.)

- **Eligibility and commercial model.** Open to private companies. Sandbox is free; production requires a contract, request form, and a one-time non-refundable activation fee plus usage fees from a separate price list ([getting started](https://developer.bankid.cz/docs/sep_get_started), [SeP contract annex v11, effective 1 Jan 2026](https://bankid.cz/files/Bank-iD_SeP_Priloha-c.-1-smluvni-podminky.pdf)).
- **Protocol.** OpenID Connect / OAuth 2.0 REST (`openid`, `profile.name`, `profile.addresses`, `profile.verification`, `offline_access`). Document signing requires `acr` level 3 ([API docs](https://developer.bankid.cz/docs/apis_sep)).
- **No delegation to FS.** BankID identifies the user to Kvitbit only. Section 8 ("Omezení") of the SeP annex bars reselling or sublicensing BankID services or their outputs, or building them into another party's end service. Bank identity is one of the login buttons on DIS+, which is the user signing into FS directly, not a hand-off from Kvitbit.

### MojeID (CZ.NIC)

- **Eligibility and commercial model.** Open commercially for a fixed annual fee (quoted on request) with no per-user or per-transaction charges, plus a restricted free tier ([provider page](https://www.mojeid.cz/cs/pro-poskytovatele/), [pricing](https://www.mojeid.cz/cs/pro-poskytovatele/varianty-ceny/)).
- **Protocol.** OpenID Connect and SAML ([technical docs](https://www.mojeid.cz/dokumentace/html/)).
- **No delegation to FS.** Like BankID, MojeID signs the user into Kvitbit only. If Kvitbit wants Czech eID-style sign-in for its own accounts, MojeID or BankID over OpenID Connect works via Better Auth's `genericOAuth` plugin, but it does not help submit taxes.

---

## 2. Tax filing channels: DIS+, EPO, and ISDS

### Legal framework

Under Daňový řád (Act 280/2009 Sb., [zakonyprolidi.cz](https://www.zakonyprolidi.cz/cs/2009-280)):

- **§ 71(1)** requires an electronic filing to be a data message signed with a recognized signature (`uznávaný elektronický podpis`), sent with verified data-box login identity, sent with guaranteed identity (NIA), or sent through DIS.
- **§ 71(3)** allows an unauthenticated data message only if confirmed within 5 days by a § 71(1) method. That 5-day deadline cannot be extended or restored.
- **§ 72(6)** requires taxpayers (and their representatives) who have a statutory data box to file tax forms electronically under § 71(1).
- **§ 73(1)** makes a filing effective on receipt by the competent Finanční úřad (determined by residence for natural persons or seat for legal entities under § 13(1)).
- **VAT Act (Act 235/2004 Sb.) § 101a(4)** ([zakonyprolidi.cz](https://www.zakonyprolidi.cz/cs/2004-235)): a VAT filing that does not follow the prescribed manner, format, or structure is legally ineffective (`je neúčinné`).

### Channel A: DIS+ (Moje daně)

- **No third-party API.** The DIS+ user manual (dated 20 August 2026, [prirucka_uzivatele_dis_plus.pdf](https://financnisprava.gov.cz/assets/cs/prilohy/fs-financni-sprava-cr/prirucka_uzivatele_dis_plus.pdf)) and the [2026 FS news page](https://financnisprava.gov.cz/cs/financni-sprava/novinky/novinky-2026) document no third-party API. DIS+ is a web UI.
- **Access and delegation.** Users sign in with Identita občana, data box, or FS-issued credentials. Only natural persons with the right scope can send. Delegating DIS+ access to another person is explicitly not a power of attorney under the Tax Code or Administrative Code (`není zmocněním ve smyslu daňového řádu či zákona č. 500/2004 Sb.`).
- **XML import.** The EPO form inside DIS+ loads XML files generated by third-party accounting software (manual lines ~1008-1014, ~1135-1146). Filings sent from DIS+ need no extra signature or 5-day confirmation.

### Channel B: EPO XML and the EPO HTTP receiving interface

- **XML formats.** Root element `<Pisemnost nazevSW="..." verzeSW="...">` containing `<DADPIS verzePis="...">` and `<VetaX ...>` attribute elements ([PodatelnaEPO.pdf v1.11](https://adisspr.mfcr.cz/dpr/adis/idpr_pub/epo2_info/PodatelnaEPO.pdf), metadata dated 18 May 2026). Structure versions listed on `adisspr.mfcr.cz` (`popis_struktury_detail.faces?zkratka=...`):
  - `DPHDP3` (VAT return): 03.01.04 (11 Aug 2026), XSD `dphdp3_epo2.xsd`
  - `DPHKH1` (Kontrolní hlášení): 03.01.15 (11 Aug 2026), XSD `dphkh1_epo2.xsd`
  - `DPHSHV` (Souhrnné hlášení): 02.01.05 (11 Aug 2026), XSD `dphshv_epo2.xsd`
  - `DPFDP7` (Personal income tax): 01.01.02 (23 Sep 2025), XSD `dpfdp7_epo2.xsd`
- **Validation severities.** Three levels ([cojeto_epo.pdf](https://podpora.mojedane.gov.cz/assets/cs/prilohy/cojeto_epo.pdf)): `Kritická chyba` (blocks filing), `Propustná chyba závažná` (serious warning, allowed through), and `Propustná chyba` (minor warning).
- **HTTP receiving interface.** POST `https://mojedane.gov.cz/dpr/epo_podani` (plus status/receipt endpoints `epo_stav` and `epo_prijeti`). Live HEAD check confirmed `epo_podani` returns 405 (POST-only) and `epo_stav` / `epo_prijeti` return 200 `application/xml`.
- **Signature blocker.** `PodatelnaEPO.pdf` pp. 3-5 states that third-party submissions to `epo_podani` are accepted **only** when signed with a recognized electronic signature (ZAREP) as PKCS#7 v1.5 DER `signedData` embedding a qualified certificate from a DIA-listed CA (I.CA, PostSignum, or eIdentity per [tsl.gov.cz](https://tsl.gov.cz/publ/TSL_CZ.xtsl)). Even `test=1` on the production endpoint runs the ZAREP check, so Kvitbit cannot validate unsigned XML against EPO over HTTP.
- **Signing from a cloud SaaS.** Producing a user's qualified signature in Kvitbit requires a remote qualified signing service where the private key stays under the user's sole control (eIDAS Art. 25(2), Act 297/2016 Sb. § 6). Whether I.CA, PostSignum, or eIdentity offers a practical API for this was not verified.

### Channel C: ISDS (Datové schránky)

Unless noted, rules come from the [ISDS Operating Rules (26 June 2026)](https://datovka.gov.cz/info/files/2245_Provozni_rad_ISDS_26_06_2026.pdf).

- **How tax filing over ISDS works.** An EPO XML file is sent as the main attachment of a data message to the competent Finanční úřad's data box ID. FS publishes the office/workplace data-box ID table ([Identifikacni_kody_FR_a_FU.pdf](https://financnisprava.gov.cz/assets/cs/prilohy/de-datove-schranky/Identifikacni_kody_FR_a_FU.pdf), dated 1 July 2023; for example, FÚ pro hl. m. Prahu is `7nyn2d9`, ÚP pro Prahu 1 is `2p2n5ad`). In ISDS SOAP web services (`dm_operations.wsdl`), the send operation is `CreateMessage` (requiring `dbIDRecipient`, `dmAnnotation`, and `PRIVIL_CREATE_DM`, 10 MB limit) and delivery tracking uses `GetMessageStateChanges` (`[2nd]` [libisds docs](https://sources.debian.org/src/libisds/0.9-1/doc/user_web_services)).
- **Recent ISDS auth cutoff.** Per [ISDS notice 2066](https://datovka.gov.cz/info/cs/2066.html), as of **4 December 2026** (already in force) two-factor web-service logins (password + SMS, password + OTP, password + certificate) can no longer be newly set up or changed, and they stop working for web services on **18 March 2027**. Remaining web-service methods are system certificate, username + password, and Mobilní klíč. TLS 1.3 and QCA5 signing went live on 22 October 2026 ([developer notice](https://datovka.gov.cz/info/files/2258_Info_pro_vyvojare_2026_10.pdf)).
- **Four integration routes for a SaaS:**

| ISDS route | What Kvitbit holds | Feasibility for Kvitbit |
|---|---|---|
| **Sending Gateway (`Odesílací brána`)** | Nothing | Best candidate for in-app sending. Kvitbit passes a draft message to ISDS; the user authenticates and approves it in ISDS. External web apps can register (Operating Rules § 8). Spec (`OdesilaciBrana_ISDS.pdf`) not yet retrieved. |
| **Plain web-service login / Mobilní klíč** | User's password or communication code | Operating Rules § 2 states that giving credentials to a cloud/web app outside the user's control breaches Act 300/2008 Sb. § 9(2) and allows ISDS to invalidate them. Do not build without written DIA confirmation. |
| **System certificate** | System certificate | DIA's recommended route for external apps (§ 5), and actions log under the external system. Availability for a multi-tenant SaaS is unclear from the rules (§ 2 describes it under data providers), and whether a system-certificate filing satisfies § 18(2) as the holder's act needs legal confirmation. |
| **§ 14a Access Interface (`přístupové rozhraní`)** | Linked user accounts, no passwords | Requires DIA authorisation ([Act 300/2008 § 14a](https://www.zakonyprolidi.cz/cs/2008-300)), 100 CZK/user/year, plus [DIA gazette (1 Dec 2023)](https://portal.gov.cz/vestniky/yukd8p7/1318855177.pdf) thresholds: 24 months operation, audited ISO/IEC 27001, certified security/IT leads, 100M CZK liability insurance, and >100M CZK turnover for 3 years. Currently only Česká spořitelna (Datatrezor) and MPO (Portál podnikatele) are listed ([info 77](https://info.mojedatovaschranka.cz/info/cs/77.html)). Out of reach for a small SaaS. |

### How Czech competitors do it

- **Fakturoid** ([help](https://www.fakturoid.cz/podpora/ucetnictvi/kontrolni-hlaseni-dph)), **iDoklad** ([blog](https://www.idoklad.cz/blog/kdo-ma-povinnost-podat-kontrolni-hlaseni-k-dph-a-jak-ho-vyplnite)), and **ABRA Flexi** ([help](https://intercom.help/podpora-flexi/cs/articles/4585915-kontrolni-hlaseni)): export EPO XML for the user to import into MOJE daně / EPO or attach to a data-box message. None of them call DIS+.
- **Money S3** ([help](https://money.cz/navod/elektronicka-podani-z-money-s3/)) and **Pohoda**: desktop accounting apps that support local qualified-signature EPO submission, local data-box send (where credentials stay on the user's own machine, avoiding the cloud § 9(2) problem), and EPO XML export.

---

## 3. What Kvitbit has today and what is missing

From a static audit of the repository (branch `feat/investigate-tax-submission`, `8cc335bf`):

### Existing building blocks

- **VAT engine:** [packages/core/src/engines/vat.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/core/src/engines/vat.ts#L1-L27) computes full-precision lines, per-rate-bucket rounding, CZK conversion, and advance netting. Rate table starts `2024-01-01` (21% / 12%).
- **VAT summary report:** [packages/core/src/modules/reports/compute.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/core/src/modules/reports/compute.ts#L738-L800) computes monthly output, input, and payable VAT in CZK with CSV/ZIP export. `PRODUCT.md:39` currently puts DPH/KH XML out of v1.
- **Auth:** Better Auth 1.7.27 in [packages/adapters/src/auth/better-auth.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/adapters/src/auth/better-auth.ts#L959-L1062) with a `genericOAuth` pattern (`chatgptOAuthPlugin`, lines 697-716) ready to copy for BankID or MojeID. Note: `account.encryptOAuthTokens` is currently unset (lines 976-978), so provider tokens in [packages/db/src/schema/auth.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/db/src/schema/auth.ts#L47-L49) are stored in plain text.
- **Secret storage:** Fail-closed AES-256-GCM SecretBox in [packages/adapters/src/crypto/secretBox.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/adapters/src/crypto/secretBox.ts) with write-only API patterns ([packages/api-contract/src/groups/addressBooks.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/api-contract/src/groups/addressBooks.ts#L37-L55)).

### Gaps to close before tax filing works

1. **No filing domain or frozen snapshots.** `Reports.run` recomputes from live rows ([source.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/core/src/modules/reports/source.ts#L40-L70)), while issued documents remain editable until locked. Tax filings need their own core module (`packages/core/src/modules/tax-filings/`), period locking/snapshots, submission state, and idempotent delivery.
2. **Missing counterparty and original-document fields in report rows.** `ReportDocument.contact` and `ReportExpense.supplier` drop `dic` ([source.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/core/src/modules/reports/source.ts#L50), line 93), and credit notes omit the original document number needed for Kontrolní hlášení.
3. **Unwired DIČ / EU VAT-ID validation.** Validators exist in [packages/ui-port/src/format/ids.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/ui-port/src/format/ids.ts#L47-L99) but have no callers outside tests. Server validates IČO only.
4. **Missing workspace filing settings.** `issuing_entities` ([packages/db/src/schema/workspaces.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/db/src/schema/workspaces.ts#L152-L170)) needs tax office (`c_ufo` / `c_pracufo`), filing frequency (monthly vs quarterly), and data-box ID.
5. **Missing VAT treatments and evidence flags.** `VatTreatment` ([packages/domain/src/vocabulary.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/packages/domain/src/vocabulary.ts#L80-L87)) has no domestic-exempt or third-country-export value, expenses have no "tax document held" flag (§ 73 VAT Act), and no income-tax (DPFO) data model exists yet.
6. **No XML writer or SOAP client.** XML helpers in `packages/adapters/src/importers/xml.ts` are import-only. An EPO XML serializer belongs in `packages/adapters/src/epo/`, and any ISDS gateway/SOAP client belongs in `packages/adapters/src/isds/` behind a core port and a durable workflow in [apps/server/src/runtime/workflows.ts](file:///home/dev/.t3/worktrees/invoicarr/t3-133ba097-729a66934f804938/apps/server/src/runtime/workflows.ts).

---

## 4. Recommended roadmap and open questions

### Phased approach

1. **Phase 1: EPO XML generation + DIS+ handoff (high certainty, zero legal risk).**
   - Build `tax-filings` module with frozen period snapshots, lock-on-prepare, and workspace tax-office settings.
   - Generate XSD-valid `DPHDP3` (VAT return), `DPHKH1` (Kontrolní hlášení), and `DPHSHV` (Souhrnné hlášení) XML files.
   - Give the user a guided "Download XML & open MOJE daně / DIS+" flow. This matches Fakturoid and iDoklad and satisfies § 71(1) without touching credentials.
2. **Phase 2: In-app send via ISDS Sending Gateway (contingent on DIA answers).**
   - Once DIA supplies `OdesilaciBrana_ISDS.pdf` and confirms registration + § 18(2) legal effect, add a "Send via Datová schránka" button that pushes the EPO XML draft to ISDS for one-click user approval.
3. **Optional (separate from tax filing): BankID or MojeID sign-in.**
   - Only add if you want Czech eID sign-in to Kvitbit accounts themselves. Turn on `account.encryptOAuthTokens` in Better Auth first.

### Open items to verify with DIA / FS / counsel

- Retrieve `OdesilaciBrana_ISDS.pdf` and registration steps from DIA / ISDS support (the `/info/files/` links on `mojedatovaschranka.cz` returned a generic HTML wrapper, and `poradnaisds.cz` requires registration).
- Confirm with DIA and legal counsel whether a Sending Gateway filing approved by the user satisfies Act 300/2008 Sb. § 18(2) and Daňový řád § 71(1)(b), and what `dmAnnotation` and receipt format Finanční úřad expects for data-box tax filings.
- Obtain the direct XSD download URLs for `dphdp3_epo2.xsd`, `dphkh1_epo2.xsd`, `dphshv_epo2.xsd`, and `dpfdp7_epo2.xsd` (the structure pages on `adisspr.mfcr.cz` are JS-rendered and direct `.xsd` guesses returned HTML/400).
- Confirm with DIA whether a multi-tenant cloud SaaS can obtain an ISDS system certificate, and confirm that Act 300/2008 Sb. § 9(2) prohibits storing user ISDS passwords or Mobile key codes in the cloud.
- Check BankID / MojeID commercial pricing if eID login to Kvitbit itself is desired.
