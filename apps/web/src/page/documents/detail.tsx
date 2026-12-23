/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Subscription, UiSchema } from "@effect/ui";
import type { RecordPaymentInput, SendInput } from "@kvitbit/api-contract";
/**
 * Screen 11 — Document Detail & Action Dialogs: invoice preview, Payments list, Share Link
 * create/copy/revoke, Send email dialog, Record Payment dialog, Proforma -> PTD -> Final Invoice
 * settlement flow, Issue Credit Note dialog, Lock/Unlock/Cancel, PDF download link, Audit History.
 */
import {
  AuditEntry,
  DeliveryPurpose,
  type DocumentId,
  DocumentView,
  Locale,
  MoneyMath,
  PaymentId,
  PaymentMethod,
  ShareViewEvent,
  type WorkspaceId,
} from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import type * as Types from "effect/Types";
import { type Client, Failure, queuedWrite } from "../../app/api";
import { type PageCommand, apiCommand as storeCommand } from "../../app/commands";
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
import { PendingEdit, pendingLabels } from "../../app/pending";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  ActionButton,
  Amount,
  Badge,
  Banner,
  Button,
  Card,
  CardTitle,
  Checkbox,
  Dialog,
  Dl,
  EmptyState,
  LinkButton,
  Mono,
  NativeDialog,
  Page,
  PageHeader,
  PendingBadge,
  SelectField,
  Separator,
  Skeleton,
  SkeletonTable,
  Table,
  Tabs,
  TextArea,
  TextField,
} from "../../ui/kit";
import { UiMenu, UiMenuContent, UiMenuItem, UiMenuTrigger } from "../../ui/sdk";
import {
  SkeletonAuditList,
  SkeletonDocumentPreview,
  SkeletonPageHeader,
  SkeletonTabs,
} from "../../ui/skeletons";
import { buttonVariants, cn, ui } from "../../ui/styles";
import { historyActionLabel, historyDetails } from "./history";
import {
  apiCommand,
  canRole,
  copyTextCommand,
  type DocumentAction,
  delayCommand,
  documentBadges,
  documentHasFinalInvoice,
  fmtDate,
  fmtDateTime,
  fmtMoney,
  fmtNum,
  fmtVatRate,
  formatAddress,
  getStrict,
  idempotencyHeaders,
  ifMatch,
  isIsoDateString,
  kindBadge,
  mintRequestKeyCommand,
  PaymentViewData,
  parseDecimalText,
  preserveRequestKey,
  readContactSnapshot,
  readIssuerSnapshot,
  readLines,
  readPayments,
  requestStrict,
  sharedCopy,
  todayPrague,
} from "./shared";

export const Route = RouteCases.Document;
export type Route = typeof Route.Type;

const CopyTable: Copy<
  | "title"
  | "draftTitle"
  | "backToList"
  | "editAction"
  | "issueAction"
  | "sendAction"
  | "recordPaymentAction"
  | "finalInvoiceAction"
  | "creditNoteAction"
  | "lockAction"
  | "unlockAction"
  | "createAction"
  | "createTemplateAction"
  | "createRecurringAction"
  | "cancelAction"
  | "pdfAction"
  | "discardDraftAction"
  | "tabPreview"
  | "tabPayments"
  | "tabShare"
  | "tabHistory"
  | "tabsLabel"
  | "issuerLabel"
  | "customerLabel"
  | "issuedOn"
  | "taxableSupplyOn"
  | "dueOn"
  | "paymentMethod"
  | "bankAccount"
  | "colDesc"
  | "colQty"
  | "colPrice"
  | "colVat"
  | "colTotal"
  | "colTotalExclVat"
  | "colTotalInclVat"
  | "linesCaption"
  | "vatSummary"
  | "netTotal"
  | "vatTotal"
  | "grandTotal"
  | "vatCzkTotal"
  | "statutoryNotes"
  | "relatedDocs"
  | "deliveriesTitle"
  | "noDeliveries"
  | "paymentsEmpty"
  | "paymentsCaption"
  | "payColDate"
  | "payColMethod"
  | "payColAmount"
  | "payColNote"
  | "payColTaxDoc"
  | "payColActions"
  | "removePayment"
  | "viewTaxDoc"
  | "shareTitle"
  | "shareCreate"
  | "shareCopy"
  | "shareRevoke"
  | "shareDraftBlocked"
  | "shareStats"
  | "shareEventsTitle"
  | "shareEventsEmpty"
  | "shareEventsFailed"
  | "historyEmpty"
  | "dlgSendTitle"
  | "dlgSendTo"
  | "dlgSendLanguage"
  | "dlgSendPurpose"
  | "dlgSendSubject"
  | "dlgSendBody"
  | "dlgSendReminders"
  | "dlgSendSubmit"
  | "dlgPreviewLabel"
  | "dlgPreviewRecipients"
  | "dlgPreviewNoRecipients"
  | "dlgPreviewSubject"
  | "dlgPreviewBody"
  | "dlgPreviewAttachments"
  | "dlgPreviewReminders"
  | "dlgPreviewRemindersOn"
  | "dlgPreviewRemindersOff"
  | "dlgPreviewNeedsReason"
  | "dlgPreviewRetry"
  | "dlgPayTitle"
  | "dlgPayAmount"
  | "dlgPayDate"
  | "dlgPayMethod"
  | "dlgPayNote"
  | "dlgPaySubmit"
  | "dlgPayPtdToast"
  | "dlgCancelTitle"
  | "dlgCancelReason"
  | "dlgCancelSubmit"
  | "dlgCreditTitle"
  | "dlgCreditReason"
  | "dlgCreditSubmit"
  | "dlgUnlockTitle"
  | "dlgUnlockReason"
  | "dlgUnlockSubmit"
  | "dlgRemovePayTitle"
  | "dlgRemovePayReason"
  | "dlgRemovePaySubmit"
  | "dlgFinalTitle"
  | "dlgFinalBody"
  | "dlgFinalSubmit"
  | "dlgIssueTitle"
  | "dlgIssueBody"
  | "dlgIssueSubmit"
  | "toastSent"
  | "toastPaid"
  | "toastLocked"
  | "toastUnlocked"
  | "toastCancelled"
  | "toastShareCreated"
  | "toastShareRevoked"
  | "toastPaymentRemoved"
  | "toastIssued"
> = {
  cs: {
    title: "Doklad",
    draftTitle: "Koncept dokladu",
    backToList: "Zpět na doklady",
    editAction: "Upravit",
    issueAction: "Vystavit",
    sendAction: "Odeslat e-mailem",
    recordPaymentAction: "Zaznamenat platbu",
    finalInvoiceAction: "Vystavit vyúčtovací fakturu",
    creditNoteAction: "Vystavit opravný doklad",
    lockAction: "Uzamknout",
    unlockAction: "Odemknout",
    createAction: "Vytvořit",
    createTemplateAction: "Šablonu",
    createRecurringAction: "Pravidelnou fakturu",
    cancelAction: "Stornovat",
    pdfAction: "Stáhnout PDF",
    discardDraftAction: "Smazat koncept",
    tabPreview: "Náhled",
    tabPayments: "Platby",
    tabShare: "Sdílený odkaz",
    tabHistory: "Historie",
    tabsLabel: "Sekce dokladu",
    issuerLabel: "Vystavitel",
    customerLabel: "Odběratel",
    issuedOn: "Datum vystavení",
    taxableSupplyOn: "DUZP",
    dueOn: "Datum splatnosti",
    paymentMethod: "Způsob úhrady",
    bankAccount: "Bankovní účet",
    colDesc: "Položka",
    colQty: "Množství",
    colPrice: "Cena / j.",
    colVat: "DPH",
    colTotal: "Celkem",
    colTotalExclVat: "Celkem bez DPH",
    colTotalInclVat: "Celkem s DPH",
    linesCaption: "Položky dokladu",
    vatSummary: "Rekapitulace DPH",
    netTotal: "Celkem bez DPH",
    vatTotal: "DPH celkem",
    grandTotal: "Celkem k úhradě",
    vatCzkTotal: "DPH v CZK",
    statutoryNotes: "Zákonné údaje",
    relatedDocs: "Související doklady",
    deliveriesTitle: "Odeslání e-mailem",
    noDeliveries: "Doklad zatím nebyl odeslán.",
    paymentsEmpty: "K tomuto dokladu nejsou zaznamenány žádné platby.",
    paymentsCaption: "Seznam plateb",
    payColDate: "Datum",
    payColMethod: "Způsob",
    payColAmount: "Částka",
    payColNote: "Poznámka",
    payColTaxDoc: "Daňový doklad",
    payColActions: "Akce",
    removePayment: "Odebrat",
    viewTaxDoc: "Zobrazit DDP",
    shareTitle: "Veřejný odkaz pro odběratele",
    shareCreate: "Vytvořit sdílený odkaz",
    shareCopy: "Kopírovat odkaz",
    shareRevoke: "Zneplatnit odkaz",
    shareDraftBlocked: "Sdílený odkaz lze vytvořit až po vystavení dokladu.",
    shareStats: "Zobrazení: {views}",
    shareEventsTitle: "Poslední přístupy",
    shareEventsEmpty: "Zatím žádná zobrazení ani stažení.",
    shareEventsFailed: "Aktivitu odkazu se nepodařilo načíst.",
    historyEmpty: "Zatím žádné záznamy v historii.",
    dlgSendTitle: "Odeslat doklad e-mailem",
    dlgSendTo: "Příjemci (oddělení čárkou)",
    dlgSendLanguage: "Jazyk e-mailu",
    dlgSendPurpose: "Typ zprávy",
    dlgSendSubject: "Předmět e-mailu",
    dlgSendBody: "Text e-mailu",
    dlgSendReminders: "Zapnout automatické upomínky",
    dlgSendSubmit: "Odeslat",
    dlgPreviewLabel: "Náhled ze serveru",
    dlgPreviewRecipients: "Příjemci",
    dlgPreviewNoRecipients: "Žádní příjemci",
    dlgPreviewSubject: "Předmět",
    dlgPreviewBody: "Zpráva",
    dlgPreviewAttachments: "Přílohy",
    dlgPreviewReminders: "Upomínky",
    dlgPreviewRemindersOn: "Zapnuty",
    dlgPreviewRemindersOff: "Vypnuty",
    dlgPreviewNeedsReason: "Pro náhled dobropisu zadejte důvod.",
    dlgPreviewRetry: "Zkusit znovu",
    dlgPayTitle: "Zaznamenat platbu",
    dlgPayAmount: "Částka",
    dlgPayDate: "Datum platby",
    dlgPayMethod: "Způsob úhrady",
    dlgPayNote: "Poznámka",
    dlgPaySubmit: "Uložit platbu",
    dlgPayPtdToast: "Platba uložena a vystaven daňový doklad k platbě {number}.",
    dlgCancelTitle: "Stornovat doklad",
    dlgCancelReason: "Důvod storna",
    dlgCancelSubmit: "Stornovat doklad",
    dlgCreditTitle: "Vystavit opravný daňový doklad",
    dlgCreditReason: "Důvod opravy",
    dlgCreditSubmit: "Vystavit dobropis",
    dlgUnlockTitle: "Odemknout doklad",
    dlgUnlockReason: "Důvod odemčení",
    dlgUnlockSubmit: "Odemknout",
    dlgRemovePayTitle: "Odebrat platbu",
    dlgRemovePayReason: "Důvod odebrání",
    dlgRemovePaySubmit: "Odebrat platbu",
    dlgFinalTitle: "Vystavit vyúčtovací fakturu",
    dlgFinalBody: "Vystaví konečnou fakturu k této záloze a odečte zaplacené zálohy (§37a).",
    dlgFinalSubmit: "Vystavit vyúčtovací fakturu",
    dlgIssueTitle: "Vystavit koncept",
    dlgIssueBody: "Konceptu bude přiděleno číslo z číselné řady a doklad bude vystaven.",
    dlgIssueSubmit: "Vystavit doklad",
    toastSent: "E-mail byl zařazen k odeslání.",
    toastPaid: "Platba byla zaznamenána.",
    toastLocked: "Doklad byl uzamčen.",
    toastUnlocked: "Doklad byl odemčen.",
    toastCancelled: "Doklad byl stornován.",
    toastShareCreated: "Sdílený odkaz byl vytvořen.",
    toastShareRevoked: "Sdílený odkaz byl zneplatněn.",
    toastPaymentRemoved: "Platba byla odebrána.",
    toastIssued: "Doklad byl vystaven.",
  },
  en: {
    title: "Document",
    draftTitle: "Draft document",
    backToList: "Back to documents",
    editAction: "Edit",
    issueAction: "Issue",
    sendAction: "Send email",
    recordPaymentAction: "Record payment",
    finalInvoiceAction: "Issue final invoice",
    creditNoteAction: "Issue credit note",
    lockAction: "Lock",
    unlockAction: "Unlock",
    cancelAction: "Cancel document",
    pdfAction: "Download PDF",
    createAction: "Create",
    createTemplateAction: "Template",
    createRecurringAction: "Recurring",
    discardDraftAction: "Discard draft",
    tabPreview: "Preview",
    tabPayments: "Payments",
    tabShare: "Share link",
    tabHistory: "History",
    tabsLabel: "Document sections",
    issuerLabel: "Issuer",
    customerLabel: "Customer",
    issuedOn: "Issue date",
    taxableSupplyOn: "Tax point",
    dueOn: "Due date",
    paymentMethod: "Payment method",
    bankAccount: "Bank account",
    colDesc: "Description",
    colQty: "Qty",
    colPrice: "Unit price",
    colVat: "VAT",
    colTotal: "Total",
    colTotalExclVat: "Total excl. VAT",
    colTotalInclVat: "Total incl. VAT",
    linesCaption: "Document line items",
    vatSummary: "VAT summary",
    netTotal: "Subtotal (excl. VAT)",
    vatTotal: "VAT total",
    grandTotal: "Amount due",
    vatCzkTotal: "VAT in CZK",
    statutoryNotes: "Statutory notes",
    relatedDocs: "Related documents",
    deliveriesTitle: "Email deliveries",
    noDeliveries: "This document has not been emailed yet.",
    paymentsEmpty: "No payments recorded for this document.",
    paymentsCaption: "Payments list",
    payColDate: "Date",
    payColMethod: "Method",
    payColAmount: "Amount",
    payColNote: "Note",
    payColTaxDoc: "Tax document",
    payColActions: "Actions",
    removePayment: "Remove",
    viewTaxDoc: "View PTD",
    shareTitle: "Public share link",
    shareCreate: "Create share link",
    shareCopy: "Copy link",
    shareRevoke: "Revoke link",
    shareDraftBlocked: "Share links are available once the document is issued.",
    shareStats: "Views: {views}",
    shareEventsTitle: "Recent activity",
    shareEventsEmpty: "No views or downloads yet.",
    shareEventsFailed: "Couldn't load link activity.",
    historyEmpty: "No audit entries yet.",
    dlgSendTitle: "Send document by email",
    dlgSendTo: "Recipients (comma-separated)",
    dlgSendLanguage: "Email language",
    dlgSendPurpose: "Message type",
    dlgSendSubject: "Email subject",
    dlgSendBody: "Email text",
    dlgSendReminders: "Enable automatic overdue reminders",
    dlgSendSubmit: "Send",
    dlgPreviewLabel: "Server preview",
    dlgPreviewRecipients: "Recipients",
    dlgPreviewNoRecipients: "No recipients",
    dlgPreviewSubject: "Subject",
    dlgPreviewBody: "Message",
    dlgPreviewAttachments: "Attachments",
    dlgPreviewReminders: "Reminders",
    dlgPreviewRemindersOn: "On",
    dlgPreviewRemindersOff: "Off",
    dlgPreviewNeedsReason: "Enter a reason to preview the credit note.",
    dlgPreviewRetry: "Retry",
    dlgPayTitle: "Record payment",
    dlgPayAmount: "Amount",
    dlgPayDate: "Payment date",
    dlgPayMethod: "Payment method",
    dlgPayNote: "Note",
    dlgPaySubmit: "Record payment",
    dlgPayPtdToast: "Payment recorded and payment tax document {number} issued.",
    dlgCancelTitle: "Cancel document",
    dlgCancelReason: "Cancellation reason",
    dlgCancelSubmit: "Cancel document",
    dlgCreditTitle: "Issue credit note",
    dlgCreditReason: "Correction reason",
    dlgCreditSubmit: "Issue credit note",
    dlgUnlockTitle: "Unlock document",
    dlgUnlockReason: "Unlock reason",
    dlgUnlockSubmit: "Unlock",
    dlgRemovePayTitle: "Remove payment",
    dlgRemovePayReason: "Removal reason",
    dlgRemovePaySubmit: "Remove payment",
    dlgFinalTitle: "Issue final invoice",
    dlgFinalBody: "Issues the final invoice for this proforma and deducts paid advances (§37a).",
    dlgFinalSubmit: "Issue final invoice",
    dlgIssueTitle: "Issue draft",
    dlgIssueBody: "Assigns the next number from the numbering series and issues this document.",
    dlgIssueSubmit: "Issue document",
    toastSent: "Email queued for delivery.",
    toastPaid: "Payment recorded.",
    toastLocked: "Document locked.",
    toastUnlocked: "Document unlocked.",
    toastCancelled: "Document cancelled.",
    toastShareCreated: "Share link created.",
    toastShareRevoked: "Share link revoked.",
    toastPaymentRemoved: "Payment removed.",
    toastIssued: "Document issued.",
  },
  pl: {
    title: "Dokument",
    draftTitle: "Wersja robocza dokumentu",
    backToList: "Wróć do dokumentów",
    editAction: "Edytuj",
    issueAction: "Wystaw",
    sendAction: "Wyślij e-mailem",
    recordPaymentAction: "Zarejestruj płatność",
    finalInvoiceAction: "Wystaw fakturę końcową",
    creditNoteAction: "Wystaw fakturę korygującą",
    lockAction: "Zablokuj",
    unlockAction: "Odblokuj",
    createAction: "Utwórz",
    createTemplateAction: "Szablon",
    createRecurringAction: "Fakturę cykliczną",
    cancelAction: "Anuluj dokument",
    pdfAction: "Pobierz PDF",
    discardDraftAction: "Odrzuć wersję roboczą",
    tabPreview: "Podgląd",
    tabPayments: "Płatności",
    tabShare: "Link do udostępnienia",
    tabHistory: "Historia",
    tabsLabel: "Sekcje dokumentu",
    issuerLabel: "Sprzedawca",
    customerLabel: "Nabywca",
    issuedOn: "Data wystawienia",
    taxableSupplyOn: "Data sprzedaży",
    dueOn: "Termin płatności",
    paymentMethod: "Metoda płatności",
    bankAccount: "Rachunek bankowy",
    colDesc: "Opis",
    colQty: "Ilość",
    colPrice: "Cena jedn.",
    colVat: "VAT",
    colTotal: "Razem",
    colTotalExclVat: "Razem netto",
    colTotalInclVat: "Razem brutto",
    linesCaption: "Pozycje dokumentu",
    vatSummary: "Zestawienie VAT",
    netTotal: "Razem netto",
    vatTotal: "Razem VAT",
    grandTotal: "Do zapłaty",
    vatCzkTotal: "VAT w CZK",
    statutoryNotes: "Adnotacje ustawowe",
    relatedDocs: "Powiązane dokumenty",
    deliveriesTitle: "Wysyłka e-mailem",
    noDeliveries: "Ten dokument nie został jeszcze wysłany e-mailem.",
    paymentsEmpty: "Do tego dokumentu nie zarejestrowano żadnych płatności.",
    paymentsCaption: "Lista płatności",
    payColDate: "Data",
    payColMethod: "Metoda",
    payColAmount: "Kwota",
    payColNote: "Notatka",
    payColTaxDoc: "Faktura zaliczkowa",
    payColActions: "Akcje",
    removePayment: "Usuń",
    viewTaxDoc: "Pokaż fakturę zaliczkową",
    shareTitle: "Publiczny link dla klienta",
    shareCreate: "Utwórz link do udostępnienia",
    shareCopy: "Kopiuj link",
    shareRevoke: "Unieważnij link",
    shareDraftBlocked: "Link do udostępnienia możesz utworzyć dopiero po wystawieniu dokumentu.",
    shareStats: "Wyświetlenia: {views}",
    shareEventsTitle: "Ostatnia aktywność",
    shareEventsEmpty: "Brak wyświetleń i pobrań.",
    shareEventsFailed: "Nie udało się wczytać aktywności linku.",
    historyEmpty: "Brak wpisów w historii.",
    dlgSendTitle: "Wyślij dokument e-mailem",
    dlgSendTo: "Odbiorcy (oddzieleni przecinkami)",
    dlgSendLanguage: "Język e-maila",
    dlgSendPurpose: "Rodzaj wiadomości",
    dlgSendSubject: "Temat e-maila",
    dlgSendBody: "Treść e-maila",
    dlgSendReminders: "Włącz automatyczne przypomnienia o płatności",
    dlgSendSubmit: "Wyślij",
    dlgPreviewLabel: "Podgląd z serwera",
    dlgPreviewRecipients: "Odbiorcy",
    dlgPreviewNoRecipients: "Brak odbiorców",
    dlgPreviewSubject: "Temat",
    dlgPreviewBody: "Wiadomość",
    dlgPreviewAttachments: "Załączniki",
    dlgPreviewReminders: "Przypomnienia",
    dlgPreviewRemindersOn: "Włączone",
    dlgPreviewRemindersOff: "Wyłączone",
    dlgPreviewNeedsReason: "Podaj przyczynę korekty, aby zobaczyć podgląd faktury korygującej.",
    dlgPreviewRetry: "Spróbuj ponownie",
    dlgPayTitle: "Zarejestruj płatność",
    dlgPayAmount: "Kwota",
    dlgPayDate: "Data płatności",
    dlgPayMethod: "Metoda płatności",
    dlgPayNote: "Notatka",
    dlgPaySubmit: "Zapisz płatność",
    dlgPayPtdToast: "Płatność zarejestrowana, wystawiono fakturę zaliczkową {number}.",
    dlgCancelTitle: "Anuluj dokument",
    dlgCancelReason: "Powód anulowania",
    dlgCancelSubmit: "Anuluj dokument",
    dlgCreditTitle: "Wystaw fakturę korygującą",
    dlgCreditReason: "Przyczyna korekty",
    dlgCreditSubmit: "Wystaw fakturę korygującą",
    dlgUnlockTitle: "Odblokuj dokument",
    dlgUnlockReason: "Powód odblokowania",
    dlgUnlockSubmit: "Odblokuj",
    dlgRemovePayTitle: "Usuń płatność",
    dlgRemovePayReason: "Powód usunięcia",
    dlgRemovePaySubmit: "Usuń płatność",
    dlgFinalTitle: "Wystaw fakturę końcową",
    dlgFinalBody:
      "Wystawia fakturę końcową do tej faktury proforma i odlicza wpłacone zaliczki (§37a).",
    dlgFinalSubmit: "Wystaw fakturę końcową",
    dlgIssueTitle: "Wystaw wersję roboczą",
    dlgIssueBody: "Dokument otrzyma kolejny numer z serii numeracji i zostanie wystawiony.",
    dlgIssueSubmit: "Wystaw dokument",
    toastSent: "E-mail dodano do kolejki wysyłki.",
    toastPaid: "Płatność zarejestrowana.",
    toastLocked: "Dokument zablokowany.",
    toastUnlocked: "Dokument odblokowany.",
    toastCancelled: "Dokument anulowany.",
    toastShareCreated: "Link do udostępnienia utworzony.",
    toastShareRevoked: "Link do udostępnienia unieważniony.",
    toastPaymentRemoved: "Płatność usunięta.",
    toastIssued: "Dokument wystawiony.",
  },
  sk: {
    title: "Doklad",
    draftTitle: "Koncept dokladu",
    backToList: "Späť na doklady",
    editAction: "Upraviť",
    issueAction: "Vystaviť",
    sendAction: "Odoslať e-mailom",
    recordPaymentAction: "Zapísať platbu",
    finalInvoiceAction: "Vystaviť vyúčtovaciu faktúru",
    creditNoteAction: "Vystaviť opravný doklad",
    lockAction: "Uzamknúť",
    unlockAction: "Odomknúť",
    createAction: "Vytvoriť",
    createTemplateAction: "Šablónu",
    createRecurringAction: "Opakovanú faktúru",
    cancelAction: "Stornovať",
    pdfAction: "Stiahnuť PDF",
    discardDraftAction: "Vymazať koncept",
    tabPreview: "Náhľad",
    tabPayments: "Platby",
    tabShare: "Zdieľaný odkaz",
    tabHistory: "História",
    tabsLabel: "Sekcie dokladu",
    issuerLabel: "Dodávateľ",
    customerLabel: "Odberateľ",
    issuedOn: "Dátum vystavenia",
    taxableSupplyOn: "Dátum dodania",
    dueOn: "Dátum splatnosti",
    paymentMethod: "Spôsob úhrady",
    bankAccount: "Bankový účet",
    colDesc: "Položka",
    colQty: "Množstvo",
    colPrice: "Cena za MJ",
    colVat: "DPH",
    colTotal: "Spolu",
    colTotalExclVat: "Spolu bez DPH",
    colTotalInclVat: "Spolu s DPH",
    linesCaption: "Položky dokladu",
    vatSummary: "Rekapitulácia DPH",
    netTotal: "Spolu bez DPH",
    vatTotal: "DPH spolu",
    grandTotal: "Spolu na úhradu",
    vatCzkTotal: "DPH v CZK",
    statutoryNotes: "Zákonné údaje",
    relatedDocs: "Súvisiace doklady",
    deliveriesTitle: "Odoslanie e-mailom",
    noDeliveries: "Doklad zatiaľ nebol odoslaný.",
    paymentsEmpty: "K tomuto dokladu nie sú zaznamenané žiadne platby.",
    paymentsCaption: "Zoznam platieb",
    payColDate: "Dátum",
    payColMethod: "Spôsob",
    payColAmount: "Suma",
    payColNote: "Poznámka",
    payColTaxDoc: "Daňový doklad",
    payColActions: "Akcie",
    removePayment: "Odobrať",
    viewTaxDoc: "Zobraziť daňový doklad",
    shareTitle: "Verejný odkaz pre odberateľa",
    shareCreate: "Vytvoriť zdieľaný odkaz",
    shareCopy: "Kopírovať odkaz",
    shareRevoke: "Zrušiť odkaz",
    shareDraftBlocked: "Zdieľaný odkaz môžete vytvoriť až po vystavení dokladu.",
    shareStats: "Zobrazenia: {views}",
    shareEventsTitle: "Posledné prístupy",
    shareEventsEmpty: "Zatiaľ žiadne zobrazenia ani stiahnutia.",
    shareEventsFailed: "Aktivitu odkazu sa nepodarilo načítať.",
    historyEmpty: "V histórii zatiaľ nie sú žiadne záznamy.",
    dlgSendTitle: "Odoslať doklad e-mailom",
    dlgSendTo: "Príjemcovia (oddelení čiarkou)",
    dlgSendLanguage: "Jazyk e-mailu",
    dlgSendPurpose: "Typ správy",
    dlgSendSubject: "Predmet e-mailu",
    dlgSendBody: "Text e-mailu",
    dlgSendReminders: "Zapnúť automatické upomienky",
    dlgSendSubmit: "Odoslať",
    dlgPreviewLabel: "Náhľad zo servera",
    dlgPreviewRecipients: "Príjemcovia",
    dlgPreviewNoRecipients: "Žiadni príjemcovia",
    dlgPreviewSubject: "Predmet",
    dlgPreviewBody: "Správa",
    dlgPreviewAttachments: "Prílohy",
    dlgPreviewReminders: "Upomienky",
    dlgPreviewRemindersOn: "Zapnuté",
    dlgPreviewRemindersOff: "Vypnuté",
    dlgPreviewNeedsReason: "Na zobrazenie náhľadu opravného daňového dokladu zadajte dôvod.",
    dlgPreviewRetry: "Skúsiť znova",
    dlgPayTitle: "Zapísať platbu",
    dlgPayAmount: "Suma",
    dlgPayDate: "Dátum platby",
    dlgPayMethod: "Spôsob úhrady",
    dlgPayNote: "Poznámka",
    dlgPaySubmit: "Uložiť platbu",
    dlgPayPtdToast: "Platba bola uložená a bol vystavený daňový doklad k prijatej platbe {number}.",
    dlgCancelTitle: "Stornovať doklad",
    dlgCancelReason: "Dôvod storna",
    dlgCancelSubmit: "Stornovať doklad",
    dlgCreditTitle: "Vystaviť opravný daňový doklad",
    dlgCreditReason: "Dôvod opravy",
    dlgCreditSubmit: "Vystaviť opravný doklad",
    dlgUnlockTitle: "Odomknúť doklad",
    dlgUnlockReason: "Dôvod odomknutia",
    dlgUnlockSubmit: "Odomknúť",
    dlgRemovePayTitle: "Odobrať platbu",
    dlgRemovePayReason: "Dôvod odobratia",
    dlgRemovePaySubmit: "Odobrať platbu",
    dlgFinalTitle: "Vystaviť vyúčtovaciu faktúru",
    dlgFinalBody:
      "Vystaví vyúčtovaciu faktúru k tejto zálohovej faktúre a odpočíta uhradené zálohy (§37a).",
    dlgFinalSubmit: "Vystaviť vyúčtovaciu faktúru",
    dlgIssueTitle: "Vystaviť koncept",
    dlgIssueBody: "Konceptu sa pridelí číslo z číselného radu a doklad sa vystaví.",
    dlgIssueSubmit: "Vystaviť doklad",
    toastSent: "E-mail bol zaradený na odoslanie.",
    toastPaid: "Platba bola zapísaná.",
    toastLocked: "Doklad bol uzamknutý.",
    toastUnlocked: "Doklad bol odomknutý.",
    toastCancelled: "Doklad bol stornovaný.",
    toastShareCreated: "Zdieľaný odkaz bol vytvorený.",
    toastShareRevoked: "Zdieľaný odkaz bol zrušený.",
    toastPaymentRemoved: "Platba bola odobratá.",
    toastIssued: "Doklad bol vystavený.",
  },
  uk: {
    title: "Документ",
    draftTitle: "Чернетка документа",
    backToList: "Назад до документів",
    editAction: "Редагувати",
    issueAction: "Виставити",
    sendAction: "Надіслати листом",
    recordPaymentAction: "Записати платіж",
    finalInvoiceAction: "Виставити підсумковий рахунок",
    creditNoteAction: "Виставити коригувальний документ",
    lockAction: "Заблокувати",
    unlockAction: "Розблокувати",
    createAction: "Створити",
    createTemplateAction: "Шаблон",
    createRecurringAction: "Регулярний рахунок",
    cancelAction: "Скасувати документ",
    pdfAction: "Завантажити PDF",
    discardDraftAction: "Відкинути чернетку",
    tabPreview: "Перегляд",
    tabPayments: "Платежі",
    tabShare: "Посилання для доступу",
    tabHistory: "Історія",
    tabsLabel: "Розділи документа",
    issuerLabel: "Постачальник",
    customerLabel: "Покупець",
    issuedOn: "Дата виставлення",
    taxableSupplyOn: "Дата оподатковуваної поставки",
    dueOn: "Термін оплати",
    paymentMethod: "Спосіб оплати",
    bankAccount: "Банківський рахунок",
    colDesc: "Опис",
    colQty: "К-сть",
    colPrice: "Ціна за од.",
    colVat: "ПДВ",
    colTotal: "Разом",
    colTotalExclVat: "Разом без ПДВ",
    colTotalInclVat: "Разом з ПДВ",
    linesCaption: "Позиції документа",
    vatSummary: "Зведення ПДВ",
    netTotal: "Разом без ПДВ",
    vatTotal: "Сума ПДВ",
    grandTotal: "Разом до сплати",
    vatCzkTotal: "ПДВ у CZK",
    statutoryNotes: "Обов’язкові відомості",
    relatedDocs: "Пов’язані документи",
    deliveriesTitle: "Надіслані листи",
    noDeliveries: "Цей документ ще не надсилали електронною поштою.",
    paymentsEmpty: "Для цього документа ще не записано жодного платежу.",
    paymentsCaption: "Список платежів",
    payColDate: "Дата",
    payColMethod: "Спосіб",
    payColAmount: "Сума",
    payColNote: "Примітка",
    payColTaxDoc: "Податковий документ",
    payColActions: "Дії",
    removePayment: "Видалити",
    viewTaxDoc: "Переглянути податковий документ",
    shareTitle: "Публічне посилання для клієнта",
    shareCreate: "Створити посилання для доступу",
    shareCopy: "Копіювати посилання",
    shareRevoke: "Відкликати посилання",
    shareDraftBlocked: "Посилання для доступу можна створити лише після виставлення документа.",
    shareStats: "Перегляди: {views}",
    shareEventsTitle: "Остання активність",
    shareEventsEmpty: "Переглядів і завантажень ще немає.",
    shareEventsFailed: "Не вдалося завантажити активність посилання.",
    historyEmpty: "В історії ще немає записів.",
    dlgSendTitle: "Надіслати документ електронною поштою",
    dlgSendTo: "Одержувачі (через кому)",
    dlgSendLanguage: "Мова листа",
    dlgSendPurpose: "Тип повідомлення",
    dlgSendSubject: "Тема листа",
    dlgSendBody: "Текст листа",
    dlgSendReminders: "Увімкнути автоматичні нагадування про оплату",
    dlgSendSubmit: "Надіслати",
    dlgPreviewLabel: "Попередній перегляд із сервера",
    dlgPreviewRecipients: "Одержувачі",
    dlgPreviewNoRecipients: "Немає одержувачів",
    dlgPreviewSubject: "Тема",
    dlgPreviewBody: "Повідомлення",
    dlgPreviewAttachments: "Вкладення",
    dlgPreviewReminders: "Нагадування",
    dlgPreviewRemindersOn: "Увімкнено",
    dlgPreviewRemindersOff: "Вимкнено",
    dlgPreviewNeedsReason: "Укажіть причину, щоб переглянути коригувальний документ.",
    dlgPreviewRetry: "Спробувати ще раз",
    dlgPayTitle: "Записати платіж",
    dlgPayAmount: "Сума",
    dlgPayDate: "Дата платежу",
    dlgPayMethod: "Спосіб оплати",
    dlgPayNote: "Примітка",
    dlgPaySubmit: "Зберегти платіж",
    dlgPayPtdToast:
      "Платіж записано й виставлено податковий документ до отриманого платежу {number}.",
    dlgCancelTitle: "Скасувати документ",
    dlgCancelReason: "Причина скасування",
    dlgCancelSubmit: "Скасувати документ",
    dlgCreditTitle: "Виставити коригувальний податковий документ",
    dlgCreditReason: "Причина коригування",
    dlgCreditSubmit: "Виставити коригувальний документ",
    dlgUnlockTitle: "Розблокувати документ",
    dlgUnlockReason: "Причина розблокування",
    dlgUnlockSubmit: "Розблокувати",
    dlgRemovePayTitle: "Видалити платіж",
    dlgRemovePayReason: "Причина видалення",
    dlgRemovePaySubmit: "Видалити платіж",
    dlgFinalTitle: "Виставити підсумковий рахунок",
    dlgFinalBody:
      "Виставляє підсумковий рахунок до цієї проформи та вираховує вже сплачені аванси (§37a).",
    dlgFinalSubmit: "Виставити підсумковий рахунок",
    dlgIssueTitle: "Виставити чернетку",
    dlgIssueBody:
      "Документу буде присвоєно наступний номер із серії нумерації, і його буде виставлено.",
    dlgIssueSubmit: "Виставити документ",
    toastSent: "Лист поставлено в чергу на надсилання.",
    toastPaid: "Платіж записано.",
    toastLocked: "Документ заблоковано.",
    toastUnlocked: "Документ розблоковано.",
    toastCancelled: "Документ скасовано.",
    toastShareCreated: "Посилання для доступу створено.",
    toastShareRevoked: "Посилання для доступу відкликано.",
    toastPaymentRemoved: "Платіж видалено.",
    toastIssued: "Документ виставлено.",
  },
  vi: {
    title: "Chứng từ",
    draftTitle: "Bản nháp chứng từ",
    backToList: "Quay lại danh sách chứng từ",
    editAction: "Chỉnh sửa",
    issueAction: "Phát hành",
    sendAction: "Gửi email",
    recordPaymentAction: "Ghi nhận thanh toán",
    finalInvoiceAction: "Phát hành hóa đơn quyết toán",
    creditNoteAction: "Phát hành hóa đơn điều chỉnh",
    lockAction: "Khóa",
    unlockAction: "Mở khóa",
    createAction: "Tạo",
    createTemplateAction: "Mẫu",
    createRecurringAction: "Hóa đơn định kỳ",
    cancelAction: "Hủy chứng từ",
    pdfAction: "Tải xuống PDF",
    discardDraftAction: "Bỏ bản nháp",
    tabPreview: "Xem trước",
    tabPayments: "Thanh toán",
    tabShare: "Liên kết chia sẻ",
    tabHistory: "Lịch sử",
    tabsLabel: "Các phần của chứng từ",
    issuerLabel: "Bên bán",
    customerLabel: "Khách hàng",
    issuedOn: "Ngày phát hành",
    taxableSupplyOn: "Ngày chịu thuế",
    dueOn: "Hạn thanh toán",
    paymentMethod: "Phương thức thanh toán",
    bankAccount: "Tài khoản ngân hàng",
    colDesc: "Mô tả",
    colQty: "SL",
    colPrice: "Đơn giá",
    colVat: "Thuế GTGT",
    colTotal: "Thành tiền",
    colTotalExclVat: "Thành tiền chưa thuế GTGT",
    colTotalInclVat: "Thành tiền gồm thuế GTGT",
    linesCaption: "Các mục của chứng từ",
    vatSummary: "Tổng hợp thuế GTGT",
    netTotal: "Cộng tiền hàng (chưa thuế GTGT)",
    vatTotal: "Tổng thuế GTGT",
    grandTotal: "Tổng số tiền phải thanh toán",
    vatCzkTotal: "Thuế GTGT bằng CZK",
    statutoryNotes: "Ghi chú theo luật định",
    relatedDocs: "Chứng từ liên quan",
    deliveriesTitle: "Email đã gửi",
    noDeliveries: "Chứng từ này chưa được gửi qua email.",
    paymentsEmpty: "Chưa có khoản thanh toán nào được ghi nhận cho chứng từ này.",
    paymentsCaption: "Danh sách khoản thanh toán",
    payColDate: "Ngày",
    payColMethod: "Phương thức",
    payColAmount: "Số tiền",
    payColNote: "Ghi chú",
    payColTaxDoc: "Chứng từ thuế",
    payColActions: "Thao tác",
    removePayment: "Xóa",
    viewTaxDoc: "Xem chứng từ thuế",
    shareTitle: "Liên kết công khai cho khách hàng",
    shareCreate: "Tạo liên kết chia sẻ",
    shareCopy: "Sao chép liên kết",
    shareRevoke: "Thu hồi liên kết",
    shareDraftBlocked: "Bạn chỉ có thể tạo liên kết chia sẻ sau khi chứng từ được phát hành.",
    shareStats: "Lượt xem: {views}",
    shareEventsTitle: "Hoạt động gần đây",
    shareEventsEmpty: "Chưa có lượt xem hay lượt tải xuống nào.",
    shareEventsFailed: "Không thể tải hoạt động của liên kết.",
    historyEmpty: "Chưa có mục nào trong lịch sử.",
    dlgSendTitle: "Gửi chứng từ qua email",
    dlgSendTo: "Người nhận (phân tách bằng dấu phẩy)",
    dlgSendLanguage: "Ngôn ngữ email",
    dlgSendPurpose: "Loại thư",
    dlgSendSubject: "Tiêu đề email",
    dlgSendBody: "Nội dung email",
    dlgSendReminders: "Bật tự động nhắc thanh toán",
    dlgSendSubmit: "Gửi",
    dlgPreviewLabel: "Bản xem trước từ máy chủ",
    dlgPreviewRecipients: "Người nhận",
    dlgPreviewNoRecipients: "Không có người nhận",
    dlgPreviewSubject: "Tiêu đề",
    dlgPreviewBody: "Nội dung",
    dlgPreviewAttachments: "Tệp đính kèm",
    dlgPreviewReminders: "Nhắc thanh toán",
    dlgPreviewRemindersOn: "Bật",
    dlgPreviewRemindersOff: "Tắt",
    dlgPreviewNeedsReason: "Nhập lý do để xem trước hóa đơn điều chỉnh.",
    dlgPreviewRetry: "Thử lại",
    dlgPayTitle: "Ghi nhận thanh toán",
    dlgPayAmount: "Số tiền",
    dlgPayDate: "Ngày thanh toán",
    dlgPayMethod: "Phương thức thanh toán",
    dlgPayNote: "Ghi chú",
    dlgPaySubmit: "Lưu khoản thanh toán",
    dlgPayPtdToast: "Đã ghi nhận thanh toán và phát hành chứng từ thuế {number}.",
    dlgCancelTitle: "Hủy chứng từ",
    dlgCancelReason: "Lý do hủy",
    dlgCancelSubmit: "Hủy chứng từ",
    dlgCreditTitle: "Phát hành hóa đơn điều chỉnh",
    dlgCreditReason: "Lý do điều chỉnh",
    dlgCreditSubmit: "Phát hành hóa đơn điều chỉnh",
    dlgUnlockTitle: "Mở khóa chứng từ",
    dlgUnlockReason: "Lý do mở khóa",
    dlgUnlockSubmit: "Mở khóa",
    dlgRemovePayTitle: "Xóa khoản thanh toán",
    dlgRemovePayReason: "Lý do xóa",
    dlgRemovePaySubmit: "Xóa khoản thanh toán",
    dlgFinalTitle: "Phát hành hóa đơn quyết toán",
    dlgFinalBody:
      "Phát hành hóa đơn quyết toán cho hóa đơn chiếu lệ này và khấu trừ các khoản tạm ứng đã thanh toán (§37a).",
    dlgFinalSubmit: "Phát hành hóa đơn quyết toán",
    dlgIssueTitle: "Phát hành bản nháp",
    dlgIssueBody: "Chứng từ sẽ được cấp số tiếp theo trong dãy đánh số và được phát hành.",
    dlgIssueSubmit: "Phát hành chứng từ",
    toastSent: "Email đã được đưa vào hàng đợi gửi.",
    toastPaid: "Đã ghi nhận thanh toán.",
    toastLocked: "Đã khóa chứng từ.",
    toastUnlocked: "Đã mở khóa chứng từ.",
    toastCancelled: "Đã hủy chứng từ.",
    toastShareCreated: "Đã tạo liên kết chia sẻ.",
    toastShareRevoked: "Đã thu hồi liên kết chia sẻ.",
    toastPaymentRemoved: "Đã xóa khoản thanh toán.",
    toastIssued: "Đã phát hành chứng từ.",
  },
};

const txt = copy(CopyTable);

const ActiveDialog = Schema.NullOr(
  Schema.Literals([
    "issue",
    "payment",
    "send",
    "cancel",
    "correct",
    "unlock",
    "final",
    "removePayment",
  ]),
);

const DetailBundle = Schema.Struct({
  doc: DocumentView,
  /** Queued edits of this document (ADR-0014 pending overlay); `doc` stays the confirmed value. */
  pending: Schema.Array(PendingEdit),
});

const DetailActivity = Schema.Struct({
  payments: Schema.Array(PaymentViewData),
  history: Schema.Array(AuditEntry),
  shareViews: ShareViewEvent.pipe(Schema.Array, Schema.NullOr),
});

const SendPreview = Schema.Struct({
  purpose: DeliveryPurpose,
  to: Schema.Array(Schema.String),
  language: Locale,
  subject: Schema.String,
  body: Schema.String.pipe(Schema.NullOr, Schema.optional),
  attachments: Schema.Array(Schema.Struct({ filename: Schema.String, contentType: Schema.String })),
  armsReminders: Schema.Boolean,
});

/** Server-calculated preview shown in the send, final invoice and credit note dialogs. */
const DialogPreview = Schema.Union([
  Schema.TaggedStruct("Send", { email: SendPreview }),
  Schema.TaggedStruct("Document", { doc: DocumentView }),
]);
type DialogPreview = typeof DialogPreview.Type;
type PreviewDialog = "send" | "final" | "correct";
const isPreviewDialog = (d: typeof ActiveDialog.Type): d is PreviewDialog =>
  d === "send" || d === "final" || d === "correct";
const PREVIEW_DEBOUNCE_MS = 300;

const PendingWriteKind = Schema.Literals([
  "send",
  "payment",
  "cancel",
  "correct",
  "final",
  "issue",
]);
type PendingWriteKind = typeof PendingWriteKind.Type;

export const Model = Schema.Struct({
  route: Route,
  detail: Remote.remoteSchema(DetailBundle),
  activity: Remote.remoteSchema(DetailActivity),
  activeDialog: ActiveDialog,
  busy: Schema.Boolean,
  dialogError: Schema.NullOr(Schema.String),
  pendingRequestKey: Schema.NullOr(Schema.String),
  pendingAction: Schema.NullOr(PendingWriteKind),
  pendingIssueRevision: Schema.NullOr(Schema.Int),
  // Send dialog
  sendTo: Schema.String,
  sendLanguage: Locale,
  sendPurpose: Schema.Literals(["document", "reminder"]),
  sendSubject: Schema.String,
  sendBody: Schema.String,
  sendTextEdited: Schema.Boolean,
  sendReminders: Schema.Boolean,
  // Payment dialog
  payAmount: Schema.String,
  payDate: Schema.String,
  payMethod: Schema.Literals(["bank_transfer", "cash", "card", "other"]),
  payNote: Schema.String,
  // Reason dialogs (cancel, credit note, unlock, removePayment)
  reasonText: Schema.String,
  removingPaymentId: Schema.NullOr(Schema.String),
  // Server preview for the active dialog; a confirmation needs a Loaded preview of current inputs.
  dialogPreview: Remote.remoteSchema(DialogPreview),
  dialogPreviewSeq: Remote.Seq,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  LoadedDetail: { seq: Remote.Seq, data: DetailBundle },
  FailedDetail: { seq: Remote.Seq, failure: Failure },
  LoadedActivity: { seq: Remote.Seq, data: DetailActivity },
  FailedActivity: { seq: Remote.Seq, failure: Failure },
  CacheChanged: {},
  ClickedRetry: {},
  OpenedDialog: { dialog: ActiveDialog, paymentId: Schema.optionalKey(Schema.String) },
  ClosedDialog: {},
  GotRequestKey: { action: PendingWriteKind, key: Schema.String },
  ChangedSendTo: { value: Schema.String },
  ChangedSendLanguage: { value: Schema.String },
  ChangedSendPurpose: { value: Schema.String },
  ChangedSendSubject: { value: Schema.String },
  ChangedSendBody: { value: Schema.String },
  ToggledSendReminders: { checked: Schema.Boolean },
  SubmittedSend: {},
  ChangedPayAmount: { value: Schema.String },
  ChangedPayDate: { value: Schema.String },
  ChangedPayMethod: { value: Schema.String },
  ChangedPayNote: { value: Schema.String },
  SubmittedPayment: {},
  ChangedReason: { value: Schema.String },
  SubmittedCancel: {},
  SubmittedCreditNote: {},
  SubmittedUnlock: {},
  SubmittedRemovePayment: {},
  SubmittedFinalInvoice: {},
  SubmittedIssueDraft: {},
  ClickedLock: {},
  ClickedDiscardDraft: {},
  ClickedCreateShare: {},
  ClickedCopyShare: { url: Schema.String },
  CopiedShare: { ok: Schema.Boolean },
  ClickedRevokeShare: {},
  ActionSucceeded: {
    toast: Schema.String,
    navigateTo: Schema.optionalKey(Schema.String),
    reload: Schema.Boolean,
  },
  ActionFailed: { failure: Failure },
  DebouncedDialogPreview: { seq: Remote.Seq },
  LoadedDialogPreview: { seq: Remote.Seq, data: DialogPreview },
  FailedDialogPreview: { seq: Remote.Seq, failure: Failure },
  ClickedRetryPreview: {},
});
export type Message = typeof Message.Type;

const loadDetailCommand = (
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  seq: Remote.Seq,
  policy?: "cacheFirst" | "networkFirst",
): PageCommand<Message> =>
  storeCommand(
    Message,
    "LoadDocumentDetail",
    getStrict({
      collection: "documents",
      workspaceId,
      id: documentId,
      policy: policy ?? "cacheFirst",
    }).pipe(
      Effect.match({
        onSuccess: (doc): Message =>
          Message.LoadedDetail({
            seq,
            data: {
              doc: doc.value,
              pending: doc.pending,
            },
          }),
        onFailure: (failure): Message => Message.FailedDetail({ seq, failure }),
      }),
    ),
  );

const loadActivityCommand = (
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  seq: Remote.Seq,
): PageCommand<Message> =>
  storeCommand(
    Message,
    "LoadDocumentActivity",
    requestStrict((c: Client) =>
      Effect.all(
        {
          payments: c.payments.listForDocument({ params: { workspaceId, documentId } }),
          history: c.documents.history({ params: { workspaceId, documentId } }),
          shareViews: c.shareLinks
            .views({ params: { workspaceId, documentId }, query: { limit: 25 } })
            .pipe(
              Effect.map((p): ReadonlyArray<ShareViewEvent> | null => p.items),
              Effect.orElseSucceed(() => null),
            ),
        },
        { concurrency: 1 },
      ),
    ).pipe(
      Effect.match({
        onSuccess: (data): Message =>
          Message.LoadedActivity({ seq, data: { ...data, payments: readPayments(data.payments) } }),
        onFailure: (failure): Message => Message.FailedActivity({ seq, failure }),
      }),
    ),
  );

const dialogPermissions = {
  send: "document.send",
  payment: "payment.write",
  removePayment: "payment.write",
  issue: "document.issue",
  cancel: "document.cancel",
  correct: "document.correct",
  unlock: "document.unlock",
  final: "document.finalInvoice",
} satisfies Record<NonNullable<typeof ActiveDialog.Type>, DocumentAction>;

const documentActions = (
  doc: DocumentView,
  role: NonNullable<PageContext["workspace"]>["role"] | undefined,
) => {
  const issued = doc.status === "issued";
  const draft = doc.status === "draft";
  return {
    issue: draft && canRole(role, "document.issue"),
    edit: (draft || issued) && !doc.locked && canRole(role, "document.edit"),
    payment:
      issued &&
      (doc.kind === "invoice" || doc.kind === "proforma") &&
      canRole(role, "payment.write"),
    final:
      issued &&
      doc.kind === "proforma" &&
      (doc.settlement === "paid" ||
        doc.settlement === "partially_paid" ||
        doc.settlement === "overpaid") &&
      !documentHasFinalInvoice(doc) &&
      canRole(role, "document.finalInvoice"),
    correct:
      issued &&
      (doc.kind === "invoice" || doc.kind === "payment_tax_document") &&
      canRole(role, "document.correct"),
    send: issued && canRole(role, "document.send"),
    lock: issued && !doc.locked && canRole(role, "document.lock"),
    unlock: issued && doc.locked && canRole(role, "document.unlock"),
    cancel: issued && canRole(role, "document.cancel"),
    discard: draft && canRole(role, "document.draft"),
    template:
      (doc.kind === "invoice" || doc.kind === "proforma") && canRole(role, "document.draft"),
    share: canRole(role, "share.write"),
    removePayment: canRole(role, "payment.write"),
  };
};

const initImpl = (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const today = todayPrague();
  const initialDialog = route.dialog ?? null;
  const allowedDialog =
    initialDialog !== null && canRole(ctx.workspace?.role, dialogPermissions[initialDialog])
      ? initialDialog
      : null;
  const base: Model = {
    route,
    detail: Remote.idle,
    activity: Remote.idle,
    activeDialog: allowedDialog,
    busy: false,
    dialogError: null,
    pendingRequestKey: null,
    pendingAction: null,
    pendingIssueRevision: null,
    sendTo: "",
    sendLanguage: ctx.locale,
    sendPurpose: "document",
    sendSubject: "",
    sendBody: "",
    sendTextEdited: false,
    sendReminders: true,
    payAmount: "",
    payDate: today,
    payMethod: "bank_transfer",
    payNote: "",
    reasonText: "",
    removingPaymentId: null,
    dialogPreview: Remote.idle,
    dialogPreviewSeq: 0,
  };
  if (ctx.workspace === null) return { model: base };
  const detail = Remote.load(Remote.idle);
  return {
    model: { ...base, detail },
    commands: [loadDetailCommand(ctx.workspace.id, route.id, Remote.seqOf(detail))],
  };
};

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const reloadDetail = (
  model: Model,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  policy?: "cacheFirst" | "networkFirst",
): {
  readonly model: Model;
  readonly commands: ReadonlyArray<PageCommand<Message>>;
} => {
  const detail = Remote.load(model.detail);
  return {
    model: { ...model, detail },
    commands: [loadDetailCommand(workspaceId, documentId, Remote.seqOf(detail), policy)],
  };
};

const executeIdempotentWrite = (
  model: Model,
  action: PendingWriteKind,
  key: string,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  bundle: typeof DetailBundle.Type | undefined,
  locale: PageContext["locale"],
): PageReturn<Model, Message> => {
  const base: Model = {
    ...model,
    busy: true,
    dialogError: null,
    pendingRequestKey: key,
    pendingAction: action,
  };
  const headers = idempotencyHeaders(key);
  switch (action) {
    case "send": {
      return writeSend(model, base, ws, route, headers, locale);
    }
    case "payment": {
      return writePayment(bundle, model, route, base, ws, headers, locale);
    }
    case "cancel": {
      return writeCancel(model, base, ws, route, headers, locale);
    }
    case "correct": {
      return writeCorrect(model, base, ws, route, headers, locale);
    }
    case "final":
      return writeFinal(base, ws, route, headers, locale);
    case "issue": {
      return writeIssue(model, base, ws, route, headers, locale);
    }
  }
};

const sendPayload = (model: Model): SendInput => {
  const recipients = Arr.filter(
    Arr.map(Str.split(model.sendTo, ","), (s) => Str.trim(s)),
    (s) => s !== "",
  );
  const payload: Types.Mutable<SendInput> = {
    language: Locale.make(model.sendLanguage),
    purpose: DeliveryPurpose.make(model.sendPurpose),
    reminders: model.sendReminders,
  };
  if (recipients.length > 0) payload.to = recipients;
  if (model.sendTextEdited && Str.trim(model.sendSubject) !== "")
    payload.subject = model.sendSubject;
  if (model.sendTextEdited && Str.trim(model.sendBody) !== "") payload.body = model.sendBody;
  return payload;
};

const previewCall = (
  dialog: PreviewDialog,
  model: Model,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
) => {
  const params = { workspaceId, documentId };
  switch (dialog) {
    case "send":
      return (c: Client) =>
        c.documents
          .previewSend({ params, payload: sendPayload(model) })
          .pipe(Effect.map((email): DialogPreview => ({ _tag: "Send", email })));
    case "final":
      return (c: Client) =>
        c.documents
          .previewFinalInvoice({ params, payload: {} })
          .pipe(Effect.map((doc): DialogPreview => ({ _tag: "Document", doc })));
    case "correct":
      return (c: Client) =>
        c.documents
          .previewCorrection({
            params,
            payload: { reason: Str.trim(model.reasonText), lines: "full" },
          })
          .pipe(Effect.map((doc): DialogPreview => ({ _tag: "Document", doc })));
  }
};

const previewCommand = (
  dialog: PreviewDialog,
  model: Model,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  seq: Remote.Seq,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "PreviewDialog",
    previewCall(dialog, model, workspaceId, documentId),
    (data): Message => Message.LoadedDialogPreview({ seq, data }),
    (failure): Message => Message.FailedDialogPreview({ seq, failure }),
  );

/** Invalidates the shown preview and, when the inputs allow it, requests a fresh one. */
const requestDialogPreview = (
  model: Model,
  ws: PageContext["workspace"],
  debounce: boolean,
): PageReturn<Model, Message> => {
  const seq = model.dialogPreviewSeq + 1;
  const dialog = model.activeDialog;
  const ready =
    ws !== null &&
    isPreviewDialog(dialog) &&
    model.detail._tag === "Loaded" &&
    (dialog !== "correct" || Str.trim(model.reasonText) !== "");
  if (!ready) return { model: { ...model, dialogPreview: Remote.idle, dialogPreviewSeq: seq } };
  const next: Model = { ...model, dialogPreview: { _tag: "Loading", seq }, dialogPreviewSeq: seq };
  return {
    model: next,
    commands: [
      debounce
        ? delayCommand(
            "DebounceDialogPreview",
            PREVIEW_DEBOUNCE_MS,
            Message.DebouncedDialogPreview({ seq }),
          )
        : previewCommand(dialog, next, ws.id, model.route.id, seq),
    ],
  };
};

const onDebouncedDialogPreview = (
  model: Model,
  ws: PageContext["workspace"],
  { seq }: { readonly seq: Remote.Seq },
): PageReturn<Model, Message> =>
  ws !== null &&
  isPreviewDialog(model.activeDialog) &&
  model.dialogPreview._tag === "Loading" &&
  model.dialogPreview.seq === seq
    ? { model, commands: [previewCommand(model.activeDialog, model, ws.id, model.route.id, seq)] }
    : { model };

const withPreview = (
  ret: PageReturn<Model, Message>,
  ws: PageContext["workspace"],
): PageReturn<Model, Message> => {
  const refreshed = requestDialogPreview(ret.model, ws, true);
  return {
    ...ret,
    model: refreshed.model,
    commands: [...(ret.commands ?? []), ...(refreshed.commands ?? [])],
  };
};

const writeSend = (
  model: Model,
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
) => {
  const payload = sendPayload(model);
  return {
    model: base,
    commands: [
      apiCommand(
        Message,
        "SendDocument",
        (c) =>
          c.documents.send({
            params: { workspaceId: ws.id, documentId: route.id },
            headers,
            payload,
          }),
        (): Message => Message.ActionSucceeded({ toast: txt(locale, "toastSent"), reload: true }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const writePayment = (
  bundle: typeof DetailBundle.Type | undefined,
  model: Model,
  route: Route,
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
) => {
  if (bundle === undefined) return { model: { ...model, busy: false } };
  const parsed = parseDecimalText(model.payAmount);
  const amountVal =
    parsed !== undefined ? MoneyMath.make(parsed, bundle.doc.totals.gross.currency) : undefined;
  const paidOn = isIsoDateString(model.payDate) ? model.payDate : undefined;
  const payload: Types.Mutable<RecordPaymentInput> = {
    target: { document: route.id },
    method: PaymentMethod.make(model.payMethod),
  };
  if (amountVal !== undefined) payload.amount = amountVal;
  if (paidOn !== undefined) payload.paidOn = paidOn;
  const note = Str.trim(model.payNote);
  if (note !== "") payload.note = note;
  return {
    model: base,
    commands: [
      apiCommand(
        Message,
        "RecordPayment",
        (c) =>
          c.payments.record({
            params: { workspaceId: ws.id },
            headers,
            payload,
          }),
        (res): Message => recordedPayment(locale, res.issued[0]),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const recordedPayment = (
  locale: PageContext["locale"],
  ptd: { readonly number: string | null } | undefined,
): Message => {
  const toast =
    ptd !== undefined && ptd.number !== null
      ? txt(locale, "dlgPayPtdToast", { number: ptd.number })
      : txt(locale, "toastPaid");
  return Message.ActionSucceeded({ toast, reload: true });
};

const writeCancel = (
  model: Model,
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
) => {
  const reason = Str.trim(model.reasonText);
  return {
    model: base,
    commands: [
      apiCommand(
        Message,
        "CancelDocument",
        (c) =>
          c.documents.cancel({
            params: { workspaceId: ws.id, documentId: route.id },
            headers,
            payload: { reason },
          }),
        (): Message =>
          Message.ActionSucceeded({
            toast: txt(locale, "toastCancelled"),
            reload: true,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const writeCorrect = (
  model: Model,
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
) => {
  const reason = Str.trim(model.reasonText);
  return {
    model: base,
    commands: [
      apiCommand(
        Message,
        "IssueCreditNote",
        (c) =>
          c.documents.correct({
            params: { workspaceId: ws.id, documentId: route.id },
            headers,
            payload: { reason, lines: "full" },
          }),
        (creditNote): Message =>
          Message.ActionSucceeded({
            toast: txt(locale, "toastIssued"),
            navigateTo: href({
              _tag: "Document",
              ws: route.ws,
              id: creditNote.id,
              tab: "preview",
            }),
            reload: false,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const writeFinal = (
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
): PageReturn<Model, Message> => ({
  model: base,
  commands: [
    apiCommand(
      Message,
      "IssueFinalInvoice",
      (c) =>
        c.documents.issueFinalInvoice({
          params: { workspaceId: ws.id, documentId: route.id },
          headers,
          payload: {},
        }),
      (finalInv): Message =>
        Message.ActionSucceeded({
          toast: txt(locale, "toastIssued"),
          navigateTo: href({
            _tag: "Document",
            ws: route.ws,
            id: finalInv.id,
            tab: "preview",
          }),
          reload: false,
        }),
      (failure): Message => Message.ActionFailed({ failure }),
    ),
  ],
});

const writeIssue = (
  model: Model,
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
) => {
  const revision = model.pendingIssueRevision;
  if (revision === null) return { model: { ...model, busy: false } };
  return {
    model: base,
    commands: [
      apiCommand(
        Message,
        "IssueDraftFromDetail",
        (c) =>
          c.documents.issueDraft({
            params: { workspaceId: ws.id, documentId: route.id },
            headers: { ...headers, ...ifMatch(revision) },
            payload: {},
          }),
        (): Message => Message.ActionSucceeded({ toast: txt(locale, "toastIssued"), reload: true }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const startIdempotentWrite = (
  model: Model,
  action: PendingWriteKind,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  bundle: typeof DetailBundle.Type | undefined,
  locale: PageContext["locale"],
): PageReturn<Model, Message> => {
  if (model.pendingRequestKey !== null && model.pendingAction === action) {
    return executeIdempotentWrite(
      model,
      action,
      model.pendingRequestKey,
      ws,
      route,
      bundle,
      locale,
    );
  }
  return {
    model: {
      ...model,
      busy: true,
      dialogError: null,
      pendingAction: action,
      // Key generation and retries can outlive the revision the user confirmed.
      pendingIssueRevision: action === "issue" ? (bundle?.doc.revision ?? null) : null,
    },
    commands: [
      mintRequestKeyCommand(`MintKey_${action}`, (key) => Message.GotRequestKey({ action, key })),
    ],
  };
};

const availableActions = (
  model: Model,
  actions: ReturnType<typeof documentActions> | undefined,
) => {
  type Action = keyof ReturnType<typeof documentActions>;
  // A refresh keeps the document visible. Opening a dialog is safe before its revision settles.
  const canOpen = (action: Action) =>
    !model.busy &&
    actions?.[action] === true &&
    (model.pendingAction === null || model.pendingAction === action);
  // Sharing uses the ID alone. Issuing pins the displayed revision for server-side If-Match.
  const canStart = (action: Action) =>
    canOpen(action) && (action === "share" || action === "issue" || model.detail._tag === "Loaded");
  return { canOpen, canStart };
};

const updateImpl = (
  model: Model,
  message: Message,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const ws = ctx.workspace;
  const route = model.route;
  const bundle = Remote.dataOf(model.detail);

  const actions = bundle === undefined ? undefined : documentActions(bundle.doc, ws?.role);
  const { canOpen, canStart } = availableActions(model, actions);
  const canSubmit = (currentDialog: NonNullable<typeof ActiveDialog.Type>) =>
    model.activeDialog === currentDialog && canStart(currentDialog);
  if ((model.busy || model.pendingAction !== null) && editedFieldTag.test(message._tag))
    return { model };

  const submitWrite = (action: PendingWriteKind) =>
    submitIdempotentWrite(model, ctx, bundle, canSubmit, action);
  return Message.match(message, {
    ...cacheChangeHandlers(model, ws, route),
    LoadedDetail: (reply) => onLoadedDetail(model, ws, reply),
    FailedDetail: ({ seq, failure }) => ({
      model: { ...model, detail: Remote.fail(model.detail, seq, failure) },
    }),
    ClickedRetry: () => onClickedRetry(ws, model, route),
    OpenedDialog: (reply) => onOpenedDialog(canOpen, model, ws, reply),
    ClosedDialog: () => onClosedDialog(model, ws),
    GotRequestKey: (reply) => onGotRequestKey(model, ws, actions, route, bundle, ctx, reply),
    ...detailDialogHandlers(model, ws, canSubmit, submitWrite, route, ctx),
    ...detailActionHandlers(model, ws, bundle, canStart, route, ctx),
    ActionSucceeded: (reply) => onActionSucceeded(model, ws, route, reply),
    ActionFailed: (reply) => onActionFailed(model, ctx, reply),
    ...dialogPreviewHandlers(model, ws),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);
};

const dialogPreviewHandlers = (model: Model, ws: PageContext["workspace"]) =>
  ({
    DebouncedDialogPreview: (reply) => onDebouncedDialogPreview(model, ws, reply),
    LoadedDialogPreview: ({ seq, data }) => ({
      model: {
        ...model,
        dialogPreview: Remote.succeed(model.dialogPreview, seq, data),
        sendSubject:
          data._tag === "Send" && !model.sendTextEdited ? data.email.subject : model.sendSubject,
        sendBody:
          data._tag === "Send" && !model.sendTextEdited ? (data.email.body ?? "") : model.sendBody,
      },
    }),
    FailedDialogPreview: ({ seq, failure }) => ({
      model: { ...model, dialogPreview: Remote.fail(model.dialogPreview, seq, failure) },
    }),
    ClickedRetryPreview: () =>
      model.dialogPreview._tag === "Failed" ? requestDialogPreview(model, ws, false) : { model },
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const detailDialogHandlers = (
  model: Model,
  ws: PageContext["workspace"],
  canSubmit: (dialog: NonNullable<typeof ActiveDialog.Type>) => boolean,
  submitWrite: (action: PendingWriteKind) => PageReturn<Model, Message>,
  route: Route,
  ctx: PageContext,
) =>
  ({
    ChangedSendTo: ({ value }) => withPreview({ model: { ...model, sendTo: value } }, ws),
    ChangedSendLanguage: ({ value }) =>
      I18n.isLocale(value)
        ? withPreview({ model: { ...model, sendLanguage: value } }, ws)
        : { model },
    ChangedSendPurpose: ({ value }) =>
      withPreview(
        { model: { ...model, sendPurpose: value === "reminder" ? "reminder" : "document" } },
        ws,
      ),
    ToggledSendReminders: ({ checked }) =>
      withPreview({ model: { ...model, sendReminders: checked } }, ws),
    ChangedSendSubject: ({ value }) => ({
      model: { ...model, sendSubject: value, sendTextEdited: true },
    }),
    ChangedSendBody: ({ value }) => ({
      model: { ...model, sendBody: value, sendTextEdited: true },
    }),
    SubmittedSend: () => submitWrite("send"),
    ChangedPayAmount: ({ value }) => ({
      model: { ...model, payAmount: value },
    }),
    ChangedPayDate: ({ value }) => ({
      model: { ...model, payDate: value },
    }),
    ChangedPayMethod: (reply) => onChangedPayMethod(model, reply),
    ChangedPayNote: ({ value }) => ({
      model: { ...model, payNote: value },
    }),
    SubmittedPayment: () => submitWrite("payment"),
    ChangedReason: ({ value }) =>
      model.activeDialog === "correct"
        ? withPreview({ model: { ...model, reasonText: value } }, ws)
        : { model: { ...model, reasonText: value } },
    SubmittedCancel: () => submitWrite("cancel"),
    SubmittedCreditNote: () => submitWrite("correct"),
    SubmittedUnlock: () => onSubmittedUnlock(ws, canSubmit, model, route, ctx),
    SubmittedRemovePayment: () => onSubmittedRemovePayment(route.id, ws, canSubmit, model, ctx),
    SubmittedFinalInvoice: () => submitWrite("final"),
    SubmittedIssueDraft: () => submitWrite("issue"),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const detailActionHandlers = (
  model: Model,
  ws: PageContext["workspace"],
  bundle: typeof DetailBundle.Type | undefined,
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  route: Route,
  ctx: PageContext,
) =>
  ({
    ClickedLock: () => onClickedLock(ws, canStart, model, route, ctx),
    ClickedDiscardDraft: () => onClickedDiscardDraft(ws, bundle, canStart, model, route, ctx),
    ClickedCreateShare: () => onClickedCreateShare(ws, bundle, canStart, model, route, ctx),
    ClickedCopyShare: ({ url }) => ({
      model,
      commands: [copyTextCommand(url, (ok) => Message.CopiedShare({ ok }))],
    }),
    CopiedShare: (reply) => onCopiedShare(model, ctx, reply),
    ClickedRevokeShare: () => onClickedRevokeShare(ws, bundle, canStart, model, route, ctx),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const onClosedDialog = (model: Model, ws: PageContext["workspace"]) =>
  model.busy
    ? { model }
    : requestDialogPreview(
        {
          ...model,
          activeDialog: null,
          dialogError: model.pendingAction === null ? null : model.dialogError,
          removingPaymentId: null,
        },
        ws,
        false,
      );

const onChangedPayMethod = (
  model: Model,
  { value }: Extract<Message, { readonly _tag: "ChangedPayMethod" }>,
): PageReturn<Model, Message> => ({
  model: {
    ...model,
    payMethod: value === "cash" || value === "card" || value === "other" ? value : "bank_transfer",
  },
});

const onCopiedShare = (
  model: Model,
  ctx: PageContext,
  { ok }: Extract<Message, { readonly _tag: "CopiedShare" }>,
) => ({
  model,
  outMessage: Intent_.toast(
    ok ? sharedCopy(ctx.locale, "copied") : sharedCopy(ctx.locale, "copyFailed"),
    ok ? "info" : "error",
  ),
});

const onActionFailed = (
  model: Model,
  ctx: PageContext,
  { failure }: Extract<Message, { readonly _tag: "ActionFailed" }>,
) =>
  model.busy
    ? {
        model: {
          ...model,
          busy: false,
          dialogError: textOf(translator(ctx.locale), failure.text),
          pendingRequestKey: preserveRequestKey(failure) ? model.pendingRequestKey : null,
          pendingAction: preserveRequestKey(failure) ? model.pendingAction : null,
          pendingIssueRevision: preserveRequestKey(failure) ? model.pendingIssueRevision : null,
        },
        outMessage:
          model.activeDialog === null
            ? Intent_.toast(textOf(translator(ctx.locale), failure.text), "error")
            : undefined,
      }
    : { model };

const submitIdempotentWrite = (
  model: Model,
  ctx: PageContext,
  bundle: typeof DetailBundle.Type | undefined,
  canSubmit: (dialog: NonNullable<typeof ActiveDialog.Type>) => boolean,
  action: PendingWriteKind,
): PageReturn<Model, Message> => {
  if (ctx.workspace === null || !canSubmit(action)) return { model };
  if ((action === "payment" || action === "issue") && bundle === undefined) return { model };
  if ((action === "cancel" || action === "correct") && Str.trim(model.reasonText) === "") {
    return { model };
  }
  if (isPreviewDialog(action) && model.dialogPreview._tag !== "Loaded") return { model };
  return startIdempotentWrite(model, action, ctx.workspace, model.route, bundle, ctx.locale);
};

const onLoadedDetail = (
  model: Model,
  ws: PageContext["workspace"],
  { seq, data }: Extract<Message, { readonly _tag: "LoadedDetail" }>,
): PageReturn<Model, Message> => {
  const detail = Remote.succeed(model.detail, seq, data);
  if (detail === model.detail) return { model };
  const contact = readContactSnapshot(data.doc.contact);
  const allowed = documentActions(data.doc, ws?.role);
  const next: Model = {
    ...model,
    detail,
    activeDialog:
      model.activeDialog !== null && allowed[model.activeDialog] ? model.activeDialog : null,
    sendTo: model.sendTo === "" ? Arr.join(contact?.billingEmails ?? [], ", ") : model.sendTo,
    payAmount:
      model.payAmount === ""
        ? data.doc.totals.gross.amount.pipe(BigDecimal.normalize, BigDecimal.format)
        : model.payAmount,
    payMethod: Remote.dataOf(model.detail) === undefined ? data.doc.paymentMethod : model.payMethod,
  };
  // Render the confirmed document before any online-only history or payment read.
  const followup: PageReturn<Model, Message> =
    next.activeDialog !== null && next.dialogPreview._tag === "Idle"
      ? requestDialogPreview(next, ws, false)
      : { model: next };
  if (ws === null) return followup;
  const activity = Remote.load(model.activity);
  return {
    model: { ...followup.model, activity },
    commands: [
      ...(followup.commands ?? []),
      loadActivityCommand(ws.id, model.route.id, Remote.seqOf(activity)),
    ],
  };
};

const onClickedRetry = (ws: PageContext["workspace"], model: Model, route: Route) => {
  if (ws === null || model.busy || model.pendingAction !== null) return { model };
  return reloadDetail(model, ws.id, route.id, "networkFirst");
};

const cacheChangeHandlers = (model: Model, ws: PageContext["workspace"], route: Route) =>
  ({
    LoadedActivity: ({ seq, data }) => ({
      model: { ...model, activity: Remote.succeed(model.activity, seq, data) },
    }),
    FailedActivity: ({ seq, failure }) => ({
      model: { ...model, activity: Remote.fail(model.activity, seq, failure) },
    }),
    CacheChanged: () => (ws === null ? { model } : reloadDetail(model, ws.id, route.id)),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const onOpenedDialog = (
  canOpen: (action: keyof ReturnType<typeof documentActions>) => boolean,
  model: Model,
  ws: PageContext["workspace"],
  { dialog: dlg, paymentId }: Extract<Message, { readonly _tag: "OpenedDialog" }>,
): PageReturn<Model, Message> => {
  if (dlg === null || !canOpen(dlg)) return { model };
  if (model.pendingAction === dlg)
    return requestDialogPreview({ ...model, activeDialog: dlg }, ws, false);
  return requestDialogPreview(
    {
      ...model,
      activeDialog: dlg,
      dialogError: null,
      reasonText: "",
      removingPaymentId: paymentId ?? null,
    },
    ws,
    false,
  );
};

const onGotRequestKey = (
  model: Model,
  ws: PageContext["workspace"],
  actions: ReturnType<typeof documentActions> | undefined,
  route: Route,
  bundle: typeof DetailBundle.Type | undefined,
  ctx: PageContext,
  { action, key }: Extract<Message, { readonly _tag: "GotRequestKey" }>,
) => {
  if (!model.busy || model.pendingAction !== action || model.pendingRequestKey !== null)
    return { model };
  if (ws === null || actions?.[action] !== true || model.activeDialog !== action) {
    return { model: { ...model, busy: false, pendingAction: null, pendingIssueRevision: null } };
  }
  return executeIdempotentWrite(model, action, key, ws, route, bundle, ctx.locale);
};

const onSubmittedUnlock = (
  ws: PageContext["workspace"],
  canSubmit: (currentDialog: NonNullable<typeof ActiveDialog.Type>) => boolean,
  model: Model,
  route: Route,
  ctx: PageContext,
) => {
  if (ws === null || !canSubmit("unlock") || Str.trim(model.reasonText) === "") {
    return { model };
  }
  const reason = Str.trim(model.reasonText);
  return {
    model: { ...model, busy: true, dialogError: null },
    commands: [
      apiCommand(
        Message,
        "UnlockDocument",
        (c) =>
          c.documents.unlock({
            params: { workspaceId: ws.id, documentId: route.id },
            payload: { reason },
          }),
        (): Message =>
          Message.ActionSucceeded({ toast: txt(ctx.locale, "toastUnlocked"), reload: true }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onSubmittedRemovePayment = (
  documentId: DocumentId,
  ws: PageContext["workspace"],
  canSubmit: (currentDialog: NonNullable<typeof ActiveDialog.Type>) => boolean,
  model: Model,
  ctx: PageContext,
) => {
  if (
    ws === null ||
    !canSubmit("removePayment") ||
    model.removingPaymentId === null ||
    Str.trim(model.reasonText) === ""
  ) {
    return { model };
  }
  const paymentId = PaymentId.make(model.removingPaymentId);
  const reason = Str.trim(model.reasonText);
  return {
    model: { ...model, busy: true, dialogError: null },
    commands: [
      apiCommand(
        Message,
        "RemovePayment",
        (c) =>
          c.payments.remove({
            parent: { documentId },
            params: { workspaceId: ws.id, paymentId },
            payload: { reason },
          }),
        (): Message =>
          Message.ActionSucceeded({
            toast: txt(ctx.locale, "toastPaymentRemoved"),
            reload: true,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onClickedLock = (
  ws: PageContext["workspace"],
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  model: Model,
  route: Route,
  ctx: PageContext,
) => {
  if (ws === null || !canStart("lock")) return { model };
  return {
    model: { ...model, busy: true },
    commands: [
      apiCommand(
        Message,
        "LockDocument",
        (c) => c.documents.lock({ params: { workspaceId: ws.id, documentId: route.id } }),
        (): Message =>
          Message.ActionSucceeded({ toast: txt(ctx.locale, "toastLocked"), reload: true }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onClickedDiscardDraft = (
  ws: PageContext["workspace"],
  bundle: typeof DetailBundle.Type | undefined,
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  model: Model,
  route: Route,
  ctx: PageContext,
) => {
  if (ws === null || bundle === undefined || !canStart("discard")) {
    return { model };
  }
  return {
    model: { ...model, busy: true },
    commands: [
      storeCommand(
        Message,
        "DiscardDraft",
        queuedWrite(
          "documents.discardDraft",
          { workspaceId: ws.id, documentId: route.id, expectedRevision: bundle.doc.revision },
          {
            confirmed: () => discarded(route, ctx),
            // Queued offline: the discard is accepted locally, so leave like a confirmed one.
            queued: () => discarded(route, ctx),
            failed: (failure): Message => Message.ActionFailed({ failure }),
          },
        ),
      ),
    ],
  };
};

const discarded = (route: Route, ctx: PageContext): Message =>
  Message.ActionSucceeded({
    toast: txt(ctx.locale, "toastCancelled"),
    navigateTo: href({ _tag: "Documents", ws: route.ws, query: {} }),
    reload: false,
  });

const onClickedCreateShare = (
  ws: PageContext["workspace"],
  bundle: typeof DetailBundle.Type | undefined,
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  model: Model,
  route: Route,
  ctx: PageContext,
) => {
  if (ws === null || bundle === undefined || !canStart("share") || bundle.doc.share !== null)
    return { model };
  return {
    model: { ...model, busy: true },
    commands: [
      apiCommand(
        Message,
        "CreateShareLink",
        (c) => c.shareLinks.create({ params: { workspaceId: ws.id, documentId: route.id } }),
        (): Message =>
          Message.ActionSucceeded({
            toast: txt(ctx.locale, "toastShareCreated"),
            reload: true,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onClickedRevokeShare = (
  ws: PageContext["workspace"],
  bundle: typeof DetailBundle.Type | undefined,
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  model: Model,
  route: Route,
  ctx: PageContext,
) => {
  if (ws === null || bundle === undefined || bundle.doc.share === null || !canStart("share"))
    return { model };
  return {
    model: { ...model, busy: true },
    commands: [
      apiCommand(
        Message,
        "RevokeShareLink",
        (c) => c.shareLinks.revoke({ params: { workspaceId: ws.id, documentId: route.id } }),
        (): Message =>
          Message.ActionSucceeded({
            toast: txt(ctx.locale, "toastShareRevoked"),
            reload: true,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onActionSucceeded = (
  model: Model,
  ws: PageContext["workspace"],
  route: Route,
  { toast, navigateTo, reload }: Extract<Message, { readonly _tag: "ActionSucceeded" }>,
) => {
  if (!model.busy) return { model };
  const nextBase: Model = {
    ...model,
    busy: false,
    activeDialog: null,
    dialogError: null,
    removingPaymentId: null,
    pendingRequestKey: null,
    pendingAction: null,
    pendingIssueRevision: null,
    dialogPreview: Remote.idle,
    dialogPreviewSeq: model.dialogPreviewSeq + 1,
  };
  if (navigateTo !== undefined) {
    return { model: nextBase, outMessage: Intent_.navigate(navigateTo) };
  }
  if (reload && ws !== null) {
    const refreshed = reloadDetail(nextBase, ws.id, route.id, "networkFirst");
    return { ...refreshed, outMessage: Intent_.toast(toast) };
  }
  return { model: nextBase, outMessage: Intent_.toast(toast) };
};

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

export const subscriptions = ({ workspace }: PageContext) =>
  workspace === null
    ? []
    : [
        Subscription.make("document-detail-cache", workspace.id, (workspaceId) =>
          Stream.map(localCacheChanges(workspaceId, ["documents"]), () => Message.CacheChanged()),
        ),
      ];

const titleImpl = (model: Model, ctx: PageContext): string => {
  const bundle = Remote.dataOf(model.detail);
  if (bundle === undefined) return txt(ctx.locale, "title");
  return bundle.doc.number ?? txt(ctx.locale, "draftTitle");
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const renderActiveDialog = (
  send: Send<Message>,
  model: Model,
  locale: PageContext["locale"],
): ReadonlyArray<Markup> => {
  const t = translator(locale);
  const fieldsDisabled = model.busy || model.pendingAction !== null;
  const err = model.dialogError !== null ? [<Banner text={model.dialogError} tone="error" />] : [];
  switch (model.activeDialog) {
    case null:
      return [];
    case "send":
      return renderDialogSend(send, locale, err, fieldsDisabled, model, t);
    case "payment":
      return renderDialogPayment(send, locale, err, fieldsDisabled, model, t);
    case "cancel":
      return renderDialogCancel(send, locale, err, fieldsDisabled, model);
    case "correct":
      return renderDialogCorrect(send, locale, err, fieldsDisabled, model);
    case "unlock":
      return renderDialogUnlock(send, locale, err, fieldsDisabled, model);
    case "removePayment":
      return renderDialogRemovePayment(send, locale, err, fieldsDisabled, model);
    case "final":
      return renderDialogFinal(send, locale, err, model);
    case "issue":
      return renderDialogIssue(send, locale, err, model);
  }
};

const renderDialogSend = (
  send: Send<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup>,
  fieldsDisabled: boolean,
  model: Model,
  t: ReturnType<typeof translator>,
) => [
  <Dialog
    id="dlg-send"
    title={txt(locale, "dlgSendTitle")}
    onClose={send(Message.ClosedDialog())}
    body={[
      ...err,
      <TextField
        disabled={fieldsDisabled}
        id="send-to"
        label={txt(locale, "dlgSendTo")}
        value={model.sendTo}
        onInput={(value) => send(Message.ChangedSendTo({ value }))}
      />,
      <SelectField
        disabled={fieldsDisabled}
        id="send-lang"
        label={txt(locale, "dlgSendLanguage")}
        value={model.sendLanguage}
        onChange={(value) => send(Message.ChangedSendLanguage({ value }))}
        options={localeOptions}
      />,
      <SelectField
        disabled={fieldsDisabled}
        id="send-purpose"
        label={txt(locale, "dlgSendPurpose")}
        value={model.sendPurpose}
        onChange={(value) => send(Message.ChangedSendPurpose({ value }))}
        options={[
          {
            value: "document",
            label: textOf(t, I18n.enumText({ name: "deliveryPurpose", value: "document" })),
          },
          {
            value: "reminder",
            label: textOf(t, I18n.enumText({ name: "deliveryPurpose", value: "reminder" })),
          },
        ]}
      />,
      <TextField
        disabled={fieldsDisabled}
        id="send-subject"
        label={txt(locale, "dlgSendSubject")}
        value={model.sendSubject}
        onInput={(value) => send(Message.ChangedSendSubject({ value }))}
      />,
      <TextArea
        disabled={fieldsDisabled}
        id="send-body"
        label={txt(locale, "dlgSendBody")}
        value={model.sendBody}
        onInput={(value) => send(Message.ChangedSendBody({ value }))}
      />,
      <Checkbox
        disabled={fieldsDisabled}
        id="send-reminders"
        label={txt(locale, "dlgSendReminders")}
        checked={model.sendReminders}
        onToggle={(checked) => send(Message.ToggledSendReminders({ checked }))}
      />,
      renderDialogPreview(send, locale, model),
    ]}
    actions={[
      <Button label={sharedCopy(locale, "cancel")} onClick={send(Message.ClosedDialog())} />,
      <Button
        label={txt(locale, "dlgSendSubmit")}
        testId="document-send-submit"
        onClick={send(Message.SubmittedSend())}
        variant="primary"
        disabled={!previewReady(model)}
        busy={model.busy}
      />,
    ]}
  />,
];

const previewReady = (model: Model): boolean =>
  model.detail._tag === "Loaded" && model.dialogPreview._tag === "Loaded";

const PREVIEW_REGION_CLASS =
  "rounded-control border border-outline-variant bg-surface-container-low p-3";

/** Layout-matched to the loaded preview: one skeleton row per definition row. */
const renderPreviewSkeleton = (rows: number): Markup => (
  <div class="grid grid-cols-[minmax(120px,max-content)_1fr] gap-x-4 gap-y-1.5 text-xs">
    {Arr.flatMap(Arr.range(1, rows), () => [<Skeleton width="80px" />, <Skeleton width="60%" />])}
  </div>
);

const renderSendPreview = (
  locale: PageContext["locale"],
  email: typeof SendPreview.Type,
): Markup => (
  <Dl
    rows={[
      [
        txt(locale, "dlgPreviewRecipients"),
        email.to.length > 0 ? Arr.join(email.to, ", ") : txt(locale, "dlgPreviewNoRecipients"),
      ],
      [txt(locale, "dlgPreviewSubject"), email.subject],
      ...(Predicate.isNullish(email.body)
        ? []
        : [
            [
              txt(locale, "dlgPreviewBody"),
              <span class="whitespace-pre-wrap break-words">{email.body}</span>,
            ] as const,
          ]),
      [
        txt(locale, "dlgPreviewAttachments"),
        Arr.join(
          Arr.map(email.attachments, (a) => a.filename),
          ", ",
        ),
      ],
      [
        txt(locale, "dlgPreviewReminders"),
        txt(locale, email.armsReminders ? "dlgPreviewRemindersOn" : "dlgPreviewRemindersOff"),
      ],
    ]}
  />
);

const renderDocumentPreview = (locale: PageContext["locale"], doc: DocumentView): Markup => (
  <Dl
    rows={[
      [txt(locale, "netTotal"), <Amount value={fmtMoney(locale, doc.totals.net)} />],
      [txt(locale, "vatTotal"), <Amount value={fmtMoney(locale, doc.totals.vat)} />],
      [txt(locale, "grandTotal"), <Amount value={fmtMoney(locale, doc.totals.gross)} />],
      ...(doc.totals.vatCzk === null
        ? []
        : [
            [
              txt(locale, "vatCzkTotal"),
              <Amount value={fmtMoney(locale, doc.totals.vatCzk)} />,
            ] as const,
          ]),
    ]}
  />
);

const renderPreviewContent = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
): Markup => {
  const preview = model.dialogPreview;
  switch (preview._tag) {
    case "Idle":
      return <p class={cn(ui.small, ui.muted)}>{txt(locale, "dlgPreviewNeedsReason")}</p>;
    case "Loading":
      return renderPreviewSkeleton(model.activeDialog === "send" ? 4 : 3);
    case "Failed":
      return (
        <Banner
          text={textOf(translator(locale), preview.failure.text)}
          tone="error"
          action={
            <Button
              label={txt(locale, "dlgPreviewRetry")}
              onClick={send(Message.ClickedRetryPreview())}
            />
          }
        />
      );
    case "Loaded":
    case "Refreshing":
      return preview.data._tag === "Send"
        ? renderSendPreview(locale, preview.data.email)
        : renderDocumentPreview(locale, preview.data.doc);
  }
};

const renderDialogPreview = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
): Markup => (
  <section
    class={PREVIEW_REGION_CLASS}
    aria-label={txt(locale, "dlgPreviewLabel")}
    aria-live="polite"
    aria-busy={String(model.dialogPreview._tag === "Loading")}
  >
    {[
      <p class={cn(ui.small, ui.muted, "mb-2")}>{txt(locale, "dlgPreviewLabel")}</p>,
      renderPreviewContent(send, locale, model),
    ]}
  </section>
);

const renderDialogPayment = (
  send: Send<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup>,
  fieldsDisabled: boolean,
  model: Model,
  t: ReturnType<typeof translator>,
) => [
  <Dialog
    id="dlg-payment"
    title={txt(locale, "dlgPayTitle")}
    onClose={send(Message.ClosedDialog())}
    body={[
      ...err,
      <TextField
        disabled={fieldsDisabled}
        id="pay-amount"
        label={txt(locale, "dlgPayAmount")}
        value={model.payAmount}
        onInput={(value) => send(Message.ChangedPayAmount({ value }))}
        mono={true}
      />,
      <TextField
        disabled={fieldsDisabled}
        id="pay-date"
        label={txt(locale, "dlgPayDate")}
        type="date"
        value={model.payDate}
        onInput={(value) => send(Message.ChangedPayDate({ value }))}
      />,
      <SelectField
        disabled={fieldsDisabled}
        id="pay-method"
        label={txt(locale, "dlgPayMethod")}
        value={model.payMethod}
        onChange={(value) => send(Message.ChangedPayMethod({ value }))}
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
      />,
      <TextField
        disabled={fieldsDisabled}
        id="pay-note"
        label={txt(locale, "dlgPayNote")}
        value={model.payNote}
        onInput={(value) => send(Message.ChangedPayNote({ value }))}
      />,
    ]}
    actions={[
      <Button label={sharedCopy(locale, "cancel")} onClick={send(Message.ClosedDialog())} />,
      <Button
        label={txt(locale, "dlgPaySubmit")}
        testId="document-payment-submit"
        onClick={send(Message.SubmittedPayment())}
        variant="primary"
        disabled={model.detail._tag !== "Loaded"}
        busy={model.busy}
      />,
    ]}
  />,
];

const renderDialogCancel = (
  send: Send<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup>,
  fieldsDisabled: boolean,
  model: Model,
) => [
  <Dialog
    id="dlg-cancel"
    title={txt(locale, "dlgCancelTitle")}
    onClose={send(Message.ClosedDialog())}
    alert={true}
    body={[
      ...err,
      <TextField
        disabled={fieldsDisabled}
        id="cancel-reason"
        label={txt(locale, "dlgCancelReason")}
        value={model.reasonText}
        onInput={(value) => send(Message.ChangedReason({ value }))}
        required={true}
      />,
    ]}
    actions={[
      <Button label={sharedCopy(locale, "cancel")} onClick={send(Message.ClosedDialog())} />,
      <Button
        label={txt(locale, "dlgCancelSubmit")}
        onClick={send(Message.SubmittedCancel())}
        variant="danger"
        disabled={model.detail._tag !== "Loaded" || Str.trim(model.reasonText) === ""}
        busy={model.busy}
      />,
    ]}
  />,
];

const renderDialogCorrect = (
  send: Send<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup>,
  fieldsDisabled: boolean,
  model: Model,
) => [
  <Dialog
    id="dlg-correct"
    title={txt(locale, "dlgCreditTitle")}
    onClose={send(Message.ClosedDialog())}
    body={[
      ...err,
      <TextField
        disabled={fieldsDisabled}
        id="credit-reason"
        label={txt(locale, "dlgCreditReason")}
        value={model.reasonText}
        onInput={(value) => send(Message.ChangedReason({ value }))}
        required={true}
      />,
      renderDialogPreview(send, locale, model),
    ]}
    actions={[
      <Button label={sharedCopy(locale, "cancel")} onClick={send(Message.ClosedDialog())} />,
      <Button
        label={txt(locale, "dlgCreditSubmit")}
        testId="document-correct-submit"
        onClick={send(Message.SubmittedCreditNote())}
        variant="primary"
        disabled={Str.trim(model.reasonText) === "" || !previewReady(model)}
        busy={model.busy}
      />,
    ]}
  />,
];

const renderDialogUnlock = (
  send: Send<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup>,
  fieldsDisabled: boolean,
  model: Model,
) => [
  <Dialog
    id="dlg-unlock"
    title={txt(locale, "dlgUnlockTitle")}
    onClose={send(Message.ClosedDialog())}
    body={[
      ...err,
      <TextField
        disabled={fieldsDisabled}
        id="unlock-reason"
        label={txt(locale, "dlgUnlockReason")}
        value={model.reasonText}
        onInput={(value) => send(Message.ChangedReason({ value }))}
        required={true}
      />,
    ]}
    actions={[
      <Button label={sharedCopy(locale, "cancel")} onClick={send(Message.ClosedDialog())} />,
      <Button
        label={txt(locale, "dlgUnlockSubmit")}
        onClick={send(Message.SubmittedUnlock())}
        variant="primary"
        disabled={model.detail._tag !== "Loaded" || Str.trim(model.reasonText) === ""}
        busy={model.busy}
      />,
    ]}
  />,
];

const renderDialogRemovePayment = (
  send: Send<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup>,
  fieldsDisabled: boolean,
  model: Model,
) => [
  <NativeDialog
    id="dlg-remove-pay"
    title={txt(locale, "dlgRemovePayTitle")}
    onClose={send(Message.ClosedDialog())}
    body={[
      ...err,
      <TextField
        disabled={fieldsDisabled}
        id="remove-pay-reason"
        label={txt(locale, "dlgRemovePayReason")}
        value={model.reasonText}
        onInput={(value) => send(Message.ChangedReason({ value }))}
        required={true}
      />,
    ]}
    actions={[
      <Button label={sharedCopy(locale, "cancel")} onClick={send(Message.ClosedDialog())} />,
      <Button
        label={txt(locale, "dlgRemovePaySubmit")}
        onClick={send(Message.SubmittedRemovePayment())}
        variant="danger"
        disabled={model.detail._tag !== "Loaded" || Str.trim(model.reasonText) === ""}
        busy={model.busy}
      />,
    ]}
  />,
];

const renderDialogFinal = (
  send: Send<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup>,
  model: Model,
) => [
  <Dialog
    id="dlg-final"
    title={txt(locale, "dlgFinalTitle")}
    onClose={send(Message.ClosedDialog())}
    body={[...err, <p>{txt(locale, "dlgFinalBody")}</p>, renderDialogPreview(send, locale, model)]}
    actions={[
      <Button label={sharedCopy(locale, "cancel")} onClick={send(Message.ClosedDialog())} />,
      <Button
        label={txt(locale, "dlgFinalSubmit")}
        testId="document-final-submit"
        onClick={send(Message.SubmittedFinalInvoice())}
        variant="primary"
        disabled={!previewReady(model)}
        busy={model.busy}
      />,
    ]}
  />,
];

const renderDialogIssue = (
  send: Send<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup>,
  model: Model,
) => [
  <Dialog
    id="dlg-issue"
    title={txt(locale, "dlgIssueTitle")}
    onClose={send(Message.ClosedDialog())}
    body={[...err, <p>{txt(locale, "dlgIssueBody")}</p>]}
    actions={[
      <Button label={sharedCopy(locale, "cancel")} onClick={send(Message.ClosedDialog())} />,
      <Button
        label={txt(locale, "dlgIssueSubmit")}
        testId="document-issue-submit"
        onClick={send(Message.SubmittedIssueDraft())}
        variant="primary"
        busy={model.busy}
      />,
    ]}
  />,
];

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>) => {
  const { locale } = ctx;

  const ws = ctx.workspace;
  const route = model.route;
  if (ws === null) {
    return (
      <Page>
        <Banner text={sharedCopy(locale, "noWorkspace")} tone="error" />
      </Page>
    );
  }
  const slug = ws.slug;
  const bundle = Remote.dataOf(model.detail);

  if (model.detail._tag === "Failed") {
    return renderDetailFailure(send, locale, slug, model.detail.failure);
  }

  if (bundle === undefined) {
    return renderDetailLoading(locale, route);
  }

  const { doc } = bundle;
  const contact = readContactSnapshot(doc.contact);
  const permissions = documentActions(doc, ws.role);
  const { canOpen } = availableActions(model, permissions);

  return (
    <Page>
      <PageHeader
        eyebrow={
          <div class={ui.row}>
            {[kindBadge(locale, doc.kind), ...documentBadges(locale, doc)]}
            <PendingBadge edits={bundle.pending} {...pendingLabels(locale)} />
          </div>
        }
        title={doc.number ?? txt(locale, "draftTitle")}
        {...(contact === undefined ? {} : { subtitle: contact.name })}
        actions={renderDocumentActions(send, locale, model.busy, canOpen, doc, ws, permissions)}
      />
      {renderDetailTabs(locale, route, slug, doc, Remote.dataOf(model.activity)?.payments)}
      {renderDetailTab(send, locale, model, ws, bundle, model.activity, permissions)}
      {model.activeDialog !== null &&
        permissions[model.activeDialog] &&
        renderActiveDialog(send, model, locale)}
    </Page>
  );
};

const renderDetailTab = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  ws: NonNullable<PageContext["workspace"]>,
  bundle: typeof DetailBundle.Type,
  activity: Remote.Remote<typeof DetailActivity.Type>,
  permissions: ReturnType<typeof documentActions>,
) => {
  const { doc } = bundle;
  if (model.route.tab === "preview") return renderPreviewTab(locale, doc, ws);
  const data = Remote.dataOf(activity);
  if (data === undefined) {
    return activity._tag === "Failed"
      ? renderActivityFailure(send, locale, activity.failure)
      : renderDetailTabLoading(locale, model.route.tab);
  }
  switch (model.route.tab) {
    case "payments":
      return renderPaymentsTab(
        send,
        locale,
        data.payments,
        ws.slug,
        permissions.payment,
        permissions.removePayment,
      );
    case "share":
      return renderShareTab(send, locale, doc, data.shareViews, model.busy, permissions.share);
    case "history":
      return renderHistoryTab(locale, data.history);
    default:
      return renderPreviewTab(locale, doc, ws);
  }
};

const renderActivityFailure = (
  send: Send<Message>,
  locale: PageContext["locale"],
  failure: Failure,
) => (
  <Card>
    <Banner
      text={textOf(translator(locale), failure.text)}
      tone="error"
      action={
        <Button
          label={sharedCopy(locale, "retry")}
          onClick={send(Message.ClickedRetry())}
          small={true}
        />
      }
    />
  </Card>
);

const primaryActions = [
  { dialog: "issue", label: "issueAction", variant: "primary" },
  { dialog: "payment", label: "recordPaymentAction", variant: "primary" },
  { dialog: "final", label: "finalInvoiceAction", variant: "primary" },
  { dialog: "send", label: "sendAction", variant: "secondary" },
] as const;

const renderDocumentActions = (
  send: Send<Message>,
  locale: PageContext["locale"],
  busy: boolean,
  canOpen: ReturnType<typeof availableActions>["canOpen"],
  doc: DocumentView,
  ws: NonNullable<PageContext["workspace"]>,
  permissions: ReturnType<typeof documentActions>,
) => [
  ...Arr.flatMap(primaryActions, (action) =>
    permissions[action.dialog]
      ? [
          <Button
            label={txt(locale, action.label)}
            variant={action.variant}
            disabled={!canOpen(action.dialog)}
            testId={`document-action-${action.dialog}`}
            onClick={send(Message.OpenedDialog({ dialog: action.dialog }))}
          />,
        ]
      : [],
  ),
  ...renderMoreActions(send, locale, busy, doc, ws, permissions),
];

const menuLink = (value: string, label: string, target: string) => (
  <UiMenuItem value={value} label={label} as-child>
    <a class={ui.menuItem} href={target} data-testid={`document-action-${value}`}>
      {label}
    </a>
  </UiMenuItem>
);

const documentCommands = [
  ["correct", "creditNoteAction", Message.OpenedDialog({ dialog: "correct" })],
  ["unlock", "unlockAction", Message.OpenedDialog({ dialog: "unlock" })],
  ["lock", "lockAction", Message.ClickedLock()],
  ["cancel", "cancelAction", Message.OpenedDialog({ dialog: "cancel" })],
  ["discard", "discardDraftAction", Message.ClickedDiscardDraft()],
] as const;

const renderMenuCommand = (
  locale: PageContext["locale"],
  busy: boolean,
  [value, key]: (typeof documentCommands)[number],
) => {
  const danger = value === "cancel" || value === "discard";
  return (
    <UiMenuItem
      value={value}
      label={txt(locale, key)}
      disabled={busy}
      destructive={danger}
      as-child
    >
      <ActionButton
        look={danger ? "dangerMenuItem" : "menuItem"}
        data-testid={`document-action-${value}`}
      >
        {txt(locale, key)}
      </ActionButton>
    </UiMenuItem>
  );
};

const documentMenuLinks = (
  locale: PageContext["locale"],
  doc: DocumentView,
  slug: NonNullable<PageContext["workspace"]>["slug"],
  permissions: ReturnType<typeof documentActions>,
) => {
  const items: Array<Markup> = [];
  if (permissions.edit)
    items.push(
      menuLink(
        "edit",
        txt(locale, "editAction"),
        href({ _tag: "DocumentEdit", ws: slug, id: doc.id }),
      ),
    );
  if (!permissions.template) return items;
  for (const [tab, label] of [
    ["template", "createTemplateAction"],
    ["schedule", "createRecurringAction"],
  ] as const) {
    items.push(
      menuLink(
        tab,
        `${txt(locale, "createAction")} ${txt(locale, label)}`,
        href({ _tag: "TemplateNew", ws: slug, tab, from: doc.id }),
      ),
    );
  }

  return items;
};

const renderMoreActions = (
  send: Send<Message>,
  locale: PageContext["locale"],
  busy: boolean,
  doc: DocumentView,
  ws: NonNullable<PageContext["workspace"]>,
  permissions: ReturnType<typeof documentActions>,
) => {
  const items = documentMenuLinks(locale, doc, ws.slug, permissions);
  const commands = Arr.filter(documentCommands, ([value]) => permissions[value]);
  if (doc.status === "issued") {
    const pdf = (style: string) => (
      <a
        class={style}
        href={`/api/v1/workspaces/${ws.id}/documents/${doc.id}/pdf`}
        {...{ target: "_blank", rel: "noopener" }}
      >
        {txt(locale, "pdfAction")}
      </a>
    );
    if (items.length === 0 && commands.length === 0)
      return [pdf(buttonVariants({ variant: "secondary" }))];
    items.push(
      <UiMenuItem value="pdf" label={txt(locale, "pdfAction")} as-child>
        {pdf(ui.menuItem)}
      </UiMenuItem>,
    );
  }
  for (const command of commands) items.push(renderMenuCommand(locale, busy, command));
  if (items.length === 0) return [];
  return renderActionMenu(send, locale, items);
};

const renderActionMenu = (
  send: Send<Message>,
  locale: PageContext["locale"],
  items: ReadonlyArray<Markup>,
) => [
  <UiMenu
    class="relative inline-block"
    onAction={({ value }: { readonly value: string }) => {
      const command = Arr.findFirst(documentCommands, ([id]) => id === value);
      return Option.isSome(command) ? send(command.value[2]) : undefined;
    }}
  >
    <UiMenuTrigger>
      <ActionButton look="menuButton" aria-haspopup="menu" data-testid="document-more">
        {translator(locale).t("common.action.more")}
        <Icon name="chevron" />
      </ActionButton>
    </UiMenuTrigger>
    <UiMenuContent
      use={(builder) =>
        builder
          .class(ui.menuContent)
          .attr("side", "bottom")
          .attr("align", "end")
          .attr("side-offset", "4")
          .attr("hidden", "")
      }
    >
      {items}
    </UiMenuContent>
  </UiMenu>,
];

const renderDetailFailure = (
  send: Send<Message>,
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  failure: Failure,
) => (
  <Page>
    <PageHeader
      title={txt(locale, "title")}
      actions={[
        <LinkButton
          label={txt(locale, "backToList")}
          href={href({ _tag: "Documents", ws: slug, query: {} })}
          variant="ghost"
        />,
      ]}
    />
    <Banner
      text={textOf(translator(locale), failure.text)}
      tone="error"
      action={
        <Button
          label={sharedCopy(locale, "retry")}
          onClick={send(Message.ClickedRetry())}
          small={true}
        />
      }
    />
  </Page>
);

const DETAIL_LOADING_TABS = ["preview", "payments", "share", "history"] as const;

const renderDetailTabLoading = (locale: PageContext["locale"], tab: Route["tab"]): Markup => {
  if (tab === "payments") {
    return (
      <Card>
        <CardTitle title={txt(locale, "tabPayments")} />
        <SkeletonTable
          headers={[
            txt(locale, "payColDate"),
            txt(locale, "payColMethod"),
            { label: txt(locale, "payColAmount"), align: "end" },
            txt(locale, "payColNote"),
            txt(locale, "payColTaxDoc"),
          ]}
          rows={3}
        />
      </Card>
    );
  }
  if (tab === "share") {
    return (
      <Card>
        <CardTitle title={txt(locale, "shareTitle")} />
        <div class={ui.stack} aria-busy={String(true)}>
          <Skeleton width="100%" height="2.75rem" radius="control" />
          <Skeleton width="10rem" height="1rem" />
          <SkeletonAuditList rows={3} />
        </div>
      </Card>
    );
  }
  if (tab === "history") {
    return (
      <Card>
        <CardTitle title={txt(locale, "tabHistory")} />
        <SkeletonAuditList rows={5} />
      </Card>
    );
  }
  return (
    <SkeletonDocumentPreview
      lineHeaders={[
        txt(locale, "colDesc"),
        { label: txt(locale, "colQty"), align: "end" },
        { label: txt(locale, "colPrice"), align: "end" },
        { label: txt(locale, "colVat"), align: "end" },
        { label: txt(locale, "colTotal"), align: "end" },
      ]}
      detailsTitle={txt(locale, "title")}
      relatedTitle={txt(locale, "relatedDocs")}
    />
  );
};

const renderDetailLoading = (locale: PageContext["locale"], route: Route) => (
  <Page>
    <SkeletonPageHeader
      eyebrow={
        <div class={ui.row}>
          <Skeleton width="4.5rem" height="1.25rem" />
          <Skeleton width="4rem" height="1.25rem" />
        </div>
      }
      titleWidth="10rem"
      subtitleWidth="13rem"
      actionWidths={["7rem", "6rem", "5.5rem"]}
    />
    <SkeletonTabs
      items={[
        txt(locale, "tabPreview"),
        txt(locale, "tabPayments"),
        txt(locale, "tabShare"),
        txt(locale, "tabHistory"),
      ]}
      selectedIndex={Math.max(0, DETAIL_LOADING_TABS.indexOf(route.tab))}
    />
    {renderDetailTabLoading(locale, route.tab)}
  </Page>
);

const renderDetailTabs = (
  locale: PageContext["locale"],
  route: Route,
  slug: NonNullable<PageContext["workspace"]>["slug"],
  doc: DocumentView,
  payments: (typeof DetailActivity.Type)["payments"] | undefined,
) => (
  <Tabs
    label={txt(locale, "tabsLabel")}
    selected={route.tab}
    items={[
      {
        id: "preview",
        label: txt(locale, "tabPreview"),
        href: href({ _tag: "Document", ws: slug, id: doc.id, tab: "preview" }),
      },
      {
        id: "payments",
        label:
          payments === undefined
            ? txt(locale, "tabPayments")
            : `${txt(locale, "tabPayments")} (${payments.length})`,
        href: href({ _tag: "Document", ws: slug, id: doc.id, tab: "payments" }),
      },
      {
        id: "share",
        label: txt(locale, "tabShare"),
        href: href({ _tag: "Document", ws: slug, id: doc.id, tab: "share" }),
      },
      {
        id: "history",
        label: txt(locale, "tabHistory"),
        href: href({ _tag: "Document", ws: slug, id: doc.id, tab: "history" }),
      },
    ]}
  />
);

const renderPaymentsTab = (
  send: Send<Message>,
  locale: PageContext["locale"],
  payments: (typeof DetailActivity.Type)["payments"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  canRecordPayment: boolean,
  canRemovePayment: boolean,
) => (
  <Card>
    <CardTitle
      title={txt(locale, "tabPayments")}
      actions={[
        ...(canRecordPayment
          ? [
              <Button
                label={txt(locale, "recordPaymentAction")}
                testId="document-payments-record"
                onClick={send(Message.OpenedDialog({ dialog: "payment" }))}
                variant="primary"
                small={true}
              />,
            ]
          : []),
      ]}
    />
    {payments.length === 0 ? (
      <EmptyState title={txt(locale, "paymentsEmpty")} />
    ) : (
      <Table<PaymentViewData>
        caption={txt(locale, "paymentsCaption")}
        rows={payments}
        rowKey={(p) => p.id}
        columns={[
          {
            header: txt(locale, "payColDate"),
            numeric: true,
            cell: (p) => fmtDate(locale, p.paidOn),
          },
          {
            header: txt(locale, "payColMethod"),
            cell: (p) => {
              const t = translator(locale);
              const label = textOf(t, I18n.enumText({ name: "paymentMethod", value: p.method }));
              return p.bankMovementId === null || p.bankMovementId === undefined ? (
                label
              ) : (
                <div class={ui.row}>
                  <span>{label}</span>
                  <a
                    class="inline-flex items-center gap-1 rounded-badge border border-primary/35 bg-primary-container/50 px-2 py-0.5 text-xs font-medium text-on-primary-container no-underline hover:underline"
                    href={href({ _tag: "BankMovement", ws: slug, id: p.bankMovementId })}
                    data-testid={`doc-payment-movement-${p.id}`}
                  >
                    <Icon name="bankMovements" size={12} />
                    {t.t("bankMovements.detail.title")}
                    <Icon name="externalLink" size={12} />
                  </a>
                </div>
              );
            },
          },
          {
            header: txt(locale, "payColAmount"),
            align: "end",
            numeric: true,
            cell: (p) => <Amount value={fmtMoney(locale, p.amount)} />,
          },
          { header: txt(locale, "payColNote"), cell: (p) => p.note ?? "—" },
          {
            header: txt(locale, "payColTaxDoc"),
            cell: (p) =>
              p.taxDocument === null ? (
                "—"
              ) : (
                <LinkButton
                  data-row-primary="true"
                  label={txt(locale, "viewTaxDoc")}
                  href={href({ _tag: "Document", ws: slug, id: p.taxDocument, tab: "preview" })}
                  small={true}
                />
              ),
          },
          ...(canRemovePayment
            ? [
                {
                  header: txt(locale, "payColActions"),
                  align: "end" as const,
                  cell: (p: PaymentViewData) => (
                    <Button
                      label={txt(locale, "removePayment")}
                      onClick={send(
                        Message.OpenedDialog({ dialog: "removePayment", paymentId: p.id }),
                      )}
                      variant="ghost"
                      small={true}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
    )}
  </Card>
);

const vatTotalRowClass = cn("flex items-baseline justify-between gap-3 py-1.5", ui.num);
const auditListClass = "m-0 flex list-none flex-col p-0";
const historyRowClass = "flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4";
const auditItemClass = "flex flex-col gap-1 border-b border-outline-variant py-2.5 last:border-b-0";

const renderShareTabBody = (
  send: Send<Message>,
  locale: PageContext["locale"],
  doc: DocumentView,
  shareViews: (typeof DetailActivity.Type)["shareViews"],
  busy: boolean,
  canWriteShare: boolean,
) => {
  if (doc.status === "draft") return <Banner text={txt(locale, "shareDraftBlocked")} tone="info" />;
  if (doc.share === null) {
    return (
      <EmptyState
        title={translator(locale).t("documents.share.none")}
        action={
          canWriteShare ? (
            <Button
              label={txt(locale, "shareCreate")}
              onClick={send(Message.ClickedCreateShare())}
              variant="primary"
              busy={busy}
            />
          ) : undefined
        }
      />
    );
  }
  return (
    <div class={ui.stack}>
      <div
        data-slot="share-url"
        class="flex items-center gap-2 overflow-x-auto rounded-control border border-outline-variant bg-surface-container-low px-2.5 py-2"
      >
        <span class={cn(ui.mono, "flex-1")} data-feedback-private="">
          {doc.share.url}
        </span>
        <Button
          label={txt(locale, "shareCopy")}
          onClick={send(Message.ClickedCopyShare({ url: doc.share.url }))}
          small={true}
        />
        {canWriteShare && (
          <Button
            label={txt(locale, "shareRevoke")}
            onClick={send(Message.ClickedRevokeShare())}
            variant="danger"
            small={true}
            busy={busy}
          />
        )}
      </div>
      <span class={cn(ui.small, ui.muted, ui.num)}>
        {txt(locale, "shareStats", { views: doc.share.views })}
      </span>
      <h3>{txt(locale, "shareEventsTitle")}</h3>
      {renderShareEvents(send, shareViews, locale)}
    </div>
  );
};

const renderShareTab = (
  send: Send<Message>,
  locale: PageContext["locale"],
  doc: DocumentView,
  shareViews: (typeof DetailActivity.Type)["shareViews"],
  busy: boolean,
  canWriteShare: boolean,
) => (
  <Card>
    <CardTitle title={txt(locale, "shareTitle")} />
    {renderShareTabBody(send, locale, doc, shareViews, busy, canWriteShare)}
  </Card>
);

const renderShareEvents = (
  send: Send<Message>,
  shareViews: (typeof DetailActivity.Type)["shareViews"],
  locale: PageContext["locale"],
) => {
  if (shareViews === null) {
    return (
      <Banner
        text={txt(locale, "shareEventsFailed")}
        tone="error"
        action={
          <Button
            label={txt(locale, "dlgPreviewRetry")}
            onClick={send(Message.ClickedRetry())}
            small={true}
          />
        }
      />
    );
  }
  if (shareViews.length === 0) {
    return <p class={cn(ui.small, ui.muted)}>{txt(locale, "shareEventsEmpty")}</p>;
  }
  return (
    <ul class={auditListClass}>
      {Arr.map(shareViews, (ev) => (
        <li key={ev.id} class={auditItemClass}>
          <div class={ui.spread}>
            <span>{`${textOf(translator(locale), I18n.enumText({ name: "shareEvent", value: ev.kind }))} · ${textOf(translator(locale), I18n.enumText({ name: "device", value: ev.device }))}`}</span>
            <span class={cn(ui.small, ui.muted, ui.num)}>{fmtDateTime(locale, ev.at)}</span>
          </div>
        </li>
      ))}
    </ul>
  );
};

const renderHistoryTab = (
  locale: PageContext["locale"],
  history: (typeof DetailActivity.Type)["history"],
) => (
  <Card>
    <CardTitle title={txt(locale, "tabHistory")} />
    {history.length === 0 ? (
      <EmptyState title={txt(locale, "historyEmpty")} />
    ) : (
      <ul class={auditListClass}>
        {Arr.map(history, (entry) => (
          <li key={entry.id} class={auditItemClass}>
            <div class={historyRowClass} data-slot="history-entry">
              <span class="font-medium sm:w-56 sm:shrink-0">
                {historyActionLabel(locale, entry.action)}
              </span>
              <span class={cn(ui.small, ui.muted, "min-w-0 flex-1 break-words")}>
                {historyDetails(locale, entry)}
              </span>
              <span class={cn(ui.small, ui.muted, ui.num, "sm:shrink-0")}>
                {fmtDateTime(locale, entry.at)}
              </span>
            </div>
            {entry.reason !== null && <span class={cn(ui.small, ui.muted)}>{entry.reason}</span>}
          </li>
        ))}
      </ul>
    )}
  </Card>
);

const lineTotalColumnHeader = (
  locale: PageContext["locale"],
  doc: DocumentView,
  issuer: ReturnType<typeof readIssuerSnapshot>,
  lines: ReturnType<typeof readLines>,
): string => {
  const showVat =
    issuer?.regime === "vat_payer" || Arr.some(lines, (l) => l.treatment !== "outside_scope");
  if (!showVat) return txt(locale, "colTotal");
  const inclVat = doc.pricesIncludeVat ?? doc.kind === "payment_tax_document";
  return txt(locale, inclVat ? "colTotalInclVat" : "colTotalExclVat");
};

const renderPreviewTab = (
  locale: PageContext["locale"],
  doc: DocumentView,
  ws: NonNullable<PageContext["workspace"]>,
) => {
  const slug = ws.slug;
  const t = translator(locale);
  const issuer = readIssuerSnapshot(doc.issuer);
  const contact = readContactSnapshot(doc.contact);
  const lines = readLines(doc.lines);
  return (
    <div class="grid grid-cols-1 items-start gap-4 @split:grid-cols-[minmax(0,1.6fr)_minmax(280px,0.85fr)]">
      <section class="flex flex-col gap-4 rounded-panel border border-outline-variant bg-surface-container-lowest p-5">
        <div class={ui.row}>
          {[kindBadge(locale, doc.kind), <Mono value={doc.number ?? txt(locale, "draftTitle")} />]}
        </div>
        {renderDocumentParties(locale, ws.name, issuer, contact)}
        {renderDocumentDates(locale, doc, issuer)}
        <Table<ReturnType<typeof readLines>[number]>
          caption={txt(locale, "linesCaption")}
          rows={lines}
          rowKey={(l) => l.id}
          columns={[
            { header: txt(locale, "colDesc"), cell: (l) => l.description },
            ...(Arr.some(lines, (l) => l.quantity !== null || (l.unit !== null && l.unit !== ""))
              ? [
                  {
                    header: txt(locale, "colQty"),
                    align: "end" as const,
                    numeric: true,
                    cell: (l: ReturnType<typeof readLines>[number]) => {
                      const unit = l.unit !== null && l.unit !== "" ? l.unit : "";
                      if (l.quantity === null) return unit;
                      return unit !== ""
                        ? `${fmtNum(locale, l.quantity)} ${unit}`
                        : fmtNum(locale, l.quantity);
                    },
                  },
                  {
                    header: txt(locale, "colPrice"),
                    align: "end" as const,
                    numeric: true,
                    cell: (l: ReturnType<typeof readLines>[number]) =>
                      l.quantity === null && (l.unit === null || l.unit === "")
                        ? ""
                        : fmtNum(locale, l.unitPrice, 2),
                  },
                ]
              : []),
            {
              header: txt(locale, "colVat"),
              align: "end",
              numeric: true,
              cell: (l) => fmtVatRate(locale, l.ratePercent),
            },
            {
              header: lineTotalColumnHeader(locale, doc, issuer, lines),
              align: "end",
              numeric: true,
              cell: (l) => fmtNum(locale, l.amount, 2),
            },
          ]}
        />
        <div class={ui.stack}>
          <div class={vatTotalRowClass}>
            <span class={ui.muted}>{txt(locale, "netTotal")}</span>
            <Amount value={fmtMoney(locale, doc.totals.net)} />
          </div>
          <div class={vatTotalRowClass}>
            <span class={ui.muted}>{txt(locale, "vatTotal")}</span>
            <Amount value={fmtMoney(locale, doc.totals.vat)} />
          </div>
          <div
            class={cn(
              vatTotalRowClass,
              "mt-1 border-t border-outline-variant pt-2.5 font-display text-lg font-[var(--kb-font-display-weight)]",
            )}
          >
            <span>{txt(locale, "grandTotal")}</span>
            <Amount value={fmtMoney(locale, doc.totals.gross)} />
          </div>
          {doc.totals.vatCzk !== null && (
            <div class={cn(vatTotalRowClass, ui.small, ui.muted)}>
              <span>{txt(locale, "vatCzkTotal")}</span>
              <Amount value={fmtMoney(locale, doc.totals.vatCzk)} />
            </div>
          )}
        </div>
        {doc.statutoryNotes.length > 0 && [
          <Separator />,
          <div class={ui.stack}>
            {[
              <span class={cn(ui.small, ui.muted)}>{txt(locale, "statutoryNotes")}</span>,
              ...Arr.map(doc.statutoryNotes, (n) => <p class={ui.small}>{n.text}</p>),
            ]}
          </div>,
        ]}
      </section>
      <div class={ui.stack}>
        {doc.related.length > 0 && (
          <Card>
            <CardTitle title={txt(locale, "relatedDocs")} />
            <div class="flex flex-col gap-2">
              {Arr.map(doc.related, (rel) => (
                <a
                  class="flex items-center justify-between gap-2 rounded-control border border-outline-variant bg-surface-container-low px-2.5 py-2 no-underline hover:border-outline"
                  href={href({ _tag: "Document", ws: slug, id: rel.id, tab: "preview" })}
                >
                  {[
                    <div class={ui.stack}>
                      <span class={cn(ui.small, ui.muted)}>
                        {textOf(
                          t,
                          I18n.enumText({ name: "documentRelation", value: rel.relation }),
                        )}
                      </span>
                      <Mono value={rel.number} />
                    </div>,
                    kindBadge(locale, rel.kind),
                  ]}
                </a>
              ))}
            </div>
          </Card>
        )}
        {renderDeliveries(locale, doc, t)}
      </div>
    </div>
  );
};

const deliveryStatusTone = (status: DocumentView["deliveries"][number]["status"]) => {
  if (status === "sent") return "paid" as const;
  if (status === "failed") return "error" as const;
  return "neutral" as const;
};

const renderDeliveries = (
  locale: PageContext["locale"],
  doc: DocumentView,
  t: ReturnType<typeof translator>,
) => (
  <Card>
    <CardTitle title={txt(locale, "deliveriesTitle")} />
    {doc.deliveries.length === 0 ? (
      <p class={cn(ui.small, ui.muted)}>{txt(locale, "noDeliveries")}</p>
    ) : (
      <ul class={auditListClass}>
        {Arr.map(doc.deliveries, (del) => (
          <li key={del.id} class={auditItemClass}>
            <div class={ui.spread}>
              <span class={ui.small}>{Arr.join(del.to, ", ")}</span>
              <Badge
                label={textOf(t, I18n.enumText({ name: "deliveryStatus", value: del.status }))}
                tone={deliveryStatusTone(del.status)}
              />
            </div>
            <span class={cn(ui.footnote, ui.num)}>{fmtDateTime(locale, del.at)}</span>
          </li>
        ))}
      </ul>
    )}
  </Card>
);

const renderDocumentParties = (
  locale: PageContext["locale"],
  workspaceName: string,
  issuer: ReturnType<typeof readIssuerSnapshot>,
  contact: ReturnType<typeof readContactSnapshot>,
) => (
  <div class="grid grid-cols-1 gap-4 border-y border-outline-variant py-3 @form:grid-cols-2">
    <div class="flex flex-col gap-1">
      <span class="text-xs uppercase tracking-[0.04em] text-on-surface-variant">
        {txt(locale, "issuerLabel")}
      </span>
      <strong>{issuer?.name ?? workspaceName}</strong>
      {issuer !== undefined && (
        <>
          <span class={ui.small}>{formatAddress(issuer.address)}</span>
          {issuer.ico !== null && <span class={cn(ui.small, ui.mono)}>{`IČO ${issuer.ico}`}</span>}
          {issuer.dic !== null && <span class={cn(ui.small, ui.mono)}>{`DIČ ${issuer.dic}`}</span>}
        </>
      )}
    </div>
    <div class="flex flex-col gap-1">
      <span class="text-xs uppercase tracking-[0.04em] text-on-surface-variant">
        {txt(locale, "customerLabel")}
      </span>
      <strong>{contact?.name ?? "—"}</strong>
      {contact !== undefined && (
        <>
          <span class={ui.small}>{formatAddress(contact.address)}</span>
          {contact.ico !== null && (
            <span class={cn(ui.small, ui.mono)}>{`IČO ${contact.ico}`}</span>
          )}
          {contact.dic !== null && (
            <span class={cn(ui.small, ui.mono)}>{`DIČ ${contact.dic}`}</span>
          )}
        </>
      )}
    </div>
  </div>
);

const renderDocumentDates = (
  locale: PageContext["locale"],
  doc: DocumentView,
  issuer: ReturnType<typeof readIssuerSnapshot>,
) => (
  <Dl
    rows={[
      [txt(locale, "issuedOn"), <span class={ui.num}>{fmtDate(locale, doc.dates.issuedOn)}</span>],
      ...(doc.dates.taxableSupplyOn !== null
        ? [
            [
              txt(locale, "taxableSupplyOn"),
              <span class={ui.num}>{fmtDate(locale, doc.dates.taxableSupplyOn)}</span>,
            ] as const,
          ]
        : []),
      [txt(locale, "dueOn"), <span class={ui.num}>{fmtDate(locale, doc.dates.dueOn)}</span>],
      [
        txt(locale, "paymentMethod"),
        textOf(
          translator(locale),
          I18n.enumText({ name: "paymentMethod", value: doc.paymentMethod }),
        ),
      ],
      ...(issuer?.bankAccount !== null && issuer?.bankAccount !== undefined
        ? [
            [
              txt(locale, "bankAccount"),
              <Mono
                value={
                  Format.formatBankAccount({
                    ...issuer.bankAccount,
                    currency: doc.totals.gross.currency,
                  }) ?? "—"
                }
              />,
            ] as const,
          ]
        : []),
    ]}
  />
);

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => ReturnType<typeof viewImpl>;
  (model: Model, ctx: PageContext, send: Send<Message>): ReturnType<typeof viewImpl>;
} = Fn.dual(3, viewImpl);

const editedFieldTag = /^(Changed|Toggled)/;
