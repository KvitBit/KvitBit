/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Subscription, UiSchema } from "@effect/ui";
/**
 * Screen 10 — Document Editor (Draft & Issued-edit): split-screen editor with VAT/FX preview
 * via @kvitbit/ui-port ViewModels.calculate, Tax Regime variants, ARES quick-add contact,
 * Quick Template start, line items add/remove/reorder, Document->Contact->Workspace->Default
 * override badges, and save draft / issue / save issued edit flows.
 */
import {
  BankAccountId,
  ContactId,
  CurrencyCode,
  DocumentId,
  DocumentInput,
  DocumentPatch,
  DocumentView,
  FxRateView,
  ISO_CURRENCY_OPTIONS,
  type IsoDate,
  type LineInput,
  Locale,
  NumberingSeriesId,
  NumberingSeriesView,
  PriceListItemId,
  type TaxRegime,
  TemplateId,
  type VatTreatment,
  type WorkspaceId,
} from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Api, Format, I18n, ViewModels } from "@kvitbit/ui-port";
import {
  DraftPatch,
  type LocalChange,
  LocalStore,
  pendingDraftInput,
} from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import type * as Types from "effect/Types";
import { renderSVG } from "uqr";
import {
  cachedGet,
  Failure,
  failureFromUnknown,
  failureOf,
  lookupStrict,
  type PageServices,
  queuedWrite,
} from "../../app/api";
import { type PageCommand, apiCommand as storeCommand } from "../../app/commands";
import { EditReviewFlow, ReviewAction, ReviewState } from "../../app/edit-review";
import { InlineReview } from "../../app/edit-review-view";
import { type Copy, copy, textOf, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import { localCacheChanges } from "../../app/local-cache-subscription";
import { localeOptions } from "../../app/locales";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import { PendingEdit, pendingEdits, pendingFor, pendingLabels } from "../../app/pending";
import * as Remote from "../../app/remote";
import { encodeForm } from "../../app/review-form";
import { href } from "../../app/routing";
import { type Markup, svgImage } from "../../ui/html";
import {
  Amount,
  Badge,
  Banner,
  Button,
  Card,
  CardTitle,
  Checkbox,
  Input,
  LinkButton,
  Mono,
  Page,
  PageHeader,
  PendingBadge,
  Segmented,
  Select,
  SelectField,
  Separator,
  TextArea,
  TextField,
} from "../../ui/kit";
import { UiInput } from "../../ui/sdk";
import { SkeletonDocumentEditorForm } from "../../ui/skeletons";
import { cn, ui } from "../../ui/styles";
import {
  addDaysIso,
  apiCommand,
  BankAccountData,
  ContactOptionData,
  canRole,
  clearableSourceBadge,
  decimalToInput,
  delayCommand,
  fmtDate,
  fmtMoney,
  fmtNum,
  fmtVatRate,
  getStrict,
  idempotencyHeaders,
  ifMatch,
  isIsoDateString,
  listStrict,
  mintRequestKeyCommand,
  PriceListOptionData,
  parseDecimalText,
  preserveRequestKey,
  readBankAccounts,
  readContact,
  readContactSnapshot,
  readContacts,
  readLines,
  readPriceList,
  readTemplates,
  readWorkspaceInfo,
  sharedCopy,
  sourceBadge,
  TemplateViewData,
  todayPrague,
  WorkspaceInfoData,
} from "./shared";

export const Route = Schema.Union([RouteCases.DocumentNew, RouteCases.DocumentEdit]);
export type Route = typeof Route.Type;

const CopyTable: Copy<
  | "newInvoiceTitle"
  | "newProformaTitle"
  | "editDraftTitle"
  | "editIssuedTitle"
  | "subtitle"
  | "backToList"
  | "saveDraft"
  | "issue"
  | "saveChanges"
  | "quickTemplate"
  | "quickTemplateNone"
  | "sectionCustomer"
  | "customerLabel"
  | "customerPlaceholder"
  | "aresToggle"
  | "aresIcoLabel"
  | "aresIcoPlaceholder"
  | "aresLookup"
  | "aresAdded"
  | "sectionDates"
  | "issuedOn"
  | "taxableSupplyOn"
  | "dueDays"
  | "dueDateHint"
  | "dueDate"
  | "dueDaysHint"
  | "dueModeLabel"
  | "dueModeDays"
  | "dueModeDate"
  | "sectionBilling"
  | "currency"
  | "language"
  | "paymentMethod"
  | "series"
  | "seriesDefault"
  | "bankAccount"
  | "bankAccountAuto"
  | "variableSymbol"
  | "variableSymbolRetained"
  | "orderNumber"
  | "numberOverride"
  | "refreshParties"
  | "pricesIncludeVat"
  | "fxSection"
  | "fxManualToggle"
  | "fxRate"
  | "fxQuantity"
  | "fxCnbNote"
  | "sectionLines"
  | "addFromPriceList"
  | "addLine"
  | "lineDesc"
  | "lineQty"
  | "lineUnit"
  | "linePrice"
  | "lineVat"
  | "moveUp"
  | "moveDown"
  | "removeLine"
  | "noteLabel"
  | "previewTitle"
  | "vatSummaryTitle"
  | "vatColRate"
  | "vatColBase"
  | "vatColVat"
  | "vatColTotal"
  | "netTotal"
  | "vatTotal"
  | "roundingAdj"
  | "grandTotal"
  | "vatCzkTotal"
  | "regimeNonVat"
  | "regimeIdentified"
  | "savingDraft"
  | "draftSaved"
  | "issueNeedsSync"
  | "draftSynced"
  | "waitForSync"
  | "changedElsewhere"
  | "openDocuments"
  | "reloadRevision"
  | "reviewRevision"
  | "changedFields"
  | "readOnly"
  | "previewQr"
  | "needContact"
  | "unavailableLookup"
  | "templatesUnavailable"
  | "needLines"
  | "clearOverride"
  | "draftPreviewNumber"
> = {
  cs: {
    newInvoiceTitle: "Nová faktura",
    newProformaTitle: "Nová zálohová faktura",
    editDraftTitle: "Upravit koncept",
    editIssuedTitle: "Upravit vystavený doklad",
    subtitle: "Vyplňte údaje dokladu a zkontrolujte souhrn vpravo",
    backToList: "Zpět na doklady",
    saveDraft: "Uložit koncept",
    issue: "Vystavit doklad",
    saveChanges: "Uložit změny",
    quickTemplate: "Začít ze šablony",
    quickTemplateNone: "Bez šablony",
    sectionCustomer: "Odběratel",
    customerLabel: "Vyberte odběratele",
    customerPlaceholder: "— Vyberte kontakt —",
    aresToggle: "Přidat přes IČO (ARES)",
    aresIcoLabel: "IČO (8 číslic)",
    aresIcoPlaceholder: "27082440",
    aresLookup: "Vyhledat a přidat",
    aresAdded: "Kontakt načten z ARES.",
    sectionDates: "Data a splatnost",
    issuedOn: "Datum vystavení",
    taxableSupplyOn: "DUZP",
    dueDays: "Splatnost (dny)",
    dueDateHint: "Datum splatnosti: {date}",
    dueDate: "Datum splatnosti",
    dueDaysHint: "Splatnost {days} dní",
    dueModeLabel: "Zadat splatnost jako",
    dueModeDays: "Dny",
    dueModeDate: "Datum",
    sectionBilling: "Fakturační údaje",
    currency: "Měna",
    language: "Jazyk dokladu",
    paymentMethod: "Způsob úhrady",
    series: "Číselná řada",
    seriesDefault: "Výchozí řada",
    bankAccount: "Bankovní účet",
    bankAccountAuto: "Automaticky dle měny",
    variableSymbol: "Variabilní symbol",
    variableSymbolRetained:
      "Uložený variabilní symbol {symbol} nelze vymazat. Zadejte jej znovu nebo jej nahraďte.",
    orderNumber: "Číslo objednávky",
    numberOverride: "Číslo dokladu (úprava)",
    refreshParties: "Aktualizovat údaje vystavitele a odběratele",
    pricesIncludeVat: "Ceny jsou včetně DPH",
    fxSection: "Kurz cizí měny",
    fxManualToggle: "Zadat vlastní kurz",
    fxRate: "Kurz (Kč)",
    fxQuantity: "Množství měny",
    fxCnbNote: "Kurz ČNB ze dne {date}: {qty} {cur} = {rate} Kč",
    sectionLines: "Položky dokladu",
    addFromPriceList: "Přidat z ceníku…",
    addLine: "Přidat položku",
    lineDesc: "Popis",
    lineQty: "Množství",
    lineUnit: "Jedn.",
    linePrice: "Cena / j.",
    lineVat: "DPH",
    moveUp: "Nahoru",
    moveDown: "Dolů",
    removeLine: "Odstranit",
    noteLabel: "Poznámka na dokladu",
    previewTitle: "Náhled faktury",
    vatSummaryTitle: "Rekapitulace DPH",
    vatColRate: "Sazba",
    vatColBase: "Základ",
    vatColVat: "DPH",
    vatColTotal: "Celkem s DPH",
    netTotal: "Celkem bez DPH",
    vatTotal: "DPH celkem",
    roundingAdj: "Zaokrouhlení",
    grandTotal: "Celkem k úhradě",
    vatCzkTotal: "DPH v CZK",
    regimeNonVat: "Neplátce DPH — doklad neobsahuje DPH.",
    regimeIdentified: "Identifikovaná osoba — u tuzemských plnění se DPH neúčtuje.",
    savingDraft: "Ukládání konceptu…",
    draftSaved: "Koncept uložen.",
    issueNeedsSync: "Koncept je uložen v zařízení. Vystavit ho půjde po synchronizaci.",
    draftSynced:
      "Tento editor už koncept neuloží: synchronizoval se, nebo byl zahozen. Pokračujte v seznamu dokladů.",
    waitForSync:
      "Koncept má z dřívějška změny čekající na synchronizaci. Uložit ho půjde až po jejich odeslání.",
    changedElsewhere:
      "Koncept se mezitím změnil jinde. Načtěte aktuální verzi a zkontrolujte své úpravy.",
    openDocuments: "Otevřít seznam dokladů",
    reloadRevision: "Načíst aktuální verzi",
    reviewRevision: "Zkontrolujte své úpravy před uložením do aktuální verze.",
    changedFields: "Změny v aktuální verzi",
    readOnly: "Tento doklad zde nelze upravit.",
    previewQr: "Platební QR kód",
    needContact: "Vyberte prosím odběratele.",
    unavailableLookup: "Uložená možnost není dostupná. Vyberte jinou.",
    templatesUnavailable: "Šablony nejsou v tomto režimu dostupné.",
    needLines: "Přidejte alespoň jednu položku s popisem a cenou.",
    clearOverride: "Obnovit výchozí",
    draftPreviewNumber: "KONCEPT",
  },
  en: {
    newInvoiceTitle: "New invoice",
    newProformaTitle: "New proforma",
    editDraftTitle: "Edit draft",
    editIssuedTitle: "Edit issued document",
    subtitle: "Fill in document details and check the summary on the right",
    backToList: "Back to documents",
    saveDraft: "Save draft",
    issue: "Issue document",
    saveChanges: "Save changes",
    quickTemplate: "Start from template",
    quickTemplateNone: "No template",
    sectionCustomer: "Customer",
    customerLabel: "Select customer",
    customerPlaceholder: "— Select contact —",
    aresToggle: "Quick-add by IČO (ARES)",
    aresIcoLabel: "IČO (8 digits)",
    aresIcoPlaceholder: "27082440",
    aresLookup: "Lookup and add",
    aresAdded: "Contact added from ARES.",
    sectionDates: "Dates and due term",
    issuedOn: "Issue date",
    taxableSupplyOn: "Tax point (DUZP)",
    dueDays: "Due days",
    dueDateHint: "Due date: {date}",
    dueDate: "Due date",
    dueDaysHint: "Due in {days} days",
    dueModeLabel: "Enter due term as",
    dueModeDays: "Days",
    dueModeDate: "Date",
    sectionBilling: "Billing details",
    currency: "Currency",
    language: "Document language",
    paymentMethod: "Payment method",
    series: "Numbering series",
    seriesDefault: "Default series",
    bankAccount: "Bank account",
    bankAccountAuto: "Automatic by currency",
    variableSymbol: "Variable symbol",
    variableSymbolRetained:
      "The saved variable symbol {symbol} cannot be cleared. Enter it again or replace it.",
    orderNumber: "Order number",
    numberOverride: "Document number override",
    refreshParties: "Refresh issuer and customer particulars",
    pricesIncludeVat: "Prices include VAT",
    fxSection: "Foreign currency exchange rate",
    fxManualToggle: "Use manual rate",
    fxRate: "Rate (CZK)",
    fxQuantity: "Currency units",
    fxCnbNote: "CNB rate on {date}: {qty} {cur} = {rate} CZK",
    sectionLines: "Line items",
    addFromPriceList: "Add from price list…",
    addLine: "Add line",
    lineDesc: "Description",
    lineQty: "Qty",
    lineUnit: "Unit",
    linePrice: "Unit price",
    lineVat: "VAT",
    moveUp: "Up",
    moveDown: "Down",
    removeLine: "Remove",
    noteLabel: "Printed note",
    previewTitle: "Invoice preview",
    vatSummaryTitle: "VAT summary",
    vatColRate: "Rate",
    vatColBase: "Base",
    vatColVat: "VAT",
    vatColTotal: "Total incl. VAT",
    netTotal: "Subtotal (excl. VAT)",
    vatTotal: "Total VAT",
    roundingAdj: "Rounding",
    grandTotal: "Amount due",
    vatCzkTotal: "VAT in CZK",
    regimeNonVat: "Non-VAT payer — no VAT is charged on this document.",
    regimeIdentified: "Identified person — domestic supplies carry no VAT.",
    savingDraft: "Saving draft…",
    draftSaved: "Draft saved.",
    issueNeedsSync: "The draft is saved on this device. You can issue it once it syncs.",
    draftSynced:
      "This editor can no longer save the draft: it has synced or was discarded. Continue from the documents list.",
    waitForSync:
      "This draft has earlier changes waiting to sync. You can save it once they are sent.",
    changedElsewhere:
      "The draft changed elsewhere meanwhile. Load the latest version and review your edits.",
    openDocuments: "Open documents list",
    reloadRevision: "Reload latest version",
    reviewRevision: "Review your edits before saving them to the latest version.",
    changedFields: "Changes in the latest version",
    readOnly: "This document cannot be edited here.",
    previewQr: "Payment QR code",
    needContact: "Please select a customer.",
    unavailableLookup: "This saved option is unavailable. Choose another.",
    templatesUnavailable: "Templates are unavailable in this mode.",
    needLines: "Add at least one line item with a description and price.",
    clearOverride: "Reset to default",
    draftPreviewNumber: "DRAFT",
  },
  pl: {
    issueNeedsSync:
      "Wersja robocza jest zapisana na tym urządzeniu. Wystawisz ją po synchronizacji.",
    draftSynced:
      "Ten edytor nie może już zapisać wersji roboczej: została zsynchronizowana lub odrzucona. Kontynuuj z listy dokumentów.",
    waitForSync:
      "Ta wersja robocza ma wcześniejsze zmiany oczekujące na synchronizację. Zapiszesz ją, gdy zostaną wysłane.",
    changedElsewhere:
      "Wersja robocza została w międzyczasie zmieniona gdzie indziej. Wczytaj najnowszą wersję i sprawdź swoje zmiany.",
    openDocuments: "Otwórz listę dokumentów",
    newInvoiceTitle: "Nowa faktura",
    newProformaTitle: "Nowa faktura proforma",
    editDraftTitle: "Edytuj wersję roboczą",
    editIssuedTitle: "Edytuj wystawiony dokument",
    subtitle: "Uzupełnij dane dokumentu i sprawdź podsumowanie po prawej",
    backToList: "Wróć do dokumentów",
    saveDraft: "Zapisz wersję roboczą",
    issue: "Wystaw dokument",
    saveChanges: "Zapisz zmiany",
    quickTemplate: "Zacznij od szablonu",
    quickTemplateNone: "Bez szablonu",
    sectionCustomer: "Nabywca",
    customerLabel: "Wybierz nabywcę",
    customerPlaceholder: "— Wybierz kontakt —",
    aresToggle: "Dodaj przez IČO (ARES)",
    aresIcoLabel: "IČO (8 cyfr)",
    aresIcoPlaceholder: "27082440",
    aresLookup: "Wyszukaj i dodaj",
    aresAdded: "Kontakt dodany z ARES.",
    sectionDates: "Daty i termin płatności",
    issuedOn: "Data wystawienia",
    taxableSupplyOn: "Data sprzedaży (DUZP)",
    dueDays: "Termin płatności (dni)",
    dueDateHint: "Termin płatności: {date}",
    dueDate: "Termin płatności",
    dueDaysHint: "Płatne w ciągu {days} dni",
    dueModeLabel: "Podaj termin płatności jako",
    dueModeDays: "Dni",
    dueModeDate: "Data",
    sectionBilling: "Dane rozliczeniowe",
    currency: "Waluta",
    language: "Język dokumentu",
    paymentMethod: "Metoda płatności",
    series: "Seria numeracji",
    seriesDefault: "Domyślna seria",
    bankAccount: "Rachunek bankowy",
    bankAccountAuto: "Automatycznie według waluty",
    variableSymbol: "Symbol zmienny",
    variableSymbolRetained:
      "Zapisanego symbolu zmiennego {symbol} nie można usunąć. Wpisz go ponownie lub zastąp innym.",
    orderNumber: "Numer zamówienia",
    numberOverride: "Własny numer dokumentu",
    refreshParties: "Zaktualizuj dane sprzedawcy i nabywcy",
    pricesIncludeVat: "Ceny zawierają VAT",
    fxSection: "Kurs wymiany waluty obcej",
    fxManualToggle: "Wpisz kurs ręcznie",
    fxRate: "Kurs (CZK)",
    fxQuantity: "Liczba jednostek",
    fxCnbNote: "Kurs ČNB z dnia {date}: {qty} {cur} = {rate} CZK",
    sectionLines: "Pozycje dokumentu",
    addFromPriceList: "Dodaj z cennika…",
    addLine: "Dodaj pozycję",
    lineDesc: "Opis",
    lineQty: "Ilość",
    lineUnit: "J.m.",
    linePrice: "Cena jedn.",
    lineVat: "VAT",
    moveUp: "W górę",
    moveDown: "W dół",
    removeLine: "Usuń",
    noteLabel: "Uwagi na dokumencie",
    previewTitle: "Podgląd faktury",
    vatSummaryTitle: "Zestawienie VAT",
    vatColRate: "Stawka",
    vatColBase: "Podstawa",
    vatColVat: "VAT",
    vatColTotal: "Razem brutto",
    netTotal: "Razem netto",
    vatTotal: "VAT razem",
    roundingAdj: "Zaokrąglenie",
    grandTotal: "Do zapłaty",
    vatCzkTotal: "VAT w CZK",
    regimeNonVat: "Podatnik zwolniony z VAT — ten dokument nie zawiera VAT.",
    regimeIdentified:
      "Osoba zidentyfikowana do celów VAT — od dostaw krajowych nie nalicza się VAT.",
    savingDraft: "Zapisywanie wersji roboczej…",
    draftSaved: "Wersja robocza zapisana.",
    reloadRevision: "Wczytaj najnowszą wersję",
    reviewRevision: "Sprawdź swoje zmiany, zanim zapiszesz je w najnowszej wersji.",
    changedFields: "Zmiany w najnowszej wersji",
    readOnly: "Tego dokumentu nie można tutaj edytować.",
    previewQr: "Kod QR do płatności",
    needContact: "Wybierz nabywcę.",
    unavailableLookup: "Zapisany element jest niedostępny. Wybierz inny.",
    templatesUnavailable: "Szablony są niedostępne w tym trybie.",
    needLines: "Dodaj co najmniej jedną pozycję z opisem i ceną.",
    clearOverride: "Przywróć domyślne",
    draftPreviewNumber: "WERSJA ROBOCZA",
  },
  sk: {
    issueNeedsSync: "Koncept je uložený v zariadení. Vystaviť ho bude možné po synchronizácii.",
    draftSynced:
      "Tento editor už koncept neuloží: synchronizoval sa alebo bol zahodený. Pokračujte v zozname dokladov.",
    waitForSync:
      "Koncept má staršie zmeny čakajúce na synchronizáciu. Uložiť ho bude možné až po ich odoslaní.",
    changedElsewhere:
      "Koncept sa medzitým zmenil inde. Načítajte aktuálnu verziu a skontrolujte svoje úpravy.",
    openDocuments: "Otvoriť zoznam dokladov",
    newInvoiceTitle: "Nová faktúra",
    newProformaTitle: "Nová zálohová faktúra",
    editDraftTitle: "Upraviť koncept",
    editIssuedTitle: "Upraviť vystavený doklad",
    subtitle: "Vyplňte údaje dokladu a skontrolujte súhrn vpravo",
    backToList: "Späť na doklady",
    saveDraft: "Uložiť koncept",
    issue: "Vystaviť doklad",
    saveChanges: "Uložiť zmeny",
    quickTemplate: "Začať zo šablóny",
    quickTemplateNone: "Bez šablóny",
    sectionCustomer: "Odberateľ",
    customerLabel: "Vyberte odberateľa",
    customerPlaceholder: "— Vyberte kontakt —",
    aresToggle: "Pridať cez IČO (ARES)",
    aresIcoLabel: "IČO (8 číslic)",
    aresIcoPlaceholder: "27082440",
    aresLookup: "Vyhľadať a pridať",
    aresAdded: "Kontakt načítaný z ARES.",
    sectionDates: "Dátumy a splatnosť",
    issuedOn: "Dátum vystavenia",
    taxableSupplyOn: "Dátum dodania (DUZP)",
    dueDays: "Splatnosť (dni)",
    dueDateHint: "Dátum splatnosti: {date}",
    dueDate: "Dátum splatnosti",
    dueDaysHint: "Splatnosť {days} dní",
    dueModeLabel: "Zadať splatnosť ako",
    dueModeDays: "Dni",
    dueModeDate: "Dátum",
    sectionBilling: "Fakturačné údaje",
    currency: "Mena",
    language: "Jazyk dokladu",
    paymentMethod: "Spôsob úhrady",
    series: "Číselný rad",
    seriesDefault: "Predvolený rad",
    bankAccount: "Bankový účet",
    bankAccountAuto: "Automaticky podľa meny",
    variableSymbol: "Variabilný symbol",
    variableSymbolRetained:
      "Uložený variabilný symbol {symbol} nemožno vymazať. Zadajte ho znova alebo ho nahraďte.",
    orderNumber: "Číslo objednávky",
    numberOverride: "Číslo dokladu (úprava)",
    refreshParties: "Aktualizovať údaje dodávateľa a odberateľa",
    pricesIncludeVat: "Ceny sú vrátane DPH",
    fxSection: "Výmenný kurz cudzej meny",
    fxManualToggle: "Zadať kurz ručne",
    fxRate: "Kurz (Kč)",
    fxQuantity: "Počet jednotiek",
    fxCnbNote: "Kurz ČNB zo dňa {date}: {qty} {cur} = {rate} Kč",
    sectionLines: "Položky dokladu",
    addFromPriceList: "Pridať z cenníka…",
    addLine: "Pridať položku",
    lineDesc: "Popis",
    lineQty: "Množstvo",
    lineUnit: "MJ",
    linePrice: "Cena za MJ",
    lineVat: "DPH",
    moveUp: "Nahor",
    moveDown: "Nadol",
    removeLine: "Odobrať",
    noteLabel: "Poznámka na doklade",
    previewTitle: "Náhľad faktúry",
    vatSummaryTitle: "Rekapitulácia DPH",
    vatColRate: "Sadzba",
    vatColBase: "Základ",
    vatColVat: "DPH",
    vatColTotal: "Spolu s DPH",
    netTotal: "Spolu bez DPH",
    vatTotal: "DPH spolu",
    roundingAdj: "Zaokrúhlenie",
    grandTotal: "Spolu na úhradu",
    vatCzkTotal: "DPH v CZK",
    regimeNonVat: "Neplatiteľ DPH — doklad neobsahuje DPH.",
    regimeIdentified: "Identifikovaná osoba — pri tuzemských plneniach sa DPH neúčtuje.",
    savingDraft: "Ukladá sa koncept…",
    draftSaved: "Koncept uložený.",
    reloadRevision: "Načítať aktuálnu verziu",
    reviewRevision: "Pred uložením do aktuálnej verzie skontrolujte svoje úpravy.",
    changedFields: "Zmeny v aktuálnej verzii",
    readOnly: "Tento doklad tu nemožno upraviť.",
    previewQr: "Platobný QR kód",
    needContact: "Vyberte, prosím, odberateľa.",
    unavailableLookup: "Uložená položka nie je dostupná. Vyberte inú.",
    templatesUnavailable: "Šablóny nie sú v tomto režime dostupné.",
    needLines: "Pridajte aspoň jednu položku s popisom a cenou.",
    clearOverride: "Obnoviť predvolené",
    draftPreviewNumber: "KONCEPT",
  },
  uk: {
    issueNeedsSync:
      "Чернетку збережено на цьому пристрої. Виставити її можна буде після синхронізації.",
    draftSynced:
      "Цей редактор більше не може зберегти чернетку: її синхронізовано або відхилено. Продовжте зі списку документів.",
    waitForSync:
      "Ця чернетка має попередні зміни, що очікують на синхронізацію. Зберегти її можна буде після їх надсилання.",
    changedElsewhere:
      "Чернетку тим часом змінено в іншому місці. Завантажте актуальну версію та перевірте свої зміни.",
    openDocuments: "Відкрити список документів",
    newInvoiceTitle: "Новий рахунок",
    newProformaTitle: "Новий рахунок-проформа",
    editDraftTitle: "Редагування чернетки",
    editIssuedTitle: "Редагування виставленого документа",
    subtitle: "Заповніть дані документа й перевірте підсумок праворуч",
    backToList: "Назад до документів",
    saveDraft: "Зберегти чернетку",
    issue: "Виставити документ",
    saveChanges: "Зберегти зміни",
    quickTemplate: "Почати із шаблону",
    quickTemplateNone: "Без шаблону",
    sectionCustomer: "Клієнт",
    customerLabel: "Виберіть клієнта",
    customerPlaceholder: "— Виберіть контакт —",
    aresToggle: "Швидко додати за IČO (ARES)",
    aresIcoLabel: "IČO (8 цифр)",
    aresIcoPlaceholder: "27082440",
    aresLookup: "Знайти й додати",
    aresAdded: "Контакт додано з ARES.",
    sectionDates: "Дати й термін оплати",
    issuedOn: "Дата виставлення",
    taxableSupplyOn: "Дата оподатковуваної поставки (DUZP)",
    dueDays: "Термін оплати (днів)",
    dueDateHint: "Термін оплати: {date}",
    dueDate: "Термін оплати",
    dueDaysHint: "Оплата протягом {days} дн.",
    dueModeLabel: "Вказати термін оплати як",
    dueModeDays: "Дні",
    dueModeDate: "Дата",
    sectionBilling: "Реквізити документа",
    currency: "Валюта",
    language: "Мова документа",
    paymentMethod: "Спосіб оплати",
    series: "Серія нумерації",
    seriesDefault: "Типова серія",
    bankAccount: "Банківський рахунок",
    bankAccountAuto: "Автоматично за валютою",
    variableSymbol: "Варіабельний символ",
    variableSymbolRetained:
      "Збережений варіабельний символ {symbol} не можна очистити. Введіть його знову або замініть.",
    orderNumber: "Номер замовлення",
    numberOverride: "Власний номер документа",
    refreshParties: "Оновити реквізити постачальника й клієнта",
    pricesIncludeVat: "Ціни з ПДВ",
    fxSection: "Обмінний курс іноземної валюти",
    fxManualToggle: "Ввести курс вручну",
    fxRate: "Курс (CZK)",
    fxQuantity: "Кількість одиниць валюти",
    fxCnbNote: "Курс ЧНБ на {date}: {qty} {cur} = {rate} CZK",
    sectionLines: "Позиції документа",
    addFromPriceList: "Додати з прайс-листа…",
    addLine: "Додати позицію",
    lineDesc: "Опис",
    lineQty: "К-сть",
    lineUnit: "Од.",
    linePrice: "Ціна за од.",
    lineVat: "ПДВ",
    moveUp: "Вгору",
    moveDown: "Вниз",
    removeLine: "Прибрати",
    noteLabel: "Примітка в документі",
    previewTitle: "Попередній перегляд рахунку",
    vatSummaryTitle: "Підсумок ПДВ",
    vatColRate: "Ставка",
    vatColBase: "База",
    vatColVat: "ПДВ",
    vatColTotal: "Разом з ПДВ",
    netTotal: "Разом без ПДВ",
    vatTotal: "ПДВ разом",
    roundingAdj: "Округлення",
    grandTotal: "Разом до сплати",
    vatCzkTotal: "ПДВ у CZK",
    regimeNonVat: "Не є платником ПДВ — у цьому документі ПДВ не нараховується.",
    regimeIdentified: "Ідентифікована особа — на внутрішні поставки ПДВ не нараховується.",
    savingDraft: "Збереження чернетки…",
    draftSaved: "Чернетку збережено.",
    reloadRevision: "Завантажити актуальну версію",
    reviewRevision: "Перевірте свої зміни, перш ніж зберегти їх в актуальну версію.",
    changedFields: "Зміни в актуальній версії",
    readOnly: "Цей документ не можна редагувати тут.",
    previewQr: "QR-код для оплати",
    needContact: "Виберіть клієнта.",
    unavailableLookup: "Збережений елемент недоступний. Виберіть інший.",
    templatesUnavailable: "Шаблони недоступні в цьому режимі.",
    needLines: "Додайте щонайменше одну позицію з описом і ціною.",
    clearOverride: "Відновити типове значення",
    draftPreviewNumber: "ЧЕРНЕТКА",
  },
  vi: {
    issueNeedsSync: "Bản nháp đã được lưu trên thiết bị này. Bạn có thể phát hành sau khi đồng bộ.",
    draftSynced:
      "Trình soạn thảo này không thể lưu bản nháp nữa: bản nháp đã được đồng bộ hoặc đã bị hủy. Hãy tiếp tục từ danh sách chứng từ.",
    waitForSync:
      "Bản nháp này có các thay đổi trước đó đang chờ đồng bộ. Bạn có thể lưu sau khi chúng được gửi đi.",
    changedElsewhere:
      "Bản nháp đã được thay đổi ở nơi khác. Hãy tải phiên bản mới nhất và kiểm tra lại các chỉnh sửa của bạn.",
    openDocuments: "Mở danh sách chứng từ",
    newInvoiceTitle: "Hóa đơn mới",
    newProformaTitle: "Hóa đơn chiếu lệ mới",
    editDraftTitle: "Chỉnh sửa bản nháp",
    editIssuedTitle: "Chỉnh sửa chứng từ đã phát hành",
    subtitle: "Điền thông tin chứng từ và kiểm tra phần tóm tắt bên phải",
    backToList: "Quay lại danh sách chứng từ",
    saveDraft: "Lưu bản nháp",
    issue: "Phát hành chứng từ",
    saveChanges: "Lưu thay đổi",
    quickTemplate: "Bắt đầu từ mẫu",
    quickTemplateNone: "Không dùng mẫu",
    sectionCustomer: "Khách hàng",
    customerLabel: "Chọn khách hàng",
    customerPlaceholder: "— Chọn liên hệ —",
    aresToggle: "Thêm nhanh bằng IČO (ARES)",
    aresIcoLabel: "IČO (8 chữ số)",
    aresIcoPlaceholder: "27082440",
    aresLookup: "Tra cứu và thêm",
    aresAdded: "Đã thêm liên hệ từ ARES.",
    sectionDates: "Ngày tháng và hạn thanh toán",
    issuedOn: "Ngày phát hành",
    taxableSupplyOn: "Ngày chịu thuế (DUZP)",
    dueDays: "Hạn thanh toán (ngày)",
    dueDateHint: "Hạn thanh toán: {date}",
    dueDate: "Hạn thanh toán",
    dueDaysHint: "Đến hạn sau {days} ngày",
    dueModeLabel: "Nhập hạn thanh toán theo",
    dueModeDays: "Số ngày",
    dueModeDate: "Ngày cụ thể",
    sectionBilling: "Thông tin lập hóa đơn",
    currency: "Tiền tệ",
    language: "Ngôn ngữ chứng từ",
    paymentMethod: "Phương thức thanh toán",
    series: "Dãy đánh số",
    seriesDefault: "Dãy mặc định",
    bankAccount: "Tài khoản ngân hàng",
    bankAccountAuto: "Tự động theo tiền tệ",
    variableSymbol: "Ký hiệu biến số",
    variableSymbolRetained:
      "Không thể xóa ký hiệu biến số đã lưu {symbol}. Hãy nhập lại hoặc thay bằng ký hiệu khác.",
    orderNumber: "Số đơn đặt hàng",
    numberOverride: "Số chứng từ tùy chỉnh",
    refreshParties: "Cập nhật thông tin bên bán và khách hàng",
    pricesIncludeVat: "Giá đã bao gồm thuế GTGT",
    fxSection: "Tỷ giá ngoại tệ",
    fxManualToggle: "Nhập tỷ giá thủ công",
    fxRate: "Tỷ giá (CZK)",
    fxQuantity: "Số đơn vị tiền tệ",
    fxCnbNote: "Tỷ giá CNB ngày {date}: {qty} {cur} = {rate} CZK",
    sectionLines: "Các mục",
    addFromPriceList: "Thêm từ bảng giá…",
    addLine: "Thêm mục",
    lineDesc: "Mô tả",
    lineQty: "SL",
    lineUnit: "Đơn vị",
    linePrice: "Đơn giá",
    lineVat: "Thuế GTGT",
    moveUp: "Lên",
    moveDown: "Xuống",
    removeLine: "Xóa",
    noteLabel: "Ghi chú trên chứng từ",
    previewTitle: "Xem trước hóa đơn",
    vatSummaryTitle: "Tổng hợp thuế GTGT",
    vatColRate: "Thuế suất",
    vatColBase: "Giá tính thuế",
    vatColVat: "Thuế GTGT",
    vatColTotal: "Tổng gồm thuế GTGT",
    netTotal: "Cộng tiền hàng (chưa thuế GTGT)",
    vatTotal: "Tổng thuế GTGT",
    roundingAdj: "Làm tròn",
    grandTotal: "Số tiền phải trả",
    vatCzkTotal: "Thuế GTGT bằng CZK",
    regimeNonVat: "Không phải đối tượng nộp thuế GTGT — chứng từ này không tính thuế GTGT.",
    regimeIdentified: "Người được định danh — giao dịch trong nước không tính thuế GTGT.",
    savingDraft: "Đang lưu bản nháp…",
    draftSaved: "Đã lưu bản nháp.",
    reloadRevision: "Tải phiên bản mới nhất",
    reviewRevision: "Kiểm tra các chỉnh sửa của bạn trước khi lưu vào phiên bản mới nhất.",
    changedFields: "Thay đổi trong phiên bản mới nhất",
    readOnly: "Không thể chỉnh sửa chứng từ này tại đây.",
    previewQr: "Mã QR thanh toán",
    needContact: "Vui lòng chọn khách hàng.",
    unavailableLookup: "Mục đã lưu hiện không khả dụng. Hãy chọn mục khác.",
    templatesUnavailable: "Mẫu không khả dụng ở chế độ này.",
    needLines: "Thêm ít nhất một mục có mô tả và giá.",
    clearOverride: "Khôi phục mặc định",
    draftPreviewNumber: "BẢN NHÁP",
  },
};

const txt = copy(CopyTable);

const EditorLine = Schema.Struct({
  key: Schema.String,
  itemId: Schema.NullOr(Schema.String),
  description: Schema.String,
  quantity: Schema.String,
  unit: Schema.String,
  unitPrice: Schema.String,
  vat: Schema.Literals([
    "standard",
    "reduced",
    "exempt_intra_eu_goods",
    "reverse_charge",
    "outside_scope",
  ]),
});
type EditorLine = typeof EditorLine.Type;

const LookupsData = Schema.Struct({
  workspace: Schema.NullOr(WorkspaceInfoData),
  contacts: Schema.Array(ContactOptionData),
  priceList: Schema.Array(PriceListOptionData),
  series: Schema.Array(NumberingSeriesView),
  bankAccounts: Schema.Array(BankAccountData),
  templates: Schema.Array(TemplateViewData),
});

const SyncedLookupsData = Schema.Struct({
  workspace: Schema.NullOr(WorkspaceInfoData),
  series: Schema.Array(NumberingSeriesView),
  bankAccounts: Schema.Array(BankAccountData),
  templates: Schema.Array(TemplateViewData),
  templatesUnavailable: Schema.optional(Schema.Boolean),
});

const SourceDocumentData = Schema.Struct({ doc: DocumentView, pending: Schema.Array(PendingEdit) });
const PendingDraftData = Schema.Struct({
  intentId: Schema.String,
  input: DocumentInput,
  pending: Schema.Array(PendingEdit),
});

const EMPTY_LOOKUPS_DATA: typeof LookupsData.Type = {
  workspace: null,
  contacts: [],
  priceList: [],
  series: [],
  bankAccounts: [],
  templates: [],
};

/** A confirmed document id, or the queued create a follow-up edit chains on (ADR-0014). */
const DocumentRef = Schema.Union([DocumentId, Schema.Struct({ pendingIntentId: Schema.String })]);

const WriteIntent = Schema.Literals(["save_draft", "issue", "autosave"]);
type WriteIntent = typeof WriteIntent.Type;

const DraftOperation = Schema.Union([
  // The page keeps the create's request key, so a retry cannot make a second draft.
  Schema.TaggedStruct("Create", { input: DocumentInput, key: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("Edit", {
    id: DocumentRef,
    // `null` only behind a queued create: the store takes it from the create's reply.
    revision: Schema.NullOr(Schema.Int),
    input: DocumentInput,
    patch: DocumentPatch,
  }),
  Schema.TaggedStruct("IssueNew", { input: DocumentInput, key: Schema.NullOr(Schema.String) }),
  Schema.TaggedStruct("IssueDraft", {
    id: DocumentId,
    revision: Schema.Int,
    key: Schema.NullOr(Schema.String),
  }),
]);
type DraftOperation = typeof DraftOperation.Type;
const DraftWrite = Schema.Struct({
  intent: WriteIntent,
  seq: Remote.Seq,
  running: Schema.Boolean,
  operation: DraftOperation,
});
type DraftWrite = typeof DraftWrite.Type;

export const Model = Schema.Struct({
  conflict: Schema.optional(ReviewState),
  reviewEpoch: Schema.optionalKey(Schema.Int),
  reviewBaseline: Schema.optional(DocumentInput),
  route: Route,
  sourceDocument: Remote.remoteSchema(SourceDocumentData),
  pendingDraft: Remote.remoteSchema(PendingDraftData),
  lookups: Remote.remoteSchema(LookupsData),
  syncedLookups: Remote.remoteSchema(SyncedLookupsData),
  fxLookup: Remote.remoteSchema(FxRateView),
  kind: Schema.Literals(["invoice", "proforma"]),
  savedDoc: Schema.NullOr(DocumentView),
  savedInput: Schema.NullOr(DocumentInput),
  /** The input `savedDoc` confirmed; a discarded queued edit puts `savedInput` back to it. */
  confirmedInput: Schema.NullOr(DocumentInput),
  /** Opened with queued edits from an earlier session: writes wait until they leave the outbox. */
  waitForSync: Schema.Boolean,
  /** Queued edits of this document; `savedDoc` stays the confirmed value. */
  pending: Schema.Array(PendingEdit),
  /** Intent id of this draft's queued create while it has no server id. */
  pendingCreate: Schema.NullOr(Schema.String),
  /** Source document hydration runs once so lookup retries cannot replace the user's edits. */
  /** The queued create left the outbox (synced or discarded): no server id, so writing stops. */
  createSynced: Schema.Boolean,
  /** Bumped when `pending` grows; an outbox read from before that cannot drop the new edit. */
  outboxEpoch: Schema.Int,
  cacheCheckSeq: Schema.Int,
  /** Re-reading the draft after its edits drained; writes wait for the confirmed revision. */
  rereading: Schema.Boolean,
  contactId: Schema.String,
  issuedOn: Schema.String,
  taxableSupplyOn: Schema.String,
  dueDaysOverride: Schema.NullOr(Schema.String),
  dueMode: Schema.Literals(["days", "date"]),
  currencyOverride: Schema.NullOr(Schema.String),
  languageOverride: Schema.NullOr(Locale),
  paymentMethodOverride: Schema.NullOr(Schema.Literals(["bank_transfer", "cash", "card", "other"])),
  seriesOverride: Schema.NullOr(Schema.String),
  bankAccountId: Schema.String,
  variableSymbol: Schema.String,
  orderNumber: Schema.String,
  noteOverride: Schema.NullOr(Schema.String),
  pricesIncludeVat: Schema.Boolean,
  numberOverride: Schema.String,
  refreshParties: Schema.Boolean,
  manualFx: Schema.Boolean,
  fxRateInput: Schema.String,
  fxQuantityInput: Schema.String,
  lines: Schema.Array(EditorLine),
  nextLineKey: Schema.Int,
  aresOpen: Schema.Boolean,
  aresIco: Schema.String,
  aresBusy: Schema.Boolean,
  aresError: Schema.NullOr(Schema.String),
  dirty: Schema.Boolean,
  previewSeq: Remote.Seq,
  serverPreview: Remote.remoteSchema(DocumentView),
  calcDrift: Schema.Boolean,
  autosaveReady: Schema.Boolean,
  autosaveError: Schema.NullOr(Schema.String),
  draftWrite: Schema.NullOr(DraftWrite),
  revisionState: Schema.Literals(["current", "stale", "loading", "review", "blocked"]),
  revisionChanges: Schema.Array(Schema.String),
  submitting: Schema.Boolean,
  submitError: Schema.NullOr(Schema.String),
  templateSeed: Schema.Struct({
    seq: Remote.Seq,
    fallbackId: Schema.NullOr(Schema.String),
  }),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  ReviewEdit: { action: ReviewAction },
  LoadedSourceDocument: { seq: Remote.Seq, data: SourceDocumentData },
  FailedSourceDocument: { seq: Remote.Seq, failure: Failure },
  LoadedPendingDraft: { seq: Remote.Seq, data: PendingDraftData },
  FailedPendingDraft: { seq: Remote.Seq, failure: Failure },
  LocalLookupsChanged: {},
  SyncedLookupsChanged: {},
  LoadedLookups: { seq: Remote.Seq, data: LookupsData },
  FailedLookups: { seq: Remote.Seq, failure: Failure },
  LoadedSyncedLookups: { seq: Remote.Seq, data: SyncedLookupsData },
  FailedSyncedLookups: { seq: Remote.Seq, failure: Failure },
  LoadedFx: { seq: Remote.Seq, data: FxRateView },
  FailedFx: { seq: Remote.Seq, failure: Failure },
  SelectedTemplate: { templateId: Schema.String },
  LoadedTemplateSeed: { seq: Remote.Seq, input: DocumentInput, scheduleEdit: Schema.Boolean },
  FailedTemplateSeed: {
    seq: Remote.Seq,
    templateId: Schema.String,
    scheduleEdit: Schema.Boolean,
    failure: Failure,
  },
  SelectedContact: { contactId: Schema.String },
  ToggledAres: {},
  ChangedAresIco: { value: Schema.String },
  SubmittedAres: {},
  AresSucceeded: { contact: ContactOptionData },
  AresFailed: { failure: Failure },
  ChangedIssuedOn: { value: Schema.String },
  ChangedTaxableSupplyOn: { value: Schema.String },
  ChangedDueDays: { value: Schema.String },
  ChangedDueDate: { value: Schema.String },
  SelectedDueMode: { mode: Schema.Literals(["days", "date"]) },
  ClearedDueDays: {},
  ChangedCurrency: { value: Schema.String },
  ClearedCurrency: {},
  ChangedLanguage: { value: Schema.String },
  ClearedLanguage: {},
  ChangedPaymentMethod: { value: Schema.String },
  ClearedPaymentMethod: {},
  ChangedSeries: { value: Schema.String },
  ClearedSeries: {},
  ChangedBankAccount: { value: Schema.String },
  ChangedVariableSymbol: { value: Schema.String },
  ChangedOrderNumber: { value: Schema.String },
  ChangedNote: { value: Schema.String },
  ClearedNote: {},
  ChangedNumberOverride: { value: Schema.String },
  ToggledRefreshParties: { checked: Schema.Boolean },
  ToggledPricesIncludeVat: { checked: Schema.Boolean },
  ToggledManualFx: { checked: Schema.Boolean },
  ChangedFxRate: { value: Schema.String },
  ChangedFxQuantity: { value: Schema.String },
  AddedLine: {},
  AddedPriceListItem: { itemId: Schema.String },
  UpdatedLineField: {
    key: Schema.String,
    field: Schema.Literals(["description", "quantity", "unit", "unitPrice", "vat"]),
    value: Schema.String,
  },
  MovedLine: { key: Schema.String, direction: Schema.Literals(["up", "down"]) },
  RemovedLine: { key: Schema.String },
  DebouncedPreview: { seq: Remote.Seq },
  GotPreview: { seq: Remote.Seq, doc: DocumentView },
  FailedPreview: { seq: Remote.Seq, failure: Failure },
  AutosaveDue: { seq: Remote.Seq },
  GotRequestKey: { key: Schema.String },
  DraftWriteSucceeded: { doc: DocumentView },
  DraftWriteQueued: { edit: PendingEdit },
  DraftWriteFailed: { failure: Failure },
  /** This Workspace's outbox after it changed (see `subscriptions`). */
  ReadOutbox: { epoch: Schema.Int, edits: Schema.Array(PendingEdit) },
  LoadedSyncedDraft: { doc: DocumentView, pending: Schema.Array(PendingEdit) },
  FailedSyncedDraft: {},
  CacheChanged: {},
  CachedRevisionRead: { seq: Schema.Int, id: Schema.String, revision: Schema.Int },
  FailedCachedRevisionRead: { seq: Schema.Int },
  RefusedSyncedCreate: {},
  ClickedRetryAutosave: {},
  ClickedReloadRevision: {},
  LoadedRevision: { doc: DocumentView },
  FailedRevision: { failure: Failure },
  ClickedSaveDraft: {},
  ClickedIssue: {},
  ClickedSaveIssued: {},
  SavedDocument: { doc: DocumentView },
  FailedSubmit: { failure: Failure },
  ClickedRetry: {},
});
export type Message = typeof Message.Type;

const NO_EDITOR_COMMANDS: ReadonlyArray<PageCommand<Message>> = [];

const emptyLine = (key: number, regime: TaxRegime): EditorLine => ({
  key: `l${key}`,
  itemId: null,
  description: "",
  quantity: "1",
  unit: "ks",
  unitPrice: "0",
  vat: regime === "vat_payer" ? "standard" : "outside_scope",
});

const loadLookupsCommand = (workspaceId: WorkspaceId, seq: Remote.Seq): PageCommand<Message> =>
  storeCommand(
    Message,
    "LoadEditorLookups",
    Effect.all(
      {
        contacts: listStrict({ collection: "contacts", workspaceId, query: { limit: 100 } }),
        priceList: listStrict({ collection: "priceListItems", workspaceId, query: {} }),
      },
      { concurrency: 3 },
    ).pipe(
      Effect.match({
        onSuccess: ({ contacts, priceList }): Message =>
          Message.LoadedLookups({
            seq,
            data: {
              workspace: null,
              contacts: readContacts(contacts.value.items),
              priceList: readPriceList(priceList.value),
              series: [],
              bankAccounts: [],
              templates: [],
            },
          }),
        onFailure: (failure): Message => Message.FailedLookups({ seq, failure }),
      }),
    ),
  );

const sourceDocumentId = (route: Route): DocumentId | null =>
  route._tag === "DocumentEdit"
    ? route.id
    : route._tag === "DocumentNew" && route.from?._tag === "Duplicate"
      ? route.from.id
      : null;

const loadSourceDocumentCommand = (
  workspaceId: WorkspaceId,
  id: DocumentId,
  seq: Remote.Seq,
): PageCommand<Message> =>
  storeCommand(
    Message,
    "LoadEditorSourceDocument",
    getStrict({ collection: "documents", workspaceId, id }).pipe(
      Effect.match({
        onSuccess: ({ value, pending }): Message =>
          Message.LoadedSourceDocument({ seq, data: { doc: value, pending } }),
        onFailure: (failure): Message => Message.FailedSourceDocument({ seq, failure }),
      }),
    ),
  );

const loadPendingDraftCommand = (
  workspaceId: WorkspaceId,
  intentId: string,
  seq: Remote.Seq,
): PageCommand<Message> =>
  storeCommand(
    Message,
    "LoadPendingDraft",
    LocalStore.pipe(
      Effect.flatMap((store) =>
        store.outbox({ _tag: "Workspace", workspaceId }).pipe(
          Effect.map((rows) => {
            const input = Option.getOrUndefined(pendingDraftInput(rows, intentId));
            if (input === undefined) {
              return Message.FailedPendingDraft({
                seq,
                failure: failureFromUnknown(new Error("Pending draft is no longer available")),
              });
            }
            const related = Arr.filter(
              rows,
              (row) =>
                row.id === intentId ||
                (row.target?._tag === "Pending" && row.target.intentId === intentId),
            );
            return Message.LoadedPendingDraft({
              seq,
              data: { intentId, input, pending: pendingEdits(related) },
            });
          }),
          Effect.catch((error) =>
            Effect.succeed(Message.FailedPendingDraft({ seq, failure: failureOf(error) })),
          ),
        ),
      ),
    ),
  );

const loadSyncedLookupsCommand = (workspaceId: WorkspaceId, seq: Remote.Seq) =>
  storeCommand(
    Message,
    "LoadEditorSyncedLookups",
    Effect.all(
      {
        workspace: lookupStrict({ kind: "workspace", workspaceId }).pipe(Effect.option),
        series: lookupStrict({ kind: "series", workspaceId }),
        bankAccounts: lookupStrict({ kind: "bankAccounts", workspaceId }),
        templates: lookupStrict({ kind: "templates", workspaceId }).pipe(Effect.option),
      },
      { concurrency: 1 },
    ).pipe(
      Effect.match({
        onSuccess: ({ workspace, series, bankAccounts, templates }): Message =>
          Message.LoadedSyncedLookups({
            seq,
            data: {
              workspace:
                workspace._tag === "Some" ? (readWorkspaceInfo(workspace.value) ?? null) : null,
              series,
              bankAccounts: readBankAccounts(bankAccounts),
              templates: Option.match(templates, {
                onNone: () => [],
                onSome: readTemplates,
              }),
              templatesUnavailable: Option.isNone(templates),
            },
          }),
        onFailure: (failure): Message => Message.FailedSyncedLookups({ seq, failure }),
      }),
    ),
  );

const startSyncedLookups = (model: Model, workspaceId: WorkspaceId | undefined) => {
  if (
    workspaceId === undefined ||
    (model.syncedLookups._tag !== "Idle" && model.syncedLookups._tag !== "Failed")
  ) {
    return { model, commands: Arr.empty<PageCommand<Message>>() };
  }
  const syncedLookups = Remote.load<typeof SyncedLookupsData.Type>(model.syncedLookups);
  return {
    model: { ...model, syncedLookups },
    commands: [loadSyncedLookupsCommand(workspaceId, Remote.seqOf(syncedLookups))],
  };
};

const refreshSyncedLookups = (model: Model, workspaceId: WorkspaceId | undefined) => {
  if (workspaceId === undefined) return { model, commands: NO_EDITOR_COMMANDS };
  const syncedLookups = Remote.load(model.syncedLookups);
  return {
    model: { ...model, syncedLookups },
    commands: [loadSyncedLookupsCommand(workspaceId, Remote.seqOf(syncedLookups))],
  };
};

const refreshLocalLookups = (model: Model, workspaceId: WorkspaceId | undefined) => {
  if (workspaceId === undefined) return { model, commands: NO_EDITOR_COMMANDS };
  const lookups = Remote.load(model.lookups);
  return {
    model: { ...model, lookups },
    commands: [loadLookupsCommand(workspaceId, Remote.seqOf(lookups))],
  };
};

const startLocalLookups = (model: Model, workspaceId: WorkspaceId | undefined) => {
  if (
    workspaceId === undefined ||
    (model.lookups._tag !== "Idle" && model.lookups._tag !== "Failed")
  ) {
    return { model, commands: Arr.empty<PageCommand<Message>>() };
  }
  const lookups = Remote.load<typeof LookupsData.Type>(model.lookups);
  return {
    model: { ...model, lookups },
    commands: [loadLookupsCommand(workspaceId, Remote.seqOf(lookups))],
  };
};

const loadFxCommand = (
  workspaceId: WorkspaceId,
  currency: CurrencyCode,
  on: IsoDate,
  seq: Remote.Seq,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "LoadFxRate",
    (c) => c.reports.fxRate({ params: { workspaceId, currency }, query: { on } }),
    (data): Message => Message.LoadedFx({ seq, data }),
    (failure): Message => Message.FailedFx({ seq, failure }),
  );

const loadTemplatePreviewCommand = (
  workspaceId: WorkspaceId,
  templateId: TemplateId,
  seq: Remote.Seq,
  scheduleEdit: boolean,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "PreviewUseTemplate",
    (client) =>
      client.templates.previewUse({
        params: { workspaceId, templateId },
        payload: {},
      }),
    (input): Message => Message.LoadedTemplateSeed({ seq, input, scheduleEdit }),
    (failure): Message => Message.FailedTemplateSeed({ seq, templateId, scheduleEdit, failure }),
  );

const applyTemplateToModel = (model: Model, tpl: TemplateViewData): Model => {
  const lines: Array<EditorLine> = Arr.map(tpl.input.lines, (line, i) => ({
    key: `tpl-${i + 1}`,
    itemId: line.item ?? null,
    description: line.description ?? "",
    quantity:
      line.quantity !== undefined && line.quantity !== null ? decimalToInput(line.quantity) : "",
    unit: line.unit ?? "",
    unitPrice: line.unitPrice !== undefined ? decimalToInput(line.unitPrice) : "0",
    vat: line.vat ?? "standard",
  }));
  return {
    ...model,
    kind: tpl.input.kind,
    contactId: tpl.input.contact,
    currencyOverride: tpl.input.currency ?? null,
    languageOverride: tpl.input.language ?? null,
    dueDaysOverride: tpl.input.due !== undefined ? String(tpl.input.due.inDays) : null,
    paymentMethodOverride: tpl.input.paymentMethod ?? null,
    seriesOverride: tpl.input.series ?? null,
    bankAccountId: tpl.input.bankAccount ?? "",
    pricesIncludeVat: tpl.input.pricesIncludeVat ?? false,
    noteOverride: tpl.input.note ?? null,
    lines: lines.length > 0 ? lines : model.lines,
    nextLineKey: lines.length + 1,
  };
};

const hydrateFromDocument = (model: Model, doc: DocumentView, isEdit: boolean): Model => {
  const contact = readContactSnapshot(doc.contact);
  const rawLines = readLines(doc.lines);
  const lines: Array<EditorLine> = Arr.map(rawLines, (l, idx) => ({
    key: `doc-${idx + 1}`,
    itemId: l.item,
    description: l.description,
    quantity: l.quantity !== null ? decimalToInput(l.quantity) : "",
    unit: l.unit ?? "",
    unitPrice: decimalToInput(l.unitPrice),
    vat: l.treatment,
  }));
  const kind = doc.kind === "proforma" ? "proforma" : "invoice";
  return {
    ...model,
    kind,
    savedDoc: isEdit ? doc : null,
    contactId: contact?.contactId ?? "",
    issuedOn: isEdit ? doc.dates.issuedOn : model.issuedOn,
    taxableSupplyOn: isEdit
      ? (doc.dates.taxableSupplyOn ?? doc.dates.issuedOn)
      : model.taxableSupplyOn,
    currencyOverride: doc.totals.gross.currency,
    paymentMethodOverride: doc.paymentMethod,
    dueDaysOverride: isEdit
      ? String((Date.parse(doc.dates.dueOn) - Date.parse(doc.dates.issuedOn)) / 86_400_000)
      : model.dueDaysOverride,
    numberOverride: isEdit ? (doc.number ?? "") : "",
    variableSymbol: isEdit ? (doc.variableSymbol ?? "") : "",
    pricesIncludeVat: doc.pricesIncludeVat ?? model.pricesIncludeVat,
    manualFx: doc.fx?.source === "manual",
    fxRateInput: doc.fx !== null ? decimalToInput(doc.fx.rate) : "",
    fxQuantityInput: doc.fx !== null ? String(doc.fx.quantity) : "1",
    lines: lines.length > 0 ? lines : model.lines,
    nextLineKey: lines.length + 1,
  };
};

const pendingDraftDueDays = (due: DocumentInput["due"], issuedOn: string): number | null => {
  if (due === undefined) return null;
  if ("inDays" in due) return due.inDays;
  return Math.max(0, Math.round((Date.parse(due.on) - Date.parse(issuedOn)) / 86_400_000));
};

const pendingDraftLine = (
  line: LineInput,
  index: number,
  fallbackVat: EditorLine["vat"],
): EditorLine => ({
  key: `pending-${index + 1}`,
  itemId: line.item ?? null,
  description: line.description ?? "",
  quantity:
    line.quantity !== undefined && line.quantity !== null ? decimalToInput(line.quantity) : "",
  unit: line.unit ?? "",
  unitPrice: line.unitPrice !== undefined ? decimalToInput(line.unitPrice) : "0",
  vat: line.vat ?? fallbackVat,
});

const hydrateFromInput = (model: Model, input: DocumentInput): Model => {
  const issuedOn = input.issuedOn ?? model.issuedOn;
  const dueDays = pendingDraftDueDays(input.due, issuedOn);
  const lines = Arr.map(input.lines, (line, index) =>
    pendingDraftLine(line, index, model.lines[0]?.vat ?? "standard"),
  );
  return {
    ...model,
    kind: input.kind,
    contactId: input.contact,
    issuedOn,
    taxableSupplyOn: input.taxableSupplyOn ?? issuedOn,
    dueDaysOverride: dueDays === null ? null : String(dueDays),
    dueMode: input.due !== undefined && "on" in input.due ? "date" : "days",
    currencyOverride: input.currency ?? null,
    languageOverride: input.language ?? null,
    paymentMethodOverride: input.paymentMethod ?? null,
    seriesOverride: input.series ?? null,
    bankAccountId: input.bankAccount ?? "",
    variableSymbol: input.variableSymbol ?? "",
    orderNumber: input.orderNumber ?? "",
    noteOverride: input.note ?? null,
    pricesIncludeVat: input.pricesIncludeVat ?? false,
    manualFx: input.fx !== undefined,
    fxRateInput: input.fx !== undefined ? decimalToInput(input.fx.manual.rate) : "",
    fxQuantityInput: input.fx !== undefined ? String(input.fx.manual.quantity) : "1",
    lines: lines.length > 0 ? lines : model.lines,
    nextLineKey: lines.length > 0 ? lines.length + 1 : model.nextLineKey,
  };
};

const initWorkspace = (
  base: Model,
  route: Route,
  workspace: NonNullable<PageContext["workspace"]>,
): PageReturn<Model, Message> => {
  const sourceId = sourceDocumentId(route);
  if (sourceId !== null) {
    const sourceDocument = Remote.load(Remote.idle);
    return {
      model: { ...base, sourceDocument },
      commands: [loadSourceDocumentCommand(workspace.id, sourceId, Remote.seqOf(sourceDocument))],
    };
  }
  if (route._tag === "DocumentNew" && route.from?._tag === "Pending") {
    const local = startLocalLookups(base, workspace.id);
    const synced = startSyncedLookups(local.model, workspace.id);
    const pendingDraft = Remote.load<typeof PendingDraftData.Type>(synced.model.pendingDraft);
    return {
      model: { ...synced.model, pendingDraft },
      commands: [
        ...local.commands,
        ...synced.commands,
        loadPendingDraftCommand(workspace.id, route.from.id, Remote.seqOf(pendingDraft)),
      ],
    };
  }
  const lookups = Remote.load(Remote.idle);
  if (route._tag === "DocumentNew" && route.from?._tag === "Template") {
    const seq = base.templateSeed.seq + 1;
    return {
      model: { ...base, lookups, templateSeed: { seq, fallbackId: null } },
      commands: [
        loadLookupsCommand(workspace.id, Remote.seqOf(lookups)),
        loadTemplatePreviewCommand(workspace.id, route.from.id, seq, false),
      ],
    };
  }
  return {
    model: { ...base, lookups },
    commands: [loadLookupsCommand(workspace.id, Remote.seqOf(lookups))],
  };
};

const initImpl = (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const today = todayPrague();
  const regime: TaxRegime = ctx.workspace?.taxRegime ?? "vat_payer";
  const base: Model = {
    route,
    sourceDocument: Remote.idle,
    pendingDraft: Remote.idle,
    lookups: Remote.idle,
    syncedLookups: Remote.idle,
    fxLookup: Remote.idle,
    kind: route._tag === "DocumentNew" ? route.kind : "invoice",
    savedDoc: null,
    savedInput: null,
    confirmedInput: null,
    waitForSync: false,
    pending: [],
    pendingCreate: null,
    createSynced: false,
    outboxEpoch: 0,
    cacheCheckSeq: 0,
    rereading: false,
    contactId: route._tag === "DocumentNew" && route.from?._tag === "Contact" ? route.from.id : "",
    issuedOn: today,
    taxableSupplyOn: today,
    dueDaysOverride: null,
    dueMode: "days",
    currencyOverride: null,
    languageOverride: null,
    paymentMethodOverride: null,
    seriesOverride: null,
    bankAccountId: "",
    variableSymbol: "",
    orderNumber: "",
    noteOverride: null,
    pricesIncludeVat: false,
    numberOverride: "",
    refreshParties: false,
    manualFx: false,
    fxRateInput: "",
    fxQuantityInput: "1",
    lines: [emptyLine(1, regime)],
    nextLineKey: 2,
    aresOpen: false,
    aresIco: "",
    aresBusy: false,
    aresError: null,
    dirty: false,
    previewSeq: 0,
    serverPreview: Remote.idle,
    calcDrift: false,
    autosaveReady: false,
    autosaveError: null,
    draftWrite: null,
    revisionState: "current",
    revisionChanges: [],
    submitting: false,
    submitError: null,
    templateSeed: { seq: 0, fallbackId: null },
  };
  return ctx.workspace === null ? { model: base } : initWorkspace(base, route, ctx.workspace);
};

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const resolveEffective = (model: Model): ViewModels.EffectiveBilling => {
  const data = lookupsData(model);
  const contact = Arr.findFirst(data?.contacts ?? [], (c) => c.id === model.contactId).pipe(
    Option.getOrUndefined,
  );
  return ViewModels.resolveBilling({
    kind: model.kind,
    document: documentBillingOverrides(model),
    contact: contact?.defaults,
    workspace: workspaceBillingDefaults(data),
  });
};

const lookupsData = (model: Model): typeof LookupsData.Type | undefined => {
  const local =
    Remote.dataOf(model.lookups) ??
    (Remote.dataOf(model.sourceDocument) === undefined ? undefined : EMPTY_LOOKUPS_DATA);
  if (local === undefined) return undefined;
  const synced = Remote.dataOf(model.syncedLookups);
  return synced === undefined ? local : { ...local, ...synced };
};

const documentBillingOverrides = (model: Model): ViewModels.DocumentBillingValues => {
  const parsedDue =
    model.dueDaysOverride !== null && wholeNumberText.test(model.dueDaysOverride)
      ? Number(model.dueDaysOverride)
      : undefined;

  const docValues: Types.Mutable<ViewModels.DocumentBillingValues> = {};
  if (model.currencyOverride !== null)
    docValues.currency = CurrencyCode.make(model.currencyOverride);
  if (model.languageOverride !== null) docValues.language = model.languageOverride;
  if (parsedDue !== undefined) docValues.dueDays = parsedDue;
  if (model.paymentMethodOverride !== null) docValues.paymentMethod = model.paymentMethodOverride;
  if (model.seriesOverride !== null)
    docValues.series = NumberingSeriesId.make(model.seriesOverride);
  if (model.noteOverride !== null) docValues.note = model.noteOverride;
  return docValues;
};

const workspaceBillingDefaults = (
  data: typeof LookupsData.Type | undefined,
): ViewModels.WorkspaceBillingDefaults => {
  const wsDefaults = data?.workspace?.defaults;
  const seriesByKind: Partial<Record<"invoice" | "proforma", NumberingSeriesId>> = {};
  for (const s of data?.series ?? []) {
    if (s.isDefault && (s.kind === "invoice" || s.kind === "proforma")) {
      seriesByKind[s.kind] = s.id;
    }
  }
  const wsValues: Types.Mutable<ViewModels.WorkspaceBillingDefaults> = { seriesByKind };
  if (wsDefaults !== undefined) {
    wsValues.currency = wsDefaults.currency;
    wsValues.language = wsDefaults.language;
    wsValues.dueDays = wsDefaults.dueDays;
    wsValues.paymentMethod = wsDefaults.paymentMethod;
    if (wsDefaults.defaultNote !== null) wsValues.defaultNote = wsDefaults.defaultNote;
  }
  return wsValues;
};

const buildDocumentInput = (
  model: Model,
  locale: PageContext["locale"],
):
  | { readonly ok: true; readonly input: DocumentInput }
  | { readonly ok: false; readonly error: string } => {
  if (model.contactId === "") return { ok: false, error: txt(locale, "needContact") };
  const validLines = buildInputLines(model.lines);
  if (validLines === null || !Arr.isArrayNonEmpty(validLines))
    return { ok: false, error: txt(locale, "needLines") };

  const effective = resolveEffective(model);
  const issuedOn = isIsoDateString(model.issuedOn) ? model.issuedOn : todayPrague();
  const taxableSupplyOn = isIsoDateString(model.taxableSupplyOn) ? model.taxableSupplyOn : issuedOn;

  const input: Types.Mutable<DocumentInput> = {
    kind: model.kind,
    contact: ContactId.make(model.contactId),
    lines: validLines,
    currency: effective.currency.value,
    issuedOn,
    taxableSupplyOn,
    due: { inDays: effective.dueDays.value },
    language: effective.language.value,
    pricesIncludeVat: model.pricesIncludeVat,
    paymentMethod: effective.paymentMethod.value,
  };
  applyDocumentInputOverrides(input, model, effective);
  return { ok: true, input };
};

/** The draft as confirmed; queued edits from an earlier session hold writes until they sync. */
const openDraft = (
  model: Model,
  doc: DocumentView,
  pending: ReadonlyArray<PendingEdit>,
  locale: PageContext["locale"],
): Model => {
  const opened = hydrateFromDocument(model, doc, true);
  const built = buildDocumentInput(opened, locale);
  const input = built.ok ? built.input : opened.savedInput;
  return {
    ...opened,
    pending,
    waitForSync: pending.length > 0,
    savedInput: input,
    confirmedInput: input,
  };
};

const applyDocumentInputOverrides = (
  input: Types.Mutable<DocumentInput>,
  model: Model,
  effective: ViewModels.EffectiveBilling,
): void => {
  if (effective.series.value !== null) input.series = effective.series.value;
  if (model.bankAccountId !== "") input.bankAccount = BankAccountId.make(model.bankAccountId);
  const variableSymbol = Str.trim(model.variableSymbol);
  if (variableSymbol !== "") input.variableSymbol = variableSymbol;
  const orderNumber = Str.trim(model.orderNumber);
  if (orderNumber !== "") input.orderNumber = orderNumber;
  if (effective.note.value !== "") input.note = effective.note.value;
  const fx = manualFxRate(model);
  if (fx !== null) input.fx = { manual: fx };
};

const buildInputLines = (lines: ReadonlyArray<EditorLine>): Array<LineInput> | null => {
  const validLines: Array<LineInput> = [];
  for (const line of lines) {
    if (Str.trim(line.description) === "") continue;
    const trimmedQty = Str.trim(line.quantity);
    const qty = trimmedQty === "" ? null : parseDecimalText(trimmedQty);
    const price = parseDecimalText(line.unitPrice);
    if (qty === undefined || price === undefined) return null;
    const entry: Types.Mutable<LineInput> = {
      description: Str.trim(line.description),
      quantity: qty,
      unitPrice: price,
      vat: line.vat,
    };
    if (line.itemId !== null) entry.item = PriceListItemId.make(line.itemId);
    const unit = Str.trim(line.unit);
    entry.unit = unit === "" ? null : unit;
    validLines.push(entry);
  }
  return validLines;
};

const PREVIEW_DEBOUNCE_MS = 400;
const AUTOSAVE_DEBOUNCE_MS = 3000;

const encodeDocumentInput = Schema.encodeOption(DocumentInput);

const buildDraftPatch = (input: DocumentInput, savedInput: DocumentInput | null): DocumentPatch => {
  const patch = {
    contact: input.contact,
    lines: input.lines,
    currency: input.currency,
    issuedOn: input.issuedOn,
    taxableSupplyOn: input.taxableSupplyOn,
    due: input.due,
    language: input.language,
    series: input.series,
    bankAccount: input.bankAccount,
    pricesIncludeVat: input.pricesIncludeVat,
    variableSymbol: input.variableSymbol,
    orderNumber: input.orderNumber ?? (savedInput?.orderNumber === undefined ? undefined : ""),
    note: input.note ?? (savedInput?.note === undefined ? undefined : ""),
    paymentMethod: input.paymentMethod,
    fx: input.fx ?? null,
  } satisfies DocumentPatch;

  // The view omits some saved settings. Preserve those when the user edits unrelated fields.
  const before =
    savedInput === null ? undefined : Option.getOrUndefined(encodeDocumentInput(savedInput));
  const after = Option.getOrUndefined(encodeDocumentInput(input));
  const fields = Struct.keys(patch);
  return EffectRecord.fromEntries(
    Arr.map(
      Arr.filter(
        fields,
        (field) =>
          patch[field] !== undefined &&
          (before === undefined || !Equal.equals(before[field], after?.[field])),
      ),
      (field) => [field, patch[field]],
    ),
  );
};

const draftReviewMessage = (action: ReviewAction): Message => Message.ReviewEdit({ action });

const draftField = (model: Model) => (key: string) => {
  if (key === "lines") return `line-qty-${model.lines[0]?.key}`;
  if (key === "terms") return "editor-contact";
  return key === "orderNumber" ? "editor-order" : `editor-${key}`;
};

// The review projection includes nullable clears. The normal preview accepts a DocumentInput.
const draftCandidate = (model: Model, candidate: Schema.Json) => {
  const patch = Option.getOrUndefined(
    Schema.decodeOption(Schema.toCodecJson(DraftPatch))(candidate),
  );
  if (patch?.contact === undefined || patch.lines === undefined) return;
  const { fx, emailTexts, ...fields } = patch;
  const input: DocumentInput = {
    ...fields,
    kind: model.kind,
    contact: patch.contact,
    lines: patch.lines,
    fx: fx ?? undefined,
    emailTexts: emailTexts ?? undefined,
  };
  return hydrateFromInput(model, input);
};

const encodeDraft = encodeForm(DraftPatch);
const asReviewFields = (value: Schema.Json): Schema.JsonObject | undefined =>
  Schema.is(Schema.JsonObject)(value) ? value : undefined;
const stageDraft = (
  model: Model,
  next: Model,
  candidate: Schema.Json,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const current = buildDocumentInput(model, ctx.locale);
  if (!current.ok) return { model: { ...model, submitError: current.error } };
  const proposed = draftCandidate(next, candidate);
  const fields = asReviewFields(candidate);
  if (proposed === undefined || fields === undefined) return { model };
  const baseline = model.reviewBaseline ?? model.savedInput;
  const delta = encodeDraft(buildDraftPatch(current.input, baseline));
  const merged = draftCandidate(next, { ...fields, ...delta });
  const built = buildDocumentInput(proposed, ctx.locale);
  if (!built.ok || merged === undefined || delta === undefined) return { model };
  return scheduleAfterEdit(
    { ...merged, reviewBaseline: built.input, submitError: null, autosaveError: null },
    ctx.workspace?.id,
  );
};

const reviewedDraftPayload = (model: Model, candidate: Schema.Json, ctx: PageContext) => {
  const fields = asReviewFields(candidate);
  if (
    model.serverPreview._tag !== "Loaded" ||
    model.serverPreview.seq !== model.previewSeq ||
    model.reviewBaseline === undefined ||
    fields === undefined
  )
    return;
  const live = buildDocumentInput(model, ctx.locale);
  if (!live.ok) return;
  const delta = encodeDraft(buildDraftPatch(live.input, model.reviewBaseline));
  return delta !== undefined ? { ...fields, ...delta } : undefined;
};

const draftReview = (
  model: Model,
  ctx: PageContext,
  action: ReviewAction,
): PageReturn<Model, Message> => {
  const doc = model.savedDoc;
  if (
    doc?.status !== "draft" ||
    ctx.workspace === null ||
    !canRole(ctx.workspace.role, "document.edit")
  )
    return { model };
  return EditReviewFlow.update<Model, Message>(model, action, ctx, {
    kind: "documents.editDraft",
    id: doc.id,
    schema: Message,
    message: draftReviewMessage,
    stage: (next, candidate) => stageDraft(model, next, candidate, ctx),
    payload: (candidate) => reviewedDraftPayload(model, candidate, ctx),
    done: () => ({
      model: { ...model, conflict: undefined },
      outMessage: Intent_.navigate(
        href({ _tag: "Document", ws: model.route.ws, id: doc.id, tab: "preview" }),
      ),
    }),
  });
};

const scheduleAfterEdit = (
  model: Model,
  workspaceId: WorkspaceId | undefined,
  extraCommands: ReadonlyArray<PageCommand<Message>> = [],
): PageReturn<Model, Message> => {
  const previewSeq = model.previewSeq + 1;
  const shouldAutosave =
    model.conflict === undefined &&
    workspaceId !== undefined &&
    model.revisionState === "current" &&
    (model.savedDoc === null || model.savedDoc.status === "draft");
  const commands: Array<PageCommand<Message>> = [...extraCommands];
  if (workspaceId !== undefined) {
    commands.push(
      delayCommand(
        "DebouncePreview",
        PREVIEW_DEBOUNCE_MS,
        Message.DebouncedPreview({ seq: previewSeq }),
      ),
    );
  }
  if (shouldAutosave) {
    commands.push(
      delayCommand(
        "DebounceAutosave",
        AUTOSAVE_DEBOUNCE_MS,
        Message.AutosaveDue({ seq: previewSeq }),
      ),
    );
  }
  return {
    model: {
      ...model,
      dirty: true,
      previewSeq,
      serverPreview: Remote.idle,
      calcDrift: false,
      autosaveReady: false,
      autosaveError: model.draftWrite === null ? null : model.autosaveError,
    },
    commands,
  };
};

/** A re-read or queued edits from an earlier session hold this editor's writes. */
const writesWait = (model: Model): boolean =>
  model.conflict !== undefined || model.rereading || model.waitForSync;

const waitingForPendingDraft = (model: Model): boolean =>
  model.route._tag === "DocumentNew" &&
  model.route.from?._tag === "Pending" &&
  Remote.dataOf(model.pendingDraft) === undefined;

const canWriteDraft = (
  model: Model,
  intent: WriteIntent,
  ws: NonNullable<PageContext["workspace"]>,
): boolean => {
  const doc = model.savedDoc;
  return (
    !waitingForPendingDraft(model) &&
    (sourceDocumentId(model.route) === null || Remote.dataOf(model.sourceDocument) !== undefined) &&
    (model.route._tag === "DocumentNew" || doc !== null) &&
    !model.createSynced &&
    (doc === null || (doc.status === "draft" && !doc.locked)) &&
    (model.revisionState === "current" ||
      (model.revisionState === "review" && intent !== "autosave")) &&
    canRole(ws.role, intent === "issue" ? "document.issue" : "document.draft") &&
    (doc === null || (intent === "issue" && !model.dirty) || canRole(ws.role, "document.edit"))
  );
};

const runningWrite = (model: Model, write: DraftWrite): Model => ({
  ...model,
  draftWrite: { ...write, running: true },
  ...(write.intent === "autosave" ? { autosaveError: null } : { submitError: null }),
});

const runDraftWrite = (
  model: Model,
  write: DraftWrite,
  workspaceId: WorkspaceId,
): PageReturn<Model, Message> => {
  const operation = write.operation;
  const next = runningWrite(model, write);
  if (operation._tag === "Edit") {
    return { model: next, commands: [queuedDraftCommand(operation, workspaceId)] };
  }
  if (operation.key === null) {
    return {
      model: next,
      commands: [
        mintRequestKeyCommand("MintDraftWriteKey", (requestKey) =>
          Message.GotRequestKey({ key: requestKey }),
        ),
      ],
    };
  }
  return {
    model: next,
    commands: [
      operation._tag === "Create"
        ? queuedDraftCommand({ ...operation, key: operation.key }, workspaceId)
        : issueCommand(operation, workspaceId, idempotencyHeaders(operation.key)),
    ],
  };
};

const draftWriteHandlers = {
  confirmed: (doc: DocumentView): Message => Message.DraftWriteSucceeded({ doc }),
  queued: (edit: PendingEdit): Message => Message.DraftWriteQueued({ edit }),
  failed: (failure: Failure): Message => Message.DraftWriteFailed({ failure }),
};

/** Draft creates and edits may be written offline (ADR-0014): the store queues them. */
const queuedDraftCommand = (
  operation:
    | (Extract<DraftOperation, { readonly _tag: "Create" }> & { readonly key: string })
    | Extract<DraftOperation, { readonly _tag: "Edit" }>,
  workspaceId: WorkspaceId,
) =>
  storeCommand(
    Message,
    "WriteDraft",
    operation._tag === "Create"
      ? queuedWrite(
          "documents.createDraft",
          { workspaceId, payload: operation.input, requestKey: operation.key },
          draftWriteHandlers,
        )
      : chainedEditWrite(operation, workspaceId),
  );

type EditOperation = Extract<DraftOperation, { readonly _tag: "Edit" }>;

const editDraftWrite = (operation: EditOperation, workspaceId: WorkspaceId) =>
  queuedWrite(
    "documents.editDraft",
    {
      workspaceId,
      documentId: operation.id,
      expectedRevision: operation.revision,
      payload: draftPatchOf(operation.patch),
    },
    draftWriteHandlers,
  );

/**
 * An edit chained on a queued create names the create's intent. Once that create has synced, the
 * ref names nothing and the edit would never drain, so it is refused before it is queued.
 */
const chainedEditWrite = (
  operation: EditOperation,
  workspaceId: WorkspaceId,
): Effect.Effect<Message, never, PageServices> => {
  const ref = operation.id;
  if (Predicate.isString(ref)) return editDraftWrite(operation, workspaceId);
  return Effect.flatMap(LocalStore, (store) =>
    store.outbox({ _tag: "Workspace", workspaceId }),
  ).pipe(
    Effect.matchEffect({
      onFailure: (error) => Effect.succeed(Message.DraftWriteFailed({ failure: failureOf(error) })),
      onSuccess: (intents) =>
        Arr.some(intents, (intent) => intent.id === ref.pendingIntentId)
          ? editDraftWrite(operation, workspaceId)
          : Effect.succeed(Message.RefusedSyncedCreate()),
    }),
  );
};

/** A queued draft edit carries no number override or party refresh (issued documents only). */
const draftPatchOf = ({
  number: _number,
  refreshParties: _refreshParties,
  ...patch
}: DocumentPatch): typeof DraftPatch.Type => patch;

/** Issuing is online only (ADR-0014): it needs the server's numbering transaction. */
const issueCommand = (
  operation: Extract<DraftOperation, { readonly _tag: "IssueNew" | "IssueDraft" }>,
  workspaceId: WorkspaceId,
  headers: ReturnType<typeof idempotencyHeaders>,
) =>
  apiCommand(
    Message,
    "WriteDraft",
    (c) =>
      operation._tag === "IssueNew"
        ? c.documents.issueFromInput({
            params: { workspaceId },
            headers,
            payload: { input: operation.input },
          })
        : c.documents.issueDraft({
            params: { workspaceId, documentId: operation.id },
            headers: { ...headers, ...ifMatch(operation.revision) },
            payload: {},
          }),
    draftWriteHandlers.confirmed,
    draftWriteHandlers.failed,
  );

const retainedVariableSymbol = (model: Model): string | undefined =>
  Str.trim(model.variableSymbol) === "" ? model.savedInput?.variableSymbol : undefined;

// A new invoice may already have been saved by the time the user clicks Save draft.
const canOpenAutosavedDraft = (model: Model) =>
  model.route._tag === "DocumentNew" &&
  !model.dirty &&
  model.revisionState === "current" &&
  model.pending.length === 0;

const startDraftWrite = (
  model: Model,
  intent: WriteIntent,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const ws = ctx.workspace;
  if (
    ws === null ||
    model.submitting ||
    model.aresBusy ||
    writesWait(model) ||
    !canWriteDraft(model, intent, ws)
  )
    return { model };
  const pending = model.draftWrite;
  if (pending !== null) {
    return pending.running || pending.intent !== intent
      ? { model }
      : runDraftWrite(model, pending, ws.id);
  }

  if (retainedVariableSymbol(model) !== undefined) return { model };
  const doc = model.savedDoc;
  if (doc !== null && intent === "save_draft" && canOpenAutosavedDraft(model)) {
    return showSavedDocument(model, doc);
  }
  // In a review the form is saved onto the latest revision first; see `onDraftWriteSucceeded`.
  if (doc !== null && intent === "issue" && !model.dirty && model.revisionState === "current") {
    // The confirmed revision lags behind this draft's queued edits; issuing it would skip them.
    if (model.pending.length > 0) {
      return { model: { ...model, submitError: txt(ctx.locale, "issueNeedsSync") } };
    }
    return runDraftWrite(
      model,
      {
        intent,
        seq: model.previewSeq,
        running: true,
        operation: { _tag: "IssueDraft", id: doc.id, revision: doc.revision, key: null },
      },
      ws.id,
    );
  }
  const built = buildDocumentInput(model, ctx.locale);
  if (!built.ok) {
    return { model: intent === "autosave" ? model : { ...model, submitError: built.error } };
  }
  // A queued create has no server id to issue; issuing it now would make a second document.
  if (doc === null && model.pendingCreate !== null && intent === "issue") {
    return { model: { ...model, submitError: txt(ctx.locale, "issueNeedsSync") } };
  }
  const operation = draftOperation(model, intent, built.input);
  return runDraftWrite(
    { ...model, autosaveReady: false },
    { intent, seq: model.previewSeq, running: true, operation },
    ws.id,
  );
};

const draftOperation = (
  model: Model,
  intent: WriteIntent,
  input: DocumentInput,
): DraftOperation => {
  const doc = model.savedDoc;
  const ref =
    doc !== null
      ? { id: doc.id, revision: doc.revision }
      : model.pendingCreate !== null
        ? { id: { pendingIntentId: model.pendingCreate }, revision: null }
        : null;
  if (ref !== null) {
    return { _tag: "Edit", ...ref, input, patch: buildDraftPatch(input, model.savedInput) };
  }
  return intent === "issue"
    ? { _tag: "IssueNew", key: null, input }
    : { _tag: "Create", key: null, input };
};

const writeFreezesForm = (model: Model): boolean =>
  model.conflict?.saving === true ||
  waitingForPendingDraft(model) ||
  model.submitting ||
  (model.draftWrite !== null && model.draftWrite.intent !== "autosave");

const changedDocumentFields = (
  before: DocumentView,
  after: DocumentView,
  locale: PageContext["locale"],
): ReadonlyArray<string> => {
  const encode = Schema.encodeOption(DocumentView);
  const old = Option.getOrUndefined(encode(before));
  const latest = Option.getOrUndefined(encode(after));
  if (old === undefined || latest === undefined) return [];
  const fields = [
    ["customerLabel", old.contact, latest.contact],
    ["issuedOn", old.dates.issuedOn, latest.dates.issuedOn],
    ["taxableSupplyOn", old.dates.taxableSupplyOn, latest.dates.taxableSupplyOn],
    ["dueDays", old.dates.dueOn, latest.dates.dueOn],
    ["paymentMethod", old.paymentMethod, latest.paymentMethod],
    ["sectionLines", old.lines, latest.lines],
    ["numberOverride", old.number, latest.number],
    ["fxSection", old.fx, latest.fx],
    ["grandTotal", old.totals.gross, latest.totals.gross],
  ] as const;
  return Arr.map(
    Arr.filter(fields, ([, a, b]) => !Equal.equals(a, b)),
    ([label]) => txt(locale, label),
  );
};

const showSavedDocument = (model: Model, doc: DocumentView): PageReturn<Model, Message> => ({
  model: {
    ...model,
    savedDoc: doc,
    dirty: false,
    draftWrite: null,
    submitting: false,
    submitError: null,
  },
  outMessage: Intent_.navigate(
    href({ _tag: "Document", ws: model.route.ws, id: doc.id, tab: "preview" }),
  ),
});

const maybeLoadFx = (
  model: Model,
  workspaceId: WorkspaceId | undefined,
): {
  readonly model: Model;
  readonly commands: ReadonlyArray<PageCommand<Message>>;
} => {
  if (workspaceId === undefined || model.manualFx) return { model, commands: [] };
  const effective = resolveEffective(model);
  const currency = effective.currency.value;
  if (currency === "CZK") return { model: { ...model, fxLookup: Remote.idle }, commands: [] };
  const on = isIsoDateString(model.taxableSupplyOn) ? model.taxableSupplyOn : todayPrague();
  const fxLookup = Remote.load(model.fxLookup);
  return {
    model: { ...model, fxLookup },
    commands: [loadFxCommand(workspaceId, currency, on, Remote.seqOf(fxLookup))],
  };
};

const updateImpl = (
  model: Model,
  message: Message,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const ws = ctx.workspace;
  const route = model.route;
  const regime: TaxRegime = ws?.taxRegime ?? "vat_payer";

  if (model.conflict !== undefined && message._tag === "ClickedReloadRevision") return { model };
  if (writeFreezesForm(model) && editedFieldTag.test(message._tag)) return { model };

  return Message.match(message, {
    ReviewEdit: ({ action }) => draftReview(model, ctx, action),
    LocalLookupsChanged: () => refreshLocalLookups(model, ws?.id),
    SyncedLookupsChanged: () => refreshSyncedLookups(model, ws?.id),
    LoadedSourceDocument: (reply) => onLoadedSourceDocument(model, route, ctx, ws, reply),
    FailedSourceDocument: ({ seq, failure }) => ({
      model: {
        ...model,
        sourceDocument: Remote.fail(model.sourceDocument, seq, failure),
      },
    }),
    LoadedPendingDraft: (reply) => onLoadedPendingDraft(model, ws, reply),
    FailedPendingDraft: ({ seq, failure }) => ({
      model: { ...model, pendingDraft: Remote.fail(model.pendingDraft, seq, failure) },
    }),
    LoadedLookups: (reply) => onLoadedLookups(model, ws, reply),
    FailedLookups: ({ seq, failure }) => ({
      model: { ...model, lookups: Remote.fail(model.lookups, seq, failure) },
    }),
    LoadedSyncedLookups: (reply) => onLoadedSyncedLookups(model, ws, reply),
    FailedSyncedLookups: ({ seq, failure }) => ({
      model: { ...model, syncedLookups: Remote.fail(model.syncedLookups, seq, failure) },
    }),
    LoadedFx: ({ seq, data }) => ({
      model: { ...model, fxLookup: Remote.succeed(model.fxLookup, seq, data) },
    }),
    FailedFx: ({ seq, failure }) => ({
      model: { ...model, fxLookup: Remote.fail(model.fxLookup, seq, failure) },
    }),
    SelectedTemplate: (reply) => onSelectedTemplate(model, ws, reply),
    LoadedTemplateSeed: (reply) => onLoadedTemplateSeed(model, ws, reply),
    FailedTemplateSeed: (reply) => onFailedTemplateSeed(model, ws, ctx, reply),
    SelectedContact: (reply) => onSelectedContact(model, ws, reply),
    ToggledAres: () => ({
      model: { ...model, aresOpen: !model.aresOpen, aresError: null },
    }),
    ChangedAresIco: ({ value }) => ({ model: { ...model, aresIco: value, aresError: null } }),
    SubmittedAres: () => onSubmittedAres(ws, model),
    AresSucceeded: (reply) => onAresSucceeded(model, ws, ctx, reply),
    AresFailed: (reply) => onAresFailed(model, ctx, reply),
    ...editorBillingHandlers(model, ws),
    ChangedFxRate: ({ value }) => scheduleAfterEdit({ ...model, fxRateInput: value }, ws?.id),
    ChangedFxQuantity: ({ value }) =>
      scheduleAfterEdit({ ...model, fxQuantityInput: value }, ws?.id),
    AddedLine: () =>
      scheduleAfterEdit(
        {
          ...model,
          lines: [...model.lines, emptyLine(model.nextLineKey, regime)],
          nextLineKey: model.nextLineKey + 1,
        },
        ws?.id,
      ),
    ...editorLineHandlers(model, ws, regime),
    ...editorWriteHandlers(model, ctx, ws, regime),
    ClickedRetry: () => onClickedRetry(ws, model, route),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);
};

// The due term is stored as days after the issue date; date entry converts to that offset.
const onChangedDueDate = (model: Model, ws: PageContext["workspace"], value: string) => {
  const issuedIso = isIsoDateString(model.issuedOn) ? model.issuedOn : todayPrague();
  const days = isIsoDateString(value)
    ? Math.round((Date.parse(value) - Date.parse(issuedIso)) / 86_400_000)
    : Number.NaN;
  return Number.isInteger(days) && days >= 0
    ? scheduleAfterEdit({ ...model, dueDaysOverride: String(days) }, ws?.id)
    : { model };
};

const editorBillingHandlers = (model: Model, ws: PageContext["workspace"]) =>
  ({
    ChangedIssuedOn: (reply) => onChangedIssuedOn(model, ws, reply),
    ChangedTaxableSupplyOn: (reply) => onChangedTaxableSupplyOn(model, ws, reply),
    ChangedDueDays: ({ value }) =>
      scheduleAfterEdit({ ...model, dueDaysOverride: value === "" ? null : value }, ws?.id),
    ClearedDueDays: () => scheduleAfterEdit({ ...model, dueDaysOverride: null }, ws?.id),
    ChangedDueDate: ({ value }) => onChangedDueDate(model, ws, value),
    SelectedDueMode: ({ mode }) => ({ model: { ...model, dueMode: mode } }),
    ChangedCurrency: (reply) => onChangedCurrency(model, ws, reply),
    ClearedCurrency: () => onClearedCurrency(model, ws),
    ChangedLanguage: (reply) => onChangedLanguage(model, ws, reply),
    ClearedLanguage: () => scheduleAfterEdit({ ...model, languageOverride: null }, ws?.id),
    ChangedPaymentMethod: (reply) => onChangedPaymentMethod(model, ws, reply),
    ClearedPaymentMethod: () =>
      scheduleAfterEdit({ ...model, paymentMethodOverride: null }, ws?.id),
    ChangedSeries: ({ value }) =>
      scheduleAfterEdit({ ...model, seriesOverride: value === "" ? null : value }, ws?.id),
    ClearedSeries: () => scheduleAfterEdit({ ...model, seriesOverride: null }, ws?.id),
    ChangedBankAccount: ({ value }) =>
      scheduleAfterEdit({ ...model, bankAccountId: value }, ws?.id),
    ChangedVariableSymbol: ({ value }) =>
      scheduleAfterEdit({ ...model, variableSymbol: value }, ws?.id),
    ChangedOrderNumber: ({ value }) => scheduleAfterEdit({ ...model, orderNumber: value }, ws?.id),
    ChangedNote: ({ value }) =>
      scheduleAfterEdit({ ...model, noteOverride: value === "" ? null : value }, ws?.id),
    ClearedNote: () => scheduleAfterEdit({ ...model, noteOverride: null }, ws?.id),
    ChangedNumberOverride: (reply) => onChangedNumberOverride(ws, model, reply),
    ToggledRefreshParties: ({ checked }) =>
      scheduleAfterEdit({ ...model, refreshParties: checked }, ws?.id),
    ToggledPricesIncludeVat: ({ checked }) =>
      scheduleAfterEdit({ ...model, pricesIncludeVat: checked }, ws?.id),
    ToggledManualFx: (reply) => onToggledManualFx(model, ws, reply),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const editorLineHandlers = (model: Model, ws: PageContext["workspace"], regime: TaxRegime) =>
  ({
    AddedPriceListItem: (reply) => onAddedPriceListItem(model, regime, ws, reply),
    UpdatedLineField: (reply) => onUpdatedLineField(model, ws, reply),
    MovedLine: (reply) => onMovedLine(model, ws, reply),
    RemovedLine: (reply) => onRemovedLine(model, regime, ws, reply),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const editorWriteHandlers = (
  model: Model,
  ctx: PageContext,
  ws: PageContext["workspace"],
  regime: TaxRegime,
) =>
  ({
    CacheChanged: () => {
      const doc = model.savedDoc;
      if (ws === null || doc === null) return { model };
      const seq = model.cacheCheckSeq + 1;
      return {
        model: { ...model, cacheCheckSeq: seq },
        commands: [checkCachedRevisionCommand(ws.id, doc.id, seq)],
      };
    },
    CachedRevisionRead: ({ seq, id, revision }) => {
      const doc = model.savedDoc;
      if (
        seq !== model.cacheCheckSeq ||
        model.rereading ||
        doc === null ||
        doc.id !== id ||
        revision <= doc.revision ||
        model.revisionState !== "current"
      ) {
        return { model };
      }
      return {
        model: {
          ...model,
          revisionState: "stale",
          submitError: txt(ctx.locale, "changedElsewhere"),
        },
      };
    },
    FailedCachedRevisionRead: () => ({ model }),
    DebouncedPreview: (reply) => onDebouncedPreview(ws, model, ctx, reply),
    GotPreview: (reply) => onGotPreview(model, regime, reply),
    FailedPreview: ({ seq, failure }) => ({
      model: { ...model, serverPreview: Remote.fail(model.serverPreview, seq, failure) },
    }),
    AutosaveDue: (reply) => onAutosaveDue(ws, model, ctx, reply),
    ClickedRetryAutosave: () => onClickedRetryAutosave(model, ctx),
    GotRequestKey: (reply) => onGotRequestKey(model, ws, reply),
    DraftWriteSucceeded: (reply) => onDraftWriteSucceeded(model, ws, ctx, reply),
    DraftWriteQueued: (reply) => onDraftWriteQueued(model, ctx, reply),
    DraftWriteFailed: (reply) => onDraftWriteFailed(model, ctx, reply),
    ClickedSaveDraft: () => startDraftWrite(model, "save_draft", ctx),
    ClickedIssue: () => startDraftWrite(model, "issue", ctx),
    RefusedSyncedCreate: () => onRefusedSyncedCreate(model),
    ReadOutbox: (reply) => onReadOutbox(model, ws, reply),
    LoadedSyncedDraft: (reply) => onLoadedSyncedDraft(model, ctx, reply),
    FailedSyncedDraft: () => afterSyncedRead(model, ctx),
    ClickedSaveIssued: () => onClickedSaveIssued(ws, model, ctx),
    SavedDocument: ({ doc }) => (model.submitting ? showSavedDocument(model, doc) : { model }),
    FailedSubmit: (reply) => onFailedSubmit(model, ctx, reply),
    ClickedReloadRevision: () => onClickedReloadRevision(model, ws),
    LoadedRevision: (reply) => onLoadedRevision(model, ctx, reply),
    FailedRevision: (reply) => onFailedRevision(model, ctx, reply),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const onAresFailed = (
  model: Model,
  ctx: PageContext,
  { failure }: Extract<Message, { readonly _tag: "AresFailed" }>,
) => ({
  model: {
    ...model,
    aresBusy: false,
    aresError: textOf(translator(ctx.locale), failure.text),
  },
});

const onChangedLanguage = (
  model: Model,
  ws: PageContext["workspace"],
  { value }: Extract<Message, { readonly _tag: "ChangedLanguage" }>,
) =>
  scheduleAfterEdit(
    {
      ...model,
      languageOverride: I18n.isLocale(value) ? value : null,
    },
    ws?.id,
  );

const onChangedPaymentMethod = (
  model: Model,
  ws: PageContext["workspace"],
  { value }: Extract<Message, { readonly _tag: "ChangedPaymentMethod" }>,
) =>
  scheduleAfterEdit(
    {
      ...model,
      paymentMethodOverride:
        value === "bank_transfer" || value === "cash" || value === "card" || value === "other"
          ? value
          : null,
    },
    ws?.id,
  );

const onChangedNumberOverride = (
  ws: PageContext["workspace"],
  model: Model,
  { value }: Extract<Message, { readonly _tag: "ChangedNumberOverride" }>,
) =>
  canRole(ws?.role, "document.overrideNumber") && model.savedDoc?.status === "issued"
    ? scheduleAfterEdit({ ...model, numberOverride: value }, ws?.id)
    : { model };

const onUpdatedLineField = (
  model: Model,
  ws: PageContext["workspace"],
  { key, field, value }: Extract<Message, { readonly _tag: "UpdatedLineField" }>,
) =>
  scheduleAfterEdit(
    {
      ...model,
      lines: Arr.map(model.lines, (l) => (l.key === key ? { ...l, [field]: value } : l)),
    },
    ws?.id,
  );

const onRemovedLine = (
  model: Model,
  regime: TaxRegime,
  ws: PageContext["workspace"],
  { key }: Extract<Message, { readonly _tag: "RemovedLine" }>,
) =>
  scheduleAfterEdit(
    {
      ...model,
      lines:
        model.lines.length <= 1
          ? [emptyLine(model.nextLineKey, regime)]
          : Arr.filter(model.lines, (l) => l.key !== key),
      nextLineKey: model.lines.length <= 1 ? model.nextLineKey + 1 : model.nextLineKey,
    },
    ws?.id,
  );

const onClickedRetryAutosave = (model: Model, ctx: PageContext) =>
  model.dirty && model.autosaveError !== null ? startDraftWrite(model, "autosave", ctx) : { model };

const onFailedSubmit = (
  model: Model,
  ctx: PageContext,
  { failure }: Extract<Message, { readonly _tag: "FailedSubmit" }>,
) => ({
  model: {
    ...model,
    submitting: false,
    submitError: textOf(translator(ctx.locale), failure.text),
    revisionState: failure.staleRevision ? "stale" : model.revisionState,
  },
});

const onFailedRevision = (
  model: Model,
  ctx: PageContext,
  { failure }: Extract<Message, { readonly _tag: "FailedRevision" }>,
): PageReturn<Model, Message> =>
  model.revisionState === "loading"
    ? {
        model: {
          ...model,
          revisionState: "stale",
          submitError: textOf(translator(ctx.locale), failure.text),
        },
      }
    : { model };

// A draft view omits inherited billing defaults. Compare edits against the defaults
// for the original contact once lookups arrive, without touching the live form.
const withDraftDefaults = (model: Model): Model => {
  const saved = model.savedInput;
  const source = Remote.dataOf(model.sourceDocument);
  if (saved === null || source === undefined || source.doc.revision !== model.savedDoc?.revision)
    return model;
  const defaults = resolveEffective({
    ...model,
    contactId: saved.contact,
    languageOverride: null,
    seriesOverride: null,
    noteOverride: null,
  });
  const input: DocumentInput = {
    ...saved,
    language: defaults.language.value,
    series: defaults.series.value ?? undefined,
    note: defaults.note.value === "" ? undefined : defaults.note.value,
  };
  return { ...model, savedInput: input, confirmedInput: input };
};

const onLoadedLookups = (
  model: Model,
  ws: PageContext["workspace"],
  { seq, data }: Extract<Message, { readonly _tag: "LoadedLookups" }>,
) => {
  const firstLoad = Remote.dataOf(model.lookups) === undefined;
  const lookups = Remote.succeed(model.lookups, seq, data);
  if (lookups === model.lookups) return { model };
  const loaded = { ...model, lookups };
  const synced = startSyncedLookups(firstLoad ? withDraftDefaults(loaded) : loaded, ws?.id);
  const fx = maybeLoadFx(synced.model, ws?.id);
  return { ...fx, commands: [...synced.commands, ...fx.commands] };
};

const onLoadedSourceDocument = (
  model: Model,
  route: Route,
  ctx: PageContext,
  ws: PageContext["workspace"],
  { seq, data }: Extract<Message, { readonly _tag: "LoadedSourceDocument" }>,
) => {
  const sourceDocument = Remote.succeed(model.sourceDocument, seq, data);
  if (sourceDocument === model.sourceDocument) return { model };
  const sourced: Model = { ...model, sourceDocument };
  const hydrated =
    route._tag === "DocumentEdit"
      ? openDraft(sourced, data.doc, data.pending, ctx.locale)
      : hydrateFromDocument(sourced, data.doc, false);
  const local = startLocalLookups(hydrated, ws?.id);
  const synced = startSyncedLookups(local.model, ws?.id);
  const fx = maybeLoadFx(synced.model, ws?.id);
  const commands = [...local.commands, ...synced.commands, ...fx.commands];
  return route._tag === "DocumentNew" && route.from?._tag === "Duplicate"
    ? scheduleAfterEdit(fx.model, ws?.id, commands)
    : { ...fx, commands };
};

const onLoadedPendingDraft = (
  model: Model,
  ws: PageContext["workspace"],
  { seq, data }: Extract<Message, { readonly _tag: "LoadedPendingDraft" }>,
) => {
  const pendingDraft = Remote.succeed(model.pendingDraft, seq, data);
  if (pendingDraft === model.pendingDraft) return { model };
  const hydrated = hydrateFromInput({ ...model, pendingDraft }, data.input);
  const opened: Model = {
    ...hydrated,
    pending: data.pending,
    pendingCreate: data.intentId,
    savedInput: data.input,
    confirmedInput: data.input,
    waitForSync: false,
    createSynced: false,
  };
  return maybeLoadFx(opened, ws?.id);
};

const onLoadedSyncedLookups = (
  model: Model,
  ws: PageContext["workspace"],
  { seq, data }: Extract<Message, { readonly _tag: "LoadedSyncedLookups" }>,
) => {
  const firstLoad = Remote.dataOf(model.syncedLookups) === undefined;
  const syncedLookups = Remote.succeed(model.syncedLookups, seq, data);
  if (syncedLookups === model.syncedLookups) return { model };
  let next: Model = { ...model, syncedLookups };
  if (firstLoad) next = withDraftDefaults(next);
  if (next.templateSeed.fallbackId !== null && !next.dirty) {
    const tpl = Arr.findFirst(
      data.templates,
      (template) => template.id === next.templateSeed.fallbackId,
    ).pipe(Option.getOrUndefined);
    next = { ...next, templateSeed: { ...next.templateSeed, fallbackId: null } };
    if (tpl !== undefined) next = applyTemplateToModel(next, tpl);
  }
  return maybeLoadFx(next, ws?.id);
};

const onSelectedTemplate = (
  model: Model,
  ws: PageContext["workspace"],
  { templateId }: Extract<Message, { readonly _tag: "SelectedTemplate" }>,
): PageReturn<Model, Message> => {
  if (ws === null || templateId === "") return { model };
  const decoded = Schema.decodeOption(TemplateId)(templateId);
  if (Option.isNone(decoded)) return { model };
  const seq = model.templateSeed.seq + 1;
  return {
    model: { ...model, templateSeed: { seq, fallbackId: null }, submitError: null },
    commands: [loadTemplatePreviewCommand(ws.id, decoded.value, seq, true)],
  };
};

const onLoadedTemplateSeed = (
  model: Model,
  ws: PageContext["workspace"],
  { seq, input, scheduleEdit }: Extract<Message, { readonly _tag: "LoadedTemplateSeed" }>,
): PageReturn<Model, Message> => {
  if (seq !== model.templateSeed.seq || (!scheduleEdit && model.dirty)) return { model };
  const seeded = hydrateFromInput(
    { ...model, templateSeed: { ...model.templateSeed, fallbackId: null }, submitError: null },
    input,
  );
  const fxRes = maybeLoadFx(seeded, ws?.id);
  return scheduleEdit ? scheduleAfterEdit(fxRes.model, ws?.id, fxRes.commands) : fxRes;
};

const applyCachedTemplateFallback = (
  model: Model,
  ws: PageContext["workspace"],
  templateId: string,
  scheduleEdit: boolean,
): PageReturn<Model, Message> => {
  const tpl = Arr.findFirst(lookupsData(model)?.templates ?? [], (t) => t.id === templateId).pipe(
    Option.getOrUndefined,
  );
  if (tpl === undefined) {
    return Remote.dataOf(model.syncedLookups) === undefined
      ? { model: { ...model, templateSeed: { ...model.templateSeed, fallbackId: templateId } } }
      : { model };
  }
  const fxRes = maybeLoadFx(
    applyTemplateToModel(
      { ...model, templateSeed: { ...model.templateSeed, fallbackId: null } },
      tpl,
    ),
    ws?.id,
  );
  return scheduleEdit ? scheduleAfterEdit(fxRes.model, ws?.id, fxRes.commands) : fxRes;
};

const onFailedTemplateSeed = (
  model: Model,
  ws: PageContext["workspace"],
  ctx: PageContext,
  {
    seq,
    templateId,
    scheduleEdit,
    failure,
  }: Extract<Message, { readonly _tag: "FailedTemplateSeed" }>,
): PageReturn<Model, Message> => {
  if (seq !== model.templateSeed.seq || (!scheduleEdit && model.dirty)) return { model };
  if (failure.tag === "Offline") {
    return applyCachedTemplateFallback(model, ws, templateId, scheduleEdit);
  }
  return scheduleEdit
    ? { model: { ...model, submitError: textOf(translator(ctx.locale), failure.text) } }
    : { model };
};

const onSelectedContact = (
  model: Model,
  ws: PageContext["workspace"],
  { contactId }: Extract<Message, { readonly _tag: "SelectedContact" }>,
) => {
  const fxRes = maybeLoadFx({ ...model, contactId, submitError: null }, ws?.id);
  return scheduleAfterEdit(fxRes.model, ws?.id, fxRes.commands);
};

const onSubmittedAres = (ws: PageContext["workspace"], model: Model) => {
  if (
    ws === null ||
    model.aresBusy ||
    writeFreezesForm(model) ||
    !canRole(ws.role, "document.draft")
  )
    return { model };
  const ico = Str.trim(model.aresIco);
  return {
    model: { ...model, aresBusy: true, aresError: null },
    commands: [
      apiCommand(
        Message,
        "AresQuickAdd",
        (c) =>
          c.contacts.fromIco({
            params: { workspaceId: ws.id },
            payload: { ico, role: "customer" },
          }),
        (raw): Message => {
          const contact = readContact(raw);
          if (contact === undefined) {
            return Message.AresFailed({
              failure: {
                tag: "Unexpected",
                surface: "inline",
                text: { key: "error.unknown" },
                issues: [],
                retryable: true,
                staleRevision: false,
                freshBotProof: false,
                requestId: null,
              },
            });
          }
          return Message.AresSucceeded({ contact });
        },
        (failure): Message => Message.AresFailed({ failure }),
      ),
    ],
  };
};

const onAresSucceeded = (
  model: Model,
  ws: PageContext["workspace"],
  ctx: PageContext,
  { contact }: Extract<Message, { readonly _tag: "AresSucceeded" }>,
) => {
  const data = lookupsData(model);
  const nextLookups =
    data === undefined || model.lookups._tag !== "Loaded"
      ? model.lookups
      : {
          ...model.lookups,
          data: {
            ...data,
            contacts: [
              contact,
              ...Arr.filter(data.contacts, (existing) => existing.id !== contact.id),
            ],
          },
        };
  const fx = maybeLoadFx(
    {
      ...model,
      lookups: nextLookups,
      contactId: contact.id,
      aresOpen: false,
      aresIco: "",
      aresBusy: false,
      aresError: null,
    },
    ws?.id,
  );
  return {
    ...scheduleAfterEdit(fx.model, ws?.id, fx.commands),
    outMessage: Intent_.toast(txt(ctx.locale, "aresAdded")),
  };
};

const onChangedIssuedOn = (
  model: Model,
  ws: PageContext["workspace"],
  { value }: Extract<Message, { readonly _tag: "ChangedIssuedOn" }>,
) => {
  const fxRes = maybeLoadFx({ ...model, issuedOn: value }, ws?.id);
  return scheduleAfterEdit(fxRes.model, ws?.id, fxRes.commands);
};

const onChangedTaxableSupplyOn = (
  model: Model,
  ws: PageContext["workspace"],
  { value }: Extract<Message, { readonly _tag: "ChangedTaxableSupplyOn" }>,
) => {
  const fxRes = maybeLoadFx({ ...model, taxableSupplyOn: value }, ws?.id);
  return scheduleAfterEdit(fxRes.model, ws?.id, fxRes.commands);
};

const onChangedCurrency = (
  model: Model,
  ws: PageContext["workspace"],
  { value }: Extract<Message, { readonly _tag: "ChangedCurrency" }>,
) => {
  const fxRes = maybeLoadFx({ ...model, currencyOverride: value === "" ? null : value }, ws?.id);
  return scheduleAfterEdit(fxRes.model, ws?.id, fxRes.commands);
};

const onClearedCurrency = (model: Model, ws: PageContext["workspace"]) => {
  const fxRes = maybeLoadFx({ ...model, currencyOverride: null }, ws?.id);
  return scheduleAfterEdit(fxRes.model, ws?.id, fxRes.commands);
};

const onToggledManualFx = (
  model: Model,
  ws: PageContext["workspace"],
  { checked }: Extract<Message, { readonly _tag: "ToggledManualFx" }>,
) => {
  const fxRes = maybeLoadFx({ ...model, manualFx: checked }, ws?.id);
  return scheduleAfterEdit(fxRes.model, ws?.id, fxRes.commands);
};

const onAddedPriceListItem = (
  model: Model,
  regime: TaxRegime,
  ws: PageContext["workspace"],
  { itemId }: Extract<Message, { readonly _tag: "AddedPriceListItem" }>,
) => {
  const data = lookupsData(model);
  const item = Arr.findFirst(data?.priceList ?? [], (p) => p.id === itemId).pipe(
    Option.getOrUndefined,
  );
  if (item === undefined) return { model };
  const line: EditorLine = {
    key: `l${model.nextLineKey}`,
    itemId: item.id,
    description:
      item.description !== null && item.description !== ""
        ? `${item.name} — ${item.description}`
        : item.name,
    quantity: "1",
    unit: item.unit ?? "",
    unitPrice: decimalToInput(item.unitPrice),
    vat: item.vat ?? (regime === "vat_payer" ? "standard" : "outside_scope"),
  };
  return scheduleAfterEdit(
    {
      ...model,
      lines: [...model.lines, line],
      nextLineKey: model.nextLineKey + 1,
    },
    ws?.id,
  );
};

const onMovedLine = (
  model: Model,
  ws: PageContext["workspace"],
  { key, direction }: Extract<Message, { readonly _tag: "MovedLine" }>,
) => {
  const idx = Option.getOrElse(
    Arr.findFirstIndex(model.lines, (l) => l.key === key),
    () => -1,
  );
  if (idx < 0) return { model };
  const swap = direction === "up" ? idx - 1 : idx + 1;
  if (swap < 0 || swap >= model.lines.length) return { model };
  const copyLines = [...model.lines];
  const current = copyLines[idx];
  const target = copyLines[swap];
  if (current === undefined || target === undefined) return { model };
  copyLines[idx] = target;
  copyLines[swap] = current;
  return scheduleAfterEdit({ ...model, lines: copyLines }, ws?.id);
};

const onDebouncedPreview = (
  ws: PageContext["workspace"],
  model: Model,
  ctx: PageContext,
  { seq }: Extract<Message, { readonly _tag: "DebouncedPreview" }>,
): PageReturn<Model, Message> => {
  const retry = model.serverPreview._tag === "Failed";
  if (ws === null || seq !== model.previewSeq || (!retry && model.serverPreview._tag !== "Idle")) {
    return { model };
  }
  const built = buildDocumentInput(model, ctx.locale);
  if (!built.ok) return { model };
  return {
    model: { ...model, serverPreview: { _tag: "Loading", seq } },
    commands: [
      apiCommand(
        Message,
        "PreviewDocument",
        (c) =>
          c.documents.preview({
            params: { workspaceId: ws.id },
            payload: built.input,
          }),
        (doc): Message => Message.GotPreview({ seq, doc }),
        (failure): Message => Message.FailedPreview({ seq, failure }),
      ),
    ],
  };
};

const onGotPreview = (
  model: Model,
  regime: TaxRegime,
  { seq, doc }: Extract<Message, { readonly _tag: "GotPreview" }>,
) => {
  const serverPreview = Remote.succeed(model.serverPreview, seq, doc);
  if (serverPreview === model.serverPreview) return { model };
  const local = computePreview(model, regime);
  return {
    model: {
      ...model,
      serverPreview,
      calcDrift: local !== null && !ViewModels.sameBreakdown(local.breakdown, doc.totals),
    },
  };
};

const onAutosaveDue = (
  ws: PageContext["workspace"],
  model: Model,
  ctx: PageContext,
  { seq }: Extract<Message, { readonly _tag: "AutosaveDue" }>,
) => {
  if (
    ws === null ||
    seq !== model.previewSeq ||
    !model.dirty ||
    !canWriteDraft(model, "autosave", ws)
  ) {
    return { model };
  }
  const ready = { ...model, autosaveReady: true };
  return model.draftWrite === null ? startDraftWrite(ready, "autosave", ctx) : { model: ready };
};

const onGotRequestKey = (
  model: Model,
  ws: PageContext["workspace"],
  { key }: Extract<Message, { readonly _tag: "GotRequestKey" }>,
) => {
  const write = model.draftWrite;
  if (ws === null || write === null || !write.running) return { model };
  const operation = write.operation;
  if (operation._tag === "Edit" || operation.key !== null) return { model };
  if (!canWriteDraft(model, write.intent, ws)) return { model: { ...model, draftWrite: null } };
  return runDraftWrite(model, { ...write, operation: { ...operation, key } }, ws.id);
};

const onDraftWriteSucceeded = (
  model: Model,
  ws: PageContext["workspace"],
  ctx: PageContext,
  { doc }: Extract<Message, { readonly _tag: "DraftWriteSucceeded" }>,
) => {
  const write = model.draftWrite;
  if (write === null || !write.running) return { model };
  const savedInput = "input" in write.operation ? write.operation.input : model.savedInput;
  const saved: Model = {
    ...model,
    savedDoc: doc,
    savedInput,
    confirmedInput: savedInput,
    // Online, the store drained this document's queue before confirming.
    pending: [],
    pendingCreate: null,
    createSynced: false,
    draftWrite: null,
    dirty: write.seq !== model.previewSeq,
    revisionState: "current",
    revisionChanges: [],
    autosaveError: null,
    submitError: null,
  };
  if (write.intent === "issue" && write.operation._tag === "Edit") {
    if (ws === null || saved.dirty || !canWriteDraft(saved, "issue", ws)) return { model: saved };
    return runDraftWrite(
      saved,
      {
        ...write,
        operation: { _tag: "IssueDraft", id: doc.id, revision: doc.revision, key: null },
      },
      ws.id,
    );
  }
  if (write.intent !== "autosave") return showSavedDocument(saved, doc);
  return saved.dirty && saved.autosaveReady
    ? startDraftWrite(saved, "autosave", ctx)
    : { model: saved };
};

/** The chained edit found its create gone from the outbox, so nothing was queued. */
const onRefusedSyncedCreate = (model: Model): PageReturn<Model, Message> => {
  const write = model.draftWrite;
  if (write === null || !write.running) return { model };
  const pending = Arr.filter(model.pending, (edit) => edit.intentId !== model.pendingCreate);
  return {
    model: { ...model, pending, draftWrite: null, createSynced: true, autosaveError: null },
  };
};

const isQueued = (edits: ReadonlyArray<PendingEdit>, intentId: string): boolean =>
  Arr.some(edits, (edit) => edit.intentId === intentId);

/**
 * The outbox changed: keep the pending edits still in it, with their current state. A queued
 * create that left it ends this session's writes (see `createSynced`). A confirmed draft whose own
 * edits all drained re-reads its revision, so the next edit is not a 412 against the user's own
 * synced change. An own edit last seen waiting on the user (Stale, Blocked, Unconfirmed,
 * NeedsSignIn) may have been discarded: its input counts as unsaved again and there is no re-read,
 * so a later save goes through the 412 review. Edits from an earlier session re-read once all left.
 */
const onReadOutbox = (
  model: Model,
  ws: PageContext["workspace"],
  { epoch, edits }: Extract<Message, { readonly _tag: "ReadOutbox" }>,
): PageReturn<Model, Message> => {
  if (epoch !== model.outboxEpoch) return { model };
  const pending = Arr.filter(edits, (edit) => isQueued(model.pending, edit.intentId));
  const gone = Arr.filter(model.pending, (own) => !isQueued(edits, own.intentId));
  const createGone = model.pendingCreate !== null && !isQueued(edits, model.pendingCreate);
  const discarded = !model.waitForSync && Arr.some(gone, (edit) => edit.attention);
  const next: Model = {
    ...(discarded ? { ...model, savedInput: model.confirmedInput, dirty: true } : model),
    pending,
    createSynced: model.createSynced || createGone,
  };
  const doc = model.savedDoc;
  const drained = pending.length === 0 && gone.length > 0 && !discarded;
  return ws !== null && doc !== null && drained
    ? { model: { ...next, rereading: true }, commands: [syncedDraftCommand(ws.id, doc.id)] }
    : { model: next };
};

const syncedDraftCommand = (workspaceId: WorkspaceId, id: DocumentView["id"]) =>
  storeCommand(
    Message,
    "ReadSyncedDraft",
    cachedGet(
      { collection: "documents", workspaceId, id, policy: "serverOnly" },
      (doc, meta): Message => Message.LoadedSyncedDraft({ doc, pending: meta.pending }),
      (): Message => Message.FailedSyncedDraft(),
    ),
  );

const checkCachedRevisionCommand = (
  workspaceId: WorkspaceId,
  id: DocumentView["id"],
  seq: number,
) =>
  storeCommand(
    Message,
    "CheckCachedDocumentRevision",
    cachedGet(
      { collection: "documents", workspaceId, id },
      (doc): Message => Message.CachedRevisionRead({ seq, id: doc.id, revision: doc.revision }),
      (): Message => Message.FailedCachedRevisionRead({ seq }),
    ),
  );

/** Patch fields `hydrateFromDocument` does not read back; the form's own values stand in. */
const UNREAD_FIELDS: ReadonlyArray<string> = [
  "orderNumber",
  "note",
  "language",
  "series",
  "bankAccount",
];

/** The same comparison as a draft patch, over the fields a document reads back into the form. */
const sameContent = (model: Model, doc: DocumentView, locale: PageContext["locale"]): boolean => {
  const built = buildDocumentInput(hydrateFromDocument(model, doc, true), locale);
  const saved = model.savedInput;
  if (!built.ok || saved === null) return false;
  // Both ways: a patch skips fields its input leaves out, such as a cleared variable symbol.
  const differing = [
    ...Struct.keys(buildDraftPatch(built.input, saved)),
    ...Struct.keys(buildDraftPatch(saved, built.input)),
  ];
  return Arr.every(differing, (field) => Arr.contains(UNREAD_FIELDS, field));
};

/** The re-read revision continues this session: no conflict review, same status, unlocked. */
const continuesDraft = (model: Model, saved: DocumentView, doc: DocumentView): boolean =>
  model.revisionState === "current" &&
  doc.status === saved.status &&
  !doc.locked &&
  doc.revision > saved.revision;

/**
 * Settles a newer confirmed revision. Edits from an earlier session reopen the draft from it unless
 * the user typed meanwhile. The user's own synced input adopts it; content that differs from that
 * input changed elsewhere, so it goes through the stale review and is never adopted silently. The
 * form then counts as unsaved against the confirmed input, so saving it reasserts the user's edits.
 */
const adoptRevision = (model: Model, doc: DocumentView, locale: PageContext["locale"]): Model => {
  if (model.waitForSync && !model.dirty) return openDraft(model, doc, [], locale);
  return !model.waitForSync && sameContent(model, doc, locale)
    ? { ...model, savedDoc: doc, confirmedInput: model.savedInput }
    : {
        ...model,
        savedInput: model.confirmedInput,
        dirty: true,
        revisionState: "stale",
        submitError: txt(locale, "changedElsewhere"),
      };
};

/**
 * Settles the re-read after the draft's own edits drained; the form keeps its input. A newer edit
 * queued meanwhile, here or in another tab, waits again. A conflict review, a status change or a
 * lock keeps the old revision for the 412 path.
 */
const syncedDraft = (
  model: Model,
  doc: DocumentView,
  pending: ReadonlyArray<PendingEdit>,
  locale: PageContext["locale"],
) => {
  const saved = model.savedDoc;
  if (saved === null || saved.id !== doc.id || model.pending.length > 0) return model;
  const queued = pendingFor(pending, doc.id);
  if (queued.length > 0) return { ...model, pending: queued, outboxEpoch: model.outboxEpoch + 1 };
  return continuesDraft(model, saved, doc) ? adoptRevision(model, doc, locale) : model;
};

/** The re-read settled: writes held meanwhile resume (autosave restarts if it was due). */
const afterSyncedRead = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  if (!model.rereading) return { model };
  const next: Model = {
    ...model,
    rereading: false,
    // Earlier-session edits still queued (seen by the re-read) keep holding writes.
    waitForSync: model.waitForSync && model.pending.length > 0,
  };
  return next.dirty && next.autosaveReady && next.draftWrite === null
    ? startDraftWrite(next, "autosave", ctx)
    : { model: next };
};

const onLoadedSyncedDraft = (
  model: Model,
  ctx: PageContext,
  { doc, pending }: Extract<Message, { readonly _tag: "LoadedSyncedDraft" }>,
): PageReturn<Model, Message> =>
  model.rereading ? afterSyncedRead(syncedDraft(model, doc, pending, ctx.locale), ctx) : { model };

const isWorkspaceOutbox =
  (workspaceId: WorkspaceId) =>
  (change: LocalChange): boolean =>
    change._tag === "Outbox" &&
    change.scope._tag === "Workspace" &&
    change.scope.workspaceId === workspaceId;

/**
 * Reads once on start too: the queue may have drained before the subscription started. The start
 * read runs alongside the change feed, so a drain committed during that read still yields a read.
 */
const outboxMessages = ([workspaceId, epoch]: readonly [WorkspaceId, number]) =>
  LocalStore.pipe(
    Effect.map((store) =>
      store.changes.pipe(
        Stream.filter(isWorkspaceOutbox(workspaceId)),
        Stream.merge(Stream.succeed(null)),
        Stream.mapEffect(() => Effect.option(store.outbox({ _tag: "Workspace", workspaceId }))),
        Stream.filter(Option.isSome),
        Stream.map((read) => Message.ReadOutbox({ epoch, edits: pendingEdits(read.value) })),
      ),
    ),
    Stream.unwrap,
  );

/** Offline: the write is accepted locally, so the editor settles as after a save and keeps going. */
const onDraftWriteQueued = (
  model: Model,
  ctx: PageContext,
  { edit }: Extract<Message, { readonly _tag: "DraftWriteQueued" }>,
): PageReturn<Model, Message> => {
  const write = model.draftWrite;
  if (write === null || !write.running) return { model };
  const operation = write.operation;
  const queued: Model = {
    ...model,
    savedInput: "input" in operation ? operation.input : model.savedInput,
    pending: [...model.pending, edit],
    outboxEpoch: model.outboxEpoch + 1,
    pendingCreate: operation._tag === "Create" ? edit.intentId : model.pendingCreate,
    draftWrite: null,
    dirty: write.seq !== model.previewSeq,
    autosaveError: null,
    // Issuing needs the server; the queued draft is issued once it syncs.
    submitError: write.intent === "issue" ? txt(ctx.locale, "issueNeedsSync") : null,
  };
  return write.intent === "autosave" && queued.dirty && queued.autosaveReady
    ? startDraftWrite(queued, "autosave", ctx)
    : { model: queued };
};

const onDraftWriteFailed = (
  model: Model,
  ctx: PageContext,
  { failure }: Extract<Message, { readonly _tag: "DraftWriteFailed" }>,
) => {
  const write = model.draftWrite;
  if (write === null || !write.running) return { model };
  const error = textOf(translator(ctx.locale), failure.text);
  const draftWrite = preserveRequestKey(failure) ? { ...write, running: false } : null;
  const failed: Model = {
    ...model,
    draftWrite,
    reviewBaseline:
      failure.staleRevision && write.operation._tag === "Edit"
        ? write.operation.input
        : model.reviewBaseline,
    revisionState: failure.staleRevision ? "stale" : model.revisionState,
    ...(write.intent === "autosave" ? { autosaveError: error } : { submitError: error }),
  };
  return write.intent === "autosave" &&
    draftWrite === null &&
    !failure.staleRevision &&
    write.seq !== model.previewSeq &&
    model.autosaveReady
    ? startDraftWrite(failed, "autosave", ctx)
    : { model: failed };
};

const onClickedSaveIssued = (ws: PageContext["workspace"], model: Model, ctx: PageContext) => {
  if (
    ws === null ||
    model.submitting ||
    model.savedDoc?.status !== "issued" ||
    retainedVariableSymbol(model) !== undefined ||
    model.savedDoc.locked ||
    model.aresBusy ||
    (model.revisionState !== "current" && model.revisionState !== "review") ||
    !canRole(ws.role, "document.edit")
  ) {
    return { model };
  }
  const built = buildDocumentInput(model, ctx.locale);
  if (!built.ok) return { model: { ...model, submitError: built.error } };
  const allowNumberOverride = canRole(ws.role, "document.overrideNumber");
  const { series: _draftSeries, ...changes } = buildDraftPatch(built.input, model.savedInput);
  const patch: Types.Mutable<DocumentPatch> = changes;
  const number = Str.trim(model.numberOverride);
  if (allowNumberOverride && number !== "" && number !== model.savedDoc.number)
    patch.number = number;
  if (model.refreshParties) patch.refreshParties = true;
  const { id: editId, revision: editRev } = model.savedDoc;
  return {
    model: { ...model, submitting: true, submitError: null },
    commands: [
      // Editing an issued document is online only (ADR-0014): it can override the number.
      apiCommand(
        Message,
        "SaveIssuedEdit",
        (c) =>
          c.documents.edit({
            status: "issued",
            params: { workspaceId: ws.id, documentId: editId },
            headers: ifMatch(editRev),
            payload: patch,
          }),
        (doc): Message => Message.SavedDocument({ doc }),
        (failure): Message => Message.FailedSubmit({ failure }),
      ),
    ],
  };
};

const onClickedReloadRevision = (
  model: Model,
  ws: PageContext["workspace"],
): PageReturn<Model, Message> => {
  const doc = model.savedDoc;
  if (ws === null || doc === null || model.revisionState !== "stale") return { model };
  return {
    model: { ...model, revisionState: "loading" },
    commands: [
      storeCommand(
        Message,
        "ReloadDocumentRevision",
        cachedGet(
          {
            collection: "documents",
            workspaceId: ws.id,
            id: doc.id,
            policy: "serverOnly",
          },
          // Reviewing a stale draft needs the server's revision; a cached copy is no newer.
          (loadedDoc, meta): Message =>
            meta.source === "cache"
              ? Message.FailedRevision({ failure: failureOf(Api.UiError.offline) })
              : Message.LoadedRevision({ doc: loadedDoc }),
          (failure): Message => Message.FailedRevision({ failure }),
        ),
      ),
    ],
  };
};

const onLoadedRevision = (
  model: Model,
  ctx: PageContext,
  { doc }: Extract<Message, { readonly _tag: "LoadedRevision" }>,
): PageReturn<Model, Message> => {
  const previous = model.savedDoc;
  if (previous === null || model.revisionState !== "loading" || previous.id !== doc.id) {
    return { model };
  }
  const canContinue = previous.status === doc.status && !doc.locked;
  return {
    model: {
      ...model,
      savedDoc: doc,
      revisionState: canContinue ? "review" : "blocked",
      revisionChanges: changedDocumentFields(previous, doc, ctx.locale),
      submitError: null,
      autosaveError: null,
    },
  };
};

const retrySourceDocument = (model: Model, workspaceId: WorkspaceId, sourceId: DocumentId) => {
  const sourceDocument = Remote.load<typeof SourceDocumentData.Type>(model.sourceDocument);
  return {
    model: { ...model, sourceDocument },
    commands: [loadSourceDocumentCommand(workspaceId, sourceId, Remote.seqOf(sourceDocument))],
  };
};

const retryEditorLookups = (model: Model, workspaceId: WorkspaceId, pendingId: string | null) => {
  const commands: Array<PageCommand<Message>> = [];
  let next = model;
  if (pendingId !== null && model.pendingDraft._tag === "Failed") {
    const pendingDraft = Remote.load<typeof PendingDraftData.Type>(model.pendingDraft);
    next = { ...next, pendingDraft };
    commands.push(loadPendingDraftCommand(workspaceId, pendingId, Remote.seqOf(pendingDraft)));
  }
  if (model.lookups._tag === "Failed" || model.lookups._tag === "Idle") {
    const lookups = Remote.load<typeof LookupsData.Type>(model.lookups);
    next = { ...next, lookups };
    commands.push(loadLookupsCommand(workspaceId, Remote.seqOf(lookups)));
  }
  const synced = startSyncedLookups(next, workspaceId);
  return { model: synced.model, commands: [...commands, ...synced.commands] };
};

const onClickedRetry = (ws: PageContext["workspace"], model: Model, route: Route) => {
  if (ws === null) return { model };
  const sourceId = sourceDocumentId(route);
  if (sourceId !== null && model.sourceDocument._tag === "Failed") {
    return retrySourceDocument(model, ws.id, sourceId);
  }
  const pendingId =
    route._tag === "DocumentNew" && route.from?._tag === "Pending" ? route.from.id : null;
  return retryEditorLookups(model, ws.id, pendingId);
};

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (model: Model, ctx: PageContext): string => {
  if (model.savedDoc?.status === "issued") return txt(ctx.locale, "editIssuedTitle");
  if (model.route._tag === "DocumentEdit" || model.savedDoc !== null) {
    return txt(ctx.locale, "editDraftTitle");
  }
  return model.kind === "proforma"
    ? txt(ctx.locale, "newProformaTitle")
    : txt(ctx.locale, "newInvoiceTitle");
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const computePreview = (model: Model, regime: TaxRegime): ViewModels.LivePreview | null => {
  const effective = resolveEffective(model);
  const data = lookupsData(model);
  const taxPoint = isIsoDateString(model.taxableSupplyOn) ? model.taxableSupplyOn : todayPrague();
  const previewLines: Array<ViewModels.PreviewLine> = Arr.map(model.lines, (l) => ({
    quantity:
      Str.trim(l.quantity) === ""
        ? BigDecimal.fromBigInt(1n)
        : (parseDecimalText(l.quantity) ?? BigDecimal.fromBigInt(0n)),
    unitPrice: parseDecimalText(l.unitPrice) ?? BigDecimal.fromBigInt(0n),
    treatment: l.vat,
  }));

  const res = ViewModels.calculate({
    lines: previewLines,
    currency: effective.currency.value,
    taxPoint,
    pricesIncludeVat: model.pricesIncludeVat,
    fx: previewFx(model, effective.currency.value),
    paymentRounding: data?.workspace?.defaults?.paymentRounding ?? "none",
    direction: "outgoing",
    taxRegime: regime,
    kind: model.kind,
  });
  return Result.isSuccess(res) ? res.success : null;
};

const previewFx = (model: Model, currency: CurrencyCode): ViewModels.FxRate | null => {
  if (currency === "CZK") return null;
  const cnbFx = Remote.dataOf(model.fxLookup);
  const manual = manualFxRate(model);
  if (manual !== null) return manual;
  return cnbFx === undefined ? null : { rate: cnbFx.rate, quantity: cnbFx.quantity };
};

const manualFxRate = (model: Model): ViewModels.FxRate | null => {
  if (!model.manualFx) return null;
  const rate = parseDecimalText(model.fxRateInput);
  const quantity = Number.parseInt(model.fxQuantityInput, 10);
  return rate !== undefined && Number.isInteger(quantity) && quantity >= 1
    ? { rate, quantity }
    : null;
};

const editorNotices = (model: Model, ctx: PageContext, send: Send<Message>) => {
  const { locale } = ctx;
  if (model.conflict === undefined) return renderEditorError(send, locale, model);
  return (
    <div class={ui.stack}>
      {
        <InlineReview
          ctx={ctx}
          state={model.conflict}
          act={(action) => send(draftReviewMessage(action))}
          field={draftField(model)}
          ready={
            model.conflict.staged !== null &&
            reviewedDraftPayload(model, model.conflict.staged, ctx) !== undefined
          }
        />
      }
      {model.serverPreview._tag === "Failed" && (
        <Banner
          tone="error"
          text={textOf(translator(locale), model.serverPreview.failure.text)}
          action={
            <Button
              label={sharedCopy(locale, "retry")}
              onClick={send(Message.DebouncedPreview({ seq: model.previewSeq }))}
            />
          }
        />
      )}
      {model.submitError !== null && model.revisionState !== "stale" && (
        <Banner tone="error" text={model.submitError} />
      )}
    </div>
  );
};

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const { locale } = ctx;
  const ws = ctx.workspace;
  if (ws === null) {
    return (
      <Page>
        <Banner text={sharedCopy(locale, "noWorkspace")} tone="error" />
      </Page>
    );
  }

  const data = lookupsData(model);
  const issuedIso = isIsoDateString(model.issuedOn) ? model.issuedOn : todayPrague();
  const mayEdit =
    canRole(ws.role, "document.edit") &&
    (model.savedDoc === null ||
      (!model.savedDoc.locked && model.savedDoc.status !== "cancelled")) &&
    model.revisionState !== "blocked";
  const retainedSymbol = retainedVariableSymbol(model);
  if (model.conflict !== undefined && (!mayEdit || EditReviewFlow.denied(model.conflict, ctx)))
    return (
      <Page>
        <Banner text={translator(locale).t("error.forbidden")} tone="error" />
      </Page>
    );

  return (
    <Page>
      <PageHeader
        title={title(model, ctx)}
        subtitle={txt(locale, "subtitle")}
        actions={renderEditorActions(send, locale, model, ws, mayEdit, retainedSymbol)}
      />
      {editorNotices(model, ctx, send)}
      {!mayEdit && <Banner text={txt(locale, "readOnly")} tone="info" />}
      {renderSyncedNotice(locale, model, ws)}
      {model.conflict === undefined && renderWaitNotice(locale, model)}
      {renderRevisionNotice(locale, model)}
      {renderDraftStatus(locale, model)}
      {renderRegimeNotice(locale, ws.taxRegime)}
      <div class="grid grid-cols-1 items-start gap-5 @[760px]:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.95fr)]">
        <fieldset class="m-0 min-w-0 border-0 p-0" disabled={!mayEdit || writeFreezesForm(model)}>
          {renderEditorForm(send, locale, model, data, ws, issuedIso, retainedSymbol)}
        </fieldset>
        {renderEditorPreview(locale, model, data, ws.taxRegime, issuedIso)}
      </div>
    </Page>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);

type EditorSubscriptions = ReadonlyArray<Subscription.Subscription<Message, LocalStore>>;

const subscriptionsImpl = (ctx: PageContext, model: Model): EditorSubscriptions =>
  ctx.workspace !== null && model.pending.length > 0
    ? [
        Subscription.make(
          "documents-editor-outbox",
          [ctx.workspace.id, model.outboxEpoch] as const,
          outboxMessages,
        ),
      ]
    : [];

/** Watches this Workspace's outbox only while the editor has queued edits. */
export const subscriptions: {
  (model: Model): (ctx: PageContext) => EditorSubscriptions;
  (ctx: PageContext, model: Model): EditorSubscriptions;
} = Fn.dual(2, subscriptionsImpl);

const cacheSubscriptionsImpl = (ctx: PageContext, model: Model): EditorSubscriptions => {
  const doc = model.savedDoc;
  const ws = ctx.workspace;
  if (ws === null) return [];
  return [
    ...EditReviewFlow.subscriptions(
      ctx,
      "documents.editDraft",
      doc?.status === "draft" && canRole(ws.role, "document.edit") ? doc.id : undefined,
      model.reviewEpoch ?? 0,
      draftReviewMessage,
    ),
    Subscription.make("editor-local-lookups", [ws.id] as const, ([workspaceId]) =>
      Stream.map(localCacheChanges(workspaceId, ["contacts", "priceListItems"]), () =>
        Message.LocalLookupsChanged(),
      ),
    ),
    Subscription.make("editor-synced-lookups", [ws.id] as const, ([workspaceId]) =>
      Stream.map(localCacheChanges(workspaceId, []), () => Message.SyncedLookupsChanged()),
    ),
    ...(doc === null
      ? []
      : [
          Subscription.make("document-editor-cache", [ws.id, doc.id] as const, ([workspaceId]) =>
            Stream.map(localCacheChanges(workspaceId, ["documents"]), () => Message.CacheChanged()),
          ),
        ]),
  ];
};

export const cacheSubscriptions: {
  (model: Model): (ctx: PageContext) => EditorSubscriptions;
  (ctx: PageContext, model: Model): EditorSubscriptions;
} = Fn.dual(2, cacheSubscriptionsImpl);

const renderEditorActions = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  ws: NonNullable<PageContext["workspace"]>,
  mayEdit: boolean,
  retainedSymbol: string | undefined,
) => {
  const isIssuedEdit = model.savedDoc?.status === "issued";
  return [
    <LinkButton
      label={txt(locale, "backToList")}
      href={
        isIssuedEdit && model.savedDoc !== null
          ? href({ _tag: "Document", ws: ws.slug, id: model.savedDoc.id, tab: "preview" })
          : href({ _tag: "Documents", ws: ws.slug, query: {} })
      }
      variant="ghost"
    />,
    ...renderSaveChangesAction(send, locale, model, isIssuedEdit && mayEdit, retainedSymbol),
    ...renderDraftActions(send, locale, model, ws, retainedSymbol),
  ];
};

const renderSaveChangesAction = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  show: boolean,
  retainedSymbol: string | undefined,
) =>
  show
    ? [
        <Button
          label={txt(locale, "saveChanges")}
          onClick={send(Message.ClickedSaveIssued())}
          variant="primary"
          busy={model.submitting}
          disabled={
            model.submitting ||
            retainedSymbol !== undefined ||
            model.aresBusy ||
            model.revisionState === "stale" ||
            model.revisionState === "loading"
          }
        />,
      ]
    : [];

const renderDraftActions = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  ws: NonNullable<PageContext["workspace"]>,
  retainedSymbol: string | undefined,
) => {
  const activeWrite = model.draftWrite?.running === true;
  const blockedFor = (intent: WriteIntent) =>
    retainedSymbol !== undefined ||
    model.aresBusy ||
    writesWait(model) ||
    (model.draftWrite !== null && (model.draftWrite.running || model.draftWrite.intent !== intent));
  return [
    ...((model.route._tag === "DocumentNew" || model.revisionState === "review") &&
    canWriteDraft(model, "save_draft", ws)
      ? [
          <Button
            label={txt(locale, "saveDraft")}
            onClick={send(Message.ClickedSaveDraft())}
            busy={activeWrite && model.draftWrite?.intent === "save_draft"}
            disabled={blockedFor("save_draft")}
          />,
        ]
      : []),
    ...(canWriteDraft(model, "issue", ws)
      ? [
          <Button
            label={txt(locale, "issue")}
            onClick={send(Message.ClickedIssue())}
            variant="primary"
            busy={activeWrite && model.draftWrite?.intent === "issue"}
            disabled={blockedFor("issue")}
          />,
        ]
      : []),
  ];
};

const lookupFailure = (model: Model): Failure | undefined =>
  model.sourceDocument._tag === "Failed"
    ? model.sourceDocument.failure
    : model.pendingDraft._tag === "Failed"
      ? model.pendingDraft.failure
      : model.lookups._tag === "Failed"
        ? model.lookups.failure
        : model.syncedLookups._tag === "Failed"
          ? model.syncedLookups.failure
          : undefined;

const renderEditorError = (send: Send<Message>, locale: PageContext["locale"], model: Model) => {
  const t = translator(locale);
  const error = model.submitError ?? model.autosaveError;
  const lookup = lookupFailure(model);
  return lookup !== undefined
    ? [
        <Banner
          text={textOf(t, lookup.text)}
          tone="error"
          action={
            <Button
              label={sharedCopy(locale, "retry")}
              onClick={send(Message.ClickedRetry())}
              small={true}
            />
          }
        />,
      ]
    : error !== null
      ? [
          <Banner
            text={error}
            tone="error"
            {...(model.revisionState === "stale" || model.revisionState === "loading"
              ? {
                  action: (
                    <Button
                      label={txt(locale, "reloadRevision")}
                      onClick={send(Message.ClickedReloadRevision())}
                      small={true}
                      disabled={model.revisionState === "loading"}
                    />
                  ),
                }
              : model.autosaveError !== null && model.submitError === null
                ? {
                    action: (
                      <Button
                        label={sharedCopy(locale, "retry")}
                        onClick={send(Message.ClickedRetryAutosave())}
                        small={true}
                      />
                    ),
                  }
                : {})}
          />,
        ]
      : [];
};

/** Queued edits from an earlier session hold saves until they sync (see `waitForSync`). */
const renderWaitNotice = (locale: PageContext["locale"], model: Model) =>
  model.waitForSync ? [<Banner text={txt(locale, "waitForSync")} tone="info" />] : [];

/** After the queued create synced, this session stops writing; the list opens the synced draft. */
const renderSyncedNotice = (
  locale: PageContext["locale"],
  model: Model,
  ws: NonNullable<PageContext["workspace"]>,
) =>
  model.createSynced
    ? [
        <Banner
          text={txt(locale, "draftSynced")}
          tone="info"
          action={
            <LinkButton
              label={txt(locale, "openDocuments")}
              href={href({ _tag: "Documents", ws: ws.slug, query: {} })}
              variant="ghost"
            />
          }
        />,
      ]
    : [];

const renderDraftStatus = (locale: PageContext["locale"], model: Model) => {
  const activeWrite = model.draftWrite?.running === true;
  const draftStatus =
    activeWrite && model.draftWrite?.intent === "autosave"
      ? txt(locale, "savingDraft")
      : !model.dirty && model.savedDoc?.status === "draft" && model.revisionState === "current"
        ? txt(locale, "draftSaved")
        : "";
  const badge = <PendingBadge edits={model.pending} {...pendingLabels(locale)} />;
  if (draftStatus === "" && model.pending.length === 0) return [];
  return [
    <p class={cn(ui.row, ui.small, ui.muted)} role="status">
      {draftStatus}
      {badge}
    </p>,
  ];
};

const renderRegimeNotice = (locale: PageContext["locale"], regime: TaxRegime) =>
  regime === "non_vat_payer"
    ? [<Banner text={txt(locale, "regimeNonVat")} tone="info" />]
    : regime === "identified_person"
      ? [<Banner text={txt(locale, "regimeIdentified")} tone="info" />]
      : [];

const editorVatOptions = (
  locale: PageContext["locale"],
  regime: TaxRegime,
): ReadonlyArray<{ readonly value: VatTreatment; readonly label: string }> => {
  const t = translator(locale);
  return regime === "vat_payer"
    ? [
        {
          value: "standard",
          label: textOf(t, I18n.enumText({ name: "vatTreatment", value: "standard" })),
        },
        {
          value: "reduced",
          label: textOf(t, I18n.enumText({ name: "vatTreatment", value: "reduced" })),
        },
        {
          value: "reverse_charge",
          label: textOf(t, I18n.enumText({ name: "vatTreatment", value: "reverse_charge" })),
        },
        {
          value: "exempt_intra_eu_goods",
          label: textOf(t, I18n.enumText({ name: "vatTreatment", value: "exempt_intra_eu_goods" })),
        },
        {
          value: "outside_scope",
          label: textOf(t, I18n.enumText({ name: "vatTreatment", value: "outside_scope" })),
        },
      ]
    : [
        {
          value: "outside_scope",
          label: textOf(t, I18n.enumText({ name: "vatTreatment", value: "outside_scope" })),
        },
        ...(regime === "identified_person"
          ? [
              {
                value: "reverse_charge" as const,
                label: textOf(t, I18n.enumText({ name: "vatTreatment", value: "reverse_charge" })),
              },
            ]
          : []),
      ];
};

const renderEditorForm = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  data: typeof LookupsData.Type | undefined,
  ws: NonNullable<PageContext["workspace"]>,
  issuedIso: IsoDate,
  retainedSymbol: string | undefined,
) => {
  const effective = resolveEffective(model);
  const computedDue = addDaysIso(issuedIso, effective.dueDays.value);
  return data === undefined ? (
    <SkeletonDocumentEditorForm
      customerTitle={txt(locale, "sectionCustomer")}
      datesTitle={txt(locale, "sectionDates")}
      billingTitle={txt(locale, "sectionBilling")}
      linesTitle={txt(locale, "sectionLines")}
    />
  ) : (
    <div class={ui.stack}>
      {[
        // Quick template start (only for new documents)
        ...renderTemplatePicker(
          model.route,
          data,
          Remote.dataOf(model.syncedLookups)?.templatesUnavailable ?? false,
          send,
          locale,
        ),
        // Customer + ARES quick-add
        renderCustomerCard(send, locale, model, data),
        // Dates
        renderDatesCard(send, locale, model, effective, computedDue),
        // Billing details with override source badges
        renderBillingCard(send, locale, model, data, ws, effective, retainedSymbol),
        // Line items
        renderLinesCard(send, locale, model, data.priceList, ws.taxRegime),
        // Printed note
        renderNoteCard(send, locale, effective, model),
      ]}
    </div>
  );
};

const renderBillingCard = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  data: typeof LookupsData.Type,
  ws: NonNullable<PageContext["workspace"]>,
  effective: ViewModels.EffectiveBilling,
  retainedSymbol: string | undefined,
) => {
  const t = translator(locale);
  const regime = ws.taxRegime;
  const isIssuedEdit = model.savedDoc?.status === "issued";
  const cnbFx = Remote.dataOf(model.fxLookup);
  return (
    <Card>
      {[
        <CardTitle title={txt(locale, "sectionBilling")} />,
        <div class={ui.formGrid}>
          {[
            // Currency
            renderCurrencyField(send, locale, effective),
            // Language
            renderLanguageField(send, locale, effective),
            // Payment method
            renderPaymentMethodField(send, locale, effective, t),
            // Numbering series (drafts only)
            ...renderNumberingField(isIssuedEdit, send, locale, model, ws, effective, data),
            // Bank account
            renderBankAccountField(send, locale, model, data),
            renderVariableSymbolField(send, locale, model, retainedSymbol),
            <TextField
              id="editor-order"
              label={txt(locale, "orderNumber")}
              value={model.orderNumber}
              onInput={(value) => send(Message.ChangedOrderNumber({ value }))}
              mono={true}
            />,
          ]}
        </div>,
        renderBillingToggles(send, regime, locale, model, isIssuedEdit),
        // FX section for non-CZK
        ...renderFxFields(effective, send, locale, model, cnbFx),
      ]}
    </Card>
  );
};

const renderLinesCard = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  priceList: (typeof LookupsData.Type)["priceList"],
  regime: TaxRegime,
) => {
  const vatOptions = editorVatOptions(locale, regime);
  return (
    <Card>
      {[
        <CardTitle
          title={txt(locale, "sectionLines")}
          actions={[
            ...(priceList.length > 0
              ? [
                  <Select
                    id="editor-add-pricelist"
                    label={txt(locale, "addFromPriceList")}
                    value=""
                    class="w-auto min-w-38"
                    searchable={true}
                    searchPlaceholder={txt(locale, "addFromPriceList")}
                    onChange={(itemId) => send(Message.AddedPriceListItem({ itemId }))}
                    options={[
                      { value: "", label: txt(locale, "addFromPriceList") },
                      ...Arr.map(priceList, (p) => ({
                        value: p.id,
                        label: `${p.name} (${fmtNum(locale, p.unitPrice)} ${p.currency})`,
                      })),
                    ]}
                  />,
                ]
              : []),
            <Button
              label={txt(locale, "addLine")}
              onClick={send(Message.AddedLine())}
              small={true}
            />,
          ]}
        />,
        ...Arr.map(model.lines, (line, index) =>
          renderEditorLine(send, line, locale, vatOptions, index, model),
        ),
      ]}
    </Card>
  );
};

const renderEditorPreview = (
  locale: PageContext["locale"],
  model: Model,
  data: typeof LookupsData.Type | undefined,
  regime: TaxRegime,
  issuedIso: IsoDate,
) => {
  const t = translator(locale);
  const preview = computePreview(model, regime);
  const serverDoc = Remote.dataOf(model.serverPreview) ?? (model.dirty ? null : model.savedDoc);
  const displayBuckets = serverDoc?.totals.buckets ?? preview?.breakdown.buckets ?? [];
  const displayTotals =
    serverDoc !== null
      ? {
          net: serverDoc.totals.net,
          vat: serverDoc.totals.vat,
          gross: serverDoc.totals.gross,
          vatCzk: serverDoc.totals.vatCzk,
          roundingAdjustment: serverDoc.totals.roundingAdjustment,
        }
      : preview !== null
        ? {
            net: preview.breakdown.net,
            vat: preview.breakdown.vat,
            gross: preview.breakdown.gross,
            vatCzk: preview.breakdown.vatCzk,
            roundingAdjustment: preview.breakdown.roundingAdjustment,
          }
        : null;
  const selectedContact = Arr.findFirst(data?.contacts ?? [], (c) => c.id === model.contactId).pipe(
    Option.getOrUndefined,
  );
  return (
    <aside class="flex flex-col gap-3 @[760px]:sticky @[760px]:top-[calc(var(--kb-below-header)+1rem)]">
      <Card>
        {[
          <CardTitle
            title={txt(locale, "previewTitle")}
            actions={[
              <Badge
                label={textOf(t, I18n.enumText({ name: "documentKind", value: model.kind }))}
                tone={model.kind === "proforma" ? "proforma" : "outline"}
              />,
            ]}
          />,
          <div class={ui.spread}>
            <Mono value={model.numberOverride || txt(locale, "draftPreviewNumber")} />
            <span class={cn(ui.small, ui.muted, ui.num)}>{fmtDate(locale, issuedIso)}</span>
          </div>,
          <Separator />,
          renderPreviewCustomer(selectedContact, locale),
          <Separator />,
          <h3>{txt(locale, "vatSummaryTitle")}</h3>,
          ...renderPreviewTotals(displayTotals, regime, displayBuckets, locale),
          ...renderPreviewFx(serverDoc, locale),
          ...renderPreviewNotes(serverDoc),
          ...renderPreviewQr(serverDoc, locale),
        ]}
      </Card>
    </aside>
  );
};

const renderPreviewNotes = (serverDoc: DocumentView | null) =>
  Arr.map(serverDoc?.statutoryNotes ?? [], (note) => (
    <p class={cn(ui.small, ui.muted)}>{note.text}</p>
  ));

const renderPreviewFx = (serverDoc: DocumentView | null, locale: PageContext["locale"]) =>
  serverDoc === null || serverDoc.fx === null
    ? []
    : [
        <p
          class={cn(ui.small, ui.muted)}
        >{`${txt(locale, "fxRate")} ${serverDoc.fx.quantity} ${serverDoc.totals.gross.currency} = ${fmtNum(locale, serverDoc.fx.rate, 3)} CZK`}</p>,
      ];

const renderPreviewQr = (serverDoc: DocumentView | null, locale: PageContext["locale"]) =>
  serverDoc === null || serverDoc.paymentQr === null
    ? []
    : [
        // biome-ignore lint/performance/noImgElement: The generated payment QR is an SVG data URL.
        <img
          src={svgImage(renderSVG(serverDoc.paymentQr.payload, { border: 4 }))}
          alt={txt(locale, "previewQr")}
          {...{ width: "120" }}
          height="120"
        />,
      ];

const renderRevisionNotice = (locale: PageContext["locale"], model: Model) =>
  model.revisionState === "review"
    ? [
        <Banner
          text={
            model.revisionChanges.length === 0
              ? txt(locale, "reviewRevision")
              : `${txt(locale, "reviewRevision")} ${txt(locale, "changedFields")}: ${Arr.join(model.revisionChanges, ", ")}.`
          }
          tone="info"
        />,
      ]
    : [];

const renderTemplatePicker = (
  route: Route,
  data: typeof LookupsData.Type,
  templatesUnavailable: boolean,
  send: Send<Message>,
  locale: PageContext["locale"],
) =>
  route._tag === "DocumentNew" && (data.templates.length > 0 || templatesUnavailable)
    ? [
        <Card flat={true}>
          {templatesUnavailable ? (
            <p role="status">{txt(locale, "templatesUnavailable")}</p>
          ) : (
            <SelectField
              id="editor-template"
              label={txt(locale, "quickTemplate")}
              value=""
              onChange={(templateId) => send(Message.SelectedTemplate({ templateId }))}
              options={[
                { value: "", label: txt(locale, "quickTemplateNone") },
                ...Arr.map(data.templates, (tpl) => ({ value: tpl.id, label: tpl.name })),
              ]}
            />
          )}
        </Card>,
      ]
    : [];

const renderCustomerCard = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  data: typeof LookupsData.Type,
) => (
  <Card>
    <CardTitle
      title={txt(locale, "sectionCustomer")}
      actions={[
        <Button
          label={txt(locale, "aresToggle")}
          onClick={send(Message.ToggledAres())}
          small={true}
        />,
      ]}
    />
    <SelectField
      id="editor-contact"
      label={txt(locale, "customerLabel")}
      value={model.contactId}
      searchable={true}
      searchPlaceholder={txt(locale, "customerPlaceholder")}
      onChange={(contactId) => send(Message.SelectedContact({ contactId }))}
      options={[
        { value: "", label: txt(locale, "customerPlaceholder") },
        ...(model.contactId !== "" &&
        !Arr.some(data.contacts, (contact) => contact.id === model.contactId)
          ? [{ value: model.contactId, label: txt(locale, "unavailableLookup") }]
          : []),
        ...Arr.map(data.contacts, (c) => ({
          value: c.id,
          label: c.ico !== null ? `${c.name} (${c.ico})` : c.name,
        })),
      ]}
    />
    {model.aresOpen && (
      <div class="flex flex-col gap-2.5 rounded-control border border-outline-variant bg-surface-container-low p-3">
        <TextField
          id="editor-ares-ico"
          label={txt(locale, "aresIcoLabel")}
          value={model.aresIco}
          onInput={(value) => send(Message.ChangedAresIco({ value }))}
          placeholder={txt(locale, "aresIcoPlaceholder")}
          mono={true}
          error={model.aresError ?? undefined}
          action={
            <Button
              label={txt(locale, "aresLookup")}
              onClick={send(Message.SubmittedAres())}
              variant="primary"
              busy={model.aresBusy}
            />
          }
        />
      </div>
    )}
  </Card>
);

const renderDatesCard = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  effective: ViewModels.EffectiveBilling,
  computedDue: IsoDate,
) => (
  <Card>
    <CardTitle title={txt(locale, "sectionDates")} />
    <div class={ui.formGrid3}>
      <TextField
        id="editor-issued-on"
        label={txt(locale, "issuedOn")}
        type="date"
        value={model.issuedOn}
        onInput={(value) => send(Message.ChangedIssuedOn({ value }))}
      />
      <TextField
        id="editor-duzp"
        label={txt(locale, "taxableSupplyOn")}
        type="date"
        value={model.taxableSupplyOn}
        onInput={(value) => send(Message.ChangedTaxableSupplyOn({ value }))}
      />
      {renderDueField(send, locale, model, effective, computedDue)}
    </div>
  </Card>
);

const renderDueField = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  effective: ViewModels.EffectiveBilling,
  computedDue: IsoDate,
) => {
  const issuedIso = isIsoDateString(model.issuedOn) ? model.issuedOn : todayPrague();
  const byDate = model.dueMode === "date";
  const days = model.dueDaysOverride ?? String(effective.dueDays.value);
  return (
    <div data-slot="field" class={ui.field}>
      <div class={ui.fieldLabelRow}>
        {[
          <label class={ui.fieldLabel} for={byDate ? "editor-due-date" : "editor-due-days"}>
            {txt(locale, byDate ? "dueDate" : "dueDays")}
          </label>,
          <div class={ui.row}>
            {[
              sourceBadge(locale, effective.dueDays.source),
              <Segmented
                label={txt(locale, "dueModeLabel")}
                sizing="auto"
                items={[
                  { id: "days", label: txt(locale, "dueModeDays") },
                  { id: "date", label: txt(locale, "dueModeDate") },
                ]}
                selected={model.dueMode}
                onSelect={(id) =>
                  send(Message.SelectedDueMode({ mode: id === "date" ? "date" : "days" }))
                }
              />,
            ]}
          </div>,
        ]}
      </div>
      {byDate ? (
        <Input
          tone="num"
          id="editor-due-date"
          type="date"
          min={issuedIso}
          value={computedDue}
          onInput={({ value }) => send(Message.ChangedDueDate({ value }))}
        />
      ) : (
        <UiInput
          value={days}
          onValuechange={({ value }: { readonly value: string }) =>
            send(Message.ChangedDueDays({ value }))
          }
        >
          <Input tone="num" id="editor-due-days" type="number" value={days} />
        </UiInput>
      )}
      <span class={cn(ui.fieldHint, ui.num)}>
        {byDate
          ? txt(locale, "dueDaysHint", { days })
          : txt(locale, "dueDateHint", { date: fmtDate(locale, computedDue) })}
      </span>
    </div>
  );
};

const renderCurrencyField = (
  send: Send<Message>,
  locale: PageContext["locale"],
  effective: ViewModels.EffectiveBilling,
) => (
  <div data-slot="field" class={ui.field}>
    <div class={cn(ui.fieldLabelRow, effective.currency.overridden && "h-auto")}>
      <label class={ui.fieldLabel} for="editor-currency">
        {txt(locale, "currency")}
      </label>
      {effective.currency.overridden
        ? clearableSourceBadge({
            locale,
            source: effective.currency.source,
            onClear: send(Message.ClearedCurrency()),
            label: txt(locale, "clearOverride"),
          })
        : sourceBadge(locale, effective.currency.source)}
    </div>
    <Select
      id="editor-currency"
      label={txt(locale, "currency")}
      value={effective.currency.value}
      onChange={(value) => send(Message.ChangedCurrency({ value }))}
      options={ISO_CURRENCY_OPTIONS}
      searchable={true}
      searchPlaceholder={translator(locale).t("common.action.search")}
      emptyText={translator(locale).t("common.state.noMatches")}
    />
  </div>
);

const renderLanguageField = (
  send: Send<Message>,
  locale: PageContext["locale"],
  effective: ViewModels.EffectiveBilling,
) => (
  <div data-slot="field" class={ui.field}>
    <div class={ui.fieldLabelRow}>
      {[
        <label class={ui.fieldLabel} for="editor-language">
          {txt(locale, "language")}
        </label>,
        sourceBadge(locale, effective.language.source),
      ]}
    </div>
    <Select
      id="editor-language"
      label={txt(locale, "language")}
      value={effective.language.value}
      onChange={(value) => send(Message.ChangedLanguage({ value }))}
      options={localeOptions}
    />
  </div>
);

const renderPaymentMethodField = (
  send: Send<Message>,
  locale: PageContext["locale"],
  effective: ViewModels.EffectiveBilling,
  t: ReturnType<typeof translator>,
) => (
  <div data-slot="field" class={ui.field}>
    <div class={ui.fieldLabelRow}>
      {[
        <label class={ui.fieldLabel} for="editor-pm">
          {txt(locale, "paymentMethod")}
        </label>,
        sourceBadge(locale, effective.paymentMethod.source),
      ]}
    </div>
    <Select
      id="editor-pm"
      label={txt(locale, "paymentMethod")}
      value={effective.paymentMethod.value}
      onChange={(value) => send(Message.ChangedPaymentMethod({ value }))}
      options={[
        {
          value: "bank_transfer",
          label: textOf(t, I18n.enumText({ name: "paymentMethod", value: "bank_transfer" })),
        },
        {
          value: "cash",
          label: textOf(t, I18n.enumText({ name: "paymentMethod", value: "cash" })),
        },
        {
          value: "card",
          label: textOf(t, I18n.enumText({ name: "paymentMethod", value: "card" })),
        },
        {
          value: "other",
          label: textOf(t, I18n.enumText({ name: "paymentMethod", value: "other" })),
        },
      ]}
    />
  </div>
);

const renderNumberingField = (
  isIssuedEdit: boolean,
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  ws: NonNullable<PageContext["workspace"]>,
  effective: ViewModels.EffectiveBilling,
  data: typeof LookupsData.Type,
) =>
  isIssuedEdit
    ? [
        <TextField
          id="editor-number-override"
          label={txt(locale, "numberOverride")}
          value={model.numberOverride}
          onInput={(value) => send(Message.ChangedNumberOverride({ value }))}
          mono={true}
          disabled={!canRole(ws.role, "document.overrideNumber")}
        />,
      ]
    : [
        <div data-slot="field" class={ui.field}>
          <div class={ui.fieldLabelRow}>
            {[
              <label class={ui.fieldLabel} for="editor-series">
                {txt(locale, "series")}
              </label>,
              sourceBadge(locale, effective.series.source),
            ]}
          </div>
          <Select
            id="editor-series"
            label={txt(locale, "series")}
            value={effective.series.value ?? ""}
            onChange={(value) => send(Message.ChangedSeries({ value }))}
            options={[
              { value: "", label: txt(locale, "seriesDefault") },
              ...(effective.series.value !== undefined &&
              effective.series.value !== null &&
              !Arr.some(data.series, (series) => series.id === effective.series.value)
                ? [{ value: effective.series.value, label: txt(locale, "unavailableLookup") }]
                : []),
              ...Arr.map(
                Arr.filter(data.series, (s) => s.kind === model.kind),
                (s) => ({
                  value: s.id,
                  label: `${s.name} (${s.nextNumber})`,
                }),
              ),
            ]}
          />
        </div>,
      ];

const renderBankAccountField = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  data: typeof LookupsData.Type,
) => (
  <SelectField
    id="editor-bank"
    label={txt(locale, "bankAccount")}
    value={model.bankAccountId}
    onChange={(value) => send(Message.ChangedBankAccount({ value }))}
    options={[
      { value: "", label: txt(locale, "bankAccountAuto") },
      ...(model.bankAccountId !== "" &&
      !Arr.some(data.bankAccounts, (account) => account.id === model.bankAccountId)
        ? [{ value: model.bankAccountId, label: txt(locale, "unavailableLookup") }]
        : []),
      ...Arr.map(data.bankAccounts, (b) => ({
        value: b.id,
        label: `${b.name ?? Format.formatBankAccount(b) ?? b.id} (${b.currency})`,
      })),
    ]}
  />
);

const renderVariableSymbolField = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  retainedSymbol: string | undefined,
) => (
  <TextField
    id="editor-vs"
    label={txt(locale, "variableSymbol")}
    value={model.variableSymbol}
    onInput={(value) => send(Message.ChangedVariableSymbol({ value }))}
    {...(retainedSymbol !== undefined
      ? { error: txt(locale, "variableSymbolRetained", { symbol: retainedSymbol }) }
      : {})}
    mono={true}
  />
);

const renderBillingToggles = (
  send: Send<Message>,
  regime: "non_vat_payer" | "vat_payer" | "identified_person",
  locale: PageContext["locale"],
  model: Model,
  isIssuedEdit: boolean,
) => (
  <div class={ui.row}>
    {regime === "vat_payer" && (
      <Checkbox
        id="editor-incl-vat"
        label={txt(locale, "pricesIncludeVat")}
        checked={model.pricesIncludeVat}
        onToggle={(checked) => send(Message.ToggledPricesIncludeVat({ checked }))}
      />
    )}
    {isIssuedEdit && (
      <Checkbox
        id="editor-refresh-parties"
        label={txt(locale, "refreshParties")}
        checked={model.refreshParties}
        onToggle={(checked) => send(Message.ToggledRefreshParties({ checked }))}
      />
    )}
  </div>
);

const renderFxFields = (
  effective: ViewModels.EffectiveBilling,
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  cnbFx: FxRateView | undefined,
) =>
  effective.currency.value !== "CZK"
    ? [
        <Separator />,
        <div class={ui.stack}>
          <div class={ui.spread}>
            <strong>{txt(locale, "fxSection")}</strong>
            <Checkbox
              id="editor-manual-fx"
              label={txt(locale, "fxManualToggle")}
              checked={model.manualFx}
              onToggle={(checked) => send(Message.ToggledManualFx({ checked }))}
            />
          </div>
          {model.manualFx ? (
            <div class={ui.formGrid}>
              <TextField
                id="editor-fx-rate"
                label={txt(locale, "fxRate")}
                value={model.fxRateInput}
                onInput={(value) => send(Message.ChangedFxRate({ value }))}
                mono={true}
              />
              <TextField
                id="editor-fx-qty"
                label={txt(locale, "fxQuantity")}
                type="number"
                value={model.fxQuantityInput}
                onInput={(value) => send(Message.ChangedFxQuantity({ value }))}
                mono={true}
              />
            </div>
          ) : (
            cnbFx !== undefined && (
              <p class={cn(ui.small, ui.muted, ui.num)}>
                {txt(locale, "fxCnbNote", {
                  date: fmtDate(locale, cnbFx.fixingDate),
                  qty: cnbFx.quantity,
                  cur: cnbFx.currency,
                  rate: fmtNum(locale, cnbFx.rate, 3),
                })}
              </p>
            )
          )}
        </div>,
      ]
    : [];

const renderEditorLine = (
  send: Send<Message>,
  line: EditorLine,
  locale: PageContext["locale"],
  vatOptions: ReadonlyArray<{ readonly value: VatTreatment; readonly label: string }>,
  index: number,
  model: Model,
) => (
  <div
    key={line.key}
    class="grid grid-cols-2 items-start gap-2 border-b border-outline-variant py-2.5 last:border-b-0 @[760px]:grid-cols-[minmax(0,2.2fr)_76px_76px_110px_140px_auto]"
  >
    <TextField
      id={`line-desc-${line.key}`}
      label={txt(locale, "lineDesc")}
      ariaLabel={txt(locale, "lineDesc")}
      value={line.description}
      onInput={(value) =>
        send(Message.UpdatedLineField({ key: line.key, field: "description", value }))
      }
    />
    <TextField
      id={`line-qty-${line.key}`}
      label={txt(locale, "lineQty")}
      ariaLabel={txt(locale, "lineQty")}
      value={line.quantity}
      onInput={(value) =>
        send(Message.UpdatedLineField({ key: line.key, field: "quantity", value }))
      }
      mono={true}
    />
    <TextField
      id={`line-unit-${line.key}`}
      label={txt(locale, "lineUnit")}
      ariaLabel={txt(locale, "lineUnit")}
      value={line.unit}
      onInput={(value) => send(Message.UpdatedLineField({ key: line.key, field: "unit", value }))}
    />
    <TextField
      id={`line-price-${line.key}`}
      label={txt(locale, "linePrice")}
      ariaLabel={txt(locale, "linePrice")}
      value={line.unitPrice}
      onInput={(value) =>
        send(Message.UpdatedLineField({ key: line.key, field: "unitPrice", value }))
      }
      mono={true}
    />
    <SelectField
      id={`line-vat-${line.key}`}
      label={txt(locale, "lineVat")}
      value={line.vat}
      onChange={(value) => send(Message.UpdatedLineField({ key: line.key, field: "vat", value }))}
      options={vatOptions}
    />
    <div class="flex items-center gap-1 pt-5.5">
      <Button
        label="↑"
        ariaLabel={txt(locale, "moveUp")}
        onClick={send(Message.MovedLine({ key: line.key, direction: "up" }))}
        disabled={index === 0}
        small={true}
      />
      <Button
        label="↓"
        ariaLabel={txt(locale, "moveDown")}
        onClick={send(Message.MovedLine({ key: line.key, direction: "down" }))}
        disabled={index === model.lines.length - 1}
        small={true}
      />
      <Button
        label="×"
        ariaLabel={txt(locale, "removeLine")}
        onClick={send(Message.RemovedLine({ key: line.key }))}
        variant="ghost"
        small={true}
      />
    </div>
  </div>
);

const renderNoteCard = (
  send: Send<Message>,
  locale: PageContext["locale"],
  effective: ViewModels.EffectiveBilling,
  model: Model,
) => (
  <Card>
    <div class={ui.fieldLabelRow}>
      {[
        <label class={ui.fieldLabel} for="editor-note">
          {txt(locale, "noteLabel")}
        </label>,
        sourceBadge(locale, effective.note.source),
      ]}
    </div>
    <TextArea
      id="editor-note"
      label=""
      value={model.noteOverride ?? effective.note.value}
      onInput={(value) => send(Message.ChangedNote({ value }))}
    />
  </Card>
);

const renderPreviewCustomer = (
  selectedContact: ContactOptionData | undefined,
  locale: PageContext["locale"],
) => (
  <div class={ui.stack}>
    <strong>{selectedContact?.name ?? txt(locale, "customerPlaceholder")}</strong>
    {selectedContact?.ico !== null && selectedContact?.ico !== undefined && (
      <span class={cn(ui.small, ui.muted, ui.mono)}>{`IČO ${selectedContact.ico}`}</span>
    )}
    {selectedContact?.dic !== null && selectedContact?.dic !== undefined && (
      <span class={cn(ui.small, ui.muted, ui.mono)}>{`DIČ ${selectedContact.dic}`}</span>
    )}
  </div>
);

const renderPreviewTotals = (
  displayTotals: Pick<
    DocumentView["totals"],
    "net" | "vat" | "gross" | "vatCzk" | "roundingAdjustment"
  > | null,
  regime: "non_vat_payer" | "vat_payer" | "identified_person",
  displayBuckets: DocumentView["totals"]["buckets"],
  locale: PageContext["locale"],
) =>
  displayTotals === null
    ? []
    : [
        ...renderVatTable(regime, displayBuckets, locale),
        <div class={ui.stack}>
          <div class="flex items-baseline justify-between gap-3 py-1.5 kb-num">
            <span class={ui.muted}>{txt(locale, "netTotal")}</span>
            <Amount value={fmtMoney(locale, displayTotals.net)} />
          </div>
          {regime === "vat_payer" && (
            <div class="flex items-baseline justify-between gap-3 py-1.5 kb-num">
              <span class={ui.muted}>{txt(locale, "vatTotal")}</span>
              <Amount value={fmtMoney(locale, displayTotals.vat)} />
            </div>
          )}
          {displayTotals.roundingAdjustment !== null &&
            !BigDecimal.isZero(displayTotals.roundingAdjustment.amount) && (
              <div class="flex items-baseline justify-between gap-3 py-1.5 kb-num">
                <span class={ui.muted}>{txt(locale, "roundingAdj")}</span>
                <Amount value={fmtMoney(locale, displayTotals.roundingAdjustment)} />
              </div>
            )}
          <div class="mt-1 flex items-baseline justify-between gap-3 border-t border-outline-variant pt-2.5 pb-1.5 font-display text-lg [font-weight:var(--kb-font-display-weight)] kb-num">
            <span>{txt(locale, "grandTotal")}</span>
            <Amount value={fmtMoney(locale, displayTotals.gross)} />
          </div>
          {displayTotals.vatCzk !== null && (
            <div
              class={cn(
                "flex items-baseline justify-between gap-3 py-1.5 kb-num",
                ui.small,
                ui.muted,
              )}
            >
              <span>{txt(locale, "vatCzkTotal")}</span>
              <Amount value={fmtMoney(locale, displayTotals.vatCzk)} />
            </div>
          )}
        </div>,
      ];

const renderVatTable = (
  regime: "non_vat_payer" | "vat_payer" | "identified_person",
  displayBuckets: DocumentView["totals"]["buckets"],
  locale: PageContext["locale"],
) =>
  regime === "vat_payer" && displayBuckets.length > 0
    ? [
        <table class="w-full border-collapse text-xs kb-num [&_td]:border-b [&_td]:border-outline-variant [&_td]:px-2 [&_td]:py-1.5 [&_th]:border-b [&_th]:border-outline-variant [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-xs [&_th]:font-medium [&_th]:text-on-surface-variant">
          <thead>
            <tr>
              <th class="text-left">{txt(locale, "vatColRate")}</th>
              <th class="text-right">{txt(locale, "vatColBase")}</th>
              <th class="text-right">{txt(locale, "vatColVat")}</th>
              <th class="text-right">{txt(locale, "vatColTotal")}</th>
            </tr>
          </thead>
          <tbody>
            {Arr.map(displayBuckets, (b) => (
              <tr>
                <td>{fmtVatRate(locale, b.ratePercent)}</td>
                <td class="text-right">{fmtNum(locale, b.base, 2)}</td>
                <td class="text-right">{fmtNum(locale, b.vat, 2)}</td>
                <td class="text-right">{fmtNum(locale, b.gross, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>,
      ]
    : [];

const wholeNumberText = /^\d+$/;
const editedFieldTag = /^(Changed|Cleared|Selected|Added|Moved|Removed|Updated|Toggled)/;
