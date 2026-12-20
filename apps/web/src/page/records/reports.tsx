/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Command, Subscription, UiSchema, View } from "@effect/ui";
/**
 * Reports Suite screen (Screen 17, route `Reports`).
 * Tabs: Revenue, Expenses, Cashflow, Receivables, VAT Summary (+ non-VAT payer turnover threshold
 * hint), period selector, group-by switch, bar charts & tabular summary tables, Export
 * dialog (CSV / PDF), and the EPO tax export panel (tax-export.tsx).
 */
import {
  DocumentId,
  ExportId,
  ExportJobView,
  type ReportKind,
  VatTreatment,
  WorkspaceId,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, ViewModels } from "@kvitbit/ui-port";
import { snapshotTime } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";

import { Failure, request, settle } from "../../app/api";
import { CachedReadNotice } from "../../app/cached-read-notice";
import type { PageCommand } from "../../app/commands";
import { copy, textOf, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import { localCacheChanges } from "../../app/local-cache-subscription";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import * as Remote from "../../app/remote";
import {
  clearReportExport,
  readReportExport,
  reportExportKey,
  startReportExport,
} from "../../app/report-export";
import { href } from "../../app/routing";
import { BarChart } from "../../ui/bars";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardTitle,
  Dialog,
  EmptyState,
  Kpi,
  LinkButton,
  Mono,
  Page,
  PageHeader,
  Segmented,
  Select,
  type SkeletonHeader,
  SkeletonTable,
  Table,
  Tabs,
} from "../../ui/kit";
import { SkeletonBarChart, SkeletonKpi } from "../../ui/skeletons";
import { cn, ui } from "../../ui/styles";
import {
  apiCommand,
  type CashflowReportRecord,
  downloadUrl,
  type ExpensesReportRecord,
  enumLabel,
  moneyText,
  normalizeReport,
  type ProfitReportRecord,
  parseUserDecimal,
  periodOptions,
  periodToRange,
  type ReceivablesReportRecord,
  ReportDataRecord,
  type RevenueReportRecord,
  type VatSummaryReportRecord,
} from "./shared";
import * as TaxExport from "./tax-export";

export const Route = RouteCases.Reports;
export type Route = typeof Route.Type;

const taxExportEntryLabel = copy({
  cs: { open: "Přejít k daňovému exportu" },
  en: { open: "Open tax export" },
  pl: { open: "Otwórz eksport podatkowy" },
  sk: { open: "Otvoriť daňový export" },
  uk: { open: "Відкрити податковий експорт" },
  vi: { open: "Mở xuất tờ khai thuế" },
});

const REPORT_TABS: ReadonlyArray<ReportKind> = [
  "revenue",
  "expenses",
  "cashflow",
  "receivables",
  "vat_summary",
];

const TURNOVER_THRESHOLD_CZK = 2_000_000;

const tLocal = copy({
  cs: {
    subtitle: "Všechny částky jsou přepočteny do CZK kurzem ČNB platným k datu dokladu.",
    net: "Základ",
    vat: "DPH",
    gross: "Celkem",
    count: "Počet",
    original: "Původní měna",
    groupCol: "Skupina",
    monthCol: "Měsíc",
    docCol: "Doklad",
    customerCol: "Odběratel",
    agingCol: "Prodlení",
    dueCol: "K úhradě",
    dueCzkCol: "K úhradě (CZK)",
    notDue: "Před splatností",
    aging_not_due: "Před splatností",
    aging_1_30: "1–30 dnů",
    aging_31_60: "31–60 dnů",
    aging_61_90: "61–90 dnů",
    aging_over_90: "Nad 90 dnů",
    remind: "Upomínka",
    pay: "Uhradit",
    vatOutputTitle: "DPH na výstupu",
    vatInputTitle: "DPH na vstupu",
    vatRateCol: "Sazba / režim",
    vatBaseCol: "Základ (CZK)",
    vatTaxCol: "DPH (CZK)",
    vatSourcesCol: "Doklady",
    incompleteNotice: "Neúplné náklady ({count}) nejsou zahrnuty ve výpočtu.",
    incompleteInputsUnknown:
      "Odpověď neobsahuje počet neúplných nákladů. Součty je mohou vynechávat.",
    noIncompleteExpenses: "Při vytvoření přehledu nebyly v pracovním prostoru neúplné náklady.",
    thresholdTitle: "Sledování obratu pro registraci k DPH",
    thresholdNote:
      "Prostor je v režimu neplátce DPH. Zákonný limit obratu za kalendářní rok je 2 000 000 Kč.",
    exportDesc: "Stáhne aktuálně zobrazený přehled za období {period} ve zvoleném formátu.",
    exportDone: "Export stažen.",
    archiveStart: "Spustit export pracovního prostoru",
    archivePending: "Připravuje se export pracovního prostoru…",
    archiveReady: "Export pracovního prostoru je připraven.",
    archiveFailed: "Export pracovního prostoru selhal.",
    archiveDownload: "Stáhnout export pracovního prostoru",
    archiveCheck: "Zkontrolovat stav exportu",
    chartTitleRevenue: "Vývoj tržeb",
    chartTitleExpenses: "Vývoj nákladů",
    chartTitleCashflow: "Peněžní tok podle měsíců",
    chartTitleReceivables: "Stáří pohledávek",
    chartTitleVat: "Výstupní vs. vstupní DPH",
    revenueCountNote: "{count} dokladů",
    expensesCountNote: "{count} nákladů",
  },
  en: {
    subtitle: "All amounts are converted to CZK using each document's stored CNB exchange rate.",
    net: "Net",
    vat: "VAT",
    gross: "Gross",
    count: "Count",
    original: "Original currency",
    groupCol: "Group",
    monthCol: "Month",
    docCol: "Document",
    customerCol: "Customer",
    agingCol: "Aging",
    dueCol: "Outstanding",
    dueCzkCol: "Outstanding (CZK)",
    notDue: "Not due",
    aging_not_due: "Not due",
    aging_1_30: "1–30 days",
    aging_31_60: "31–60 days",
    aging_61_90: "61–90 days",
    aging_over_90: "Over 90 days",
    remind: "Remind",
    pay: "Record payment",
    vatOutputTitle: "Output VAT",
    vatInputTitle: "Input VAT",
    vatRateCol: "Rate / treatment",
    vatBaseCol: "Base (CZK)",
    vatTaxCol: "VAT (CZK)",
    vatSourcesCol: "Sources",
    incompleteNotice: "{count} incomplete expenses are excluded from totals.",
    incompleteInputsUnknown:
      "This response has no incomplete expense count. Totals may exclude incomplete expenses.",
    noIncompleteExpenses:
      "No incomplete expenses were present in this workspace when the report was generated.",
    thresholdTitle: "VAT registration turnover threshold",
    thresholdNote:
      "Workspace is a non-VAT payer. The statutory Czech annual turnover limit is CZK 2,000,000.",
    exportDesc: "Downloads the current report for period {period} in the selected format.",
    exportDone: "Export downloaded.",
    archiveStart: "Start workspace export",
    archivePending: "Preparing workspace export…",
    archiveReady: "Workspace export ready.",
    archiveFailed: "Workspace export failed.",
    archiveDownload: "Download workspace export",
    archiveCheck: "Check export status",
    chartTitleRevenue: "Revenue trend",
    chartTitleExpenses: "Expenses trend",
    chartTitleCashflow: "Monthly cashflow",
    chartTitleReceivables: "Receivables aging",
    chartTitleVat: "Output vs. input VAT",
    revenueCountNote: "{count} documents",
    expensesCountNote: "{count} expenses",
  },
  pl: {
    subtitle:
      "Wszystkie kwoty są przeliczane na CZK według kursu ČNB zapisanego w każdym dokumencie.",
    net: "Netto",
    vat: "VAT",
    gross: "Brutto",
    count: "Liczba",
    original: "Waluta oryginalna",
    groupCol: "Grupa",
    monthCol: "Miesiąc",
    docCol: "Dokument",
    customerCol: "Klient",
    agingCol: "Przeterminowanie",
    dueCol: "Do zapłaty",
    dueCzkCol: "Do zapłaty (CZK)",
    notDue: "Przed terminem",
    aging_not_due: "Przed terminem",
    aging_1_30: "1–30 dni",
    aging_31_60: "31–60 dni",
    aging_61_90: "61–90 dni",
    aging_over_90: "Ponad 90 dni",
    remind: "Przypomnij",
    pay: "Zarejestruj płatność",
    vatOutputTitle: "VAT należny",
    vatInputTitle: "VAT naliczony",
    vatRateCol: "Stawka / tryb",
    vatBaseCol: "Podstawa (CZK)",
    vatTaxCol: "VAT (CZK)",
    vatSourcesCol: "Dokumenty",
    incompleteNotice: "Niekompletne wydatki ({count}) nie są uwzględnione w sumach.",
    incompleteInputsUnknown:
      "Odpowiedź nie zawiera liczby niekompletnych wydatków. Sumy mogą je pomijać.",
    noIncompleteExpenses:
      "W chwili tworzenia raportu w obszarze roboczym nie było niekompletnych wydatków.",
    thresholdTitle: "Próg obrotu dla rejestracji do VAT",
    thresholdNote:
      "Przestrzeń robocza nie jest czynnym podatnikiem VAT. Ustawowy roczny limit obrotu w Czechach wynosi 2 000 000 CZK.",
    exportDesc: "Pobiera bieżący raport za okres {period} w wybranym formacie.",
    exportDone: "Eksport pobrany.",
    archiveStart: "Rozpocznij eksport przestrzeni roboczej",
    archivePending: "Przygotowywanie eksportu przestrzeni roboczej…",
    archiveReady: "Eksport przestrzeni roboczej jest gotowy.",
    archiveFailed: "Eksport przestrzeni roboczej nie powiódł się.",
    archiveDownload: "Pobierz eksport przestrzeni roboczej",
    archiveCheck: "Sprawdź stan eksportu",
    chartTitleRevenue: "Trend przychodów",
    chartTitleExpenses: "Trend wydatków",
    chartTitleCashflow: "Miesięczne przepływy pieniężne",
    chartTitleReceivables: "Wiekowanie należności",
    chartTitleVat: "VAT należny a naliczony",
    revenueCountNote: "Dokumenty: {count}",
    expensesCountNote: "Wydatki: {count}",
  },
  sk: {
    subtitle: "Všetky sumy sú prepočítané na CZK kurzom ČNB uloženým pri každom doklade.",
    net: "Základ",
    vat: "DPH",
    gross: "Spolu",
    count: "Počet",
    original: "Pôvodná mena",
    groupCol: "Skupina",
    monthCol: "Mesiac",
    docCol: "Doklad",
    customerCol: "Odberateľ",
    agingCol: "Omeškanie",
    dueCol: "Dlžná suma",
    dueCzkCol: "Dlžná suma (CZK)",
    notDue: "Pred splatnosťou",
    aging_not_due: "Pred splatnosťou",
    aging_1_30: "1–30 dní",
    aging_31_60: "31–60 dní",
    aging_61_90: "61–90 dní",
    aging_over_90: "Nad 90 dní",
    remind: "Upomenúť",
    pay: "Zapísať platbu",
    vatOutputTitle: "DPH na výstupe",
    vatInputTitle: "DPH na vstupe",
    vatRateCol: "Sadzba / režim",
    vatBaseCol: "Základ (CZK)",
    vatTaxCol: "DPH (CZK)",
    vatSourcesCol: "Doklady",
    incompleteNotice: "Neúplné náklady ({count}) nie sú zahrnuté vo výpočte.",
    incompleteInputsUnknown:
      "Odpoveď neobsahuje počet neúplných nákladov. Súhrny ich môžu vynechávať.",
    noIncompleteExpenses: "Pri vytvorení prehľadu neboli v pracovnom priestore neúplné náklady.",
    thresholdTitle: "Sledovanie obratu na registráciu pre DPH",
    thresholdNote:
      "Pracovný priestor je v režime neplatiteľa DPH. Zákonný ročný limit obratu v Česku je 2 000 000 Kč.",
    exportDesc: "Stiahne aktuálne zobrazený prehľad za obdobie {period} vo zvolenom formáte.",
    exportDone: "Export stiahnutý.",
    archiveStart: "Spustiť export pracovného priestoru",
    archivePending: "Pripravuje sa export pracovného priestoru…",
    archiveReady: "Export pracovného priestoru je pripravený.",
    archiveFailed: "Export pracovného priestoru zlyhal.",
    archiveDownload: "Stiahnuť export pracovného priestoru",
    archiveCheck: "Skontrolovať stav exportu",
    chartTitleRevenue: "Vývoj tržieb",
    chartTitleExpenses: "Vývoj nákladov",
    chartTitleCashflow: "Peňažný tok podľa mesiacov",
    chartTitleReceivables: "Veková štruktúra pohľadávok",
    chartTitleVat: "DPH na výstupe vs. na vstupe",
    revenueCountNote: "Počet dokladov: {count}",
    expensesCountNote: "Počet nákladov: {count}",
  },
  uk: {
    subtitle: "Усі суми перераховано в CZK за курсом ЧНБ, збереженим у кожному документі.",
    net: "База",
    vat: "ПДВ",
    gross: "Разом з ПДВ",
    count: "Кількість",
    original: "Вихідна валюта",
    groupCol: "Група",
    monthCol: "Місяць",
    docCol: "Документ",
    customerCol: "Клієнт",
    agingCol: "Прострочення",
    dueCol: "До сплати",
    dueCzkCol: "До сплати (CZK)",
    notDue: "Термін не настав",
    aging_not_due: "Термін не настав",
    aging_1_30: "1–30 днів",
    aging_31_60: "31–60 днів",
    aging_61_90: "61–90 днів",
    aging_over_90: "Понад 90 днів",
    remind: "Нагадати",
    pay: "Записати платіж",
    vatOutputTitle: "Податкові зобов’язання з ПДВ",
    vatInputTitle: "Податковий кредит з ПДВ",
    vatRateCol: "Ставка / режим",
    vatBaseCol: "База (CZK)",
    vatTaxCol: "ПДВ (CZK)",
    vatSourcesCol: "Документи",
    incompleteNotice: "Неповні витрати ({count}) не враховано в підсумках.",
    incompleteInputsUnknown:
      "У відповіді немає кількості неповних витрат. Підсумки можуть їх не враховувати.",
    noIncompleteExpenses: "На момент створення звіту в робочому просторі не було неповних витрат.",
    thresholdTitle: "Поріг обороту для реєстрації платником ПДВ",
    thresholdNote:
      "Робочий простір не є платником ПДВ. Законодавчий річний поріг обороту в Чехії — 2 000 000 CZK.",
    exportDesc: "Завантажує поточний звіт за період {period} у вибраному форматі.",
    exportDone: "Експорт завантажено.",
    archiveStart: "Почати експорт робочого простору",
    archivePending: "Підготовка експорту робочого простору…",
    archiveReady: "Експорт робочого простору готовий.",
    archiveFailed: "Не вдалося експортувати робочий простір.",
    archiveDownload: "Завантажити експорт робочого простору",
    archiveCheck: "Перевірити стан експорту",
    chartTitleRevenue: "Динаміка доходів",
    chartTitleExpenses: "Динаміка витрат",
    chartTitleCashflow: "Грошовий потік за місяцями",
    chartTitleReceivables: "Дебіторська заборгованість за строками",
    chartTitleVat: "ПДВ: зобов’язання й податковий кредит",
    revenueCountNote: "Документів: {count}",
    expensesCountNote: "Витрат: {count}",
  },
  vi: {
    subtitle: "Mọi số tiền được quy đổi sang CZK theo tỷ giá CNB đã lưu của từng chứng từ.",
    net: "Trước thuế",
    vat: "Thuế GTGT",
    gross: "Tổng cộng",
    count: "Số lượng",
    original: "Tiền tệ gốc",
    groupCol: "Nhóm",
    monthCol: "Tháng",
    docCol: "Chứng từ",
    customerCol: "Khách hàng",
    agingCol: "Tuổi nợ",
    dueCol: "Còn nợ",
    dueCzkCol: "Còn nợ (CZK)",
    notDue: "Chưa đến hạn",
    aging_not_due: "Chưa đến hạn",
    aging_1_30: "1–30 ngày",
    aging_31_60: "31–60 ngày",
    aging_61_90: "61–90 ngày",
    aging_over_90: "Trên 90 ngày",
    remind: "Nhắc thanh toán",
    pay: "Ghi nhận thanh toán",
    vatOutputTitle: "Thuế GTGT đầu ra",
    vatInputTitle: "Thuế GTGT đầu vào",
    vatRateCol: "Thuế suất / cách áp dụng",
    vatBaseCol: "Giá tính thuế (CZK)",
    vatTaxCol: "Thuế GTGT (CZK)",
    vatSourcesCol: "Chứng từ",
    incompleteNotice: "{count} chi phí chưa đầy đủ không được tính vào tổng.",
    incompleteInputsUnknown:
      "Phản hồi không có số lượng chi phí chưa đầy đủ. Tổng có thể chưa tính các chi phí đó.",
    noIncompleteExpenses:
      "Khi tạo báo cáo, không có chi phí chưa đầy đủ trong không gian làm việc này.",
    thresholdTitle: "Ngưỡng doanh thu đăng ký thuế GTGT",
    thresholdNote:
      "Không gian làm việc không phải đối tượng nộp thuế GTGT. Ngưỡng doanh thu hằng năm theo luật Séc là 2.000.000 CZK.",
    exportDesc: "Tải xuống báo cáo hiện tại cho kỳ {period} theo định dạng đã chọn.",
    exportDone: "Đã tải xuống bản xuất.",
    archiveStart: "Bắt đầu xuất dữ liệu không gian làm việc",
    archivePending: "Đang chuẩn bị bản xuất không gian làm việc…",
    archiveReady: "Bản xuất không gian làm việc đã sẵn sàng.",
    archiveFailed: "Xuất dữ liệu không gian làm việc thất bại.",
    archiveDownload: "Tải xuống bản xuất không gian làm việc",
    archiveCheck: "Kiểm tra trạng thái bản xuất",
    chartTitleRevenue: "Xu hướng doanh thu",
    chartTitleExpenses: "Xu hướng chi phí",
    chartTitleCashflow: "Dòng tiền theo tháng",
    chartTitleReceivables: "Tuổi nợ phải thu",
    chartTitleVat: "Thuế GTGT đầu ra so với đầu vào",
    revenueCountNote: "{count} chứng từ",
    expensesCountNote: "{count} chi phí",
  },
});

const GroupByLiteral = Schema.Literals(["month", "contact", "currency", "category"]);
type GroupByLiteral = typeof GroupByLiteral.Type;

const ExportFormatLiteral = Schema.Literals(["csv", "pdf"]);

export const Model = Schema.Struct({
  route: Route,
  groupBy: GroupByLiteral,
  data: Remote.remoteSchema(ReportDataRecord),
  reportSnapshotAt: Schema.NullOr(Schema.Finite),
  exportOpen: Schema.Boolean,
  archiveJob: Schema.NullOr(ExportJobView),
  archiveBusy: Schema.Boolean,
  archiveError: Schema.NullOr(Failure),
  exportFormat: ExportFormatLiteral,
  exporting: Schema.Boolean,
  exportError: Schema.NullOr(Schema.String),
  tax: TaxExport.Model,
});
export type Model = typeof Model.Type;

const loadFreshReport = (
  remote: Remote.Remote<ReportDataRecord>,
): Remote.Remote<ReportDataRecord> => ({
  _tag: "Loading",
  seq: Remote.seqOf(remote) + 1,
});

export const Message = UiSchema.TaggedEnum({
  LoadedReport: {
    seq: Schema.Int,
    report: ReportDataRecord,
    snapshotAt: Schema.Finite.pipe(Schema.NullOr, Schema.optionalKey),
  },
  CacheChanged: {},
  FailedReport: { seq: Schema.Int, failure: Failure },
  ChangedPeriod: { period: Schema.String },
  ChangedGroupBy: { groupBy: GroupByLiteral },
  ClickedRetry: {},
  OpenedExport: {},
  RequestedArchive: {},
  RetriedArchiveStatus: {},
  RestoredArchive: { id: Schema.NullOr(ExportId) },
  ReceivedArchive: { job: ExportJobView },
  FailedArchive: { failure: Failure },
  MissingArchive: { failure: Failure },
  DownloadedArchive: {},
  DownloadArchive: {},
  ClosedExport: {},
  SelectedExportFormat: { format: ExportFormatLiteral },
  SubmittedExport: {},
  CompletedExport: {},
  FailedExport: { failure: Failure },
  Tax: { message: TaxExport.Message },
});
export type Message = typeof Message.Type;

const liftTax = (commands: ReadonlyArray<PageCommand<TaxExport.Message>> | undefined) =>
  Arr.map(commands ?? [], (command) =>
    Command.map(command, (message): Message => Message.Tax({ message })),
  );

const loadReportCommand = (
  workspaceId: string,
  report: ReportKind,
  period: ViewModels.Period,
  groupBy: GroupByLiteral,
  seq: number,
): PageCommand<Message> => {
  const { from, to } = periodToRange(period);
  const needsGroup = report === "revenue" || report === "expenses";
  const effectiveGroup = report === "revenue" && groupBy === "category" ? "month" : groupBy;
  return apiCommand(
    Message,
    "ReportsRun",
    request(
      (client) =>
        client.reports.run({
          params: { workspaceId: WorkspaceId.make(workspaceId), report },
          query: {
            from,
            to,
            groupBy: needsGroup ? effectiveGroup : undefined,
          },
        }),
      (raw): Message =>
        Message.LoadedReport({
          seq,
          report: normalizeReport(raw, report),
          snapshotAt: snapshotTime(raw) ?? null,
        }),
      (failure): Message => Message.FailedReport({ seq, failure }),
    ),
  );
};

const readArchive = (key: string) =>
  apiCommand(
    Message,
    "ReportsRestoreArchive",
    Effect.map(readReportExport(key), (id) => Message.RestoredArchive({ id })),
  );

const startArchive = (workspaceId: WorkspaceId, key: string) =>
  apiCommand(
    Message,
    "ReportsStartArchive",
    settle(
      startReportExport({ workspaceId, key }),
      (job): Message => Message.ReceivedArchive({ job }),
      (failure): Message => Message.FailedArchive({ failure }),
    ),
  );

const clearMissingArchive =
  (key: string, id: ExportId) =>
  <E, R>(operation: Effect.Effect<Message, E, R>) =>
    Effect.tap(operation, (result) =>
      clearReportExport({ key, id }).pipe(
        Effect.when(Effect.succeed(result._tag === "MissingArchive")),
      ),
    );

const archivePollInterval = 2_000;

const checkArchive = (workspaceId: WorkspaceId, key: string, exportId: ExportId, delay = 0) =>
  apiCommand(
    Message,
    "ReportsCheckArchive",
    request(
      (client) =>
        Effect.sleep(delay).pipe(
          Effect.andThen(client.reports.getExport({ params: { workspaceId, exportId } })),
        ),
      (job): Message => Message.ReceivedArchive({ job }),
      (failure): Message =>
        failure.tag === "NotFound"
          ? Message.MissingArchive({ failure })
          : Message.FailedArchive({ failure }),
    ).pipe(clearMissingArchive(key, exportId)),
  );

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const data = Remote.load<ReportDataRecord>(Remote.idle);
  const wsId = ctx.workspace?.id;
  const tax = TaxExport.init(ctx);
  return {
    model: {
      route,
      groupBy: "month",
      data,
      reportSnapshotAt: null,
      exportOpen: false,
      archiveJob: null,
      archiveBusy: false,
      archiveError: null,
      exportFormat: "csv",
      exporting: false,
      exportError: null,
      tax: tax.model,
    },
    commands: [
      ...(wsId === undefined
        ? []
        : [loadReportCommand(wsId, route.report, route.period, "month", Remote.seqOf(data))]),
      ...liftTax(tax.commands),
    ],
  };
});

export const subscriptions = ({ workspace }: PageContext) =>
  workspace === null
    ? []
    : [
        Subscription.make("reports-workspace-cache", workspace.id, (workspaceId) =>
          Stream.map(
            localCacheChanges(workspaceId, ["contacts", "documents", "expenses", "priceListItems"]),
            () => Message.CacheChanged(),
          ),
        ),
      ];

const downloadArchive = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const wsId = ctx.workspace?.id;
  const job = model.archiveJob;
  if (wsId === undefined || job?.status !== "ready" || model.archiveBusy) return { model };
  const key = reportExportKey({ session: ctx.session, workspaceId: wsId });
  const path: `/${string}` = `/api/v1/workspaces/${encodeURIComponent(wsId)}/exports/${encodeURIComponent(job.id)}/file`;
  return {
    model: { ...model, archiveBusy: true, archiveError: null },
    commands: [
      apiCommand(
        Message,
        "ReportsDownloadArchive",
        downloadUrl({
          path,
          onSuccess: (): Message => Message.DownloadedArchive(),
          onFailure: (failure, missing): Message =>
            missing ? Message.MissingArchive({ failure }) : Message.FailedArchive({ failure }),
        }).pipe(clearMissingArchive(key, job.id)),
      ),
    ],
  };
};

const resumeArchive = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const workspaceId = ctx.workspace?.id;
  if (workspaceId === undefined || model.archiveBusy) return { model };
  const key = reportExportKey({ session: ctx.session, workspaceId });
  const job = model.archiveJob;
  return {
    model: { ...model, archiveBusy: true, archiveError: null },
    commands: [job === null ? readArchive(key) : checkArchive(workspaceId, key, job.id)],
  };
};

const archiveHandlers = (model: Model, ctx: PageContext) => {
  const wsId = ctx.workspace?.id;
  return {
    OpenedExport: () => resumeArchive({ ...model, exportOpen: true, exportError: null }, ctx),
    RequestedArchive: () => {
      if (wsId === undefined || model.archiveBusy) return { model };
      return {
        model: { ...model, archiveBusy: true, archiveError: null, archiveJob: null },
        commands: [
          startArchive(wsId, reportExportKey({ session: ctx.session, workspaceId: wsId })),
        ],
      };
    },
    RetriedArchiveStatus: () => resumeArchive(model, ctx),
    RestoredArchive: ({ id }) =>
      id === null || wsId === undefined
        ? { model: { ...model, archiveBusy: false, archiveJob: null } }
        : {
            model,
            commands: [
              checkArchive(wsId, reportExportKey({ session: ctx.session, workspaceId: wsId }), id),
            ],
          },
    ReceivedArchive: ({ job }) => {
      const polling = job.status === "running" && model.exportOpen;
      return {
        model: { ...model, archiveJob: job, archiveBusy: polling, archiveError: null },
        commands:
          polling && wsId !== undefined
            ? [
                checkArchive(
                  wsId,
                  reportExportKey({ session: ctx.session, workspaceId: wsId }),
                  job.id,
                  archivePollInterval,
                ),
              ]
            : [],
      };
    },
    FailedArchive: ({ failure }) => ({
      model: { ...model, archiveBusy: false, archiveError: failure },
    }),
    MissingArchive: ({ failure }) => ({
      model: { ...model, archiveBusy: false, archiveJob: null, archiveError: failure },
    }),
    DownloadArchive: () => downloadArchive(model, ctx),
    DownloadedArchive: () => ({
      model: { ...model, archiveBusy: false },
      outMessage: Intent_.toast(tLocal(ctx.locale, "exportDone"), "info"),
    }),
  } satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;
};

const reloadReport = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const wsId = ctx.workspace?.id;
  const { route, groupBy } = model;
  const data = loadFreshReport(model.data);
  return {
    model: { ...model, data, reportSnapshotAt: null },
    commands:
      wsId === undefined
        ? []
        : [loadReportCommand(wsId, route.report, route.period, groupBy, Remote.seqOf(data))],
  };
};

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> => {
  const tr = translator(ctx.locale);
  const route = model.route;
  const wsId = ctx.workspace?.id;

  return Message.match(message, {
    CacheChanged: () => (wsId === undefined ? { model } : reloadReport(model, ctx)),
    LoadedReport: ({ seq, report, snapshotAt }) => {
      const data = Remote.succeed(model.data, seq, report);
      return {
        model: {
          ...model,
          data,
          reportSnapshotAt: data === model.data ? model.reportSnapshotAt : (snapshotAt ?? null),
        },
      };
    },

    FailedReport: ({ seq, failure }) => {
      const data = Remote.fail(model.data, seq, failure);
      return {
        model: {
          ...model,
          data,
          reportSnapshotAt: data === model.data ? model.reportSnapshotAt : null,
        },
      };
    },

    ChangedPeriod: ({ period }) => {
      const nextRoute: Route = {
        _tag: "Reports",
        ws: route.ws,
        report: route.report,
        period: ViewModels.Period.make(period),
      };
      return {
        model,
        outMessage: Intent_.navigate(href(nextRoute), false),
      };
    },

    ChangedGroupBy: ({ groupBy }) => reloadReport({ ...model, groupBy }, ctx),
    ClickedRetry: () => reloadReport(model, ctx),

    ...archiveHandlers(model, ctx),
    ClosedExport: () => ({
      model: { ...model, exportOpen: false, exporting: false, exportError: null },
    }),

    SelectedExportFormat: ({ format }) => ({
      model: { ...model, exportFormat: format, exportError: null },
    }),

    SubmittedExport: () => {
      if (wsId === undefined || model.exporting) return { model };
      const { from, to } = periodToRange(route.period);
      const query = new URLSearchParams({
        format: model.exportFormat,
        from,
        to,
      });
      if (route.report === "revenue" || route.report === "expenses") {
        query.set("groupBy", model.groupBy);
      }
      const path: `/${string}` = `/api/v1/workspaces/${encodeURIComponent(wsId)}/reports/${encodeURIComponent(route.report)}/export?${query.toString()}`;
      const filename = `kvitbit-${route.report}-${route.period}.${model.exportFormat}`;
      return {
        model: { ...model, exporting: true, exportError: null },
        commands: [
          apiCommand(
            Message,
            "ReportsExport",
            downloadUrl({
              path,
              filename,
              onSuccess: () => Message.CompletedExport(),
              onFailure: (failure) => Message.FailedExport({ failure }),
            }),
          ),
        ],
      };
    },

    CompletedExport: () => ({
      model: { ...model, exporting: false, exportOpen: false },
      outMessage: Intent_.toast(tLocal(ctx.locale, "exportDone"), "info"),
    }),

    FailedExport: ({ failure }) => ({
      model: { ...model, exporting: false, exportError: textOf(tr, failure.text) },
    }),

    Tax: ({ message: taxMessage }) => {
      const next = TaxExport.update(model.tax, taxMessage, ctx);
      return {
        model: { ...model, tax: next.model },
        commands: liftTax(next.commands),
        outMessage: next.outMessage,
      };
    },
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);
});

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, (model: Model, ctx: PageContext): string => {
  const tr = translator(ctx.locale);
  const route = model.route;
  return `${tr.t("reports.suite.title")} · ${enumLabel(tr, "reportKind", route.report)}`;
});

// --- Report charts ------------------------

const reportBarChart = (
  chartTitle: string,
  items: ReadonlyArray<{
    readonly label: string;
    readonly value: number;
    readonly secondary?: number;
    readonly tone?: "primary" | "secondary" | "overdue";
  }>,
  legend?: ReadonlyArray<{ readonly label: string; readonly cls: string }>,
): Markup => {
  const groups = Arr.map(items, (item) => ({
    label: item.label,
    bars: [
      {
        value: item.value,
        tone:
          item.tone === "overdue" || item.tone === "secondary" ? item.tone : ("primary" as const),
      },
      ...(item.secondary === undefined
        ? []
        : [{ value: item.secondary, tone: "secondary" as const }]),
    ],
  }));

  return (
    <Card>
      <div class={"flex flex-col gap-3"}>
        <div data-slot={"spread"} class={ui.spread}>
          <h2>{chartTitle}</h2>
          {legend !== undefined && legend.length > 0 && (
            <div class={"flex flex-wrap gap-3.5 text-xs text-on-surface-variant"}>
              {Arr.map(legend, (l) => (
                <span class={"inline-flex items-center gap-1.5"}>
                  <span class={cn("inline-block size-2.5 rounded-xs", l.cls)} />
                  {l.label}
                </span>
              ))}
            </div>
          )}
        </div>
        <BarChart label={chartTitle} groups={groups} />
      </div>
    </Card>
  );
};

// --- Per-report renderers ------------------------------------------------------------------------

const viewAmountReportTable = (
  tr: ReturnType<typeof translator>,
  ctx: PageContext,
  data: RevenueReportRecord | ExpensesReportRecord,
): Markup =>
  data.rows.length === 0 ? (
    <EmptyState title={tr.t("reports.suite.empty")} />
  ) : (
    <Table<(RevenueReportRecord | ExpensesReportRecord)["rows"][number]>
      caption={enumLabel(tr, "reportKind", data.report)}
      rows={data.rows}
      rowKey={(r) => r.key}
      columns={[
        {
          header: tLocal(ctx.locale, "groupCol"),
          cell: (r) => {
            if (r.label !== null) return r.label;
            if (data.groupBy === "month") return Format.formatMonth(ctx.locale, r.key);
            return r.key === "" ? "—" : r.key;
          },
        },
        {
          header: tLocal(ctx.locale, "count"),
          align: "end",
          numeric: true,
          cell: (r) => String(r.count),
        },
        ...(data.groupBy === "currency"
          ? [
              {
                header: tLocal(ctx.locale, "original"),
                align: "end" as const,
                numeric: true,
                cell: (r: RevenueReportRecord["rows"][number]) =>
                  r.original === null
                    ? "—"
                    : moneyText(ctx.locale, r.original.amount, r.original.currency),
              },
            ]
          : []),
        {
          header: tLocal(ctx.locale, "net"),
          align: "end",
          numeric: true,
          cell: (r) => moneyText(ctx.locale, r.net.amount, r.net.currency),
        },
        {
          header: tLocal(ctx.locale, "vat"),
          align: "end",
          numeric: true,
          cell: (r) => moneyText(ctx.locale, r.vat.amount, r.vat.currency),
        },
        {
          header: tLocal(ctx.locale, "gross"),
          align: "end",
          numeric: true,
          cell: (r) => <strong>{moneyText(ctx.locale, r.gross.amount, r.gross.currency)}</strong>,
        },
      ]}
    />
  );

const incompleteExpenseNotice = (ctx: PageContext, count: number | null): Markup => {
  if (count === null) {
    return <Banner text={tLocal(ctx.locale, "incompleteInputsUnknown")} tone="warning" />;
  }
  if (count === 0) {
    return <Banner text={tLocal(ctx.locale, "noIncompleteExpenses")} tone="info" />;
  }
  return <Banner text={tLocal(ctx.locale, "incompleteNotice", { count })} tone="warning" />;
};

const renderAmountReport = (
  ctx: PageContext,
  data: RevenueReportRecord | ExpensesReportRecord,
): Markup => {
  const tr = translator(ctx.locale);
  const isExpenses = data.report === "expenses";
  const kpis = (
    <div class={"grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3"}>
      <Kpi
        label={tLocal(ctx.locale, "net")}
        value={moneyText(ctx.locale, data.totals.net.amount, data.totals.net.currency)}
      />
      <Kpi
        label={tLocal(ctx.locale, "vat")}
        value={moneyText(ctx.locale, data.totals.vat.amount, data.totals.vat.currency)}
      />
      <Kpi
        label={tLocal(ctx.locale, "gross")}
        value={moneyText(ctx.locale, data.totals.gross.amount, data.totals.gross.currency)}
        note={tLocal(ctx.locale, isExpenses ? "expensesCountNote" : "revenueCountNote", {
          count: data.totals.count,
        })}
      />
    </div>
  );

  const chart =
    data.rows.length === 0
      ? View.text("")
      : reportBarChart(
          tLocal(ctx.locale, isExpenses ? "chartTitleExpenses" : "chartTitleRevenue"),
          Arr.map(data.rows.slice(0, 12), (r) => ({
            label: r.label ?? r.key,
            value: parseUserDecimal(r.gross.amount) ?? 0,
            tone: isExpenses ? "secondary" : "primary",
          })),
        );

  const tableEl = viewAmountReportTable(tr, ctx, data);

  return (
    <div class={ui.stack}>
      {data.report === "expenses" && incompleteExpenseNotice(ctx, data.incomplete)}
      {kpis}
      {chart}
      {tableEl}
    </div>
  );
};

const renderCashflowChart = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  points: CashflowReportRecord["points"],
): Markup =>
  points.length === 0 ? (
    <EmptyState title={tr.t("reports.suite.empty")} />
  ) : (
    reportBarChart(
      tLocal(ctx.locale, "chartTitleCashflow"),
      Arr.map(points, (pt) => ({
        label: pt.month,
        value: parseUserDecimal(pt.in.amount) ?? 0,
        secondary: parseUserDecimal(pt.out.amount) ?? 0,
      })),
      [
        { label: tr.t("reports.suite.cashflow.in"), cls: "bg-primary" },
        { label: tr.t("reports.suite.cashflow.out"), cls: "bg-tertiary" },
      ],
    )
  );

const renderCashflowTable = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  points: CashflowReportRecord["points"],
): Markup =>
  points.length === 0 ? (
    View.text("")
  ) : (
    <Table<CashflowReportRecord["points"][number]>
      caption={enumLabel(tr, "reportKind", "cashflow")}
      rows={points}
      rowKey={(p) => p.month}
      columns={[
        {
          header: tLocal(ctx.locale, "monthCol"),
          cell: (p) => Format.formatMonth(ctx.locale, p.month),
        },
        {
          header: tr.t("reports.suite.cashflow.in"),
          align: "end",
          numeric: true,
          cell: (p) => moneyText(ctx.locale, p.in.amount, p.in.currency),
        },
        {
          header: tr.t("reports.suite.cashflow.out"),
          align: "end",
          numeric: true,
          cell: (p) => moneyText(ctx.locale, p.out.amount, p.out.currency),
        },
        {
          header: tr.t("reports.suite.cashflow.net"),
          align: "end",
          numeric: true,
          cell: (p) => <strong>{moneyText(ctx.locale, p.net.amount, p.net.currency)}</strong>,
        },
      ]}
    />
  );

const renderCashflowReport = (ctx: PageContext, data: CashflowReportRecord): Markup => {
  const tr = translator(ctx.locale);
  return (
    <div class={ui.stack}>
      <div class={"grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3"}>
        <Kpi
          label={tr.t("reports.suite.cashflow.in")}
          value={moneyText(ctx.locale, data.totals.in.amount, data.totals.in.currency)}
        />
        <Kpi
          label={tr.t("reports.suite.cashflow.out")}
          value={moneyText(ctx.locale, data.totals.out.amount, data.totals.out.currency)}
        />
        <Kpi
          label={tr.t("reports.suite.cashflow.net")}
          value={moneyText(ctx.locale, data.totals.net.amount, data.totals.net.currency)}
        />
      </div>
      {renderCashflowChart(ctx, tr, data.points)}
      {renderCashflowTable(ctx, tr, data.points)}
    </div>
  );
};

type ReceivableDocRow = ReceivablesReportRecord["buckets"][number]["documents"][number];

function renderReceivablesReport(
  ctx: PageContext,
  data: ReceivablesReportRecord,
  wsSlug: string,
): Markup {
  const tr = translator(ctx.locale);
  const allDocs = Arr.flatMap(data.buckets, (b) => b.documents);
  return (
    <div class={ui.stack}>
      <div class={"grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3"}>
        <Kpi
          label={tr.t("reports.suite.receivables.unpaid")}
          value={moneyText(ctx.locale, data.total.amount, data.total.currency)}
        />
        <Kpi
          label={tr.t("reports.suite.receivables.overdue")}
          value={moneyText(ctx.locale, data.overdue.total.amount, data.overdue.total.currency)}
          note={tLocal(ctx.locale, "revenueCountNote", { count: data.overdue.count })}
        />
      </div>
      {renderReceivablesChart(ctx, data.buckets)}
      {renderReceivablesTable(ctx, tr, allDocs, wsSlug)}
    </div>
  );
}

function renderReceivablesChart(
  ctx: PageContext,
  buckets: ReceivablesReportRecord["buckets"],
): Markup {
  if (buckets.length === 0) return View.text("");
  return reportBarChart(
    tLocal(ctx.locale, "chartTitleReceivables"),
    Arr.map(buckets, (b) => ({
      label: tLocal(ctx.locale, `aging_${b.bucket}`),
      value: parseUserDecimal(b.total.amount) ?? 0,
      tone: b.bucket === "not_due" ? "primary" : "overdue",
    })),
  );
}

function renderReceivablesTable(
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  allDocs: ReadonlyArray<ReceivableDocRow>,
  wsSlug: string,
): Markup {
  if (allDocs.length === 0) return <EmptyState title={tr.t("reports.suite.empty")} />;
  return (
    <Table<ReceivableDocRow>
      caption={enumLabel(tr, "reportKind", "receivables")}
      rows={allDocs}
      rowKey={(d) => d.id}
      columns={[
        {
          header: tLocal(ctx.locale, "docCol"),
          cell: (d) => (
            <a
              data-row-primary="true"
              href={href({
                _tag: "Document",
                ws: WorkspaceSlug.make(wsSlug),
                id: DocumentId.make(d.id),
                tab: "preview",
              })}
            >
              <Mono value={d.number ?? Str.slice(0, 8)(d.id)} />
            </a>
          ),
        },
        {
          header: tLocal(ctx.locale, "customerCol"),
          cell: (d) => d.contact.name,
        },
        {
          header: tLocal(ctx.locale, "agingCol"),
          cell: (d) => renderReceivableAgingBadge(ctx, tr, d.daysOverdue),
        },
        {
          header: tLocal(ctx.locale, "dueCol"),
          align: "end",
          numeric: true,
          cell: (d) => (
            <strong>{moneyText(ctx.locale, d.outstanding.amount, d.outstanding.currency)}</strong>
          ),
        },
        {
          header: tLocal(ctx.locale, "dueCzkCol"),
          align: "end",
          numeric: true,
          cell: (d) => moneyText(ctx.locale, d.outstandingCzk.amount, d.outstandingCzk.currency),
        },
        {
          header: "",
          align: "end",
          cell: (d) => renderReceivableAction(ctx, wsSlug, d),
        },
      ]}
    />
  );
}

function renderReceivableAgingBadge(
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  daysOverdue: number,
): Markup {
  return daysOverdue > 0 ? (
    <Badge label={tr.t("common.time.daysOverdue", { count: daysOverdue })} tone={"overdue"} />
  ) : (
    <Badge label={tLocal(ctx.locale, "notDue")} tone={"neutral"} />
  );
}

function renderReceivableAction(ctx: PageContext, wsSlug: string, doc: ReceivableDocRow): Markup {
  const overdue = doc.daysOverdue > 0;
  return (
    <LinkButton
      label={tLocal(ctx.locale, overdue ? "remind" : "pay")}
      href={href({
        _tag: "Document",
        ws: WorkspaceSlug.make(wsSlug),
        id: DocumentId.make(doc.id),
        tab: "payments",
        dialog: overdue ? "send" : "payment",
      })}
      small={true}
    />
  );
}

const viewVatThreshold = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  isNonVatPayer: boolean,
  ratio: number,
  outputBaseSum: number,
): Markup =>
  isNonVatPayer ? (
    <Card>
      <div class={"flex flex-col gap-2"}>
        <div data-slot={"spread"} class={ui.spread}>
          <h2>{tLocal(ctx.locale, "thresholdTitle")}</h2>
          <Badge label={`${ratio} %`} tone={ratio >= 80 ? "overdue" : "proforma"} />
        </div>
        <p>
          {tr.t("reports.suite.vat.thresholdHint", {
            amount: moneyText(ctx.locale, String(outputBaseSum), "CZK"),
            threshold: moneyText(ctx.locale, String(TURNOVER_THRESHOLD_CZK), "CZK"),
          })}
        </p>
        <div class={"h-2 w-full overflow-hidden rounded-badge bg-surface-container-high"}>
          <div
            class={cn(
              "h-full transition-[width] duration-[var(--kb-motion-duration-indicator)] ease-[var(--kb-motion-ease-standard)] motion-reduce:transition-none",
              ratio >= 80 ? "bg-error" : "bg-primary",
            )}
            style={{ width: `${ratio}%` }}
          />
        </div>
        <p class={cn(ui.small, ui.muted)}>{tLocal(ctx.locale, "thresholdNote")}</p>
      </div>
    </Card>
  ) : (
    View.text("")
  );

const renderVatSummaryReport = (ctx: PageContext, data: VatSummaryReportRecord): Markup => {
  const tr = translator(ctx.locale);
  const isNonVatPayer = ctx.workspace?.taxRegime === "non_vat_payer";
  const outputBaseSum = Arr.reduce(
    data.output,
    0,
    (acc, line) => acc + (parseUserDecimal(line.base.amount) ?? 0),
  );
  const ratio = Math.min(100, Math.round((outputBaseSum / TURNOVER_THRESHOLD_CZK) * 100));

  const thresholdCard = viewVatThreshold(ctx, tr, isNonVatPayer, ratio, outputBaseSum);

  const renderLines = (sectionTitle: string, lines: VatSummaryReportRecord["output"]): Markup => (
    <Card>
      <CardTitle title={sectionTitle} />
      {lines.length === 0 ? (
        <p class={ui.muted}>{tr.t("reports.suite.empty")}</p>
      ) : (
        <Table<VatSummaryReportRecord["output"][number]>
          caption={sectionTitle}
          rows={lines}
          rowKey={(l) => `${l.month}-${l.treatment}-${l.ratePercent}`}
          columns={[
            {
              header: tLocal(ctx.locale, "monthCol"),
              cell: (l) => Format.formatMonth(ctx.locale, l.month),
            },
            {
              header: tLocal(ctx.locale, "vatRateCol"),
              cell: (l) =>
                `${enumLabel(tr, "vatTreatment", Schema.is(VatTreatment)(l.treatment) ? l.treatment : "standard")} (${l.ratePercent} %)`,
            },
            {
              header: tLocal(ctx.locale, "vatBaseCol"),
              align: "end",
              numeric: true,
              cell: (l) => moneyText(ctx.locale, l.base.amount, l.base.currency),
            },
            {
              header: tLocal(ctx.locale, "vatTaxCol"),
              align: "end",
              numeric: true,
              cell: (l) => <strong>{moneyText(ctx.locale, l.vat.amount, l.vat.currency)}</strong>,
            },
            {
              header: tLocal(ctx.locale, "vatSourcesCol"),
              align: "end",
              numeric: true,
              cell: (l) => String(l.documents.length),
            },
          ]}
        />
      )}
    </Card>
  );

  return (
    <div class={ui.stack}>
      {incompleteExpenseNotice(ctx, data.incomplete)}
      {thresholdCard}
      <div class={"grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3"}>
        <Kpi
          label={tr.t("reports.suite.vat.output")}
          value={moneyText(ctx.locale, data.totals.output.amount, data.totals.output.currency)}
        />
        <Kpi
          label={tr.t("reports.suite.vat.input")}
          value={moneyText(ctx.locale, data.totals.input.amount, data.totals.input.currency)}
        />
        <Kpi
          label={tr.t("reports.suite.vat.balance")}
          value={moneyText(ctx.locale, data.totals.payable.amount, data.totals.payable.currency)}
        />
      </div>
      {reportBarChart(tLocal(ctx.locale, "chartTitleVat"), [
        {
          label: tr.t("reports.suite.vat.output"),
          value: parseUserDecimal(data.totals.output.amount) ?? 0,
          tone: "primary",
        },
        {
          label: tr.t("reports.suite.vat.input"),
          value: parseUserDecimal(data.totals.input.amount) ?? 0,
          tone: "secondary",
        },
      ])}
      {renderLines(tLocal(ctx.locale, "vatOutputTitle"), data.output)}
      {renderLines(tLocal(ctx.locale, "vatInputTitle"), data.input)}
    </div>
  );
};

const renderProfitReport = (ctx: PageContext, data: ProfitReportRecord): Markup => {
  const tr = translator(ctx.locale);
  return (
    <div class={ui.stack}>
      {incompleteExpenseNotice(ctx, data.incomplete)}
      <div class={"grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3"}>
        <Kpi
          label={tr.t("reports.suite.profit.revenue")}
          value={moneyText(ctx.locale, data.totals.revenue.amount, data.totals.revenue.currency)}
        />
        <Kpi
          label={tr.t("reports.suite.profit.expenses")}
          value={moneyText(ctx.locale, data.totals.expenses.amount, data.totals.expenses.currency)}
        />
        <Kpi
          label={tr.t("reports.suite.profit.result")}
          value={moneyText(ctx.locale, data.totals.profit.amount, data.totals.profit.currency)}
        />
      </div>
      {data.rows.length === 0 ? (
        <EmptyState title={tr.t("reports.suite.empty")} />
      ) : (
        <Table<ProfitReportRecord["rows"][number]>
          caption={enumLabel(tr, "reportKind", "profit")}
          rows={data.rows}
          rowKey={(r) => r.month}
          columns={[
            {
              header: tLocal(ctx.locale, "monthCol"),
              cell: (r) => Format.formatMonth(ctx.locale, r.month),
            },
            {
              header: tr.t("reports.suite.profit.revenue"),
              align: "end",
              numeric: true,
              cell: (r) => moneyText(ctx.locale, r.revenue.amount, r.revenue.currency),
            },
            {
              header: tr.t("reports.suite.profit.expenses"),
              align: "end",
              numeric: true,
              cell: (r) => moneyText(ctx.locale, r.expenses.amount, r.expenses.currency),
            },
            {
              header: tr.t("reports.suite.profit.result"),
              align: "end",
              numeric: true,
              cell: (r) => (
                <strong>{moneyText(ctx.locale, r.profit.amount, r.profit.currency)}</strong>
              ),
            },
          ]}
        />
      )}
    </div>
  );
};

const viewReportControls = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  route: Route,
  groupItems: ReadonlyArray<GroupByLiteral>,
): Markup => (
  <div data-slot={"report-controls"} class={"flex flex-wrap items-center justify-between gap-3"}>
    <div class={ui.row}>
      <Select
        id={"reports-period"}
        label={tr.t("reports.suite.period")}
        value={route.period}
        class={"w-auto min-w-35"}
        options={periodOptions(route.period, ctx.locale)}
        onChange={(period) => send(Message.ChangedPeriod({ period }))}
      />
      {groupItems.length > 0 && (
        <Segmented
          label={tr.t("reports.suite.groupBy")}
          selected={model.groupBy}
          items={Arr.map(groupItems, (g) => ({
            id: g,
            label: enumLabel(tr, "reportGroupBy", g),
          }))}
          onSelect={(id) =>
            Schema.is(GroupByLiteral)(id)
              ? send(Message.ChangedGroupBy({ groupBy: id }))
              : undefined
          }
        />
      )}
    </div>
    <Button
      label={tr.t("reports.suite.export")}
      variant={"primary"}
      icon={<Icon name={"download"} size={16} />}
      onClick={send(Message.OpenedExport())}
    />
  </div>
);

const REPORT_SKELETON_KPI_GRID = "grid grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3";

const renderAmountReportSkeleton = (ctx: PageContext): Markup => (
  <div class={ui.stack} aria-busy={String(true)}>
    <div class={REPORT_SKELETON_KPI_GRID}>
      <SkeletonKpi label={tLocal(ctx.locale, "net")} />
      <SkeletonKpi label={tLocal(ctx.locale, "vat")} />
      <SkeletonKpi label={tLocal(ctx.locale, "gross")} />
    </div>
    <Card>
      <SkeletonBarChart columns={6} />
    </Card>
    <SkeletonTable
      headers={[
        tLocal(ctx.locale, "groupCol"),
        { label: tLocal(ctx.locale, "net"), align: "end" },
        { label: tLocal(ctx.locale, "vat"), align: "end" },
        { label: tLocal(ctx.locale, "gross"), align: "end" },
      ]}
      rows={5}
    />
  </div>
);

const renderCashflowReportSkeleton = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
): Markup => (
  <div class={ui.stack} aria-busy={String(true)}>
    <div class={REPORT_SKELETON_KPI_GRID}>
      <SkeletonKpi label={tr.t("reports.suite.cashflow.in")} />
      <SkeletonKpi label={tr.t("reports.suite.cashflow.out")} />
      <SkeletonKpi label={tr.t("reports.suite.cashflow.net")} />
    </div>
    <Card>
      <SkeletonBarChart
        columns={12}
        paired={true}
        legend={[
          { label: tr.t("reports.suite.cashflow.in"), cls: "bg-primary" },
          { label: tr.t("reports.suite.cashflow.out"), cls: "bg-tertiary" },
        ]}
      />
    </Card>
    <SkeletonTable
      headers={[
        tLocal(ctx.locale, "monthCol"),
        { label: tr.t("reports.suite.cashflow.in"), align: "end" },
        { label: tr.t("reports.suite.cashflow.out"), align: "end" },
        { label: tr.t("reports.suite.cashflow.net"), align: "end" },
      ]}
      rows={5}
    />
  </div>
);

const renderReceivablesReportSkeleton = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
): Markup => (
  <div class={ui.stack} aria-busy={String(true)}>
    <div class={REPORT_SKELETON_KPI_GRID}>
      <SkeletonKpi label={tr.t("reports.suite.receivables.unpaid")} />
      <SkeletonKpi label={tr.t("reports.suite.receivables.overdue")} />
    </div>
    <Card>
      <SkeletonBarChart columns={5} />
    </Card>
    <SkeletonTable
      headers={[
        tLocal(ctx.locale, "docCol"),
        tLocal(ctx.locale, "customerCol"),
        tLocal(ctx.locale, "agingCol"),
        { label: tLocal(ctx.locale, "dueCol"), align: "end" },
        { label: tLocal(ctx.locale, "dueCzkCol"), align: "end" },
        { label: "", align: "end" },
      ]}
      rows={5}
    />
  </div>
);

const renderVatSummaryReportSkeleton = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
): Markup => {
  const vatHeaders: ReadonlyArray<SkeletonHeader> = [
    tLocal(ctx.locale, "monthCol"),
    tLocal(ctx.locale, "vatRateCol"),
    { label: tLocal(ctx.locale, "vatBaseCol"), align: "end" },
    { label: tLocal(ctx.locale, "vatTaxCol"), align: "end" },
    { label: tLocal(ctx.locale, "vatSourcesCol"), align: "end" },
  ];
  return (
    <div class={ui.stack} aria-busy={String(true)}>
      <div class={REPORT_SKELETON_KPI_GRID}>
        <SkeletonKpi label={tr.t("reports.suite.vat.output")} />
        <SkeletonKpi label={tr.t("reports.suite.vat.input")} />
        <SkeletonKpi label={tr.t("reports.suite.vat.balance")} />
      </div>
      <Card>
        <SkeletonBarChart columns={2} />
      </Card>
      <Card>
        <CardTitle title={tLocal(ctx.locale, "vatOutputTitle")} />
        <SkeletonTable headers={vatHeaders} rows={3} />
      </Card>
      <Card>
        <CardTitle title={tLocal(ctx.locale, "vatInputTitle")} />
        <SkeletonTable headers={vatHeaders} rows={3} />
      </Card>
    </div>
  );
};

const renderProfitReportSkeleton = (
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
): Markup => (
  <div class={ui.stack} aria-busy={String(true)}>
    <div class={REPORT_SKELETON_KPI_GRID}>
      <SkeletonKpi label={tr.t("reports.suite.profit.revenue")} />
      <SkeletonKpi label={tr.t("reports.suite.profit.expenses")} />
      <SkeletonKpi label={tr.t("reports.suite.profit.result")} />
    </div>
    <SkeletonTable
      headers={[
        tLocal(ctx.locale, "monthCol"),
        { label: tr.t("reports.suite.profit.revenue"), align: "end" },
        { label: tr.t("reports.suite.profit.expenses"), align: "end" },
        { label: tr.t("reports.suite.profit.result"), align: "end" },
      ]}
      rows={5}
    />
  </div>
);

const REPORT_SKELETONS: Readonly<
  Record<Route["report"], (ctx: PageContext, tr: ReturnType<typeof translator>) => Markup>
> = {
  revenue: (ctx) => renderAmountReportSkeleton(ctx),
  expenses: (ctx) => renderAmountReportSkeleton(ctx),
  cashflow: renderCashflowReportSkeleton,
  receivables: renderReceivablesReportSkeleton,
  vat_summary: renderVatSummaryReportSkeleton,
  profit: renderProfitReportSkeleton,
};

const viewReportBody = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  route: Route,
  loaded: ReportDataRecord | undefined,
): Markup => {
  if (model.data._tag === "Loading" || model.data._tag === "Idle") {
    return REPORT_SKELETONS[route.report](ctx, tr);
  }
  if (model.data._tag === "Failed") {
    return (
      <Banner
        text={textOf(tr, model.data.failure.text)}
        tone={"error"}
        action={
          <Button
            label={tr.t("common.action.retry")}
            small={true}
            onClick={send(Message.ClickedRetry())}
          />
        }
      />
    );
  }
  if (loaded === undefined) return View.text("");
  switch (loaded.report) {
    case "revenue":
    case "expenses":
      return renderAmountReport(ctx, loaded);
    case "cashflow":
      return renderCashflowReport(ctx, loaded);
    case "receivables":
      return renderReceivablesReport(ctx, loaded, route.ws);
    case "vat_summary":
      return renderVatSummaryReport(ctx, loaded);
    case "profit":
      return renderProfitReport(ctx, loaded);
  }
};

const archiveStatus = (model: Model, ctx: PageContext): string => {
  if (model.archiveError !== null) return textOf(translator(ctx.locale), model.archiveError.text);
  switch (model.archiveJob?.status) {
    case "ready":
      return tLocal(ctx.locale, "archiveReady");
    case "failed":
      return tLocal(ctx.locale, "archiveFailed");
    default:
      return model.archiveBusy ? tLocal(ctx.locale, "archivePending") : "";
  }
};

const viewArchive = (model: Model, ctx: PageContext, send: Send<Message>): Markup => (
  <div class="grid gap-2 border-t border-outline-variant pt-3">
    <h3 class={ui.fieldLabel}>{translator(ctx.locale).t("reports.dataExport.title")}</h3>
    <p role="status" class={ui.muted}>
      {archiveStatus(model, ctx)}
    </p>
    <div class="flex flex-wrap gap-2">
      <Button
        label={tLocal(ctx.locale, "archiveStart")}
        busy={model.archiveBusy}
        onClick={send(Message.RequestedArchive())}
      />
      {model.archiveError !== null && (
        <Button
          label={tLocal(ctx.locale, "archiveCheck")}
          onClick={send(Message.RetriedArchiveStatus())}
        />
      )}
      {model.archiveJob?.status === "ready" && (
        <Button
          label={tLocal(ctx.locale, "archiveDownload")}
          busy={model.archiveBusy}
          onClick={send(Message.DownloadArchive())}
        />
      )}
    </div>
  </div>
);

const viewExportDialog = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  route: Route,
): Markup =>
  !model.exportOpen ? (
    View.text("")
  ) : (
    <Dialog
      id={"reports-export-dialog"}
      title={tr.t("reports.export.title")}
      onClose={send(Message.ClosedExport())}
      body={[
        <p class={ui.muted}>{tLocal(ctx.locale, "exportDesc", { period: route.period })}</p>,
        ...(model.exportError !== null ? [<Banner text={model.exportError} tone={"error"} />] : []),
        <div data-slot={"field"} class={ui.field}>
          <span class={ui.fieldLabel}>{tr.t("reports.export.format")}</span>
          <Segmented
            label={tr.t("reports.export.format")}
            selected={model.exportFormat}
            items={[
              { id: "csv", label: enumLabel(tr, "exportFormat", "csv") },
              { id: "pdf", label: enumLabel(tr, "exportFormat", "pdf") },
            ]}
            onSelect={(id) =>
              Schema.is(ExportFormatLiteral)(id)
                ? send(Message.SelectedExportFormat({ format: id }))
                : undefined
            }
          />
        </div>,
        viewArchive(model, ctx, send),
      ]}
      actions={[
        <Button label={tr.t("common.action.cancel")} onClick={send(Message.ClosedExport())} />,
        <Button
          label={tr.t("common.action.download")}
          variant={"primary"}
          busy={model.exporting}
          icon={<Icon name={"download"} size={16} />}
          onClick={send(Message.SubmittedExport())}
        />,
      ]}
    />
  );

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const tr = translator(ctx.locale);
  const route = model.route;
  const loaded = Remote.dataOf(model.data);

  const tabItems = Arr.map(REPORT_TABS, (kind) => ({
    id: kind,
    label: enumLabel(tr, "reportKind", kind),
    href: href({ _tag: "Reports", ws: route.ws, report: kind, period: route.period }),
  }));

  let groupItems: ReadonlyArray<"month" | "contact" | "currency" | "category"> = [];
  if (route.report === "revenue") groupItems = ["month", "contact", "currency"];
  else if (route.report === "expenses") groupItems = ["month", "contact", "currency", "category"];

  const controls = viewReportControls(model, ctx, send, tr, route, groupItems);

  const body = viewReportBody(model, ctx, send, tr, route, loaded);

  const exportModal = viewExportDialog(model, ctx, send, tr, route);

  return (
    <Page>
      <PageHeader title={tr.t("reports.suite.title")} subtitle={tLocal(ctx.locale, "subtitle")} />
      <Card data-testid="tax-export-shortcut">
        <div
          class={"flex flex-col gap-3 @panel:flex-row @panel:items-center @panel:justify-between"}
        >
          <div class={"grid gap-1"}>
            <CardTitle title={tr.t("reports.tax.title")} />
          </div>
          <LinkButton
            label={taxExportEntryLabel(ctx.locale, "open")}
            href={"#tax-export-panel"}
            testId={"tax-export-entry"}
          />
        </div>
      </Card>
      <Tabs label={tr.t("reports.suite.title")} items={tabItems} selected={route.report} />
      {controls}
      <CachedReadNotice locale={ctx.locale} confirmedAt={model.reportSnapshotAt} />
      {body}
      {TaxExport.view(model.tax, ctx, (message) => send(Message.Tax({ message })))}
      {exportModal}
    </Page>
  );
});
