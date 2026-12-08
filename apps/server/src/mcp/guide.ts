/**
 * Bundled `kvitbit://guide` static resource (`text/markdown`, section 6.7) and MCP server
 * `instructions` string (section 6.1).
 */
import { byLocale, type Locale, type Localized } from "@kvitbit/domain/contract";

export const MCP_SERVER_INSTRUCTIONS =
  "This MCP connection is bound to a single Kvitbit Workspace; no tool takes a workspaceId. " +
  "Read kvitbit://guide before drafting or issuing documents to understand Czech Tax Regimes, " +
  "VatTreatment values, the document lifecycle, and Document Lock. " +
  "Follow the confirmation instructions in each tool description. Tools that require confirmation " +
  "take a first call without confirm and return ConfirmationRequired. " +
  "Show summary.text to the user and only after explicit user approval call the same tool again " +
  "with identical arguments plus confirm: true and confirmationToken.";

const GUIDE_EN = `# Kvitbit MCP Guide

## Workspace binding
Every request runs inside the single Workspace bound to your OAuth grant. No tool accepts a \`workspaceId\`. Use \`get_workspace\` or \`kvitbit://workspace\` to inspect the active Issuing Entity, Tax Regime, bank accounts, and numbering series.

## Tax Regimes & VatTreatment
Never guess VAT percentages — Kvitbit computes Czech statutory rates from the document's tax point (\`taxableSupplyOn\`, or \`issuedOn\` for proformas) and each line's \`vatTreatment\`:

- **non_vat_payer**: Non-VAT payer (neplátce DPH). Lines use \`outside_scope\`; no VAT is charged and Payment Tax Documents are not issued.
- **vat_payer**: Czech VAT payer (plátce DPH). Choose per line:
  - \`standard\`: Czech standard VAT rate (21 %).
  - \`reduced\`: Czech reduced VAT rate (12 %).
  - \`exempt_intra_eu_goods\`: Exempt intra-EU supply of goods (0 %, requires EU buyer VAT ID).
  - \`reverse_charge\`: Domestic or EU reverse charge (0 %, customer self-assesses VAT).
  - \`outside_scope\`: Outside the scope of VAT (0 %).
- **identified_person**: Identified person (identifikovaná osoba). Domestic supplies are \`outside_scope\`; cross-border EU services/goods use \`reverse_charge\` or \`exempt_intra_eu_goods\`.

## Document Lifecycle
- **Draft** (\`status: "draft"\`): Editable via \`update_draft\`, no document number assigned yet.
- **Issued** (\`status: "issued"\`): Numbered from a gapless series. Cannot be edited via \`update_draft\` (returns \`Conflict{illegal_transition}\`); unlocked issued documents can be edited via \`edit_document\`.
- **Proforma -> Payment Tax Document -> Final Invoice**:
  1. Issue a \`proforma\` (not a tax document).
  2. Record payment with \`settle_proforma\` or \`record_payment\`. For a \`vat_payer\`, Kvitbit automatically issues a \`payment_tax_document\` (daňový doklad k přijaté platbě).
  3. Issue the Final Invoice with \`create_final_invoice\`, which deducts paid advances under §37a.
- **Credit Note**: Issue a full or partial correction against an issued Invoice or Payment Tax Document via \`create_credit_note\`.
- **Document Lock**: \`lock_document\` prevents further edits or cancellation.

## Two-step Preview and Confirm
Tools that assign a gapless document number or send email (\`issue_document\`, \`send_document\`, \`send_reminder\`, \`create_final_invoice\`, \`create_credit_note\`, and \`create_from_template\` with \`as: "issued"\`) work in two steps:
1. Call the tool **without** \`confirm\` / \`confirmationToken\`. Nothing is written. You receive \`ConfirmationRequired\` with \`summary.text\` and a 10-minute single-use \`confirmationToken\`.
2. Show \`summary.text\` to the user and get explicit approval.
3. Call the same tool again with the **exact same arguments** plus \`confirm: true\` and \`confirmationToken\`.

## Common IssueCodes
- \`request.malformed\`: Invalid field format or missing required field.
- \`vat.treatment_not_allowed_for_regime\`: Line \`vatTreatment\` does not match the Workspace's Tax Regime.
- \`document.no_bank_account_for_currency\`: Warning that no bank account matches the document currency.
- \`mcp.confirmation_required\`: Mixed \`confirm\` and \`confirmationToken\`.
- \`mcp.confirmation_invalid\`: Token is invalid or belongs to a different grant, user, Workspace, or tool.
- \`mcp.confirmation_mismatch\`: Arguments changed after the preview was shown.
- \`mcp.confirmation_expired\`: Token expired or was already consumed — preview again.
`;

const GUIDE_CS = `# Průvodce Kvitbit MCP

## Vazba na pracovní prostor
Každý požadavek běží v jednom pracovním prostoru navázaném na OAuth oprávnění. Žádný nástroj nepřijímá \`workspaceId\`. Použijte \`get_workspace\` nebo \`kvitbit://workspace\` pro zobrazení údajů výstavce, daňového režimu, bankovních účtů a číselných řad.

## Daňové režimy a VatTreatment
Neodhadujte sazby DPH — Kvitbit počítá zákonné české sazby z DUZP (\`taxableSupplyOn\`, u zálohové faktury \`issuedOn\`) a hodnoty \`vatTreatment\` na řádku:

- **non_vat_payer**: Neplátce DPH. Řádky používají \`outside_scope\`; DPH se neúčtuje a daňové doklady k platbě se nevystavují.
- **vat_payer**: Plátce DPH:
  - \`standard\`: Základní sazba DPH (21 %).
  - \`reduced\`: Snížená sazba DPH (12 %).
  - \`exempt_intra_eu_goods\`: Osvobozené dodání zboží do EU (0 %, vyžaduje DIČ odběratele v EU).
  - \`reverse_charge\`: Přenesená daňová povinnost (0 %).
  - \`outside_scope\`: Mimo předmět DPH (0 %).
- **identified_person**: Identifikovaná osoba. Tuzemská plnění jsou \`outside_scope\`; přeshraniční plnění v EU používají \`reverse_charge\` nebo \`exempt_intra_eu_goods\`.

## Životní cyklus dokladu
- **Koncept** (\`status: "draft"\`): Upravitelný přes \`update_draft\`, bez přiděleného čísla.
- **Vystavený doklad** (\`status: "issued"\`): Očíslovaný z bezmezerové řady. Nelze upravit přes \`update_draft\` (\`Conflict{illegal_transition}\`); neuzamčený vystavený doklad lze upravit přes \`edit_document\`.
- **Zálohová faktura -> Daňový doklad k platbě -> Konečná faktura**:
  1. Vystavte zálohovou fakturu (\`proforma\`).
  2. Zaevidujte platbu přes \`settle_proforma\` nebo \`record_payment\`. U plátce DPH se automaticky vystaví daňový doklad k platbě.
  3. Vystavte konečnou fakturu přes \`create_final_invoice\` s odpočtem záloh (§37a).
- **Opravný daňový doklad (dobropis)**: Vystavte přes \`create_credit_note\`.
- **Uzamčení dokladu**: \`lock_document\` brání dalším úpravám i stornu.

## Dvoukrokové potvrzení (náhled -> potvrzení)
Nástroje, které přidělují číslo dokladu nebo odesílají e-mail (\`issue_document\`, \`send_document\`, \`send_reminder\`, \`create_final_invoice\`, \`create_credit_note\` a \`create_from_template\` s \`as: "issued"\`), pracují ve dvou krocích:
1. Zavolejte nástroj **bez** \`confirm\` a \`confirmationToken\`. Nic se nezapíše; obdržíte \`ConfirmationRequired\` se \`summary.text\` a jednorázovým \`confirmationToken\` (platnost 10 minut).
2. Ukažte \`summary.text\` uživateli a získejte jeho výslovný souhlas.
3. Zavolejte stejný nástroj znovu se **stejnými argumenty** plus \`confirm: true\` a \`confirmationToken\`.

## Časté kódy chyb (IssueCode)
- \`request.malformed\`: Neplatný formát pole nebo chybějící povinné pole.
- \`vat.treatment_not_allowed_for_regime\`: Hodnota \`vatTreatment\` neodpovídá daňovému režimu pracovního prostoru.
- \`mcp.confirmation_required\`: Chybí \`confirm\` nebo \`confirmationToken\`.
- \`mcp.confirmation_invalid\`: Neplatný token nebo token pro jiný grant, uživatele, pracovní prostor či nástroj.
- \`mcp.confirmation_mismatch\`: Argumenty byly po zobrazení náhledu změněny.
- \`mcp.confirmation_expired\`: Token vypršel nebo byl již použit — vyžádejte nový náhled.
`;

const GUIDE_PL = `# Przewodnik po Kvitbit MCP

## Powiązanie z przestrzenią roboczą
Każde żądanie działa w jednej przestrzeni roboczej powiązanej z Twoją autoryzacją OAuth. Żadne narzędzie nie przyjmuje \`workspaceId\`. Użyj \`get_workspace\` lub \`kvitbit://workspace\`, aby sprawdzić aktywne dane firmy, status VAT, rachunki bankowe i serie numeracji.

## Statusy VAT i VatTreatment
Nigdy nie zgaduj stawek VAT — Kvitbit oblicza czeskie stawki ustawowe na podstawie daty sprzedaży dokumentu (\`taxableSupplyOn\`, a w przypadku faktur proforma \`issuedOn\`) oraz wartości \`vatTreatment\` każdej pozycji:

- **non_vat_payer**: Podatnik zwolniony z VAT (neplátce DPH). Pozycje używają \`outside_scope\`; VAT nie jest naliczany, a faktury zaliczkowe nie są wystawiane.
- **vat_payer**: Czeski czynny podatnik VAT (plátce DPH). Wybierz dla każdej pozycji:
  - \`standard\`: Czeska podstawowa stawka VAT (21%).
  - \`reduced\`: Czeska obniżona stawka VAT (12%).
  - \`exempt_intra_eu_goods\`: Zwolniona z VAT wewnątrzwspólnotowa dostawa towarów (0%, wymaga unijnego numeru VAT nabywcy).
  - \`reverse_charge\`: Krajowe lub unijne odwrotne obciążenie (0%, VAT rozlicza nabywca).
  - \`outside_scope\`: Poza zakresem VAT (0%).
- **identified_person**: Osoba zidentyfikowana do celów VAT (identifikovaná osoba). Dostawy krajowe są \`outside_scope\`; transgraniczne usługi i dostawy towarów w UE używają \`reverse_charge\` lub \`exempt_intra_eu_goods\`.

## Cykl życia dokumentu
- **Wersja robocza** (\`status: "draft"\`): Można ją edytować przez \`update_draft\`; nie ma jeszcze numeru dokumentu.
- **Wystawiony** (\`status: "issued"\`): Ma numer z serii numeracji bez luk. Nie można go edytować przez \`update_draft\` (zwraca \`Conflict{illegal_transition}\`); niezablokowane wystawione dokumenty można edytować przez \`edit_document\`.
- **Faktura proforma -> Faktura zaliczkowa -> Faktura końcowa**:
  1. Wystaw \`proforma\` (nie jest dokumentem podatkowym).
  2. Zarejestruj płatność przez \`settle_proforma\` lub \`record_payment\`. Dla \`vat_payer\` Kvitbit automatycznie wystawia \`payment_tax_document\`, czyli fakturę zaliczkową (daňový doklad k přijaté platbě).
  3. Wystaw fakturę końcową przez \`create_final_invoice\`; odlicza ona zapłacone zaliczki zgodnie z §37a.
- **Faktura korygująca**: Wystaw pełną lub częściową korektę wystawionej faktury lub faktury zaliczkowej przez \`create_credit_note\`.
- **Blokada dokumentu**: \`lock_document\` uniemożliwia dalszą edycję i anulowanie.

## Dwuetapowy podgląd i potwierdzenie
Narzędzia, które nadają numer z serii bez luk lub wysyłają e-mail (\`issue_document\`, \`send_document\`, \`send_reminder\`, \`create_final_invoice\`, \`create_credit_note\` oraz \`create_from_template\` z \`as: "issued"\`), działają w dwóch krokach:
1. Wywołaj narzędzie **bez** \`confirm\` / \`confirmationToken\`. Nic nie zostaje zapisane. Otrzymasz \`ConfirmationRequired\` z \`summary.text\` i jednorazowym \`confirmationToken\` ważnym 10 minut.
2. Pokaż \`summary.text\` użytkownikowi i uzyskaj jego wyraźną zgodę.
3. Wywołaj to samo narzędzie ponownie z **dokładnie tymi samymi argumentami** oraz \`confirm: true\` i \`confirmationToken\`.

## Częste kody błędów (IssueCode)
- \`request.malformed\`: Nieprawidłowy format pola lub brak wymaganego pola.
- \`vat.treatment_not_allowed_for_regime\`: \`vatTreatment\` pozycji nie pasuje do statusu VAT przestrzeni roboczej.
- \`document.no_bank_account_for_currency\`: Ostrzeżenie, że żaden rachunek bankowy nie pasuje do waluty dokumentu.
- \`mcp.confirmation_required\`: Podano tylko jedno z pól \`confirm\` i \`confirmationToken\`.
- \`mcp.confirmation_invalid\`: Token jest nieprawidłowy albo należy do innej autoryzacji, innego użytkownika, innej przestrzeni roboczej lub innego narzędzia.
- \`mcp.confirmation_mismatch\`: Argumenty zmieniły się po wyświetleniu podglądu.
- \`mcp.confirmation_expired\`: Token wygasł lub został już użyty — wygeneruj podgląd ponownie.
`;

const GUIDE_SK = `# Sprievodca Kvitbit MCP

## Väzba na pracovný priestor
Každá požiadavka beží v jednom pracovnom priestore naviazanom na vaše oprávnenie OAuth. Žiadny nástroj neprijíma \`workspaceId\`. Na zobrazenie aktívnych údajov o firme, daňového režimu, bankových účtov a číselných radov použite \`get_workspace\` alebo \`kvitbit://workspace\`.

## Daňové režimy a VatTreatment
Neodhadujte sadzby DPH — Kvitbit počíta zákonné české sadzby z dátumu dodania dokladu (\`taxableSupplyOn\`, pri zálohových faktúrach \`issuedOn\`) a z hodnoty \`vatTreatment\` každej položky:

- **non_vat_payer**: Neplatiteľ DPH. Položky používajú \`outside_scope\`; DPH sa neúčtuje a daňové doklady k prijatej platbe sa nevystavujú.
- **vat_payer**: Český platiteľ DPH. Pre každú položku vyberte:
  - \`standard\`: Česká základná sadzba DPH (21 %).
  - \`reduced\`: Česká znížená sadzba DPH (12 %).
  - \`exempt_intra_eu_goods\`: Oslobodené dodanie tovaru do iného členského štátu EÚ (0 %, vyžaduje IČ DPH odberateľa v EÚ).
  - \`reverse_charge\`: Tuzemské alebo únijné prenesenie daňovej povinnosti (0 %, DPH priznáva odberateľ).
  - \`outside_scope\`: Mimo predmetu DPH (0 %).
- **identified_person**: Identifikovaná osoba. Tuzemské plnenia sú \`outside_scope\`; cezhraničné služby a tovar v rámci EÚ používajú \`reverse_charge\` alebo \`exempt_intra_eu_goods\`.

## Životný cyklus dokladu
- **Koncept** (\`status: "draft"\`): Dá sa upraviť cez \`update_draft\`, zatiaľ nemá pridelené číslo.
- **Vystavený doklad** (\`status: "issued"\`): Očíslovaný z číselného radu bez medzier. Nedá sa upraviť cez \`update_draft\` (vráti \`Conflict{illegal_transition}\`); neuzamknutý vystavený doklad možno upraviť cez \`edit_document\`.
- **Zálohová faktúra -> Daňový doklad k prijatej platbe -> Vyúčtovacia faktúra**:
  1. Vystavte zálohovú faktúru (\`proforma\`), ktorá nie je daňovým dokladom.
  2. Zaevidujte platbu cez \`settle_proforma\` alebo \`record_payment\`. Pri platiteľovi DPH (\`vat_payer\`) Kvitbit automaticky vystaví daňový doklad k prijatej platbe (\`payment_tax_document\`).
  3. Vystavte vyúčtovaciu faktúru cez \`create_final_invoice\`, ktorá odpočíta uhradené zálohy podľa §37a.
- **Opravný daňový doklad**: Úplnú alebo čiastočnú opravu vystavenej faktúry alebo daňového dokladu k prijatej platbe vystavte cez \`create_credit_note\`.
- **Uzamknutie dokladu**: \`lock_document\` bráni ďalším úpravám aj stornovaniu.

## Dvojkrokový náhľad a potvrdenie
Nástroje, ktoré prideľujú číslo dokladu z radu bez medzier alebo odosielajú e-mail (\`issue_document\`, \`send_document\`, \`send_reminder\`, \`create_final_invoice\`, \`create_credit_note\` a \`create_from_template\` s \`as: "issued"\`), pracujú v dvoch krokoch:
1. Zavolajte nástroj **bez** \`confirm\` a \`confirmationToken\`. Nič sa nezapíše. Dostanete \`ConfirmationRequired\` so \`summary.text\` a jednorazovým \`confirmationToken\` s platnosťou 10 minút.
2. Ukážte \`summary.text\` používateľovi a získajte jeho výslovný súhlas.
3. Zavolajte ten istý nástroj znova s **presne rovnakými argumentmi** a navyše s \`confirm: true\` a \`confirmationToken\`.

## Časté kódy chýb (IssueCode)
- \`request.malformed\`: Neplatný formát poľa alebo chýbajúce povinné pole.
- \`vat.treatment_not_allowed_for_regime\`: Hodnota \`vatTreatment\` položky nezodpovedá daňovému režimu pracovného priestoru.
- \`document.no_bank_account_for_currency\`: Upozornenie, že mene dokladu nezodpovedá žiadny bankový účet.
- \`mcp.confirmation_required\`: Je zadané iba jedno z polí \`confirm\` a \`confirmationToken\`.
- \`mcp.confirmation_invalid\`: Token je neplatný alebo patrí inému oprávneniu, používateľovi, pracovnému priestoru či nástroju.
- \`mcp.confirmation_mismatch\`: Argumenty sa po zobrazení náhľadu zmenili.
- \`mcp.confirmation_expired\`: Platnosť tokenu vypršala alebo už bol použitý — vyžiadajte si nový náhľad.
`;

const GUIDE_UK = `# Посібник з Kvitbit MCP

## Прив’язка до робочого простору
Кожен запит виконується в одному робочому просторі, прив’язаному до вашого дозволу OAuth. Жоден інструмент не приймає \`workspaceId\`. Щоб переглянути активні реквізити компанії, податковий режим, банківські рахунки та серії нумерації, використовуйте \`get_workspace\` або \`kvitbit://workspace\`.

## Податкові режими та VatTreatment
Ніколи не вгадуйте ставки ПДВ — Kvitbit обчислює чеські законодавчі ставки за датою оподатковуваної поставки документа (\`taxableSupplyOn\`, а для рахунків-проформ — \`issuedOn\`) і значенням \`vatTreatment\` кожної позиції:

- **non_vat_payer**: Неплатник ПДВ (neplátce DPH). Позиції використовують \`outside_scope\`; ПДВ не нараховується, а податкові документи до отриманого платежу не виставляються.
- **vat_payer**: Чеський платник ПДВ (plátce DPH). Виберіть для кожної позиції:
  - \`standard\`: Чеська базова ставка ПДВ (21 %).
  - \`reduced\`: Чеська знижена ставка ПДВ (12 %).
  - \`exempt_intra_eu_goods\`: Звільнене від ПДВ постачання товарів у межах ЄС (0 %, потрібен номер платника ПДВ покупця в ЄС).
  - \`reverse_charge\`: Внутрішнє або європейське зворотне оподаткування (0 %, ПДВ нараховує сам клієнт).
  - \`outside_scope\`: Поза сферою дії ПДВ (0 %).
- **identified_person**: Ідентифікована особа (identifikovaná osoba). Внутрішні поставки мають \`outside_scope\`; для транскордонних послуг і товарів у ЄС використовуйте \`reverse_charge\` або \`exempt_intra_eu_goods\`.

## Життєвий цикл документа
- **Чернетка** (\`status: "draft"\`): Можна редагувати через \`update_draft\`, номер документа ще не присвоєно.
- **Виставлено** (\`status: "issued"\`): Має номер із серії нумерації без пропусків. Не редагується через \`update_draft\` (повертає \`Conflict{illegal_transition}\`); незаблоковані виставлені документи можна редагувати через \`edit_document\`.
- **Рахунок-проформа -> Податковий документ до отриманого платежу -> Підсумковий рахунок**:
  1. Виставте \`proforma\` (це не податковий документ).
  2. Запишіть платіж через \`settle_proforma\` або \`record_payment\`. Для \`vat_payer\` Kvitbit автоматично виставляє \`payment_tax_document\` (daňový doklad k přijaté platbě).
  3. Виставте підсумковий рахунок через \`create_final_invoice\`: він вираховує сплачені аванси згідно з §37a.
- **Коригувальний податковий документ**: Виставте повне або часткове коригування до виставленого рахунку чи податкового документа до отриманого платежу через \`create_credit_note\`.
- **Блокування документа**: \`lock_document\` забороняє подальше редагування та скасування.

## Двокроковий попередній перегляд і підтвердження
Інструменти, які присвоюють номер із серії без пропусків або надсилають електронні листи (\`issue_document\`, \`send_document\`, \`send_reminder\`, \`create_final_invoice\`, \`create_credit_note\` і \`create_from_template\` з \`as: "issued"\`), працюють у два кроки:
1. Викличте інструмент **без** \`confirm\` / \`confirmationToken\`. Нічого не записується. Ви отримаєте \`ConfirmationRequired\` із \`summary.text\` та одноразовим \`confirmationToken\`, дійсним 10 хвилин.
2. Покажіть \`summary.text\` користувачеві й отримайте його явну згоду.
3. Знову викличте той самий інструмент із **точно тими самими аргументами**, додавши \`confirm: true\` і \`confirmationToken\`.

## Поширені коди помилок (IssueCode)
- \`request.malformed\`: Некоректний формат поля або відсутнє обов’язкове поле.
- \`vat.treatment_not_allowed_for_regime\`: \`vatTreatment\` позиції не відповідає податковому режиму робочого простору.
- \`document.no_bank_account_for_currency\`: Попередження: жоден банківський рахунок не відповідає валюті документа.
- \`mcp.confirmation_required\`: Передано лише одне з полів \`confirm\` і \`confirmationToken\`.
- \`mcp.confirmation_invalid\`: Токен недійсний або належить іншому дозволу, користувачеві, робочому простору чи інструменту.
- \`mcp.confirmation_mismatch\`: Аргументи змінилися після показу попереднього перегляду.
- \`mcp.confirmation_expired\`: Термін дії токена минув або його вже використано — запитайте попередній перегляд знову.
`;

const GUIDE_VI = `# Hướng dẫn Kvitbit MCP

## Liên kết với không gian làm việc
Mọi yêu cầu đều chạy trong một không gian làm việc duy nhất được liên kết với quyền OAuth bạn đã cấp. Không công cụ nào nhận \`workspaceId\`. Dùng \`get_workspace\` hoặc \`kvitbit://workspace\` để xem thông tin doanh nghiệp đang dùng, chế độ thuế, tài khoản ngân hàng và dãy đánh số.

## Chế độ thuế và VatTreatment
Đừng bao giờ tự đoán thuế suất GTGT — Kvitbit tính thuế suất theo luật định của Séc dựa trên ngày chịu thuế của chứng từ (\`taxableSupplyOn\`, hoặc \`issuedOn\` đối với hóa đơn chiếu lệ) và giá trị \`vatTreatment\` của từng mục:

- **non_vat_payer**: Không phải đối tượng nộp thuế GTGT (neplátce DPH). Các mục dùng \`outside_scope\`; không tính thuế GTGT và không phát hành chứng từ thuế cho khoản thanh toán.
- **vat_payer**: Đối tượng nộp thuế GTGT tại Séc (plátce DPH). Chọn cho từng mục:
  - \`standard\`: Thuế suất GTGT tiêu chuẩn của Séc (21%).
  - \`reduced\`: Thuế suất GTGT giảm của Séc (12%).
  - \`exempt_intra_eu_goods\`: Cung cấp hàng hóa trong nội khối EU được miễn thuế (0%, yêu cầu mã số thuế GTGT EU của bên mua).
  - \`reverse_charge\`: Bên mua kê khai và nộp thuế, trong nước hoặc trong EU (0%, khách hàng tự kê khai thuế GTGT).
  - \`outside_scope\`: Không thuộc đối tượng chịu thuế GTGT (0%).
- **identified_person**: Người được định danh (identifikovaná osoba). Giao dịch trong nước dùng \`outside_scope\`; dịch vụ và hàng hóa xuyên biên giới trong EU dùng \`reverse_charge\` hoặc \`exempt_intra_eu_goods\`.

## Vòng đời chứng từ
- **Bản nháp** (\`status: "draft"\`): Có thể chỉnh sửa qua \`update_draft\`, chưa được cấp số chứng từ.
- **Đã phát hành** (\`status: "issued"\`): Được đánh số từ một dãy liên tục, không có khoảng trống. Không thể chỉnh sửa qua \`update_draft\` (trả về \`Conflict{illegal_transition}\`); chứng từ đã phát hành nhưng chưa bị khóa có thể chỉnh sửa qua \`edit_document\`.
- **Hóa đơn chiếu lệ -> Chứng từ thuế cho khoản thanh toán -> Hóa đơn quyết toán**:
  1. Phát hành \`proforma\` (không phải chứng từ thuế).
  2. Ghi nhận thanh toán bằng \`settle_proforma\` hoặc \`record_payment\`. Với \`vat_payer\`, Kvitbit tự động phát hành \`payment_tax_document\` (daňový doklad k přijaté platbě).
  3. Phát hành hóa đơn quyết toán bằng \`create_final_invoice\`; hóa đơn này khấu trừ các khoản tạm ứng đã thanh toán theo §37a.
- **Hóa đơn điều chỉnh**: Dùng \`create_credit_note\` để phát hành bản điều chỉnh toàn bộ hoặc một phần cho hóa đơn hoặc chứng từ thuế cho khoản thanh toán đã phát hành.
- **Khóa chứng từ**: \`lock_document\` ngăn mọi chỉnh sửa hoặc hủy về sau.

## Xem trước và xác nhận hai bước
Các công cụ cấp số chứng từ từ dãy liên tục hoặc gửi email (\`issue_document\`, \`send_document\`, \`send_reminder\`, \`create_final_invoice\`, \`create_credit_note\` và \`create_from_template\` với \`as: "issued"\`) hoạt động theo hai bước:
1. Gọi công cụ **không kèm** \`confirm\` / \`confirmationToken\`. Không có gì được ghi lại. Bạn nhận được \`ConfirmationRequired\` với \`summary.text\` và một \`confirmationToken\` dùng một lần, có hiệu lực 10 phút.
2. Hiển thị \`summary.text\` cho người dùng và xin sự đồng ý rõ ràng.
3. Gọi lại đúng công cụ đó với **chính xác các đối số như trước**, kèm \`confirm: true\` và \`confirmationToken\`.

## Các IssueCode thường gặp
- \`request.malformed\`: Định dạng trường không hợp lệ hoặc thiếu trường bắt buộc.
- \`vat.treatment_not_allowed_for_regime\`: \`vatTreatment\` của mục không phù hợp với chế độ thuế của không gian làm việc.
- \`document.no_bank_account_for_currency\`: Cảnh báo rằng không có tài khoản ngân hàng nào khớp với đơn vị tiền tệ của chứng từ.
- \`mcp.confirmation_required\`: Chỉ cung cấp một trong hai trường \`confirm\` và \`confirmationToken\`.
- \`mcp.confirmation_invalid\`: Token không hợp lệ hoặc thuộc về một lượt cấp quyền, người dùng, không gian làm việc hay công cụ khác.
- \`mcp.confirmation_mismatch\`: Các đối số đã thay đổi sau khi hiển thị bản xem trước.
- \`mcp.confirmation_expired\`: Token đã hết hạn hoặc đã được sử dụng — hãy xem trước lại.
`;

const GUIDES: Localized<string> = {
  cs: GUIDE_CS,
  en: GUIDE_EN,
  pl: GUIDE_PL,
  sk: GUIDE_SK,
  uk: GUIDE_UK,
  vi: GUIDE_VI,
};

export const guideMarkdown = (locale: Locale): string => byLocale(locale, GUIDES);
