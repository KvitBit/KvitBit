/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Subscription, UiSchema, View } from "@effect/ui";
/**
 * Expenses screen (Screens 13 & 14, routes `Expenses` | `ExpenseCapture` | `Expense`).
 * Czech term: Náklady (#171).
 * - List with search, status/settlement filter chips & incomplete badge, Quick Capture file drop
 *   & picker target, zero-CLS shimmer skeleton
 * - Quick Capture route for uploading/queuing receipts & invoices (PDF/JPEG/PNG/HEIC)
 * - Split Expense Editor & Detail with PDF/photo attachment viewer (zoom, download, detach, upload),
 *   supplier ARES lookup, VAT breakdown & deductibility %, multi-currency CNB FX rate conversion,
 *   and record/remove payment workflow
 */
import {
  AttachmentId,
  BankMovementId,
  ContactId,
  CurrencyCode,
  ExpenseId,
  ExpenseInput,
  ExpensePatch,
  ExpenseSupplierCountry,
  IsoDate,
  type Money,
  PaymentId,
  PaymentMethod,
  VatTreatment,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format } from "@kvitbit/ui-port";
import { ExpenseSearch, LocalStore } from "@kvitbit/ui-port/local";
import { Autosave, type AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

import {
  cachedGet,
  cachedList,
  Failure,
  queuedWrite,
  request,
  settle,
  type WriteHandlers,
} from "../../app/api";
import {
  AutosaveModel,
  AutosaveOutcome,
  autosaveCommands,
  autosaveFailure,
} from "../../app/autosave";
import { AutosaveStatus } from "../../app/autosave-view";
import type { PageCommand } from "../../app/commands";
import { copy, textOf, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import { localCacheChanges } from "../../app/local-cache-subscription";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
  type RouteChange,
} from "../../app/page";
import { pendingLabels } from "../../app/pending";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  ActionButton,
  Badge,
  Banner,
  Button,
  Card,
  CardActions,
  CardTitle,
  Dialog,
  Dl,
  EmptyState,
  InfoTip,
  LinkButton,
  Mono,
  Page,
  PageHeader,
  PendingBadge,
  SearchInput,
  Segmented,
  SelectField,
  Skeleton,
  type SkeletonHeader,
  SkeletonTable,
  Table,
  TextArea,
  TextField,
  ToggleChip,
} from "../../ui/kit";
import { SkeletonExpenseSplit, SkeletonPageHeader } from "../../ui/skeletons";
import { buttonVariants, cn, dropzoneVariants, ui } from "../../ui/styles";
import {
  adoptReplay,
  PendingRecord,
  pendingRecords,
  pendingRows,
  Replay,
  recordRef,
  replayCommands,
} from "./pending-records";
import {
  apiCommand,
  CURRENCY_SELECT_OPTIONS,
  canWrite,
  computeExpensePreview,
  dateText,
  downloadUrl,
  ExpenseAttachmentRecord,
  ExpenseSummaryRecord,
  ExpenseViewRecord,
  enumLabel,
  formatBytes,
  formatDecimalFixed,
  moneyText,
  newIdempotencyKey,
  normalizeContact,
  normalizeExpenseSummary,
  normalizeExpenseView,
  normalizeOptionalText,
  normalizePayment,
  PAYMENT_METHODS,
  PaymentRecord,
  parseUserDecimal,
  partialDeductibilityPercent,
  settlementTone,
  textOrEmpty,
  todayIso,
  trimToNull,
  uploadAttachment,
  VAT_TREATMENTS,
  vatRatePercent,
} from "./shared";

export const Route = Schema.Union([
  RouteCases.Expenses,
  RouteCases.ExpenseCapture,
  RouteCases.ExpenseNew,
  RouteCases.Expense,
]);
export type Route = typeof Route.Type;

const ExpenseTargetRoute = Schema.Union([RouteCases.ExpenseNew, RouteCases.Expense]);

const ALLOWED_MIME_TYPES = "application/pdf,image/jpeg,image/png,image/heic";

const tLocal = copy({
  cs: {
    snapUpload: "Vyfotit / Nahrát",
    partialList: "Výsledky zahrnují jen načtené výdaje.",
    filterAll: "Vše ({count})",
    filterIncomplete: "Neúplné ({count})",
    filterUnpaid: "Nezaplaceno",
    filterPaid: "Zaplaceno",
    colCategory: "Kategorie",
    colStatus: "Stav",
    dropTitle: "Přetáhněte sem PDF nebo fotku účtenky",
    dropSub: "Vytvoří se neúplný náklad s přílohou, který můžete ihned doplnit.",
    captureSubtitle: "PDF, JPG, PNG, HEIC",
    captureQueue: "Fronta nahrávání",
    captureEmpty: "Zatím jste nevybrali žádné soubory.",
    backToList: "Zpět na náklady",
    supplierIco: "IČO dodavatele",
    supplierName: "Název dodavatele",
    supplierDic: "DIČ dodavatele",
    aresLookup: "Načíst z ARES",
    aresLoaded: "Dodavatel načten z ARES.",
    icoInvalid: "Zadejte platné 8místné IČO.",
    deductibility: "Nárok na odpočet DPH",
    dedFull: "Plný (100 %)",
    dedPartial: "Krácený (%)",
    dedNone: "Bez nároku (0 %)",
    dedPercent: "Koeficient (%)",
    deductibleVat: "Odpočitatelná DPH",
    fxRateLabel: "Kurz ČNB ({currency} / CZK)",
    fxLoading: "Načítám kurz ČNB…",
    fxFixingNote: "Kurz ČNB ze dne {date}: {qty} {currency} = {rate} Kč",
    statusComplete: "Kompletní náklad",
    statusIncomplete: "Uložit jako neúplný",
    paymentsTitle: "Úhrady nákladu",
    paymentsEmpty: "Zatím nejsou zapsány žádné platby.",
    recordPaymentTitle: "Zapsat platbu nákladu",
    removePaymentTitle: "Odebrat platbu?",
    removePaymentReason: "Důvod odebrání (auditní záznam)",
    paidOn: "Datum platby",
    method: "Způsob úhrady",
    amountPaid: "Uhrazeno",
    noAttachments: "K nákladu zatím není připojena žádná příloha.",
    zoomLabel: "Přiblížení: {pct} %",
    previewFallback: "Náhled souboru {name}",
    totalRequired: "Pro kompletní náklad zadejte celkovou částku a datum vystavení.",
    vatMismatch: "Součet řádků DPH se liší od celkové částky o {diff}.",
    staleNotice: "Náklad byl mezitím upraven. Načtěte aktuální stav.",
    savedToast: "Náklad uložen.",
    paymentRecorded: "Platba zapsána.",
    paymentRemoved: "Platba odebrána.",
    attachmentAdded: "Příloha připojena.",
    attachmentRemoved: "Příloha odebrána.",
    selfAssessedRate: "Samovyměření",
    readOnlyBadge: "Režim účetní (jen pro čtení)",
    invalidVariableSymbol: "Variabilní symbol smí obsahovat 1 až 10 číslic.",
    bankMovementChip: "Bankovní pohyb",
    paymentsReopenTip:
      "Odebráním platby spárované s bankovním pohybem se pohyb znovu otevře ke kontrole.",
  },
  en: {
    snapUpload: "Snap / Upload",
    partialList: "Results include only the expenses loaded so far.",
    filterAll: "All ({count})",
    filterIncomplete: "Incomplete ({count})",
    filterUnpaid: "Unpaid",
    filterPaid: "Paid",
    colCategory: "Category",
    colStatus: "Status",
    dropTitle: "Drop a PDF or receipt photo here",
    dropSub: "Creates an incomplete expense with the attachment ready to complete.",
    captureSubtitle: "PDF, JPG, PNG, HEIC",
    captureQueue: "Upload queue",
    captureEmpty: "No files selected yet.",
    backToList: "Back to expenses",
    supplierIco: "Supplier IČO",
    supplierName: "Supplier name",
    supplierDic: "Supplier VAT ID",
    aresLookup: "ARES lookup",
    aresLoaded: "Supplier loaded from ARES.",
    icoInvalid: "Enter a valid 8-digit Czech IČO.",
    deductibility: "VAT deductibility",
    dedFull: "Full (100%)",
    dedPartial: "Partial (%)",
    dedNone: "None (0%)",
    dedPercent: "Deductible %",
    deductibleVat: "Deductible VAT",
    fxRateLabel: "CNB rate ({currency} / CZK)",
    fxLoading: "Fetching CNB rate…",
    fxFixingNote: "CNB fixing from {date}: {qty} {currency} = {rate} CZK",
    statusComplete: "Complete expense",
    statusIncomplete: "Save as incomplete",
    paymentsTitle: "Expense payments",
    paymentsEmpty: "No payments recorded yet.",
    recordPaymentTitle: "Record expense payment",
    removePaymentTitle: "Remove payment?",
    removePaymentReason: "Reason for removal (audit log)",
    paidOn: "Payment date",
    method: "Payment method",
    amountPaid: "Paid",
    noAttachments: "No attachments linked to this expense yet.",
    zoomLabel: "Zoom: {pct}%",
    previewFallback: "Preview of {name}",
    totalRequired: "Enter total amount and issue date for a complete expense.",
    vatMismatch: "VAT breakdown sum differs from total by {diff}.",
    staleNotice: "This expense changed elsewhere. Reload to get the latest version.",
    savedToast: "Expense saved.",
    paymentRecorded: "Payment recorded.",
    paymentRemoved: "Payment removed.",
    attachmentAdded: "Attachment added.",
    attachmentRemoved: "Attachment removed.",
    selfAssessedRate: "Self-assessed",
    readOnlyBadge: "Accountant mode (read-only)",
    invalidVariableSymbol: "Variable symbol must be 1 to 10 digits.",
    bankMovementChip: "Bank movement",
    paymentsReopenTip:
      "Removing a payment linked to a Bank Movement reopens that movement for review.",
  },
  pl: {
    snapUpload: "Zdjęcie / Prześlij",
    partialList: "Wyniki obejmują tylko wczytane wydatki.",
    filterAll: "Wszystkie ({count})",
    filterIncomplete: "Niekompletne ({count})",
    filterUnpaid: "Nieopłacone",
    filterPaid: "Opłacone",
    colCategory: "Kategoria",
    colStatus: "Status",
    dropTitle: "Upuść tutaj plik PDF lub zdjęcie paragonu",
    dropSub: "Powstanie niekompletny wydatek z załącznikiem, który możesz od razu uzupełnić.",
    captureSubtitle: "PDF, JPG, PNG, HEIC",
    captureQueue: "Kolejka przesyłania",
    captureEmpty: "Nie wybrano jeszcze plików.",
    backToList: "Wróć do wydatków",
    supplierIco: "IČO dostawcy",
    supplierName: "Nazwa dostawcy",
    supplierDic: "DIČ dostawcy",
    aresLookup: "Pobierz z ARES",
    aresLoaded: "Dane dostawcy pobrano z ARES.",
    icoInvalid: "Wpisz prawidłowy 8-cyfrowy czeski numer IČO.",
    deductibility: "Odliczenie VAT",
    dedFull: "Pełne (100 %)",
    dedPartial: "Częściowe (%)",
    dedNone: "Brak (0 %)",
    dedPercent: "Procent odliczenia",
    deductibleVat: "VAT do odliczenia",
    fxRateLabel: "Kurs ČNB ({currency} / CZK)",
    fxLoading: "Wczytywanie kursu ČNB…",
    fxFixingNote: "Kurs ČNB z dnia {date}: {qty} {currency} = {rate} CZK",
    statusComplete: "Wydatek kompletny",
    statusIncomplete: "Zapisz jako niekompletny",
    paymentsTitle: "Płatności za wydatek",
    paymentsEmpty: "Brak zarejestrowanych płatności.",
    recordPaymentTitle: "Zarejestruj płatność za wydatek",
    removePaymentTitle: "Usunąć płatność?",
    removePaymentReason: "Powód usunięcia (dziennik zmian)",
    paidOn: "Data płatności",
    method: "Metoda płatności",
    amountPaid: "Zapłacono",
    noAttachments: "Do tego wydatku nie dołączono jeszcze żadnych załączników.",
    zoomLabel: "Powiększenie: {pct} %",
    previewFallback: "Podgląd pliku {name}",
    totalRequired: "Aby wydatek był kompletny, podaj kwotę całkowitą i datę wystawienia.",
    vatMismatch: "Suma rozbicia VAT różni się od kwoty całkowitej o {diff}.",
    staleNotice:
      "Ten wydatek został zmieniony w innym miejscu. Wczytaj go ponownie, aby zobaczyć najnowszą wersję.",
    savedToast: "Wydatek zapisany.",
    paymentRecorded: "Płatność zarejestrowana.",
    paymentRemoved: "Płatność usunięta.",
    attachmentAdded: "Załącznik dodany.",
    attachmentRemoved: "Załącznik usunięty.",
    selfAssessedRate: "Samonaliczenie",
    readOnlyBadge: "Tryb księgowego (tylko do odczytu)",
    invalidVariableSymbol: "Symbol zmienny musi składać się z 1–10 cyfr.",
    bankMovementChip: "Operacja bankowa",
    paymentsReopenTip:
      "Usunięcie płatności powiązanej z operacją bankową otwiera tę operację ponownie.",
  },
  sk: {
    snapUpload: "Odfotiť / Nahrať",
    partialList: "Výsledky zahŕňajú iba načítané výdavky.",
    filterAll: "Všetky ({count})",
    filterIncomplete: "Neúplné ({count})",
    filterUnpaid: "Neuhradené",
    filterPaid: "Uhradené",
    colCategory: "Kategória",
    colStatus: "Stav",
    dropTitle: "Presuňte sem PDF alebo fotku účtenky",
    dropSub: "Vytvorí sa neúplný náklad s prílohou, ktorý môžete hneď doplniť.",
    captureSubtitle: "PDF, JPG, PNG, HEIC",
    captureQueue: "Front nahrávania",
    captureEmpty: "Zatiaľ ste nevybrali žiadne súbory.",
    backToList: "Späť na náklady",
    supplierIco: "IČO dodávateľa",
    supplierName: "Názov dodávateľa",
    supplierDic: "IČ DPH dodávateľa",
    aresLookup: "Načítať z ARES",
    aresLoaded: "Dodávateľ načítaný z ARES.",
    icoInvalid: "Zadajte platné 8-miestne české IČO.",
    deductibility: "Odpočet DPH",
    dedFull: "Plný (100 %)",
    dedPartial: "Čiastočný (%)",
    dedNone: "Bez nároku (0 %)",
    dedPercent: "Podiel odpočtu (%)",
    deductibleVat: "Odpočítateľná DPH",
    fxRateLabel: "Kurz ČNB ({currency} / CZK)",
    fxLoading: "Načítavame kurz ČNB…",
    fxFixingNote: "Kurz ČNB zo dňa {date}: {qty} {currency} = {rate} Kč",
    statusComplete: "Kompletný náklad",
    statusIncomplete: "Uložiť ako neúplný",
    paymentsTitle: "Úhrady nákladu",
    paymentsEmpty: "Zatiaľ nie sú zapísané žiadne platby.",
    recordPaymentTitle: "Zapísať platbu nákladu",
    removePaymentTitle: "Odobrať platbu?",
    removePaymentReason: "Dôvod odobratia (auditný záznam)",
    paidOn: "Dátum platby",
    method: "Spôsob úhrady",
    amountPaid: "Uhradené",
    noAttachments: "K nákladu zatiaľ nie je pripojená žiadna príloha.",
    zoomLabel: "Priblíženie: {pct} %",
    previewFallback: "Náhľad súboru {name}",
    totalRequired: "Pre kompletný náklad zadajte celkovú sumu a dátum vystavenia.",
    vatMismatch: "Súčet riadkov DPH sa líši od celkovej sumy o {diff}.",
    staleNotice: "Náklad bol medzitým upravený. Načítajte aktuálny stav.",
    savedToast: "Náklad uložený.",
    paymentRecorded: "Platba zapísaná.",
    paymentRemoved: "Platba odobratá.",
    attachmentAdded: "Príloha pripojená.",
    attachmentRemoved: "Príloha odobratá.",
    selfAssessedRate: "Samozdanenie",
    readOnlyBadge: "Režim účtovníka (len na čítanie)",
    invalidVariableSymbol: "Variabilný symbol môže obsahovať 1 až 10 číslic.",
    bankMovementChip: "Bankový pohyb",
    paymentsReopenTip:
      "Odobratím platby spárovanej s bankovým pohybom sa pohyb znova otvorí na kontrolu.",
  },
  uk: {
    snapUpload: "Сфотографувати / вивантажити",
    partialList: "Результати містять лише завантажені витрати.",
    filterAll: "Усі ({count})",
    filterIncomplete: "Неповні ({count})",
    filterUnpaid: "Не оплачено",
    filterPaid: "Оплачено",
    colCategory: "Категорія",
    colStatus: "Статус",
    dropTitle: "Перетягніть сюди PDF або фото чека",
    dropSub: "Буде створено неповну витрату з вкладенням, яку можна одразу доповнити.",
    captureSubtitle: "PDF, JPG, PNG, HEIC",
    captureQueue: "Черга вивантаження",
    captureEmpty: "Файли ще не вибрано.",
    backToList: "Назад до витрат",
    supplierIco: "IČO постачальника",
    supplierName: "Назва постачальника",
    supplierDic: "DIČ постачальника",
    aresLookup: "Знайти в ARES",
    aresLoaded: "Постачальника завантажено з ARES.",
    icoInvalid: "Введіть дійсний 8-значний чеський IČO.",
    deductibility: "Податковий кредит з ПДВ",
    dedFull: "Повний (100 %)",
    dedPartial: "Частковий (%)",
    dedNone: "Без кредиту (0 %)",
    dedPercent: "Частка кредиту (%)",
    deductibleVat: "Сума податкового кредиту",
    fxRateLabel: "Курс ЧНБ ({currency} / CZK)",
    fxLoading: "Завантаження курсу ЧНБ…",
    fxFixingNote: "Курс ЧНБ на {date}: {qty} {currency} = {rate} CZK",
    statusComplete: "Повна витрата",
    statusIncomplete: "Зберегти як неповну",
    paymentsTitle: "Оплати витрати",
    paymentsEmpty: "Платежів ще не записано.",
    recordPaymentTitle: "Записати оплату витрати",
    removePaymentTitle: "Видалити платіж?",
    removePaymentReason: "Причина видалення (журнал аудиту)",
    paidOn: "Дата оплати",
    method: "Спосіб оплати",
    amountPaid: "Оплачено",
    noAttachments: "До цієї витрати ще не додано вкладень.",
    zoomLabel: "Масштаб: {pct} %",
    previewFallback: "Попередній перегляд файлу {name}",
    totalRequired: "Для повної витрати введіть загальну суму й дату виставлення.",
    vatMismatch: "Сума розбивки ПДВ відрізняється від загальної суми на {diff}.",
    staleNotice:
      "Цю витрату змінено в іншому місці. Перезавантажте, щоб отримати актуальну версію.",
    savedToast: "Витрату збережено.",
    paymentRecorded: "Платіж записано.",
    paymentRemoved: "Платіж видалено.",
    attachmentAdded: "Вкладення додано.",
    attachmentRemoved: "Вкладення прибрано.",
    selfAssessedRate: "Самонарахування",
    readOnlyBadge: "Режим бухгалтера (лише перегляд)",
    invalidVariableSymbol: "Варіабельний символ має містити від 1 до 10 цифр.",
    bankMovementChip: "Банківська операція",
    paymentsReopenTip:
      "Видалення платежу, пов’язаного з банківською операцією, знову відкриває її для перевірки.",
  },
  vi: {
    snapUpload: "Chụp / Tải lên",
    partialList: "Kết quả chỉ bao gồm các chi phí đã tải.",
    filterAll: "Tất cả ({count})",
    filterIncomplete: "Chưa đầy đủ ({count})",
    filterUnpaid: "Chưa thanh toán",
    filterPaid: "Đã thanh toán",
    colCategory: "Danh mục",
    colStatus: "Trạng thái",
    dropTitle: "Thả tệp PDF hoặc ảnh biên lai vào đây",
    dropSub: "Tạo một chi phí chưa đầy đủ kèm tệp đính kèm để bạn hoàn thiện ngay.",
    captureSubtitle: "PDF, JPG, PNG, HEIC",
    captureQueue: "Hàng đợi tải lên",
    captureEmpty: "Chưa chọn tệp nào.",
    backToList: "Quay lại danh sách chi phí",
    supplierIco: "IČO của nhà cung cấp",
    supplierName: "Tên nhà cung cấp",
    supplierDic: "Mã số thuế của nhà cung cấp",
    aresLookup: "Tra cứu ARES",
    aresLoaded: "Đã tải nhà cung cấp từ ARES.",
    icoInvalid: "Nhập IČO Séc hợp lệ gồm 8 chữ số.",
    deductibility: "Khấu trừ thuế GTGT",
    dedFull: "Toàn bộ (100%)",
    dedPartial: "Một phần (%)",
    dedNone: "Không khấu trừ (0%)",
    dedPercent: "Tỷ lệ khấu trừ (%)",
    deductibleVat: "Thuế GTGT được khấu trừ",
    fxRateLabel: "Tỷ giá CNB ({currency} / CZK)",
    fxLoading: "Đang tải tỷ giá CNB…",
    fxFixingNote: "Tỷ giá CNB ngày {date}: {qty} {currency} = {rate} CZK",
    statusComplete: "Chi phí đầy đủ",
    statusIncomplete: "Lưu dạng chưa đầy đủ",
    paymentsTitle: "Các khoản thanh toán chi phí",
    paymentsEmpty: "Chưa ghi nhận khoản thanh toán nào.",
    recordPaymentTitle: "Ghi nhận thanh toán chi phí",
    removePaymentTitle: "Xóa khoản thanh toán?",
    removePaymentReason: "Lý do xóa (nhật ký kiểm tra)",
    paidOn: "Ngày thanh toán",
    method: "Phương thức thanh toán",
    amountPaid: "Đã thanh toán",
    noAttachments: "Chi phí này chưa có tệp đính kèm nào.",
    zoomLabel: "Thu phóng: {pct}%",
    previewFallback: "Xem trước {name}",
    totalRequired: "Nhập tổng số tiền và ngày phát hành để hoàn thiện chi phí.",
    vatMismatch: "Tổng chi tiết thuế GTGT chênh lệch {diff} so với tổng số tiền.",
    staleNotice: "Chi phí này đã được thay đổi ở nơi khác. Tải lại để xem phiên bản mới nhất.",
    savedToast: "Đã lưu chi phí.",
    paymentRecorded: "Đã ghi nhận thanh toán.",
    paymentRemoved: "Đã xóa khoản thanh toán.",
    attachmentAdded: "Đã thêm tệp đính kèm.",
    attachmentRemoved: "Đã gỡ tệp đính kèm.",
    selfAssessedRate: "Tự kê khai",
    readOnlyBadge: "Chế độ kế toán (chỉ xem)",
    invalidVariableSymbol: "Mã tham chiếu (VS) chỉ được gồm 1 đến 10 chữ số.",
    bankMovementChip: "Giao dịch ngân hàng",
    paymentsReopenTip:
      "Xóa khoản thanh toán gắn với giao dịch ngân hàng sẽ mở lại giao dịch đó để xem xét.",
  },
});

const ExpenseStatusLiteral = Schema.Literals(["complete", "incomplete"]);
const DeductibilityModeLiteral = Schema.Literals(["full", "none", "partial"]);
const ListFilterLiteral = Schema.Literals(["all", "incomplete", "unpaid", "paid"]);
type ListFilterLiteral = typeof ListFilterLiteral.Type;

const CaptureJob = Schema.Struct({
  id: Schema.String,
  fileName: Schema.String,
  fileSize: Schema.Finite,
  status: Schema.Literals(["creating", "uploading", "done", "failed"]),
  expenseId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
});
type CaptureJob = typeof CaptureJob.Type;

const VatRowDraft = Schema.Struct({
  treatment: Schema.String,
  base: Schema.String,
  vat: Schema.String,
  selfAssessed: Schema.NullOr(Schema.Literals(["standard", "reduced"])),
});

const ExpenseEditorDraft = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  revision: Schema.NullOr(Schema.Int),
  status: ExpenseStatusLiteral,
  supplierContactId: Schema.NullOr(Schema.String),
  supplierIco: Schema.String,
  supplierName: Schema.String,
  supplierDic: Schema.String,
  supplierCountry: Schema.String,
  aresBusy: Schema.Boolean,
  aresSeq: Schema.Int,
  aresError: Schema.NullOr(Schema.String),
  supplierDocumentNumber: Schema.String,
  variableSymbol: Schema.String,
  issuedOn: Schema.String,
  taxableSupplyOn: Schema.String,
  dueOn: Schema.String,
  currency: Schema.String,
  total: Schema.String,
  vatLines: Schema.Array(VatRowDraft),
  deductibilityMode: DeductibilityModeLiteral,
  deductibilityPercent: Schema.String,
  fxRate: Schema.String,
  fxQuantity: Schema.Int,
  fxFixingDate: Schema.NullOr(Schema.String),
  fxBusy: Schema.Boolean,
  fxSeq: Schema.Int,
  category: Schema.String,
  tagsText: Schema.String,
  note: Schema.String,
  idempotencyKey: Schema.String,
  saving: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  autosave: AutosaveModel,
});
type ExpenseEditorDraft = typeof ExpenseEditorDraft.Type;

const ExpenseDialog = Schema.Union([
  Schema.TaggedStruct("Closed", {}),
  Schema.TaggedStruct("ConfirmDetach", { attachmentId: Schema.String, busy: Schema.Boolean }),
  Schema.TaggedStruct("ConfirmRemove", { busy: Schema.Boolean }),
  Schema.TaggedStruct("RecordPayment", {
    amount: Schema.String,
    paidOn: Schema.String,
    method: Schema.String,
    note: Schema.String,
    idempotencyKey: Schema.String,
    submitting: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("ConfirmRemovePayment", {
    paymentId: Schema.String,
    reason: Schema.String,
    busy: Schema.Boolean,
  }),
]);
type ExpenseDialog = typeof ExpenseDialog.Type;
type PaymentDialogState = Extract<ExpenseDialog, { readonly _tag: "RecordPayment" }>;
const closedDialog: ExpenseDialog = { _tag: "Closed" };

export const Model = Schema.Struct({
  route: Route,
  search: Schema.String,
  filter: ListFilterLiteral,
  dragActive: Schema.Boolean,
  partialList: Schema.Boolean,
  pending: Schema.Array(PendingRecord),
  list: ExpenseSummaryRecord.pipe(Schema.Array, Remote.remoteSchema),
  captureJobs: Schema.Array(CaptureJob),
  detail: Remote.remoteSchema(ExpenseViewRecord),
  payments: PaymentRecord.pipe(Schema.Array, Remote.remoteSchema),
  editor: Schema.NullOr(ExpenseEditorDraft),
  selectedAttachmentId: Schema.NullOr(Schema.String),
  viewerZoom: Schema.Int,
  uploadingAttachment: Schema.Boolean,
  dialog: ExpenseDialog,
  autosaveFloor: Schema.Int,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  ChangedExpenseRoute: { route: ExpenseTargetRoute },
  LoadedList: {
    seq: Schema.Int,
    partialList: Schema.optionalKey(Schema.Boolean),
    items: Schema.Array(ExpenseSummaryRecord),
  },
  FailedList: { seq: Schema.Int, failure: Failure },
  CacheChanged: {},
  PendingChanged: { pending: Schema.Array(PendingRecord) },
  EditPending: { id: Schema.String },
  ClosePending: {},
  QueuedExpense: { intentId: Schema.String },
  ChangedSearch: { value: Schema.String },
  SelectedFilter: { filter: ListFilterLiteral },
  ClickedRetryList: {},
  DraggedEnter: {},
  DraggedLeave: {},
  SelectedCaptureFiles: { files: Schema.Array(Schema.Unknown) },
  CaptureCreatedExpense: { jobId: Schema.String, expense: ExpenseViewRecord, file: Schema.Unknown },
  CaptureUploadedFile: {
    jobId: Schema.String,
    expenseId: Schema.String,
    attachment: ExpenseAttachmentRecord,
  },
  CaptureFailed: { jobId: Schema.String, failure: Failure },

  LoadedDetail: { seq: Schema.Int, expense: ExpenseViewRecord },
  ReloadedConflictDetail: {
    seq: Schema.Int,
    autosaveSeq: Schema.Int,
    expense: ExpenseViewRecord,
  },
  FailedDetail: { seq: Schema.Int, failure: Failure },
  ClickedRetryDetail: {},
  LoadedPayments: { seq: Schema.Int, payments: Schema.Array(PaymentRecord) },
  FailedPayments: { seq: Schema.Int, failure: Failure },

  ChangedEditorField: {
    field: Schema.Literals([
      "supplierIco",
      "supplierName",
      "supplierDic",
      "supplierCountry",
      "supplierDocumentNumber",
      "variableSymbol",
      "issuedOn",
      "taxableSupplyOn",
      "dueOn",
      "currency",
      "total",
      "deductibilityPercent",
      "category",
      "tagsText",
      "note",
    ]),
    value: Schema.String,
  },
  ChangedExpenseStatus: { status: ExpenseStatusLiteral },
  ChangedDeductibilityMode: { mode: DeductibilityModeLiteral },
  AddedVatRow: {},
  RemovedVatRow: { index: Schema.Int },
  ChangedVatRow: {
    index: Schema.Int,
    field: Schema.Literals(["treatment", "base", "vat", "selfAssessed"]),
    value: Schema.String,
  },
  ClickedAresLookup: {},
  LoadedAresSupplier: {
    country: Schema.optionalKey(Schema.String),
    seq: Schema.Int,
    contactId: Schema.String,
    name: Schema.String,
    ico: Schema.NullOr(Schema.String),
    dic: Schema.NullOr(Schema.String),
  },
  FailedAresSupplier: { seq: Schema.Int, failure: Failure },
  LoadedFxRate: {
    seq: Schema.Int,
    rate: Schema.String,
    quantity: Schema.Int,
    fixingDate: Schema.String,
  },
  FailedFxRate: { seq: Schema.Int },
  SubmittedEditor: {},
  SavedExpense: { expense: ExpenseViewRecord },
  FailedSave: { failure: Failure },
  AutosaveDue: { seq: Schema.Int },
  BlurredEditor: {},
  Replayed: { replay: Schema.NullOr(Replay) },
  AutosaveConfirmed: { editorKey: Schema.String, seq: Schema.Int, expense: ExpenseViewRecord },
  AutosaveSettled: {
    seq: Schema.Int,
    editorKey: Schema.String,
    outcome: AutosaveOutcome,
    recordId: Schema.optionalKey(Schema.String),
  },
  ClickedRetryAutosave: {},
  ClickedReloadAutosave: {},

  SelectedAttachment: { id: Schema.String },
  ChangedZoom: { delta: Schema.Int },
  SelectedDetailFiles: { files: Schema.Array(Schema.Unknown) },
  UploadedAttachment: { id: Schema.String, expense: ExpenseViewRecord },
  FailedUploadAttachment: { failure: Failure },
  ClickedDownloadAttachment: { attachment: ExpenseAttachmentRecord },
  CompletedDownload: {},
  FailedDownload: { failure: Failure },
  RequestedDetach: { id: Schema.String },
  CancelledDetach: {},
  ConfirmedDetach: {},
  DetachedAttachment: { id: Schema.String, expense: ExpenseViewRecord },
  FailedDetach: { failure: Failure },

  RequestedRemove: {},
  CancelledRemove: {},
  ConfirmedRemove: {},
  RemovedExpense: {},
  FailedRemove: { failure: Failure },

  OpenedPaymentDialog: { presetFull: Schema.Boolean },
  ClosedPaymentDialog: {},
  ChangedPaymentField: {
    field: Schema.Literals(["amount", "paidOn", "method", "note"]),
    value: Schema.String,
  },
  SubmittedPayment: {},
  RecordedPayment: { payment: PaymentRecord },
  FailedRecordPayment: { failure: Failure },
  RequestedRemovePayment: { id: Schema.String },
  ChangedRemovePaymentReason: { value: Schema.String },
  CancelledRemovePayment: {},
  ConfirmedRemovePayment: {},
  RemovedPayment: { id: Schema.String },
  FailedRemovePayment: { failure: Failure },
});
export type Message = typeof Message.Type;

// --- Commands ------------------------------------------------------------------------------------

const loadListCommand = (
  workspaceId: string,
  seq: number,
  incompleteOnly: boolean,
  policy?: "cacheFirst" | "networkFirst",
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ExpensesList",
    cachedList(
      {
        localAll: true,
        collection: "expenses",
        workspaceId: WorkspaceId.make(workspaceId),
        policy: policy ?? "cacheFirst",
        query: incompleteOnly ? { incomplete: true } : {},
      },
      (pageRes, meta): Message =>
        Message.LoadedList({
          seq,
          partialList: meta.stale === true || pageRes.nextCursor !== null,
          items: Arr.map(pageRes.items, normalizeExpenseSummary),
        }),
      (failure): Message => Message.FailedList({ seq, failure }),
    ),
  );

const loadDetailCommand = (
  workspaceId: string,
  expenseId: string,
  seq: number,
  policy?: "cacheFirst" | "networkFirst" | "serverOnly",
  conflictReloadAutosaveSeq?: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ExpensesGet",
    cachedGet(
      {
        collection: "expenses",
        workspaceId: WorkspaceId.make(workspaceId),
        id: expenseId,
        policy: policy ?? "cacheFirst",
      },
      (raw): Message => {
        const expense = normalizeExpenseView(raw);
        return policy !== "serverOnly" || conflictReloadAutosaveSeq === undefined
          ? Message.LoadedDetail({ seq, expense })
          : Message.ReloadedConflictDetail({
              seq,
              autosaveSeq: conflictReloadAutosaveSeq,
              expense,
            });
      },
      (failure): Message => Message.FailedDetail({ seq, failure }),
    ),
  );

const loadPaymentsCommand = (
  workspaceId: string,
  expenseId: string,
  seq: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ExpensePaymentsList",
    request(
      (client) =>
        client.payments.listForExpense({
          params: {
            workspaceId: WorkspaceId.make(workspaceId),
            expenseId: ExpenseId.make(expenseId),
          },
        }),
      (items): Message =>
        Message.LoadedPayments({ seq, payments: Arr.map(items, normalizePayment) }),
      (failure): Message => Message.FailedPayments({ seq, failure }),
    ),
  );

const fetchFxCommand = (
  workspaceId: string,
  currency: string,
  on: string,
  seq: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ExpensesFetchFx",
    request(
      (client) =>
        client.reports.fxRate({
          params: {
            workspaceId: WorkspaceId.make(workspaceId),
            currency: CurrencyCode.make(currency),
          },
          query: { on: IsoDate.make(on || todayIso()) },
        }),
      (fx): Message =>
        Message.LoadedFxRate({
          seq,
          rate: fx.rate.pipe(BigDecimal.normalize, BigDecimal.format),
          quantity: fx.quantity,
          fixingDate: fx.fixingDate,
        }),
      (): Message => Message.FailedFxRate({ seq }),
    ),
  );

const lookupSupplierAresCommand = (
  workspaceId: string,
  ico: string,
  seq: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ExpensesSupplierAres",
    request(
      (client) =>
        client.contacts.fromIco({
          params: { workspaceId: WorkspaceId.make(workspaceId) },
          payload: { ico, role: "supplier" },
        }),
      (raw): Message => {
        const c = normalizeContact(raw);
        return Message.LoadedAresSupplier({
          seq,
          contactId: c.id,
          name: c.name,
          ico: c.ico,
          dic: c.dic,
          country: c.address.country,
        });
      },
      (failure): Message => Message.FailedAresSupplier({ seq, failure }),
    ),
  );

const createCaptureExpenseCommand = (
  workspaceId: string,
  jobId: string,
  file: File,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ExpensesQuickCaptureCreate",
    LocalStore.pipe(
      Effect.flatMap((store) =>
        store.recordForCapture({
          params: { workspaceId: WorkspaceId.make(workspaceId) },
          headers: { "idempotency-key": newIdempotencyKey("cap") },
          payload: ExpenseInput.make({
            status: "incomplete",
            note: file.name,
          }),
        }),
      ),
      settle(
        (raw): Message =>
          Message.CaptureCreatedExpense({
            jobId,
            expense: normalizeExpenseView(raw),
            file,
          }),
        (failure): Message => Message.CaptureFailed({ jobId, failure }),
      ),
    ),
  );

const decodeOptionalIsoDate = (raw: string): IsoDate | null => {
  const trimmed = trimToNull(raw);
  return trimmed === null ? null : Option.getOrNull(Schema.decodeOption(IsoDate)(trimmed));
};

const expenseSupplierPayload = (ed: ExpenseEditorDraft) => {
  if (ed.supplierContactId !== null) return { contact: ContactId.make(ed.supplierContactId) };
  const name = trimToNull(ed.supplierName);
  if (name === null) return null;
  const rawCountry = trimToNull(Str.toUpperCase(ed.supplierCountry));
  const country =
    rawCountry !== null && Schema.is(ExpenseSupplierCountry)(rawCountry) ? rawCountry : null;
  return {
    manual: {
      name,
      ico: normalizeOptionalText(Format.normalizeIco)(ed.supplierIco),
      dic: normalizeOptionalText(Format.normalizeVatId)(ed.supplierDic),
      country,
    },
  };
};

const expenseVatPayload = (ed: ExpenseEditorDraft) =>
  ed.vatLines.length === 0
    ? null
    : Arr.map(ed.vatLines, (row) => {
        const amounts = {
          treatment: Schema.is(VatTreatment)(row.treatment) ? row.treatment : ("standard" as const),
          base: BigDecimal.fromStringUnsafe(formatDecimalFixed(parseUserDecimal(row.base) ?? 0, 2)),
          vat: BigDecimal.fromStringUnsafe(formatDecimalFixed(parseUserDecimal(row.vat) ?? 0, 2)),
        };
        return row.selfAssessed === null ? amounts : { ...amounts, selfAssessed: row.selfAssessed };
      });

const expenseDeductibilityPayload = (ed: ExpenseEditorDraft) => {
  if (ed.deductibilityMode === "partial") {
    return { partial: partialDeductibilityPercent(ed.deductibilityPercent) };
  }
  return ed.deductibilityMode;
};

const buildExpensePayload = (ed: ExpenseEditorDraft): ExpenseInput => {
  const totalNum = parseUserDecimal(ed.total);
  const tags = Arr.filter(
    Arr.map(Str.split(ed.tagsText, ","), (t) => Str.trim(t)),
    (t) => t !== "",
  );

  return {
    status: ed.status,
    supplier: expenseSupplierPayload(ed),
    supplierDocumentNumber: trimToNull(ed.supplierDocumentNumber),
    variableSymbol: trimToNull(ed.variableSymbol),
    issuedOn: decodeOptionalIsoDate(ed.issuedOn),
    taxableSupplyOn: decodeOptionalIsoDate(ed.taxableSupplyOn),
    dueOn: decodeOptionalIsoDate(ed.dueOn),
    currency:
      ed.currency === null
        ? null
        : Option.getOrNull(Schema.decodeOption(CurrencyCode)(ed.currency)),
    total: totalNum === null ? null : BigDecimal.fromStringUnsafe(formatDecimalFixed(totalNum, 2)),
    vat: expenseVatPayload(ed),
    deductibility: expenseDeductibilityPayload(ed),
    category: trimToNull(ed.category),
    tags,
    note: trimToNull(ed.note),
  };
};

const writeExpense = (ws: string, ed: ExpenseEditorDraft, seq?: number) => {
  const payload = buildExpensePayload(ed);
  const workspaceId = WorkspaceId.make(ws);
  const handlers = {
    confirmed: (raw) =>
      seq === undefined
        ? Message.SavedExpense({ expense: normalizeExpenseView(raw) })
        : Message.AutosaveConfirmed({
            editorKey: ed.idempotencyKey,
            seq,
            expense: normalizeExpenseView(raw),
          }),
    queued: ({ intentId, recordId }) => {
      if (seq === undefined) return Message.QueuedExpense({ intentId });
      if (recordId !== undefined && recordId !== null) {
        return Message.AutosaveSettled({
          editorKey: ed.idempotencyKey,
          seq,
          outcome: { _tag: "Queued", intentId },
          recordId,
        });
      }
      return Message.AutosaveSettled({
        editorKey: ed.idempotencyKey,
        seq,
        outcome: { _tag: "Queued", intentId },
      });
    },
    failed: (failure) =>
      seq === undefined
        ? Message.FailedSave({ failure })
        : Message.AutosaveSettled({
            editorKey: ed.idempotencyKey,
            seq,
            outcome: autosaveFailure(failure),
          }),
  } satisfies WriteHandlers<"expenses.record", Message>;
  return apiCommand(
    Message,
    seq === undefined ? "ExpensesSave" : "ExpensesAutosave",
    ed.id === null
      ? queuedWrite<"expenses.record", Message>(
          "expenses.record",
          { workspaceId, payload: ExpenseInput.make(payload), requestKey: ed.idempotencyKey },
          handlers,
        )
      : recordRef({ workspaceId, group: "expenses", editor: ed, id: ed.id }).pipe(
          Effect.flatMap((target) =>
            queuedWrite<"expenses.edit", Message>(
              "expenses.edit",
              {
                workspaceId,
                payload: ExpensePatch.make(payload),
                expenseId: target.id,
                expectedRevision: target.revision,
              },
              handlers,
            ),
          ),
        ),
  );
};

const removeExpenseCommand = (
  workspaceId: string,
  expenseId: string,
  revision: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ExpensesRemove",
    request(
      (client) =>
        client.expenses.remove({
          params: {
            workspaceId: WorkspaceId.make(workspaceId),
            expenseId: ExpenseId.make(expenseId),
          },
          headers: { "if-match": `"${revision}"` },
        }),
      (): Message => Message.RemovedExpense(),
      (failure): Message => Message.FailedRemove({ failure }),
    ),
  );

// A duplicate upload or repeated detach can succeed without advancing the revision.
// Read the committed attachment list and its exact revision together before resuming edits.
const readAfterAttachmentChange = (
  workspaceId: string,
  expenseId: string,
  onSuccess: (expense: ExpenseViewRecord) => Message,
  onFailure: (failure: Failure) => Message,
) =>
  cachedGet(
    {
      collection: "expenses",
      workspaceId: WorkspaceId.make(workspaceId),
      id: expenseId,
      policy: "serverOnly",
    },
    (raw) => onSuccess(normalizeExpenseView(raw)),
    onFailure,
  );

const detachAttachmentCommand = (
  workspaceId: string,
  expenseId: string,
  attachmentId: string,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ExpensesDetach",
    request(
      (client) =>
        client.expenses.detach({
          params: {
            workspaceId: WorkspaceId.make(workspaceId),
            expenseId: ExpenseId.make(expenseId),
            attachmentId: AttachmentId.make(attachmentId),
          },
        }),
      () =>
        readAfterAttachmentChange(
          workspaceId,
          expenseId,
          (expense) => Message.DetachedAttachment({ id: attachmentId, expense }),
          (failure) => Message.FailedDetach({ failure }),
        ),
      (failure) => Effect.succeed<Message>(Message.FailedDetach({ failure })),
    ).pipe(Effect.flatten),
  );

const buildExpensePaymentPayload = (
  expenseId: string,
  currency: string,
  dlg: PaymentDialogState,
) => {
  const parsed = parseUserDecimal(dlg.amount);
  const amount: Money | undefined =
    parsed !== null && parsed > 0
      ? {
          amount: BigDecimal.fromStringUnsafe(formatDecimalFixed(parsed, 2)),
          currency: CurrencyCode.make(currency),
        }
      : undefined;
  const paidOn = Str.trim(dlg.paidOn);
  const note = Str.trim(dlg.note);
  const paymentAmount = amount === undefined ? undefined : { amount };
  const paymentDate = paidOn === "" ? undefined : { paidOn: IsoDate.make(paidOn) };
  const paymentNote = note === "" ? undefined : { note };
  return {
    target: { expense: ExpenseId.make(expenseId) },
    method: Schema.is(PaymentMethod)(dlg.method) ? dlg.method : ("bank_transfer" as const),
    ...paymentAmount,
    ...paymentDate,
    ...paymentNote,
  };
};

const recordPaymentCommand = (
  workspaceId: string,
  expenseId: string,
  currency: string,
  dlg: PaymentDialogState,
): PageCommand<Message> => {
  const payload = buildExpensePaymentPayload(expenseId, currency, dlg);
  return apiCommand(
    Message,
    "ExpenseRecordPayment",
    request(
      (client) =>
        client.payments.record({
          params: { workspaceId: WorkspaceId.make(workspaceId) },
          headers: { "idempotency-key": dlg.idempotencyKey },
          payload,
        }),
      (res): Message => Message.RecordedPayment({ payment: normalizePayment(res.payment) }),
      (failure): Message => Message.FailedRecordPayment({ failure }),
    ),
  );
};

const removePaymentCommand = (
  workspaceId: string,
  expenseId: string,
  paymentId: string,
  reason: string,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "ExpenseRemovePayment",
    request(
      (client) =>
        client.payments.remove({
          parent: { expenseId: ExpenseId.make(expenseId) },
          params: {
            workspaceId: WorkspaceId.make(workspaceId),
            paymentId: PaymentId.make(paymentId),
          },
          payload: { reason },
        }),
      (): Message => Message.RemovedPayment({ id: paymentId }),
      (failure): Message => Message.FailedRemovePayment({ failure }),
    ),
  );

// --- Editor builders -----------------------------------------------------------------------------

const supplierCountryError = (ed: ExpenseEditorDraft) => {
  const country = Str.toUpperCase(Str.trim(ed.supplierCountry));
  if (ed.supplierContactId !== null || country === "") return null;
  if (!Schema.is(ExpenseSupplierCountry)(country)) return "country";
  return Str.trim(ed.supplierName) === "" ? "name" : null;
};

const expenseValidForAutosave = (ed: ExpenseEditorDraft): boolean => {
  if (ed.status === "complete") {
    if (parseUserDecimal(ed.total) === null || Str.trim(ed.issuedOn) === "") return false;
    const preview = computeExpensePreview(ed);
    if (preview.difference !== null && Math.abs(preview.difference) > 0.001) return false;
    return true;
  }
  return (
    ed.id !== null ||
    Str.trim(ed.supplierName) !== "" ||
    Str.trim(ed.supplierIco) !== "" ||
    Str.trim(ed.total) !== "" ||
    Str.trim(ed.note) !== ""
  );
};

const VARIABLE_SYMBOL_PATTERN = /^\d{1,10}$/;

const isVariableSymbolValid = (value: string): boolean => {
  const trimmed = Str.trim(value);
  return trimmed === "" || VARIABLE_SYMBOL_PATTERN.test(trimmed);
};

const expenseGate = (ed: ExpenseEditorDraft, pending: Model["pending"]) => ({
  valid:
    supplierCountryError(ed) === null &&
    isVariableSymbolValid(ed.variableSymbol) &&
    expenseValidForAutosave(ed),
  pending: pendingRows({ pending, id: ed.id }),
});

const expenseAutosaveRun = (wsId: string, ed: ExpenseEditorDraft) => ({
  timer: "ExpensesAutosaveDebounce",
  due: (seq: number): Message => Message.AutosaveDue({ seq }),
  write: (seq: number): PageCommand<Message> => writeExpense(wsId, ed, seq),
});

const scheduleExpenseEdit = (
  result: PageReturn<Model, Message>,
  wsId: string | undefined,
  input: AutosaveInput,
): PageReturn<Model, Message> => {
  const ed = result.model.editor;
  if (ed === null || wsId === undefined) return result;
  const step = Autosave.edit(ed.autosave, input);
  const updated: ExpenseEditorDraft = { ...ed, autosave: step.state };
  return {
    ...result,
    model: { ...result.model, editor: updated },
    commands: [
      ...(result.commands ?? []),
      ...autosaveCommands(step.directive, expenseAutosaveRun(wsId, updated)),
    ],
  };
};

const emptyEditor = (autosaveFloor = 0): ExpenseEditorDraft => {
  const today = todayIso();
  return {
    id: null,
    revision: null,
    status: "complete",
    supplierContactId: null,
    supplierIco: "",
    supplierName: "",
    supplierDic: "",
    supplierCountry: "",
    aresBusy: false,
    aresSeq: 0,
    aresError: null,
    supplierDocumentNumber: "",
    variableSymbol: "",
    issuedOn: today,
    taxableSupplyOn: today,
    dueOn: "",
    currency: "CZK",
    total: "",
    vatLines: [{ treatment: "standard", base: "", vat: "", selfAssessed: null }],
    deductibilityMode: "full",
    deductibilityPercent: "100",
    fxRate: "",
    fxQuantity: 1,
    fxFixingDate: null,
    fxBusy: false,
    fxSeq: 0,
    category: "",
    tagsText: "",
    note: "",
    idempotencyKey: newIdempotencyKey("exp"),
    saving: false,
    error: null,
    autosave: { ...Autosave.init(), seq: autosaveFloor },
  };
};

const expenseSupplierDraft = (supplier: ExpenseViewRecord["supplier"]) => ({
  supplierContactId: supplier?.contactId ?? null,
  supplierIco: textOrEmpty(supplier?.ico),
  supplierName: textOrEmpty(supplier?.name),
  supplierDic: textOrEmpty(supplier?.dic),
  supplierCountry: textOrEmpty(supplier?.country),
});

const expenseFxDraft = (fx: ExpenseViewRecord["fx"]) => ({
  fxRate: textOrEmpty(fx?.rate),
  fxQuantity: fx?.quantity ?? 1,
  fxFixingDate: fx?.fixingDate ?? null,
});

const deductibilityPercentOf = (deduction: ExpenseViewRecord["deductibility"]): string => {
  if (deduction === "full") return "100";
  if (deduction === "none") return "0";
  return String(deduction.partial);
};

const deductibilityModePercent = (mode: ExpenseEditorDraft["deductibilityMode"]): string => {
  if (mode === "full") return "100";
  if (mode === "none") return "0";
  return "50";
};

const editorFromExpense = (e: ExpenseViewRecord, autosaveFloor = 0): ExpenseEditorDraft => {
  const deduction = e.deductibility;
  const dedMode = deduction === "full" || deduction === "none" ? deduction : "partial";
  const dedPct = deductibilityPercentOf(deduction);
  return {
    id: e.id,
    revision: e.revision,
    status: e.status,
    ...expenseSupplierDraft(e.supplier),
    aresBusy: false,
    aresSeq: 0,
    aresError: null,
    supplierDocumentNumber: textOrEmpty(e.supplierDocumentNumber),
    variableSymbol: textOrEmpty(e.variableSymbol),
    issuedOn: e.issuedOn ?? todayIso(),
    taxableSupplyOn: e.taxableSupplyOn ?? e.issuedOn ?? todayIso(),
    dueOn: textOrEmpty(e.dueOn),
    currency: e.currency ?? "CZK",
    total: textOrEmpty(e.total),
    vatLines:
      e.vat !== null && e.vat.length > 0
        ? Arr.map(e.vat, (v) => ({
            treatment: v.treatment,
            base: v.base,
            vat: v.vat,
            selfAssessed: v.selfAssessed,
          }))
        : [],
    deductibilityMode: dedMode,
    deductibilityPercent: dedPct,
    ...expenseFxDraft(e.fx),
    fxBusy: false,
    fxSeq: 0,
    category: textOrEmpty(e.category),
    tagsText: Arr.join(e.tags, ", "),
    note: textOrEmpty(e.note),
    idempotencyKey: newIdempotencyKey("exp"),
    saving: false,
    error: null,
    autosave: { ...Autosave.init(), seq: autosaveFloor },
  };
};

const optionalText = Schema.NullOr(Schema.String);
const PendingExpenseFields = Schema.Struct({
  status: ExpenseStatusLiteral,
  supplier: Schema.NullOr(
    Schema.Union([
      Schema.Struct({ contact: Schema.String }),
      Schema.Struct({
        manual: Schema.Struct({
          name: Schema.String,
          ico: optionalText,
          dic: optionalText,
          country: optionalText,
        }),
      }),
    ]),
  ),
  supplierDocumentNumber: optionalText,
  variableSymbol: Schema.optionalKey(optionalText),
  issuedOn: optionalText,
  taxableSupplyOn: optionalText,
  dueOn: optionalText,
  total: optionalText,
  currency: Schema.String,
  vat: Schema.Struct({
    ...VatRowDraft.fields,
    selfAssessed: Schema.optionalKey(VatRowDraft.fields.selfAssessed),
  }).pipe(Schema.Array, Schema.NullOr),
  deductibility: ExpenseViewRecord.fields.deductibility,
  category: optionalText,
  tags: Schema.Array(Schema.String),
  note: optionalText,
});

const pendingExpenseEditor = (row: PendingRecord, floor: number): ExpenseEditorDraft | null => {
  const p = row.payload;
  if (!Schema.is(PendingExpenseFields)(p)) return null;
  const supplier = p.supplier;
  const manual = supplier !== null && "manual" in supplier ? supplier.manual : null;
  const deduction = p.deductibility;
  return {
    ...emptyEditor(floor),
    autosave: { ...Autosave.init(), seq: floor, sessionIntents: row.intentIds },
    id: row.id,
    revision: row.revision,
    status: p.status,
    supplierContactId: supplier !== null && "contact" in supplier ? supplier.contact : null,
    supplierName: textOrEmpty(manual?.name),
    supplierIco: textOrEmpty(manual?.ico),
    supplierDic: textOrEmpty(manual?.dic),
    supplierCountry: textOrEmpty(manual?.country),
    supplierDocumentNumber: textOrEmpty(p.supplierDocumentNumber),
    variableSymbol: textOrEmpty(p.variableSymbol),
    issuedOn: textOrEmpty(p.issuedOn),
    taxableSupplyOn: textOrEmpty(p.taxableSupplyOn),
    dueOn: textOrEmpty(p.dueOn),
    currency: p.currency,
    total: textOrEmpty(p.total),
    vatLines: Arr.map(p.vat ?? [], (line) => ({
      ...line,
      selfAssessed: line.selfAssessed ?? null,
    })),
    deductibilityMode: deduction === "full" || deduction === "none" ? deduction : "partial",
    deductibilityPercent: deductibilityPercentOf(deduction),
    category: textOrEmpty(p.category),
    tagsText: Arr.join(p.tags, ", "),
    note: textOrEmpty(p.note),
  };
};

const hasUnsavedExpenseEdits = (editor: ExpenseEditorDraft): boolean => {
  if (
    editor.saving ||
    editor.aresBusy ||
    editor.fxBusy ||
    editor.error !== null ||
    editor.aresError !== null
  ) {
    return true;
  }
  switch (editor.autosave.status._tag) {
    case "Clean":
    case "Saved":
      return false;
    default:
      return true;
  }
};

const shouldPreserveExpenseEditor = (
  editor: ExpenseEditorDraft | null,
  expense: ExpenseViewRecord,
): boolean =>
  editor !== null &&
  editor.id === expense.id &&
  (editor.revision === expense.revision || hasUnsavedExpenseEdits(editor));

// --- Init & Update -------------------------------------------------------------------------------

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const wsId = ctx.workspace?.id;
  const base: Omit<
    Model,
    "route" | "list" | "detail" | "payments" | "editor" | "filter" | "search"
  > = {
    partialList: false,
    dragActive: false,
    pending: [],
    captureJobs: [],
    selectedAttachmentId: null,
    viewerZoom: 100,
    uploadingAttachment: false,
    dialog: closedDialog,
    autosaveFloor: 0,
  };

  if (route._tag === "Expenses") {
    const search = route.query.text ?? "";
    const filter: ListFilterLiteral = route.query.incomplete === true ? "incomplete" : "all";
    const list = Remote.load<ReadonlyArray<ExpenseSummaryRecord>>(Remote.idle);
    return {
      model: {
        ...base,
        route,
        search,
        filter,
        list,
        detail: Remote.idle,
        payments: Remote.idle,
        editor: null,
      },
      commands:
        wsId === undefined
          ? []
          : [loadListCommand(wsId, Remote.seqOf(list), filter === "incomplete")],
    };
  }

  if (route._tag === "ExpenseCapture") {
    return {
      model: {
        ...base,
        route,
        search: "",
        filter: "all",
        list: Remote.idle,
        detail: Remote.idle,
        payments: Remote.idle,
        editor: null,
      },
    };
  }

  if (route._tag === "ExpenseNew") {
    return {
      model: {
        ...base,
        route,
        search: "",
        filter: "all",
        list: Remote.idle,
        detail: Remote.idle,
        payments: Remote.idle,
        editor: emptyEditor(),
      },
    };
  }

  const detail = Remote.load<ExpenseViewRecord>(Remote.idle);
  const payments = Remote.load<ReadonlyArray<PaymentRecord>>(Remote.idle);
  return {
    model: {
      ...base,
      route,
      search: "",
      filter: "all",
      list: Remote.idle,
      detail,
      payments,
      editor: null,
      selectedAttachmentId: route.attachment ?? null,
    },
    commands:
      wsId === undefined
        ? []
        : [
            loadDetailCommand(wsId, route.id, Remote.seqOf(detail)),
            loadPaymentsCommand(wsId, route.id, Remote.seqOf(payments)),
          ],
  };
});

type UpdateHandlers = MessageHandlers<Message, PageReturn<Model, Message>>;

const refreshPendingExpenses = (
  model: Model,
  pending: Model["pending"],
  wsId: string | undefined,
): PageReturn<Model, Message> => {
  const next = { ...model, pending };
  const ed = model.editor;
  if (ed === null || ed.id === null || wsId === undefined) return { model: next };
  const step = Autosave.pendingChanged(ed.autosave, expenseGate(ed, pending));
  return {
    model: { ...next, editor: { ...ed, autosave: step.state } },
    commands: [
      ...autosaveCommands(step.directive, expenseAutosaveRun(wsId, ed)),
      ...replayCommands({
        message: Message,
        reply: Message.Replayed,
        wsId,
        group: "expenses",
        editor: ed,
        pending,
      }),
    ],
  };
};

const expenseListHandlers = (model: Model, wsId: string | undefined) =>
  ({
    EditPending: ({ id }) => {
      const row = Option.getOrUndefined(Arr.findFirst(model.pending, (r) => r.id === id));
      if (row === undefined) return { model };
      const autosaveFloor = Math.max(model.autosaveFloor, model.editor?.autosave.seq ?? 0) + 1;
      return {
        model: { ...model, autosaveFloor, editor: pendingExpenseEditor(row, autosaveFloor) },
      };
    },
    ClosePending: () => ({
      model: {
        ...model,
        editor: null,
        autosaveFloor: Math.max(model.autosaveFloor, model.editor?.autosave.seq ?? 0),
      },
    }),
    PendingChanged: ({ pending }) => refreshPendingExpenses(model, pending, wsId),
    LoadedList: ({ seq, items, partialList }) => ({
      model: {
        ...model,
        partialList: seq === Remote.seqOf(model.list) ? partialList === true : model.partialList,
        list: Remote.succeed(model.list, seq, items),
      },
    }),

    FailedList: ({ seq, failure }) => ({
      model: { ...model, list: Remote.fail(model.list, seq, failure) },
    }),

    ChangedSearch: ({ value }) => ({
      model: { ...model, search: value },
    }),

    SelectedFilter: ({ filter }) => {
      const nextList = Remote.load(model.list);
      return {
        model: { ...model, filter, list: nextList },
        commands:
          wsId === undefined
            ? []
            : [loadListCommand(wsId, Remote.seqOf(nextList), filter === "incomplete")],
      };
    },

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
                  model.filter === "incomplete",
                  "networkFirst",
                ),
              ],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const expenseCaptureHandlers = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  route: Route,
  wsId: string | undefined,
) =>
  ({
    DraggedEnter: () => ({ model: { ...model, dragActive: true } }),
    DraggedLeave: () => ({ model: { ...model, dragActive: false } }),

    SelectedCaptureFiles: ({ files }) => {
      if (wsId === undefined || files.length === 0) {
        return { model: { ...model, dragActive: false } };
      }
      const realFiles = Arr.filter(
        files,
        (f): f is File => globalThis.File !== undefined && f instanceof File,
      );
      if (realFiles.length === 0) return { model: { ...model, dragActive: false } };
      const newJobs: Array<CaptureJob> = Arr.map(realFiles, (f, idx) => ({
        id: newIdempotencyKey(`job${idx}`),
        fileName: f.name,
        fileSize: f.size,
        status: "creating",
        expenseId: null,
        error: null,
      }));
      const cmds = Arr.map(Arr.zip(realFiles, newJobs), ([file, job]) =>
        createCaptureExpenseCommand(wsId, job.id, file),
      );
      return {
        model: {
          ...model,
          dragActive: false,
          captureJobs: [...newJobs, ...model.captureJobs],
        },
        commands: cmds,
      };
    },

    CaptureCreatedExpense: ({ jobId, expense, file }) => {
      const jobs = Arr.map(model.captureJobs, (j) =>
        j.id === jobId ? { ...j, status: "uploading" as const, expenseId: expense.id } : j,
      );
      if (wsId === undefined || !(globalThis.File !== undefined && file instanceof File)) {
        return { model: { ...model, captureJobs: jobs } };
      }
      return {
        model: { ...model, captureJobs: jobs },
        commands: [
          apiCommand(
            Message,
            "ExpensesCaptureUpload",
            uploadAttachment({
              workspaceId: wsId,
              expenseId: expense.id,
              file,
              onSuccess: (attachment) =>
                Message.CaptureUploadedFile({ jobId, expenseId: expense.id, attachment }),
              onFailure: (failure) => Message.CaptureFailed({ jobId, failure }),
            }),
          ),
        ],
      };
    },

    CaptureUploadedFile: ({ jobId, expenseId }) => {
      const jobs = Arr.map(model.captureJobs, (j) =>
        j.id === jobId ? { ...j, status: "done" as const, expenseId } : j,
      );
      return {
        model: { ...model, captureJobs: jobs },
        outMessage:
          route._tag === "Expenses"
            ? Intent_.navigate(
                href({
                  _tag: "Expense",
                  ws: route.ws,
                  id: ExpenseId.make(expenseId),
                  mode: "edit",
                }),
                false,
              )
            : Intent_.toast(tLocal(ctx.locale, "attachmentAdded"), "info"),
      };
    },

    CaptureFailed: ({ jobId, failure }) => ({
      model: {
        ...model,
        captureJobs: Arr.map(model.captureJobs, (j) =>
          j.id === jobId ? { ...j, status: "failed" as const, error: textOf(tr, failure.text) } : j,
        ),
      },
      outMessage: Intent_.toast(textOf(tr, failure.text), "error"),
    }),
  }) satisfies Partial<UpdateHandlers>;

const latestExpense = (model: Model, expense: ExpenseViewRecord) => {
  const current = Remote.dataOf(model.detail);
  return current?.id === expense.id && current.revision > expense.revision ? current : expense;
};

const editorForDetail = (model: Model, confirmed: ExpenseViewRecord, floor: number) => {
  const pending = Option.getOrUndefined(Arr.findFirst(model.pending, (r) => r.id === confirmed.id));
  return (
    (pending === undefined ? null : pendingExpenseEditor(pending, floor)) ??
    editorFromExpense(confirmed, floor)
  );
};

const applyExpenseDetail = (
  model: Model,
  ctx: PageContext,
  confirmed: ExpenseViewRecord,
  detail: Model["detail"],
): Model => {
  const preserve = shouldPreserveExpenseEditor(model.editor, confirmed);
  const floor = preserve
    ? model.autosaveFloor
    : Math.max(model.autosaveFloor, model.editor?.autosave.seq ?? 0) + 1;
  const editing = model.route._tag === "Expense" && model.route.mode === "edit" && canWrite(ctx);
  return {
    ...model,
    autosaveFloor: floor,
    detail,
    editor: editing && !preserve ? editorForDetail(model, confirmed, floor) : model.editor,
    selectedAttachmentId: model.selectedAttachmentId ?? confirmed.attachments[0]?.id ?? null,
  };
};

const applyAttachmentChange = (model: Model, ctx: PageContext, expense: ExpenseViewRecord) => {
  if (model.route._tag !== "Expense" || model.route.id !== expense.id) return null;
  const confirmed = latestExpense(model, expense);
  const next = applyExpenseDetail(model, ctx, confirmed, {
    _tag: "Loaded",
    seq: Remote.seqOf(model.detail) + 1,
    data: confirmed,
  });
  return { next, confirmed };
};

const expenseDetailHandlers = (
  model: Model,
  ctx: PageContext,
  route: Route,
  wsId: string | undefined,
) =>
  ({
    LoadedDetail: ({ seq, expense }) => {
      if (route._tag !== "Expense" || route.id !== expense.id) return { model };
      const confirmed = latestExpense(model, expense);
      const detail = Remote.succeed(model.detail, seq, confirmed);
      return detail === model.detail
        ? { model }
        : { model: applyExpenseDetail(model, ctx, confirmed, detail) };
    },

    ReloadedConflictDetail: ({ seq, autosaveSeq, expense }) => {
      const nextDetail = Remote.succeed(model.detail, seq, expense);
      if (nextDetail === model.detail) return { model };
      const editor = model.editor;
      const canReloadEditor =
        route._tag === "Expense" &&
        route.id === expense.id &&
        route.mode === "edit" &&
        editor !== null &&
        editor.id === expense.id &&
        editor.autosave.status._tag === "Stale" &&
        editor.autosave.seq === autosaveSeq;
      if (!canReloadEditor || editor === null) {
        return { model: { ...model, detail: nextDetail } };
      }
      const autosave = Autosave.reloaded(editor.autosave);
      const nextEditor: ExpenseEditorDraft = {
        ...editorFromExpense(expense, autosave.seq),
        autosave,
      };
      return {
        model: {
          ...model,
          detail: nextDetail,
          editor: nextEditor,
          autosaveFloor: Math.max(model.autosaveFloor, seq, autosave.seq) + 1,
        },
      };
    },

    FailedDetail: ({ seq, failure }) => ({
      model: { ...model, detail: Remote.fail(model.detail, seq, failure) },
    }),

    ClickedRetryDetail: () => {
      if (route._tag !== "Expense" || wsId === undefined) return { model };
      const nextDetail = Remote.load(model.detail);
      return {
        model: { ...model, detail: nextDetail },
        commands: [loadDetailCommand(wsId, route.id, Remote.seqOf(nextDetail), "networkFirst")],
      };
    },

    LoadedPayments: ({ seq, payments }) => ({
      model: { ...model, payments: Remote.succeed(model.payments, seq, payments) },
    }),

    FailedPayments: ({ seq, failure }) => ({
      model: { ...model, payments: Remote.fail(model.payments, seq, failure) },
    }),
  }) satisfies Partial<UpdateHandlers>;

const computeAutoVat = (rate: number, baseNum: number | null, fallback: string): string => {
  if (rate === 0) return "0.00";
  if (baseNum !== null) return formatDecimalFixed((baseNum * rate) / 100, 2);
  return fallback;
};

const changeExpenseVatRow = (
  row: typeof VatRowDraft.Type,
  field: Extract<Message, { _tag: "ChangedVatRow" }>["field"],
  value: string,
): typeof VatRowDraft.Type => {
  if (field === "treatment") {
    const isSelfAssessed = value === "reverse_charge" || value === "exempt_intra_eu_goods";
    const rate = vatRatePercent(value);
    const baseNum = parseUserDecimal(row.base);
    return {
      ...row,
      treatment: value,
      vat: computeAutoVat(rate, baseNum, row.vat),
      selfAssessed: isSelfAssessed ? ("standard" as const) : null,
    };
  }
  if (field === "selfAssessed") {
    return {
      ...row,
      selfAssessed: value === "reduced" ? ("reduced" as const) : ("standard" as const),
    };
  }
  if (field === "base") {
    const rate = vatRatePercent(row.treatment);
    const baseNum = parseUserDecimal(value);
    return { ...row, base: value, vat: computeAutoVat(rate, baseNum, row.vat) };
  }
  return { ...row, vat: value };
};

const updateExpenseEditorFx = (
  model: Model,
  nextEd: ExpenseEditorDraft,
  wsId: string | undefined,
  field: Extract<Message, { _tag: "ChangedEditorField" }>["field"],
  value: string,
): PageReturn<Model, Message> => {
  const needsFx =
    wsId !== undefined &&
    (field === "currency" || field === "taxableSupplyOn" || field === "issuedOn") &&
    nextEd.currency !== "CZK";
  if (needsFx) {
    const nextFxSeq = nextEd.fxSeq + 1;
    return {
      model: { ...model, editor: { ...nextEd, fxBusy: true, fxSeq: nextFxSeq } },
      commands: [
        fetchFxCommand(
          wsId,
          nextEd.currency,
          nextEd.taxableSupplyOn || nextEd.issuedOn || todayIso(),
          nextFxSeq,
        ),
      ],
    };
  }
  if (field === "currency" && value === "CZK") {
    return {
      model: {
        ...model,
        editor: { ...nextEd, fxRate: "", fxQuantity: 1, fxFixingDate: null, fxBusy: false },
      },
    };
  }
  return { model: { ...model, editor: nextEd } };
};

const expenseEditorFieldsHandlers = (model: Model, wsId: string | undefined) =>
  ({
    ChangedEditorField: ({ field, value }) => {
      if (model.editor === null) return { model };
      const nextEd: ExpenseEditorDraft = {
        ...model.editor,
        [field]: value,
        supplierContactId:
          field === "supplierName" || field === "supplierIco" || field === "supplierDic"
            ? null
            : model.editor.supplierContactId,
        error: null,
        aresError: null,
      };
      const fxResult = updateExpenseEditorFx(model, nextEd, wsId, field, value);
      return scheduleExpenseEdit(fxResult, wsId, field === "currency" ? "discrete" : "text");
    },

    ChangedExpenseStatus: ({ status }) => {
      if (model.editor === null) return { model };
      return scheduleExpenseEdit(
        { model: { ...model, editor: { ...model.editor, status, error: null } } },
        wsId,
        "discrete",
      );
    },

    ChangedDeductibilityMode: ({ mode }) => {
      if (model.editor === null) return { model };
      return scheduleExpenseEdit(
        {
          model: {
            ...model,
            editor: {
              ...model.editor,
              deductibilityMode: mode,
              deductibilityPercent: deductibilityModePercent(mode),
            },
          },
        },
        wsId,
        "discrete",
      );
    },

    AddedVatRow: () => {
      if (model.editor === null) return { model };
      return scheduleExpenseEdit(
        {
          model: {
            ...model,
            editor: {
              ...model.editor,
              vatLines: [
                ...model.editor.vatLines,
                { treatment: "standard", base: "", vat: "", selfAssessed: null },
              ],
            },
          },
        },
        wsId,
        "text",
      );
    },

    RemovedVatRow: ({ index }) => {
      if (model.editor === null) return { model };
      return scheduleExpenseEdit(
        {
          model: {
            ...model,
            editor: {
              ...model.editor,
              vatLines: Arr.filter(model.editor.vatLines, (_, i) => i !== index),
            },
          },
        },
        wsId,
        "discrete",
      );
    },

    ChangedVatRow: ({ index, field, value }) => {
      if (model.editor === null) return { model };
      const vatLines = Arr.map(model.editor.vatLines, (row, i) =>
        i === index ? changeExpenseVatRow(row, field, value) : row,
      );
      return scheduleExpenseEdit(
        { model: { ...model, editor: { ...model.editor, vatLines, error: null } } },
        wsId,
        field === "treatment" ? "discrete" : "text",
      );
    },
  }) satisfies Partial<UpdateHandlers>;

const expenseLookupHandlers = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  wsId: string | undefined,
) =>
  ({
    ClickedAresLookup: () => {
      if (model.editor === null || wsId === undefined) return { model };
      const normalized = Format.normalizeIco(model.editor.supplierIco);
      if (Result.isFailure(Format.validateIco(normalized))) {
        return {
          model: {
            ...model,
            editor: { ...model.editor, aresError: tLocal(ctx.locale, "icoInvalid") },
          },
        };
      }
      const nextSeq = model.editor.aresSeq + 1;
      return {
        model: {
          ...model,
          editor: { ...model.editor, aresBusy: true, aresSeq: nextSeq, aresError: null },
        },
        commands: [lookupSupplierAresCommand(wsId, normalized, nextSeq)],
      };
    },

    LoadedAresSupplier: ({ seq, contactId, name, ico, dic, country }) => {
      if (model.editor === null || model.editor.aresSeq !== seq) return { model };
      const base: PageReturn<Model, Message> = {
        model: {
          ...model,
          editor: {
            ...model.editor,
            aresBusy: false,
            supplierContactId: contactId,
            supplierName: name,
            supplierIco: ico ?? model.editor.supplierIco,
            supplierDic: dic ?? model.editor.supplierDic,
            supplierCountry: country ?? "",
          },
        },
        outMessage: Intent_.toast(tLocal(ctx.locale, "aresLoaded"), "info"),
      };
      return scheduleExpenseEdit(base, wsId, "discrete");
    },

    FailedAresSupplier: ({ seq, failure }) => {
      if (model.editor === null || model.editor.aresSeq !== seq) return { model };
      return {
        model: {
          ...model,
          editor: { ...model.editor, aresBusy: false, aresError: textOf(tr, failure.text) },
        },
      };
    },

    LoadedFxRate: ({ seq, rate, quantity, fixingDate }) => {
      if (model.editor === null || model.editor.fxSeq !== seq) return { model };
      return scheduleExpenseEdit(
        {
          model: {
            ...model,
            editor: {
              ...model.editor,
              fxBusy: false,
              fxRate: rate,
              fxQuantity: quantity,
              fxFixingDate: fixingDate,
            },
          },
        },
        wsId,
        "discrete",
      );
    },

    FailedFxRate: ({ seq }) => {
      if (model.editor === null || model.editor.fxSeq !== seq) return { model };
      return {
        model: { ...model, editor: { ...model.editor, fxBusy: false } },
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const expenseValidationError = (
  ed: ExpenseEditorDraft,
  locale: PageContext["locale"],
): string | null => {
  const supplierError = supplierCountryError(ed);
  if (supplierError !== null) {
    const tr = translator(locale);
    return supplierError === "name"
      ? `${tLocal(locale, "supplierName")} · ${tr.t("common.state.required")}`
      : tr.t("expenses.editor.invalidCountry");
  }
  if (!isVariableSymbolValid(ed.variableSymbol)) {
    return tLocal(locale, "invalidVariableSymbol");
  }
  if (ed.status !== "complete") return null;
  if (parseUserDecimal(ed.total) === null || Str.trim(ed.issuedOn) === "") {
    return tLocal(locale, "totalRequired");
  }
  const preview = computeExpensePreview(ed);
  if (preview.difference !== null && Math.abs(preview.difference) > 0.001) {
    return tLocal(locale, "vatMismatch", {
      diff: moneyText(locale, formatDecimalFixed(preview.difference, 2), ed.currency),
    });
  }
  return null;
};

const applyExpenseAutosaveStep = (
  model: Model,
  ed: ExpenseEditorDraft,
  locale: PageContext["locale"],
  wsId: string,
  step: {
    readonly state: AutosaveModel;
    readonly directive: Parameters<typeof autosaveCommands>[0];
  },
): PageReturn<Model, Message> => {
  const error =
    step.state.status._tag === "ValidationError" ? expenseValidationError(ed, locale) : ed.error;
  const updated: ExpenseEditorDraft = { ...ed, autosave: step.state, error };
  return {
    model: { ...model, editor: updated },
    commands: autosaveCommands(step.directive, expenseAutosaveRun(wsId, updated)),
  };
};

const handleExpenseAutosaveConfirmed = (
  model: Model,
  { seq, expense, editorKey }: Extract<Message, { _tag: "AutosaveConfirmed" }>,
  route: Route,
  wsId: string | undefined,
): PageReturn<Model, Message> => {
  const ed = model.editor;
  if (
    ed === null ||
    wsId === undefined ||
    ed.autosave.status._tag !== "Saving" ||
    ed.autosave.status.seq !== seq ||
    ed.idempotencyKey !== editorKey
  ) {
    return { model };
  }
  const wasNew = ed.id === null;
  const withId: ExpenseEditorDraft = {
    ...ed,
    id: expense.id,
    revision: expense.revision,
    autosave: { ...ed.autosave, sessionIntents: [] },
  };
  const gate = expenseGate(withId, model.pending);
  const step = Autosave.settle(
    withId.autosave,
    seq,
    { _tag: "Confirmed" },
    {
      ...gate,
      pending: Arr.filter(
        gate.pending,
        (row) => !ed.autosave.sessionIntents.includes(row.intentId),
      ),
    },
  );
  const updated: ExpenseEditorDraft = { ...withId, autosave: step.state };
  return {
    model: {
      ...model,
      detail: {
        _tag: "Loaded",
        seq: Math.max(model.autosaveFloor, Remote.seqOf(model.detail)) + 1,
        data: expense,
      },
      editor: updated,
    },
    commands: autosaveCommands(step.directive, expenseAutosaveRun(wsId, updated)),
    outMessage: wasNew
      ? Intent_.navigate(
          href({ _tag: "Expense", ws: route.ws, id: ExpenseId.make(expense.id), mode: "edit" }),
          true,
        )
      : undefined,
  };
};

const expenseAutosaveHandlers = (
  model: Model,
  ctx: PageContext,
  route: Route,
  wsId: string | undefined,
) =>
  ({
    Replayed: ({ replay }) => ({
      model: { ...model, editor: adoptReplay({ editor: model.editor, replay }) },
    }),
    AutosaveDue: ({ seq }) => {
      const ed = model.editor;
      if (ed === null || wsId === undefined) return { model };
      return applyExpenseAutosaveStep(
        model,
        ed,
        ctx.locale,
        wsId,
        Autosave.due(ed.autosave, seq, expenseGate(ed, model.pending)),
      );
    },

    BlurredEditor: () => {
      const ed = model.editor;
      if (ed === null || wsId === undefined) return { model };
      return applyExpenseAutosaveStep(
        model,
        ed,
        ctx.locale,
        wsId,
        Autosave.flush(ed.autosave, expenseGate(ed, model.pending)),
      );
    },

    AutosaveConfirmed: (message) => handleExpenseAutosaveConfirmed(model, message, route, wsId),

    AutosaveSettled: (message) => settleWrite(model, message, wsId, ctx),
    ClickedRetryAutosave: () => {
      const ed = model.editor;
      if (ed === null || wsId === undefined) return { model };
      return applyExpenseAutosaveStep(
        model,
        ed,
        ctx.locale,
        wsId,
        Autosave.retry(ed.autosave, expenseGate(ed, model.pending)),
      );
    },

    ClickedReloadAutosave: () => {
      const ed = model.editor;
      if (wsId === undefined || !canReloadExpenseConflict(ed)) return { model };
      const nextDetail = Remote.load(model.detail);
      return {
        model: { ...model, detail: nextDetail },
        commands: [
          loadDetailCommand(wsId, ed.id, Remote.seqOf(nextDetail), "serverOnly", ed.autosave.seq),
        ],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const settleWrite = (
  model: Model,
  { seq, editorKey, outcome, recordId }: Extract<Message, { _tag: "AutosaveSettled" }>,
  wsId: string | undefined,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const ed = model.editor;
  if (
    ed === null ||
    wsId === undefined ||
    ed.idempotencyKey !== editorKey ||
    ed.autosave.status._tag !== "Saving" ||
    ed.autosave.status.seq !== seq
  ) {
    return { model };
  }
  const queuedId = recordId ?? (outcome._tag === "Queued" ? outcome.intentId : undefined);
  const target =
    outcome._tag === "Queued" && ed.id === null && queuedId !== undefined
      ? { ...ed, id: queuedId }
      : ed;
  return applyExpenseAutosaveStep(
    model,
    target,
    ctx.locale,
    wsId,
    Autosave.settle(target.autosave, seq, outcome, expenseGate(target, model.pending)),
  );
};

const canReloadExpenseConflict = (
  editor: ExpenseEditorDraft | null,
): editor is ExpenseEditorDraft & { readonly id: string } =>
  editor !== null && editor.id !== null && editor.autosave.status._tag === "Stale";

const expenseSaveHandlers = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  route: Route,
  wsId: string | undefined,
) =>
  ({
    SubmittedEditor: () => {
      if (model.editor === null || model.editor.saving || wsId === undefined) return { model };
      const error = expenseValidationError(model.editor, ctx.locale);
      if (error !== null) return { model: { ...model, editor: { ...model.editor, error } } };
      const nextEd: ExpenseEditorDraft = { ...model.editor, saving: true, error: null };
      return {
        model: { ...model, editor: nextEd },
        commands: [writeExpense(wsId, nextEd)],
      };
    },

    QueuedExpense: () => ({
      model: { ...model, editor: null },
      outMessage: Intent_.navigate(href({ _tag: "Expenses", ws: route.ws, query: {} }), false),
    }),
    SavedExpense: ({ expense }) => ({
      model: {
        ...model,
        detail: {
          _tag: "Loaded",
          seq: Math.max(model.autosaveFloor, Remote.seqOf(model.detail)) + 1,
          data: expense,
        },
        editor: null,
      },
      outMessage: Intent_.navigate(
        href({ _tag: "Expense", ws: route.ws, id: ExpenseId.make(expense.id), mode: "view" }),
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

    ...expenseAutosaveHandlers(model, ctx, route, wsId),
  }) satisfies Partial<UpdateHandlers>;

const expenseAttachmentHandlers = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  wsId: string | undefined,
) =>
  ({
    SelectedAttachment: ({ id }) => ({
      model: { ...model, selectedAttachmentId: id },
    }),

    ChangedZoom: ({ delta }) => ({
      model: { ...model, viewerZoom: Math.max(50, Math.min(200, model.viewerZoom + delta)) },
    }),

    SelectedDetailFiles: ({ files }) => {
      const expense = Remote.dataOf(model.detail);
      if (wsId === undefined || expense === undefined) return { model };
      const first = Option.getOrUndefined(
        Arr.findFirst(files, (f): f is File => globalThis.File !== undefined && f instanceof File),
      );
      if (first === undefined) return { model };
      return {
        model: { ...model, uploadingAttachment: true },
        commands: [
          apiCommand(
            Message,
            "ExpensesDetailUpload",
            uploadAttachment({
              workspaceId: wsId,
              expenseId: expense.id,
              file: first,
              onSuccess: (attachment) =>
                readAfterAttachmentChange(
                  wsId,
                  expense.id,
                  (updated) => Message.UploadedAttachment({ id: attachment.id, expense: updated }),
                  (failure) => Message.FailedUploadAttachment({ failure }),
                ),
              onFailure: (failure) =>
                Effect.succeed<Message>(Message.FailedUploadAttachment({ failure })),
            }).pipe(Effect.flatten),
          ),
        ],
      };
    },

    UploadedAttachment: ({ id, expense }) => {
      const updated = applyAttachmentChange(model, ctx, expense);
      if (updated === null) return { model };
      const { next, confirmed } = updated;
      return {
        model: {
          ...next,
          uploadingAttachment: false,
          selectedAttachmentId: Arr.some(confirmed.attachments, (a) => a.id === id)
            ? id
            : next.selectedAttachmentId,
        },
        outMessage: Intent_.toast(tLocal(ctx.locale, "attachmentAdded"), "info"),
      };
    },

    FailedUploadAttachment: ({ failure }) => ({
      model: { ...model, uploadingAttachment: false },
      outMessage: Intent_.toast(textOf(tr, failure.text), "error"),
    }),

    ClickedDownloadAttachment: ({ attachment }) => {
      if (wsId === undefined) return { model };
      const path: `/${string}` = `/api/v1/workspaces/${encodeURIComponent(wsId)}/expenses/${encodeURIComponent(attachment.expenseId)}/attachments/${encodeURIComponent(attachment.id)}?disposition=attachment`;
      return {
        model,
        commands: [
          apiCommand(
            Message,
            "Expenses.DownloadAttachment",
            downloadUrl({
              path,
              filename: attachment.name,
              onSuccess: () => Message.CompletedDownload(),
              onFailure: (failure) => Message.FailedDownload({ failure }),
            }),
          ),
        ],
      };
    },

    CompletedDownload: () => ({ model }),
    FailedDownload: ({ failure }) => ({
      model,
      outMessage: Intent_.toast(textOf(tr, failure.text), "error"),
    }),
  }) satisfies Partial<UpdateHandlers>;

const expenseDetachHandlers = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  wsId: string | undefined,
) =>
  ({
    RequestedDetach: ({ id }) => ({
      model: { ...model, dialog: { _tag: "ConfirmDetach", attachmentId: id, busy: false } },
    }),
    CancelledDetach: () => ({ model: { ...model, dialog: closedDialog } }),

    ConfirmedDetach: () => {
      const expense = Remote.dataOf(model.detail);
      if (wsId === undefined || expense === undefined || model.dialog._tag !== "ConfirmDetach") {
        return { model };
      }
      return {
        model: { ...model, dialog: { ...model.dialog, busy: true } },
        commands: [detachAttachmentCommand(wsId, expense.id, model.dialog.attachmentId)],
      };
    },

    DetachedAttachment: ({ id, expense }) => {
      const updated = applyAttachmentChange(model, ctx, expense);
      if (updated === null) return { model };
      const { next, confirmed } = updated;
      return {
        model: {
          ...next,
          dialog: closedDialog,
          selectedAttachmentId:
            next.selectedAttachmentId === id
              ? (confirmed.attachments[0]?.id ?? null)
              : next.selectedAttachmentId,
        },
        outMessage: Intent_.toast(tLocal(ctx.locale, "attachmentRemoved"), "info"),
      };
    },

    FailedDetach: ({ failure }) => ({
      model: { ...model, dialog: closedDialog },
      outMessage: Intent_.toast(textOf(tr, failure.text), "error"),
    }),
  }) satisfies Partial<UpdateHandlers>;

const expenseRemoveHandlers = (
  model: Model,
  tr: ReturnType<typeof translator>,
  route: Route,
  wsId: string | undefined,
) =>
  ({
    RequestedRemove: () => ({
      model: { ...model, dialog: { _tag: "ConfirmRemove", busy: false } },
    }),
    CancelledRemove: () => ({ model: { ...model, dialog: closedDialog } }),

    ConfirmedRemove: () => {
      const expense = Remote.dataOf(model.detail);
      if (
        wsId === undefined ||
        expense === undefined ||
        Arr.some(model.pending, (r) => r.id === expense.id)
      )
        return { model };
      return {
        model: { ...model, dialog: { _tag: "ConfirmRemove", busy: true } },
        commands: [removeExpenseCommand(wsId, expense.id, expense.revision)],
      };
    },

    RemovedExpense: () => ({
      model: { ...model, dialog: closedDialog },
      outMessage: Intent_.navigate(href({ _tag: "Expenses", ws: route.ws, query: {} }), false),
    }),

    FailedRemove: ({ failure }) => ({
      model: { ...model, dialog: closedDialog },
      outMessage: Intent_.toast(textOf(tr, failure.text), "error"),
    }),
  }) satisfies Partial<UpdateHandlers>;

const expenseRecordPaymentHandlers = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  wsId: string | undefined,
) =>
  ({
    OpenedPaymentDialog: ({ presetFull }) => {
      const expense = Remote.dataOf(model.detail);
      if (expense === undefined) return { model };
      const total = parseUserDecimal(expense.total ?? "0") ?? 0;
      const paid = parseUserDecimal(expense.payment.paid?.amount ?? "0") ?? 0;
      const remaining = Math.max(0, total - paid);
      return {
        model: {
          ...model,
          dialog: {
            _tag: "RecordPayment",
            amount: presetFull ? formatDecimalFixed(remaining, 2) : "",
            paidOn: todayIso(),
            method: "bank_transfer",
            note: "",
            idempotencyKey: newIdempotencyKey("pay"),
            submitting: false,
            error: null,
          },
        },
      };
    },

    ClosedPaymentDialog: () => ({ model: { ...model, dialog: closedDialog } }),

    ChangedPaymentField: ({ field, value }) => {
      if (model.dialog._tag !== "RecordPayment") return { model };
      return {
        model: {
          ...model,
          dialog: { ...model.dialog, [field]: value, error: null },
        },
      };
    },

    SubmittedPayment: () => {
      const expense = Remote.dataOf(model.detail);
      if (
        wsId === undefined ||
        expense === undefined ||
        model.dialog._tag !== "RecordPayment" ||
        model.dialog.submitting
      ) {
        return { model };
      }
      const nextDlg: PaymentDialogState = { ...model.dialog, submitting: true, error: null };
      return {
        model: { ...model, dialog: nextDlg },
        commands: [recordPaymentCommand(wsId, expense.id, expense.currency ?? "CZK", nextDlg)],
      };
    },

    RecordedPayment: ({ payment }) => {
      const expense = Remote.dataOf(model.detail);
      const nextPayments = [payment, ...(Remote.dataOf(model.payments) ?? [])];
      const nextDetail = Remote.load(model.detail);
      return {
        model: {
          ...model,
          dialog: closedDialog,
          payments: { _tag: "Loaded", seq: Remote.seqOf(model.payments), data: nextPayments },
          detail: expense !== undefined ? nextDetail : model.detail,
        },
        commands:
          wsId !== undefined && expense !== undefined
            ? [loadDetailCommand(wsId, expense.id, Remote.seqOf(nextDetail))]
            : [],
        outMessage: Intent_.toast(tLocal(ctx.locale, "paymentRecorded"), "info"),
      };
    },

    FailedRecordPayment: ({ failure }) => {
      if (model.dialog._tag !== "RecordPayment") return { model };
      return {
        model: {
          ...model,
          dialog: {
            ...model.dialog,
            submitting: false,
            error: textOf(tr, failure.text),
          },
        },
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const expenseRemovePaymentHandlers = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  wsId: string | undefined,
) =>
  ({
    RequestedRemovePayment: ({ id }) => ({
      model: {
        ...model,
        dialog: { _tag: "ConfirmRemovePayment", paymentId: id, reason: "", busy: false },
      },
    }),

    ChangedRemovePaymentReason: ({ value }) => {
      if (model.dialog._tag !== "ConfirmRemovePayment") return { model };
      return { model: { ...model, dialog: { ...model.dialog, reason: value } } };
    },

    CancelledRemovePayment: () => ({
      model: { ...model, dialog: closedDialog },
    }),

    ConfirmedRemovePayment: () => {
      const expense = Remote.dataOf(model.detail);
      if (
        expense === undefined ||
        wsId === undefined ||
        model.dialog._tag !== "ConfirmRemovePayment"
      )
        return { model };
      const reason = Str.trim(model.dialog.reason) || "Removed by user";
      return {
        model: { ...model, dialog: { ...model.dialog, busy: true } },
        commands: [removePaymentCommand(wsId, expense.id, model.dialog.paymentId, reason)],
      };
    },

    RemovedPayment: ({ id }) => {
      const expense = Remote.dataOf(model.detail);
      const remaining = Arr.filter(Remote.dataOf(model.payments) ?? [], (p) => p.id !== id);
      const nextDetail = Remote.load(model.detail);
      return {
        model: {
          ...model,
          dialog: closedDialog,
          payments: { _tag: "Loaded", seq: Remote.seqOf(model.payments), data: remaining },
          detail: expense !== undefined ? nextDetail : model.detail,
        },
        commands:
          wsId !== undefined && expense !== undefined
            ? [loadDetailCommand(wsId, expense.id, Remote.seqOf(nextDetail))]
            : [],
        outMessage: Intent_.toast(tLocal(ctx.locale, "paymentRemoved"), "info"),
      };
    },

    FailedRemovePayment: ({ failure }) => ({
      model: { ...model, dialog: closedDialog },
      outMessage: Intent_.toast(textOf(tr, failure.text), "error"),
    }),
  }) satisfies Partial<UpdateHandlers>;

const handleChangedExpenseRoute = (
  model: Model,
  nextRoute: typeof ExpenseTargetRoute.Type,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const sameRoute =
    (model.route._tag === "ExpenseNew" && nextRoute._tag === "ExpenseNew") ||
    (model.route._tag === "Expense" &&
      nextRoute._tag === "Expense" &&
      model.route.id === nextRoute.id &&
      model.route.mode === nextRoute.mode);
  if (sameRoute) {
    return { model };
  }
  if (nextRoute._tag === "Expense" && model.editor !== null && model.editor.id === nextRoute.id) {
    return { model: { ...model, route: nextRoute } };
  }
  const next = init(nextRoute, ctx);
  const floor =
    Math.max(
      model.autosaveFloor,
      model.editor?.autosave.seq ?? 0,
      Remote.seqOf(model.detail),
      Remote.seqOf(model.payments),
    ) + 1;
  const wsId = ctx.workspace?.id;
  if (nextRoute._tag === "Expense" && wsId !== undefined) {
    return {
      model: {
        ...next.model,
        autosaveFloor: floor,
        detail: { _tag: "Loading", seq: floor },
        payments: { _tag: "Loading", seq: floor },
      },
      commands: [
        loadDetailCommand(wsId, nextRoute.id, floor),
        loadPaymentsCommand(wsId, nextRoute.id, floor),
      ],
    };
  }
  return {
    ...next,
    model: {
      ...next.model,
      autosaveFloor: floor,
      editor:
        next.model.editor === null
          ? null
          : { ...next.model.editor, autosave: { ...next.model.editor.autosave, seq: floor } },
    },
  };
};

const refreshExpensesAfterCacheChange = (
  model: Model,
  route: Route,
  workspaceId: string | undefined,
): PageReturn<Model, Message> => {
  if (workspaceId === undefined) return { model };
  if (route._tag === "Expenses") {
    const list = Remote.load(model.list);
    return {
      model: { ...model, list },
      commands: [loadListCommand(workspaceId, Remote.seqOf(list), model.filter === "incomplete")],
    };
  }
  if (route._tag !== "Expense") return { model };
  // The validated GET publishes its own cache notice before its command can settle.
  if (canReloadExpenseConflict(model.editor)) return { model };
  const detail = Remote.load(model.detail);
  return {
    model: { ...model, detail },
    commands: [loadDetailCommand(workspaceId, route.id, Remote.seqOf(detail))],
  };
};

const cacheChangeHandlers = (model: Model, route: Route, workspaceId: string | undefined) =>
  ({
    CacheChanged: () => refreshExpensesAfterCacheChange(model, route, workspaceId),
  }) satisfies Partial<UpdateHandlers>;

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> => {
  const tr = translator(ctx.locale);
  const route = model.route;
  const wsId = ctx.workspace?.id;

  return Message.match(message, {
    ...cacheChangeHandlers(model, route, wsId),
    ChangedExpenseRoute: ({ route: nextRoute }) => handleChangedExpenseRoute(model, nextRoute, ctx),
    ...expenseListHandlers(model, wsId),
    ...expenseCaptureHandlers(model, ctx, tr, route, wsId),
    ...expenseDetailHandlers(model, ctx, route, wsId),
    ...expenseEditorFieldsHandlers(model, wsId),
    ...expenseLookupHandlers(model, ctx, tr, wsId),
    ...expenseSaveHandlers(model, ctx, tr, route, wsId),
    ...expenseAttachmentHandlers(model, ctx, tr, wsId),
    ...expenseDetachHandlers(model, ctx, tr, wsId),
    ...expenseRemoveHandlers(model, tr, route, wsId),
    ...expenseRecordPaymentHandlers(model, ctx, tr, wsId),
    ...expenseRemovePaymentHandlers(model, ctx, tr, wsId),
  } satisfies UpdateHandlers);
});

export { instanceKey } from "./expense-instance-key";

export const onRouteChange = (route: Route): RouteChange<Message> | null =>
  route._tag === "ExpenseNew" || route._tag === "Expense"
    ? {
        key: route._tag === "ExpenseNew" ? "new:edit" : [route.id, route.mode],
        message: Message.ChangedExpenseRoute({ route }),
      }
    : null;

export const subscriptions = ({ route, workspace }: PageContext) => {
  if (
    workspace === null ||
    (route._tag !== "Expenses" && route._tag !== "ExpenseNew" && route._tag !== "Expense")
  ) {
    return [];
  }
  return [
    Subscription.make("expenses-pending", workspace.id, (workspaceId) =>
      Stream.map(pendingRecords({ workspaceId, group: "expenses" }), (pending) =>
        Message.PendingChanged({ pending }),
      ),
    ),
    Subscription.make("expenses-cache", workspace.id, (workspaceId) =>
      Stream.map(localCacheChanges(workspaceId, ["expenses"]), () => Message.CacheChanged()),
    ),
  ];
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, (model: Model, ctx: PageContext): string => {
  const tr = translator(ctx.locale);
  const route = model.route;
  if (route._tag === "Expenses") return tr.t("expenses.list.title");
  if (route._tag === "ExpenseCapture") return tr.t("expenses.capture.title");
  if (route._tag === "ExpenseNew") return tr.t("expenses.list.new");
  const detail = Remote.dataOf(model.detail);
  return detail?.supplier?.name ?? detail?.supplierDocumentNumber ?? tr.t("expenses.editor.title");
});

// --- Attachment Viewer Helper --------------------------------------------------------------------

const viewSelectedAttachment = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  selected: ExpenseAttachmentRecord,
  inlineUrl: string,
  attachments: ReadonlyArray<ExpenseAttachmentRecord>,
): Markup => (
  <div class={ui.stack}>
    <div data-slot={"spread"} class={ui.spread}>
      <span class={cn(ui.small, ui.mono)}>{selected.name}</span>
      <div class={ui.row}>
        <Button
          label={"−"}
          small={true}
          ariaLabel={"Zoom out"}
          onClick={send(Message.ChangedZoom({ delta: -25 }))}
        />
        <span class={cn(ui.small, ui.num)}>{`${model.viewerZoom} %`}</span>
        <Button
          label={"+"}
          small={true}
          ariaLabel={"Zoom in"}
          onClick={send(Message.ChangedZoom({ delta: 25 }))}
        />
        <Button
          label={tr.t("common.action.download")}
          small={true}
          icon={<Icon name={"download"} size={14} />}
          onClick={send(Message.ClickedDownloadAttachment({ attachment: selected }))}
        />
        {writable && (
          <Button
            label={tr.t("common.action.remove")}
            variant={"ghost"}
            small={true}
            onClick={send(Message.RequestedDetach({ id: selected.id }))}
          />
        )}
      </div>
    </div>
    <div
      class={
        "flex min-h-80 flex-col items-center justify-center gap-2.5 overflow-hidden rounded-control border border-outline-variant bg-surface-container-low p-4 [&_iframe]:min-h-100 [&_iframe]:w-full [&_iframe]:rounded-control [&_iframe]:border-0 [&_iframe]:bg-surface-container-lowest [&_img]:max-h-110 [&_img]:w-auto [&_img]:rounded-control [&_img]:object-contain [&_object]:min-h-100 [&_object]:w-full [&_object]:rounded-control [&_object]:border-0 [&_object]:bg-surface-container-lowest"
      }
    >
      {Str.startsWith("image/")(selected.contentType) ? (
        // biome-ignore lint/performance/noImgElement: The attachment is a private browser URL.
        <img
          src={inlineUrl}
          alt={selected.name}
          style={{ transform: `scale(${model.viewerZoom / 100})` }}
        />
      ) : (
        <object data={inlineUrl} type={selected.contentType}>
          <p class={ui.muted}>{tLocal(ctx.locale, "previewFallback", { name: selected.name })}</p>
        </object>
      )}
    </div>
    {attachments.length > 1 && (
      <div class={"flex flex-wrap gap-2"}>
        {Arr.map(attachments, (att) => (
          <ActionButton
            look="pill"
            aria-current={att.id === selected.id ? "true" : undefined}
            onClick={send(Message.SelectedAttachment({ id: att.id }))}
          >
            <span class={ui.mono}>{att.name}</span>
            <span class={ui.muted}>{formatBytes(att.bytes)}</span>
          </ActionButton>
        ))}
      </div>
    )}
  </div>
);

const renderAttachmentViewer = (
  send: Send<Message>,
  ctx: PageContext,
  model: Model,
  expense: ExpenseViewRecord | undefined,
  writable: boolean,
): Markup => {
  const tr = translator(ctx.locale);
  const attachments = expense?.attachments ?? [];
  const selected =
    Option.getOrUndefined(Arr.findFirst(attachments, (a) => a.id === model.selectedAttachmentId)) ??
    attachments[0];
  const wsId = ctx.workspace?.id ?? "";
  const inlineUrl =
    selected !== undefined
      ? `/api/v1/workspaces/${encodeURIComponent(wsId)}/expenses/${encodeURIComponent(selected.expenseId)}/attachments/${encodeURIComponent(selected.id)}?disposition=inline`
      : "";

  return (
    <Card class="flex flex-col gap-3 @split:sticky @split:top-[calc(var(--kb-below-header)+1rem)]">
      <CardTitle
        title={tr.t("expenses.detail.attachments")}
        actions={[
          ...(writable && expense !== undefined
            ? [
                <label class={cn(buttonVariants({ size: "small" }), "relative overflow-hidden")}>
                  <Icon name={"upload"} size={14} />
                  {tr.t("expenses.detail.addFiles")}
                  <input
                    class={"absolute inset-0 cursor-pointer opacity-0"}
                    data-testid="expense-detail-file-input"
                    type="file"
                    {...{ accept: ALLOWED_MIME_TYPES }}
                    onChange={({ files }) => send(Message.SelectedDetailFiles({ files }))}
                  />
                </label>,
              ]
            : []),
        ]}
      />
      {selected === undefined ? (
        <div
          class={
            "flex min-h-80 flex-col items-center justify-center gap-2.5 overflow-hidden rounded-control border border-outline-variant bg-surface-container-low p-4"
          }
        >
          <p class={ui.muted}>{tLocal(ctx.locale, "noAttachments")}</p>
        </div>
      ) : (
        viewSelectedAttachment(model, ctx, send, tr, writable, selected, inlineUrl, attachments)
      )}
    </Card>
  );
};

// --- Main View -----------------------------------------------------------------------------------

const viewPendingExpense = (
  row: PendingRecord,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
): Markup => {
  const p = row.payload;
  if (!Schema.is(PendingExpenseFields)(p)) return View.text("");
  const name =
    p.supplier !== null && "manual" in p.supplier
      ? p.supplier.manual.name
      : p.supplierDocumentNumber;
  return (
    <div key={row.id} class={ui.row}>
      <strong>{name ?? p.note ?? tr.t("expenses.editor.title")}</strong>
      {p.note && name && <span>{p.note}</span>}
      {p.total !== null && moneyText(ctx.locale, p.total, p.currency)}
      {PendingBadge({ edits: [row], ...pendingLabels(ctx.locale) })}
      {writable && (
        <Button
          label={tr.t("common.action.edit")}
          small={true}
          onClick={send(Message.EditPending({ id: row.id }))}
        />
      )}
    </div>
  );
};

const viewExpenseListBody = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  route: Extract<Route, { _tag: "Expenses" }>,
  headers: ReadonlyArray<SkeletonHeader>,
  filtered: ReadonlyArray<ExpenseSummaryRecord>,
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
  if (filtered.length === 0 && model.partialList)
    return <Banner text={tLocal(ctx.locale, "partialList")} tone={"info"} />;
  if (filtered.length === 0) {
    if (model.pending.length > 0) return View.text("");
    const action = writable
      ? {
          action: (
            <LinkButton
              label={tr.t("expenses.list.new")}
              href={href({ _tag: "ExpenseNew", ws: route.ws })}
              variant={"primary"}
            />
          ),
        }
      : undefined;
    return (
      <EmptyState
        title={tr.t("expenses.list.empty.title")}
        body={tr.t("expenses.list.empty.web")}
        {...action}
      />
    );
  }
  return (
    <Table<ExpenseSummaryRecord>
      caption={tr.t("expenses.list.title")}
      rows={filtered}
      rowKey={(item) => item.id}
      columns={[
        {
          header: tr.t("expenses.list.column.supplier"),
          cell: (item) => (
            <div class={ui.stack} style={{ "--kb-gap": "2px" }}>
              <a
                data-row-primary="true"
                href={href({
                  _tag: "Expense",
                  ws: route.ws,
                  id: ExpenseId.make(item.id),
                  mode: item.status === "incomplete" && writable ? "edit" : "view",
                })}
              >
                <strong>{item.supplierName ?? tr.t("common.state.unknown")}</strong>
              </a>
              {item.supplierDocumentNumber !== null && (
                <span class={cn(ui.small, ui.mono, ui.muted)}>{item.supplierDocumentNumber}</span>
              )}
            </div>
          ),
        },
        {
          header: tr.t("expenses.list.column.date"),
          cell: (item) => dateText(ctx.locale, item.issuedOn),
        },
        {
          header: tLocal(ctx.locale, "colCategory"),
          cell: (item) => <span class={ui.muted}>{item.category ?? "—"}</span>,
        },
        {
          header: tLocal(ctx.locale, "colStatus"),
          cell: (item) => (
            <div class={ui.row}>
              {item.status === "incomplete" && (
                <Badge label={enumLabel(tr, "badge", "incomplete")} tone={"proforma"} />
              )}
              <Badge
                label={enumLabel(tr, "settlement", item.settlement)}
                tone={settlementTone(item.settlement)}
              />
              {item.attachments > 0 && <Badge label={`${item.attachments} 📎`} tone={"outline"} />}
            </div>
          ),
        },
        {
          header: tr.t("expenses.list.column.total"),
          align: "end",
          numeric: true,
          cell: (item) =>
            item.total !== null && item.currency !== null ? (
              <strong>{moneyText(ctx.locale, item.total, item.currency)}</strong>
            ) : (
              <span class={ui.muted}>{"—"}</span>
            ),
        },
      ]}
    />
  );
};

const filterExpenseList = (
  model: Model,
  allItems: ReadonlyArray<ExpenseSummaryRecord>,
  query: string,
): ReadonlyArray<ExpenseSummaryRecord> =>
  Arr.filter(ExpenseSearch.search(allItems, query), (item) => {
    if (model.filter === "incomplete" && item.status !== "incomplete") return false;
    if (
      model.filter === "unpaid" &&
      item.settlement !== "unpaid" &&
      item.settlement !== "partially_paid"
    )
      return false;
    if (model.filter === "paid" && item.settlement !== "paid" && item.settlement !== "overpaid")
      return false;
    return true;
  });

const viewExpenseList = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  route: Extract<Route, { _tag: "Expenses" }>,
): Markup => {
  const allItems = Remote.dataOf(model.list) ?? [];
  const incompleteCount = Arr.filter(allItems, (i) => i.status === "incomplete").length;
  const query = Str.toLowerCase(Str.trim(model.search));
  const filtered = filterExpenseList(model, allItems, query);

  const headers: ReadonlyArray<SkeletonHeader> = [
    tr.t("expenses.list.column.supplier"),
    tr.t("expenses.list.column.date"),
    tLocal(ctx.locale, "colCategory"),
    tLocal(ctx.locale, "colStatus"),
    { label: tr.t("expenses.list.column.total"), align: "end" },
  ];

  const listBody = viewExpenseListBody(model, ctx, send, tr, writable, route, headers, filtered);

  return (
    <Page>
      <PageHeader
        title={tr.t("expenses.list.title")}
        actions={
          writable
            ? [
                <LinkButton
                  label={tLocal(ctx.locale, "snapUpload")}
                  href={href({ _tag: "ExpenseCapture", ws: route.ws })}
                />,
                <LinkButton
                  label={tr.t("expenses.list.new")}
                  href={href({ _tag: "ExpenseNew", ws: route.ws })}
                  variant={"primary"}
                />,
              ]
            : []
        }
      />
      {writable && (
        <label
          data-slot={"dropzone"}
          class={cn(
            dropzoneVariants({ active: model.dragActive }),
            "relative cursor-pointer focus-within:outline-2 focus-within:outline-primary",
          )}
          use={(element) =>
            element
              .on("dragenter", send(Message.DraggedEnter()), { preventDefault: true })
              .on("dragleave", send(Message.DraggedLeave()))
              .on("drop", ({ files }) => send(Message.SelectedCaptureFiles({ files })), {
                preventDefault: true,
              })
          }
        >
          <span class={"flex min-w-0 items-center gap-3"}>
            <span
              class={
                "grid size-10 flex-none place-items-center rounded-control bg-surface-container-high text-on-surface"
              }
            >
              <Icon name={"upload"} size={20} />
            </span>
            <span class={ui.stack} style={{ "--kb-gap": "2px" }}>
              <strong>{tLocal(ctx.locale, "dropTitle")}</strong>
              <span class={cn(ui.small, ui.muted)}>{tLocal(ctx.locale, "dropSub")}</span>
            </span>
          </span>
          <span class={buttonVariants({ size: "small" })}>{tr.t("expenses.capture.files")}</span>
          <input
            class={"absolute inset-0 size-full cursor-pointer opacity-0"}
            aria-label={tr.t("expenses.capture.files")}
            data-testid="expense-capture-file-input"
            type="file"
            {...{ accept: ALLOWED_MIME_TYPES }}
            {...{ multiple: "" }}
            onChange={({ files }) => send(Message.SelectedCaptureFiles({ files }))}
          />
        </label>
      )}
      <div data-slot={"rec-toolbar"} class={"flex flex-wrap items-center justify-between gap-3"}>
        <div class={"relative max-w-sm flex-1 basis-60"}>
          <SearchInput
            value={model.search}
            placeholder={tr.t("expenses.list.search")}
            clearLabel={tr.t("common.action.clearSearch")}
            ariaLabel={tr.t("expenses.list.search")}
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
            label={tLocal(ctx.locale, "filterAll", { count: allItems.length })}
            pressed={model.filter === "all"}
            onPress={send(Message.SelectedFilter({ filter: "all" }))}
          />
          <ToggleChip
            label={tLocal(ctx.locale, "filterIncomplete", { count: incompleteCount })}
            pressed={model.filter === "incomplete"}
            onPress={send(Message.SelectedFilter({ filter: "incomplete" }))}
          />
          <ToggleChip
            label={tLocal(ctx.locale, "filterUnpaid")}
            pressed={model.filter === "unpaid"}
            onPress={send(Message.SelectedFilter({ filter: "unpaid" }))}
          />
          <ToggleChip
            label={tLocal(ctx.locale, "filterPaid")}
            pressed={model.filter === "paid"}
            onPress={send(Message.SelectedFilter({ filter: "paid" }))}
          />
        </div>
      </div>
      {model.partialList && filtered.length > 0 && (
        <Banner text={tLocal(ctx.locale, "partialList")} tone={"info"} />
      )}
      {Arr.map(model.pending, (row) => viewPendingExpense(row, ctx, send, tr, writable))}
      {listBody}
    </Page>
  );
};

const viewExpenseCapture = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  route: Extract<Route, { _tag: "ExpenseCapture" }>,
): Markup => (
  <Page>
    <PageHeader
      title={tr.t("expenses.capture.title")}
      subtitle={tLocal(ctx.locale, "captureSubtitle")}
      eyebrow={
        <LinkButton
          label={tLocal(ctx.locale, "backToList")}
          href={href({ _tag: "Expenses", ws: route.ws, query: {} })}
          variant={"ghost"}
          small={true}
        />
      }
    />
    <div
      class={"grid grid-cols-1 items-start gap-4 @split:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]"}
    >
      <div
        data-slot={"capture-stage"}
        class={cn(
          "flex min-h-70 flex-col items-center justify-center gap-3 rounded-panel border border-dashed px-5 py-7 text-center transition-[background-color,border-color] duration-[var(--kb-motion-duration-micro)] ease-[var(--kb-motion-ease-standard)]",
          model.dragActive
            ? "border-primary bg-primary-container text-on-primary-container"
            : "border-outline bg-surface-container-low",
        )}
        use={(element) =>
          element
            .on("dragenter", send(Message.DraggedEnter()), { preventDefault: true })
            .on("dragleave", send(Message.DraggedLeave()))
            .on("drop", ({ files }) => send(Message.SelectedCaptureFiles({ files })), {
              preventDefault: true,
            })
        }
      >
        <Icon name={"upload"} size={28} />
        <strong>{tLocal(ctx.locale, "dropTitle")}</strong>
        <p class={cn(ui.small, ui.muted)}>{tr.t("expenses.capture.edgeHint")}</p>
        <label class={cn(buttonVariants({ variant: "primary" }), "relative overflow-hidden")}>
          {tr.t("expenses.capture.files")}
          <input
            class={"absolute inset-0 cursor-pointer opacity-0"}
            data-testid="expense-capture-empty-file-input"
            type="file"
            {...{ accept: ALLOWED_MIME_TYPES }}
            {...{ multiple: "" }}
            onChange={({ files }) => send(Message.SelectedCaptureFiles({ files }))}
          />
        </label>
      </div>
      <Card>
        <CardTitle title={tLocal(ctx.locale, "captureQueue")} />
        {model.captureJobs.length === 0 ? (
          <p class={ui.muted}>{tLocal(ctx.locale, "captureEmpty")}</p>
        ) : (
          <div class={ui.stack}>
            {Arr.map(model.captureJobs, (job) => (
              <div data-entity-row="true" data-slot={"spread"} class={ui.spread}>
                <div class={ui.stack} style={{ "--kb-gap": "2px" }}>
                  <span class={ui.mono}>{job.fileName}</span>
                  <span class={cn(ui.small, ui.muted)}>{formatBytes(job.fileSize)}</span>
                  {job.error !== null && <span class={ui.fieldError}>{job.error}</span>}
                </div>
                <div class={ui.row}>
                  <Badge
                    label={enumLabel(tr, "captureJob", captureJobBadgeStatus(job.status))}
                    tone={captureJobBadgeTone(job.status)}
                  />
                  {job.expenseId !== null && (
                    <LinkButton
                      data-row-primary="true"
                      label={tr.t("expenses.capture.openJob")}
                      href={href({
                        _tag: "Expense",
                        ws: route.ws,
                        id: ExpenseId.make(job.expenseId),
                        mode: "edit",
                      })}
                      small={true}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  </Page>
);

const captureJobBadgeStatus = (status: string): "done" | "failed" | "uploading" => {
  if (status === "done") return "done";
  if (status === "failed") return "failed";
  return "uploading";
};

const captureJobBadgeTone = (status: string): "paid" | "error" | "proforma" => {
  if (status === "done") return "paid";
  if (status === "failed") return "error";
  return "proforma";
};

const expenseFxBannerText = (locale: PageContext["locale"], ed: ExpenseEditorDraft): string => {
  if (ed.fxBusy) return tLocal(locale, "fxLoading");
  if (ed.fxRate !== "") {
    return tLocal(locale, "fxFixingNote", {
      date: dateText(locale, ed.fxFixingDate),
      qty: ed.fxQuantity,
      currency: ed.currency,
      rate: ed.fxRate,
    });
  }
  return tLocal(locale, "fxRateLabel", { currency: ed.currency });
};

const expenseEditorTitle = (ed: ExpenseEditorDraft, tr: ReturnType<typeof translator>): string => {
  if (ed.id === null) return tr.t("expenses.list.new");
  if (ed.supplierName === "") return tr.t("expenses.editor.title");
  return ed.supplierName;
};

const expenseSkeletonActionWidths = (isEdit: boolean, writable: boolean): ReadonlyArray<string> => {
  if (isEdit) return ["5.5rem", "6.5rem"];
  if (writable) return ["7.5rem", "5.5rem", "5.5rem"];
  return [];
};

const viewExpenseSupplierForm = (
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  ed: ExpenseEditorDraft,
): Markup => (
  <Card>
    <CardTitle title={tr.t("expenses.editor.supplier")} />
    <div data-slot={"form-grid"} class={ui.formGrid}>
      <TextField
        id={"exp-supplier-ico"}
        label={tLocal(ctx.locale, "supplierIco")}
        value={ed.supplierIco}
        mono={true}
        placeholder={"27082440"}
        onInput={(value) => send(Message.ChangedEditorField({ field: "supplierIco", value }))}
        action={
          <Button
            label={tLocal(ctx.locale, "aresLookup")}
            busy={ed.aresBusy}
            small={true}
            onClick={send(Message.ClickedAresLookup())}
          />
        }
      />
      <TextField
        id={"exp-doc-number"}
        label={tr.t("expenses.editor.number")}
        value={ed.supplierDocumentNumber}
        mono={true}
        onInput={(value) =>
          send(Message.ChangedEditorField({ field: "supplierDocumentNumber", value }))
        }
      />
      <TextField
        id={"exp-variable-symbol"}
        label={tr.t("expenses.editor.variableSymbol")}
        value={ed.variableSymbol}
        mono={true}
        inputMode={"numeric"}
        placeholder={"2026120441"}
        error={
          isVariableSymbolValid(ed.variableSymbol)
            ? undefined
            : tLocal(ctx.locale, "invalidVariableSymbol")
        }
        labelAction={
          <InfoTip
            id="kb-exp-vs-tip"
            label={tr.t("expenses.editor.variableSymbol")}
            text={tr.t("expenses.editor.variableSymbolHint")}
          />
        }
        onInput={(value) => send(Message.ChangedEditorField({ field: "variableSymbol", value }))}
      />
      <TextField
        id={"exp-supplier-name"}
        label={tLocal(ctx.locale, "supplierName")}
        value={ed.supplierName}
        onInput={(value) => send(Message.ChangedEditorField({ field: "supplierName", value }))}
      />
      <TextField
        id={"exp-supplier-dic"}
        label={tLocal(ctx.locale, "supplierDic")}
        value={ed.supplierDic}
        mono={true}
        onInput={(value) => send(Message.ChangedEditorField({ field: "supplierDic", value }))}
      />
      {ed.supplierContactId === null && (
        <TextField
          id={"exp-supplier-country"}
          label={tr.t("expenses.editor.supplierCountry")}
          placeholder="CZ"
          value={ed.supplierCountry}
          mono={true}
          autocomplete="off"
          onInput={(value) => send(Message.ChangedEditorField({ field: "supplierCountry", value }))}
        />
      )}
    </div>
  </Card>
);

const viewExpenseDetailsForm = (
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  ed: ExpenseEditorDraft,
  preview: ReturnType<typeof computeExpensePreview>,
): Markup => (
  <Card>
    <CardTitle title={tr.t("expenses.editor.title")} />
    <div data-slot={"form-grid"} class={ui.formGrid3}>
      <TextField
        id={"exp-issued-on"}
        label={tr.t("expenses.editor.issueDate")}
        type={"date"}
        value={ed.issuedOn}
        onInput={(value) => send(Message.ChangedEditorField({ field: "issuedOn", value }))}
      />
      <TextField
        id={"exp-duzp"}
        label={tr.t("expenses.editor.taxableSupplyDate")}
        type={"date"}
        value={ed.taxableSupplyOn}
        onInput={(value) => send(Message.ChangedEditorField({ field: "taxableSupplyOn", value }))}
      />
      <TextField
        id={"exp-due-on"}
        label={tr.t("expenses.editor.dueDate")}
        type={"date"}
        value={ed.dueOn}
        onInput={(value) => send(Message.ChangedEditorField({ field: "dueOn", value }))}
      />
    </div>
    <div data-slot={"form-grid"} class={ui.formGrid}>
      <TextField
        id={"exp-total"}
        label={tr.t("expenses.editor.gross")}
        value={ed.total}
        mono={true}
        onInput={(value) => send(Message.ChangedEditorField({ field: "total", value }))}
      />
      <SelectField
        id={"exp-currency"}
        label={tr.t("common.field.currency")}
        value={ed.currency}
        options={CURRENCY_SELECT_OPTIONS}
        searchable={true}
        searchPlaceholder={tr.t("common.action.search")}
        emptyText={tr.t("common.state.noMatches")}
        onChange={(value) => send(Message.ChangedEditorField({ field: "currency", value }))}
      />
    </div>
    {ed.currency !== "CZK" && <Banner tone={"info"} text={expenseFxBannerText(ctx.locale, ed)} />}
    <div class={ui.stack}>
      <div data-slot={"spread"} class={ui.spread}>
        <h3>{tr.t("expenses.editor.vatBreakdown")}</h3>
        <Button
          label={tr.t("expenses.editor.addVatRow")}
          small={true}
          icon={<Icon name={"plus"} size={14} />}
          onClick={send(Message.AddedVatRow())}
        />
      </div>
      <div class={"flex flex-col gap-2"}>
        {Arr.map(ed.vatLines, (row, idx) => (
          <div
            class={
              "grid grid-cols-1 items-end gap-2 @form:grid-cols-[minmax(140px,1.3fr)_minmax(90px,1fr)_minmax(90px,1fr)_auto]"
            }
          >
            <SelectField
              id={`exp-vat-tr-${idx}`}
              label={tr.t("common.field.vatRate")}
              value={row.treatment}
              options={Arr.map(VAT_TREATMENTS, (v) => ({
                value: v,
                label: enumLabel(tr, "vatTreatment", v),
              }))}
              onChange={(value) =>
                send(Message.ChangedVatRow({ index: idx, field: "treatment", value }))
              }
            />
            <TextField
              id={`exp-vat-base-${idx}`}
              label={tr.t("expenses.editor.base")}
              value={row.base}
              mono={true}
              onInput={(value) => send(Message.ChangedVatRow({ index: idx, field: "base", value }))}
            />
            <TextField
              id={`exp-vat-tax-${idx}`}
              label={tr.t("expenses.editor.vat")}
              value={row.vat}
              mono={true}
              onInput={(value) => send(Message.ChangedVatRow({ index: idx, field: "vat", value }))}
            />
            <Button
              label={tr.t("common.action.remove")}
              variant={"ghost"}
              small={true}
              onClick={send(Message.RemovedVatRow({ index: idx }))}
            />
          </div>
        ))}
      </div>
    </div>
    <div data-slot={"form-grid"} class={ui.formGrid}>
      <div data-slot={"field"} class={ui.field}>
        <span class={ui.fieldLabel}>{tLocal(ctx.locale, "deductibility")}</span>
        <Segmented
          label={tLocal(ctx.locale, "deductibility")}
          selected={ed.deductibilityMode}
          items={[
            { id: "full", label: tLocal(ctx.locale, "dedFull") },
            { id: "partial", label: tLocal(ctx.locale, "dedPartial") },
            { id: "none", label: tLocal(ctx.locale, "dedNone") },
          ]}
          onSelect={(id) =>
            Schema.is(DeductibilityModeLiteral)(id)
              ? send(Message.ChangedDeductibilityMode({ mode: id }))
              : undefined
          }
        />
      </div>
      {ed.deductibilityMode === "partial" && (
        <TextField
          id={"exp-ded-pct"}
          label={tLocal(ctx.locale, "dedPercent")}
          type={"number"}
          value={ed.deductibilityPercent}
          mono={true}
          onInput={(value) =>
            send(Message.ChangedEditorField({ field: "deductibilityPercent", value }))
          }
        />
      )}
    </div>
    <div
      class={
        "flex flex-wrap justify-between gap-4 rounded-control border border-outline-variant bg-surface-container-low px-3.5 py-3"
      }
    >
      <div class={"flex flex-col gap-0.5"}>
        <span class={"text-xs text-on-surface-variant"}>{tr.t("expenses.editor.base")}</span>
        <span class={"font-semibold kb-num"}>
          {moneyText(ctx.locale, formatDecimalFixed(preview.sumBase, 2), ed.currency)}
        </span>
      </div>
      <div class={"flex flex-col gap-0.5"}>
        <span class={"text-xs text-on-surface-variant"}>{tLocal(ctx.locale, "deductibleVat")}</span>
        <span class={"font-semibold kb-num"}>
          {moneyText(ctx.locale, formatDecimalFixed(preview.deductibleVat, 2), ed.currency)}
        </span>
      </div>
      {preview.totalCzk !== null && ed.currency !== "CZK" && (
        <div class={"flex flex-col gap-0.5"}>
          <span class={"text-xs text-on-surface-variant"}>{"CZK"}</span>
          <span class={"font-semibold kb-num"}>
            {tr.t("expenses.editor.czkEquivalent", {
              amount: moneyText(ctx.locale, formatDecimalFixed(preview.totalCzk, 2), "CZK"),
            })}
          </span>
        </div>
      )}
      {preview.difference !== null && Math.abs(preview.difference) > 0.001 && (
        <Badge
          label={tr.t("expenses.editor.difference", {
            amount: moneyText(ctx.locale, formatDecimalFixed(preview.difference, 2), ed.currency),
          })}
          tone={"error"}
        />
      )}
    </div>
    <div data-slot={"form-grid"} class={ui.formGrid}>
      <TextField
        id={"exp-category"}
        label={tr.t("common.field.category")}
        value={ed.category}
        onInput={(value) => send(Message.ChangedEditorField({ field: "category", value }))}
      />
      <TextField
        id={"exp-tags"}
        label={tr.t("common.field.tags")}
        value={ed.tagsText}
        hint={tr.t("expenses.editor.tagsHint")}
        onInput={(value) => send(Message.ChangedEditorField({ field: "tagsText", value }))}
      />
    </div>
    <TextArea
      id={"exp-note"}
      label={tr.t("common.field.note")}
      value={ed.note}
      onInput={(value) => send(Message.ChangedEditorField({ field: "note", value }))}
    />
    {viewExpenseEditorActions(ctx, tr, ed, send)}
  </Card>
);

const viewExpenseEditorActions = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  ed: ExpenseEditorDraft,
  send: Send<Message>,
): Markup => (
  <CardActions
    start={
      <Segmented
        label={tr.t("common.field.status")}
        selected={ed.status}
        items={[
          { id: "complete", label: tLocal(ctx.locale, "statusComplete") },
          { id: "incomplete", label: tLocal(ctx.locale, "statusIncomplete") },
        ]}
        onSelect={(id) =>
          Schema.is(ExpenseStatusLiteral)(id)
            ? send(Message.ChangedExpenseStatus({ status: id }))
            : undefined
        }
      />
    }
  >
    {View.text("")}
  </CardActions>
);

const viewExpenseEditor = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  route: Extract<Route, { _tag: "Expense" | "ExpenseNew" | "Expenses" }>,
  loadedExpense: ExpenseViewRecord | undefined,
  ed: ExpenseEditorDraft,
): Markup => {
  const preview = computeExpensePreview(ed);

  return (
    <Page>
      <PageHeader
        title={expenseEditorTitle(ed, tr)}
        eyebrow={
          route._tag === "Expenses" ? (
            <Button
              label={tLocal(ctx.locale, "backToList")}
              disabled={ed.autosave.status._tag === "Dirty" || ed.autosave.status._tag === "Saving"}
              onClick={send(Message.ClosePending())}
            />
          ) : (
            <LinkButton
              label={tLocal(ctx.locale, "backToList")}
              href={href({ _tag: "Expenses", ws: route.ws, query: {} })}
              variant={"ghost"}
              small={true}
            />
          )
        }
        actions={[
          <AutosaveStatus
            locale={ctx.locale}
            state={ed.autosave}
            onRetry={send(Message.ClickedRetryAutosave())}
            onReload={send(Message.ClickedReloadAutosave())}
          />,
        ]}
      />
      {PendingBadge({
        edits: Arr.filter(model.pending, (r) => r.id === ed.id),
        ...pendingLabels(ctx.locale),
      })}
      <div
        data-slot={"expense-split"}
        class={
          "grid grid-cols-1 items-start gap-5 @split:grid-cols-[minmax(280px,0.95fr)_minmax(0,1.35fr)]"
        }
      >
        {renderAttachmentViewer(send, ctx, model, loadedExpense, writable)}
        <form
          class={ui.stack}
          use={(element) => {
            const withSubmit = element.on("submit", send(Message.BlurredEditor()), {
              preventDefault: true,
            });
            return ed.id === null
              ? withSubmit
              : withSubmit.on("focusout", send(Message.BlurredEditor()));
          }}
        >
          {ed.error !== null && (
            <div key={"expense-error"}>
              <Banner text={ed.error} tone={"error"} />
            </div>
          )}
          {ed.aresError !== null && (
            <div key={"expense-ares-error"}>
              <Banner text={ed.aresError} tone={"error"} />
            </div>
          )}
          <div key={"expense-supplier"}>{viewExpenseSupplierForm(ctx, send, tr, ed)}</div>
          <div key={"expense-details"}>{viewExpenseDetailsForm(ctx, send, tr, ed, preview)}</div>
        </form>
      </div>
    </Page>
  );
};

const viewExpenseDetailCards = (
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  loadedExpense: ExpenseViewRecord,
  payments: ReadonlyArray<PaymentRecord>,
): Markup => (
  <div class={ui.stack}>
    <Card>
      <CardTitle title={tr.t("expenses.editor.title")} />
      <Dl
        rows={[
          [tr.t("expenses.editor.supplier"), loadedExpense.supplier?.name ?? "—"],
          [
            tr.t("common.field.ico"),
            loadedExpense.supplier?.ico !== null && loadedExpense.supplier?.ico !== undefined ? (
              <Mono value={loadedExpense.supplier.ico} />
            ) : (
              "—"
            ),
          ],
          [
            tr.t("expenses.editor.number"),
            loadedExpense.supplierDocumentNumber !== null ? (
              <Mono value={loadedExpense.supplierDocumentNumber} />
            ) : (
              "—"
            ),
          ],
          [
            tr.t("expenses.detail.variableSymbol"),
            loadedExpense.variableSymbol !== null && loadedExpense.variableSymbol !== undefined ? (
              <Mono value={loadedExpense.variableSymbol} />
            ) : (
              "—"
            ),
          ],
          [tr.t("expenses.editor.issueDate"), dateText(ctx.locale, loadedExpense.issuedOn)],
          [
            tr.t("expenses.editor.taxableSupplyDate"),
            dateText(ctx.locale, loadedExpense.taxableSupplyOn),
          ],
          [tr.t("expenses.editor.dueDate"), dateText(ctx.locale, loadedExpense.dueOn)],
          [
            tr.t("expenses.editor.gross"),
            loadedExpense.total !== null && loadedExpense.currency !== null ? (
              <strong>{moneyText(ctx.locale, loadedExpense.total, loadedExpense.currency)}</strong>
            ) : (
              "—"
            ),
          ],
          ...(loadedExpense.totalCzk !== null && loadedExpense.currency !== "CZK"
            ? [["CZK", moneyText(ctx.locale, loadedExpense.totalCzk, "CZK")] as const]
            : []),
          [
            tLocal(ctx.locale, "deductibleVat"),
            loadedExpense.deductibleVat !== null
              ? moneyText(
                  ctx.locale,
                  loadedExpense.deductibleVat.amount,
                  loadedExpense.deductibleVat.currency,
                )
              : "—",
          ],
          [tr.t("common.field.category"), loadedExpense.category ?? "—"],
          [
            tr.t("common.field.tags"),
            loadedExpense.tags.length > 0 ? Arr.join(loadedExpense.tags, ", ") : "—",
          ],
          [tr.t("common.field.note"), loadedExpense.note ?? "—"],
        ]}
      />
    </Card>
    <Card>
      <CardTitle
        title={tLocal(ctx.locale, "paymentsTitle")}
        actions={[
          <InfoTip
            id="kb-exp-payments-tip"
            label={tLocal(ctx.locale, "paymentsTitle")}
            text={tLocal(ctx.locale, "paymentsReopenTip")}
          />,
          ...(writable && loadedExpense.status === "complete"
            ? [
                <Button
                  label={tr.t("expenses.detail.partialPayment")}
                  small={true}
                  onClick={send(Message.OpenedPaymentDialog({ presetFull: false }))}
                />,
              ]
            : []),
        ]}
      />
      {payments.length === 0 ? (
        <p class={ui.muted}>{tLocal(ctx.locale, "paymentsEmpty")}</p>
      ) : (
        <Table<PaymentRecord>
          caption={tLocal(ctx.locale, "paymentsTitle")}
          rows={payments}
          rowKey={(p) => p.id}
          columns={[
            {
              header: tLocal(ctx.locale, "paidOn"),
              cell: (p) => dateText(ctx.locale, p.paidOn),
            },
            {
              header: tLocal(ctx.locale, "method"),
              cell: (p) => {
                const ws = ctx.workspace?.slug;
                const movementId = p.bankMovementId;
                return (
                  <div class={ui.row}>
                    <span>{enumLabel(tr, "paymentMethod", p.method)}</span>
                    {movementId !== null && movementId !== undefined && ws !== undefined && (
                      <a
                        class="inline-flex items-center gap-1 rounded-badge border border-primary/35 bg-primary-container/50 px-2 py-0.5 text-xs font-medium text-on-primary-container no-underline hover:underline"
                        href={href({
                          _tag: "BankMovement",
                          ws,
                          id: BankMovementId.make(movementId),
                        })}
                        data-testid={`expense-payment-movement-${p.id}`}
                      >
                        <Icon name="bankMovements" size={12} />
                        {tLocal(ctx.locale, "bankMovementChip")}
                        <Icon name="externalLink" size={12} />
                      </a>
                    )}
                  </div>
                );
              },
            },
            {
              header: tr.t("common.field.amount"),
              align: "end",
              numeric: true,
              cell: (p) => moneyText(ctx.locale, p.amount.amount, p.amount.currency),
            },
            {
              header: "",
              align: "end",
              cell: (p) =>
                writable ? (
                  <Button
                    label={tr.t("common.action.remove")}
                    variant={"ghost"}
                    small={true}
                    onClick={send(Message.RequestedRemovePayment({ id: p.id }))}
                  />
                ) : (
                  View.text("")
                ),
            },
          ]}
        />
      )}
    </Card>
  </div>
);

const viewExpensePaymentDialog = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup =>
  model.dialog._tag === "RecordPayment" ? (
    <Dialog
      id={"expense-payment-dialog"}
      title={tLocal(ctx.locale, "recordPaymentTitle")}
      onClose={send(Message.ClosedPaymentDialog())}
      body={[
        ...(model.dialog.error !== null
          ? [<Banner text={model.dialog.error} tone={"error"} />]
          : []),
        <TextField
          id={"pay-amount"}
          label={tr.t("common.field.amount")}
          value={model.dialog.amount}
          mono={true}
          onInput={(value) => send(Message.ChangedPaymentField({ field: "amount", value }))}
        />,
        <TextField
          id={"pay-date"}
          label={tLocal(ctx.locale, "paidOn")}
          type={"date"}
          value={model.dialog.paidOn}
          onInput={(value) => send(Message.ChangedPaymentField({ field: "paidOn", value }))}
        />,
        <SelectField
          id={"pay-method"}
          label={tLocal(ctx.locale, "method")}
          value={model.dialog.method}
          options={Arr.map(PAYMENT_METHODS, (pm) => ({
            value: pm,
            label: enumLabel(tr, "paymentMethod", pm),
          }))}
          onChange={(value) => send(Message.ChangedPaymentField({ field: "method", value }))}
        />,
        <TextField
          id={"pay-note"}
          label={tr.t("common.field.note")}
          value={model.dialog.note}
          onInput={(value) => send(Message.ChangedPaymentField({ field: "note", value }))}
        />,
      ]}
      actions={[
        <Button
          label={tr.t("common.action.cancel")}
          onClick={send(Message.ClosedPaymentDialog())}
        />,
        <Button
          label={tr.t("common.action.confirm")}
          variant={"primary"}
          busy={model.dialog.submitting}
          onClick={send(Message.SubmittedPayment())}
        />,
      ]}
    />
  ) : (
    View.text("")
  );

const viewRemoveExpensePaymentDialog = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup =>
  model.dialog._tag === "ConfirmRemovePayment" ? (
    <Dialog
      id={"expense-remove-payment-dialog"}
      title={tLocal(ctx.locale, "removePaymentTitle")}
      onClose={send(Message.CancelledRemovePayment())}
      alert={true}
      body={[
        <TextField
          id={"pay-remove-reason"}
          label={tLocal(ctx.locale, "removePaymentReason")}
          value={model.dialog.reason}
          onInput={(value) => send(Message.ChangedRemovePaymentReason({ value }))}
        />,
      ]}
      actions={[
        <Button
          label={tr.t("common.action.cancel")}
          onClick={send(Message.CancelledRemovePayment())}
        />,
        <Button
          label={tr.t("common.action.remove")}
          variant={"danger"}
          busy={model.dialog.busy}
          onClick={send(Message.ConfirmedRemovePayment())}
        />,
      ]}
    />
  ) : (
    View.text("")
  );

const viewExpenseDetail = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  route: Extract<Route, { _tag: "Expense" }>,
  loadedExpense: ExpenseViewRecord,
): Markup => {
  const payments = Remote.dataOf(model.payments) ?? [];

  return (
    <Page>
      <PageHeader
        title={
          loadedExpense.supplier?.name ??
          loadedExpense.supplierDocumentNumber ??
          tr.t("expenses.editor.title")
        }
        eyebrow={
          <LinkButton
            label={tLocal(ctx.locale, "backToList")}
            href={href({ _tag: "Expenses", ws: route.ws, query: {} })}
            variant={"ghost"}
            small={true}
          />
        }
        actions={
          writable
            ? [
                ...(loadedExpense.status === "complete" &&
                loadedExpense.payment.settlement !== "paid"
                  ? [
                      <Button
                        label={tr.t("expenses.detail.markPaid")}
                        variant={"primary"}
                        onClick={send(Message.OpenedPaymentDialog({ presetFull: true }))}
                      />,
                    ]
                  : []),
                <LinkButton
                  label={tr.t("common.action.edit")}
                  href={href({
                    _tag: "Expense",
                    ws: route.ws,
                    id: ExpenseId.make(loadedExpense.id),
                    mode: "edit",
                  })}
                />,
                <Button
                  disabled={Arr.some(model.pending, (r) => r.id === loadedExpense.id)}
                  label={tr.t("common.action.delete")}
                  variant={"danger"}
                  onClick={send(Message.RequestedRemove())}
                />,
              ]
            : [<Badge label={tLocal(ctx.locale, "readOnlyBadge")} tone={"outline"} />]
        }
      />
      {Arr.map(
        Arr.filter(model.pending, (r) => r.id === loadedExpense.id),
        (row) => viewPendingExpense(row, ctx, send, tr, false),
      )}
      <div class={ui.row}>
        <Badge
          label={enumLabel(tr, "expenseStatus", loadedExpense.status)}
          tone={loadedExpense.status === "complete" ? "paid" : "proforma"}
        />
        <Badge
          label={enumLabel(tr, "settlement", loadedExpense.payment.settlement)}
          tone={settlementTone(loadedExpense.payment.settlement)}
        />
      </div>
      <div
        data-slot={"expense-split"}
        class={
          "grid grid-cols-1 items-start gap-5 @split:grid-cols-[minmax(280px,0.95fr)_minmax(0,1.35fr)]"
        }
      >
        {renderAttachmentViewer(send, ctx, model, loadedExpense, writable)}
        {viewExpenseDetailCards(ctx, send, tr, writable, loadedExpense, payments)}
      </div>
      {model.dialog._tag === "ConfirmDetach" ? (
        <Dialog
          id={"expense-detach-dialog"}
          title={tr.t("expenses.attachmentViewer.detachTitle")}
          onClose={send(Message.CancelledDetach())}
          alert={true}
          body={[<p>{tr.t("expenses.attachmentViewer.detach")}</p>]}
          actions={[
            <Button
              label={tr.t("common.action.cancel")}
              onClick={send(Message.CancelledDetach())}
            />,
            <Button
              label={tr.t("common.action.remove")}
              variant={"danger"}
              busy={model.dialog.busy}
              onClick={send(Message.ConfirmedDetach())}
            />,
          ]}
        />
      ) : (
        View.text("")
      )}
      {model.dialog._tag === "ConfirmRemove" ? (
        <Dialog
          id={"expense-remove-dialog"}
          title={tr.t("expenses.detail.removeTitle")}
          onClose={send(Message.CancelledRemove())}
          alert={true}
          body={[<p>{tr.t("expenses.detail.removeBody")}</p>]}
          actions={[
            <Button
              label={tr.t("common.action.cancel")}
              onClick={send(Message.CancelledRemove())}
            />,
            <Button
              label={tr.t("common.action.delete")}
              variant={"danger"}
              busy={model.dialog.busy}
              onClick={send(Message.ConfirmedRemove())}
            />,
          ]}
        />
      ) : (
        View.text("")
      )}
      {viewExpensePaymentDialog(model, ctx, send, tr)}
      {viewRemoveExpensePaymentDialog(model, ctx, send, tr)}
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

  // --- Screen 13: Expenses List ---
  if (route._tag === "Expenses")
    return writable && model.editor !== null
      ? viewExpenseEditor(model, ctx, send, tr, false, route, undefined, model.editor)
      : viewExpenseList(model, ctx, send, tr, writable, route);

  // --- Screen 13: Quick Capture ---
  if (route._tag === "ExpenseCapture") return viewExpenseCapture(model, ctx, send, tr, route);

  // --- Screen 14: Expense Editor / Detail ---
  const loadedExpense = Remote.dataOf(model.detail);
  if (route._tag === "ExpenseNew") {
    return model.editor !== null && writable ? (
      viewExpenseEditor(model, ctx, send, tr, writable, route, loadedExpense, model.editor)
    ) : (
      <Page>
        <PageHeader title={tr.t("expenses.editor.title")} />
      </Page>
    );
  }
  if (route.mode === "edit" && model.editor !== null && writable)
    return viewExpenseEditor(model, ctx, send, tr, writable, route, loadedExpense, model.editor);

  if (model.detail._tag === "Loading" || model.detail._tag === "Idle") {
    const isEdit = route.mode === "edit" && writable;
    return (
      <Page>
        <SkeletonPageHeader
          eyebrow={
            <LinkButton
              label={tLocal(ctx.locale, "backToList")}
              href={href({ _tag: "Expenses", ws: route.ws, query: {} })}
              variant={"ghost"}
              small={true}
            />
          }
          titleWidth="13rem"
          actionWidths={expenseSkeletonActionWidths(isEdit, writable)}
        />
        {!isEdit && (
          <div class={ui.row}>
            <Skeleton width="5rem" height="1.25rem" />
            <Skeleton width="5.5rem" height="1.25rem" />
          </div>
        )}
        <SkeletonExpenseSplit
          attachmentTitle={tr.t("expenses.detail.attachments")}
          supplierTitle={tr.t("expenses.editor.supplier")}
          detailsTitle={tr.t("expenses.editor.title")}
          paymentsTitle={isEdit ? undefined : tLocal(ctx.locale, "paymentsTitle")}
          editMode={isEdit}
        />
      </Page>
    );
  }

  if (model.detail._tag === "Failed") {
    return (
      <Page>
        <PageHeader title={tr.t("expenses.editor.title")} />
        <Banner
          text={textOf(tr, model.detail.failure.text)}
          tone={"error"}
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

  // Detail (read-only / accountant view)
  if (loadedExpense === undefined)
    return (
      <Page>
        <PageHeader title={tr.t("expenses.editor.title")} />
      </Page>
    );
  return viewExpenseDetail(model, ctx, send, tr, writable, route, loadedExpense);
});
