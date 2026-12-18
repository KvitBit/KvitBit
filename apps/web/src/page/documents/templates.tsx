/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Subscription, UiSchema } from "@effect/ui";
/**
 * Screen 12 — Invoice Templates & Recurring Schedules: lists, Template editor, Recurring Schedule
 * editor with cadence/issueAs/autoSend, pause/resume, Run history & failed-run attention.
 */
import {
  ContactId,
  CurrencyCode,
  DocumentId,
  DocumentView,
  ISO_CURRENCY_OPTIONS,
  isIsoCurrencyCode,
  type LineInput,
  PaymentMethod,
  RecurringRunView,
  type TaxRegime,
  TemplateId,
  TemplateInput,
  type VatTreatment,
  type WorkspaceId,
} from "@kvitbit/domain";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n } from "@kvitbit/ui-port";
import { CachedCollection, LocalStore, snapshotTime } from "@kvitbit/ui-port/local";
import { Autosave, type AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import type * as Types from "effect/Types";
import { Failure, lookupStrict, queuedWrite, request, type WriteHandlers } from "../../app/api";
import {
  AutosaveModel,
  AutosaveOutcome,
  autosaveCommands,
  autosaveFailure,
  autosaveGate,
  autosaveHandlers,
} from "../../app/autosave";
import { AutosaveStatus } from "../../app/autosave-view";
import { CachedReadNotice } from "../../app/cached-read-notice";
import { type PageCommand, apiCommand as storeCommand } from "../../app/commands";
import { type Copy, copy, textOf, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import { localCacheChanges } from "../../app/local-cache-subscription";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import {
  PendingEdit,
  pendingCreates,
  pendingEdits,
  pendingFor,
  pendingLabels,
} from "../../app/pending";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardActions,
  CardTitle,
  Checkbox,
  Dialog,
  EmptyState,
  LinkButton,
  Mono,
  Page,
  PageHeader,
  PendingBadge,
  SelectField,
  Separator,
  type SkeletonHeader,
  SkeletonTable,
  Table,
  Tabs,
  TextArea,
  TextField,
} from "../../ui/kit";
import { SkeletonTemplateCards } from "../../ui/skeletons";
import { cn, ui } from "../../ui/styles";
import {
  apiCommand,
  ContactOptionData,
  canRole,
  decimalToInput,
  fmtDate,
  fmtDateTime,
  getStrict,
  idempotencyHeaders,
  ifMatch,
  isIsoDateString,
  kindBadge,
  listStrict,
  mintRequestKeyCommand,
  parseDecimalText,
  preserveRequestKey,
  readContactSnapshot,
  readContacts,
  readLines,
  readTemplate,
  readTemplates,
  type ScheduleViewData,
  sharedCopy,
  TemplateViewData,
  todayPrague,
} from "./shared";

export const Route = Schema.Union([
  RouteCases.Templates,
  RouteCases.TemplateNew,
  RouteCases.Template,
]);
export type Route = typeof Route.Type;

const CopyTable: Copy<
  | "listTitle"
  | "listSubtitle"
  | "newTemplate"
  | "backToList"
  | "emptyTitle"
  | "emptyBody"
  | "attentionBanner"
  | "useDraft"
  | "openTemplate"
  | "scheduleActive"
  | "schedulePaused"
  | "scheduleEnded"
  | "scheduleNone"
  | "nextRun"
  | "tabTemplate"
  | "tabSchedule"
  | "tabRuns"
  | "tabsLabel"
  | "nameLabel"
  | "kindLabel"
  | "contactLabel"
  | "contactPlaceholder"
  | "currencyLabel"
  | "dueDaysLabel"
  | "paymentMethodLabel"
  | "pricesIncludeVat"
  | "noteLabel"
  | "linesTitle"
  | "addLine"
  | "lineDesc"
  | "lineQty"
  | "lineUnit"
  | "linePrice"
  | "lineVat"
  | "removeLine"
  | "saveTemplate"
  | "archiveTemplate"
  | "archiveDialogTitle"
  | "archiveDialogBody"
  | "archiveConfirm"
  | "scheduleTitle"
  | "cadenceCount"
  | "cadenceUnit"
  | "startOn"
  | "endOn"
  | "issueAs"
  | "autoSend"
  | "saveSchedule"
  | "removeSchedule"
  | "resumeSchedule"
  | "pausedAlert"
  | "saveFirstForSchedule"
  | "runsTitle"
  | "runsEmpty"
  | "runsCaption"
  | "runsLoadMore"
  | "runEditTemplate"
  | "runColOccurrence"
  | "runColOutcome"
  | "runColFinished"
  | "runColDocument"
  | "runColDelivery"
  | "runColFailure"
  | "toastSaved"
  | "toastArchived"
  | "toastScheduleSaved"
  | "removalPending"
  | "toastScheduleRemoved"
  | "toastResumed"
  | "needNameAndContact"
> = {
  cs: {
    listTitle: "Šablony a pravidelná fakturace",
    listSubtitle: "Opakované šablony faktur, automatické rozvrhy a přehled běhů",
    newTemplate: "Nová šablona",
    backToList: "Zpět na šablony",
    emptyTitle: "Zatím nemáte žádné šablony",
    emptyBody: "Vytvořte šablonu pro opakovanou fakturaci stejným odběratelům.",
    attentionBanner: "{count} pravidelný rozvrh vyžaduje pozornost (pozastaveno po chybě).",
    useDraft: "Vytvořit doklad",
    openTemplate: "Upravit",
    scheduleActive: "Aktivní rozvrh",
    schedulePaused: "Pozastaveno",
    scheduleEnded: "Ukončeno",
    scheduleNone: "Bez rozvrhu",
    nextRun: "Další vystavení: {date}",
    tabTemplate: "Šablona",
    tabSchedule: "Pravidelný rozvrh",
    tabRuns: "Historie běhů",
    tabsLabel: "Sekce šablony",
    nameLabel: "Název šablony",
    kindLabel: "Druh dokladu",
    contactLabel: "Odběratel",
    contactPlaceholder: "— Vyberte kontakt —",
    currencyLabel: "Měna",
    dueDaysLabel: "Splatnost (dny)",
    paymentMethodLabel: "Způsob úhrady",
    pricesIncludeVat: "Ceny jsou včetně DPH",
    noteLabel: "Výchozí poznámka",
    linesTitle: "Položky šablony",
    addLine: "Přidat položku",
    lineDesc: "Popis",
    lineQty: "Množství",
    lineUnit: "Jedn.",
    linePrice: "Cena / ks",
    lineVat: "DPH",
    removeLine: "Odstranit",
    saveTemplate: "Uložit šablonu",
    archiveTemplate: "Archivovat",
    archiveDialogTitle: "Archivovat šablonu?",
    archiveDialogBody: "Archivovaná šablona přestane vystavovat doklady a zmizí ze seznamu.",
    archiveConfirm: "Archivovat šablonu",
    scheduleTitle: "Nastavení pravidelného rozvrhu",
    cadenceCount: "Každých",
    cadenceUnit: "Jednotka",
    startOn: "Datum začátku",
    endOn: "Datum konce (volitelné)",
    issueAs: "Vystavovat jako",
    autoSend: "Automaticky odesílat e-mailem po vystavení",
    saveSchedule: "Uložit rozvrh",
    removeSchedule: "Zrušit rozvrh",
    resumeSchedule: "Obnovit rozvrh",
    pausedAlert: "Rozvrh byl pozastaven kvůli chybě: {reason}",
    saveFirstForSchedule: "Nejprve uložte šablonu, poté lze nastavit pravidelný rozvrh.",
    runsTitle: "Historie běhů rozvrhu",
    runsEmpty: "Tento rozvrh zatím nemá žádné záznamy běhů.",
    runsCaption: "Historie běhů šablony",
    runsLoadMore: "Načíst další",
    runEditTemplate: "Upravit šablonu",
    runColOccurrence: "Datum výskytu",
    runColOutcome: "Výsledek",
    runColFinished: "Dokončeno",
    runColDocument: "Doklad",
    runColDelivery: "Odeslání",
    runColFailure: "Chyba",
    toastSaved: "Šablona uložena.",
    toastArchived: "Šablona archivována.",
    toastScheduleSaved: "Rozvrh uložen.",
    removalPending:
      "Zrušení rozvrhu čeká na synchronizaci. Do té doby může rozvrh dál vystavovat doklady.",
    toastScheduleRemoved: "Rozvrh odebrán.",
    toastResumed: "Rozvrh byl obnoven.",
    needNameAndContact: "Vyplňte název šablony, odběratele a alespoň jednu položku.",
  },
  en: {
    listTitle: "Templates & Recurring",
    listSubtitle: "Reusable invoice templates, recurring schedules, and run history",
    newTemplate: "New template",
    backToList: "Back to templates",
    emptyTitle: "No templates yet",
    emptyBody: "Create a template to speed up repeat invoicing for regular customers.",
    attentionBanner: "{count} recurring schedule needs attention (paused after a failure).",
    useDraft: "Create document",
    openTemplate: "Edit",
    scheduleActive: "Active schedule",
    schedulePaused: "Paused",
    scheduleEnded: "Ended",
    scheduleNone: "No schedule",
    nextRun: "Next issue: {date}",
    tabTemplate: "Template",
    tabSchedule: "Recurring schedule",
    tabRuns: "Run history",
    tabsLabel: "Template sections",
    nameLabel: "Template name",
    kindLabel: "Document kind",
    contactLabel: "Customer",
    contactPlaceholder: "— Select contact —",
    currencyLabel: "Currency",
    dueDaysLabel: "Due days",
    paymentMethodLabel: "Payment method",
    pricesIncludeVat: "Prices include VAT",
    noteLabel: "Default note",
    linesTitle: "Template line items",
    addLine: "Add line",
    lineDesc: "Description",
    lineQty: "Qty",
    lineUnit: "Unit",
    linePrice: "Unit price",
    lineVat: "VAT",
    removeLine: "Remove",
    saveTemplate: "Save template",
    archiveTemplate: "Archive",
    archiveDialogTitle: "Archive template?",
    archiveDialogBody: "An archived template stops issuing documents and is hidden from the list.",
    archiveConfirm: "Archive template",
    scheduleTitle: "Recurring schedule settings",
    cadenceCount: "Every",
    cadenceUnit: "Unit",
    startOn: "Start date",
    endOn: "End date (optional)",
    issueAs: "Issue as",
    autoSend: "Automatically email after issuing",
    saveSchedule: "Save schedule",
    removeSchedule: "Remove schedule",
    resumeSchedule: "Resume schedule",
    pausedAlert: "Schedule paused due to error: {reason}",
    saveFirstForSchedule: "Save the template first before configuring a recurring schedule.",
    runsTitle: "Schedule run history",
    runsEmpty: "No scheduled runs yet.",
    runsCaption: "Template run history",
    runsLoadMore: "Load more",
    runEditTemplate: "Edit template",
    runColOccurrence: "Occurrence",
    runColOutcome: "Outcome",
    runColFinished: "Finished",
    runColDocument: "Document",
    runColDelivery: "Delivery",
    runColFailure: "Error",
    toastSaved: "Template saved.",
    toastArchived: "Template archived.",
    toastScheduleSaved: "Schedule saved.",
    removalPending:
      "Schedule removal is waiting to sync. The schedule can still issue documents until then.",
    toastScheduleRemoved: "Schedule removed.",
    toastResumed: "Schedule resumed.",
    needNameAndContact: "Enter a template name, customer, and at least one line item.",
  },
  pl: {
    listTitle: "Szablony i faktury cykliczne",
    listSubtitle:
      "Szablony faktur wielokrotnego użytku, harmonogramy cykliczne i historia uruchomień",
    newTemplate: "Nowy szablon",
    backToList: "Wróć do szablonów",
    emptyTitle: "Nie masz jeszcze szablonów",
    emptyBody: "Utwórz szablon, aby szybciej wystawiać powtarzające się faktury stałym klientom.",
    attentionBanner: "Harmonogramy cykliczne wymagające uwagi (wstrzymane po błędzie): {count}.",
    useDraft: "Utwórz dokument",
    openTemplate: "Edytuj",
    scheduleActive: "Aktywny harmonogram",
    schedulePaused: "Wstrzymany",
    scheduleEnded: "Zakończony",
    scheduleNone: "Bez harmonogramu",
    nextRun: "Następne wystawienie: {date}",
    tabTemplate: "Szablon",
    tabSchedule: "Harmonogram cykliczny",
    tabRuns: "Historia uruchomień",
    tabsLabel: "Sekcje szablonu",
    nameLabel: "Nazwa szablonu",
    kindLabel: "Rodzaj dokumentu",
    contactLabel: "Nabywca",
    contactPlaceholder: "— Wybierz kontakt —",
    currencyLabel: "Waluta",
    dueDaysLabel: "Termin płatności (dni)",
    paymentMethodLabel: "Metoda płatności",
    pricesIncludeVat: "Ceny zawierają VAT",
    noteLabel: "Domyślna uwaga",
    linesTitle: "Pozycje szablonu",
    addLine: "Dodaj pozycję",
    lineDesc: "Opis",
    lineQty: "Ilość",
    lineUnit: "J.m.",
    linePrice: "Cena jedn.",
    lineVat: "VAT",
    removeLine: "Usuń",
    saveTemplate: "Zapisz szablon",
    archiveTemplate: "Archiwizuj",
    archiveDialogTitle: "Zarchiwizować szablon?",
    archiveDialogBody: "Zarchiwizowany szablon przestanie wystawiać dokumenty i zniknie z listy.",
    archiveConfirm: "Archiwizuj szablon",
    scheduleTitle: "Ustawienia harmonogramu cyklicznego",
    cadenceCount: "Powtarzaj co",
    cadenceUnit: "Jednostka",
    startOn: "Data rozpoczęcia",
    endOn: "Data zakończenia (opcjonalnie)",
    issueAs: "Wystaw jako",
    autoSend: "Automatycznie wysyłaj e-mailem po wystawieniu",
    saveSchedule: "Zapisz harmonogram",
    removeSchedule: "Usuń harmonogram",
    resumeSchedule: "Wznów harmonogram",
    pausedAlert: "Harmonogram wstrzymano z powodu błędu: {reason}",
    saveFirstForSchedule: "Najpierw zapisz szablon, a potem ustaw harmonogram cykliczny.",
    runsTitle: "Historia uruchomień harmonogramu",
    runsEmpty: "Harmonogram nie ma jeszcze uruchomień.",
    runsCaption: "Historia uruchomień szablonu",
    runsLoadMore: "Wczytaj więcej",
    runEditTemplate: "Edytuj szablon",
    runColOccurrence: "Zaplanowano na",
    runColOutcome: "Wynik",
    runColFinished: "Zakończono",
    runColDocument: "Dokument",
    runColDelivery: "Wysyłka",
    runColFailure: "Błąd",
    toastSaved: "Szablon zapisany.",
    toastArchived: "Szablon zarchiwizowany.",
    toastScheduleSaved: "Harmonogram zapisany.",
    removalPending:
      "Usunięcie harmonogramu czeka na synchronizację. Do tego czasu harmonogram może nadal wystawiać dokumenty.",
    toastScheduleRemoved: "Harmonogram usunięty.",
    toastResumed: "Harmonogram wznowiony.",
    needNameAndContact: "Podaj nazwę szablonu, nabywcę i co najmniej jedną pozycję.",
  },
  sk: {
    listTitle: "Šablóny a pravidelná fakturácia",
    listSubtitle: "Opakovane použiteľné šablóny faktúr, pravidelné plány a história spustení",
    newTemplate: "Nová šablóna",
    backToList: "Späť na šablóny",
    emptyTitle: "Zatiaľ žiadne šablóny",
    emptyBody: "Vytvorte šablónu a fakturujte pravidelným odberateľom rýchlejšie.",
    attentionBanner: "Pravidelné plány, ktoré vyžadujú pozornosť (pozastavené po chybe): {count}.",
    useDraft: "Vytvoriť doklad",
    openTemplate: "Upraviť",
    scheduleActive: "Aktívny plán",
    schedulePaused: "Pozastavený",
    scheduleEnded: "Ukončený",
    scheduleNone: "Bez plánu",
    nextRun: "Najbližšie vystavenie: {date}",
    tabTemplate: "Šablóna",
    tabSchedule: "Pravidelný plán",
    tabRuns: "História spustení",
    tabsLabel: "Sekcie šablóny",
    nameLabel: "Názov šablóny",
    kindLabel: "Druh dokladu",
    contactLabel: "Odberateľ",
    contactPlaceholder: "— Vyberte kontakt —",
    currencyLabel: "Mena",
    dueDaysLabel: "Splatnosť (dni)",
    paymentMethodLabel: "Spôsob úhrady",
    pricesIncludeVat: "Ceny sú vrátane DPH",
    noteLabel: "Predvolená poznámka",
    linesTitle: "Položky šablóny",
    addLine: "Pridať položku",
    lineDesc: "Popis",
    lineQty: "Množstvo",
    lineUnit: "MJ",
    linePrice: "Cena za MJ",
    lineVat: "DPH",
    removeLine: "Odobrať",
    saveTemplate: "Uložiť šablónu",
    archiveTemplate: "Archivovať",
    archiveDialogTitle: "Archivovať šablónu?",
    archiveDialogBody: "Archivovaná šablóna prestane vystavovať doklady a zmizne zo zoznamu.",
    archiveConfirm: "Archivovať šablónu",
    scheduleTitle: "Nastavenie pravidelného plánu",
    cadenceCount: "Každých",
    cadenceUnit: "Jednotka",
    startOn: "Dátum začiatku",
    endOn: "Dátum ukončenia (nepovinné)",
    issueAs: "Vystaviť ako",
    autoSend: "Po vystavení automaticky odoslať e-mailom",
    saveSchedule: "Uložiť plán",
    removeSchedule: "Zrušiť plán",
    resumeSchedule: "Obnoviť plán",
    pausedAlert: "Plán bol pozastavený pre chybu: {reason}",
    saveFirstForSchedule: "Najprv uložte šablónu, potom môžete nastaviť pravidelný plán.",
    runsTitle: "História spustení plánu",
    runsEmpty: "Zatiaľ žiadne spustenia.",
    runsCaption: "História spustení šablóny",
    runsLoadMore: "Načítať ďalšie",
    runEditTemplate: "Upraviť šablónu",
    runColOccurrence: "Termín",
    runColOutcome: "Výsledok",
    runColFinished: "Dokončené",
    runColDocument: "Doklad",
    runColDelivery: "Odoslanie",
    runColFailure: "Chyba",
    toastSaved: "Šablóna uložená.",
    toastArchived: "Šablóna archivovaná.",
    toastScheduleSaved: "Plán uložený.",
    removalPending:
      "Zrušenie plánu čaká na synchronizáciu. Dovtedy môže plán naďalej vystavovať doklady.",
    toastScheduleRemoved: "Plán zrušený.",
    toastResumed: "Plán bol obnovený.",
    needNameAndContact: "Vyplňte názov šablóny, odberateľa a aspoň jednu položku.",
  },
  uk: {
    listTitle: "Шаблони й регулярні рахунки",
    listSubtitle:
      "Шаблони рахунків для повторного використання, розклади повторення та історія запусків",
    newTemplate: "Новий шаблон",
    backToList: "Назад до шаблонів",
    emptyTitle: "Шаблонів ще немає",
    emptyBody: "Створіть шаблон, щоб швидше виставляти повторювані рахунки постійним клієнтам.",
    attentionBanner:
      "Розклади повторення, що потребують уваги (призупинені після помилки): {count}.",
    useDraft: "Створити документ",
    openTemplate: "Редагувати",
    scheduleActive: "Активний розклад",
    schedulePaused: "Призупинено",
    scheduleEnded: "Завершено",
    scheduleNone: "Без розкладу",
    nextRun: "Наступне виставлення: {date}",
    tabTemplate: "Шаблон",
    tabSchedule: "Розклад повторення",
    tabRuns: "Історія запусків",
    tabsLabel: "Розділи шаблону",
    nameLabel: "Назва шаблону",
    kindLabel: "Тип документа",
    contactLabel: "Клієнт",
    contactPlaceholder: "— Виберіть контакт —",
    currencyLabel: "Валюта",
    dueDaysLabel: "Термін оплати (днів)",
    paymentMethodLabel: "Спосіб оплати",
    pricesIncludeVat: "Ціни з ПДВ",
    noteLabel: "Типова примітка",
    linesTitle: "Позиції шаблону",
    addLine: "Додати позицію",
    lineDesc: "Опис",
    lineQty: "К-сть",
    lineUnit: "Од.",
    linePrice: "Ціна за од.",
    lineVat: "ПДВ",
    removeLine: "Прибрати",
    saveTemplate: "Зберегти шаблон",
    archiveTemplate: "Архівувати",
    archiveDialogTitle: "Архівувати шаблон?",
    archiveDialogBody: "Архівований шаблон перестане виставляти документи й зникне зі списку.",
    archiveConfirm: "Архівувати шаблон",
    scheduleTitle: "Налаштування розкладу повторення",
    cadenceCount: "Кожні",
    cadenceUnit: "Одиниця",
    startOn: "Дата початку",
    endOn: "Дата завершення (необов’язково)",
    issueAs: "Виставляти як",
    autoSend: "Автоматично надсилати листом після виставлення",
    saveSchedule: "Зберегти розклад",
    removeSchedule: "Видалити розклад",
    resumeSchedule: "Відновити розклад",
    pausedAlert: "Розклад призупинено через помилку: {reason}",
    saveFirstForSchedule: "Спершу збережіть шаблон, а потім налаштуйте розклад повторення.",
    runsTitle: "Історія запусків розкладу",
    runsEmpty: "Запусків ще не було.",
    runsCaption: "Історія запусків шаблону",
    runsLoadMore: "Завантажити ще",
    runEditTemplate: "Редагувати шаблон",
    runColOccurrence: "Запланована дата",
    runColOutcome: "Результат",
    runColFinished: "Завершено",
    runColDocument: "Документ",
    runColDelivery: "Надсилання",
    runColFailure: "Помилка",
    toastSaved: "Шаблон збережено.",
    toastArchived: "Шаблон архівовано.",
    toastScheduleSaved: "Розклад збережено.",
    removalPending:
      "Видалення розкладу очікує на синхронізацію. До того часу за розкладом і далі можуть випускатися документи.",
    toastScheduleRemoved: "Розклад видалено.",
    toastResumed: "Розклад відновлено.",
    needNameAndContact: "Вкажіть назву шаблону, клієнта й щонайменше одну позицію.",
  },
  vi: {
    listTitle: "Mẫu và hóa đơn định kỳ",
    listSubtitle: "Mẫu hóa đơn dùng lại, lịch định kỳ và lịch sử các lần chạy",
    newTemplate: "Mẫu mới",
    backToList: "Quay lại danh sách mẫu",
    emptyTitle: "Chưa có mẫu nào",
    emptyBody: "Tạo mẫu để lập hóa đơn lặp lại cho khách hàng thường xuyên nhanh hơn.",
    attentionBanner: "{count} lịch định kỳ cần xử lý (đã tạm dừng sau một lần thất bại).",
    useDraft: "Tạo chứng từ",
    openTemplate: "Sửa",
    scheduleActive: "Lịch đang hoạt động",
    schedulePaused: "Đã tạm dừng",
    scheduleEnded: "Đã kết thúc",
    scheduleNone: "Không có lịch",
    nextRun: "Lần phát hành tới: {date}",
    tabTemplate: "Mẫu",
    tabSchedule: "Lịch định kỳ",
    tabRuns: "Lịch sử các lần chạy",
    tabsLabel: "Các phần của mẫu",
    nameLabel: "Tên mẫu",
    kindLabel: "Loại chứng từ",
    contactLabel: "Khách hàng",
    contactPlaceholder: "— Chọn liên hệ —",
    currencyLabel: "Tiền tệ",
    dueDaysLabel: "Hạn thanh toán (ngày)",
    paymentMethodLabel: "Phương thức thanh toán",
    pricesIncludeVat: "Giá đã bao gồm thuế GTGT",
    noteLabel: "Ghi chú mặc định",
    linesTitle: "Các mục của mẫu",
    addLine: "Thêm mục",
    lineDesc: "Mô tả",
    lineQty: "SL",
    lineUnit: "Đơn vị",
    linePrice: "Đơn giá",
    lineVat: "Thuế GTGT",
    removeLine: "Xóa",
    saveTemplate: "Lưu mẫu",
    archiveTemplate: "Lưu trữ",
    archiveDialogTitle: "Lưu trữ mẫu?",
    archiveDialogBody: "Mẫu đã lưu trữ sẽ ngừng phát hành chứng từ và bị ẩn khỏi danh sách.",
    archiveConfirm: "Lưu trữ mẫu",
    scheduleTitle: "Cài đặt lịch định kỳ",
    cadenceCount: "Mỗi",
    cadenceUnit: "Đơn vị",
    startOn: "Ngày bắt đầu",
    endOn: "Ngày kết thúc (không bắt buộc)",
    issueAs: "Phát hành dưới dạng",
    autoSend: "Tự động gửi email sau khi phát hành",
    saveSchedule: "Lưu lịch",
    removeSchedule: "Xóa lịch",
    resumeSchedule: "Tiếp tục lịch",
    pausedAlert: "Lịch đã tạm dừng do lỗi: {reason}",
    saveFirstForSchedule: "Hãy lưu mẫu trước khi thiết lập lịch định kỳ.",
    runsTitle: "Lịch sử các lần chạy theo lịch",
    runsEmpty: "Chưa có lần chạy theo lịch nào.",
    runsCaption: "Lịch sử các lần chạy của mẫu",
    runsLoadMore: "Tải thêm",
    runEditTemplate: "Chỉnh sửa mẫu",
    runColOccurrence: "Ngày dự kiến",
    runColOutcome: "Kết quả",
    runColFinished: "Hoàn tất",
    runColDocument: "Chứng từ",
    runColDelivery: "Gửi",
    runColFailure: "Lỗi",
    toastSaved: "Đã lưu mẫu.",
    toastArchived: "Đã lưu trữ mẫu.",
    toastScheduleSaved: "Đã lưu lịch.",
    removalPending:
      "Thao tác xóa lịch đang chờ đồng bộ. Lịch vẫn có thể phát hành chứng từ cho đến khi đồng bộ xong.",
    toastScheduleRemoved: "Đã xóa lịch.",
    toastResumed: "Đã tiếp tục lịch.",
    needNameAndContact: "Nhập tên mẫu, khách hàng và ít nhất một mục.",
  },
};

const txt = copy(CopyTable);

const TemplateLineForm = Schema.Struct({
  key: Schema.String,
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
type TemplateLineForm = typeof TemplateLineForm.Type;

const RunsPage = Schema.Struct({
  items: Schema.Array(RecurringRunView),
  nextCursor: Schema.NullOr(Schema.String),
  confirmedAt: Schema.NullOr(Schema.Int),
});
type RunsPage = typeof RunsPage.Type;

const TemplatesData = Schema.Struct({
  templates: Schema.Array(TemplateViewData),
  contacts: Schema.Array(ContactOptionData),
  activeTemplate: Schema.NullOr(TemplateViewData),
  sourceDoc: Schema.NullOr(DocumentView),
});

export const Model = Schema.Struct({
  route: Route,
  pending: Schema.Array(PendingEdit),
  data: Remote.remoteSchema(TemplatesData),
  runs: Remote.remoteSchema(RunsPage),
  runsLoadingMore: Schema.Boolean,
  // Template form
  name: Schema.String,
  kind: Schema.Literals(["invoice", "proforma"]),
  contactId: Schema.String,
  currency: Schema.String,
  dueDays: Schema.String,
  paymentMethod: Schema.Literals(["bank_transfer", "cash", "card", "other"]),
  pricesIncludeVat: Schema.Boolean,
  note: Schema.String,
  lines: Schema.Array(TemplateLineForm),
  nextLineKey: Schema.Int,
  // Schedule form
  cadenceCount: Schema.String,
  cadenceUnit: Schema.Literals(["weeks", "months", "years"]),
  startOn: Schema.String,
  endOn: Schema.String,
  issueAs: Schema.Literals(["invoice", "proforma"]),
  autoSend: Schema.Boolean,
  // UI state
  archiveDialogOpen: Schema.Boolean,
  busy: Schema.Boolean,
  manualTemplate: Schema.Int,
  manualSchedule: Schema.Int,
  cacheRefresh: Schema.Boolean,
  refreshQueued: Schema.Boolean,
  queuedTemplate: Schema.NullOr(Schema.Struct({ input: TemplateInput, revision: Schema.Int })),
  templateAutosave: AutosaveModel,
  scheduleAutosave: AutosaveModel,
  pendingDestination: Schema.NullOr(Schema.String),
  pendingUse: Schema.NullOr(
    Schema.Struct({ templateId: TemplateId, key: Schema.NullOr(Schema.String) }),
  ),
  formError: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  Loaded: { seq: Remote.Seq, data: TemplatesData },
  Failed: { seq: Remote.Seq, failure: Failure },
  ClickedRetry: {},
  RunsLoaded: { seq: Remote.Seq, page: RunsPage, append: Schema.Boolean },
  CacheChanged: {},
  RunsFailed: { seq: Remote.Seq, failure: Failure },
  ClickedRetryRuns: {},
  ClickedLoadMoreRuns: {},
  ChangedName: { value: Schema.String },
  ChangedKind: { value: Schema.String },
  ChangedContact: { value: Schema.String },
  ChangedCurrency: { value: Schema.String },
  ChangedDueDays: { value: Schema.String },
  ChangedPaymentMethod: { value: Schema.String },
  ToggledPricesIncludeVat: { checked: Schema.Boolean },
  ChangedNote: { value: Schema.String },
  AddedLine: {},
  UpdatedLine: {
    key: Schema.String,
    field: Schema.Literals(["description", "quantity", "unit", "unitPrice", "vat"]),
    value: Schema.String,
  },
  RemovedLine: { key: Schema.String },
  SubmittedTemplate: {},
  TemplateAutosaveDue: { seq: Schema.Int },
  BlurredTemplateForm: {},
  TemplateAutosaveConfirmed: { seq: Schema.Int, template: TemplateViewData },
  TemplateAutosaveSettled: {
    seq: Schema.Int,
    outcome: AutosaveOutcome,
    queuedInput: Schema.optional(TemplateInput),
    baseline: Schema.optional(TemplateViewData),
  },
  ClickedRetryTemplateAutosave: {},
  ClickedReloadTemplateAutosave: {},
  OpenedArchiveDialog: {},
  ClosedArchiveDialog: {},
  ConfirmedArchive: {},
  ChangedCadenceCount: { value: Schema.String },
  ChangedCadenceUnit: { value: Schema.String },
  ChangedStartOn: { value: Schema.String },
  ChangedEndOn: { value: Schema.String },
  ChangedIssueAs: { value: Schema.String },
  ToggledAutoSend: { checked: Schema.Boolean },
  SubmittedSchedule: {},
  ScheduleAutosaveDue: { seq: Schema.Int },
  BlurredScheduleForm: {},
  ScheduleAutosaveConfirmed: { seq: Schema.Int, template: TemplateViewData },
  ScheduleAutosaveSettled: { seq: Schema.Int, outcome: AutosaveOutcome },
  ClickedRetryScheduleAutosave: {},
  ClickedReloadScheduleAutosave: {},
  ClickedRemoveSchedule: {},
  ClickedResumeSchedule: { templateId: Schema.String },
  ClickedUseTemplate: { templateId: TemplateId },
  GotTemplateUseKey: { key: Schema.String },
  UsedTemplate: { id: DocumentId },
  FailedTemplateUse: { failure: Failure },
  ReadTemplateOutbox: { pending: Schema.Array(PendingEdit) },
  MutationQueued: { edit: PendingEdit },
  MutationSucceeded: {
    toast: Schema.String,
    navigateTo: Schema.optionalKey(Schema.String),
    reload: Schema.Boolean,
    confirmed: Schema.optional(TemplateViewData),
    savedTemplate: Schema.optionalKey(Schema.Int),
    savedSchedule: Schema.optionalKey(Schema.Int),
  },
  MutationFailed: { failure: Failure },
});
export type Message = typeof Message.Type;

const defaultVatForRegime = (regime: TaxRegime | undefined): TemplateLineForm["vat"] =>
  regime === undefined || regime === "vat_payer" ? "standard" : "outside_scope";

const emptyLine = (n: number, regime: TaxRegime | undefined): TemplateLineForm => ({
  key: `tl${n}`,
  description: "",
  quantity: "1",
  unit: "ks",
  unitPrice: "0",
  vat: defaultVatForRegime(regime),
});

const sourceDocumentId = (route: Route) =>
  route._tag === "TemplateNew" ? Option.fromNullishOr(route.from) : Option.none();

// Recurring creation lands on the schedule tab once the new template exists.
const tabAfterCreate = (route: Route) =>
  (route._tag === "TemplateNew" || route._tag === "Template") && route.tab === "schedule"
    ? "schedule"
    : "template";

const loadCommand = (
  workspaceId: WorkspaceId,
  route: Route,
  seq: Remote.Seq,
  policy: "networkFirst" | "serverOnly" = "networkFirst",
): PageCommand<Message> =>
  storeCommand(
    Message,
    "LoadTemplates",
    Effect.all(
      {
        templates: lookupStrict({ kind: "templates", workspaceId, policy }),
        contacts: listStrict({ collection: "contacts", workspaceId, query: { limit: 100 } }),
        sourceDoc: Fn.pipe(
          sourceDocumentId(route),
          Option.match({
            onNone: () => Effect.succeed(null),
            onSome: (id) =>
              getStrict({ collection: "documents", workspaceId, id }).pipe(
                Effect.map((read) => read.value),
                Effect.orElseSucceed(() => null),
              ),
          }),
        ),
      },
      { concurrency: 1 },
    ).pipe(
      Effect.match({
        onSuccess: ({ templates: rawTemplates, contacts, sourceDoc }): Message => {
          const templates = readTemplates(rawTemplates);
          return Message.Loaded({
            seq,
            data: {
              templates,
              contacts: readContacts(contacts.value.items),
              activeTemplate:
                route._tag === "Template"
                  ? (Arr.findFirst(templates, (template) => template.id === route.id).pipe(
                      Option.getOrNull,
                    ) ?? null)
                  : null,
              sourceDoc,
            },
          });
        },
        onFailure: (failure): Message => Message.Failed({ seq, failure }),
      }),
    ),
  );

const RUNS_PAGE_SIZE = 25;

const runsTemplateId = (route: Route) =>
  route._tag === "Template" ? Option.some(route.id) : Option.none();

const loadRunsCommand = (
  workspaceId: WorkspaceId,
  templateId: TemplateId,
  seq: Remote.Seq,
  cursor: string | null,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "LoadTemplateRuns",
    (c) =>
      c.templates.runs({
        params: { workspaceId, templateId },
        query: cursor === null ? { limit: RUNS_PAGE_SIZE } : { cursor, limit: RUNS_PAGE_SIZE },
      }),
    (page): Message =>
      Message.RunsLoaded({
        seq,
        page: {
          items: page.items,
          nextCursor: page.nextCursor,
          confirmedAt: snapshotTime(page) ?? null,
        },
        append: cursor !== null,
      }),
    (failure): Message => Message.RunsFailed({ seq, failure }),
  );

const scheduleCadence = (
  every: ScheduleViewData["every"],
): { readonly count: string; readonly unit: "weeks" | "months" | "years" } => {
  if ("weeks" in every) return { count: String(every.weeks), unit: "weeks" };
  if ("years" in every) return { count: String(every.years), unit: "years" };
  return { count: String(every.months), unit: "months" };
};

const hydrateTemplateForm = (
  model: Model,
  tpl: TemplateViewData,
  regime: TaxRegime | undefined,
): Model => {
  const lines: Array<TemplateLineForm> = Arr.map(tpl.input.lines, (l, idx) => ({
    key: `tl-${idx + 1}`,
    description: l.description ?? "",
    quantity: l.quantity !== undefined && l.quantity !== null ? decimalToInput(l.quantity) : "",
    unit: l.unit ?? "",
    unitPrice: l.unitPrice !== undefined ? decimalToInput(l.unitPrice) : "0",
    vat: l.vat ?? defaultVatForRegime(regime),
  }));
  const cad = tpl.schedule !== null ? scheduleCadence(tpl.schedule.every) : null;
  return {
    ...model,
    name: tpl.name,
    kind: tpl.input.kind,
    contactId: tpl.input.contact,
    currency: tpl.input.currency ?? "CZK",
    dueDays: tpl.input.due !== undefined ? String(tpl.input.due.inDays) : "14",
    paymentMethod: tpl.input.paymentMethod ?? "bank_transfer",
    pricesIncludeVat: tpl.input.pricesIncludeVat ?? false,
    note: tpl.input.note ?? "",
    lines: lines.length > 0 ? lines : [emptyLine(1, regime)],
    nextLineKey: lines.length + 1,
    cadenceCount: cad?.count ?? "1",
    cadenceUnit: cad?.unit ?? "months",
    startOn: tpl.schedule?.startOn ?? model.startOn,
    endOn: tpl.schedule?.endOn ?? "",
    issueAs: tpl.schedule?.issueAs ?? tpl.input.kind,
    autoSend: tpl.schedule?.autoSend ?? false,
    manualTemplate: 0,
    manualSchedule: 0,
    cacheRefresh: false,
    queuedTemplate: null,
    templateAutosave: Autosave.init(),
    scheduleAutosave: Autosave.init(),
  };
};

// Prefill a new template from an existing invoice or proforma (detail page "Create" menu).
const hydrateFromDocument = (model: Model, doc: DocumentView): Model => {
  const contact = readContactSnapshot(doc.contact);
  const lines: Array<TemplateLineForm> = Arr.map(readLines(doc.lines), (l, idx) => ({
    key: `tl-${idx + 1}`,
    description: l.description,
    quantity: l.quantity !== null ? decimalToInput(l.quantity) : "",
    unit: l.unit ?? "",
    unitPrice: decimalToInput(l.unitPrice),
    vat: l.treatment,
  }));
  const kind = doc.kind === "proforma" ? "proforma" : "invoice";
  const dueDays = Math.round(
    (Date.parse(doc.dates.dueOn) - Date.parse(doc.dates.issuedOn)) / 86_400_000,
  );
  return {
    ...model,
    name: doc.number ?? "",
    kind,
    issueAs: kind,
    contactId: contact?.contactId ?? "",
    currency: doc.totals.gross.currency,
    dueDays: Number.isFinite(dueDays) && dueDays >= 0 ? String(dueDays) : model.dueDays,
    paymentMethod: doc.paymentMethod,
    pricesIncludeVat: doc.pricesIncludeVat ?? false,
    lines: lines.length > 0 ? lines : model.lines,
    nextLineKey: lines.length + 1,
  };
};

const initImpl = (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const today = todayPrague();
  const base: Model = {
    route,
    pending: [],
    data: Remote.idle,
    runs: Remote.idle,
    runsLoadingMore: false,
    name: "",
    kind: "invoice",
    contactId: "",
    currency: "CZK",
    dueDays: "14",
    paymentMethod: "bank_transfer",
    pricesIncludeVat: false,
    note: "",
    lines: [emptyLine(1, ctx.workspace?.taxRegime)],
    nextLineKey: 2,
    cadenceCount: "1",
    cadenceUnit: "months",
    startOn: today,
    endOn: "",
    issueAs: "invoice",
    autoSend: false,
    archiveDialogOpen: false,
    busy: false,
    manualTemplate: 0,
    manualSchedule: 0,
    cacheRefresh: false,
    refreshQueued: false,
    queuedTemplate: null,
    templateAutosave: Autosave.init(),
    scheduleAutosave: Autosave.init(),
    pendingDestination: null,
    pendingUse: null,
    formError: null,
  };
  if (ctx.workspace === null) return { model: base };
  const data = Remote.load(Remote.idle);
  const withRuns = reloadRuns({ ...base, data }, ctx.workspace);
  return {
    model: withRuns.model,
    commands: [loadCommand(ctx.workspace.id, route, Remote.seqOf(data)), ...withRuns.commands],
  };
};

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const buildTemplateInput = (model: Model): TemplateInput | null => {
  if (Str.trim(model.name) === "" || model.contactId === "") return null;
  const lines: Array<LineInput> = [];
  for (const l of model.lines) {
    if (Str.trim(l.description) === "") continue;
    const qty = parseDecimalText(l.quantity);
    const price = parseDecimalText(l.unitPrice);
    if (qty === undefined || price === undefined) continue;
    const entry: Types.Mutable<LineInput> = {
      description: Str.trim(l.description),
      quantity: qty,
      unitPrice: price,
      vat: l.vat,
    };
    const unit = Str.trim(l.unit);
    if (unit !== "") entry.unit = unit;
    lines.push(entry);
  }
  if (!Arr.isArrayNonEmpty(lines)) return null;
  const dueInt = Number.parseInt(model.dueDays, 10);
  const input: Types.Mutable<TemplateInput> = {
    name: Str.trim(model.name),
    kind: model.kind,
    contact: ContactId.make(model.contactId),
    lines,
    currency: CurrencyCode.make(model.currency),
    paymentMethod: PaymentMethod.make(model.paymentMethod),
    pricesIncludeVat: model.pricesIncludeVat,
  };
  if (Number.isInteger(dueInt) && dueInt >= 0) input.due = { inDays: dueInt };
  const note = Str.trim(model.note);
  if (note !== "") input.note = note;
  return input;
};

const useTemplate = (
  model: Model,
  workspaceId: WorkspaceId,
  templateId: TemplateId,
  key: string,
): PageReturn<Model, Message> => ({
  model: { ...model, busy: true, formError: null, pendingUse: { templateId, key } },
  commands: [
    apiCommand(
      Message,
      "UseTemplate",
      (c) =>
        c.templates.use({
          params: { workspaceId, templateId },
          headers: idempotencyHeaders(key),
          payload: { as: "draft" },
        }),
      (doc): Message => Message.UsedTemplate({ id: doc.id }),
      (failure): Message => Message.FailedTemplateUse({ failure }),
    ),
  ],
});

const buildSchedulePayload = (model: Model) => {
  const count = Math.max(1, Number.parseInt(model.cadenceCount, 10) || 1);
  const every =
    model.cadenceUnit === "weeks"
      ? ({ weeks: count } as const)
      : model.cadenceUnit === "years"
        ? ({ years: count } as const)
        : ({ months: count } as const);
  const startOn = isIsoDateString(model.startOn) ? model.startOn : todayPrague();
  const endOn = isIsoDateString(model.endOn) ? model.endOn : undefined;
  const schedule = { every, startOn, issueAs: model.issueAs, autoSend: model.autoSend };
  return endOn === undefined ? schedule : { ...schedule, endOn };
};

const replaceTemplateInData = (data: Model["data"], saved: TemplateViewData): Model["data"] => {
  if (data._tag !== "Loaded" && data._tag !== "Refreshing") return data;
  return {
    ...data,
    data: {
      ...data.data,
      activeTemplate: saved,
      templates: Arr.map(data.data.templates, (tpl) => (tpl.id === saved.id ? saved : tpl)),
    },
  };
};

const canAutosaveTemplate = (
  loaded: typeof TemplatesData.Type | undefined,
): TemplateViewData | null => {
  const existing = loaded?.activeTemplate ?? null;
  if (existing === null) return null;
  return existing.schedule !== null && existing.schedule.paused === false ? null : existing;
};

const canAutosaveSchedule = (
  loaded: typeof TemplatesData.Type | undefined,
): TemplateViewData | null => {
  const existing = loaded?.activeTemplate ?? null;
  return existing !== null && existing.schedule !== null ? existing : null;
};

const templateGate = (model: Model) =>
  autosaveGate({
    valid: buildTemplateInput(model) !== null,
    pending: model.pending,
    target: { _tag: "Record", id: Remote.dataOf(model.data)?.activeTemplate?.id ?? "" },
  });

const scheduleGate = () =>
  autosaveGate({
    valid: true,
    pending: [],
    target: { _tag: "Kinds", kinds: [] },
  });

// A paused schedule can resume with this content, so its edits still need a live revision check.
const writeTemplate = (
  workspaceId: WorkspaceId,
  existing: TemplateViewData | null,
  payload: TemplateInput,
  on: WriteHandlers<"templates.update", Message>,
) => {
  if (existing === null)
    return queuedWrite(
      "templates.create",
      { workspaceId, payload },
      {
        confirmed: on.confirmed,
        queued: on.queued,
        failed: on.failed,
      },
    );
  const templateId = existing.id;
  const expectedRevision = existing.revision;
  if (existing.schedule === null)
    return queuedWrite(
      "templates.update",
      { workspaceId, templateId, expectedRevision, payload },
      on,
    );
  return request(
    (client) =>
      client.templates.update({
        params: { workspaceId, templateId },
        headers: ifMatch(expectedRevision),
        payload,
      }),
    on.confirmed,
    on.failed,
  );
};

// A disappeared row may have been discarded. Only advance to the exact saved
// draft at its expected revision. While still queued, let the outbox chain writes.
const templateWriteBaseline = Effect.fn("Templates.writeBaseline")(function* (
  workspaceId: WorkspaceId,
  existing: TemplateViewData,
  queued: Model["queuedTemplate"],
) {
  if (queued === null) return existing;
  const store = yield* LocalStore;
  const rows = yield* store.outbox({ _tag: "Workspace", workspaceId });
  if (pendingFor(pendingEdits(rows), existing.id).length > 0) return existing;
  const templates = yield* store.lookup({ kind: "templates", workspaceId, policy: "networkFirst" });
  const saved = Arr.findFirst(readTemplates(templates), (item) => item.id === existing.id).pipe(
    Option.getOrUndefined,
  );
  return saved?.revision === queued.revision &&
    saved.schedule === null &&
    !saved.archived &&
    Equal.equals(saved.input, queued.input)
    ? saved
    : existing;
});

const templateAutosaveCommand = (
  wsId: WorkspaceId,
  existing: TemplateViewData,
  model: Model,
  seq: number,
): PageCommand<Message> => {
  const payload = buildTemplateInput(model);
  const baseline = templateWriteBaseline(wsId, existing, model.queuedTemplate).pipe(
    Effect.orElseSucceed(() => existing),
  );
  return storeCommand(
    Message,
    "AutosaveTemplate",
    payload === null
      ? Effect.die("Invalid template input")
      : Effect.flatMap(baseline, (base) =>
          writeTemplate(
            wsId,
            base,
            payload,
            autosaveHandlers({
              confirmed: (savedRaw): Message => {
                const saved = readTemplate(savedRaw);
                return saved !== undefined
                  ? Message.TemplateAutosaveConfirmed({ seq, template: saved })
                  : Message.TemplateAutosaveSettled({ seq, outcome: { _tag: "Confirmed" } });
              },
              settled: (outcome): Message =>
                Message.TemplateAutosaveSettled({
                  seq,
                  outcome,
                  queuedInput: outcome._tag === "Queued" ? payload : undefined,
                  baseline: base === existing ? undefined : base,
                }),
            }),
          ),
        ),
  );
};

const scheduleAutosaveCommand = (
  wsId: WorkspaceId,
  existing: TemplateViewData,
  model: Model,
  seq: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "AutosaveSchedule",
    (c) =>
      c.templates.setSchedule({
        params: { workspaceId: wsId, templateId: existing.id },
        headers: ifMatch(existing.revision),
        payload: buildSchedulePayload(model),
      }),
    (savedRaw): Message => {
      const saved = readTemplate(savedRaw);
      return saved !== undefined
        ? Message.ScheduleAutosaveConfirmed({ seq, template: saved })
        : Message.ScheduleAutosaveSettled({ seq, outcome: { _tag: "Confirmed" } });
    },
    (failure): Message =>
      Message.ScheduleAutosaveSettled({ seq, outcome: autosaveFailure(failure) }),
  );

const templateAutosaveRun = (wsId: WorkspaceId, existing: TemplateViewData, model: Model) => ({
  timer: "TemplateAutosaveDebounce",
  due: (seq: number): Message => Message.TemplateAutosaveDue({ seq }),
  write: (seq: number): PageCommand<Message> => templateAutosaveCommand(wsId, existing, model, seq),
});

const scheduleAutosaveRun = (wsId: WorkspaceId, existing: TemplateViewData, model: Model) => ({
  timer: "ScheduleAutosaveDebounce",
  due: (seq: number): Message => Message.ScheduleAutosaveDue({ seq }),
  write: (seq: number): PageCommand<Message> => scheduleAutosaveCommand(wsId, existing, model, seq),
});

const applyTemplateAutosaveStep = (
  model: Model,
  wsId: WorkspaceId,
  existing: TemplateViewData,
  step: {
    readonly state: AutosaveModel;
    readonly directive: Parameters<typeof autosaveCommands>[0];
  },
): PageReturn<Model, Message> => {
  const next: Model = { ...model, templateAutosave: step.state };
  return {
    model: next,
    commands: autosaveCommands(step.directive, templateAutosaveRun(wsId, existing, next)),
  };
};

const applyScheduleAutosaveStep = (
  model: Model,
  wsId: WorkspaceId,
  existing: TemplateViewData,
  step: {
    readonly state: AutosaveModel;
    readonly directive: Parameters<typeof autosaveCommands>[0];
  },
): PageReturn<Model, Message> => {
  const next: Model = { ...model, scheduleAutosave: step.state };
  return {
    model: next,
    commands: autosaveCommands(step.directive, scheduleAutosaveRun(wsId, existing, next)),
  };
};

const scheduleTemplateEdit = (
  model: Model,
  ws: PageContext["workspace"],
  loaded: typeof TemplatesData.Type | undefined,
  input: AutosaveInput,
): PageReturn<Model, Message> => {
  const existing = canAutosaveTemplate(loaded);
  if (ws === null || existing === null)
    return { model: { ...model, manualTemplate: model.manualTemplate + 1 } };
  return applyTemplateAutosaveStep(
    model,
    ws.id,
    existing,
    Autosave.edit(model.templateAutosave, input),
  );
};

const scheduleScheduleEdit = (
  model: Model,
  ws: PageContext["workspace"],
  loaded: typeof TemplatesData.Type | undefined,
  input: AutosaveInput,
): PageReturn<Model, Message> => {
  const existing = canAutosaveSchedule(loaded);
  if (ws === null || existing === null)
    return { model: { ...model, manualSchedule: model.manualSchedule + 1 } };
  return applyScheduleAutosaveStep(
    model,
    ws.id,
    existing,
    Autosave.edit(model.scheduleAutosave, input),
  );
};

const templateAutosaveHandlers = (
  model: Model,
  ws: PageContext["workspace"],
  route: Route,
  loaded: typeof TemplatesData.Type | undefined,
) =>
  ({
    TemplateAutosaveDue: ({ seq }) => {
      const existing = canAutosaveTemplate(loaded);
      if (ws === null || existing === null) return { model };
      return applyTemplateAutosaveStep(
        model,
        ws.id,
        existing,
        Autosave.due(model.templateAutosave, seq, templateGate(model)),
      );
    },
    BlurredTemplateForm: () => {
      const existing = canAutosaveTemplate(loaded);
      if (ws === null || existing === null) return { model };
      return applyTemplateAutosaveStep(
        model,
        ws.id,
        existing,
        Autosave.flush(model.templateAutosave, templateGate(model)),
      );
    },
    TemplateAutosaveConfirmed: ({ seq, template }) => {
      const nextModel: Model = {
        ...model,
        queuedTemplate: null,
        data: replaceTemplateInData(model.data, template),
      };
      if (ws === null) return { model: nextModel };
      return applyTemplateAutosaveStep(
        nextModel,
        ws.id,
        template,
        Autosave.settle(
          nextModel.templateAutosave,
          seq,
          { _tag: "Confirmed" },
          templateGate(nextModel),
        ),
      );
    },
    TemplateAutosaveSettled: (message) => settleTemplateAutosave(model, ws, message),
    ClickedRetryTemplateAutosave: () => {
      const existing = canAutosaveTemplate(loaded);
      if (ws === null || existing === null) return { model };
      return applyTemplateAutosaveStep(
        model,
        ws.id,
        existing,
        Autosave.retry(model.templateAutosave, templateGate(model)),
      );
    },
    ClickedReloadTemplateAutosave: () => onClickedRetry(ws, model, route),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const settleTemplateAutosave = (
  model: Model,
  ws: PageContext["workspace"],
  {
    seq,
    outcome,
    queuedInput,
    baseline,
  }: Extract<Message, { readonly _tag: "TemplateAutosaveSettled" }>,
): PageReturn<Model, Message> => {
  const existing = baseline ?? canAutosaveTemplate(Remote.dataOf(model.data));
  const { status } = model.templateAutosave;
  if (ws === null || existing === null || status._tag !== "Saving" || status.seq !== seq)
    return { model };
  const previous = baseline === undefined ? model.queuedTemplate : null;
  const next = {
    ...model,
    data: baseline === undefined ? model.data : replaceTemplateInData(model.data, baseline),
    queuedTemplate:
      queuedInput === undefined
        ? previous
        : {
            input: queuedInput,
            revision: (previous?.revision ?? existing.revision) + 1,
          },
  };
  return applyTemplateAutosaveStep(
    next,
    ws.id,
    existing,
    Autosave.settle(next.templateAutosave, seq, outcome, templateGate(next)),
  );
};

const scheduleAutosaveHandlers = (
  model: Model,
  ws: PageContext["workspace"],
  route: Route,
  loaded: typeof TemplatesData.Type | undefined,
) =>
  ({
    ScheduleAutosaveDue: ({ seq }) => {
      const existing = canAutosaveSchedule(loaded);
      if (ws === null || existing === null) return { model };
      return applyScheduleAutosaveStep(
        model,
        ws.id,
        existing,
        Autosave.due(model.scheduleAutosave, seq, scheduleGate()),
      );
    },
    BlurredScheduleForm: () => {
      const existing = canAutosaveSchedule(loaded);
      if (ws === null || existing === null) return { model };
      return applyScheduleAutosaveStep(
        model,
        ws.id,
        existing,
        Autosave.flush(model.scheduleAutosave, scheduleGate()),
      );
    },
    ScheduleAutosaveConfirmed: ({ seq, template }) => {
      const nextModel: Model = { ...model, data: replaceTemplateInData(model.data, template) };
      if (ws === null) return { model: nextModel };
      return applyScheduleAutosaveStep(
        nextModel,
        ws.id,
        template,
        Autosave.settle(nextModel.scheduleAutosave, seq, { _tag: "Confirmed" }, scheduleGate()),
      );
    },
    ScheduleAutosaveSettled: ({ seq, outcome }) => {
      const existing = canAutosaveSchedule(loaded);
      if (ws === null || existing === null) return { model };
      return applyScheduleAutosaveStep(
        model,
        ws.id,
        existing,
        Autosave.settle(model.scheduleAutosave, seq, outcome, scheduleGate()),
      );
    },
    ClickedRetryScheduleAutosave: () => {
      const existing = canAutosaveSchedule(loaded);
      if (ws === null || existing === null) return { model };
      return applyScheduleAutosaveStep(
        model,
        ws.id,
        existing,
        Autosave.retry(model.scheduleAutosave, scheduleGate()),
      );
    },
    ClickedReloadScheduleAutosave: () => onClickedRetry(ws, model, route),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const templateFieldHandlers = (
  model: Model,
  ws: PageContext["workspace"],
  loaded: typeof TemplatesData.Type | undefined,
) =>
  ({
    ChangedName: ({ value }) =>
      scheduleTemplateEdit({ ...model, name: value, formError: null }, ws, loaded, "text"),
    ChangedKind: ({ value }) =>
      scheduleTemplateEdit(
        { ...model, kind: value === "proforma" ? "proforma" : "invoice" },
        ws,
        loaded,
        "discrete",
      ),
    ChangedContact: ({ value }) =>
      scheduleTemplateEdit({ ...model, contactId: value, formError: null }, ws, loaded, "discrete"),
    ChangedCurrency: ({ value }) =>
      scheduleTemplateEdit({ ...model, currency: value }, ws, loaded, "discrete"),
    ChangedDueDays: ({ value }) =>
      scheduleTemplateEdit({ ...model, dueDays: value }, ws, loaded, "text"),
    ChangedPaymentMethod: ({ value }) =>
      scheduleTemplateEdit(
        {
          ...model,
          paymentMethod:
            value === "cash" || value === "card" || value === "other" ? value : "bank_transfer",
        },
        ws,
        loaded,
        "discrete",
      ),
    ToggledPricesIncludeVat: ({ checked }) =>
      scheduleTemplateEdit({ ...model, pricesIncludeVat: checked }, ws, loaded, "discrete"),
    ChangedNote: ({ value }) => scheduleTemplateEdit({ ...model, note: value }, ws, loaded, "text"),
    AddedLine: () =>
      scheduleTemplateEdit(
        {
          ...model,
          lines: [...model.lines, emptyLine(model.nextLineKey, ws?.taxRegime)],
          nextLineKey: model.nextLineKey + 1,
        },
        ws,
        loaded,
        "discrete",
      ),
    UpdatedLine: ({ key, field, value }) =>
      scheduleTemplateEdit(
        {
          ...model,
          lines: Arr.map(model.lines, (l) => (l.key === key ? { ...l, [field]: value } : l)),
        },
        ws,
        loaded,
        field === "vat" ? "discrete" : "text",
      ),
    RemovedLine: ({ key }) =>
      scheduleTemplateEdit(
        {
          ...model,
          lines:
            model.lines.length <= 1
              ? [emptyLine(model.nextLineKey, ws?.taxRegime)]
              : Arr.filter(model.lines, (l) => l.key !== key),
          nextLineKey: model.lines.length <= 1 ? model.nextLineKey + 1 : model.nextLineKey,
        },
        ws,
        loaded,
        "discrete",
      ),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const scheduleFieldHandlers = (
  model: Model,
  ws: PageContext["workspace"],
  loaded: typeof TemplatesData.Type | undefined,
) =>
  ({
    ChangedCadenceCount: ({ value }) =>
      scheduleScheduleEdit({ ...model, cadenceCount: value }, ws, loaded, "text"),
    ChangedCadenceUnit: ({ value }) =>
      scheduleScheduleEdit(
        {
          ...model,
          cadenceUnit: value === "weeks" || value === "years" ? value : "months",
        },
        ws,
        loaded,
        "discrete",
      ),
    ChangedStartOn: ({ value }) =>
      scheduleScheduleEdit({ ...model, startOn: value }, ws, loaded, "text"),
    ChangedEndOn: ({ value }) =>
      scheduleScheduleEdit({ ...model, endOn: value }, ws, loaded, "text"),
    ChangedIssueAs: ({ value }) =>
      scheduleScheduleEdit(
        { ...model, issueAs: value === "proforma" ? "proforma" : "invoice" },
        ws,
        loaded,
        "discrete",
      ),
    ToggledAutoSend: ({ checked }) =>
      scheduleScheduleEdit({ ...model, autoSend: checked }, ws, loaded, "discrete"),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const formEdit =
  /^(Changed|Toggled|Added|Updated|Removed|Submitted|Blurred|ClickedRemoveSchedule|ClickedResumeSchedule)/;

const updateImpl = (
  model: Model,
  message: Message,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const ws = ctx.workspace;
  const route = model.route;
  const loaded = Remote.dataOf(model.data);
  if (awaitingFormData(model) && formEdit.test(message._tag)) return { model };

  const result = Message.match(message, {
    Loaded: (reply) => onLoaded(model, ws, reply),
    Failed: (reply) => onLoadFailed(model, ctx, reply),
    ClickedRetry: () => onClickedRetry(ws, model, route, true),
    CacheChanged: () => ({ model: { ...model, refreshQueued: true } }),
    RunsLoaded: (reply) => onRunsLoaded(model, reply),
    RunsFailed: ({ seq, failure }) => ({
      model: { ...model, runs: Remote.fail(model.runs, seq, failure), runsLoadingMore: false },
    }),
    ClickedRetryRuns: () => (ws === null ? { model } : reloadRuns(model, ws)),
    ClickedLoadMoreRuns: () => onClickedLoadMoreRuns(ws, model),
    ...templateFieldHandlers(model, ws, loaded),
    SubmittedTemplate: () => onSubmittedTemplate(ws, model, ctx, loaded, route),
    ...templateAutosaveHandlers(model, ws, route, loaded),
    OpenedArchiveDialog: () => ({ model: { ...model, archiveDialogOpen: true } }),
    ClosedArchiveDialog: () => ({ model: { ...model, archiveDialogOpen: false } }),
    ConfirmedArchive: () => onConfirmedArchive(loaded, ws, model, ctx, route),
    ...scheduleFieldHandlers(model, ws, loaded),
    SubmittedSchedule: () => onSubmittedSchedule(loaded, ws, model, ctx),
    ...scheduleAutosaveHandlers(model, ws, route, loaded),
    ClickedRemoveSchedule: () => onClickedRemoveSchedule(loaded, ws, model, ctx),
    ClickedResumeSchedule: (reply) => onClickedResumeSchedule(ws, model, ctx, reply),
    ClickedUseTemplate: (reply) => onClickedUseTemplate(ws, model, reply),
    GotTemplateUseKey: (reply) => onGotTemplateUseKey(model, ws, reply),
    UsedTemplate: ({ id }) => ({
      model: { ...model, busy: false, pendingUse: null, formError: null },
      outMessage: Intent_.navigate(href({ _tag: "DocumentEdit", ws: route.ws, id })),
    }),
    FailedTemplateUse: ({ failure }) => ({
      model: {
        ...model,
        busy: false,
        pendingUse: preserveRequestKey(failure) ? model.pendingUse : null,
        formError: textOf(translator(ctx.locale), failure.text),
      },
    }),
    ReadTemplateOutbox: ({ pending }) => onTemplateOutbox(model, ws, pending),
    MutationQueued: ({ edit }) => onMutationQueued(model, ctx, edit),
    MutationSucceeded: (reply) => onMutationSucceeded(model, ws, route, reply),
    MutationFailed: ({ failure }) => ({
      model: {
        ...model,
        busy: false,
        formError: textOf(translator(ctx.locale), failure.text),
      },
    }),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);
  return finishRefresh(ws, result);
};

const onMutationQueued = (
  model: Model,
  ctx: PageContext,
  edit: PendingEdit,
): PageReturn<Model, Message> => {
  const pending = [...Arr.filter(model.pending, (row) => row.intentId !== edit.intentId), edit];
  const next = { ...model, busy: false, pending };
  if (edit.kind === "templates.create")
    return {
      model: next,
      outMessage: Intent_.navigate(href({ _tag: "Templates", ws: model.route.ws })),
    };
  return {
    model: { ...next, refreshQueued: true },
    outMessage: Intent_.toast(pendingLabels(ctx.locale).label),
  };
};

const onTemplateOutbox = (
  model: Model,
  ws: PageContext["workspace"],
  pending: ReadonlyArray<PendingEdit>,
): PageReturn<Model, Message> => {
  const drained = Arr.some(
    model.pending,
    (old) => !Arr.some(pending, (row) => row.intentId === old.intentId),
  );
  const attention = Arr.some(
    pending,
    (row) => row.attention && model.templateAutosave.sessionIntents.includes(row.intentId),
  );
  const next = {
    ...model,
    pending,
    refreshQueued: model.refreshQueued || drained,
    queuedTemplate: attention ? null : model.queuedTemplate,
  };
  const existing = canAutosaveTemplate(Remote.dataOf(model.data));
  if (ws === null || existing === null) return { model: next };
  return applyTemplateAutosaveStep(
    next,
    ws.id,
    existing,
    Autosave.pendingChanged(next.templateAutosave, templateGate(next)),
  );
};

const hasPendingEdits = (model: Model) =>
  model.busy ||
  model.manualTemplate > 0 ||
  model.manualSchedule > 0 ||
  Arr.some(
    [model.templateAutosave, model.scheduleAutosave],
    ({ status }) =>
      status._tag !== "Clean" &&
      status._tag !== "Saved" &&
      !(status._tag === "BlockedByPending" && !status.held),
  );

// A lookup can change during a load or a save. Keep one notice until both
// have settled and the editor can accept a newer revision without losing input.
const finishRefresh = (
  ws: PageContext["workspace"],
  result: PageReturn<Model, Message>,
): PageReturn<Model, Message> => {
  const { model } = result;
  if (!model.refreshQueued) return result;
  const { route, data } = model;
  const cleared = { ...model, refreshQueued: false };
  if (
    ws === null ||
    model.pendingDestination !== null ||
    route._tag === "TemplateNew" ||
    result.outMessage?._tag === "Navigate" ||
    (data._tag === "Failed" && !data.failure.retryable)
  )
    return { ...result, model: cleared };
  if (Remote.isPending(data) || hasPendingEdits(model)) return result;
  const refresh = reloadTemplates(ws, cleared, route, true, "networkFirst");
  return {
    ...result,
    model: refresh.model,
    commands: [...(result.commands ?? []), ...refresh.commands],
  };
};

const onLoadFailed = (
  model: Model,
  ctx: PageContext,
  { seq, failure }: Extract<Message, { readonly _tag: "Failed" }>,
) => {
  const data = Remote.fail(model.data, seq, failure);
  // A transient refresh failure must leave pending writes their confirmed editor baseline.
  if (
    data !== model.data &&
    model.data._tag === "Refreshing" &&
    model.pendingDestination === null &&
    failure.retryable &&
    hasPendingEdits(model)
  ) {
    return {
      model: { ...model, data: Remote.succeed(model.data, seq, model.data.data) },
      outMessage: Intent_.toast(textOf(translator(ctx.locale), failure.text)),
    };
  }
  return { model: { ...model, data } };
};

const isOlderTemplate = (current: TemplateViewData | null, incoming: TemplateViewData | null) =>
  current !== null && incoming?.id === current.id && incoming.revision < current.revision;

const onLoaded = (
  model: Model,
  ws: PageContext["workspace"],
  { seq, data }: Extract<Message, { readonly _tag: "Loaded" }>,
) => {
  const nextData = Remote.succeed(model.data, seq, data);
  if (nextData === model.data) return { model };
  if (model.pendingDestination !== null) {
    return {
      model: { ...model, data: nextData, pendingDestination: null, busy: false },
      outMessage: Intent_.navigate(model.pendingDestination),
    };
  }
  // An offline refresh may return the snapshot from before the last confirmed write.
  if (
    model.data._tag === "Refreshing" &&
    (isOlderTemplate(model.data.data.activeTemplate, data.activeTemplate) ||
      (model.cacheRefresh && hasPendingEdits(model)))
  ) {
    return { model: { ...model, data: { _tag: "Loaded", seq, data: model.data.data } as const } };
  }
  let next: Model = { ...model, data: nextData };
  if (data.activeTemplate !== null) {
    next = hydrateTemplateForm(next, data.activeTemplate, ws?.taxRegime);
  } else if (data.sourceDoc !== null) {
    next = hydrateFromDocument(next, data.sourceDoc);
  }
  return { model: next };
};

// A confirmed mutation must not send the destination to a pre-mutation offline snapshot.
// A retry after disconnection repeats only the read, never the acknowledged write.
const validateDestination = (
  model: Model,
  workspaceId: WorkspaceId,
  pendingDestination: string,
) => {
  const data = Remote.load(model.data);
  const seq = Remote.seqOf(data);
  const command = storeCommand(
    Message,
    "ValidateTemplateDestination",
    lookupStrict({ kind: "templates", workspaceId, policy: "serverOnly" }).pipe(
      Effect.match({
        onSuccess: (rows): Message =>
          Message.Loaded({
            seq,
            data: {
              templates: readTemplates(rows),
              activeTemplate: null,
              contacts: [],
              sourceDoc: null,
            },
          }),
        onFailure: (failure): Message => Message.Failed({ seq, failure }),
      }),
    ),
  );
  return { model: { ...model, busy: true, data, pendingDestination }, commands: [command] };
};

const onClickedRetry = (
  ws: PageContext["workspace"],
  model: Model,
  route: Route,
  cacheRefresh = false,
  policy: "networkFirst" | "serverOnly" = "serverOnly",
) => {
  if (ws === null) return { model };
  if (model.pendingDestination !== null)
    return validateDestination(model, ws.id, model.pendingDestination);
  return reloadTemplates(ws, model, route, cacheRefresh, policy);
};

const reloadTemplates = (
  ws: NonNullable<PageContext["workspace"]>,
  model: Model,
  route: Route,
  cacheRefresh: boolean,
  policy: "networkFirst" | "serverOnly",
) => {
  const data = Remote.load(model.data);
  const withRuns = reloadRuns({ ...model, data, cacheRefresh }, ws);
  return {
    model: withRuns.model,
    commands: [loadCommand(ws.id, route, Remote.seqOf(data), policy), ...withRuns.commands],
  };
};

const onSubmittedTemplate = (
  ws: PageContext["workspace"],
  model: Model,
  ctx: PageContext,
  loaded: typeof TemplatesData.Type | undefined,
  route: Route,
) => {
  if (ws === null || model.busy) return { model };
  const payload = buildTemplateInput(model);
  if (payload === null) {
    return { model: { ...model, formError: txt(ctx.locale, "needNameAndContact") } };
  }
  const existing = loaded?.activeTemplate ?? null;
  return {
    model: { ...model, busy: true, formError: null },
    commands: [
      storeCommand(
        Message,
        "SaveTemplate",
        writeTemplate(ws.id, existing, payload, {
          confirmed: (savedRaw): Message => {
            const saved = readTemplate(savedRaw);
            const nav =
              existing === null && saved !== undefined
                ? href({
                    _tag: "Template",
                    ws: route.ws,
                    id: saved.id,
                    tab: tabAfterCreate(route),
                  })
                : undefined;
            const result = {
              toast: txt(ctx.locale, "toastSaved"),
              reload: existing !== null,
              confirmed: saved,
              savedTemplate: model.manualTemplate,
            };
            return Message.MutationSucceeded(
              nav === undefined ? result : { ...result, navigateTo: nav },
            );
          },
          queued: (edit) => Message.MutationQueued({ edit }),
          failed: (failure) => Message.MutationFailed({ failure }),
        }),
      ),
    ],
  };
};

const onConfirmedArchive = (
  loaded: typeof TemplatesData.Type | undefined,
  ws: PageContext["workspace"],
  model: Model,
  ctx: PageContext,
  route: Route,
) => {
  const existing = loaded?.activeTemplate ?? null;
  if (ws === null || existing === null || model.busy) return { model };
  return {
    model: { ...model, busy: true, archiveDialogOpen: false },
    commands: [
      apiCommand(
        Message,
        "ArchiveTemplate",
        (c) => c.templates.archive({ params: { workspaceId: ws.id, templateId: existing.id } }),
        (): Message =>
          Message.MutationSucceeded({
            toast: txt(ctx.locale, "toastArchived"),
            navigateTo: href({ _tag: "Templates", ws: route.ws }),
            reload: false,
          }),
        (failure): Message => Message.MutationFailed({ failure }),
      ),
    ],
  };
};

const onSubmittedSchedule = (
  loaded: typeof TemplatesData.Type | undefined,
  ws: PageContext["workspace"],
  model: Model,
  ctx: PageContext,
) => {
  const existing = loaded?.activeTemplate ?? null;
  if (ws === null || existing === null || model.busy) return { model };
  const payload = buildSchedulePayload(model);
  return {
    model: { ...model, busy: true, formError: null },
    commands: [
      apiCommand(
        Message,
        "SaveSchedule",
        (client) =>
          client.templates.setSchedule({
            params: { workspaceId: ws.id, templateId: existing.id },
            headers: ifMatch(existing.revision),
            payload,
          }),
        (saved): Message =>
          Message.MutationSucceeded({
            confirmed: readTemplate(saved),
            toast: txt(ctx.locale, "toastScheduleSaved"),
            savedSchedule: model.manualSchedule,
            reload: true,
          }),
        (failure): Message => Message.MutationFailed({ failure }),
      ),
    ],
  };
};

const onClickedRemoveSchedule = (
  loaded: typeof TemplatesData.Type | undefined,
  ws: PageContext["workspace"],
  model: Model,
  ctx: PageContext,
) => {
  const existing = loaded?.activeTemplate ?? null;
  if (ws === null || existing === null || model.busy) return { model };
  return {
    model: { ...model, busy: true, formError: null },
    commands: [
      storeCommand(
        Message,
        "RemoveSchedule",
        queuedWrite(
          "templates.removeSchedule",
          {
            workspaceId: ws.id,
            templateId: existing.id,
            expectedRevision: existing.revision,
          },
          {
            confirmed: (saved): Message =>
              Message.MutationSucceeded({
                confirmed: readTemplate(saved),
                toast: txt(ctx.locale, "toastScheduleRemoved"),
                reload: true,
              }),
            queued: (edit): Message => Message.MutationQueued({ edit }),
            failed: (failure): Message => Message.MutationFailed({ failure }),
          },
        ),
      ),
    ],
  };
};

const onClickedResumeSchedule = (
  ws: PageContext["workspace"],
  model: Model,
  ctx: PageContext,
  { templateId }: Extract<Message, { readonly _tag: "ClickedResumeSchedule" }>,
) => {
  if (ws === null || model.busy) return { model };
  return {
    model: { ...model, busy: true, formError: null },
    commands: [
      apiCommand(
        Message,
        "ResumeSchedule",
        (c) =>
          c.templates.resume({
            params: { workspaceId: ws.id, templateId: TemplateId.make(templateId) },
          }),
        (): Message =>
          Message.MutationSucceeded({
            toast: txt(ctx.locale, "toastResumed"),
            reload: true,
          }),
        (failure): Message => Message.MutationFailed({ failure }),
      ),
    ],
  };
};

const onClickedUseTemplate = (
  ws: PageContext["workspace"],
  model: Model,
  { templateId }: Extract<Message, { readonly _tag: "ClickedUseTemplate" }>,
) => {
  if (ws === null || model.busy || !canRole(ws.role, "document.draft")) return { model };
  if (model.pendingUse !== null && model.pendingUse.templateId !== templateId) return { model };
  const key = model.pendingUse?.key ?? null;
  return key === null
    ? {
        model: { ...model, busy: true, formError: null, pendingUse: { templateId, key } },
        commands: [
          mintRequestKeyCommand("MintTemplateUseKey", (requestKey) =>
            Message.GotTemplateUseKey({ key: requestKey }),
          ),
        ],
      }
    : useTemplate(model, ws.id, templateId, key);
};

const onGotTemplateUseKey = (
  model: Model,
  ws: PageContext["workspace"],
  { key }: Extract<Message, { readonly _tag: "GotTemplateUseKey" }>,
) => {
  if (!model.busy || model.pendingUse === null || model.pendingUse.key !== null) return { model };
  if (ws === null || !canRole(ws.role, "document.draft")) {
    return { model: { ...model, busy: false, pendingUse: null } };
  }
  return useTemplate(model, ws.id, model.pendingUse.templateId, key);
};

const continueScheduleEdit = (
  model: Model,
  ws: NonNullable<PageContext["workspace"]>,
  savedSchedule: number | undefined,
): PageReturn<Model, Message> => {
  // The first save creates the schedule. Edits made during that write now belong to autosave.
  if (savedSchedule === undefined || model.manualSchedule === 0) return { model };
  return scheduleScheduleEdit(
    { ...model, manualSchedule: 0 },
    ws,
    Remote.dataOf(model.data),
    "text",
  );
};

const onMutationSucceeded = (
  model: Model,
  ws: PageContext["workspace"],
  route: Route,
  {
    toast,
    navigateTo,
    reload,
    confirmed,
    savedTemplate,
    savedSchedule,
  }: Extract<Message, { readonly _tag: "MutationSucceeded" }>,
) => {
  const nextBase: Model = {
    ...model,
    busy: false,
    formError: null,
    data: confirmed === undefined ? model.data : replaceTemplateInData(model.data, confirmed),
    manualTemplate: savedTemplate === model.manualTemplate ? 0 : model.manualTemplate,
    manualSchedule: savedSchedule === model.manualSchedule ? 0 : model.manualSchedule,
  };
  if (navigateTo !== undefined && ws !== null) {
    return validateDestination(nextBase, ws.id, navigateTo);
  }
  if (reload && ws !== null) {
    const pending = continueScheduleEdit(nextBase, ws, savedSchedule);
    const nextData = Remote.load(pending.model.data);
    const withRuns = reloadRuns({ ...pending.model, data: nextData, cacheRefresh: true }, ws);
    return {
      model: withRuns.model,
      commands: [
        loadCommand(ws.id, route, Remote.seqOf(nextData), "serverOnly"),
        ...withRuns.commands,
        ...(pending.commands ?? []),
      ],
      outMessage: Intent_.toast(toast),
    };
  }
  return { model: nextBase, outMessage: Intent_.toast(toast) };
};

/** Starts a first-page runs load on a template detail route; other routes keep runs idle. */
const reloadRuns = (
  model: Model,
  ws: NonNullable<PageContext["workspace"]>,
): { readonly model: Model; readonly commands: ReadonlyArray<PageCommand<Message>> } =>
  Option.match(runsTemplateId(model.route), {
    onNone: () => ({ model, commands: [] }),
    onSome: (templateId) => {
      const runs = Remote.load(model.runs);
      return {
        model: { ...model, runs, runsLoadingMore: false },
        commands: [loadRunsCommand(ws.id, templateId, Remote.seqOf(runs), null)],
      };
    },
  });

const onRunsLoaded = (
  model: Model,
  { seq, page, append }: Extract<Message, { readonly _tag: "RunsLoaded" }>,
) => {
  const existing = Remote.dataOf(model.runs)?.items ?? [];
  const existingConfirmedAt = Remote.dataOf(model.runs)?.confirmedAt ?? null;
  const data: RunsPage = append
    ? {
        items: [...existing, ...page.items],
        nextCursor: page.nextCursor,
        confirmedAt: existingConfirmedAt ?? page.confirmedAt,
      }
    : page;
  return {
    model: { ...model, runs: Remote.succeed(model.runs, seq, data), runsLoadingMore: false },
  };
};

const onClickedLoadMoreRuns = (ws: PageContext["workspace"], model: Model) => {
  const cursor = Remote.dataOf(model.runs)?.nextCursor ?? null;
  const templateId = Option.getOrNull(runsTemplateId(model.route));
  if (ws === null || cursor === null || templateId === null || model.runsLoadingMore) {
    return { model };
  }
  const runs = Remote.load(model.runs);
  return {
    model: { ...model, runs, runsLoadingMore: true },
    commands: [loadRunsCommand(ws.id, templateId, Remote.seqOf(runs), cursor)],
  };
};

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (model: Model, ctx: PageContext): string => {
  const route = model.route;
  if (route._tag === "Template" || route._tag === "TemplateNew") {
    return model.name || txt(ctx.locale, "newTemplate");
  }
  return txt(ctx.locale, "listTitle");
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

type TemplateDetailRoute = Extract<Route, { readonly _tag: "Template" | "TemplateNew" }>;

const templateTabBar = (
  route: TemplateDetailRoute,
  locale: PageContext["locale"],
  slug: TemplateDetailRoute["ws"],
  runsPage: RunsPage | undefined,
): ReadonlyArray<Markup> => {
  if (route._tag === "TemplateNew") return [];
  const runLabel =
    runsPage === undefined
      ? txt(locale, "tabRuns")
      : `${txt(locale, "tabRuns")} (${runsPage.items.length}${runsPage.nextCursor === null ? "" : "+"})`;
  return [
    <Tabs
      label={txt(locale, "tabsLabel")}
      selected={route.tab}
      items={[
        {
          id: "template",
          label: txt(locale, "tabTemplate"),
          href: href({ _tag: "Template", ws: slug, id: route.id, tab: "template" }),
        },
        {
          id: "schedule",
          label: txt(locale, "tabSchedule"),
          href: href({ _tag: "Template", ws: slug, id: route.id, tab: "schedule" }),
        },
        {
          id: "runs",
          label: runLabel,
          href: href({ _tag: "Template", ws: slug, id: route.id, tab: "runs" }),
        },
      ]}
    />,
  ];
};

const templateActiveTab = (
  route: TemplateDetailRoute,
  model: Model,
  send: Send<Message>,
  locale: PageContext["locale"],
  slug: TemplateDetailRoute["ws"],
  loaded: typeof TemplatesData.Type | undefined,
  existing: TemplateViewData | null,
  runsPage: RunsPage | undefined,
): Markup => {
  if (route._tag === "TemplateNew") return renderTemplateForm(send, locale, model, loaded, true);
  switch (route.tab) {
    case "schedule":
      if (
        Arr.some(
          pendingFor(model.pending, route.id),
          (edit) => edit.kind === "templates.removeSchedule",
        )
      )
        return <Banner text={txt(locale, "removalPending")} tone="info" />;
      return renderScheduleTab(send, locale, model, existing);
    case "runs":
      return (
        <div class={ui.stack}>
          <CachedReadNotice locale={locale} confirmedAt={runsPage?.confirmedAt ?? null} />
          {renderRunsTab(send, locale, slug, model)}
        </div>
      );
    case "template":
      return renderTemplateForm(send, locale, model, loaded, false);
  }
};

const renderTemplateDetailPage = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  workspace: NonNullable<PageContext["workspace"]>,
  loaded: typeof TemplatesData.Type | undefined,
): Markup => {
  const { locale } = ctx;
  const route = model.route;
  if (route._tag === "Templates") return renderTemplateList(send, locale, model, workspace, loaded);
  const isNew = route._tag === "TemplateNew";
  const existing = loaded?.activeTemplate ?? null;
  const runsPage = Remote.dataOf(model.runs);
  const tabBar = templateTabBar(route, locale, workspace.slug, runsPage);
  const activeTab = templateActiveTab(
    route,
    model,
    send,
    locale,
    workspace.slug,
    loaded,
    existing,
    runsPage,
  );
  const pageTitle = isNew
    ? txt(locale, "newTemplate")
    : model.name === ""
      ? txt(locale, "listTitle")
      : model.name;

  return (
    <Page>
      <PageHeader
        title={pageTitle}
        actions={[
          <LinkButton
            label={txt(locale, "backToList")}
            href={href({ _tag: "Templates", ws: workspace.slug })}
            variant="ghost"
          />,
        ]}
      />
      {model.formError !== null && <Banner text={model.formError} tone="error" />}
      {route._tag === "Template" && (
        <PendingBadge edits={pendingFor(model.pending, route.id)} {...pendingLabels(locale)} />
      )}
      {tabBar}
      <fieldset class="m-0 min-w-0 border-0 p-0" disabled={awaitingFormData(model)}>
        {activeTab}
      </fieldset>
      {renderArchiveDialog(model, send, locale)}
    </Page>
  );
};

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const workspace = ctx.workspace;
  if (workspace === null) {
    return (
      <Page>
        <Banner text={sharedCopy(ctx.locale, "noWorkspace")} tone="error" />
      </Page>
    );
  }
  if (model.data._tag === "Failed") {
    return renderTemplatesFailure(send, ctx.locale, model.data.failure);
  }
  const loaded = Remote.dataOf(model.data);
  if (model.pendingDestination !== null) {
    return (
      <Page>
        <SkeletonTemplateCards cards={3} />
      </Page>
    );
  }
  if (model.route._tag === "Templates") {
    return renderTemplateList(send, ctx.locale, model, workspace, loaded);
  }
  return renderTemplateDetailPage(model, ctx, send, workspace, loaded);
};
const awaitingFormData = ({ data, route, cacheRefresh }: Model) =>
  (data._tag === "Refreshing" && !cacheRefresh) ||
  (data._tag === "Loading" &&
    (route._tag === "Template" || (route._tag === "TemplateNew" && route.from !== undefined)));

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);

const templateOutbox = (workspaceId: WorkspaceId) =>
  LocalStore.pipe(
    Effect.map((store) =>
      store.changes.pipe(
        Stream.filter(isWorkspaceOutboxChange(workspaceId)),
        Stream.merge(Stream.succeed(null)),
        Stream.mapEffect(() => Effect.option(store.outbox({ _tag: "Workspace", workspaceId }))),
        Stream.filter(Option.isSome),
        Stream.map(({ value }) => readTemplateOutboxMessage(value)),
      ),
    ),
    Stream.unwrap,
  );

const isWorkspaceOutboxChange =
  (workspaceId: WorkspaceId) =>
  (change: {
    readonly _tag: string;
    readonly scope?: { readonly _tag: string; readonly workspaceId?: string };
  }) =>
    change._tag === "Outbox" &&
    change.scope?._tag === "Workspace" &&
    change.scope.workspaceId === workspaceId;

const readTemplateOutboxMessage = (
  intents: ReadonlyArray<Parameters<typeof pendingEdits>[0][number]>,
) =>
  Message.ReadTemplateOutbox({
    pending: pendingEdits(
      Arr.filter(intents, (intent) => Str.startsWith(intent.kind, "templates.")),
    ),
  });

export const subscriptions = ({ workspace, route }: PageContext) =>
  workspace === null
    ? []
    : [
        // Every route starts with a fresh page model, even within the same workspace.
        Subscription.make(
          "templates-outbox",
          [workspace.id, href(route)] as const,
          ([workspaceId]) => templateOutbox(workspaceId),
        ),
        Subscription.make("templates-cache", workspace.id, (workspaceId) =>
          Stream.map(localCacheChanges(workspaceId, CachedCollection.literals), () =>
            Message.CacheChanged(),
          ),
        ),
      ];

const renderArchiveDialog = (model: Model, send: Send<Message>, locale: PageContext["locale"]) =>
  model.archiveDialogOpen
    ? [
        <Dialog
          id="dlg-archive-template"
          title={txt(locale, "archiveDialogTitle")}
          alert={true}
          onClose={send(Message.ClosedArchiveDialog())}
          body={[<p>{txt(locale, "archiveDialogBody")}</p>]}
          actions={[
            <Button
              label={sharedCopy(locale, "cancel")}
              onClick={send(Message.ClosedArchiveDialog())}
            />,
            <Button
              label={txt(locale, "archiveConfirm")}
              onClick={send(Message.ConfirmedArchive())}
              variant="danger"
              busy={model.busy}
            />,
          ]}
        />,
      ]
    : [];

const renderTemplatesFailure = (
  send: Send<Message>,
  locale: PageContext["locale"],
  failure: Failure,
) => (
  <Page>
    <PageHeader title={txt(locale, "listTitle")} />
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

const renderTemplateList = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  ws: NonNullable<PageContext["workspace"]>,
  loaded: typeof TemplatesData.Type | undefined,
) => {
  const slug = ws.slug;
  const templates = loaded?.templates ?? [];
  const pausedTemplates = Arr.filter(templates, (tpl) => tpl.schedule?.paused === true);

  return (
    <Page>
      <PageHeader
        title={txt(locale, "listTitle")}
        subtitle={txt(locale, "listSubtitle")}
        actions={[
          <LinkButton
            label={txt(locale, "newTemplate")}
            href={href({ _tag: "TemplateNew", ws: slug, tab: "template" })}
            variant="primary"
          />,
        ]}
      />
      <PendingBadge
        edits={pendingCreates(model.pending, "templates.create")}
        {...pendingLabels(locale)}
      />
      {renderTemplateUseError(model, send, ws, locale)}
      {pausedTemplates.length > 0 && (
        <Banner
          text={txt(locale, "attentionBanner", { count: pausedTemplates.length })}
          tone="error"
        />
      )}
      {loaded === undefined ? (
        <SkeletonTemplateCards cards={3} />
      ) : templates.length === 0 ? (
        <EmptyState
          title={txt(locale, "emptyTitle")}
          body={txt(locale, "emptyBody")}
          action={
            <LinkButton
              label={txt(locale, "newTemplate")}
              href={href({ _tag: "TemplateNew", ws: slug, tab: "template" })}
              variant="primary"
            />
          }
        />
      ) : (
        <div class="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-4">
          {Arr.map(templates, (tpl) => renderTemplateCard(send, locale, model, ws, loaded, tpl))}
        </div>
      )}
    </Page>
  );
};

const renderTemplateCard = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  ws: NonNullable<PageContext["workspace"]>,
  loaded: typeof TemplatesData.Type,
  tpl: TemplateViewData,
) => {
  const slug = ws.slug;
  const contactName =
    Arr.findFirst(loaded.contacts, (c) => c.id === tpl.input.contact).pipe(Option.getOrUndefined)
      ?.name ?? "—";
  const sched = tpl.schedule;
  const schedBadge = scheduleBadge(sched, locale);

  return (
    <Card data-entity-row="true">
      <div class="flex flex-col gap-3">
        <div class={ui.spread}>
          <strong>{tpl.name}</strong>
          <PendingBadge edits={pendingFor(model.pending, tpl.id)} {...pendingLabels(locale)} />
          <div class={ui.row}>{[kindBadge(locale, tpl.input.kind), schedBadge]}</div>
        </div>
        <span class={cn(ui.small, ui.muted)}>{contactName}</span>
        {sched !== null && sched.nextOccurrence !== null && (
          <span class={cn(ui.small, ui.num)}>
            {txt(locale, "nextRun", {
              date: fmtDate(locale, sched.nextOccurrence),
            })}
          </span>
        )}
        {renderPausedSchedule(sched, send, locale, tpl, model)}
        <div class={ui.row}>
          <Button
            label={txt(locale, "useDraft")}
            onClick={send(Message.ClickedUseTemplate({ templateId: tpl.id }))}
            disabled={
              !canRole(ws.role, "document.draft") ||
              (model.pendingUse !== null && model.pendingUse.templateId !== tpl.id)
            }
            variant="primary"
            small={true}
            busy={model.busy}
          />
          <LinkButton
            data-row-primary="true"
            label={txt(locale, "openTemplate")}
            href={href({ _tag: "Template", ws: slug, id: tpl.id, tab: "template" })}
            small={true}
          />
        </div>
      </div>
    </Card>
  );
};

const scheduleBadge = (sched: TemplateViewData["schedule"], locale: PageContext["locale"]) =>
  sched === null ? (
    <Badge label={txt(locale, "scheduleNone")} tone="outline" />
  ) : sched.paused ? (
    <Badge label={txt(locale, "schedulePaused")} tone="error" />
  ) : sched.nextOccurrence === null ? (
    <Badge label={txt(locale, "scheduleEnded")} tone="neutral" />
  ) : (
    <Badge label={txt(locale, "scheduleActive")} tone="paid" />
  );

const renderPausedSchedule = (
  sched: TemplateViewData["schedule"],
  send: Send<Message>,
  locale: PageContext["locale"],
  tpl: TemplateViewData,
  model: Model,
) =>
  sched?.paused === true
    ? [
        <Banner
          text={txt(locale, "pausedAlert", {
            reason: sched.pausedReason ?? sched.pausedError ?? "error",
          })}
          tone="error"
          action={
            <Button
              label={txt(locale, "resumeSchedule")}
              onClick={send(Message.ClickedResumeSchedule({ templateId: tpl.id }))}
              small={true}
              busy={model.busy}
            />
          }
        />,
      ]
    : [];

const renderTemplateUseError = (
  model: Model,
  send: Send<Message>,
  ws: NonNullable<PageContext["workspace"]>,
  locale: PageContext["locale"],
) =>
  model.formError === null
    ? []
    : [
        <Banner
          text={model.formError}
          tone="error"
          action={
            model.pendingUse !== null && canRole(ws.role, "document.draft") ? (
              <Button
                label={sharedCopy(locale, "retry")}
                onClick={send(
                  Message.ClickedUseTemplate({
                    templateId: model.pendingUse.templateId,
                  }),
                )}
                small={true}
              />
            ) : undefined
          }
        />,
      ];

const templateFormMode = (
  loaded: typeof TemplatesData.Type | undefined,
  model: Model,
  isNew: boolean,
) => {
  if (isNew) return { hasActiveSchedule: false, autosaves: false };
  const existingId = model.route._tag === "Template" ? model.route.id : null;
  const existing =
    loaded === undefined || existingId === null
      ? null
      : Option.getOrNull(Arr.findFirst(loaded.templates, (tpl) => tpl.id === existingId));
  const hasActiveSchedule = existing?.schedule !== null && existing?.schedule?.paused === false;
  return { hasActiveSchedule, autosaves: !hasActiveSchedule };
};

const templateFormFooter = (
  send: Send<Message>,
  locale: PageContext["locale"],
  t: ReturnType<typeof translator>,
  busy: boolean,
  isNew: boolean,
  hasActiveSchedule: boolean,
) => (
  <CardActions
    start={
      isNew ? undefined : (
        <Button
          label={txt(locale, "archiveTemplate")}
          onClick={send(Message.OpenedArchiveDialog())}
          variant="danger"
        />
      )
    }
  >
    {(isNew || hasActiveSchedule) && (
      <Button
        label={isNew ? t.t("common.action.create") : t.t("common.action.saveChanges")}
        onClick={send(Message.SubmittedTemplate())}
        variant="primary"
        busy={busy}
      />
    )}
  </CardActions>
);

const templateVatOptions = (
  t: ReturnType<typeof translator>,
): ReadonlyArray<{ readonly value: VatTreatment; readonly label: string }> => [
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
];

const templateLineRow = (
  send: Send<Message>,
  locale: PageContext["locale"],
  vatOptions: ReadonlyArray<{ readonly value: VatTreatment; readonly label: string }>,
  line: Model["lines"][number],
) => (
  <div
    key={line.key}
    class="grid grid-cols-2 items-start gap-2 border-b border-outline-variant py-2.5 last:border-b-0 @[760px]:grid-cols-[minmax(0,2.2fr)_76px_76px_110px_140px_auto]"
  >
    <TextField
      id={`tl-desc-${line.key}`}
      label={txt(locale, "lineDesc")}
      value={line.description}
      onInput={(value) => send(Message.UpdatedLine({ key: line.key, field: "description", value }))}
    />
    <TextField
      id={`tl-qty-${line.key}`}
      label={txt(locale, "lineQty")}
      value={line.quantity}
      onInput={(value) => send(Message.UpdatedLine({ key: line.key, field: "quantity", value }))}
      mono={true}
    />
    <TextField
      id={`tl-unit-${line.key}`}
      label={txt(locale, "lineUnit")}
      value={line.unit}
      onInput={(value) => send(Message.UpdatedLine({ key: line.key, field: "unit", value }))}
    />
    <TextField
      id={`tl-price-${line.key}`}
      label={txt(locale, "linePrice")}
      value={line.unitPrice}
      onInput={(value) => send(Message.UpdatedLine({ key: line.key, field: "unitPrice", value }))}
      mono={true}
    />
    <SelectField
      id={`tl-vat-${line.key}`}
      label={txt(locale, "lineVat")}
      value={line.vat}
      onChange={(value) =>
        Arr.some(vatOptions, (option) => option.value === value)
          ? send(Message.UpdatedLine({ key: line.key, field: "vat", value }))
          : undefined
      }
      options={vatOptions}
    />
    <div class="flex items-center gap-1 pt-5.5">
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

const renderTemplateForm = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  loaded: typeof TemplatesData.Type | undefined,
  isNew: boolean,
) => {
  const t = translator(locale);
  const { hasActiveSchedule, autosaves } = templateFormMode(loaded, model, isNew);
  const vatOptions = templateVatOptions(t);
  return (
    <Card>
      <div
        class={ui.stack}
        use={(el) => (autosaves ? el.on("focusout", send(Message.BlurredTemplateForm())) : el)}
      >
        {[
          <div class={ui.formGrid}>
            <TextField
              id="tpl-name"
              label={txt(locale, "nameLabel")}
              value={model.name}
              onInput={(value) => send(Message.ChangedName({ value }))}
              required={true}
            />
            <SelectField
              id="tpl-kind"
              label={txt(locale, "kindLabel")}
              value={model.kind}
              onChange={(value) =>
                value === "invoice" || value === "proforma"
                  ? send(Message.ChangedKind({ value }))
                  : undefined
              }
              options={[
                {
                  value: "invoice",
                  label: textOf(t, I18n.enumText({ name: "documentKind", value: "invoice" })),
                },
                {
                  value: "proforma",
                  label: textOf(t, I18n.enumText({ name: "documentKind", value: "proforma" })),
                },
              ]}
            />
            <SelectField
              id="tpl-contact"
              label={txt(locale, "contactLabel")}
              value={model.contactId}
              onChange={(value) => send(Message.ChangedContact({ value }))}
              options={[
                { value: "", label: txt(locale, "contactPlaceholder") },
                ...Arr.map(loaded?.contacts ?? [], (c) => ({ value: c.id, label: c.name })),
              ]}
            />
            <SelectField
              id="tpl-currency"
              label={txt(locale, "currencyLabel")}
              value={model.currency}
              onChange={(value) =>
                isIsoCurrencyCode(value) ? send(Message.ChangedCurrency({ value })) : undefined
              }
              options={ISO_CURRENCY_OPTIONS}
              searchable={true}
              searchPlaceholder={t.t("common.action.search")}
              emptyText={t.t("common.state.noMatches")}
            />
            <TextField
              id="tpl-due-days"
              label={txt(locale, "dueDaysLabel")}
              type="number"
              value={model.dueDays}
              onInput={(value) => send(Message.ChangedDueDays({ value }))}
              mono={true}
            />
            <SelectField
              id="tpl-pm"
              label={txt(locale, "paymentMethodLabel")}
              value={model.paymentMethod}
              onChange={(value) =>
                Schema.is(PaymentMethod)(value)
                  ? send(Message.ChangedPaymentMethod({ value }))
                  : undefined
              }
              options={[
                {
                  value: "bank_transfer",
                  label: textOf(
                    t,
                    I18n.enumText({ name: "paymentMethod", value: "bank_transfer" }),
                  ),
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
          </div>,
          <Checkbox
            id="tpl-incl-vat"
            label={txt(locale, "pricesIncludeVat")}
            checked={model.pricesIncludeVat}
            onToggle={(checked) => send(Message.ToggledPricesIncludeVat({ checked }))}
          />,
          <Separator />,
          <CardTitle
            title={txt(locale, "linesTitle")}
            actions={[
              <Button
                label={txt(locale, "addLine")}
                onClick={send(Message.AddedLine())}
                small={true}
              />,
            ]}
          />,
          ...Arr.map(model.lines, (line) => templateLineRow(send, locale, vatOptions, line)),
          <TextArea
            id="tpl-note"
            label={txt(locale, "noteLabel")}
            value={model.note}
            onInput={(value) => send(Message.ChangedNote({ value }))}
          />,
          autosaves ? (
            <AutosaveStatus
              state={model.templateAutosave}
              locale={locale}
              onRetry={send(Message.ClickedRetryTemplateAutosave())}
              onReload={send(Message.ClickedReloadTemplateAutosave())}
            />
          ) : null,
          templateFormFooter(send, locale, t, model.busy, isNew, hasActiveSchedule),
        ]}
      </div>
    </Card>
  );
};

const scheduleTabFooter = (
  send: Send<Message>,
  locale: PageContext["locale"],
  busy: boolean,
  hasSchedule: boolean,
) => (
  <CardActions
    start={
      hasSchedule ? (
        <Button
          label={txt(locale, "removeSchedule")}
          onClick={send(Message.ClickedRemoveSchedule())}
          variant="danger"
          busy={busy}
        />
      ) : undefined
    }
  >
    {!hasSchedule && (
      <Button
        label={txt(locale, "saveSchedule")}
        onClick={send(Message.SubmittedSchedule())}
        variant="primary"
        busy={busy}
      />
    )}
  </CardActions>
);

const renderScheduleTab = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  existing: TemplateViewData | null,
) => {
  if (existing === null) {
    return <Banner text={txt(locale, "saveFirstForSchedule")} tone="info" />;
  }
  const t = translator(locale);
  return (
    <Card>
      <CardTitle title={txt(locale, "scheduleTitle")} />
      {existing.schedule?.paused === true && (
        <Banner
          text={txt(locale, "pausedAlert", {
            reason: existing.schedule.pausedReason ?? existing.schedule.pausedError ?? "error",
          })}
          tone="error"
          action={
            <Button
              label={txt(locale, "resumeSchedule")}
              onClick={send(Message.ClickedResumeSchedule({ templateId: existing.id }))}
              variant="primary"
              small={true}
              busy={model.busy}
            />
          }
        />
      )}
      <div
        class={ui.stack}
        use={(el) =>
          existing.schedule !== null ? el.on("focusout", send(Message.BlurredScheduleForm())) : el
        }
      >
        <div class="grid grid-cols-[110px_1fr] items-end gap-2.5">
          <TextField
            id="sched-count"
            label={txt(locale, "cadenceCount")}
            type="number"
            value={model.cadenceCount}
            onInput={(value) => send(Message.ChangedCadenceCount({ value }))}
            mono={true}
          />
          <SelectField
            id="sched-unit"
            label={txt(locale, "cadenceUnit")}
            value={model.cadenceUnit}
            onChange={(value) =>
              value === "weeks" || value === "months" || value === "years"
                ? send(Message.ChangedCadenceUnit({ value }))
                : undefined
            }
            options={[
              {
                value: "weeks",
                label: textOf(t, I18n.enumText({ name: "cadenceUnit", value: "weeks" })),
              },
              {
                value: "months",
                label: textOf(t, I18n.enumText({ name: "cadenceUnit", value: "months" })),
              },
              {
                value: "years",
                label: textOf(t, I18n.enumText({ name: "cadenceUnit", value: "years" })),
              },
            ]}
          />
        </div>
        <div class={ui.formGrid}>
          <TextField
            id="sched-start"
            label={txt(locale, "startOn")}
            type="date"
            value={model.startOn}
            onInput={(value) => send(Message.ChangedStartOn({ value }))}
          />
          <TextField
            id="sched-end"
            label={txt(locale, "endOn")}
            type="date"
            value={model.endOn}
            onInput={(value) => send(Message.ChangedEndOn({ value }))}
          />
          <SelectField
            id="sched-issue-as"
            label={txt(locale, "issueAs")}
            value={model.issueAs}
            onChange={(value) =>
              value === "invoice" || value === "proforma"
                ? send(Message.ChangedIssueAs({ value }))
                : undefined
            }
            options={[
              {
                value: "invoice",
                label: textOf(t, I18n.enumText({ name: "issueAs", value: "invoice" })),
              },
              {
                value: "proforma",
                label: textOf(t, I18n.enumText({ name: "issueAs", value: "proforma" })),
              },
            ]}
          />
        </div>
        <Checkbox
          id="sched-autosend"
          label={txt(locale, "autoSend")}
          checked={model.autoSend}
          onToggle={(checked) => send(Message.ToggledAutoSend({ checked }))}
        />
        {existing.schedule !== null && (
          <AutosaveStatus
            state={model.scheduleAutosave}
            locale={locale}
            onRetry={send(Message.ClickedRetryScheduleAutosave())}
            onReload={send(Message.ClickedReloadScheduleAutosave())}
          />
        )}
      </div>
      {scheduleTabFooter(send, locale, model.busy, existing.schedule !== null)}
    </Card>
  );
};

const renderRunsTab = (
  send: Send<Message>,
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  model: Model,
) => (
  <Card>
    <CardTitle title={txt(locale, "runsTitle")} />
    {renderRunsBody(send, locale, slug, model)}
  </Card>
);

const renderRunsBody = (
  send: Send<Message>,
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  model: Model,
): Markup => {
  const runs = model.runs;
  if (runs._tag === "Failed") {
    return (
      <Banner
        text={textOf(translator(locale), runs.failure.text)}
        tone="error"
        action={
          <Button
            label={sharedCopy(locale, "retry")}
            onClick={send(Message.ClickedRetryRuns())}
            small={true}
          />
        }
      />
    );
  }
  if (runs._tag === "Idle" || runs._tag === "Loading") {
    return <SkeletonTable headers={runHeaders(locale)} rows={4} />;
  }
  if (runs.data.items.length === 0) return <EmptyState title={txt(locale, "runsEmpty")} />;
  return (
    <div class="flex flex-col gap-3">
      {renderRunsTable(
        locale,
        slug,
        Option.getOrNull(runsTemplateId(model.route)),
        runs.data.items,
      )}
      {runs.data.nextCursor !== null && (
        <div class="flex justify-end">
          <Button
            label={txt(locale, "runsLoadMore")}
            onClick={send(Message.ClickedLoadMoreRuns())}
            busy={model.runsLoadingMore}
          />
        </div>
      )}
    </div>
  );
};

const runHeaders = (locale: PageContext["locale"]): ReadonlyArray<SkeletonHeader> => [
  txt(locale, "runColOccurrence"),
  txt(locale, "runColOutcome"),
  txt(locale, "runColFinished"),
  txt(locale, "runColDocument"),
  txt(locale, "runColDelivery"),
  txt(locale, "runColFailure"),
];

const renderRunFailure = (
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  templateId: TemplateId | null,
  failure: string | null,
): Markup | string => {
  if (failure === null) return "—";
  if (failure === "vat.not_allowed_for_regime") {
    const t = translator(locale);
    return (
      <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span>{t.t("issue.vat.not_allowed_for_regime")}</span>
        {templateId !== null && (
          <a
            class="font-medium text-primary underline underline-offset-2 hover:opacity-80"
            href={href({ _tag: "Template", ws: slug, id: templateId, tab: "template" })}
          >
            {txt(locale, "runEditTemplate")}
          </a>
        )}
      </div>
    );
  }
  return <Mono value={failure} />;
};

const renderRunsTable = (
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  templateId: TemplateId | null,
  runs: ReadonlyArray<RecurringRunView>,
) => {
  const t = translator(locale);
  return (
    <Table<RecurringRunView>
      caption={txt(locale, "runsCaption")}
      rows={runs}
      rowKey={(r) => `${r.occurrence}-${r.at}`}
      columns={[
        {
          header: txt(locale, "runColOccurrence"),
          numeric: true,
          cell: (r) => fmtDate(locale, r.occurrence),
        },
        {
          header: txt(locale, "runColOutcome"),
          cell: (r) => (
            <Badge
              label={textOf(t, I18n.enumText({ name: "scheduleRunOutcome", value: r.outcome }))}
              tone={r.outcome === "issued" ? "paid" : r.outcome === "failed" ? "error" : "outline"}
            />
          ),
        },
        {
          header: txt(locale, "runColFinished"),
          numeric: true,
          cell: (r) => fmtDateTime(locale, r.at),
        },
        {
          header: txt(locale, "runColDocument"),
          cell: (r) =>
            r.document === null ? (
              "—"
            ) : (
              <a
                data-row-primary="true"
                class="font-medium no-underline hover:underline"
                href={href({ _tag: "Document", ws: slug, id: r.document.id, tab: "preview" })}
              >
                <Mono value={r.document.number} />
              </a>
            ),
        },
        {
          header: txt(locale, "runColDelivery"),
          cell: (r) =>
            r.delivery === null ? (
              "—"
            ) : (
              <Badge
                label={textOf(
                  t,
                  I18n.enumText({ name: "deliveryStatus", value: r.delivery.status }),
                )}
                tone="outline"
              />
            ),
        },
        {
          header: txt(locale, "runColFailure"),
          cell: (r) => renderRunFailure(locale, slug, templateId, r.failure),
        },
      ]}
    />
  );
};
