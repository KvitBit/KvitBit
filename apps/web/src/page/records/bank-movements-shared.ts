/**
 * Shared schemas, normalizers, copy table, and pure helpers for Bank Movements (ADR-0015).
 * Kept private inside `src/page/records/` so the page module stays modular and low-complexity.
 */
import { UiSchema } from "@effect/ui";
import {
  type BankMovementAllocationInput,
  type BankMovementAllocationView,
  type BankMovementCandidateView,
  BankMovementDirection,
  BankMovementReviewReason,
  BankMovementStatus,
  type BankMovementSummary,
  type BankMovementView,
  BankProvider,
  CurrencyCode,
  DocumentId,
  DocumentKind,
  ExpenseId,
  type Money,
  type PossibleDuplicatePaymentView,
} from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { Failure } from "../../app/api";
import { type Copy, copy, isLocaleFirst } from "../../app/i18n";
import { RouteCases } from "../../app/page";
import type { Locale } from "../../app/prefs";
import * as Remote from "../../app/remote";
import { formatDecimalFixed, parseUserDecimal } from "./shared.etsx";

// --- 6-locale web-only copy ----------------------------------------------------------------------

const BM_COPY_TABLE = {
  cs: {
    listTip:
      "Detekováno z Bank Mail Feedů. Přesné shody variabilního symbolu se propíšou automaticky; nejednoznačné nebo nespárované pohyby čekají zde.",
    feedsButton: "Zdroje",
    backToList: "Zpět na pohyby",
    allAccounts: "Všechny účty",
    allDirections: "Vše",
    leftAmount: "Zbývá {amount}",
    linkedLegend: "Spárováno {amount}",
    stagedLegend: "Připraveno {amount}",
    ignoredLegend: "Ignorováno {amount}",
    remainingLegend: "Zbývá {amount}",
    openAction: "Detail",
    reviewAction: "Zkontrolovat",
    allocateAction: "Spárovat",
    allocationsTip:
      "Odebráním spárované platby se její částka vrátí ke spárování (blokováno u záloh s daňovým dokladem bez dobropisu).",
    ignoreRemainderTip:
      "Uzavře zbývající částku, takže pohyb přejde do stavu Spárováno; kdykoliv lze znovu otevřít.",
    duplicateTip:
      "Ručně zapsaná platba se stejnou částkou už existuje (±2 dny). Ignorujte tento pohyb, nebo jej přesto spárujte.",
    bankMovementBox: "Bankovní pohyb",
    existingPaymentBox: "Existující ruční platba",
    recordAnyway: "Přesto spárovat",
    ignoreDuplicate: "Ignorovat duplikát",
    searchTargetIn: "Přidat fakturu nebo zálohu (číslo, VS, kontakt)…",
    searchTargetOut: "Přidat náklad (dodavatel, číslo, VS)…",
    suggestedBadge: "Návrh",
    duePrefix: "Zbývá {amount}",
    addTarget: "Přidat",
    stagedTitle: "Nové párování",
    invalidAmount: "Zadejte kladnou částku pro každý cíl.",
    exceedsRemaining: "Součet překračuje zbývající částku {remaining}.",
    removePaymentTitle: "Odebrat spárovanou platbu?",
    removePaymentReason: "Důvod odebrání",
    paymentRemoved: "Platba odebrána a pohyb aktualizován.",
    noMatches: "Žádné odpovídající záznamy.",
    ksSsLabel: "KS / SS",
    pendingSyncRetry: "Zkusit znovu",
  },
  en: {
    listTip:
      "Detected via Bank Mail Feeds. Exact Variable Symbol matches auto-record; ambiguous or unmatched movements queue here.",
    feedsButton: "Feeds",
    backToList: "Back to movements",
    allAccounts: "All accounts",
    allDirections: "All",
    leftAmount: "{amount} left",
    linkedLegend: "{amount} linked",
    stagedLegend: "{amount} staged",
    ignoredLegend: "{amount} ignored",
    remainingLegend: "{amount} left",
    openAction: "Open",
    reviewAction: "Review",
    allocateAction: "Allocate",
    allocationsTip:
      "Removing a linked payment reopens its amount here (blocked if a Proforma Payment Tax Document is not yet credited).",
    ignoreRemainderTip:
      "Closes the unallocated remainder so this movement is marked Matched; can be reopened anytime.",
    duplicateTip:
      "A manual payment with the same amount exists within ±2 days. Ignore this movement if already recorded, or allocate anyway.",
    bankMovementBox: "Bank movement",
    existingPaymentBox: "Existing manual payment",
    recordAnyway: "Allocate anyway",
    ignoreDuplicate: "Ignore duplicate",
    searchTargetIn: "Add invoice or proforma by number, VS, or contact…",
    searchTargetOut: "Add expense by supplier, number, or VS…",
    suggestedBadge: "Suggested",
    duePrefix: "Due {amount}",
    addTarget: "Add",
    stagedTitle: "New allocations",
    invalidAmount: "Enter a positive amount for every target.",
    exceedsRemaining: "Staged total exceeds remaining {remaining}.",
    removePaymentTitle: "Remove linked payment?",
    removePaymentReason: "Reason for removal",
    paymentRemoved: "Payment removed and movement updated.",
    noMatches: "No matching records.",
    ksSsLabel: "KS / SS",
    pendingSyncRetry: "Retry",
  },
  pl: {
    listTip:
      "Wykryte przez Bank Mail Feed. Dokładne dopasowania symbolu zmiennego zapisują się automatycznie; pozostałe trafiają tutaj.",
    feedsButton: "Źródła",
    backToList: "Wróć do operacji",
    allAccounts: "Wszystkie rachunki",
    allDirections: "Wszystkie",
    leftAmount: "Pozostało {amount}",
    linkedLegend: "Powiązano {amount}",
    stagedLegend: "Przygotowano {amount}",
    ignoredLegend: "Zignorowano {amount}",
    remainingLegend: "Pozostało {amount}",
    openAction: "Otwórz",
    reviewAction: "Sprawdź",
    allocateAction: "Przypisz",
    allocationsTip: "Usunięcie powiązanej płatności przywraca jej kwotę do przypisania.",
    ignoreRemainderTip:
      "Zamyka nieprzypisaną resztę i oznacza operację jako dopasowaną; można ją ponownie otworzyć.",
    duplicateTip:
      "Ręczna płatność na tę samą kwotę już istnieje (±2 dni). Zignoruj operację lub przypisz mimo to.",
    bankMovementBox: "Operacja bankowa",
    existingPaymentBox: "Istniejąca płatność ręczna",
    recordAnyway: "Przypisz mimo to",
    ignoreDuplicate: "Zignoruj duplikat",
    searchTargetIn: "Dodaj fakturę lub proformę (numer, VS, kontakt)…",
    searchTargetOut: "Dodaj wydatek (dostawca, numer, VS)…",
    suggestedBadge: "Sugestia",
    duePrefix: "Pozostało {amount}",
    addTarget: "Dodaj",
    stagedTitle: "Nowe przypisania",
    invalidAmount: "Podaj dodatnią kwotę dla każdego celu.",
    exceedsRemaining: "Suma przekracza pozostałą kwotę {remaining}.",
    removePaymentTitle: "Usunąć powiązaną płatność?",
    removePaymentReason: "Powód usunięcia",
    paymentRemoved: "Płatność usunięta, operacja zaktualizowana.",
    noMatches: "Brak pasujących rekordów.",
    ksSsLabel: "KS / SS",
    pendingSyncRetry: "Spróbuj ponownie",
  },
  sk: {
    listTip:
      "Detegované cez Bank Mail Feed. Presné zhody variabilného symbolu sa zapíšu automaticky; ostatné pohyby čakajú tu.",
    feedsButton: "Zdroje",
    backToList: "Späť na pohyby",
    allAccounts: "Všetky účty",
    allDirections: "Všetko",
    leftAmount: "Zostáva {amount}",
    linkedLegend: "Spárované {amount}",
    stagedLegend: "Pripravené {amount}",
    ignoredLegend: "Ignorované {amount}",
    remainingLegend: "Zostáva {amount}",
    openAction: "Detail",
    reviewAction: "Skontrolovať",
    allocateAction: "Spárovať",
    allocationsTip: "Odobratím spárovanej platby sa jej suma vráti na spárovanie.",
    ignoreRemainderTip:
      "Uzavrie zvyšnú sumu a označí pohyb ako Spárovaný; kedykoľvek ho možno znova otvoriť.",
    duplicateTip:
      "Ručná platba s rovnakou sumou už existuje (±2 dni). Ignorujte tento pohyb alebo ho napriek tomu spárujte.",
    bankMovementBox: "Bankový pohyb",
    existingPaymentBox: "Existujúca ručná platba",
    recordAnyway: "Spárovať napriek tomu",
    ignoreDuplicate: "Ignorovať duplikát",
    searchTargetIn: "Pridať faktúru alebo zálohu (číslo, VS, kontakt)…",
    searchTargetOut: "Pridať náklad (dodávateľ, číslo, VS)…",
    suggestedBadge: "Návrh",
    duePrefix: "Zostáva {amount}",
    addTarget: "Pridať",
    stagedTitle: "Nové párovanie",
    invalidAmount: "Zadajte kladnú sumu pre každý cieľ.",
    exceedsRemaining: "Súčet presahuje zvyšnú sumu {remaining}.",
    removePaymentTitle: "Odobrať spárovanú platbu?",
    removePaymentReason: "Dôvod odobratia",
    paymentRemoved: "Platba odobraná a pohyb aktualizovaný.",
    noMatches: "Žiadne zodpovedajúce záznamy.",
    ksSsLabel: "KS / SS",
    pendingSyncRetry: "Skúsiť znova",
  },
  uk: {
    listTip:
      "Виявлено через Bank Mail Feed. Точні збіги варіабельного символу записуються автоматично; інші операції очікують тут.",
    feedsButton: "Джерела",
    backToList: "Назад до операцій",
    allAccounts: "Усі рахунки",
    allDirections: "Усі",
    leftAmount: "Залишок {amount}",
    linkedLegend: "Прив’язано {amount}",
    stagedLegend: "Підготовлено {amount}",
    ignoredLegend: "Проігноровано {amount}",
    remainingLegend: "Залишок {amount}",
    openAction: "Відкрити",
    reviewAction: "Перевірити",
    allocateAction: "Розподілити",
    allocationsTip: "Видалення прив’язаного платежу повертає його суму до розподілу.",
    ignoreRemainderTip:
      "Закриває нерозподілений залишок і позначає операцію як зіставлену; можна відкрити знову.",
    duplicateTip:
      "Ручний платіж на таку ж суму вже існує (±2 дні). Проігноруйте операцію або розподіліть усе одно.",
    bankMovementBox: "Банківська операція",
    existingPaymentBox: "Наявний ручний платіж",
    recordAnyway: "Розподілити все одно",
    ignoreDuplicate: "Ігнорувати дублікат",
    searchTargetIn: "Додати рахунок або проформу (номер, VS, контакт)…",
    searchTargetOut: "Додати витрату (постачальник, номер, VS)…",
    suggestedBadge: "Пропозиція",
    duePrefix: "Борг {amount}",
    addTarget: "Додати",
    stagedTitle: "Новий розподіл",
    invalidAmount: "Введіть додатну суму для кожної цілі.",
    exceedsRemaining: "Сума перевищує залишок {remaining}.",
    removePaymentTitle: "Видалити прив’язаний платіж?",
    removePaymentReason: "Причина видалення",
    paymentRemoved: "Платіж видалено, операцію оновлено.",
    noMatches: "Відповідних записів не знайдено.",
    ksSsLabel: "KS / SS",
    pendingSyncRetry: "Повторити",
  },
  vi: {
    listTip:
      "Phát hiện qua Bank Mail Feed. Khớp chính xác mã VS sẽ tự động ghi nhận; các giao dịch cần xem xét sẽ hiển thị tại đây.",
    feedsButton: "Nguồn",
    backToList: "Quay lại giao dịch",
    allAccounts: "Tất cả tài khoản",
    allDirections: "Tất cả",
    leftAmount: "Còn lại {amount}",
    linkedLegend: "Đã liên kết {amount}",
    stagedLegend: "Đang chọn {amount}",
    ignoredLegend: "Đã bỏ qua {amount}",
    remainingLegend: "Còn lại {amount}",
    openAction: "Mở",
    reviewAction: "Xem xét",
    allocateAction: "Phân bổ",
    allocationsTip: "Xóa khoản thanh toán đã liên kết sẽ mở lại số tiền đó tại đây.",
    ignoreRemainderTip:
      "Đóng phần tiền chưa phân bổ để đánh dấu giao dịch là Đã khớp; có thể mở lại bất cứ lúc nào.",
    duplicateTip:
      "Đã có khoản thanh toán thủ công cùng số tiền trong vòng ±2 ngày. Bỏ qua giao dịch này hoặc vẫn phân bổ.",
    bankMovementBox: "Giao dịch ngân hàng",
    existingPaymentBox: "Thanh toán thủ công hiện có",
    recordAnyway: "Vẫn phân bổ",
    ignoreDuplicate: "Bỏ qua bản trùng",
    searchTargetIn: "Thêm hóa đơn theo số, VS hoặc liên hệ…",
    searchTargetOut: "Thêm chi phí theo nhà cung cấp, số hoặc VS…",
    suggestedBadge: "Gợi ý",
    duePrefix: "Còn nợ {amount}",
    addTarget: "Thêm",
    stagedTitle: "Phân bổ mới",
    invalidAmount: "Nhập số tiền dương cho mỗi mục.",
    exceedsRemaining: "Tổng phân bổ vượt quá số tiền còn lại {remaining}.",
    removePaymentTitle: "Xóa thanh toán đã liên kết?",
    removePaymentReason: "Lý do xóa",
    paymentRemoved: "Đã xóa thanh toán và cập nhật giao dịch.",
    noMatches: "Không có bản ghi phù hợp.",
    ksSsLabel: "KS / SS",
    pendingSyncRetry: "Thử lại",
  },
} as const satisfies Copy<string>;

type BankMovementCopyKey = keyof typeof BM_COPY_TABLE.en;
type CopyParams = Readonly<Record<string, string | number>>;

export const bmCopy: {
  (key: BankMovementCopyKey, params?: CopyParams): (locale: Locale) => string;
  (locale: Locale, key: BankMovementCopyKey, params?: CopyParams): string;
} = Fn.dual(isLocaleFirst, copy<BankMovementCopyKey>(BM_COPY_TABLE));

// --- JSON-safe Schemas for SSR-serializable Model ------------------------------------------------

const MoneyRec = Schema.Struct({
  amount: Schema.String,
  currency: Schema.String,
});
export type MoneyRec = typeof MoneyRec.Type;

export const BankAccountOption = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  currency: Schema.String,
});
export type BankAccountOption = typeof BankAccountOption.Type;

export const BankMovementSummaryRec = Schema.Struct({
  id: Schema.String,
  bankAccountId: Schema.String,
  bankProvider: BankProvider,
  direction: BankMovementDirection,
  amount: MoneyRec,
  allocatedAmount: MoneyRec,
  ignoredAmount: MoneyRec,
  remainingAmount: MoneyRec,
  bookedOn: Schema.String,
  variableSymbol: Schema.NullOr(Schema.String),
  counterpartyAccount: Schema.NullOr(Schema.String),
  counterpartyName: Schema.NullOr(Schema.String),
  message: Schema.NullOr(Schema.String),
  status: BankMovementStatus,
  reviewReason: Schema.NullOr(BankMovementReviewReason),
  linkedCount: Schema.Int,
  primaryTargetLabel: Schema.NullOr(Schema.String),
  revision: Schema.Int,
});
export type BankMovementSummaryRec = typeof BankMovementSummaryRec.Type;

export const AllocationRec = Schema.Struct({
  paymentId: Schema.String,
  targetKind: Schema.Literals(["document", "expense"]),
  targetId: Schema.String,
  targetLabel: Schema.NullOr(Schema.String),
  documentKind: Schema.NullOr(DocumentKind),
  counterpartyName: Schema.NullOr(Schema.String),
  amount: MoneyRec,
  paidOn: Schema.String,
  taxDocumentId: Schema.NullOr(Schema.String),
});
export type AllocationRec = typeof AllocationRec.Type;

export const CandidateRec = Schema.Struct({
  targetKind: Schema.Literals(["document", "expense"]),
  targetId: Schema.String,
  label: Schema.NullOr(Schema.String),
  documentKind: Schema.NullOr(DocumentKind),
  counterpartyName: Schema.NullOr(Schema.String),
  variableSymbol: Schema.NullOr(Schema.String),
  total: MoneyRec,
  outstanding: MoneyRec,
  dueOn: Schema.NullOr(Schema.String),
  reason: Schema.Literals([
    "exact_vs",
    "supplier_number",
    "amount_match",
    "possible_duplicate_target",
  ]),
});
export type CandidateRec = typeof CandidateRec.Type;

export const PossibleDuplicateRec = Schema.Struct({
  paymentId: Schema.String,
  targetKind: Schema.Literals(["document", "expense"]),
  targetId: Schema.String,
  targetLabel: Schema.NullOr(Schema.String),
  amount: MoneyRec,
  paidOn: Schema.String,
  method: Schema.String,
});
export type PossibleDuplicateRec = typeof PossibleDuplicateRec.Type;

export const BankMovementViewRec = Schema.Struct({
  ...BankMovementSummaryRec.fields,
  constantSymbol: Schema.NullOr(Schema.String),
  specificSymbol: Schema.NullOr(Schema.String),
  providerRef: Schema.NullOr(Schema.String),
  ignoreReason: Schema.NullOr(Schema.String),
  allocations: Schema.Array(AllocationRec),
  candidates: Schema.Array(CandidateRec),
  possibleDuplicate: Schema.NullOr(PossibleDuplicateRec),
});
export type BankMovementViewRec = typeof BankMovementViewRec.Type;

export const StagedAllocationRow = Schema.Struct({
  targetKind: Schema.Literals(["document", "expense"]),
  targetId: Schema.String,
  label: Schema.String,
  sublabel: Schema.NullOr(Schema.String),
  amount: Schema.String,
  note: Schema.String,
});
export type StagedAllocationRow = typeof StagedAllocationRow.Type;

export const SearchTargetOption = Schema.Struct({
  targetKind: Schema.Literals(["document", "expense"]),
  targetId: Schema.String,
  label: Schema.String,
  sublabel: Schema.NullOr(Schema.String),
  suggestedAmount: Schema.String,
  currency: Schema.String,
});
export type SearchTargetOption = typeof SearchTargetOption.Type;

export const Route = Schema.Union([RouteCases.BankMovements, RouteCases.BankMovement]);
export type Route = typeof Route.Type;

const IgnoreDialogMode = Schema.Literals(["ignore", "ignoreRemainder"]);
export type IgnoreDialogMode = typeof IgnoreDialogMode.Type;

const RemovePaymentTarget = Schema.Struct({
  paymentId: Schema.String,
  targetKind: Schema.Literals(["document", "expense"]),
  targetId: Schema.String,
  reason: Schema.String,
});

export const Model = Schema.Struct({
  route: Route,
  searchInput: Schema.String,
  accounts: BankAccountOption.pipe(Schema.Array, Remote.remoteSchema),
  list: BankMovementSummaryRec.pipe(Schema.Array, Remote.remoteSchema),
  detail: Remote.remoteSchema(BankMovementViewRec),
  staged: Schema.Array(StagedAllocationRow),
  allocateKey: Schema.String,
  allocating: Schema.Boolean,
  allocationError: Schema.NullOr(Schema.String),
  targetSearch: Schema.String,
  targetResults: SearchTargetOption.pipe(Schema.Array, Remote.remoteSchema),
  ignoreDialog: Schema.NullOr(
    Schema.Struct({
      mode: IgnoreDialogMode,
      reason: Schema.String,
    }),
  ),
  mutating: Schema.Boolean,
  removePayment: Schema.NullOr(RemovePaymentTarget),
  actionFailure: Schema.NullOr(Failure),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  LoadedAccounts: { seq: Remote.Seq, items: Schema.Array(BankAccountOption) },
  FailedAccounts: { seq: Remote.Seq, failure: Failure },
  LoadedList: { seq: Remote.Seq, items: Schema.Array(BankMovementSummaryRec) },
  FailedList: { seq: Remote.Seq, failure: Failure },
  ClickedRetryList: {},
  ChangedSearchInput: { value: Schema.String },
  SubmittedSearch: {},
  ClearedSearch: {},
  SelectedStatusFilter: { status: Schema.NullOr(BankMovementStatus) },
  SelectedDirectionFilter: { direction: Schema.NullOr(BankMovementDirection) },
  SelectedAccountFilter: { bankAccountId: Schema.NullOr(Schema.String) },
  CacheChanged: {},

  LoadedDetail: { seq: Remote.Seq, movement: BankMovementViewRec },
  FailedDetail: { seq: Remote.Seq, failure: Failure },
  ClickedRetryDetail: {},

  ChangedTargetSearch: { value: Schema.String },
  SubmittedTargetSearch: {},
  LoadedTargetResults: { seq: Remote.Seq, items: Schema.Array(SearchTargetOption) },
  FailedTargetResults: { seq: Remote.Seq, failure: Failure },

  AddedStagedTarget: {
    targetKind: Schema.Literals(["document", "expense"]),
    targetId: Schema.String,
    label: Schema.String,
    sublabel: Schema.NullOr(Schema.String),
    suggestedAmount: Schema.String,
  },
  ChangedStagedAmount: { index: Schema.Int, value: Schema.String },
  ChangedStagedNote: { index: Schema.Int, value: Schema.String },
  RemovedStagedTarget: { index: Schema.Int },
  ClickedAllocate: {},
  AllocatedMovement: { movement: BankMovementViewRec },
  FailedAllocate: { failure: Failure },

  OpenedIgnoreDialog: { mode: IgnoreDialogMode },
  ChangedIgnoreReason: { value: Schema.String },
  ClosedIgnoreDialog: {},
  ConfirmedIgnore: {},
  ClickedReopen: {},
  UpdatedMovement: {
    movement: BankMovementViewRec,
    kind: Schema.Literals(["ignored", "ignoredRemainder", "reopened"]),
  },
  FailedMovementAction: { failure: Failure },

  RequestedRemovePayment: {
    paymentId: Schema.String,
    targetKind: Schema.Literals(["document", "expense"]),
    targetId: Schema.String,
  },
  ChangedRemovePaymentReason: { value: Schema.String },
  CancelledRemovePayment: {},
  ConfirmedRemovePayment: {},
  RemovedPayment: {},
});
export type Message = typeof Message.Type;

// --- Normalizers ---------------------------------------------------------------------------------

const moneyRec = (m: Money): MoneyRec => ({
  amount: m.amount.pipe(BigDecimal.normalize, BigDecimal.format),
  currency: m.currency,
});

export const normalizeMovementSummary = (raw: BankMovementSummary): BankMovementSummaryRec => ({
  id: raw.id,
  bankAccountId: raw.bankAccountId,
  bankProvider: raw.bankProvider,
  direction: raw.direction,
  amount: moneyRec(raw.amount),
  allocatedAmount: moneyRec(raw.allocatedAmount),
  ignoredAmount: moneyRec(raw.ignoredAmount),
  remainingAmount: moneyRec(raw.remainingAmount),
  bookedOn: raw.bookedOn,
  variableSymbol: raw.variableSymbol,
  counterpartyAccount: raw.counterpartyAccount,
  counterpartyName: raw.counterpartyName,
  message: raw.message,
  status: raw.status,
  reviewReason: raw.reviewReason,
  linkedCount: raw.linkedCount,
  primaryTargetLabel: raw.primaryTargetLabel,
  revision: raw.revision,
});

const normalizeAllocation = (a: BankMovementAllocationView): AllocationRec => ({
  paymentId: a.paymentId,
  targetKind: a.targetKind,
  targetId: a.targetId,
  targetLabel: a.targetLabel,
  documentKind: a.documentKind,
  counterpartyName: a.counterpartyName,
  amount: moneyRec(a.amount),
  paidOn: a.paidOn,
  taxDocumentId: a.taxDocumentId,
});

const normalizeCandidate = (c: BankMovementCandidateView): CandidateRec => ({
  targetKind: c.targetKind,
  targetId: c.targetId,
  label: c.label,
  documentKind: c.documentKind,
  counterpartyName: c.counterpartyName,
  variableSymbol: c.variableSymbol,
  total: moneyRec(c.total),
  outstanding: moneyRec(c.outstanding),
  dueOn: c.dueOn,
  reason: c.reason,
});

const normalizeDuplicate = (d: PossibleDuplicatePaymentView): PossibleDuplicateRec => ({
  paymentId: d.paymentId,
  targetKind: d.targetKind,
  targetId: d.targetId,
  targetLabel: d.targetLabel,
  amount: moneyRec(d.amount),
  paidOn: d.paidOn,
  method: d.method,
});

export const normalizeMovementView = (raw: BankMovementView): BankMovementViewRec => ({
  ...normalizeMovementSummary(raw),
  constantSymbol: raw.constantSymbol,
  specificSymbol: raw.specificSymbol,
  providerRef: raw.providerRef,
  ignoreReason: raw.ignoreReason,
  allocations: Arr.map(raw.allocations, normalizeAllocation),
  candidates: Arr.map(raw.candidates, normalizeCandidate),
  possibleDuplicate:
    raw.possibleDuplicate === null ? null : normalizeDuplicate(raw.possibleDuplicate),
});

// --- Pure allocation math helpers ----------------------------------------------------------------

export const parseAmountNumber = (value: string): number => {
  const parsed = parseUserDecimal(value);
  return parsed !== null && parsed > 0 ? parsed : 0;
};

export const sumStagedAmount = (rows: ReadonlyArray<StagedAllocationRow>): number =>
  Arr.reduce(rows, 0, (acc, row) => acc + parseAmountNumber(row.amount));

export const movementRemainingNumber = (m: BankMovementSummaryRec): number =>
  parseAmountNumber(m.remainingAmount.amount);

export const movementTotalNumber = (m: BankMovementSummaryRec): number =>
  parseAmountNumber(m.amount.amount);

export const suggestedStageAmount: {
  (
    staged: ReadonlyArray<StagedAllocationRow>,
    candidateAmount: string,
  ): (movement: BankMovementViewRec) => string;
  (
    movement: BankMovementViewRec,
    staged: ReadonlyArray<StagedAllocationRow>,
    candidateAmount: string,
  ): string;
} = Fn.dual(
  3,
  (
    movement: BankMovementViewRec,
    staged: ReadonlyArray<StagedAllocationRow>,
    candidateAmount: string,
  ): string => {
    const free = Math.max(0, movementRemainingNumber(movement) - sumStagedAmount(staged));
    const desired = parseAmountNumber(candidateAmount);
    let chosen = desired;
    if (desired > 0 && free > 0) chosen = Math.min(desired, free);
    else if (free > 0) chosen = free;
    return chosen > 0 ? formatDecimalFixed(chosen, 2) : "";
  },
);

export const proportionPercents: {
  (
    stagedTotal: number,
  ): (movement: BankMovementViewRec) => {
    readonly linked: number;
    readonly staged: number;
    readonly ignored: number;
    readonly remaining: number;
  };
  (
    movement: BankMovementViewRec,
    stagedTotal: number,
  ): {
    readonly linked: number;
    readonly staged: number;
    readonly ignored: number;
    readonly remaining: number;
  };
} = Fn.dual(
  2,
  (
    movement: BankMovementViewRec,
    stagedTotal: number,
  ): {
    readonly linked: number;
    readonly staged: number;
    readonly ignored: number;
    readonly remaining: number;
  } => {
    const total = movementTotalNumber(movement);
    if (total <= 0) return { linked: 0, staged: 0, ignored: 0, remaining: 0 };
    const linked = Math.min(
      100,
      (parseAmountNumber(movement.allocatedAmount.amount) / total) * 100,
    );
    const ignored = Math.min(
      100 - linked,
      (parseAmountNumber(movement.ignoredAmount.amount) / total) * 100,
    );
    const maxStaged = Math.max(0, 100 - linked - ignored);
    const staged = Math.min(maxStaged, (Math.max(0, stagedTotal) / total) * 100);
    const remaining = Math.max(0, 100 - linked - ignored - staged);
    return { linked, staged, ignored, remaining };
  },
);

export type BuiltAllocations =
  | {
      readonly _tag: "Ok";
      readonly allocations: readonly [
        BankMovementAllocationInput,
        ...BankMovementAllocationInput[],
      ];
    }
  | { readonly _tag: "InvalidAmount" }
  | { readonly _tag: "ExceedsRemaining" };

const buildOneAllocation = (
  row: StagedAllocationRow,
  currency: CurrencyCode,
): BankMovementAllocationInput | null => {
  const parsed = parseUserDecimal(row.amount);
  if (parsed === null || parsed <= 0) return null;
  const decimal = Option.getOrUndefined(BigDecimal.fromString(formatDecimalFixed(parsed, 2)));
  if (decimal === undefined) return null;
  const target =
    row.targetKind === "document"
      ? { document: DocumentId.make(row.targetId) }
      : { expense: ExpenseId.make(row.targetId) };
  const trimmedNote = Str.trim(row.note);
  return trimmedNote === ""
    ? { target, amount: { amount: decimal, currency } }
    : { target, amount: { amount: decimal, currency }, note: trimmedNote };
};

export const buildAllocationInputs: {
  (
    currency: string,
    remainingText: string,
  ): (rows: ReadonlyArray<StagedAllocationRow>) => BuiltAllocations;
  (
    rows: ReadonlyArray<StagedAllocationRow>,
    currency: string,
    remainingText: string,
  ): BuiltAllocations;
} = Fn.dual(
  3,
  (
    rows: ReadonlyArray<StagedAllocationRow>,
    currency: string,
    remainingText: string,
  ): BuiltAllocations => {
    if (rows.length === 0) return { _tag: "InvalidAmount" };
    const code = CurrencyCode.make(currency);
    const built: Array<BankMovementAllocationInput> = [];
    let sum = 0;
    for (const row of rows) {
      const item = buildOneAllocation(row, code);
      if (item === null) return { _tag: "InvalidAmount" };
      sum += parseAmountNumber(row.amount);
      built.push(item);
    }
    const remaining = parseAmountNumber(remainingText);
    if (sum > remaining + 0.0001) return { _tag: "ExceedsRemaining" };
    const [first, ...rest] = built;
    return first === undefined
      ? { _tag: "InvalidAmount" }
      : { _tag: "Ok", allocations: [first, ...rest] };
  },
);
