/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Subscription, UiSchema, View } from "@effect/ui";
import { BrowseCard, RefreshResult } from "@kvitbit/api-contract";
/**
 * Contacts screen (Screen 15, routes `Contacts` | `Contact`).
 * - List with live search, role filters (customer/supplier), archived toggle, zero-CLS shimmer
 * - Detail with billing/VAT particulars, override defaults chain (Document -> Contact -> Workspace),
 *   linked document & expense history, Refresh from ARES, New invoice shortcut, Archive
 * - Create/Edit form with IČO-first ARES lookup, duplicate IČO handling, billing emails list,
 *   and per-field billing override editor
 */
import {
  AddressBookId,
  type ContactDefaults,
  ContactId,
  ContactInput,
  type ContactView,
  CurrencyCode,
  DocumentId,
  ExpenseId,
  PaymentMethod,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import type { Action, Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, I18n, ViewModels } from "@kvitbit/ui-port";
import { Autosave, type AutosaveInput, importCopy } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import * as Struct from "effect/Struct";
import { cachedGet, cachedList, Failure, queuedWrite, request } from "../../app/api";
import {
  AutosaveModel,
  AutosaveOutcome,
  autosaveCommands,
  autosaveGate,
  autosaveHandlers,
} from "../../app/autosave";
import { AutosaveStatus } from "../../app/autosave-view";
import type { PageCommand } from "../../app/commands";
import { EditReviewFlow, ReviewAction, ReviewState } from "../../app/edit-review";
import { InlineReview } from "../../app/edit-review-view";
import { copy, textOf, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import { localCacheChanges } from "../../app/local-cache-subscription";
import { localeOptions } from "../../app/locales";
import {
  canManageWorkspaceSettings,
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import { PendingEdit, pendingCreates, pendingFor, pendingLabels } from "../../app/pending";
import * as Remote from "../../app/remote";
import { applyFormChanges, encodeForm } from "../../app/review-form";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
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
  Page,
  PageHeader,
  PendingBadge,
  SearchInput,
  SelectField,
  SkeletonTable,
  Table,
  TextArea,
  TextField,
  ToggleChip,
} from "../../ui/kit";
import {
  SkeletonContactDetail,
  SkeletonContactEditor,
  SkeletonPageHeader,
} from "../../ui/skeletons";
import { cn, ui } from "../../ui/styles";
import { canOpenImport, importHref } from "../import/access";
import {
  apiCommand,
  ContactRecord,
  type ContactRoleLiteral,
  CURRENCY_SELECT_OPTIONS,
  canWrite,
  dateText,
  decimalToString,
  ExpenseSummaryRecord,
  enumLabel,
  moneyText,
  newIdempotencyKey,
  normalizeContact,
  normalizeExpenseSummary,
  normalizeOptionalText,
  optInt,
  PAYMENT_METHODS,
  settlementTone,
  textOrEmpty,
  toDomainContactDefaults,
  trimToNull,
} from "./shared";

export const Route = Schema.Union([RouteCases.Contacts, RouteCases.ContactNew, RouteCases.Contact]);
export type Route = typeof Route.Type;

const tLocal = copy({
  cs: {
    colName: "Název",
    colRoles: "Role",
    colIds: "IČO / DIČ",
    colLocation: "Sídlo",
    colEmail: "Fakturační e-mail",
    allRoles: "Vše",
    customers: "Odběratelé",
    suppliers: "Dodavatelé",
    legalForm: "Právní forma",
    registrySynced: "Načteno z ARES",
    backToList: "Zpět na kontakty",
    archiveTitle: "Archivovat kontakt?",
    archiveBody:
      "Kontakt {name} se skryje z aktivního výběru. Vystavené doklady zůstanou nedotčeny.",
    noDocuments: "Pro tento kontakt zatím nejsou žádné doklady.",
    noExpenses: "Pro tento kontakt zatím nejsou žádné náklady.",
    docNumber: "Číslo",
    docDate: "Datum",
    docTotal: "Celkem",
    docStatus: "Stav",
    nameRequired: "Zadejte název kontaktu.",
    roleRequired: "Vyberte alespoň jednu roli (odběratel nebo dodavatel).",
    icoInvalid: "Zadejte platné 8místné IČO.",
    aresFound: "Údaje načteny z ARES.",
    staleNotice: "Kontakt byl mezitím upraven. Načtěte aktuální verzi.",
    pendingBlocksEdit:
      "Kontakt má změny čekající na synchronizaci. Upravte ho až po jejich odeslání.",
    overrideClear: "Výchozí prostoru",
    daysUnit: "{days} dní",
    remindersDisabled: "Vypnuto",
    remindersCustom: "Po {offsets} dnech",
    remindersInherit: "Dle prostoru (7, 14 dní)",
    reminderOffsetsPlaceholder: "např. 7, 14, 30",
    countLabel: "{count} kontaktů",
    browseBooks: "Procházet adresáře",
    activeBook: "Adresář pracovního prostoru",
    noBooks: "Žádné dostupné adresáře",
    noCards: "Adresář neobsahuje žádné kontakty",
    moreCards: "Načíst další kontakty",
    allCardsLoaded: "Všechny kontakty načteny",
    adoptCard: "Přidat kontakt",
    adoptedCard: "Otevřít kontakt",
    refreshSource: "Aktualizovat z adresáře",
    source: "Zdroj: externí adresář",
    updated: "Kontakt byl aktualizován.",
    not_modified: "Kontakt je aktuální.",
    missing: "Kontakt ve zdrojovém adresáři chybí.",
    pendingNew: "Nové kontakty čekající na synchronizaci: {count}",
    archivedBadge: "Archivovaný",
    emailDocSubjectLabel: "Předmět e-mailu dokladu",
    emailDocBodyLabel: "Text e-mailu dokladu",
    emailRemSubjectLabel: "Předmět e-mailu upomínky",
    emailRemBodyLabel: "Text e-mailu upomínky",
    advancedOverrides: "Pokročilé fakturační a e-mailové předvolby",
  },
  en: {
    colName: "Name",
    colRoles: "Roles",
    colIds: "IČO / VAT ID",
    colLocation: "Location",
    colEmail: "Billing email",
    allRoles: "All",
    customers: "Customers",
    suppliers: "Suppliers",
    legalForm: "Legal form",
    registrySynced: "Synced from ARES",
    backToList: "Back to contacts",
    archiveTitle: "Archive contact?",
    archiveBody: "{name} will be hidden from active pickers. Existing documents remain intact.",
    noDocuments: "No documents for this contact yet.",
    noExpenses: "No expenses for this contact yet.",
    docNumber: "Number",
    docDate: "Date",
    docTotal: "Total",
    docStatus: "Status",
    nameRequired: "Enter a contact name.",
    roleRequired: "Select at least one role (customer or supplier).",
    icoInvalid: "Enter a valid 8-digit Czech IČO.",
    aresFound: "Particulars loaded from ARES.",
    staleNotice: "This contact changed elsewhere. Reload to get the latest version.",
    pendingBlocksEdit: "This contact has changes waiting to sync. Edit it after they are sent.",
    overrideClear: "Use workspace default",
    daysUnit: "{days} days",
    remindersDisabled: "Disabled",
    remindersCustom: "After {offsets} days",
    remindersInherit: "Workspace default (7, 14 days)",
    reminderOffsetsPlaceholder: "e.g. 7, 14, 30",
    countLabel: "{count} contacts",
    browseBooks: "Browse address books",
    activeBook: "Workspace address book",
    noBooks: "No address books available",
    noCards: "This address book is empty",
    moreCards: "Load more contacts",
    allCardsLoaded: "All contacts loaded",
    adoptCard: "Add contact",
    adoptedCard: "Open contact",
    refreshSource: "Refresh from address book",
    source: "Source: external address book",
    updated: "Contact updated.",
    not_modified: "Contact is up to date.",
    missing: "The contact is missing from its source address book.",
    pendingNew: "New contacts waiting to sync: {count}",
    archivedBadge: "Archived",
    emailDocSubjectLabel: "Document email subject",
    emailDocBodyLabel: "Document email text",
    emailRemSubjectLabel: "Reminder email subject",
    emailRemBodyLabel: "Reminder email text",
    advancedOverrides: "Advanced billing and email overrides",
  },
  pl: {
    pendingBlocksEdit:
      "Ten kontakt ma zmiany oczekujące na synchronizację. Edytuj go po ich wysłaniu.",
    colName: "Nazwa",
    colRoles: "Role",
    colIds: "IČO / DIČ",
    colLocation: "Siedziba",
    colEmail: "E-mail do faktur",
    allRoles: "Wszystkie",
    customers: "Klienci",
    suppliers: "Dostawcy",
    legalForm: "Forma prawna",
    registrySynced: "Zsynchronizowano z ARES",
    backToList: "Wróć do kontaktów",
    archiveTitle: "Zarchiwizować kontakt?",
    archiveBody: "Kontakt {name} zniknie z list wyboru. Istniejące dokumenty pozostaną bez zmian.",
    noDocuments: "Ten kontakt nie ma jeszcze dokumentów.",
    noExpenses: "Ten kontakt nie ma jeszcze wydatków.",
    docNumber: "Numer",
    docDate: "Data",
    docTotal: "Razem",
    docStatus: "Status",
    nameRequired: "Podaj nazwę kontaktu.",
    roleRequired: "Wybierz co najmniej jedną rolę (klient lub dostawca).",
    icoInvalid: "Wpisz prawidłowy 8-cyfrowy czeski numer IČO.",
    aresFound: "Dane pobrano z ARES.",
    staleNotice:
      "Ten kontakt został zmieniony w innym miejscu. Wczytaj go ponownie, aby zobaczyć najnowszą wersję.",
    overrideClear: "Użyj domyślnej wartości przestrzeni",
    daysUnit: "{days} dni",
    remindersDisabled: "Wyłączone",
    remindersCustom: "Po {offsets} dniach",
    remindersInherit: "Domyślne ustawienie przestrzeni (7, 14 dni)",
    reminderOffsetsPlaceholder: "np. 7, 14, 30",
    countLabel: "Kontakty: {count}",
    browseBooks: "Przeglądaj książki adresowe",
    activeBook: "Książka adresowa przestrzeni roboczej",
    noBooks: "Brak dostępnych książek adresowych",
    noCards: "Ta książka adresowa jest pusta",
    moreCards: "Wczytaj więcej kontaktów",
    allCardsLoaded: "Wczytano wszystkie kontakty",
    adoptCard: "Dodaj kontakt",
    adoptedCard: "Otwórz kontakt",
    refreshSource: "Odśwież z książki adresowej",
    source: "Źródło: zewnętrzna książka adresowa",
    updated: "Kontakt zaktualizowany.",
    not_modified: "Kontakt jest aktualny.",
    missing: "Tego kontaktu nie ma już w źródłowej książce adresowej.",
    archivedBadge: "Zarchiwizowany",
    emailDocSubjectLabel: "Temat e-maila z dokumentem",
    emailDocBodyLabel: "Treść e-maila z dokumentem",
    emailRemSubjectLabel: "Temat e-maila z przypomnieniem",
    emailRemBodyLabel: "Treść e-maila z przypomnieniem",
    advancedOverrides: "Zaawansowane ustawienia faktur i wiadomości e-mail",
    pendingNew: "Nowe kontakty oczekujące na synchronizację: {count}",
  },
  sk: {
    pendingBlocksEdit:
      "Kontakt má zmeny čakajúce na synchronizáciu. Upravte ho až po ich odoslaní.",
    colName: "Názov",
    colRoles: "Roly",
    colIds: "IČO / IČ DPH",
    colLocation: "Sídlo",
    colEmail: "Fakturačný e-mail",
    allRoles: "Všetky",
    customers: "Odberatelia",
    suppliers: "Dodávatelia",
    legalForm: "Právna forma",
    registrySynced: "Načítané z ARES",
    backToList: "Späť na kontakty",
    archiveTitle: "Archivovať kontakt?",
    archiveBody:
      "Kontakt {name} sa skryje z aktívnych výberov. Existujúce doklady zostanú nedotknuté.",
    noDocuments: "Pre tento kontakt zatiaľ nie sú žiadne doklady.",
    noExpenses: "Pre tento kontakt zatiaľ nie sú žiadne náklady.",
    docNumber: "Číslo",
    docDate: "Dátum",
    docTotal: "Spolu",
    docStatus: "Stav",
    nameRequired: "Zadajte názov kontaktu.",
    roleRequired: "Vyberte aspoň jednu rolu (odberateľ alebo dodávateľ).",
    icoInvalid: "Zadajte platné 8-miestne české IČO.",
    aresFound: "Údaje načítané z ARES.",
    staleNotice: "Kontakt bol medzitým upravený. Načítajte aktuálnu verziu.",
    overrideClear: "Použiť predvolenú hodnotu priestoru",
    daysUnit: "{days} dní",
    remindersDisabled: "Vypnuté",
    remindersCustom: "Po {offsets} dňoch",
    remindersInherit: "Predvolená hodnota priestoru (7, 14 dní)",
    reminderOffsetsPlaceholder: "napr. 7, 14, 30",
    countLabel: "Počet kontaktov: {count}",
    browseBooks: "Prehliadať adresáre",
    activeBook: "Adresár pracovného priestoru",
    noBooks: "Žiadne dostupné adresáre",
    noCards: "Adresár neobsahuje žiadne kontakty",
    moreCards: "Načítať ďalšie kontakty",
    allCardsLoaded: "Všetky kontakty sú načítané",
    adoptCard: "Pridať kontakt",
    adoptedCard: "Otvoriť kontakt",
    refreshSource: "Aktualizovať z adresára",
    source: "Zdroj: externý adresár",
    updated: "Kontakt bol aktualizovaný.",
    not_modified: "Kontakt je aktuálny.",
    missing: "Kontakt v zdrojovom adresári chýba.",
    archivedBadge: "Archivovaný",
    emailDocSubjectLabel: "Predmet e-mailu s dokladom",
    emailDocBodyLabel: "Text e-mailu s dokladom",
    emailRemSubjectLabel: "Predmet e-mailu s upomienkou",
    emailRemBodyLabel: "Text e-mailu s upomienkou",
    advancedOverrides: "Rozšírené fakturačné a e-mailové nastavenia",
    pendingNew: "Nové kontakty čakajúce na synchronizáciu: {count}",
  },
  uk: {
    pendingBlocksEdit:
      "Цей контакт має зміни, що очікують на синхронізацію. Редагуйте його після їх надсилання.",
    colName: "Назва",
    colRoles: "Ролі",
    colIds: "IČO / DIČ",
    colLocation: "Місцезнаходження",
    colEmail: "Email для рахунків",
    allRoles: "Усі",
    customers: "Клієнти",
    suppliers: "Постачальники",
    legalForm: "Організаційно-правова форма",
    registrySynced: "Синхронізовано з ARES",
    backToList: "Назад до контактів",
    archiveTitle: "Архівувати контакт?",
    archiveBody:
      "Контакт {name} буде приховано зі списків вибору. Наявні документи залишаться без змін.",
    noDocuments: "Для цього контакту ще немає документів.",
    noExpenses: "Для цього контакту ще немає витрат.",
    docNumber: "Номер",
    docDate: "Дата",
    docTotal: "Разом",
    docStatus: "Статус",
    nameRequired: "Введіть назву контакту.",
    roleRequired: "Виберіть щонайменше одну роль (клієнт або постачальник).",
    icoInvalid: "Введіть дійсний 8-значний чеський IČO.",
    aresFound: "Реквізити завантажено з ARES.",
    staleNotice:
      "Цей контакт змінено в іншому місці. Перезавантажте, щоб отримати актуальну версію.",
    overrideClear: "Типове значення робочого простору",
    daysUnit: "{days} дн.",
    remindersDisabled: "Вимкнено",
    remindersCustom: "Через {offsets} дн.",
    remindersInherit: "Як у робочому просторі (7, 14 днів)",
    reminderOffsetsPlaceholder: "напр. 7, 14, 30",
    countLabel: "Контактів: {count}",
    browseBooks: "Переглянути адресні книги",
    activeBook: "Адресна книга робочого простору",
    noBooks: "Немає доступних адресних книг",
    noCards: "Ця адресна книга порожня",
    moreCards: "Завантажити ще контакти",
    allCardsLoaded: "Усі контакти завантажено",
    adoptCard: "Додати контакт",
    adoptedCard: "Відкрити контакт",
    refreshSource: "Оновити з адресної книги",
    source: "Джерело: зовнішня адресна книга",
    updated: "Контакт оновлено.",
    not_modified: "Контакт актуальний.",
    missing: "Контакт відсутній у вихідній адресній книзі.",
    archivedBadge: "Архівований",
    emailDocSubjectLabel: "Тема листа з документом",
    emailDocBodyLabel: "Текст листа з документом",
    emailRemSubjectLabel: "Тема листа-нагадування",
    emailRemBodyLabel: "Текст листа-нагадування",
    advancedOverrides: "Розширені налаштування рахунків і листів",
    pendingNew: "Нові контакти, що очікують на синхронізацію: {count}",
  },
  vi: {
    pendingBlocksEdit:
      "Liên hệ này có thay đổi đang chờ đồng bộ. Hãy chỉnh sửa sau khi các thay đổi được gửi đi.",
    colName: "Tên",
    colRoles: "Vai trò",
    colIds: "IČO / DIČ",
    colLocation: "Trụ sở",
    colEmail: "Email nhận hóa đơn",
    allRoles: "Tất cả",
    customers: "Khách hàng",
    suppliers: "Nhà cung cấp",
    legalForm: "Loại hình pháp lý",
    registrySynced: "Đã đồng bộ từ ARES",
    backToList: "Quay lại danh sách liên hệ",
    archiveTitle: "Lưu trữ liên hệ?",
    archiveBody: "{name} sẽ bị ẩn khỏi danh sách chọn. Các chứng từ hiện có vẫn được giữ nguyên.",
    noDocuments: "Chưa có chứng từ nào cho liên hệ này.",
    noExpenses: "Chưa có chi phí nào cho liên hệ này.",
    docNumber: "Số",
    docDate: "Ngày",
    docTotal: "Tổng cộng",
    docStatus: "Trạng thái",
    nameRequired: "Nhập tên liên hệ.",
    roleRequired: "Chọn ít nhất một vai trò (khách hàng hoặc nhà cung cấp).",
    icoInvalid: "Nhập IČO Séc hợp lệ gồm 8 chữ số.",
    aresFound: "Đã tải thông tin từ ARES.",
    staleNotice: "Liên hệ này đã được thay đổi ở nơi khác. Tải lại để xem phiên bản mới nhất.",
    overrideClear: "Dùng mặc định của không gian làm việc",
    daysUnit: "{days} ngày",
    remindersDisabled: "Đã tắt",
    remindersCustom: "Sau {offsets} ngày",
    remindersInherit: "Mặc định của không gian làm việc (7, 14 ngày)",
    reminderOffsetsPlaceholder: "vd. 7, 14, 30",
    countLabel: "{count} liên hệ",
    browseBooks: "Duyệt sổ địa chỉ",
    activeBook: "Sổ địa chỉ của không gian làm việc",
    noBooks: "Không có sổ địa chỉ nào",
    noCards: "Sổ địa chỉ này trống",
    moreCards: "Tải thêm liên hệ",
    allCardsLoaded: "Đã tải tất cả liên hệ",
    adoptCard: "Thêm liên hệ",
    adoptedCard: "Mở liên hệ",
    refreshSource: "Cập nhật từ sổ địa chỉ",
    source: "Nguồn: sổ địa chỉ bên ngoài",
    updated: "Đã cập nhật liên hệ.",
    not_modified: "Liên hệ đã là bản mới nhất.",
    missing: "Liên hệ không còn trong sổ địa chỉ nguồn.",
    archivedBadge: "Đã lưu trữ",
    emailDocSubjectLabel: "Tiêu đề email gửi chứng từ",
    emailDocBodyLabel: "Nội dung email gửi chứng từ",
    emailRemSubjectLabel: "Tiêu đề email nhắc thanh toán",
    emailRemBodyLabel: "Nội dung email nhắc thanh toán",
    advancedOverrides: "Tùy chỉnh nâng cao cho hóa đơn và email",
    pendingNew: "Liên hệ mới đang chờ đồng bộ: {count}",
  },
});

const RelatedDocumentRecord = Schema.Struct({
  id: Schema.String,
  number: Schema.NullOr(Schema.String),
  kind: Schema.String,
  status: Schema.String,
  settlement: Schema.String,
  issuedOn: Schema.NullOr(Schema.String),
  totalAmount: Schema.String,
  currency: Schema.String,
});
type RelatedDocumentRecord = typeof RelatedDocumentRecord.Type;

const ContactEditor = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  revision: Schema.NullOr(Schema.Int),
  icoLookup: Schema.String,
  aresBusy: Schema.Boolean,
  aresSeq: Schema.Int,
  aresError: Schema.NullOr(Schema.String),
  isCustomer: Schema.Boolean,
  isSupplier: Schema.Boolean,
  name: Schema.String,
  ico: Schema.String,
  dic: Schema.String,
  legalForm: Schema.String,
  street: Schema.String,
  city: Schema.String,
  postalCode: Schema.String,
  country: Schema.String,
  billingEmails: Schema.Array(Schema.String),
  phone: Schema.String,
  note: Schema.String,
  // Billing overrides (empty string = inherit from Workspace)
  currencyOverride: Schema.String,
  languageOverride: Schema.String,
  dueDaysOverride: Schema.String,
  paymentMethodOverride: Schema.String,
  defaultNoteOverride: Schema.String,
  emailDocSubject: Schema.String,
  emailDocBody: Schema.String,
  emailRemSubject: Schema.String,
  emailRemBody: Schema.String,
  reminderMode: Schema.Literals(["inherit", "disabled", "custom"]),
  reminderOffsets: Schema.String,
  /** One Idempotency-Key per create session, kept across retries of the same editor. */
  requestKey: Schema.String,
  saving: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  autosave: AutosaveModel,
});
type ContactEditor = typeof ContactEditor.Type;

const BookChoice = Schema.Struct({ id: Schema.String, name: Schema.NullOr(Schema.String) });
const ContactCard = BrowseCard.mapFields(({ uid, fn, org, emails, contactId }) => ({
  uid,
  fn,
  org,
  emails,
  contactId,
}));
type ContactCard = typeof ContactCard.Type;
const SourceOutcome = RefreshResult.fields.outcome;
const AddressBookState = Schema.Struct({
  open: Schema.Boolean,
  busy: Schema.Boolean,
  books: BookChoice.pipe(Schema.Array, Schema.NullOr),
  bookId: Schema.NullOr(Schema.String),
  cards: Schema.Array(ContactCard),
  cursor: Schema.NullOr(Schema.String),
  failure: Schema.NullOr(Failure),
  adoption: Schema.NullOr(Schema.Struct({ uid: Schema.String, key: Schema.String })),
  outcome: Schema.NullOr(SourceOutcome),
});
const initialAddressBook: typeof AddressBookState.Type = {
  open: false,
  busy: false,
  books: null,
  bookId: null,
  cards: [],
  cursor: null,
  failure: null,
  adoption: null,
  outcome: null,
};

const ArchiveDialog = Schema.Union([
  Schema.TaggedStruct("Closed", {}),
  Schema.TaggedStruct("Confirming", { busy: Schema.Boolean }),
]);
const closedArchiveDialog: typeof ArchiveDialog.Type = { _tag: "Closed" };

export const Model = Schema.Struct({
  conflict: Schema.optional(ReviewState),
  reviewEpoch: Schema.optionalKey(Schema.Int),
  reviewBaseline: Schema.optional(ContactEditor),
  route: Route,
  search: Schema.String,
  roleFilter: Schema.NullOr(Schema.Literals(["customer", "supplier"])),
  showArchived: Schema.Boolean,
  list: ContactRecord.pipe(Schema.Array, Remote.remoteSchema),
  detail: Remote.remoteSchema(ContactRecord),
  relatedDocs: RelatedDocumentRecord.pipe(Schema.Array, Remote.remoteSchema),
  relatedExpenses: ExpenseSummaryRecord.pipe(Schema.Array, Remote.remoteSchema),
  editor: Schema.NullOr(ContactEditor),
  /** Queued edits from the last list or detail read (ADR-0014 pending overlay). */
  pending: Schema.Array(PendingEdit),
  /** Queued draft edits from the related documents read. */
  relatedDocsPending: Schema.Array(PendingEdit),
  refreshingAres: Schema.Boolean,
  addressBook: AddressBookState,
  archiveDialog: ArchiveDialog,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  ReviewEdit: { action: ReviewAction },
  OpenedAddressBooks: {},
  LoadedAddressBooks: { books: Schema.Array(BookChoice) },
  RequestedCards: { bookId: Schema.String, append: Schema.Boolean },
  LoadedCards: { cards: Schema.Array(ContactCard), cursor: Schema.NullOr(Schema.String) },
  RequestedAdoption: { uid: Schema.String },
  OpenedAdoptedContact: { contactId: Schema.String },
  AdoptedCard: { contactId: Schema.String, uid: Schema.String },
  RequestedSourceRefresh: {},
  RefreshedSource: { contact: ContactRecord, outcome: SourceOutcome },
  FailedAddressBook: { failure: Failure },
  LoadedList: {
    seq: Schema.Int,
    contacts: Schema.Array(ContactRecord),
    pending: Schema.Array(PendingEdit),
  },
  FailedList: { seq: Schema.Int, failure: Failure },
  CacheChanged: { collection: Schema.Literals(["contacts", "documents", "expenses"]) },
  ChangedSearch: { value: Schema.String },
  SelectedRoleFilter: { role: Schema.NullOr(Schema.Literals(["customer", "supplier"])) },
  ToggledShowArchived: { checked: Schema.Boolean },
  ClickedRetryList: {},

  LoadedDetail: { seq: Schema.Int, contact: ContactRecord, pending: Schema.Array(PendingEdit) },
  FailedDetail: { seq: Schema.Int, failure: Failure },
  LoadedRelatedDocs: {
    seq: Schema.Int,
    docs: Schema.Array(RelatedDocumentRecord),
    pending: Schema.Array(PendingEdit),
  },
  FailedRelatedDocs: { seq: Schema.Int, failure: Failure },
  LoadedRelatedExpenses: { seq: Schema.Int, expenses: Schema.Array(ExpenseSummaryRecord) },
  FailedRelatedExpenses: { seq: Schema.Int, failure: Failure },
  ClickedRetryDetail: {},

  ClickedRefreshAres: {},
  RefreshedAres: { contact: ContactRecord },
  FailedRefreshAres: { failure: Failure },

  ChangedEditorField: {
    field: Schema.Literals([
      "icoLookup",
      "name",
      "ico",
      "dic",
      "legalForm",
      "street",
      "city",
      "postalCode",
      "country",
      "phone",
      "note",
      "currencyOverride",
      "languageOverride",
      "dueDaysOverride",
      "paymentMethodOverride",
      "defaultNoteOverride",
      "emailDocSubject",
      "emailDocBody",
      "emailRemSubject",
      "emailRemBody",
      "reminderOffsets",
    ]),
    value: Schema.String,
  },
  PastedEditorAddress: {
    street: Schema.String,
    city: Schema.String,
    postalCode: Schema.String,
    country: Schema.String,
  },
  ToggledRole: { role: Schema.Literals(["customer", "supplier"]), checked: Schema.Boolean },
  ChangedReminderMode: { mode: Schema.Literals(["inherit", "disabled", "custom"]) },
  ChangedEmail: { index: Schema.Int, value: Schema.String },
  ClickedAddEmail: {},
  ClickedRemoveEmail: { index: Schema.Int },
  ClearedOverride: {
    field: Schema.Literals([
      "currencyOverride",
      "languageOverride",
      "dueDaysOverride",
      "paymentMethodOverride",
      "defaultNoteOverride",
      "emailDocSubject",
      "emailDocBody",
      "emailRemSubject",
      "emailRemBody",
    ]),
  },
  ClickedLookupAres: {},
  LoadedAresLookup: { seq: Schema.Int, contact: ContactRecord },
  FailedAresLookup: { seq: Schema.Int, failure: Failure },

  SubmittedEditor: {},
  SavedContact: { contact: ContactRecord },
  QueuedContact: { edit: PendingEdit },
  FailedSave: { failure: Failure },
  AutosaveDue: { seq: Schema.Int },
  BlurredEditor: {},
  AutosaveConfirmed: { seq: Schema.Int, contact: ContactRecord },
  AutosaveSettled: { seq: Schema.Int, outcome: AutosaveOutcome },
  ClickedRetryAutosave: {},
  ClickedReloadAutosave: {},

  RequestedArchive: {},
  CancelledArchive: {},
  ConfirmedArchive: {},
  ArchivedContact: {},
  FailedArchive: { failure: Failure },
});
export type Message = typeof Message.Type;

// --- Commands ------------------------------------------------------------------------------------

const textQuery = (text: string) => (text === "" ? undefined : { text });

const loadListCommand = (
  workspaceId: string,
  seq: number,
  text: string,
  role: "customer" | "supplier" | null,
  policy?: "cacheFirst" | "networkFirst" | "serverOnly",
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ContactsSearch",
    cachedList(
      {
        localAll: true,
        collection: "contacts",
        workspaceId: WorkspaceId.make(workspaceId),
        policy: policy ?? "cacheFirst",
        query: { ...textQuery(Str.trim(text)), ...(role === null ? undefined : { role }) },
      },
      (pageRes, { pending }): Message =>
        Message.LoadedList({ seq, contacts: Arr.map(pageRes.items, normalizeContact), pending }),
      (failure): Message => Message.FailedList({ seq, failure }),
    ),
  );

const loadDetailCommand = (
  workspaceId: string,
  contactId: string,
  seq: number,
  policy?: "cacheFirst" | "networkFirst" | "serverOnly",
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ContactsGet",
    cachedGet(
      {
        collection: "contacts",
        workspaceId: WorkspaceId.make(workspaceId),
        id: contactId,
        policy: policy ?? "cacheFirst",
      },
      (raw, { pending }): Message =>
        Message.LoadedDetail({ seq, contact: normalizeContact(raw), pending }),
      (failure): Message => Message.FailedDetail({ seq, failure }),
    ),
  );

const RelatedDocumentFields = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  number: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  kind: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  settlement: Schema.optionalKey(Schema.String),
  dates: Schema.optionalKey(Schema.Struct({ issuedOn: Schema.optionalKey(Schema.String) })),
  totals: Schema.optionalKey(
    Schema.Struct({
      gross: Schema.optionalKey(
        Schema.Struct({
          amount: Schema.optionalKey(
            Schema.Union([Schema.String, Schema.Finite, Schema.BigDecimal]),
          ),
          currency: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
});
const decodeRelatedDocument = Schema.decodeUnknownOption(RelatedDocumentFields);

const nullIfMissing = (value: string | null | undefined): string | null => value ?? null;

const loadRelatedDocsCommand = (
  workspaceId: string,
  contactId: string,
  seq: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ContactsRelatedDocs",
    cachedList(
      {
        collection: "documents",
        workspaceId: WorkspaceId.make(workspaceId),
        query: { contact: ContactId.make(contactId), limit: 10 },
      },
      (pageRes, { pending }): Message =>
        Message.LoadedRelatedDocs({
          seq,
          pending,
          docs: Arr.map(pageRes.items, (item) => {
            const r = Option.getOrUndefined(decodeRelatedDocument(item));
            return {
              id: textOrEmpty(r?.id),
              number: nullIfMissing(r?.number),
              kind: r?.kind ?? "invoice",
              status: r?.status ?? "issued",
              settlement: r?.settlement ?? "unpaid",
              issuedOn: nullIfMissing(r?.dates?.issuedOn),
              totalAmount: decimalToString(r?.totals?.gross?.amount),
              currency: r?.totals?.gross?.currency ?? "CZK",
            };
          }),
        }),
      (failure): Message => Message.FailedRelatedDocs({ seq, failure }),
    ),
  );

const loadRelatedExpensesCommand = (
  workspaceId: string,
  contactId: string,
  seq: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ContactsRelatedExpenses",
    cachedList(
      {
        collection: "expenses",
        workspaceId: WorkspaceId.make(workspaceId),
        query: { supplierContactId: ContactId.make(contactId), limit: 25 },
      },
      (pageRes): Message =>
        Message.LoadedRelatedExpenses({
          seq,
          expenses: Arr.map(pageRes.items, normalizeExpenseSummary),
        }),
      (failure): Message => Message.FailedRelatedExpenses({ seq, failure }),
    ),
  );

const lookupAresCommand = (
  workspaceId: string,
  ico: string,
  seq: number,
  role?: ContactRoleLiteral,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ContactsLookupAres",
    request(
      (client) =>
        client.contacts.fromIco({
          params: { workspaceId: WorkspaceId.make(workspaceId) },
          payload: role === undefined ? { ico } : { ico, role },
        }),
      (raw): Message => Message.LoadedAresLookup({ seq, contact: normalizeContact(raw) }),
      (failure): Message => Message.FailedAresLookup({ seq, failure }),
    ),
  );

const refreshAresCommand = (workspaceId: string, ico: string): PageCommand<Message> =>
  apiCommand(
    Message,
    "ContactsRefreshAres",
    request(
      (client) =>
        client.contacts.fromIco({
          params: { workspaceId: WorkspaceId.make(workspaceId) },
          payload: { ico },
        }),
      (raw): Message => Message.RefreshedAres({ contact: normalizeContact(raw) }),
      (failure): Message => Message.FailedRefreshAres({ failure }),
    ),
  );

const buildEmailTextEntry = (subject: string, body: string) => {
  const s = Str.trim(subject);
  const b = Str.trim(body);
  if (s !== "" && b !== "") return { subject: s, body: b };
  if (s !== "") return { subject: s };
  if (b !== "") return { body: b };
  return undefined;
};

const buildOptionalEmailTexts = (ed: ContactEditor) => {
  const doc = buildEmailTextEntry(ed.emailDocSubject, ed.emailDocBody);
  const rem = buildEmailTextEntry(ed.emailRemSubject, ed.emailRemBody);
  if (doc === undefined && rem === undefined) return;
  const lang = I18n.isLocale(ed.languageOverride) ? ed.languageOverride : I18n.DEFAULT_LOCALE;
  if (doc !== undefined && rem !== undefined) {
    return { emailTexts: { document: { [lang]: doc }, reminder: { [lang]: rem } } };
  }
  if (doc !== undefined) return { emailTexts: { document: { [lang]: doc } } };
  return { emailTexts: { reminder: { [lang]: rem } } };
};

const reminderPolicyFromEditor = (ed: ContactEditor): ContactDefaults["reminderPolicy"] => {
  if (ed.reminderMode === "disabled") return { mode: "disabled" };
  if (ed.reminderMode !== "custom") return { mode: "inherit" };
  const offsets = Arr.filter(
    Arr.map(Str.split(ed.reminderOffsets, ","), (s) => Number(Str.trim(s))),
    (n) => Number.isInteger(n) && n >= 0,
  );
  return { mode: "custom", offsetsDays: offsets };
};

const billingOverridesFromEditor = (ed: ContactEditor) => {
  const dueDaysOpt = optInt(ed.dueDaysOverride);
  const note = Str.trim(ed.defaultNoteOverride);
  return {
    ...(ed.currencyOverride === ""
      ? undefined
      : { currency: CurrencyCode.make(ed.currencyOverride) }),
    ...(I18n.isLocale(ed.languageOverride) ? { language: ed.languageOverride } : undefined),
    ...(Option.isSome(dueDaysOpt) ? { dueDays: dueDaysOpt.value } : undefined),
    ...(Schema.is(PaymentMethod)(ed.paymentMethodOverride)
      ? { paymentMethod: ed.paymentMethodOverride }
      : undefined),
    ...(note === "" ? undefined : { defaultNote: note }),
  };
};

const contactDefaultsFromEditor = (ed: ContactEditor): ContactDefaults => ({
  ...billingOverridesFromEditor(ed),
  ...buildOptionalEmailTexts(ed),
  reminderPolicy: reminderPolicyFromEditor(ed),
});

const buildContactPayload = (ed: ContactEditor): ContactInput => {
  let roles: readonly [ContactRoleLiteral, ...Array<ContactRoleLiteral>] = ["customer"];
  if (ed.isCustomer && ed.isSupplier) {
    roles = ["customer", "supplier"];
  } else if (ed.isSupplier) {
    roles = ["supplier"];
  }

  return ContactInput.make({
    roles,
    name: Str.trim(ed.name),
    ico: normalizeOptionalText(Format.normalizeIco)(ed.ico),
    dic: normalizeOptionalText(Format.normalizeVatId)(ed.dic),
    legalForm: trimToNull(ed.legalForm),
    address: {
      street: trimToNull(ed.street),
      city: trimToNull(ed.city),
      postalCode: trimToNull(ed.postalCode),
      country: Str.slice(0, 2)(Str.toUpperCase(Str.trim(ed.country) || "CZ")),
    },
    billingEmails: Arr.filter(
      Arr.map(ed.billingEmails, (e) => Str.trim(e)),
      (e) => e !== "",
    ),
    phone: trimToNull(ed.phone),
    note: trimToNull(ed.note),
    defaults: contactDefaultsFromEditor(ed),
  });
};

const contactReviewMessage = (action: ReviewAction): Message => Message.ReviewEdit({ action });

const contactFields = new Map([
  ["identity", "name"],
  ["roles", "role-customer"],
  ["billingEmails", "email-0"],
  ["billing", "def-currency"],
  ["language", "def-language"],
  ["defaultNote", "def-note"],
  ["reminderPolicy", "def-reminders"],
  ["emailTexts", "def-email-doc-subject"],
]);
const contactField = (key: string) => `contact-${contactFields.get(key) ?? key}`;

const reviewEditor = (ed: ContactEditor, candidate: Schema.Json) => {
  if (ed.id === null || !Schema.is(Schema.JsonObject)(candidate)) return;
  const decoded = Option.getOrUndefined(
    Schema.decodeOption(Schema.toCodecJson(ContactInput))(candidate),
  );
  if (decoded === undefined) return;
  const normalized = normalizeContact({
    id: ContactId.make(ed.id),
    roles: decoded.roles ?? ["customer"],
    name: decoded.name ?? "",
    ico: decoded.ico ?? null,
    dic: decoded.dic ?? null,
    legalForm: decoded.legalForm ?? null,
    address: {
      street: decoded.address?.street ?? null,
      city: decoded.address?.city ?? null,
      postalCode: decoded.address?.postalCode ?? null,
      country: decoded.address?.country ?? "CZ",
    },
    billingEmails: decoded.billingEmails ?? [],
    phone: decoded.phone ?? null,
    note: decoded.note ?? null,
    archived: false,
    registryFetchedAt: null,
    revision: ed.revision ?? 1,
    defaults: decoded.defaults ?? {},
  });
  return editorFromContact(normalized, ed.requestKey);
};

const encodeContact = encodeForm(ContactInput);
const contactPayload = (ed: ContactEditor, candidate: Schema.Json) => {
  const start = reviewEditor(ed, candidate);
  if (
    start === undefined ||
    !Schema.is(Schema.JsonObject)(candidate) ||
    Str.trim(ed.name) === "" ||
    !(ed.isCustomer || ed.isSupplier)
  )
    return;
  const before = encodeContact(buildContactPayload(start));
  const after = encodeContact(buildContactPayload(ed));
  return before !== undefined && after !== undefined
    ? applyFormChanges(candidate)(before, after)
    : undefined;
};

const stageContact = (
  model: Model,
  next: Model,
  candidate: Schema.Json,
): PageReturn<Model, Message> => {
  const ed = model.editor;
  if (ed === null) return { model };
  const proposed = reviewEditor(ed, candidate);
  if (proposed === undefined) return { model };
  const baseline = model.reviewBaseline;
  const changed =
    baseline !== undefined
      ? Rec.fromEntries(
          Arr.map(
            Arr.filter(Struct.keys(ed), (key) => !Equal.equals(ed[key], baseline[key])),
            (key) => [key, ed[key]],
          ),
        )
      : {};
  return {
    model: {
      ...next,
      reviewBaseline: proposed,
      editor: { ...proposed, ...changed, requestKey: ed.requestKey, error: null, saving: false },
    },
  };
};

const contactReview = (
  model: Model,
  ctx: PageContext,
  action: ReviewAction,
): PageReturn<Model, Message> => {
  const ed = model.editor;
  if (ed === null || ed.id === null || !canWrite(ctx)) return { model };
  const id = ContactId.make(ed.id);
  return EditReviewFlow.update<Model, Message>(model, action, ctx, {
    kind: "contacts.update",
    id,
    schema: Message,
    message: contactReviewMessage,
    stage: (next, candidate) => stageContact(model, next, candidate),
    payload: (candidate) => contactPayload(ed, candidate),
    done: () => ({
      model: { ...model, conflict: undefined },
      outMessage: Intent_.navigate(href({ _tag: "Contact", ws: model.route.ws, id, mode: "view" })),
    }),
  });
};

const saveHandlers = {
  confirmed: (raw: ContactView): Message =>
    Message.SavedContact({ contact: normalizeContact(raw) }),
  queued: (edit: PendingEdit): Message => Message.QueuedContact({ edit }),
  failed: (failure: Failure): Message => Message.FailedSave({ failure }),
};

/** Offline-safe: the store mints the idempotency key and sends If-Match from the revision. */
const saveContactCommand = (workspaceId: string, ed: ContactEditor): PageCommand<Message> => {
  const payload = buildContactPayload(ed);
  const ws = WorkspaceId.make(workspaceId);
  return apiCommand(
    Message,
    "ContactsSave",
    ed.id === null
      ? queuedWrite(
          "contacts.create",
          { workspaceId: ws, payload, requestKey: ed.requestKey },
          saveHandlers,
        )
      : queuedWrite(
          "contacts.update",
          { workspaceId: ws, contactId: ed.id, expectedRevision: ed.revision ?? 1, payload },
          saveHandlers,
        ),
  );
};

const archiveContactCommand = (workspaceId: string, contactId: string): PageCommand<Message> =>
  apiCommand(
    Message,
    "ContactsArchive",
    request(
      (client) =>
        client.contacts.archive({
          params: {
            workspaceId: WorkspaceId.make(workspaceId),
            contactId: ContactId.make(contactId),
          },
        }),
      (): Message => Message.ArchivedContact(),
      (failure): Message => Message.FailedArchive({ failure }),
    ),
  );

// --- Editor state builders -----------------------------------------------------------------------

const autosaveContactCommand = (
  workspaceId: string,
  ed: ContactEditor,
  seq: number,
): PageCommand<Message> => {
  const payload = buildContactPayload(ed);
  const ws = WorkspaceId.make(workspaceId);
  return apiCommand(
    Message,
    "ContactsAutosave",
    queuedWrite(
      "contacts.update",
      {
        workspaceId: ws,
        contactId: ed.id ?? "",
        expectedRevision: ed.revision ?? 1,
        payload,
      },
      autosaveHandlers({
        confirmed: (raw: ContactView): Message =>
          Message.AutosaveConfirmed({ seq, contact: normalizeContact(raw) }),
        settled: (outcome): Message => Message.AutosaveSettled({ seq, outcome }),
      }),
    ),
  );
};

const contactGate = (ed: ContactEditor, pending: ReadonlyArray<PendingEdit>) => ({
  ...autosaveGate({
    valid: Str.trim(ed.name) !== "" && (ed.isCustomer || ed.isSupplier),
    pending,
    target: { _tag: "Record", id: ed.id ?? "" },
  }),
});

const contactAutosaveRun = (wsId: string, ed: ContactEditor) => ({
  timer: "ContactsAutosaveDebounce",
  due: (seq: number): Message => Message.AutosaveDue({ seq }),
  write: (seq: number): PageCommand<Message> => autosaveContactCommand(wsId, ed, seq),
});

const DISCRETE_CONTACT_FIELDS = new Set([
  "currencyOverride",
  "languageOverride",
  "paymentMethodOverride",
]);

const editContact = (
  model: Model,
  nextEd: ContactEditor,
  wsId: string | undefined,
  input: AutosaveInput,
): PageReturn<Model, Message> => {
  if (model.conflict !== undefined || nextEd.id === null || wsId === undefined)
    return { model: { ...model, editor: nextEd } };
  const step = Autosave.edit(nextEd.autosave, input);
  const updated: ContactEditor = { ...nextEd, autosave: step.state };
  return {
    model: { ...model, editor: updated },
    commands: autosaveCommands(step.directive, contactAutosaveRun(wsId, updated)),
  };
};

const emptyEditor = (): ContactEditor => ({
  id: null,
  revision: null,
  requestKey: newIdempotencyKey("cnt"),
  icoLookup: "",
  aresBusy: false,
  aresSeq: 0,
  aresError: null,
  isCustomer: true,
  isSupplier: false,
  name: "",
  ico: "",
  dic: "",
  legalForm: "",
  street: "",
  city: "",
  postalCode: "",
  country: "CZ",
  billingEmails: [""],
  phone: "",
  note: "",
  currencyOverride: "",
  languageOverride: "",
  dueDaysOverride: "",
  paymentMethodOverride: "",
  defaultNoteOverride: "",
  emailDocSubject: "",
  emailDocBody: "",
  emailRemSubject: "",
  emailRemBody: "",
  reminderMode: "inherit",
  reminderOffsets: "7, 14",
  saving: false,
  error: null,
  autosave: Autosave.init(),
});

const editorFromContact = (
  c: ContactRecord,
  requestKey = newIdempotencyKey("cnt"),
): ContactEditor => {
  const rp = c.defaults.reminderPolicy ?? { mode: "inherit" as const };
  return {
    id: c.id,
    revision: c.revision,
    requestKey,
    icoLookup: textOrEmpty(c.ico),
    aresBusy: false,
    aresSeq: 0,
    aresError: null,
    isCustomer: c.roles.includes("customer"),
    isSupplier: c.roles.includes("supplier"),
    name: c.name,
    ico: textOrEmpty(c.ico),
    dic: textOrEmpty(c.dic),
    legalForm: textOrEmpty(c.legalForm),
    street: textOrEmpty(c.address.street),
    city: textOrEmpty(c.address.city),
    postalCode: textOrEmpty(c.address.postalCode),
    country: c.address.country,
    billingEmails: c.billingEmails.length > 0 ? c.billingEmails : [""],
    phone: textOrEmpty(c.phone),
    note: textOrEmpty(c.note),
    currencyOverride: textOrEmpty(c.defaults.currency),
    languageOverride: textOrEmpty(c.defaults.language),
    dueDaysOverride: c.defaults.dueDays === undefined ? "" : String(c.defaults.dueDays),
    paymentMethodOverride: textOrEmpty(c.defaults.paymentMethod),
    defaultNoteOverride: textOrEmpty(c.defaults.defaultNote),
    emailDocSubject: textOrEmpty(
      c.defaults.emailTexts?.document?.[c.defaults.language ?? I18n.DEFAULT_LOCALE]?.subject,
    ),
    emailDocBody: textOrEmpty(
      c.defaults.emailTexts?.document?.[c.defaults.language ?? I18n.DEFAULT_LOCALE]?.body,
    ),
    emailRemSubject: textOrEmpty(
      c.defaults.emailTexts?.reminder?.[c.defaults.language ?? I18n.DEFAULT_LOCALE]?.subject,
    ),
    emailRemBody: textOrEmpty(
      c.defaults.emailTexts?.reminder?.[c.defaults.language ?? I18n.DEFAULT_LOCALE]?.body,
    ),
    reminderMode: rp.mode,
    reminderOffsets:
      rp.mode === "custom" ? Arr.join(Arr.map(rp.offsetsDays, String), ", ") : "7, 14",
    saving: false,
    error: null,
    autosave: Autosave.init(),
  };
};

// --- Init & Update -------------------------------------------------------------------------------

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const wsId = ctx.workspace?.id;
  if (route._tag === "Contacts") {
    const search = route.query.text ?? "";
    const roleFilter = route.query.role ?? null;
    const showArchived = route.query.archived ?? false;
    const list = Remote.load<ReadonlyArray<ContactRecord>>(Remote.idle);
    return {
      model: {
        route,
        search,
        roleFilter,
        showArchived,
        list,
        detail: Remote.idle,
        relatedDocs: Remote.idle,
        relatedExpenses: Remote.idle,
        editor: null,
        pending: [],
        relatedDocsPending: [],
        refreshingAres: false,
        addressBook: initialAddressBook,
        archiveDialog: closedArchiveDialog,
      },
      commands:
        wsId === undefined ? [] : [loadListCommand(wsId, Remote.seqOf(list), search, roleFilter)],
    };
  }

  if (route._tag === "ContactNew") {
    return {
      model: {
        route,
        search: "",
        roleFilter: null,
        showArchived: false,
        list: Remote.idle,
        detail: Remote.idle,
        relatedDocs: Remote.idle,
        relatedExpenses: Remote.idle,
        editor: emptyEditor(),
        pending: [],
        relatedDocsPending: [],
        refreshingAres: false,
        addressBook: initialAddressBook,
        archiveDialog: closedArchiveDialog,
      },
    };
  }

  const detail = Remote.load<ContactRecord>(Remote.idle);
  const relatedDocs = Remote.load<ReadonlyArray<RelatedDocumentRecord>>(Remote.idle);
  const relatedExpenses = Remote.load<ReadonlyArray<ExpenseSummaryRecord>>(Remote.idle);
  return {
    model: {
      route,
      search: "",
      roleFilter: null,
      showArchived: false,
      list: Remote.idle,
      detail,
      relatedDocs,
      relatedExpenses,
      editor: null,
      pending: [],
      relatedDocsPending: [],
      refreshingAres: false,
      addressBook: initialAddressBook,
      archiveDialog: closedArchiveDialog,
    },
    commands:
      wsId === undefined
        ? []
        : [
            loadDetailCommand(wsId, route.id, Remote.seqOf(detail)),
            loadRelatedDocsCommand(wsId, route.id, Remote.seqOf(relatedDocs)),
            loadRelatedExpensesCommand(wsId, route.id, Remote.seqOf(relatedExpenses)),
          ],
  };
});

type UpdateHandlers = MessageHandlers<Message, PageReturn<Model, Message>>;

/** `Remote.succeed` returns the same value when it drops a stale reply; its pending goes too. */
const answered = <A,>(before: Remote.Remote<A>, after: Remote.Remote<A>): boolean =>
  after !== before;

/** A contact with queued edits: another full-payload save would overwrite them unchecked. */
const hasPendingEdits = (model: Model, contactId: string): boolean =>
  pendingFor(model.pending, contactId).length > 0;

const contactListHandlers = (model: Model, wsId: string | undefined) =>
  ({
    LoadedList: ({ seq, contacts, pending }) => {
      const list = Remote.succeed(model.list, seq, contacts);
      return {
        model: { ...model, list, pending: answered(model.list, list) ? pending : model.pending },
      };
    },

    FailedList: ({ seq, failure }) => ({
      model: { ...model, list: Remote.fail(model.list, seq, failure) },
    }),

    ChangedSearch: ({ value }) => {
      const nextList = Remote.load(model.list);
      return {
        model: { ...model, search: value, list: nextList },
        commands:
          wsId === undefined
            ? []
            : [loadListCommand(wsId, Remote.seqOf(nextList), value, model.roleFilter)],
      };
    },

    SelectedRoleFilter: ({ role }) => {
      const nextList = Remote.load(model.list);
      return {
        model: { ...model, roleFilter: role, list: nextList },
        commands:
          wsId === undefined
            ? []
            : [loadListCommand(wsId, Remote.seqOf(nextList), model.search, role)],
      };
    },

    ToggledShowArchived: ({ checked }) => ({
      model: { ...model, showArchived: checked },
    }),

    ClickedRetryList: () => {
      const nextList = Remote.load(model.list);
      return {
        model: { ...model, list: nextList },
        commands:
          wsId === undefined
            ? []
            : [
                loadListCommand(
                  wsId,
                  Remote.seqOf(nextList),
                  model.search,
                  model.roleFilter,
                  "networkFirst",
                ),
              ],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const handleLoadedContactDetail = (
  model: Model,
  seq: number,
  contact: ContactRecord,
  pending: ReadonlyArray<PendingEdit>,
  route: Route,
  wsId: string | undefined,
): PageReturn<Model, Message> => {
  const nextDetail = Remote.succeed(model.detail, seq, contact);
  if (nextDetail === model.detail) return { model };
  const nextPending = answered(model.detail, nextDetail) ? pending : model.pending;
  const shouldEdit = route._tag === "Contact" && route.mode === "edit";
  const existing = model.editor;
  if (
    shouldEdit &&
    existing !== null &&
    existing.id === contact.id &&
    (model.conflict !== undefined || existing.autosave.status._tag !== "Stale")
  ) {
    if (model.conflict !== undefined)
      return { model: { ...model, detail: nextDetail, pending: nextPending } };
    const step = Autosave.pendingChanged(existing.autosave, contactGate(existing, nextPending));
    const nextEd: ContactEditor = { ...existing, autosave: step.state };
    return {
      model: { ...model, detail: nextDetail, pending: nextPending, editor: nextEd },
      commands:
        wsId === undefined
          ? []
          : autosaveCommands(step.directive, contactAutosaveRun(wsId, nextEd)),
    };
  }
  return {
    model: {
      ...model,
      detail: nextDetail,
      pending: nextPending,
      editor: shouldEdit ? editorFromContact(contact) : model.editor,
      reviewBaseline: shouldEdit ? editorFromContact(contact) : model.reviewBaseline,
    },
  };
};

const contactDetailHandlers = (
  model: Model,
  tr: ReturnType<typeof translator>,
  route: Route,
  wsId: string | undefined,
) =>
  ({
    LoadedDetail: ({ seq, contact, pending }) =>
      handleLoadedContactDetail(model, seq, contact, pending, route, wsId),

    FailedDetail: ({ seq, failure }) => ({
      model: { ...model, detail: Remote.fail(model.detail, seq, failure) },
    }),

    LoadedRelatedDocs: ({ seq, docs, pending }) => {
      const relatedDocs = Remote.succeed(model.relatedDocs, seq, docs);
      return {
        model: {
          ...model,
          relatedDocs,
          relatedDocsPending: answered(model.relatedDocs, relatedDocs)
            ? pending
            : model.relatedDocsPending,
        },
      };
    },

    FailedRelatedDocs: ({ seq, failure }) => ({
      model: { ...model, relatedDocs: Remote.fail(model.relatedDocs, seq, failure) },
    }),

    LoadedRelatedExpenses: ({ seq, expenses }) => ({
      model: { ...model, relatedExpenses: Remote.succeed(model.relatedExpenses, seq, expenses) },
    }),

    FailedRelatedExpenses: ({ seq, failure }) => ({
      model: { ...model, relatedExpenses: Remote.fail(model.relatedExpenses, seq, failure) },
    }),

    ClickedRetryDetail: () => {
      if (route._tag !== "Contact" || wsId === undefined) return { model };
      const nextDetail = Remote.load(model.detail);
      return {
        model: { ...model, detail: nextDetail },
        commands: [loadDetailCommand(wsId, route.id, Remote.seqOf(nextDetail), "networkFirst")],
      };
    },

    ClickedRefreshAres: () => {
      const contact = Remote.dataOf(model.detail);
      if (
        contact === undefined ||
        contact.ico === null ||
        wsId === undefined ||
        hasPendingEdits(model, contact.id) ||
        model.refreshingAres ||
        model.addressBook.busy
      )
        return { model };
      return {
        model: { ...model, refreshingAres: true },
        commands: [refreshAresCommand(wsId, contact.ico)],
      };
    },

    RefreshedAres: ({ contact }) => ({
      model: {
        ...model,
        refreshingAres: false,
        detail: refreshedContactDetail(model.detail, contact),
      },
      outMessage: Intent_.toast(tr.t("contacts.detail.refreshed"), "info"),
    }),

    FailedRefreshAres: ({ failure }) => ({
      model: { ...model, refreshingAres: false },
      outMessage: Intent_.toast(textOf(tr, failure.text), "error"),
    }),
  }) satisfies Partial<UpdateHandlers>;

const contactEditorFieldsHandlers = (model: Model, wsId: string | undefined) =>
  ({
    ChangedEditorField: ({ field, value }) => {
      if (model.editor === null) return { model };
      const nextEd: ContactEditor = {
        ...model.editor,
        [field]: value,
        error: null,
        aresError: null,
      };
      if (field === "icoLookup") return { model: { ...model, editor: nextEd } };
      const input: AutosaveInput = DISCRETE_CONTACT_FIELDS.has(field) ? "discrete" : "text";
      return editContact(model, nextEd, wsId, input);
    },

    PastedEditorAddress: ({ street, city, postalCode, country }) => {
      if (model.editor === null) return { model };
      const nextEd: ContactEditor = {
        ...model.editor,
        street,
        city,
        postalCode,
        country,
        error: null,
        aresError: null,
      };
      return editContact(model, nextEd, wsId, "text");
    },

    ToggledRole: ({ role, checked }) => {
      if (model.editor === null) return { model };
      const nextEd: ContactEditor = {
        ...model.editor,
        ...(role === "customer" ? { isCustomer: checked } : { isSupplier: checked }),
        error: null,
      };
      return editContact(model, nextEd, wsId, "discrete");
    },

    ChangedReminderMode: ({ mode }) => {
      if (model.editor === null) return { model };
      return editContact(model, { ...model.editor, reminderMode: mode }, wsId, "discrete");
    },

    ChangedEmail: ({ index, value }) => {
      if (model.editor === null) return { model };
      const next = Arr.map(model.editor.billingEmails, (e, i) => (i === index ? value : e));
      return editContact(model, { ...model.editor, billingEmails: next }, wsId, "text");
    },

    ClickedAddEmail: () => {
      if (model.editor === null) return { model };
      return {
        model: {
          ...model,
          editor: { ...model.editor, billingEmails: [...model.editor.billingEmails, ""] },
        },
      };
    },

    ClickedRemoveEmail: ({ index }) => {
      if (model.editor === null) return { model };
      const next = Arr.filter(model.editor.billingEmails, (_, i) => i !== index);
      return editContact(
        model,
        { ...model.editor, billingEmails: next.length > 0 ? next : [""] },
        wsId,
        "discrete",
      );
    },

    ClearedOverride: ({ field }) => {
      if (model.editor === null) return { model };
      return editContact(model, { ...model.editor, [field]: "" }, wsId, "discrete");
    },
  }) satisfies Partial<UpdateHandlers>;

const contactLookupHandlers = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  wsId: string | undefined,
) =>
  ({
    ClickedLookupAres: () => {
      if (model.editor === null || wsId === undefined) return { model };
      const normalized = Format.normalizeIco(model.editor.icoLookup);
      if (Result.isFailure(Format.validateIco(normalized))) {
        return {
          model: {
            ...model,
            editor: { ...model.editor, aresError: tLocal(ctx.locale, "icoInvalid") },
          },
        };
      }
      const nextSeq = model.editor.aresSeq + 1;
      const role: ContactRoleLiteral | undefined =
        model.editor.isSupplier && !model.editor.isCustomer ? "supplier" : "customer";
      return {
        model: {
          ...model,
          editor: { ...model.editor, aresBusy: true, aresSeq: nextSeq, aresError: null },
        },
        commands: [lookupAresCommand(wsId, normalized, nextSeq, role)],
      };
    },

    LoadedAresLookup: ({ seq, contact }) => {
      if (model.editor === null || model.editor.aresSeq !== seq) return { model };
      const nextEd: ContactEditor = {
        ...model.editor,
        id: model.editor.id ?? contact.id,
        revision: model.editor.revision ?? contact.revision,
        aresBusy: false,
        aresError: null,
        name: contact.name,
        ico: contact.ico ?? model.editor.icoLookup,
        dic: contact.dic ?? model.editor.dic,
        legalForm: contact.legalForm ?? model.editor.legalForm,
        street: contact.address.street ?? model.editor.street,
        city: contact.address.city ?? model.editor.city,
        postalCode: contact.address.postalCode ?? model.editor.postalCode,
        country: contact.address.country,
      };
      const edited = editContact(model, nextEd, wsId, "discrete");
      return { ...edited, outMessage: Intent_.toast(tLocal(ctx.locale, "aresFound"), "info") };
    },

    FailedAresLookup: ({ seq, failure }) => {
      if (model.editor === null || model.editor.aresSeq !== seq) return { model };
      return {
        model: {
          ...model,
          editor: { ...model.editor, aresBusy: false, aresError: textOf(tr, failure.text) },
        },
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const applyContactAutosaveStep = (
  model: Model,
  ed: ContactEditor,
  wsId: string,
  step: {
    readonly state: AutosaveModel;
    readonly directive: Parameters<typeof autosaveCommands>[0];
  },
): PageReturn<Model, Message> => {
  const nextEd: ContactEditor = { ...ed, autosave: step.state };
  return {
    model: {
      ...model,
      editor: nextEd,
      reviewBaseline: step.directive._tag === "Write" ? nextEd : model.reviewBaseline,
    },
    commands: autosaveCommands(step.directive, contactAutosaveRun(wsId, nextEd)),
  };
};

const contactAutosaveHandlers = (model: Model, wsId: string | undefined) =>
  ({
    AutosaveDue: ({ seq }) => {
      const ed = model.editor;
      if (ed === null || ed.id === null || wsId === undefined) return { model };
      return applyContactAutosaveStep(
        model,
        ed,
        wsId,
        Autosave.due(ed.autosave, seq, contactGate(ed, model.pending)),
      );
    },

    BlurredEditor: () => {
      const ed = model.editor;
      if (ed === null || ed.id === null || wsId === undefined) return { model };
      return applyContactAutosaveStep(
        model,
        ed,
        wsId,
        Autosave.flush(ed.autosave, contactGate(ed, model.pending)),
      );
    },

    AutosaveConfirmed: ({ seq, contact }) => {
      const ed = model.editor;
      if (ed === null || ed.id === null || wsId === undefined) return { model };
      const withRev: ContactEditor = { ...ed, revision: contact.revision };
      const withDetail: Model = {
        ...model,
        detail: { _tag: "Loaded", seq: Remote.seqOf(model.detail) + 1, data: contact },
      };
      return applyContactAutosaveStep(
        withDetail,
        withRev,
        wsId,
        Autosave.settle(
          withRev.autosave,
          seq,
          { _tag: "Confirmed" },
          contactGate(withRev, model.pending),
        ),
      );
    },

    AutosaveSettled: ({ seq, outcome }) => {
      const ed = model.editor;
      if (ed === null || ed.id === null || wsId === undefined) return { model };
      return applyContactAutosaveStep(
        model,
        ed,
        wsId,
        Autosave.settle(ed.autosave, seq, outcome, contactGate(ed, model.pending)),
      );
    },

    ClickedRetryAutosave: () => {
      const ed = model.editor;
      if (ed === null || ed.id === null || wsId === undefined) return { model };
      return applyContactAutosaveStep(
        model,
        ed,
        wsId,
        Autosave.retry(ed.autosave, contactGate(ed, model.pending)),
      );
    },

    ClickedReloadAutosave: () => {
      const ed = model.editor;
      if (ed === null || ed.id === null || wsId === undefined) return { model };
      const nextDetail = Remote.load(model.detail);
      return {
        model: { ...model, detail: nextDetail },
        commands: [loadDetailCommand(wsId, ed.id, Remote.seqOf(nextDetail), "serverOnly")],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const contactSaveHandlers = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  route: Route,
  wsId: string | undefined,
) =>
  ({
    SubmittedEditor: () => {
      if (model.editor === null || model.editor.saving || wsId === undefined) return { model };
      if (model.editor.id !== null && hasPendingEdits(model, model.editor.id)) {
        return {
          model: {
            ...model,
            editor: { ...model.editor, error: tLocal(ctx.locale, "pendingBlocksEdit") },
          },
        };
      }
      if (Str.trim(model.editor.name) === "") {
        return {
          model: {
            ...model,
            editor: { ...model.editor, error: tLocal(ctx.locale, "nameRequired") },
          },
        };
      }
      if (!(model.editor.isCustomer || model.editor.isSupplier)) {
        return {
          model: {
            ...model,
            editor: { ...model.editor, error: tLocal(ctx.locale, "roleRequired") },
          },
        };
      }
      const nextEd: ContactEditor = { ...model.editor, saving: true, error: null };
      return {
        model: { ...model, editor: nextEd, reviewBaseline: nextEd },
        commands: [saveContactCommand(wsId, nextEd)],
      };
    },

    SavedContact: ({ contact }) => ({
      model: {
        ...model,
        detail: { _tag: "Loaded", seq: Remote.seqOf(model.detail) + 1, data: contact },
        editor: null,
      },
      outMessage: Intent_.navigate(
        href({
          _tag: "Contact",
          ws: route.ws,
          id: ContactId.make(contact.id),
          mode: "view",
        }),
        false,
      ),
    }),

    QueuedContact: ({ edit }) => ({
      model: { ...model, editor: null, pending: [...model.pending, edit] },
      outMessage: Intent_.navigate(
        href(
          edit.targetId === null
            ? { _tag: "Contacts", ws: route.ws, query: {} }
            : { _tag: "Contact", ws: route.ws, id: ContactId.make(edit.targetId), mode: "view" },
        ),
        false,
      ),
    }),

    FailedSave: ({ failure }) => {
      if (model.editor === null) return { model };
      const msg = failure.staleRevision
        ? tLocal(ctx.locale, "staleNotice")
        : textOf(tr, failure.text);
      return {
        model: { ...model, editor: { ...model.editor, saving: false, error: msg } },
      };
    },

    ...contactAutosaveHandlers(model, wsId),
  }) satisfies Partial<UpdateHandlers>;

const contactArchiveHandlers = (
  model: Model,
  tr: ReturnType<typeof translator>,
  route: Route,
  wsId: string | undefined,
) =>
  ({
    RequestedArchive: () => ({
      model: { ...model, archiveDialog: { _tag: "Confirming", busy: false } },
    }),

    CancelledArchive: () => ({
      model: { ...model, archiveDialog: closedArchiveDialog },
    }),

    ConfirmedArchive: () => {
      if (route._tag !== "Contact" || wsId === undefined) return { model };
      return {
        model: { ...model, archiveDialog: { _tag: "Confirming", busy: true } },
        commands: [archiveContactCommand(wsId, route.id)],
      };
    },

    ArchivedContact: () => ({
      model: { ...model, archiveDialog: closedArchiveDialog },
      outMessage: Intent_.navigate(href({ _tag: "Contacts", ws: route.ws, query: {} }), false),
    }),

    FailedArchive: ({ failure }) => ({
      model: { ...model, archiveDialog: closedArchiveDialog },
      outMessage: Intent_.toast(textOf(tr, failure.text), "error"),
    }),
  }) satisfies Partial<UpdateHandlers>;

const failedAddressBook = (failure: Failure): Message => Message.FailedAddressBook({ failure });

const loadAddressBooks = (ctx: PageContext, workspaceId: WorkspaceId) =>
  apiCommand(
    Message,
    "AddressBooksList",
    request(
      (client) => {
        const params = { workspaceId };
        if (canManageWorkspaceSettings(ctx)) {
          return Effect.map(client.addressBooks.list({ params }), (books) =>
            Arr.map(books, ({ id, name }): typeof BookChoice.Type => ({ id, name })),
          );
        }
        return Effect.map(client.addressBooks.getBackend({ params }), (setting) =>
          setting.backend === "byo" ? [{ id: setting.addressBookId, name: null }] : [],
        );
      },
      (books): Message => Message.LoadedAddressBooks({ books }),
      failedAddressBook,
    ),
  );

const browseAddressBook = (workspaceId: WorkspaceId, bookId: string, cursor: string | null) =>
  apiCommand(
    Message,
    "AddressBooksBrowse",
    request(
      (client) =>
        client.addressBooks.browse({
          params: { workspaceId, bookId: AddressBookId.make(bookId) },
          query: cursor === null ? {} : { cursor },
        }),
      ({ items, nextCursor }): Message =>
        Message.LoadedCards({
          cards: Arr.map(items, ({ uid, fn, org, emails, contactId }) => ({
            uid,
            fn,
            org,
            emails,
            contactId,
          })),
          cursor: nextCursor,
        }),
      failedAddressBook,
    ),
  );

const addressBookTransitions = (model: Model) => {
  const state = model.addressBook;
  const patch = (change: Partial<typeof state>) => ({
    ...model,
    addressBook: { ...state, ...change },
  });
  const start = (command: PageCommand<Message>, change: Partial<typeof state> = {}) => ({
    model: patch({ ...change, busy: true, failure: null }),
    commands: [command],
  });

  return { patch, start };
};

const addressBookBrowseHandlers = (model: Model, ctx: PageContext) => {
  const state = model.addressBook;
  const workspaceId = ctx.workspace?.id;
  const { patch, start } = addressBookTransitions(model);
  return {
    OpenedAddressBooks: () => {
      if (workspaceId === undefined || state.busy || model.route._tag !== "Contacts")
        return { model };
      if (state.books !== null) return { model: patch({ open: !state.open }) };
      return start(loadAddressBooks(ctx, workspaceId), { open: true });
    },
    LoadedAddressBooks: ({ books }) => ({ model: patch({ books, busy: false }) }),
    RequestedCards: ({ bookId, append }) => {
      if (
        workspaceId === undefined ||
        state.busy ||
        !Arr.some(state.books ?? [], (book) => book.id === bookId)
      ) {
        return { model };
      }
      const cursor = append && bookId === state.bookId ? state.cursor : null;
      if (append && cursor === null) return { model };
      return start(
        browseAddressBook(workspaceId, bookId, cursor),
        append ? {} : { bookId, cards: [], cursor: null, adoption: null },
      );
    },
    LoadedCards: ({ cards, cursor }) => ({
      model: patch({
        cards: [
          ...Arr.filter(state.cards, (card) => !Arr.some(cards, (item) => item.uid === card.uid)),
          ...cards,
        ],
        cursor,
        busy: false,
      }),
    }),
    FailedAddressBook: ({ failure }) => ({ model: patch({ busy: false, failure }) }),
  } satisfies Partial<UpdateHandlers>;
};

const addressBookWriteHandlers = (model: Model, ctx: PageContext) => {
  const state = model.addressBook;
  const workspaceId = ctx.workspace?.id;
  const { patch, start } = addressBookTransitions(model);
  return {
    OpenedAdoptedContact: ({ contactId }) =>
      model.route._tag === "Contacts"
        ? {
            model,
            outMessage: Intent_.navigate(
              href({
                _tag: "Contact",
                ws: model.route.ws,
                id: ContactId.make(contactId),
                mode: "view",
              }),
            ),
          }
        : { model },
    RequestedAdoption: ({ uid }) => {
      if (workspaceId === undefined || state.bookId === null || state.busy || !canWrite(ctx))
        return { model };
      if (!Arr.some(state.cards, (card) => card.uid === uid && card.contactId === null))
        return { model };
      const key = state.adoption?.uid === uid ? state.adoption.key : newIdempotencyKey("adopt");
      return start(adoptAddressBookCard(workspaceId, state.bookId, uid, key), {
        adoption: { uid, key },
      });
    },
    AdoptedCard: ({ uid, contactId }) => {
      if (workspaceId === undefined) return { model };
      const list = Remote.load(model.list);
      return {
        model: {
          ...patch({
            busy: false,
            adoption: null,
            cards: Arr.map(state.cards, (card) =>
              card.uid === uid ? { ...card, contactId: ContactId.make(contactId) } : card,
            ),
          }),
          list,
        },
        commands: [
          loadListCommand(workspaceId, Remote.seqOf(list), model.search, model.roleFilter),
        ],
      };
    },
  } satisfies Partial<UpdateHandlers>;
};

const addressBookRefreshHandlers = (model: Model, ctx: PageContext) => {
  const workspaceId = ctx.workspace?.id;
  const { patch, start } = addressBookTransitions(model);
  return {
    RequestedSourceRefresh: () => {
      const contact = Remote.dataOf(model.detail);
      if (
        workspaceId === undefined ||
        model.addressBook.busy ||
        model.refreshingAres ||
        !canWrite(ctx) ||
        contact?.sourceBookId === undefined ||
        contact.archived
      )
        return { model };
      return start(refreshAddressBookContact(workspaceId, ContactId.make(contact.id)), {
        outcome: null,
      });
    },
    RefreshedSource: ({ contact, outcome }) => {
      if (workspaceId === undefined) return { model };
      const list = Remote.load(model.list);
      return {
        model: {
          ...patch({ busy: false, outcome }),
          list,
          detail: refreshedContactDetail(model.detail, contact),
        },
        commands: [
          loadListCommand(workspaceId, Remote.seqOf(list), model.search, model.roleFilter),
        ],
      };
    },
  } satisfies Partial<UpdateHandlers>;
};

function refreshedContactDetail(detail: Model["detail"], contact: ContactRecord): Model["detail"] {
  return detail._tag === "Loaded" &&
    detail.data.id === contact.id &&
    detail.data.revision <= contact.revision
    ? { ...detail, data: contact }
    : detail;
}

const adoptAddressBookCard = (workspaceId: WorkspaceId, bookId: string, uid: string, key: string) =>
  apiCommand(
    Message,
    "AddressBooksAdopt",
    request(
      (client) =>
        client.addressBooks.adopt({
          params: { workspaceId, bookId: AddressBookId.make(bookId) },
          headers: { "idempotency-key": key },
          payload: { uid },
        }),
      (contact): Message => Message.AdoptedCard({ contactId: normalizeContact(contact).id, uid }),
      failedAddressBook,
    ),
  );

const refreshAddressBookContact = (workspaceId: WorkspaceId, contactId: ContactId) =>
  apiCommand(
    Message,
    "AddressBooksRefresh",
    request(
      (client) => client.addressBooks.refresh({ params: { workspaceId, contactId } }),
      ({ contact, outcome }): Message =>
        Message.RefreshedSource({ contact: normalizeContact(contact), outcome }),
      failedAddressBook,
    ),
  );

const refreshContactsAfterCacheChange = (
  model: Model,
  route: Route,
  workspaceId: string | undefined,
  collection: Extract<Message, { readonly _tag: "CacheChanged" }>["collection"],
): PageReturn<Model, Message> => {
  if (workspaceId === undefined) return { model };
  if (route._tag === "Contacts") {
    if (collection !== "contacts") return { model };
    const list = Remote.load(model.list);
    return {
      model: { ...model, list },
      commands: [loadListCommand(workspaceId, Remote.seqOf(list), model.search, model.roleFilter)],
    };
  }
  if (route._tag !== "Contact") return { model };
  if (collection === "contacts") {
    if (model.editor?.autosave.status._tag === "Stale") return { model };
    const detail = Remote.load(model.detail);
    return {
      model: { ...model, detail },
      commands: [loadDetailCommand(workspaceId, route.id, Remote.seqOf(detail))],
    };
  }
  if (collection === "documents") {
    const relatedDocs = Remote.load(model.relatedDocs);
    return {
      model: { ...model, relatedDocs },
      commands: [loadRelatedDocsCommand(workspaceId, route.id, Remote.seqOf(relatedDocs))],
    };
  }
  const relatedExpenses = Remote.load(model.relatedExpenses);
  return {
    model: { ...model, relatedExpenses },
    commands: [loadRelatedExpensesCommand(workspaceId, route.id, Remote.seqOf(relatedExpenses))],
  };
};

const cacheChangeHandlers = (model: Model, route: Route, workspaceId: string | undefined) =>
  ({
    CacheChanged: ({ collection }) =>
      refreshContactsAfterCacheChange(model, route, workspaceId, collection),
  }) satisfies Partial<UpdateHandlers>;

const blockedDuringReview = new Set([
  "AutosaveDue",
  "BlurredEditor",
  "ClickedReloadAutosave",
  "ClickedRetryAutosave",
  "SubmittedEditor",
  "ClickedLookupAres",
  "LoadedAresLookup",
]);

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> => {
  const tr = translator(ctx.locale);
  const route = model.route;
  const wsId = ctx.workspace?.id;

  if (model.conflict?.saving === true && message._tag !== "ReviewEdit") return { model };
  if (model.conflict !== undefined && blockedDuringReview.has(message._tag)) return { model };
  return Message.match(message, {
    ReviewEdit: ({ action }) => contactReview(model, ctx, action),
    ...cacheChangeHandlers(model, route, wsId),
    ...contactListHandlers(model, wsId),
    ...addressBookBrowseHandlers(model, ctx),
    ...addressBookWriteHandlers(model, ctx),
    ...addressBookRefreshHandlers(model, ctx),
    ...contactDetailHandlers(model, tr, route, wsId),
    ...contactEditorFieldsHandlers(model, wsId),
    ...contactLookupHandlers(model, ctx, tr, wsId),
    ...contactSaveHandlers(model, ctx, tr, route, wsId),
    ...contactArchiveHandlers(model, tr, route, wsId),
  } satisfies UpdateHandlers);
});

const contactSubscriptionCollections = (
  route: PageContext["route"],
): ReadonlyArray<"contacts" | "documents" | "expenses"> => {
  if (route._tag === "Contacts") return ["contacts"];
  if (route._tag === "Contact" && route.id !== "new") return ["contacts", "documents", "expenses"];
  return [];
};

const subscriptionsImpl = (ctx: PageContext, model: Model) => {
  const { route, workspace } = ctx;
  if (workspace === null) return [];
  const collections = contactSubscriptionCollections(route);
  return [
    ...EditReviewFlow.subscriptions(
      ctx,
      "contacts.update",
      canWrite(ctx) ? (model?.editor?.id ?? undefined) : undefined,
      model?.reviewEpoch ?? 0,
      contactReviewMessage,
    ),
    ...Arr.map(collections, (collection) =>
      Subscription.make(
        `contacts-cache-${collection}`,
        [workspace.id, collection] as const,
        ([workspaceId, changedCollection]) =>
          Stream.map(localCacheChanges(workspaceId, [changedCollection]), () =>
            Message.CacheChanged({ collection: changedCollection }),
          ),
      ),
    ),
  ];
};

export const subscriptions: {
  (model: Model): (ctx: PageContext) => ReturnType<typeof subscriptionsImpl>;
  (ctx: PageContext, model: Model): ReturnType<typeof subscriptionsImpl>;
} = Fn.dual(2, subscriptionsImpl);

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, (model: Model, ctx: PageContext): string => {
  const tr = translator(ctx.locale);
  const route = model.route;
  if (route._tag === "Contacts") return tr.t("contacts.list.title");
  if (route._tag === "ContactNew") return tr.t("contacts.list.new");
  const detail = Remote.dataOf(model.detail);
  return detail?.name ?? tr.t("contacts.editor.title");
});

// --- View ----------------------------------------------------------------------------------------

const viewContactListBody = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  route: Extract<Route, { _tag: "Contacts" }>,
  headers: ReadonlyArray<string>,
  visibleContacts: ReadonlyArray<ContactRecord> | undefined,
): Markup => {
  if (model.list._tag === "Loading" || model.list._tag === "Idle") {
    return <SkeletonTable headers={headers} rows={6} />;
  }
  if (model.list._tag === "Failed") {
    return (
      <Banner
        text={textOf(tr, model.list.failure.text)}
        tone={"error"}
        action={
          <Button
            label={tr.t("common.action.retry")}
            small={true}
            onClick={send(Message.ClickedRetryList())}
          />
        }
      />
    );
  }
  if (visibleContacts === undefined || visibleContacts.length === 0) {
    const action = writable
      ? {
          action: (
            <div class="flex flex-wrap justify-center gap-2">
              <LinkButton
                label={tr.t("contacts.list.empty.cta")}
                href={href({ _tag: "ContactNew", ws: route.ws })}
                variant="primary"
              />
              {canOpenImport(ctx) &&
                (route.query.text ?? "") === "" &&
                route.query.role === undefined &&
                route.query.archived !== true && (
                  <LinkButton label={importCopy(ctx.locale).title} href={importHref(route.ws)} />
                )}
            </div>
          ),
        }
      : undefined;
    return (
      <EmptyState
        title={tr.t("contacts.list.empty.title")}
        body={tr.t("contacts.list.empty.body")}
        {...action}
      />
    );
  }
  return (
    <Table<ContactRecord>
      caption={tr.t("contacts.list.title")}
      rows={visibleContacts}
      rowKey={(c) => c.id}
      columns={[
        {
          header: tLocal(ctx.locale, "colName"),
          cell: (c) => {
            const legalForm = Format.legalFormLabel(c.legalForm, ctx.locale);
            return (
              <div class={cn(ui.stack, c.archived && "opacity-65")} style={{ "--kb-gap": "2px" }}>
                <a
                  data-row-primary="true"
                  href={href({
                    _tag: "Contact",
                    ws: route.ws,
                    id: ContactId.make(c.id),
                    mode: "view",
                  })}
                >
                  <strong>{c.name}</strong>
                </a>
                {PendingBadge({
                  edits: pendingFor(model.pending, c.id),
                  ...pendingLabels(ctx.locale),
                })}
                {legalForm !== null && <span class={cn(ui.small, ui.muted)}>{legalForm}</span>}
              </div>
            );
          },
        },
        {
          header: tLocal(ctx.locale, "colRoles"),
          cell: (c) => (
            <div class={ui.row}>
              {Arr.map(
                c.roles,
                (r): Markup => (
                  <Badge
                    label={enumLabel(tr, "contactRole", r)}
                    tone={r === "customer" ? "proforma" : "neutral"}
                  />
                ),
              )}
              {c.archived && <Badge label={tLocal(ctx.locale, "archivedBadge")} tone={"outline"} />}
            </div>
          ),
        },
        {
          header: tLocal(ctx.locale, "colIds"),
          cell: (c) => (
            <div class={ui.stack} style={{ "--kb-gap": "2px" }}>
              {c.ico !== null ? <Mono value={c.ico} /> : <span class={ui.muted}>{"—"}</span>}
              {c.dic !== null && <span class={cn(ui.small, ui.mono, ui.muted)}>{c.dic}</span>}
            </div>
          ),
        },
        {
          header: tLocal(ctx.locale, "colLocation"),
          cell: (c) => (
            <span class={ui.muted}>
              {Arr.join(
                Arr.filter(
                  [c.address.city, c.address.country],
                  (x): x is string => x !== null && x !== "",
                ),
                ", ",
              ) || "—"}
            </span>
          ),
        },
        {
          header: tLocal(ctx.locale, "colEmail"),
          cell: (c) => <span class={ui.muted}>{c.billingEmails[0] ?? "—"}</span>,
        },
      ]}
    />
  );
};

const viewAddressBookCards = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  writable: boolean,
): Markup | null => {
  const state = model.addressBook;
  const bookId = state.bookId;
  if (bookId === null) return null;
  const name = tLocal(ctx.locale, "colName");
  const actions = tLocal(ctx.locale, "adoptCard");
  if (state.busy && state.cards.length === 0) {
    return <SkeletonTable headers={writable ? [name, actions] : [name]} rows={3} />;
  }
  if (state.cards.length === 0 && state.failure === null) {
    return <EmptyState title={tLocal(ctx.locale, "noCards")} />;
  }
  return (
    <div class={"grid gap-3"}>
      <Table<ContactCard>
        caption={tLocal(ctx.locale, "browseBooks")}
        rows={state.cards}
        rowKey={(card) => card.uid}
        columns={[
          { header: name, cell: (card) => card.fn || card.org || card.emails[0] || card.uid },
          ...(writable
            ? [
                {
                  header: actions,
                  cell: (card: ContactCard) => (
                    <Button
                      data-row-primary={card.contactId === null ? undefined : "true"}
                      small={true}
                      label={tLocal(
                        ctx.locale,
                        card.contactId === null ? "adoptCard" : "adoptedCard",
                      )}
                      ariaLabel={`${tLocal(ctx.locale, card.contactId === null ? "adoptCard" : "adoptedCard")}: ${card.fn || card.uid}`}
                      busy={state.busy && state.adoption?.uid === card.uid}
                      onClick={send(
                        card.contactId === null
                          ? Message.RequestedAdoption({ uid: card.uid })
                          : Message.OpenedAdoptedContact({ contactId: card.contactId }),
                      )}
                    />
                  ),
                },
              ]
            : []),
        ]}
      />
      {state.cards.length !== 0 && (
        <Button
          label={tLocal(ctx.locale, state.cursor === null ? "allCardsLoaded" : "moreCards")}
          ariaDisabled={state.cursor === null}
          busy={state.busy && state.adoption === null}
          onClick={send(Message.RequestedCards({ bookId, append: true }))}
        />
      )}
    </div>
  );
};

const viewAddressBooks = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  writable: boolean,
): Markup | null => {
  const state = model.addressBook;
  if (!state.open) return null;
  const label = tLocal(ctx.locale, "browseBooks");
  const tr = translator(ctx.locale);
  return (
    <section aria-label={label} class={"grid gap-3"}>
      <Card>
        {state.failure !== null && <Banner tone={"error"} text={textOf(tr, state.failure.text)} />}
        {state.books === null && state.busy && <SkeletonTable headers={[label]} rows={2} />}
        {state.books?.length === 0 && <EmptyState title={tLocal(ctx.locale, "noBooks")} />}
        <div class={ui.row}>
          {Arr.map(state.books ?? [], (book) => (
            <ToggleChip
              label={book.name ?? tLocal(ctx.locale, "activeBook")}
              pressed={state.bookId === book.id}
              onPress={send(Message.RequestedCards({ bookId: book.id, append: false }))}
            />
          ))}
        </div>
        {viewAddressBookCards(model, ctx, send, writable)}
      </Card>
    </section>
  );
};

/** Queued creates have no confirmed row yet: one line with their count. */
const viewPendingCreates = (
  pending: ReadonlyArray<PendingEdit>,
  ctx: PageContext,
): Markup | null => {
  const creates = pendingCreates(pending, "contacts.create");
  if (creates.length === 0) return null;
  return (
    <p class="flex flex-wrap items-center gap-2" data-pending-creates="">
      {PendingBadge({ edits: creates, ...pendingLabels(ctx.locale) })}
      <span class={cn(ui.small, ui.muted)}>
        {tLocal(ctx.locale, "pendingNew", { count: creates.length })}
      </span>
    </p>
  );
};

const viewContactList = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  route: Extract<Route, { _tag: "Contacts" }>,
): Markup => {
  const rawContacts = Remote.dataOf(model.list);
  let visibleContacts: typeof rawContacts;
  if (rawContacts !== undefined) {
    visibleContacts = model.showArchived
      ? rawContacts
      : Arr.filter(rawContacts, (c) => !c.archived);
  }

  const headers = [
    tLocal(ctx.locale, "colName"),
    tLocal(ctx.locale, "colRoles"),
    tLocal(ctx.locale, "colIds"),
    tLocal(ctx.locale, "colLocation"),
    tLocal(ctx.locale, "colEmail"),
  ];

  const listBody = viewContactListBody(
    model,
    ctx,
    send,
    tr,
    writable,
    route,
    headers,
    visibleContacts,
  );

  const browseBooksButton = (
    <Button
      label={tLocal(ctx.locale, "browseBooks")}
      busy={model.addressBook.busy && model.addressBook.books === null}
      onClick={send(Message.OpenedAddressBooks())}
    />
  );

  return (
    <Page>
      <PageHeader
        title={tr.t("contacts.list.title")}
        actions={
          writable
            ? [
                browseBooksButton,
                <LinkButton
                  label={tr.t("contacts.list.new")}
                  href={href({ _tag: "ContactNew", ws: route.ws })}
                  variant={"primary"}
                />,
              ]
            : [browseBooksButton]
        }
      />
      {viewAddressBooks(model, ctx, send, writable)}
      <div data-slot={"rec-toolbar"} class={"flex flex-wrap items-center justify-between gap-3"}>
        <div class={"relative max-w-sm flex-1 basis-60"}>
          <SearchInput
            value={model.search}
            placeholder={tr.t("contacts.list.search")}
            clearLabel={tr.t("common.action.clearSearch")}
            ariaLabel={tr.t("contacts.list.search")}
            inputClassName={"pl-[34px]"}
            onInput={(value) => send(Message.ChangedSearch({ value }))}
          />
          {/* Both are positioned, so the icon must come later to paint over the field. */}
          <span
            class={
              "pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-on-surface-variant"
            }
          >
            <Icon name={"search"} size={16} />
          </span>
        </div>
        <div class={"flex flex-wrap items-center gap-1.5"}>
          <ToggleChip
            label={tLocal(ctx.locale, "allRoles")}
            pressed={model.roleFilter === null}
            onPress={send(Message.SelectedRoleFilter({ role: null }))}
          />
          <ToggleChip
            label={tLocal(ctx.locale, "customers")}
            pressed={model.roleFilter === "customer"}
            onPress={send(Message.SelectedRoleFilter({ role: "customer" }))}
          />
          <ToggleChip
            label={tLocal(ctx.locale, "suppliers")}
            pressed={model.roleFilter === "supplier"}
            onPress={send(Message.SelectedRoleFilter({ role: "supplier" }))}
          />
          <Checkbox
            id={"contacts-show-archived"}
            label={tr.t("contacts.list.showArchived")}
            checked={model.showArchived}
            onToggle={(checked) => send(Message.ToggledShowArchived({ checked }))}
          />
        </div>
      </div>
      {viewPendingCreates(model.pending, ctx)}
      {listBody}
    </Page>
  );
};

const viewContactEditParticulars = (
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  ed: ContactEditor,
  pasteAddress: (field: Format.AddressField) => (text: string) => Action | undefined,
): Markup => (
  <Card>
    <CardTitle title={tr.t("contacts.detail.particulars")} />
    <div class={ui.row}>
      <Checkbox
        id={"contact-role-customer"}
        label={enumLabel(tr, "contactRole", "customer")}
        checked={ed.isCustomer}
        onToggle={(checked) => send(Message.ToggledRole({ role: "customer", checked }))}
      />
      <Checkbox
        id={"contact-role-supplier"}
        label={enumLabel(tr, "contactRole", "supplier")}
        checked={ed.isSupplier}
        onToggle={(checked) => send(Message.ToggledRole({ role: "supplier", checked }))}
      />
    </div>
    <div data-slot={"form-grid"} class={ui.formGrid}>
      <div class={"col-span-full"}>
        <TextField
          id={"contact-name"}
          label={tr.t("contacts.editor.companyName")}
          value={ed.name}
          required={true}
          onInput={(value) => send(Message.ChangedEditorField({ field: "name", value }))}
        />
      </div>
      <TextField
        id={"contact-ico"}
        label={tr.t("common.field.ico")}
        value={ed.ico}
        mono={true}
        onInput={(value) => send(Message.ChangedEditorField({ field: "ico", value }))}
      />
      <TextField
        id={"contact-dic"}
        label={tr.t("common.field.dic")}
        value={ed.dic}
        mono={true}
        onInput={(value) => send(Message.ChangedEditorField({ field: "dic", value }))}
      />
      <TextField
        id={"contact-legal-form"}
        label={tLocal(ctx.locale, "legalForm")}
        value={ed.legalForm}
        hint={Format.legalFormHint(ed.legalForm, ctx.locale)}
        onInput={(value) => send(Message.ChangedEditorField({ field: "legalForm", value }))}
      />
      <TextField
        id={"contact-phone"}
        label={tr.t("common.field.phone")}
        value={ed.phone}
        onInput={(value) => send(Message.ChangedEditorField({ field: "phone", value }))}
      />
      <TextField
        id={"contact-street"}
        label={tr.t("common.field.street")}
        value={ed.street}
        onInput={(value) => send(Message.ChangedEditorField({ field: "street", value }))}
        onPaste={pasteAddress("street")}
      />
      <TextField
        id={"contact-city"}
        label={tr.t("common.field.city")}
        value={ed.city}
        onInput={(value) => send(Message.ChangedEditorField({ field: "city", value }))}
        onPaste={pasteAddress("city")}
      />
      <TextField
        id={"contact-postal"}
        label={tr.t("common.field.postalCode")}
        value={ed.postalCode}
        mono={true}
        onInput={(value) => send(Message.ChangedEditorField({ field: "postalCode", value }))}
        onPaste={pasteAddress("postalCode")}
      />
      <TextField
        id={"contact-country"}
        label={tr.t("common.field.country")}
        value={ed.country}
        mono={true}
        onInput={(value) => send(Message.ChangedEditorField({ field: "country", value }))}
        onPaste={pasteAddress("country")}
      />
    </div>
    <div class={ui.stack}>
      <span class={ui.fieldLabel}>{tr.t("contacts.editor.invoicingEmails")}</span>
      <div class={"flex flex-col gap-2"}>
        {Arr.map(ed.billingEmails, (email, idx) => (
          <TextField
            id={`contact-email-${idx}`}
            label={`${tr.t("common.field.email")} #${idx + 1}`}
            type={"email"}
            value={email}
            onInput={(value) => send(Message.ChangedEmail({ index: idx, value }))}
            action={
              ed.billingEmails.length > 1 ? (
                <Button
                  label={tr.t("common.action.remove")}
                  variant={"ghost"}
                  small={true}
                  onClick={send(Message.ClickedRemoveEmail({ index: idx }))}
                />
              ) : undefined
            }
          />
        ))}
      </div>
      <div class={ui.row}>
        <Button
          label={tr.t("contacts.editor.addEmail")}
          small={true}
          icon={<Icon name={"plus"} size={14} />}
          onClick={send(Message.ClickedAddEmail())}
        />
      </div>
    </div>
    <TextArea
      id={"contact-note"}
      label={tr.t("common.field.note")}
      value={ed.note}
      onInput={(value) => send(Message.ChangedEditorField({ field: "note", value }))}
    />
  </Card>
);

const viewContactEditBilling = (
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  ed: ContactEditor,
): Markup => (
  <div class="mt-4 flex flex-col gap-3">
    <div
      class={
        "grid grid-cols-1 items-center gap-2.5 border-b border-outline-variant py-2.5 last:border-b-0 @form:grid-cols-[minmax(140px,1fr)_minmax(0,1.4fr)_auto]"
      }
    >
      <div class={"flex flex-col gap-0.5"}>
        <strong>{tr.t("contacts.editor.defaults.currency")}</strong>
        <Badge
          label={
            ed.currencyOverride === ""
              ? tr.t("contacts.override.inherited")
              : tr.t("contacts.override.overridden")
          }
          tone={ed.currencyOverride === "" ? "neutral" : "proforma"}
        />
      </div>
      <SelectField
        id={"contact-def-currency"}
        label={tr.t("contacts.editor.defaults.currency")}
        value={ed.currencyOverride}
        options={[
          { value: "", label: tr.t("contacts.override.workspaceDefault") },
          ...CURRENCY_SELECT_OPTIONS,
        ]}
        searchable={true}
        searchPlaceholder={tr.t("common.action.search")}
        emptyText={tr.t("common.state.noMatches")}
        onChange={(value) => send(Message.ChangedEditorField({ field: "currencyOverride", value }))}
      />
      {ed.currencyOverride !== "" ? (
        <Button
          label={tLocal(ctx.locale, "overrideClear")}
          variant={"ghost"}
          small={true}
          onClick={send(Message.ClearedOverride({ field: "currencyOverride" }))}
        />
      ) : (
        View.text("")
      )}
    </div>
    <div
      class={
        "grid grid-cols-1 items-center gap-2.5 border-b border-outline-variant py-2.5 last:border-b-0 @form:grid-cols-[minmax(140px,1fr)_minmax(0,1.4fr)_auto]"
      }
    >
      <div class={"flex flex-col gap-0.5"}>
        <strong>{tr.t("contacts.editor.defaults.language")}</strong>
        <Badge
          label={
            ed.languageOverride === ""
              ? tr.t("contacts.override.inherited")
              : tr.t("contacts.override.overridden")
          }
          tone={ed.languageOverride === "" ? "neutral" : "proforma"}
        />
      </div>
      <SelectField
        id={"contact-def-language"}
        label={tr.t("contacts.editor.defaults.language")}
        value={ed.languageOverride}
        options={[
          { value: "", label: tr.t("contacts.override.workspaceDefault") },
          ...localeOptions,
        ]}
        onChange={(value) => send(Message.ChangedEditorField({ field: "languageOverride", value }))}
      />
      {ed.languageOverride !== "" ? (
        <Button
          label={tLocal(ctx.locale, "overrideClear")}
          variant={"ghost"}
          small={true}
          onClick={send(Message.ClearedOverride({ field: "languageOverride" }))}
        />
      ) : (
        View.text("")
      )}
    </div>
    <div
      class={
        "grid grid-cols-1 items-center gap-2.5 border-b border-outline-variant py-2.5 last:border-b-0 @form:grid-cols-[minmax(140px,1fr)_minmax(0,1.4fr)_auto]"
      }
    >
      <div class={"flex flex-col gap-0.5"}>
        <strong>{tr.t("contacts.editor.defaults.dueDays")}</strong>
        <Badge
          label={
            ed.dueDaysOverride === ""
              ? tr.t("contacts.override.inherited")
              : tr.t("contacts.override.overridden")
          }
          tone={ed.dueDaysOverride === "" ? "neutral" : "proforma"}
        />
      </div>
      <TextField
        id={"contact-def-due"}
        label={tr.t("contacts.editor.defaults.dueDays")}
        type={"number"}
        value={ed.dueDaysOverride}
        placeholder={"14"}
        onInput={(value) => send(Message.ChangedEditorField({ field: "dueDaysOverride", value }))}
      />
      {ed.dueDaysOverride !== "" ? (
        <Button
          label={tLocal(ctx.locale, "overrideClear")}
          variant={"ghost"}
          small={true}
          onClick={send(Message.ClearedOverride({ field: "dueDaysOverride" }))}
        />
      ) : (
        View.text("")
      )}
    </div>
    <div
      class={
        "grid grid-cols-1 items-center gap-2.5 border-b border-outline-variant py-2.5 last:border-b-0 @form:grid-cols-[minmax(140px,1fr)_minmax(0,1.4fr)_auto]"
      }
    >
      <div class={"flex flex-col gap-0.5"}>
        <strong>{tr.t("contacts.editor.defaults.paymentMethod")}</strong>
        <Badge
          label={
            ed.paymentMethodOverride === ""
              ? tr.t("contacts.override.inherited")
              : tr.t("contacts.override.overridden")
          }
          tone={ed.paymentMethodOverride === "" ? "neutral" : "proforma"}
        />
      </div>
      <SelectField
        id={"contact-def-payment"}
        label={tr.t("contacts.editor.defaults.paymentMethod")}
        value={ed.paymentMethodOverride}
        options={[
          { value: "", label: tr.t("contacts.override.workspaceDefault") },
          ...Arr.map(PAYMENT_METHODS, (pm) => ({
            value: pm,
            label: enumLabel(tr, "paymentMethod", pm),
          })),
        ]}
        onChange={(value) =>
          send(Message.ChangedEditorField({ field: "paymentMethodOverride", value }))
        }
      />
      {ed.paymentMethodOverride !== "" ? (
        <Button
          label={tLocal(ctx.locale, "overrideClear")}
          variant={"ghost"}
          small={true}
          onClick={send(Message.ClearedOverride({ field: "paymentMethodOverride" }))}
        />
      ) : (
        View.text("")
      )}
    </div>
    <div
      class={
        "grid grid-cols-1 items-center gap-2.5 border-b border-outline-variant py-2.5 last:border-b-0 @form:grid-cols-[minmax(140px,1fr)_minmax(0,1.4fr)_auto]"
      }
    >
      <div class={"flex flex-col gap-0.5"}>
        <strong>{tr.t("contacts.editor.defaults.reminders")}</strong>
        <Badge
          label={
            ed.reminderMode === "inherit"
              ? tr.t("contacts.override.inherited")
              : tr.t("contacts.override.overridden")
          }
          tone={ed.reminderMode === "inherit" ? "neutral" : "proforma"}
        />
      </div>
      <div class={ui.stack}>
        <SelectField
          id={"contact-def-reminders"}
          label={tr.t("contacts.editor.defaults.reminders")}
          value={ed.reminderMode}
          options={Arr.map(
            ["inherit", "disabled", "custom"] as const,
            (value) =>
              ({
                value,
                label: enumLabel(tr, "reminderMode", value),
              }) as const,
          )}
          onChange={(value) =>
            value === "inherit" || value === "disabled" || value === "custom"
              ? send(Message.ChangedReminderMode({ mode: value }))
              : undefined
          }
        />
        {ed.reminderMode === "custom" && (
          <TextField
            id={"contact-def-reminder-offsets"}
            label={tr.t("contacts.editor.defaults.reminderOffsets")}
            value={ed.reminderOffsets}
            placeholder={tLocal(ctx.locale, "reminderOffsetsPlaceholder")}
            onInput={(value) =>
              send(Message.ChangedEditorField({ field: "reminderOffsets", value }))
            }
          />
        )}
      </div>
      {View.text("")}
    </div>
    <TextArea
      id={"contact-def-note"}
      label={tr.t("contacts.editor.defaults.note")}
      value={ed.defaultNoteOverride}
      onInput={(value) => send(Message.ChangedEditorField({ field: "defaultNoteOverride", value }))}
    />
    <TextField
      id="contact-def-email-doc-subject"
      label={tLocal(ctx.locale, "emailDocSubjectLabel")}
      value={ed.emailDocSubject}
      onInput={(value) => send(Message.ChangedEditorField({ field: "emailDocSubject", value }))}
    />
    <TextArea
      id="contact-def-email-doc-body"
      label={tLocal(ctx.locale, "emailDocBodyLabel")}
      value={ed.emailDocBody}
      onInput={(value) => send(Message.ChangedEditorField({ field: "emailDocBody", value }))}
    />
    <TextField
      id="contact-def-email-rem-subject"
      label={tLocal(ctx.locale, "emailRemSubjectLabel")}
      value={ed.emailRemSubject}
      onInput={(value) => send(Message.ChangedEditorField({ field: "emailRemSubject", value }))}
    />
    <TextArea
      id="contact-def-email-rem-body"
      label={tLocal(ctx.locale, "emailRemBodyLabel")}
      value={ed.emailRemBody}
      onInput={(value) => send(Message.ChangedEditorField({ field: "emailRemBody", value }))}
    />
  </div>
);

const contactEditorTitle = (
  isCreate: boolean,
  ed: ContactEditor,
  tr: ReturnType<typeof translator>,
): string => {
  if (isCreate) return tr.t("contacts.list.new");
  if (ed.name === "") return tr.t("contacts.editor.title");
  return ed.name;
};

const contactEditorActions = (
  isCreate: boolean,
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  ed: ContactEditor,
) => {
  if (isCreate) {
    return [
      <Button
        label={tr.t("common.action.create")}
        variant={"primary"}
        busy={ed.saving}
        onClick={send(Message.SubmittedEditor())}
      />,
    ];
  }
  if (model.conflict !== undefined) return [];
  return [
    <AutosaveStatus
      locale={ctx.locale}
      state={ed.autosave}
      onRetry={send(Message.ClickedRetryAutosave())}
      onReload={send(Message.ClickedReloadAutosave())}
    />,
  ];
};

const contactEditorHeading = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  route: Extract<Route, { _tag: "Contact" | "ContactNew" }>,
  ed: ContactEditor,
) => {
  const isCreate = route._tag === "ContactNew";
  return (
    <div class={ui.stack}>
      <PageHeader
        title={contactEditorTitle(isCreate, ed, tr)}
        eyebrow={
          <LinkButton
            label={tLocal(ctx.locale, "backToList")}
            href={
              route._tag === "ContactNew"
                ? href({ _tag: "Contacts", ws: route.ws, query: {} })
                : href({ _tag: "Contact", ws: route.ws, id: route.id, mode: "view" })
            }
            variant={"ghost"}
            small={true}
          />
        }
        actions={contactEditorActions(isCreate, model, ctx, send, tr, ed)}
      />
      {model.conflict !== undefined && canWrite(ctx) && (
        <InlineReview
          ctx={ctx}
          state={model.conflict}
          act={(action) => send(contactReviewMessage(action))}
          field={contactField}
          ready={
            model.conflict.staged !== null &&
            contactPayload(ed, model.conflict.staged) !== undefined
          }
        />
      )}
    </div>
  );
};

const viewContactEditor = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  route: Extract<Route, { _tag: "Contact" | "ContactNew" }>,
): Markup => {
  const ed = model.editor;
  if (
    model.conflict !== undefined &&
    (!canWrite(ctx) || EditReviewFlow.denied(model.conflict, ctx))
  )
    return (
      <Page>
        <Banner text={tr.t("error.forbidden")} tone="error" />
      </Page>
    );
  if (model.detail._tag === "Failed" && ed === null)
    return (
      <Page>
        <Banner text={textOf(tr, model.detail.failure.text)} tone="error" />
      </Page>
    );
  if (ed === null) {
    return (
      <Page>
        <SkeletonPageHeader
          eyebrow={
            <LinkButton
              label={tLocal(ctx.locale, "backToList")}
              href={href({ _tag: "Contacts", ws: route.ws, query: {} })}
              variant={"ghost"}
              small={true}
            />
          }
          title={tr.t("contacts.editor.title")}
          actionWidths={["5.5rem", "6.5rem"]}
        />
        <SkeletonContactEditor
          identityTitle={tr.t("contacts.detail.particulars")}
          addressTitle={tr.t("common.field.address")}
          billingTitle={tr.t("contacts.editor.defaults.title")}
        />
      </Page>
    );
  }
  const isCreate = route._tag === "ContactNew";
  const pasteAddress = (field: Format.AddressField) => (text: string) => {
    const next = Format.applyAddressPaste(
      { street: ed.street, city: ed.city, postalCode: ed.postalCode, country: ed.country },
      field,
      text,
      { defaultCountry: "CZ" },
    );
    return next === undefined ? undefined : send(Message.PastedEditorAddress(next));
  };

  return (
    <Page>
      {contactEditorHeading(model, ctx, send, tr, route, ed)}
      <Card>
        <CardTitle title={"ARES"} />
        <p class={cn(ui.small, ui.muted)}>{tr.t("contacts.editor.icoFirst")}</p>
        {ed.aresError !== null && <Banner text={ed.aresError} tone={"error"} />}
        <TextField
          id={"contact-ares-ico"}
          label={tr.t("common.field.ico")}
          value={ed.icoLookup}
          mono={true}
          placeholder={"27082440"}
          onInput={(value) => send(Message.ChangedEditorField({ field: "icoLookup", value }))}
          action={
            <Button
              label={tr.t("contacts.editor.lookup")}
              disabled={model.conflict !== undefined}
              busy={ed.aresBusy}
              onClick={send(Message.ClickedLookupAres())}
            />
          }
        />
      </Card>
      <form
        class={ui.stack}
        use={(element) => {
          const withSubmit = element.on(
            "submit",
            send(isCreate ? Message.SubmittedEditor() : Message.BlurredEditor()),
            { preventDefault: true },
          );
          return isCreate ? withSubmit : withSubmit.on("focusout", send(Message.BlurredEditor()));
        }}
      >
        <fieldset
          class="m-0 grid min-w-0 gap-4 border-0 p-0"
          disabled={model.conflict?.saving === true}
        >
          {ed.error !== null && model.conflict === undefined && (
            <Banner text={ed.error} tone={"error"} />
          )}
          {viewContactEditParticulars(ctx, send, tr, ed, pasteAddress)}
          <Card>
            <details data-testid="contact-advanced-overrides">
              <summary class="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
                <span class="font-semibold">{tLocal(ctx.locale, "advancedOverrides")}</span>
                <span class={cn(ui.small, ui.muted, "block")}>
                  {tr.t("contacts.editor.defaults.intro")}
                </span>
              </summary>
              {viewContactEditBilling(ctx, send, tr, ed)}
            </details>
          </Card>
        </fieldset>
      </form>
    </Page>
  );
};

const viewContactBilling = (
  contact: ContactRecord,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  resolvedBilling: ReturnType<typeof ViewModels.resolveBilling>,
  resolvedReminders: ReturnType<typeof ViewModels.resolveReminders>,
  sourceBadge: (source: ViewModels.SettingSource) => Markup,
): Markup => (
  <Card>
    <CardTitle title={tr.t("contacts.detail.billingDefaults")} />
    <Dl
      rows={[
        [
          tr.t("contacts.editor.defaults.currency"),
          <div class={ui.row}>
            <strong>{resolvedBilling.currency.value}</strong>
            {sourceBadge(resolvedBilling.currency.source)}
          </div>,
        ],
        [
          tr.t("contacts.editor.defaults.language"),
          <div class={ui.row}>
            <strong>{enumLabel(tr, "locale", resolvedBilling.language.value)}</strong>
            {sourceBadge(resolvedBilling.language.source)}
          </div>,
        ],
        [
          tr.t("contacts.editor.defaults.dueDays"),
          <div class={ui.row}>
            <strong class={ui.num}>
              {tLocal(ctx.locale, "daysUnit", { days: resolvedBilling.dueDays.value })}
            </strong>
            {sourceBadge(resolvedBilling.dueDays.source)}
          </div>,
        ],
        [
          tr.t("contacts.editor.defaults.paymentMethod"),
          <div class={ui.row}>
            <strong>{enumLabel(tr, "paymentMethod", resolvedBilling.paymentMethod.value)}</strong>
            {sourceBadge(resolvedBilling.paymentMethod.source)}
          </div>,
        ],
        [
          tr.t("contacts.editor.defaults.reminders"),
          <div class={ui.row}>
            <strong>
              {contactRemindersLabel(
                ctx.locale,
                contact.defaults.reminderPolicy?.mode,
                resolvedReminders,
              )}
            </strong>
            {sourceBadge(resolvedReminders.source)}
          </div>,
        ],
      ]}
    />
  </Card>
);

const contactRemindersLabel = (
  locale: PageContext["locale"],
  mode: ContactView["defaults"]["reminderPolicy"] extends infer P
    ? P extends { readonly mode: infer M }
      ? M | undefined
      : undefined
    : undefined,
  resolvedReminders: { readonly source: string; readonly value: ReadonlyArray<number> },
): string => {
  if (mode === "disabled") return tLocal(locale, "remindersDisabled");
  if (resolvedReminders.source === "contact") {
    return tLocal(locale, "remindersCustom", {
      offsets: Arr.join(Arr.map(resolvedReminders.value, String), ", "),
    });
  }
  return tLocal(locale, "remindersInherit");
};

const viewContactDocuments = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  route: Extract<Route, { _tag: "Contact" }>,
  docs: ReadonlyArray<RelatedDocumentRecord>,
  pending: ReadonlyArray<PendingEdit>,
): Markup => (
  <Card>
    <CardTitle title={tr.t("contacts.detail.documents")} />
    {docs.length === 0 ? (
      <p class={ui.muted}>{tLocal(ctx.locale, "noDocuments")}</p>
    ) : (
      <Table<RelatedDocumentRecord>
        caption={tr.t("contacts.detail.documents")}
        rows={docs}
        rowKey={(d) => d.id}
        columns={[
          {
            header: tLocal(ctx.locale, "docNumber"),
            cell: (d) => (
              <div class="flex flex-wrap items-center gap-2">
                <a
                  data-row-primary="true"
                  href={href({
                    _tag: "Document",
                    ws: route.ws,
                    id: DocumentId.make(d.id),
                    tab: "preview",
                  })}
                >
                  <Mono value={d.number ?? Str.slice(0, 8)(d.id)} />
                </a>
                {PendingBadge({ edits: pendingFor(pending, d.id), ...pendingLabels(ctx.locale) })}
              </div>
            ),
          },
          {
            header: tLocal(ctx.locale, "docDate"),
            cell: (d) => dateText(ctx.locale, d.issuedOn),
          },
          {
            header: tLocal(ctx.locale, "docStatus"),
            cell: (d) => <Badge label={d.settlement} tone={"neutral"} />,
          },
          {
            header: tLocal(ctx.locale, "docTotal"),
            align: "end",
            numeric: true,
            cell: (d) => moneyText(ctx.locale, d.totalAmount, d.currency),
          },
        ]}
      />
    )}
  </Card>
);

const viewContactExpenses = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  route: Extract<Route, { _tag: "Contact" }>,
  expenses: ReadonlyArray<ExpenseSummaryRecord>,
): Markup => (
  <Card>
    <CardTitle title={tr.t("contacts.detail.expenses")} />
    {expenses.length === 0 ? (
      <p class={ui.muted}>{tLocal(ctx.locale, "noExpenses")}</p>
    ) : (
      <Table<ExpenseSummaryRecord>
        caption={tr.t("contacts.detail.expenses")}
        rows={expenses}
        rowKey={(ex) => ex.id}
        columns={[
          {
            header: tLocal(ctx.locale, "docNumber"),
            cell: (ex) => (
              <a
                data-row-primary="true"
                href={href({
                  _tag: "Expense",
                  ws: route.ws,
                  id: ExpenseId.make(ex.id),
                  mode: "view",
                })}
              >
                <Mono value={ex.supplierDocumentNumber ?? Str.slice(0, 8)(ex.id)} />
              </a>
            ),
          },
          {
            header: tLocal(ctx.locale, "docDate"),
            cell: (ex) => dateText(ctx.locale, ex.issuedOn),
          },
          {
            header: tLocal(ctx.locale, "docStatus"),
            cell: (ex) => (
              <Badge
                label={enumLabel(tr, "settlement", ex.settlement)}
                tone={settlementTone(ex.settlement)}
              />
            ),
          },
          {
            header: tLocal(ctx.locale, "docTotal"),
            align: "end",
            numeric: true,
            cell: (ex) =>
              ex.total !== null && ex.currency !== null
                ? moneyText(ctx.locale, ex.total, ex.currency)
                : "—",
          },
        ]}
      />
    )}
  </Card>
);

const viewContactParticulars = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  contact: ContactRecord,
): Markup => {
  const addressLine = Arr.join(
    Arr.filter(
      [
        contact.address.street,
        Arr.join(
          Arr.filter(
            [contact.address.postalCode, contact.address.city],
            (value): value is string => value !== null && value !== "",
          ),
          " ",
        ),
        contact.address.country,
      ],
      (p): p is string => p !== null && p !== "",
    ),
    ", ",
  );

  return (
    <Card>
      <CardTitle title={tr.t("contacts.detail.particulars")} />
      <Dl
        rows={[
          [tr.t("common.field.ico"), contact.ico !== null ? <Mono value={contact.ico} /> : "—"],
          [tr.t("common.field.dic"), contact.dic !== null ? <Mono value={contact.dic} /> : "—"],
          [
            tLocal(ctx.locale, "legalForm"),
            Format.legalFormLabel(contact.legalForm, ctx.locale) ?? "—",
          ],
          [tr.t("common.field.address"), addressLine || "—"],
          [
            tr.t("contacts.editor.invoicingEmails"),
            contact.billingEmails.length > 0 ? Arr.join(contact.billingEmails, ", ") : "—",
          ],
          [tr.t("common.field.phone"), contact.phone ?? "—"],
          [tr.t("common.field.note"), contact.note ?? "—"],
          [
            tLocal(ctx.locale, "registrySynced"),
            contact.registryFetchedAt !== null
              ? Format.formatDateTime({ locale: ctx.locale, instant: contact.registryFetchedAt })
              : "—",
          ],
        ]}
      />
    </Card>
  );
};

const viewContactDetailHeader = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  route: Extract<Route, { _tag: "Contact" }>,
  contact: ContactRecord,
): Markup => (
  <PageHeader
    title={contact.name}
    eyebrow={
      <div class="flex flex-wrap items-center gap-2">
        <LinkButton
          label={tLocal(ctx.locale, "backToList")}
          href={href({ _tag: "Contacts", ws: route.ws, query: {} })}
          variant={"ghost"}
          small={true}
        />
        {PendingBadge({
          edits: pendingFor(model.pending, contact.id),
          ...pendingLabels(ctx.locale),
        })}
      </div>
    }
    actions={[
      ...(writable
        ? [
            <LinkButton
              label={tr.t("contacts.detail.newInvoice")}
              href={href({
                _tag: "DocumentNew",
                ws: route.ws,
                kind: "invoice",
                from: { _tag: "Contact", id: ContactId.make(contact.id) },
              })}
              variant={"primary"}
            />,
            ...(contact.ico !== null && !hasPendingEdits(model, contact.id)
              ? [
                  <Button
                    label={tr.t("contacts.detail.refreshAres")}
                    busy={model.refreshingAres}
                    onClick={send(Message.ClickedRefreshAres())}
                  />,
                ]
              : []),
            ...(hasPendingEdits(model, contact.id)
              ? []
              : [
                  <LinkButton
                    label={tr.t("common.action.edit")}
                    href={href({
                      _tag: "Contact",
                      ws: route.ws,
                      id: ContactId.make(contact.id),
                      mode: "edit",
                    })}
                  />,
                ]),
            ...(!contact.archived
              ? [
                  <Button
                    label={tr.t("common.action.archive")}
                    variant={"danger"}
                    onClick={send(Message.RequestedArchive())}
                  />,
                ]
              : []),
          ]
        : []),
    ]}
  />
);

const viewContactDetail = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  route: Extract<Route, { _tag: "Contact" }>,
): Markup => {
  const contact = Remote.dataOf(model.detail);
  if (model.detail._tag === "Loading" || model.detail._tag === "Idle") {
    return (
      <Page>
        <SkeletonPageHeader
          eyebrow={
            <LinkButton
              label={tLocal(ctx.locale, "backToList")}
              href={href({ _tag: "Contacts", ws: route.ws, query: {} })}
              variant={"ghost"}
              small={true}
            />
          }
          titleWidth="13rem"
          actionWidths={writable ? ["7.5rem", "5.5rem", "6rem"] : []}
        />
        <SkeletonContactDetail
          particularsTitle={tr.t("contacts.detail.particulars")}
          billingTitle={tr.t("contacts.detail.billingDefaults")}
          documentsTitle={tr.t("contacts.detail.documents")}
          expensesTitle={tr.t("contacts.detail.expenses")}
          docHeaders={[
            tr.t("documents.list.column.number"),
            tr.t("documents.list.column.issued"),
            tr.t("documents.list.column.status"),
            { label: tr.t("documents.list.column.total"), align: "end" },
          ]}
          expenseHeaders={[
            tr.t("expenses.list.column.date"),
            tr.t("expenses.list.column.number"),
            tr.t("common.field.status"),
            { label: tr.t("expenses.list.column.total"), align: "end" },
          ]}
        />
      </Page>
    );
  }
  if (model.detail._tag === "Failed" || contact === undefined) {
    return (
      <Page>
        <PageHeader title={tr.t("contacts.editor.title")} />
        <Banner
          text={
            model.detail._tag === "Failed"
              ? textOf(tr, model.detail.failure.text)
              : tr.t("common.state.error")
          }
          tone="error"
          action={
            <Button
              label={tr.t("common.action.retry")}
              small={true}
              onClick={send(Message.ClickedRetryDetail())}
            />
          }
        />
      </Page>
    );
  }

  const resolvedBilling = ViewModels.resolveBilling({
    kind: "invoice",
    contact: toDomainContactDefaults(contact.defaults),
    workspace: {
      currency: CurrencyCode.make("CZK"),
      language: I18n.DEFAULT_LOCALE,
      dueDays: 14,
      paymentMethod: "bank_transfer",
    },
  });
  const resolvedReminders = ViewModels.resolveReminders(
    toDomainContactDefaults(contact.defaults).reminderPolicy,
    [7, 14],
  );

  const docs = Remote.dataOf(model.relatedDocs) ?? [];
  const expenses = Remote.dataOf(model.relatedExpenses) ?? [];

  const sourceBadge = (source: ViewModels.SettingSource) => (
    <Badge
      label={enumLabel(tr, "settingSource", source)}
      tone={source === "contact" ? "proforma" : "neutral"}
    />
  );

  return (
    <Page>
      {viewContactDetailHeader(model, ctx, send, tr, writable, route, contact)}
      {viewContactSource(model, ctx, send, tr, writable, contact)}
      <div class={ui.row}>
        {Arr.map(
          contact.roles,
          (r): Markup => (
            <Badge
              label={enumLabel(tr, "contactRole", r)}
              tone={r === "customer" ? "proforma" : "neutral"}
            />
          ),
        )}
        {contact.archived && <Badge label={tLocal(ctx.locale, "archivedBadge")} tone={"outline"} />}
      </div>
      <div
        class={
          "grid grid-cols-1 items-start gap-4 @split:grid-cols-[minmax(0,1.4fr)_minmax(280px,1fr)]"
        }
      >
        {viewContactParticulars(ctx, tr, contact)}
        {viewContactBilling(contact, ctx, tr, resolvedBilling, resolvedReminders, sourceBadge)}
      </div>
      {viewContactDocuments(ctx, tr, route, docs, model.relatedDocsPending)}
      {viewContactExpenses(ctx, tr, route, expenses)}
      {model.archiveDialog._tag === "Confirming" ? (
        <Dialog
          id={"contact-archive-dialog"}
          title={tLocal(ctx.locale, "archiveTitle")}
          alert={true}
          onClose={send(Message.CancelledArchive())}
          body={[<p>{tLocal(ctx.locale, "archiveBody", { name: contact.name })}</p>]}
          actions={[
            <Button
              label={tr.t("common.action.cancel")}
              onClick={send(Message.CancelledArchive())}
            />,
            <Button
              label={tr.t("common.action.archive")}
              variant={"danger"}
              busy={model.archiveDialog.busy}
              onClick={send(Message.ConfirmedArchive())}
            />,
          ]}
        />
      ) : (
        View.text("")
      )}
    </Page>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const tr = translator(ctx.locale);
  const route = model.route;
  const writable = canWrite(ctx);

  // --- List view ---
  if (route._tag === "Contacts") return viewContactList(model, ctx, send, tr, writable, route);

  // --- Editor view (new or edit) ---
  if (route._tag === "ContactNew" || route.mode === "edit")
    return viewContactEditor(model, ctx, send, tr, route);

  // --- Detail view ---
  return viewContactDetail(model, ctx, send, tr, writable, route);
});

const viewContactSource = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  contact: ContactRecord,
): Markup | null =>
  contact.sourceBookId === undefined ? null : (
    <Card>
      <div class={ui.row}>
        <Badge tone={"neutral"} label={tLocal(ctx.locale, "source")} />
        {writable && !contact.archived && (
          <Button
            label={tLocal(ctx.locale, "refreshSource")}
            busy={model.addressBook.busy}
            onClick={send(Message.RequestedSourceRefresh())}
          />
        )}
      </div>
      {model.addressBook.failure !== null && (
        <Banner tone={"error"} text={textOf(tr, model.addressBook.failure.text)} />
      )}
      {model.addressBook.outcome !== null && (
        <Banner
          tone={model.addressBook.outcome === "missing" ? "error" : "info"}
          text={tLocal(ctx.locale, model.addressBook.outcome)}
        />
      )}
    </Card>
  );
