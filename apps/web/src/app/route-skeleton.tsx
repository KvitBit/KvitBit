/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { I18n, type ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import { SETTINGS_SECTIONS } from "../page/settings/state";
import type { Markup } from "../ui/html";
import { Card, CardTitle, Skeleton, type SkeletonHeader, SkeletonTable } from "../ui/kit";
import {
  SkeletonAuditList,
  SkeletonBarChart,
  SkeletonButton,
  SkeletonChecklistRows,
  SkeletonConsentCards,
  SkeletonContactDetail,
  SkeletonContactEditor,
  SkeletonDocList,
  SkeletonDocumentEditorForm,
  SkeletonDocumentEditorPreview,
  SkeletonDocumentPreview,
  SkeletonExpenseSplit,
  SkeletonField,
  SkeletonFieldGrid,
  SkeletonFilterBar,
  SkeletonKpi,
  SkeletonPageHeader,
  SkeletonTabs,
  SkeletonTemplateCards,
} from "../ui/skeletons";
import { ui } from "../ui/styles";
import { copy, textOf, translator } from "./i18n";
import type { PageContext, Route } from "./page";
import type { Locale } from "./prefs";

const text = copy({
  cs: {
    dashTitle: "Přehled",
    dashSubtitle: "Souhrn fakturace, peněžních toků a dokladů k vyřízení",
    kpiRevenue: "Tržby za období",
    kpiUnpaid: "Neuhrazeno",
    kpiOverdue: "Po splatnosti",
    kpiExpenses: "Náklady za období",
    cashflowTitle: "Peněžní toky (12 měsíců)",
    cashflowIn: "Příjmy",
    cashflowOut: "Výdaje",
    checklistTitle: "Nastavení pracovního prostoru",
    colKind: "Typ",
    colCategory: "Kategorie",
    colStatus: "Stav",
    colName: "Jméno",
    colRoles: "Role",
    colIds: "IČO / DIČ",
    colLocation: "Sídlo",
    colEmail: "E-mail",
    docTabPreview: "Náhled",
    docTabPayments: "Platby",
    docTabShare: "Sdílení",
    docTabHistory: "Historie",
    docDetails: "Souhrn",
    docRelated: "Související doklady",
    payDate: "Datum",
    payMethod: "Způsob",
    payAmount: "Částka",
    payNote: "Poznámka",
    payTaxDoc: "Daňový doklad",
    templatesSub: "Opakované faktury a automatické rozvrhy vystavování",
    tplTabTemplate: "Šablona",
    tplTabSchedule: "Rozvrh",
    tplTabRuns: "Historie",
    contactsSub: "Zákazníci a dodavatelé pracovního prostoru",
    contactIdentity: "Údaje kontaktu",
    contactAddress: "Adresa",
    priceListSub: "Opakovaně fakturované položky a služby",
    expensesSub: "Přijaté faktury, účtenky a výdaje pracovního prostoru",
    expenseAttachment: "Příloha",
    expenseSupplier: "Dodavatel",
    expenseDetails: "Údaje nákladu",
    expensePayments: "Úhrady",
    reportGroup: "Skupina",
    reportMonth: "Měsíc",
    reportNet: "Bez DPH",
    reportVat: "DPH",
    reportGross: "Celkem",
    reportDoc: "Doklad",
    reportCustomer: "Zákazník",
    reportAging: "Po splatnosti",
    reportDue: "Zbývá",
    reportDueCzk: "Zbývá (CZK)",
    reportVatRate: "Sazba DPH",
    reportVatBase: "Základ",
    reportVatTax: "DPH",
    reportVatSources: "Doklady",
    reportVatOutput: "DPH na výstupu",
    reportVatInput: "DPH na vstupu",
    moreTitle: "Další",
    moreWorkspace: "Pracovní prostor",
    moreSettings: "Nastavení pracovního prostoru",
    moreAccount: "Účet",
    accountProfile: "Profil",
    accountAppearance: "Vzhled",
    accountSecurity: "Zabezpečení",
    accountSessions: "Relace",
    accountDanger: "Smazat účet",
    stepPreview: "Náhled a vytvoření",
    scopeArea: "Oblast",
    scopeRead: "Čtení",
    scopeWrite: "Zápis",
  },
  en: {
    dashTitle: "Dashboard",
    dashSubtitle: "Summary of invoicing, cashflow, and items needing attention",
    kpiRevenue: "Revenue (period)",
    kpiUnpaid: "Unpaid",
    kpiOverdue: "Overdue",
    kpiExpenses: "Expenses (period)",
    cashflowTitle: "Cashflow (12 months)",
    cashflowIn: "Incoming",
    cashflowOut: "Outgoing",
    checklistTitle: "Workspace setup",
    colKind: "Kind",
    colCategory: "Category",
    colStatus: "Status",
    colName: "Name",
    colRoles: "Roles",
    colIds: "IČO / VAT ID",
    colLocation: "Location",
    colEmail: "Email",
    docTabPreview: "Preview",
    docTabPayments: "Payments",
    docTabShare: "Share",
    docTabHistory: "History",
    docDetails: "Details",
    docRelated: "Related documents",
    payDate: "Date",
    payMethod: "Method",
    payAmount: "Amount",
    payNote: "Note",
    payTaxDoc: "Tax document",
    templatesSub: "Reusable invoices and automatic recurring schedules",
    tplTabTemplate: "Template",
    tplTabSchedule: "Schedule",
    tplTabRuns: "History",
    contactsSub: "Customers and suppliers in this workspace",
    contactIdentity: "Contact details",
    contactAddress: "Address",
    priceListSub: "Reusable line items and services",
    expensesSub: "Incoming bills, receipts, and workspace expenses",
    expenseAttachment: "Attachment",
    expenseSupplier: "Supplier",
    expenseDetails: "Expense details",
    expensePayments: "Payments",
    reportGroup: "Group",
    reportMonth: "Month",
    reportNet: "Net",
    reportVat: "VAT",
    reportGross: "Gross",
    reportDoc: "Document",
    reportCustomer: "Customer",
    reportAging: "Aging",
    reportDue: "Outstanding",
    reportDueCzk: "Outstanding (CZK)",
    reportVatRate: "VAT rate",
    reportVatBase: "Base",
    reportVatTax: "VAT",
    reportVatSources: "Documents",
    reportVatOutput: "Output VAT",
    reportVatInput: "Input VAT",
    moreTitle: "More",
    moreWorkspace: "Workspace",
    moreSettings: "Workspace settings",
    moreAccount: "Account",
    accountProfile: "Profile",
    accountAppearance: "Appearance",
    accountSecurity: "Security",
    accountSessions: "Sessions",
    accountDanger: "Delete account",
    stepPreview: "Preview and create",
    scopeArea: "Area",
    scopeRead: "Read",
    scopeWrite: "Write",
  },
  pl: {
    dashTitle: "Pulpit",
    dashSubtitle:
      "Podsumowanie fakturowania, przepływów pieniężnych i dokumentów wymagających uwagi",
    kpiRevenue: "Przychody w okresie",
    kpiUnpaid: "Nieopłacone",
    kpiOverdue: "Po terminie",
    kpiExpenses: "Wydatki w okresie",
    cashflowTitle: "Przepływy pieniężne (12 miesięcy)",
    cashflowIn: "Wpływy",
    cashflowOut: "Wypływy",
    checklistTitle: "Konfiguracja przestrzeni roboczej",
    colKind: "Typ",
    colCategory: "Kategoria",
    colStatus: "Status",
    colName: "Nazwa",
    colRoles: "Role",
    colIds: "IČO / DIČ",
    colLocation: "Siedziba",
    colEmail: "E-mail",
    docTabPreview: "Podgląd",
    docTabPayments: "Płatności",
    docTabShare: "Udostępnianie",
    docTabHistory: "Historia",
    docDetails: "Szczegóły",
    docRelated: "Powiązane dokumenty",
    payDate: "Data",
    payMethod: "Metoda",
    payAmount: "Kwota",
    payNote: "Notatka",
    payTaxDoc: "Faktura zaliczkowa",
    templatesSub: "Faktury cykliczne i automatyczne harmonogramy wystawiania",
    tplTabTemplate: "Szablon",
    tplTabSchedule: "Harmonogram",
    tplTabRuns: "Historia",
    contactsSub: "Klienci i dostawcy w tej przestrzeni roboczej",
    contactIdentity: "Dane kontaktu",
    contactAddress: "Adres",
    priceListSub: "Pozycje i usługi fakturowane wielokrotnie",
    expensesSub: "Otrzymane faktury, paragony i wydatki przestrzeni roboczej",
    expenseAttachment: "Załącznik",
    expenseSupplier: "Dostawca",
    expenseDetails: "Dane wydatku",
    expensePayments: "Płatności",
    reportGroup: "Grupa",
    reportMonth: "Miesiąc",
    reportNet: "Netto",
    reportVat: "VAT",
    reportGross: "Brutto",
    reportDoc: "Dokument",
    reportCustomer: "Klient",
    reportAging: "Po terminie",
    reportDue: "Do zapłaty",
    reportDueCzk: "Do zapłaty (CZK)",
    reportVatRate: "Stawka VAT",
    reportVatBase: "Podstawa",
    reportVatTax: "VAT",
    reportVatSources: "Dokumenty",
    reportVatOutput: "VAT należny",
    reportVatInput: "VAT naliczony",
    moreTitle: "Więcej",
    moreWorkspace: "Przestrzeń robocza",
    moreSettings: "Ustawienia przestrzeni roboczej",
    moreAccount: "Konto",
    accountProfile: "Profil",
    accountAppearance: "Wygląd",
    accountSecurity: "Bezpieczeństwo",
    accountSessions: "Sesje",
    accountDanger: "Usuń konto",
    stepPreview: "Podgląd i utworzenie",
    scopeArea: "Obszar",
    scopeRead: "Odczyt",
    scopeWrite: "Zapis",
  },
  sk: {
    dashTitle: "Prehľad",
    dashSubtitle: "Súhrn fakturácie, peňažných tokov a dokladov na vybavenie",
    kpiRevenue: "Tržby za obdobie",
    kpiUnpaid: "Neuhradené",
    kpiOverdue: "Po splatnosti",
    kpiExpenses: "Náklady za obdobie",
    cashflowTitle: "Peňažné toky (12 mesiacov)",
    cashflowIn: "Príjmy",
    cashflowOut: "Výdavky",
    checklistTitle: "Nastavenie pracovného priestoru",
    colKind: "Typ",
    colCategory: "Kategória",
    colStatus: "Stav",
    colName: "Názov",
    colRoles: "Roly",
    colIds: "IČO / DIČ",
    colLocation: "Sídlo",
    colEmail: "E-mail",
    docTabPreview: "Náhľad",
    docTabPayments: "Platby",
    docTabShare: "Zdieľanie",
    docTabHistory: "História",
    docDetails: "Súhrn",
    docRelated: "Súvisiace doklady",
    payDate: "Dátum",
    payMethod: "Spôsob",
    payAmount: "Suma",
    payNote: "Poznámka",
    payTaxDoc: "Daňový doklad",
    templatesSub: "Opakované faktúry a automatické plány vystavovania",
    tplTabTemplate: "Šablóna",
    tplTabSchedule: "Plán",
    tplTabRuns: "História",
    contactsSub: "Odberatelia a dodávatelia pracovného priestoru",
    contactIdentity: "Údaje kontaktu",
    contactAddress: "Adresa",
    priceListSub: "Opakovane fakturované položky a služby",
    expensesSub: "Prijaté faktúry, účtenky a náklady pracovného priestoru",
    expenseAttachment: "Príloha",
    expenseSupplier: "Dodávateľ",
    expenseDetails: "Údaje nákladu",
    expensePayments: "Úhrady",
    reportGroup: "Skupina",
    reportMonth: "Mesiac",
    reportNet: "Bez DPH",
    reportVat: "DPH",
    reportGross: "Spolu",
    reportDoc: "Doklad",
    reportCustomer: "Odberateľ",
    reportAging: "Po splatnosti",
    reportDue: "Zostáva",
    reportDueCzk: "Zostáva (CZK)",
    reportVatRate: "Sadzba DPH",
    reportVatBase: "Základ",
    reportVatTax: "DPH",
    reportVatSources: "Doklady",
    reportVatOutput: "DPH na výstupe",
    reportVatInput: "DPH na vstupe",
    moreTitle: "Ďalšie",
    moreWorkspace: "Pracovný priestor",
    moreSettings: "Nastavenia pracovného priestoru",
    moreAccount: "Účet",
    accountProfile: "Profil",
    accountAppearance: "Vzhľad",
    accountSecurity: "Zabezpečenie",
    accountSessions: "Relácie",
    accountDanger: "Vymazať účet",
    stepPreview: "Náhľad a vytvorenie",
    scopeArea: "Oblasť",
    scopeRead: "Čítanie",
    scopeWrite: "Zápis",
  },
  uk: {
    dashTitle: "Головна панель",
    dashSubtitle:
      "Підсумок виставлення рахунків, грошових потоків і документів, що потребують уваги",
    kpiRevenue: "Виручка за період",
    kpiUnpaid: "Не оплачено",
    kpiOverdue: "Прострочено",
    kpiExpenses: "Витрати за період",
    cashflowTitle: "Грошовий потік (12 місяців)",
    cashflowIn: "Надходження",
    cashflowOut: "Видатки",
    checklistTitle: "Налаштування робочого простору",
    colKind: "Тип",
    colCategory: "Категорія",
    colStatus: "Статус",
    colName: "Назва",
    colRoles: "Ролі",
    colIds: "IČO / DIČ",
    colLocation: "Місцезнаходження",
    colEmail: "Електронна пошта",
    docTabPreview: "Попередній перегляд",
    docTabPayments: "Платежі",
    docTabShare: "Спільний доступ",
    docTabHistory: "Історія",
    docDetails: "Відомості",
    docRelated: "Пов’язані документи",
    payDate: "Дата",
    payMethod: "Спосіб",
    payAmount: "Сума",
    payNote: "Примітка",
    payTaxDoc: "Податковий документ",
    templatesSub: "Шаблони рахунків і автоматичні розклади виставлення",
    tplTabTemplate: "Шаблон",
    tplTabSchedule: "Розклад",
    tplTabRuns: "Історія",
    contactsSub: "Клієнти й постачальники робочого простору",
    contactIdentity: "Дані контакту",
    contactAddress: "Адреса",
    priceListSub: "Позиції та послуги для повторного виставлення",
    expensesSub: "Отримані рахунки, чеки та витрати робочого простору",
    expenseAttachment: "Вкладення",
    expenseSupplier: "Постачальник",
    expenseDetails: "Дані витрати",
    expensePayments: "Платежі",
    reportGroup: "Група",
    reportMonth: "Місяць",
    reportNet: "Без ПДВ",
    reportVat: "ПДВ",
    reportGross: "Разом",
    reportDoc: "Документ",
    reportCustomer: "Клієнт",
    reportAging: "Прострочення",
    reportDue: "Заборгованість",
    reportDueCzk: "Заборгованість (CZK)",
    reportVatRate: "Ставка ПДВ",
    reportVatBase: "База",
    reportVatTax: "ПДВ",
    reportVatSources: "Документи",
    reportVatOutput: "Податкові зобов’язання з ПДВ",
    reportVatInput: "Податковий кредит з ПДВ",
    moreTitle: "Більше",
    moreWorkspace: "Робочий простір",
    moreSettings: "Налаштування робочого простору",
    moreAccount: "Обліковий запис",
    accountProfile: "Профіль",
    accountAppearance: "Зовнішній вигляд",
    accountSecurity: "Безпека",
    accountSessions: "Сеанси",
    accountDanger: "Видалити обліковий запис",
    stepPreview: "Перегляд і створення",
    scopeArea: "Розділ",
    scopeRead: "Читання",
    scopeWrite: "Запис",
  },
  vi: {
    dashTitle: "Bảng điều khiển",
    dashSubtitle: "Tổng quan về lập hóa đơn, dòng tiền và các chứng từ cần xử lý",
    kpiRevenue: "Doanh thu trong kỳ",
    kpiUnpaid: "Chưa thanh toán",
    kpiOverdue: "Quá hạn",
    kpiExpenses: "Chi phí trong kỳ",
    cashflowTitle: "Dòng tiền (12 tháng)",
    cashflowIn: "Khoản thu",
    cashflowOut: "Khoản chi",
    checklistTitle: "Thiết lập không gian làm việc",
    colKind: "Loại",
    colCategory: "Danh mục",
    colStatus: "Trạng thái",
    colName: "Tên",
    colRoles: "Vai trò",
    colIds: "IČO / DIČ",
    colLocation: "Địa điểm",
    colEmail: "Email",
    docTabPreview: "Xem trước",
    docTabPayments: "Thanh toán",
    docTabShare: "Chia sẻ",
    docTabHistory: "Lịch sử",
    docDetails: "Thông tin",
    docRelated: "Chứng từ liên quan",
    payDate: "Ngày",
    payMethod: "Phương thức",
    payAmount: "Số tiền",
    payNote: "Ghi chú",
    payTaxDoc: "Chứng từ thuế",
    templatesSub: "Hóa đơn mẫu tái sử dụng và lịch phát hành định kỳ tự động",
    tplTabTemplate: "Mẫu",
    tplTabSchedule: "Lịch định kỳ",
    tplTabRuns: "Lịch sử",
    contactsSub: "Khách hàng và nhà cung cấp trong không gian làm việc",
    contactIdentity: "Thông tin liên hệ",
    contactAddress: "Địa chỉ",
    priceListSub: "Các mục và dịch vụ thường xuyên lập hóa đơn",
    expensesSub: "Hóa đơn nhận được, biên lai và chi phí của không gian làm việc",
    expenseAttachment: "Tệp đính kèm",
    expenseSupplier: "Nhà cung cấp",
    expenseDetails: "Thông tin chi phí",
    expensePayments: "Thanh toán",
    reportGroup: "Nhóm",
    reportMonth: "Tháng",
    reportNet: "Chưa thuế",
    reportVat: "Thuế GTGT",
    reportGross: "Tổng cộng",
    reportDoc: "Chứng từ",
    reportCustomer: "Khách hàng",
    reportAging: "Tuổi nợ",
    reportDue: "Còn nợ",
    reportDueCzk: "Còn nợ (CZK)",
    reportVatRate: "Thuế suất GTGT",
    reportVatBase: "Giá tính thuế",
    reportVatTax: "Thuế GTGT",
    reportVatSources: "Chứng từ",
    reportVatOutput: "Thuế GTGT đầu ra",
    reportVatInput: "Thuế GTGT đầu vào",
    moreTitle: "Thêm",
    moreWorkspace: "Không gian làm việc",
    moreSettings: "Cài đặt không gian làm việc",
    moreAccount: "Tài khoản",
    accountProfile: "Hồ sơ",
    accountAppearance: "Giao diện",
    accountSecurity: "Bảo mật",
    accountSessions: "Phiên đăng nhập",
    accountDanger: "Xóa tài khoản",
    stepPreview: "Xem trước và tạo",
    scopeArea: "Khu vực",
    scopeRead: "Đọc",
    scopeWrite: "Ghi",
  },
});

const PAGE_SHELL_CLASS =
  "@container mx-auto flex w-full max-w-7xl flex-col gap-5 px-4 pt-4 pb-8 @[768px]:px-7 @[768px]:pt-6 @[768px]:pb-12";

const BusyPage = ({
  label,
  class: wrapClass = PAGE_SHELL_CLASS,
  children,
}: {
  readonly label: string;
  readonly class?: string | undefined;
  readonly children: ReadonlyArray<Markup> | Markup;
}): Markup => (
  // biome-ignore lint/a11y/useAriaPropsSupportedByRole: Preserve the existing loading announcement.
  <div class={wrapClass} aria-busy={String(true)} aria-label={label}>
    {children}
  </div>
);

const dashboardSkeleton = (locale: Locale): ReadonlyArray<Markup> => [
  <SkeletonPageHeader
    title={text(locale, "dashTitle")}
    subtitle={text(locale, "dashSubtitle")}
    actionWidths={["7.5rem", "7.5rem"]}
  />,
  <div
    class="grid grid-cols-1 gap-3 @[360px]:grid-cols-2 @[760px]:grid-cols-4"
    data-slot="dashboard-kpis"
  >
    <SkeletonKpi label={text(locale, "kpiRevenue")} />
    <SkeletonKpi label={text(locale, "kpiUnpaid")} />
    <SkeletonKpi label={text(locale, "kpiOverdue")} />
    <SkeletonKpi label={text(locale, "kpiExpenses")} />
  </div>,
  <div class="grid grid-cols-1 items-start gap-4 min-[1025px]:grid-cols-[minmax(0,1.45fr)_minmax(300px,1fr)]">
    <div class={ui.stack}>
      <Card>
        <CardTitle title={text(locale, "cashflowTitle")} />
        <SkeletonBarChart
          columns={12}
          paired={true}
          legend={[
            { label: text(locale, "cashflowIn"), cls: "bg-primary" },
            { label: text(locale, "cashflowOut"), cls: "bg-outline" },
          ]}
        />
      </Card>
      <Card>
        <CardTitle title={translator(locale).t("dashboard.recent.title")} />
        <SkeletonDocList rows={4} />
      </Card>
    </div>
    <div class={ui.stack}>
      <Card>
        <CardTitle
          title={translator(locale).t("dashboard.overdue.title")}
          actions={[<SkeletonButton width="6.5rem" small={true} />]}
        />
        <SkeletonDocList rows={3} />
      </Card>
      <Card>
        <CardTitle
          title={text(locale, "checklistTitle")}
          actions={[<SkeletonButton width="3.5rem" small={true} />]}
        />
        <SkeletonChecklistRows rows={4} />
      </Card>
    </div>
  </div>,
];

const documentsSkeleton = (locale: Locale): ReadonlyArray<Markup> => {
  const t = translator(locale);
  const tabs = [
    textOf(t, I18n.enumText({ name: "documentTab", value: "all" })),
    textOf(t, I18n.enumText({ name: "documentTab", value: "drafts" })),
    textOf(t, I18n.enumText({ name: "documentTab", value: "invoices" })),
    textOf(t, I18n.enumText({ name: "documentTab", value: "proformas" })),
    textOf(t, I18n.enumText({ name: "documentTab", value: "tax_documents" })),
    textOf(t, I18n.enumText({ name: "documentTab", value: "credit_notes" })),
  ];
  const headers: ReadonlyArray<SkeletonHeader> = [
    t.t("documents.list.column.number"),
    text(locale, "colKind"),
    t.t("documents.list.column.contact"),
    t.t("documents.list.column.issued"),
    t.t("documents.list.column.due"),
    t.t("documents.list.column.status"),
    { label: t.t("documents.list.column.total"), align: "end" },
  ];
  return [
    <SkeletonPageHeader title={t.t("documents.list.title")} actionWidths={["7.5rem", "7.5rem"]} />,
    <SkeletonTabs items={tabs} selectedIndex={0} />,
    <SkeletonFilterBar selects={2} hasCheckbox={true} hasSubmit={true} />,
    <SkeletonTable headers={headers} rows={6} />,
  ];
};

const DOCUMENT_TABS = ["preview", "payments", "share", "history"] as const;

const documentTabRenderers: Readonly<
  Record<Extract<Route, { _tag: "Document" }>["tab"], (locale: Locale) => Markup>
> = {
  preview: (locale) => {
    const t = translator(locale);
    return (
      <SkeletonDocumentPreview
        lineHeaders={[
          t.t("documents.editor.line.description"),
          { label: t.t("documents.editor.line.quantity"), align: "end" },
          { label: t.t("documents.editor.line.unitPrice"), align: "end" },
          { label: t.t("documents.editor.line.vat"), align: "end" },
          { label: t.t("documents.editor.line.total"), align: "end" },
        ]}
        detailsTitle={text(locale, "docDetails")}
        relatedTitle={text(locale, "docRelated")}
      />
    );
  },
  payments: (locale) => (
    <Card>
      <CardTitle title={text(locale, "docTabPayments")} />
      <SkeletonTable
        headers={[
          text(locale, "payDate"),
          text(locale, "payMethod"),
          { label: text(locale, "payAmount"), align: "end" },
          text(locale, "payNote"),
          text(locale, "payTaxDoc"),
        ]}
        rows={3}
      />
    </Card>
  ),
  share: (locale) => (
    <Card>
      <CardTitle title={text(locale, "docTabShare")} />
      <div class={ui.stack}>
        <Skeleton width="100%" height="2.75rem" radius="control" />
        <Skeleton width="10rem" height="1rem" />
        <SkeletonAuditList rows={3} />
      </div>
    </Card>
  ),
  history: (locale) => (
    <Card>
      <CardTitle title={text(locale, "docTabHistory")} />
      <SkeletonAuditList rows={5} />
    </Card>
  ),
};

const documentDetailSkeleton = (
  locale: Locale,
  route: Extract<Route, { _tag: "Document" }>,
): ReadonlyArray<Markup> => [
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
  />,
  <SkeletonTabs
    items={[
      text(locale, "docTabPreview"),
      text(locale, "docTabPayments"),
      text(locale, "docTabShare"),
      text(locale, "docTabHistory"),
    ]}
    selectedIndex={Math.max(0, DOCUMENT_TABS.indexOf(route.tab))}
  />,
  documentTabRenderers[route.tab](locale),
];

const documentEditorSkeleton = (locale: Locale): ReadonlyArray<Markup> => {
  const t = translator(locale);
  return [
    <SkeletonPageHeader titleWidth="12rem" actionWidths={["5.5rem", "7rem", "6.5rem"]} />,
    <div class="grid grid-cols-1 items-start gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.95fr)]">
      <SkeletonDocumentEditorForm
        customerTitle={t.t("documents.editor.section.parties")}
        datesTitle={t.t("documents.editor.section.dates")}
        billingTitle={t.t("documents.editor.section.payment")}
        linesTitle={t.t("documents.editor.section.lines")}
      />
      <SkeletonDocumentEditorPreview
        previewTitle={t.t("documents.editor.section.preview")}
        vatTitle={t.t("documents.editor.totals.base")}
      />
    </div>,
  ];
};

const templatesSkeleton = (locale: Locale): ReadonlyArray<Markup> => {
  const t = translator(locale);
  return [
    <SkeletonPageHeader
      title={t.t("templates.list.title")}
      subtitle={text(locale, "templatesSub")}
      actionWidths={["8rem"]}
    />,
    <SkeletonTemplateCards cards={3} />,
  ];
};

const TEMPLATE_TABS = ["template", "schedule", "runs"] as const;

const templateDetailSkeleton = (
  locale: Locale,
  route: Extract<Route, { _tag: "Template" | "TemplateNew" }>,
): ReadonlyArray<Markup> => {
  const t = translator(locale);
  const isNew = route._tag === "TemplateNew";
  return [
    <SkeletonPageHeader
      title={isNew ? t.t("templates.list.new") : undefined}
      titleWidth="13rem"
      actionWidths={["6rem"]}
    />,
    ...(isNew
      ? []
      : [
          <SkeletonTabs
            items={[
              text(locale, "tplTabTemplate"),
              text(locale, "tplTabSchedule"),
              text(locale, "tplTabRuns"),
            ]}
            selectedIndex={Math.max(0, TEMPLATE_TABS.indexOf(route.tab))}
          />,
        ]),
    !isNew && route.tab === "runs" ? (
      <Card>
        <CardTitle title={t.t("templates.runs.title")} />
        <SkeletonAuditList rows={4} />
      </Card>
    ) : (
      <Card>
        <div class={ui.stack}>
          <SkeletonFieldGrid fields={6} gridClass={ui.formGrid} />
          <div class={ui.row}>
            <SkeletonButton width="7rem" />
          </div>
        </div>
      </Card>
    ),
  ];
};

const contactsSkeleton = (locale: Locale): ReadonlyArray<Markup> => {
  const t = translator(locale);
  return [
    <SkeletonPageHeader
      title={t.t("contacts.list.title")}
      subtitle={text(locale, "contactsSub")}
      actionWidths={["10rem", "7.5rem"]}
    />,
    <SkeletonFilterBar chips={3} hasCheckbox={true} />,
    <SkeletonTable
      headers={[
        text(locale, "colName"),
        text(locale, "colRoles"),
        text(locale, "colIds"),
        text(locale, "colLocation"),
        text(locale, "colEmail"),
      ]}
      rows={6}
    />,
  ];
};

const contactDetailSkeleton = (
  locale: Locale,
  route: Extract<Route, { _tag: "Contact" | "ContactNew" }>,
): ReadonlyArray<Markup> => {
  const t = translator(locale);
  const isNew = route._tag === "ContactNew";
  const isEdit = isNew || route.mode === "edit";
  return [
    <SkeletonPageHeader
      eyebrow={<SkeletonButton width="6.5rem" small={true} />}
      title={isNew ? t.t("contacts.list.new") : undefined}
      titleWidth="13rem"
      actionWidths={isEdit ? ["5.5rem", "6.5rem"] : ["7.5rem", "5.5rem", "6rem"]}
    />,
    isEdit ? (
      <SkeletonContactEditor
        identityTitle={text(locale, "contactIdentity")}
        addressTitle={text(locale, "contactAddress")}
        billingTitle={t.t("contacts.editor.defaults.title")}
      />
    ) : (
      <SkeletonContactDetail
        particularsTitle={t.t("contacts.detail.particulars")}
        billingTitle={t.t("contacts.detail.billingDefaults")}
        documentsTitle={t.t("contacts.detail.documents")}
        expensesTitle={t.t("contacts.detail.expenses")}
        docHeaders={[
          t.t("documents.list.column.number"),
          t.t("documents.list.column.issued"),
          t.t("documents.list.column.status"),
          { label: t.t("documents.list.column.total"), align: "end" },
        ]}
        expenseHeaders={[
          t.t("expenses.list.column.date"),
          t.t("expenses.list.column.number"),
          text(locale, "colStatus"),
          { label: t.t("expenses.list.column.total"), align: "end" },
        ]}
      />
    ),
  ];
};

const priceListSkeleton = (locale: Locale): ReadonlyArray<Markup> => {
  const t = translator(locale);
  return [
    <SkeletonPageHeader
      title={t.t("priceList.title")}
      subtitle={text(locale, "priceListSub")}
      actionWidths={["7rem"]}
    />,
    <SkeletonFilterBar hasCheckbox={true} />,
    <SkeletonTable
      headers={[
        t.t("priceList.column.name"),
        t.t("priceList.column.unit"),
        { label: t.t("priceList.column.price"), align: "end" },
        { label: t.t("priceList.column.vat"), align: "end" },
        t.t("common.field.status"),
        { label: "", align: "end" },
      ]}
      rows={6}
    />,
  ];
};

const expensesSkeleton = (locale: Locale): ReadonlyArray<Markup> => {
  const t = translator(locale);
  return [
    <SkeletonPageHeader
      title={t.t("expenses.list.title")}
      subtitle={text(locale, "expensesSub")}
      actionWidths={["7.5rem", "7.5rem"]}
    />,
    <div class="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-dashed border-outline bg-surface-container-low px-5 py-4">
      <div class="flex items-center gap-3">
        <Skeleton width="2.5rem" height="2.5rem" radius="control" class="flex-none" />
        <div class="flex flex-col gap-1">
          <Skeleton width="12rem" height="1.125rem" />
          <Skeleton width="16rem" height="0.875rem" />
        </div>
      </div>
      <SkeletonButton width="7rem" small={true} />
    </div>,
    <SkeletonFilterBar hasCheckbox={true} />,
    <SkeletonTable
      headers={[
        t.t("expenses.list.column.supplier"),
        t.t("expenses.list.column.date"),
        text(locale, "colCategory"),
        text(locale, "colStatus"),
        { label: t.t("expenses.list.column.total"), align: "end" },
      ]}
      rows={6}
    />,
  ];
};

const expenseCaptureSkeleton = (locale: Locale): ReadonlyArray<Markup> => {
  const t = translator(locale);
  return [
    <SkeletonPageHeader
      eyebrow={<SkeletonButton width="6.5rem" small={true} />}
      title={t.t("expenses.capture.title")}
    />,
    <Card>
      <Skeleton width="100%" height="9rem" radius="control" />
    </Card>,
    <Card>
      <CardTitle title={t.t("expenses.list.title")} />
      <SkeletonDocList rows={3} />
    </Card>,
  ];
};

const expenseDetailSkeleton = (
  locale: Locale,
  route: Extract<Route, { _tag: "Expense" | "ExpenseNew" }>,
): ReadonlyArray<Markup> => {
  const t = translator(locale);
  const isNew = route._tag === "ExpenseNew";
  const isEdit = isNew || route.mode === "edit";
  return [
    <SkeletonPageHeader
      eyebrow={<SkeletonButton width="6.5rem" small={true} />}
      title={isNew ? t.t("expenses.list.new") : undefined}
      titleWidth="13rem"
      actionWidths={isEdit ? ["5.5rem", "6.5rem"] : ["7.5rem", "5.5rem", "5.5rem"]}
    />,
    ...(isEdit
      ? []
      : [
          <div class={ui.row}>
            <Skeleton width="5rem" height="1.25rem" />
            <Skeleton width="5.5rem" height="1.25rem" />
          </div>,
        ]),
    <SkeletonExpenseSplit
      attachmentTitle={text(locale, "expenseAttachment")}
      supplierTitle={text(locale, "expenseSupplier")}
      detailsTitle={text(locale, "expenseDetails")}
      paymentsTitle={isEdit ? undefined : text(locale, "expensePayments")}
      editMode={isEdit}
    />,
  ];
};

const bankMovementsSkeleton = (locale: Locale): ReadonlyArray<Markup> => {
  const t = translator(locale);
  return [
    <SkeletonPageHeader title={t.t("bankMovements.list.title")} actionWidths={["6rem"]} />,
    <SkeletonFilterBar chips={4} selects={1} />,
    <SkeletonTable
      headers={[
        t.t("bankMovements.list.column.counterparty"),
        t.t("bankMovements.list.column.date"),
        { label: t.t("bankMovements.list.column.amount"), align: "end" },
        t.t("bankMovements.list.column.status"),
        { label: "", align: "end" },
      ]}
      rows={6}
    />,
  ];
};

const bankMovementDetailSkeleton = (locale: Locale): ReadonlyArray<Markup> => {
  const t = translator(locale);
  return [
    <SkeletonPageHeader
      eyebrow={<SkeletonButton width="6.5rem" small={true} />}
      title={t.t("bankMovements.detail.title")}
      actionWidths={["7rem"]}
    />,
    <Card>
      <Skeleton width="100%" height="0.5rem" radius="control" />
      <SkeletonFieldGrid fields={4} gridClass={ui.formGridAuto} />
    </Card>,
    <Card>
      <CardTitle title={t.t("bankMovements.detail.allocations")} />
      <SkeletonDocList rows={3} />
    </Card>,
  ];
};

const REPORT_TABS = [
  "revenue",
  "expenses",
  "cashflow",
  "receivables",
  "vat_summary",
  "profit",
] as const;

const REPORT_KPI_GRID = "grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3";

const amountReportSkeleton = (locale: Locale): Markup => (
  <div class={ui.stack}>
    <div class={REPORT_KPI_GRID}>
      <SkeletonKpi label={text(locale, "reportNet")} />
      <SkeletonKpi label={text(locale, "reportVat")} />
      <SkeletonKpi label={text(locale, "reportGross")} />
    </div>
    <Card>
      <SkeletonBarChart columns={6} />
    </Card>
    <SkeletonTable
      headers={[
        text(locale, "reportGroup"),
        { label: text(locale, "reportNet"), align: "end" },
        { label: text(locale, "reportVat"), align: "end" },
        { label: text(locale, "reportGross"), align: "end" },
      ]}
      rows={5}
    />
  </div>
);

const cashflowReportSkeleton = (locale: Locale): Markup => {
  const t = translator(locale);
  return (
    <div class={ui.stack}>
      <div class={REPORT_KPI_GRID}>
        <SkeletonKpi label={t.t("reports.suite.cashflow.in")} />
        <SkeletonKpi label={t.t("reports.suite.cashflow.out")} />
        <SkeletonKpi label={t.t("reports.suite.cashflow.net")} />
      </div>
      <Card>
        <SkeletonBarChart columns={12} paired={true} />
      </Card>
      <SkeletonTable
        headers={[
          text(locale, "reportMonth"),
          { label: t.t("reports.suite.cashflow.in"), align: "end" },
          { label: t.t("reports.suite.cashflow.out"), align: "end" },
          { label: t.t("reports.suite.cashflow.net"), align: "end" },
        ]}
        rows={5}
      />
    </div>
  );
};

const receivablesReportSkeleton = (locale: Locale): Markup => {
  const t = translator(locale);
  return (
    <div class={ui.stack}>
      <div class={REPORT_KPI_GRID}>
        <SkeletonKpi label={t.t("reports.suite.receivables.unpaid")} />
        <SkeletonKpi label={t.t("reports.suite.receivables.overdue")} />
      </div>
      <Card>
        <SkeletonBarChart columns={5} />
      </Card>
      <SkeletonTable
        headers={[
          text(locale, "reportDoc"),
          text(locale, "reportCustomer"),
          text(locale, "reportAging"),
          { label: text(locale, "reportDue"), align: "end" },
          { label: text(locale, "reportDueCzk"), align: "end" },
          { label: "", align: "end" },
        ]}
        rows={5}
      />
    </div>
  );
};

const vatSummaryReportSkeleton = (locale: Locale): Markup => {
  const t = translator(locale);
  const vatHeaders: ReadonlyArray<SkeletonHeader> = [
    text(locale, "reportMonth"),
    text(locale, "reportVatRate"),
    { label: text(locale, "reportVatBase"), align: "end" },
    { label: text(locale, "reportVatTax"), align: "end" },
    { label: text(locale, "reportVatSources"), align: "end" },
  ];
  return (
    <div class={ui.stack}>
      <div class={REPORT_KPI_GRID}>
        <SkeletonKpi label={t.t("reports.suite.vat.output")} />
        <SkeletonKpi label={t.t("reports.suite.vat.input")} />
        <SkeletonKpi label={t.t("reports.suite.vat.balance")} />
      </div>
      <Card>
        <SkeletonBarChart columns={2} />
      </Card>
      <Card>
        <CardTitle title={text(locale, "reportVatOutput")} />
        <SkeletonTable headers={vatHeaders} rows={3} />
      </Card>
      <Card>
        <CardTitle title={text(locale, "reportVatInput")} />
        <SkeletonTable headers={vatHeaders} rows={3} />
      </Card>
    </div>
  );
};

const profitReportSkeleton = (locale: Locale): Markup => {
  const t = translator(locale);
  return (
    <div class={ui.stack}>
      <div class={REPORT_KPI_GRID}>
        <SkeletonKpi label={t.t("reports.suite.profit.revenue")} />
        <SkeletonKpi label={t.t("reports.suite.profit.expenses")} />
        <SkeletonKpi label={t.t("reports.suite.profit.result")} />
      </div>
      <SkeletonTable
        headers={[
          text(locale, "reportMonth"),
          { label: t.t("reports.suite.profit.revenue"), align: "end" },
          { label: t.t("reports.suite.profit.expenses"), align: "end" },
          { label: t.t("reports.suite.profit.result"), align: "end" },
        ]}
        rows={5}
      />
    </div>
  );
};

const REPORT_SKELETONS: Readonly<
  Record<Extract<Route, { _tag: "Reports" }>["report"], (locale: Locale) => Markup>
> = {
  revenue: amountReportSkeleton,
  expenses: amountReportSkeleton,
  cashflow: cashflowReportSkeleton,
  receivables: receivablesReportSkeleton,
  vat_summary: vatSummaryReportSkeleton,
  profit: profitReportSkeleton,
};

const reportsSkeleton = (
  locale: Locale,
  route: Extract<Route, { _tag: "Reports" }>,
): ReadonlyArray<Markup> => {
  const t = translator(locale);
  const tabs = Arr.map(REPORT_TABS, (kind) =>
    textOf(t, I18n.enumText({ name: "reportKind", value: kind })),
  );
  const hasGroup = route.report === "revenue" || route.report === "expenses";
  return [
    <SkeletonPageHeader title={t.t("reports.suite.title")} />,
    <SkeletonTabs items={tabs} selectedIndex={Math.max(0, REPORT_TABS.indexOf(route.report))} />,
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class={ui.row}>
        <Skeleton width="9rem" height="2.25rem" radius="control" />
        {hasGroup && <Skeleton width="13rem" height="2.25rem" radius="control" />}
      </div>
      <SkeletonButton width="6.5rem" />
    </div>,
    REPORT_SKELETONS[route.report](locale),
  ];
};

const TABLE_SETTINGS = new Set<ViewModels.SettingsSection>([
  "bankAccounts",
  "numbering",
  "team",
  "apiKeys",
  "notifications",
  "connectedApps",
]);

const addressBooksSkeleton = (locale: Locale): Markup => {
  const t = translator(locale);
  return (
    <Card>
      <CardTitle
        title={t.t("settings.nav.addressBooks")}
        actions={[<SkeletonButton width="10rem" />]}
      />
      <p class={ui.muted}>
        <Skeleton width="12rem" height="1rem" />
      </p>
      <SkeletonTable
        headers={[
          t.t("common.field.name"),
          t.t("common.field.type"),
          t.t("common.field.status"),
          { label: t.t("common.action.edit"), align: "end" },
        ]}
        rows={1}
      />
    </Card>
  );
};

const settingsSkeleton = (
  locale: Locale,
  route: Extract<Route, { _tag: "Settings" }>,
): ReadonlyArray<Markup> => {
  const t = translator(locale);
  const tabs = Arr.map(SETTINGS_SECTIONS, (section) => t.t(`settings.nav.${section}`));
  return [
    <SkeletonPageHeader title={t.t("settings.title")} subtitleWidth="10rem" />,
    <SkeletonTabs
      items={tabs}
      selectedIndex={Math.max(0, SETTINGS_SECTIONS.indexOf(route.section))}
    />,
    route.section === "addressBooks" ? (
      addressBooksSkeleton(locale)
    ) : (
      <Card>
        <CardTitle title={t.t(`settings.nav.${route.section}`)} />
        {TABLE_SETTINGS.has(route.section) ? (
          <SkeletonTable headers={["", "", "", "", ""]} rows={3} />
        ) : (
          <div class={ui.stack}>
            <SkeletonFieldGrid fields={6} gridClass={ui.formGridAuto} />
            <div class={ui.row}>
              <SkeletonButton width="8rem" />
            </div>
          </div>
        )}
      </Card>
    ),
  ];
};

const moreTileGrid = (count: number): Markup => (
  <div class="grid grid-cols-[repeat(auto-fit,minmax(220px,1fr))] gap-3">
    {Array.from({ length: count }, () => (
      <Skeleton width="100%" height="2.875rem" radius="panel" />
    ))}
  </div>
);

const moreSkeleton = (locale: Locale): ReadonlyArray<Markup> => [
  <SkeletonPageHeader title={text(locale, "moreTitle")} subtitleWidth="10rem" />,
  <Card>
    <CardTitle title={text(locale, "moreWorkspace")} />
    {moreTileGrid(3)}
  </Card>,
  <Card>
    <CardTitle title={text(locale, "moreSettings")} />
    {moreTileGrid(11)}
  </Card>,
  <Card>
    <CardTitle title={text(locale, "moreAccount")} />
    {moreTileGrid(5)}
  </Card>,
];

const ACCOUNT_TABS = [
  "profile",
  "appearance",
  "notifications",
  "security",
  "sessions",
  "danger",
] as const;

const accountSkeleton = (
  locale: Locale,
  route: Extract<Route, { _tag: "Account" }>,
): ReadonlyArray<Markup> => {
  const t = translator(locale);
  const tabs = [
    text(locale, "accountProfile"),
    text(locale, "accountAppearance"),
    t.t("account.notifications.title"),
    text(locale, "accountSecurity"),
    text(locale, "accountSessions"),
    text(locale, "accountDanger"),
  ];
  const selectedIndex = Math.max(0, ACCOUNT_TABS.indexOf(route.tab));
  return [
    <SkeletonPageHeader title={t.t("account.title")} subtitleWidth="13rem" />,
    <SkeletonTabs items={tabs} selectedIndex={selectedIndex} />,
    route.tab === "sessions" ? (
      <Card>
        <CardTitle title={t.t("account.security.sessions")} />
        <SkeletonTable
          headers={[
            t.t("common.field.name"),
            "IP",
            t.t("common.field.updated"),
            { label: "", align: "end" },
          ]}
          rows={3}
        />
      </Card>
    ) : (
      <Card>
        <CardTitle title={tabs[selectedIndex] ?? text(locale, "accountProfile")} />
        <div class={ui.stack}>
          <SkeletonFieldGrid fields={4} gridClass={ui.formGridAuto} />
          <div class={ui.row}>
            <SkeletonButton width="8rem" />
          </div>
        </div>
      </Card>
    ),
  ];
};

const onboardingSkeleton = (locale: Locale, label: string): Markup => {
  const t = translator(locale);
  const steps = [
    t.t("onboarding.wizard.step.entity"),
    t.t("onboarding.wizard.step.tax"),
    t.t("onboarding.wizard.step.bank"),
    t.t("onboarding.wizard.step.numbering"),
    text(locale, "stepPreview"),
  ];
  return (
    <BusyPage label={label} class="mx-auto flex w-full max-w-4xl flex-col gap-5 px-5 pt-7 pb-16">
      <SkeletonPageHeader title={t.t("onboarding.wizard.title")} subtitleWidth="8rem" />
      <div class="grid grid-cols-2 gap-2 min-[761px]:grid-cols-5" aria-hidden={String(true)}>
        {Arr.map(steps, (step, idx) => (
          <div
            class={
              idx === 0
                ? "flex items-center gap-2 rounded-control border border-primary bg-primary-container px-2.5 py-2 text-xs font-semibold text-on-primary-container"
                : "flex items-center gap-2 rounded-control border border-outline-variant bg-surface-container-low px-2.5 py-2 text-xs text-on-surface-variant"
            }
          >
            <span class="inline-flex size-5 flex-none items-center justify-center rounded-badge border border-current text-xs">
              {String(idx + 1)}
            </span>
            <span>{step}</span>
          </div>
        ))}
      </div>
      <Card>
        <div class={ui.stack}>
          <SkeletonFieldGrid fields={4} gridClass={ui.formGrid} />
          <div class="flex items-center justify-end pt-2">
            <SkeletonButton width="6.5rem" />
          </div>
        </div>
      </Card>
    </BusyPage>
  );
};

const consentSkeleton = (locale: Locale, label: string): Markup => {
  const t = translator(locale);
  return (
    <BusyPage label={label} class="mx-auto flex w-full max-w-2xl flex-col gap-4.5 px-5 pt-7 pb-16">
      <SkeletonConsentCards
        permissionsTitle={t.t("mcp.consent.permissions")}
        tableHeaders={[
          text(locale, "scopeArea"),
          text(locale, "scopeRead"),
          text(locale, "scopeWrite"),
        ]}
      />
    </BusyPage>
  );
};

const authFallbackSkeleton = (label: string): Markup => (
  <BusyPage label={label} class="grid flex-1 place-items-center px-4 py-10">
    <Card padding="spacious" class="flex w-[min(420px,100%)] flex-col gap-4">
      <Skeleton width="55%" height="1.5rem" />
      <Skeleton width="82%" height="1rem" />
      <SkeletonField labelWidth="30%" />
      <Skeleton width="100%" height="2.25rem" radius="control" />
    </Card>
  </BusyPage>
);

type RouteSkeletonBuilder = {
  readonly [Tag in Route["_tag"]]?: (
    locale: Locale,
    route: Extract<Route, { _tag: Tag }>,
    label: string,
  ) => Markup;
};

const page =
  <R extends Route>(render: (locale: Locale, route: R) => ReadonlyArray<Markup>) =>
  (locale: Locale, route: R, label: string): Markup => (
    <BusyPage label={label}>{render(locale, route)}</BusyPage>
  );

const ROUTE_SKELETONS: RouteSkeletonBuilder = {
  Dashboard: page(dashboardSkeleton),
  Documents: page(documentsSkeleton),
  Document: page(documentDetailSkeleton),
  DocumentNew: page(documentEditorSkeleton),
  DocumentEdit: page(documentEditorSkeleton),
  Templates: page(templatesSkeleton),
  TemplateNew: page(templateDetailSkeleton),
  Template: page(templateDetailSkeleton),
  Contacts: page(contactsSkeleton),
  ContactNew: page(contactDetailSkeleton),
  Contact: page(contactDetailSkeleton),
  PriceList: page(priceListSkeleton),
  Expenses: page(expensesSkeleton),
  ExpenseCapture: page(expenseCaptureSkeleton),
  ExpenseNew: page(expenseDetailSkeleton),
  Expense: page(expenseDetailSkeleton),
  BankMovements: page(bankMovementsSkeleton),
  BankMovement: page(bankMovementDetailSkeleton),
  Reports: page(reportsSkeleton),
  Settings: page(settingsSkeleton),
  More: page(moreSkeleton),
  Account: page(accountSkeleton),
};

const dispatchRouteSkeleton = <Tag extends Route["_tag"]>(
  locale: Locale,
  route: Extract<Route, { _tag: Tag }>,
  label: string,
): Markup => {
  if (route._tag === "Onboarding") return onboardingSkeleton(locale, label);
  if (route._tag === "McpConsent" || route._tag === "CliAuthorize")
    return consentSkeleton(locale, label);
  const builder = ROUTE_SKELETONS[route._tag];
  return builder !== undefined ? builder(locale, route, label) : authFallbackSkeleton(label);
};

/** Route-matched loading skeleton rendered by the Shell while session resolution is in flight. */
export const RouteSkeleton = ({ ctx }: { readonly ctx: PageContext }): Markup =>
  dispatchRouteSkeleton(ctx.locale, ctx.route, translator(ctx.locale).t("shell.splash"));
