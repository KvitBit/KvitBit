/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Command, Subscription, UiSchema } from "@effect/ui";
/**
 * Screen 08 — Dashboard: KPIs, 12-month SVG cashflow chart, overdue/unpaid queue, recent activity,
 * quick actions, and onboarding checklist (CTAs pinned right per screens.md #08).
 */
import { DashboardView, type WorkspaceId } from "@kvitbit/domain";
import type { Action, Send } from "@kvitbit/effect-ui-jsx/runtime";
import { documentSingleLineTitle } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import { snapshotTime } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { cachedList, Failure } from "../../app/api";
import { CachedReadNotice } from "../../app/cached-read-notice";
import { type PageCommand, apiCommand as storeCommand } from "../../app/commands";
import { type Copy, copy, textOf, translator } from "../../app/i18n";
import { localCacheChanges } from "../../app/local-cache-subscription";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import { BarChart } from "../../ui/bars";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  Amount,
  Badge,
  Banner,
  Button,
  Card,
  CardTitle,
  EmptyState,
  Kpi,
  LinkButton,
  Page,
  PageHeader,
} from "../../ui/kit";
import { SkeletonBarChart, SkeletonDocList, SkeletonKpi } from "../../ui/skeletons";
import { cn, ui } from "../../ui/styles";
import {
  emptyQuickActionModel,
  QuickActionMessage,
  QuickActionModel,
  quickActionTitle,
  renderQuickActionDialog,
  renderQuickActionMenu,
  updateQuickAction,
} from "./quick-actions";
import {
  apiCommand,
  canRole,
  DocumentSummaryData,
  fmtDate,
  fmtDateTime,
  fmtMoney,
  readSummaries,
  sharedCopy,
  todayPrague,
  yearPeriodOf,
} from "./shared";

export const Route = RouteCases.Dashboard;
export type Route = typeof Route.Type;

const CopyTable: Copy<
  | "title"
  | "newInvoice"
  | "newProforma"
  | "newTemplate"
  | "allDocuments"
  | "kpiRevenue"
  | "kpiUnpaid"
  | "kpiOverdue"
  | "kpiOverdueCount"
  | "kpiExpenses"
  | "kpiIncomplete"
  | "cashflowTitle"
  | "cashflowAria"
  | "cashflowIn"
  | "cashflowOut"
  | "cashflowEmpty"
  | "checklistTitle"
  | "checklistDismiss"
  | "checkEntity"
  | "checkEntitySub"
  | "checkEntityCta"
  | "checkBank"
  | "checkBankSub"
  | "checkBankCta"
  | "checkInvoice"
  | "checkInvoiceSub"
  | "checkInvoiceCta"
  | "checkTemplate"
  | "checkTemplateSub"
  | "checkTemplateCta"
  | "dueLabel"
> = {
  cs: {
    title: "Přehled",
    newInvoice: "Nová faktura",
    newProforma: "Nová zálohová faktura",
    newTemplate: "Nová šablona",
    allDocuments: "Všechny doklady",
    kpiRevenue: "Tržby za období",
    kpiUnpaid: "Neuhrazeno",
    kpiOverdue: "Po splatnosti",
    kpiOverdueCount: "{count} po splatnosti",
    kpiExpenses: "Náklady za období",
    kpiIncomplete: "{count} nedokončených",
    cashflowTitle: "Peněžní toky (12 měsíců)",
    cashflowAria: "Sloupcový graf příjmů a výdajů za posledních 12 měsíců",
    cashflowIn: "Příjmy",
    cashflowOut: "Výdaje",
    cashflowEmpty: "Zatím žádná data peněžních toků.",
    checklistTitle: "Nastavení pracovního prostoru",
    checklistDismiss: "Skrýt",
    checkEntity: "Údaje vystavitele",
    checkEntitySub: "Zkontrolujte IČO, DIČ a zápis v rejstříku",
    checkEntityCta: "Upravit",
    checkBank: "Bankovní účet",
    checkBankSub: "Přidejte účet pro QR platbu na fakturách",
    checkBankCta: "Nastavit",
    checkInvoice: "První faktura",
    checkInvoiceSub: "Vystavte první fakturu nebo zálohu",
    checkInvoiceCta: "Vystavit",
    checkTemplate: "Šablony a pravidelná fakturace",
    checkTemplateSub: "Uložte opakované faktury jako šablonu",
    checkTemplateCta: "Otevřít",
    dueLabel: "Splatnost {date}",
  },
  en: {
    title: "Dashboard",
    newInvoice: "New invoice",
    newProforma: "New proforma",
    newTemplate: "New template",
    allDocuments: "All documents",
    kpiRevenue: "Revenue (period)",
    kpiUnpaid: "Unpaid",
    kpiOverdue: "Overdue",
    kpiOverdueCount: "{count} overdue",
    kpiExpenses: "Expenses (period)",
    kpiIncomplete: "{count} incomplete",
    cashflowTitle: "Cashflow (12 months)",
    cashflowAria: "Bar chart of incoming and outgoing cashflow over the last 12 months",
    cashflowIn: "Incoming",
    cashflowOut: "Outgoing",
    cashflowEmpty: "No cashflow data yet.",
    checklistTitle: "Workspace setup",
    checklistDismiss: "Hide",
    checkEntity: "Issuing entity details",
    checkEntitySub: "Verify IČO, DIČ, and commercial register line",
    checkEntityCta: "Review",
    checkBank: "Bank account",
    checkBankSub: "Add an account for payment QR codes on invoices",
    checkBankCta: "Configure",
    checkInvoice: "First invoice",
    checkInvoiceSub: "Issue your first invoice or proforma",
    checkInvoiceCta: "Create",
    checkTemplate: "Templates and recurring",
    checkTemplateSub: "Save recurring invoices as templates",
    checkTemplateCta: "Open",
    dueLabel: "Due {date}",
  },
  pl: {
    title: "Pulpit",
    newInvoice: "Nowa faktura",
    newProforma: "Nowa faktura proforma",
    newTemplate: "Nowy szablon",
    allDocuments: "Wszystkie dokumenty",
    kpiRevenue: "Przychody za okres",
    kpiUnpaid: "Nieopłacone",
    kpiOverdue: "Po terminie",
    kpiOverdueCount: "Po terminie: {count}",
    kpiExpenses: "Wydatki za okres",
    kpiIncomplete: "Niekompletne: {count}",
    cashflowTitle: "Przepływy pieniężne (12 miesięcy)",
    cashflowAria: "Wykres słupkowy wpływów i wydatków z ostatnich 12 miesięcy",
    cashflowIn: "Wpływy",
    cashflowOut: "Wydatki",
    cashflowEmpty: "Nie ma jeszcze danych o przepływach pieniężnych.",
    checklistTitle: "Konfiguracja przestrzeni roboczej",
    checklistDismiss: "Ukryj",
    checkEntity: "Dane firmy",
    checkEntitySub: "Sprawdź IČO, DIČ i wpis do rejestru handlowego",
    checkEntityCta: "Sprawdź",
    checkBank: "Rachunek bankowy",
    checkBankSub: "Dodaj rachunek do kodu QR płatności na fakturach",
    checkBankCta: "Skonfiguruj",
    checkInvoice: "Pierwsza faktura",
    checkInvoiceSub: "Wystaw pierwszą fakturę lub fakturę proforma",
    checkInvoiceCta: "Wystaw",
    checkTemplate: "Szablony i faktury cykliczne",
    checkTemplateSub: "Zapisuj powtarzające się faktury jako szablony",
    checkTemplateCta: "Otwórz",
    dueLabel: "Termin płatności: {date}",
  },
  sk: {
    title: "Prehľad",
    newInvoice: "Nová faktúra",
    newProforma: "Nová zálohová faktúra",
    newTemplate: "Nová šablóna",
    allDocuments: "Všetky doklady",
    kpiRevenue: "Tržby za obdobie",
    kpiUnpaid: "Neuhradené",
    kpiOverdue: "Po splatnosti",
    kpiOverdueCount: "Po splatnosti: {count}",
    kpiExpenses: "Náklady za obdobie",
    kpiIncomplete: "Neúplné: {count}",
    cashflowTitle: "Peňažné toky (12 mesiacov)",
    cashflowAria: "Stĺpcový graf príjmov a výdavkov za posledných 12 mesiacov",
    cashflowIn: "Príjmy",
    cashflowOut: "Výdavky",
    cashflowEmpty: "Zatiaľ žiadne údaje o peňažných tokoch.",
    checklistTitle: "Nastavenie pracovného priestoru",
    checklistDismiss: "Skryť",
    checkEntity: "Údaje o firme",
    checkEntitySub: "Skontrolujte IČO, DIČ a zápis v obchodnom registri",
    checkEntityCta: "Skontrolovať",
    checkBank: "Bankový účet",
    checkBankSub: "Pridajte účet pre QR platbu na faktúrach",
    checkBankCta: "Nastaviť",
    checkInvoice: "Prvá faktúra",
    checkInvoiceSub: "Vystavte prvú faktúru alebo zálohovú faktúru",
    checkInvoiceCta: "Vystaviť",
    checkTemplate: "Šablóny a opakovaná fakturácia",
    checkTemplateSub: "Uložte opakované faktúry ako šablónu",
    checkTemplateCta: "Otvoriť",
    dueLabel: "Splatnosť {date}",
  },
  uk: {
    title: "Головна панель",
    newInvoice: "Новий рахунок",
    newProforma: "Нова проформа",
    newTemplate: "Новий шаблон",
    allDocuments: "Усі документи",
    kpiRevenue: "Виручка за період",
    kpiUnpaid: "Не оплачено",
    kpiOverdue: "Прострочено",
    kpiOverdueCount: "Прострочено: {count}",
    kpiExpenses: "Витрати за період",
    kpiIncomplete: "Не заповнено: {count}",
    cashflowTitle: "Грошовий потік (12 місяців)",
    cashflowAria: "Стовпчикова діаграма надходжень і витрат за останні 12 місяців",
    cashflowIn: "Надходження",
    cashflowOut: "Витрати",
    cashflowEmpty: "Даних про грошовий потік ще немає.",
    checklistTitle: "Налаштування робочого простору",
    checklistDismiss: "Приховати",
    checkEntity: "Реквізити компанії",
    checkEntitySub: "Перевірте IČO, DIČ і запис у торговому реєстрі",
    checkEntityCta: "Перевірити",
    checkBank: "Банківський рахунок",
    checkBankSub: "Додайте банківський рахунок для QR-оплати в рахунках",
    checkBankCta: "Налаштувати",
    checkInvoice: "Перший рахунок",
    checkInvoiceSub: "Виставте перший рахунок або проформу",
    checkInvoiceCta: "Виставити",
    checkTemplate: "Шаблони та регулярні рахунки",
    checkTemplateSub: "Зберігайте регулярні рахунки як шаблони",
    checkTemplateCta: "Відкрити",
    dueLabel: "Термін оплати: {date}",
  },
  vi: {
    title: "Bảng điều khiển",
    newInvoice: "Hóa đơn mới",
    newProforma: "Hóa đơn chiếu lệ mới",
    newTemplate: "Mẫu mới",
    allDocuments: "Tất cả chứng từ",
    kpiRevenue: "Doanh thu trong kỳ",
    kpiUnpaid: "Chưa thanh toán",
    kpiOverdue: "Quá hạn",
    kpiOverdueCount: "{count} quá hạn",
    kpiExpenses: "Chi phí trong kỳ",
    kpiIncomplete: "{count} chưa đầy đủ",
    cashflowTitle: "Dòng tiền (12 tháng)",
    cashflowAria: "Biểu đồ cột dòng tiền vào và ra trong 12 tháng gần nhất",
    cashflowIn: "Khoản thu",
    cashflowOut: "Khoản chi",
    cashflowEmpty: "Chưa có dữ liệu dòng tiền.",
    checklistTitle: "Thiết lập không gian làm việc",
    checklistDismiss: "Ẩn",
    checkEntity: "Thông tin doanh nghiệp",
    checkEntitySub: "Kiểm tra IČO, DIČ và thông tin đăng ký kinh doanh",
    checkEntityCta: "Xem lại",
    checkBank: "Tài khoản ngân hàng",
    checkBankSub: "Thêm tài khoản để in mã QR thanh toán trên hóa đơn",
    checkBankCta: "Thiết lập",
    checkInvoice: "Hóa đơn đầu tiên",
    checkInvoiceSub: "Phát hành hóa đơn hoặc hóa đơn chiếu lệ đầu tiên",
    checkInvoiceCta: "Tạo",
    checkTemplate: "Mẫu và hóa đơn định kỳ",
    checkTemplateSub: "Lưu các hóa đơn định kỳ thành mẫu",
    checkTemplateCta: "Mở",
    dueLabel: "Hạn thanh toán {date}",
  },
};

const txt = copy(CopyTable);

export const Model = Schema.Struct({
  route: Route,
  dashboard: Remote.remoteSchema(DashboardView),
  dashboardSnapshotAt: Schema.NullOr(Schema.Finite),
  recent: DocumentSummaryData.pipe(Schema.Array, Remote.remoteSchema),
  checklistHidden: Schema.Boolean,
  quickAction: QuickActionModel,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  LoadedDashboard: {
    seq: Remote.Seq,
    data: DashboardView,
    snapshotAt: Schema.Finite.pipe(Schema.NullOr, Schema.optionalKey),
  },
  FailedDashboard: { seq: Remote.Seq, failure: Failure },
  LoadedRecent: { seq: Remote.Seq, data: Schema.Array(DocumentSummaryData) },
  FailedRecent: { seq: Remote.Seq, failure: Failure },
  CacheChanged: {},
  ClickedRetry: {},
  ClickedDismissChecklist: {},
  QuickAction: { message: QuickActionMessage },
});
export type Message = typeof Message.Type;

const loadDashboardCommand = (workspaceId: WorkspaceId, seq: Remote.Seq): PageCommand<Message> => {
  const period = yearPeriodOf(todayPrague());
  return apiCommand(
    Message,
    "LoadDashboard",
    (c) =>
      c.reports.dashboard({
        params: { workspaceId },
        query: { from: period.from, to: period.to },
      }),
    (data): Message =>
      Message.LoadedDashboard({ seq, data, snapshotAt: snapshotTime(data) ?? null }),
    (failure): Message => Message.FailedDashboard({ seq, failure }),
  );
};

const loadRecentCommand = (
  workspaceId: WorkspaceId,
  seq: Remote.Seq,
  policy?: "cacheFirst" | "networkFirst",
): PageCommand<Message> =>
  storeCommand(
    Message,
    "LoadRecentDocuments",
    cachedList(
      {
        collection: "documents",
        workspaceId,
        policy: policy ?? "cacheFirst",
        query: { limit: 100 },
      },
      (pageData): Message =>
        Message.LoadedRecent({ seq, data: readSummaries(Arr.take(pageData.items, 8)) }),
      (failure): Message => Message.FailedRecent({ seq, failure }),
    ),
  );

const initImpl = (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const ws = ctx.workspace;
  if (ws === null) {
    return {
      model: {
        route,
        dashboard: Remote.idle,
        dashboardSnapshotAt: null,
        recent: Remote.idle,
        checklistHidden: false,
        quickAction: emptyQuickActionModel,
      },
    };
  }
  const dashboard = Remote.load(Remote.idle);
  const recent = Remote.load(Remote.idle);
  return {
    model: {
      route,
      dashboard,
      dashboardSnapshotAt: null,
      recent,
      checklistHidden: false,
      quickAction: emptyQuickActionModel,
    },
    commands: [
      loadDashboardCommand(ws.id, Remote.seqOf(dashboard)),
      loadRecentCommand(ws.id, Remote.seqOf(recent)),
    ],
  };
};

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const updateImpl = (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> =>
  Message.match(message, {
    CacheChanged: () => {
      if (ctx.workspace === null) return { model };
      const dashboard = Remote.load(model.dashboard);
      const recent = Remote.load(model.recent);
      return {
        model: { ...model, dashboard, recent },
        commands: [
          loadDashboardCommand(ctx.workspace.id, Remote.seqOf(dashboard)),
          loadRecentCommand(ctx.workspace.id, Remote.seqOf(recent)),
        ],
      };
    },
    LoadedDashboard: ({ seq, data, snapshotAt }) => {
      const dashboard = Remote.succeed(model.dashboard, seq, data);
      return {
        model: {
          ...model,
          dashboard,
          dashboardSnapshotAt:
            dashboard === model.dashboard ? model.dashboardSnapshotAt : (snapshotAt ?? null),
        },
      };
    },
    FailedDashboard: ({ seq, failure }) => {
      const dashboard = Remote.fail(model.dashboard, seq, failure);
      return {
        model: {
          ...model,
          dashboard,
          dashboardSnapshotAt: dashboard === model.dashboard ? model.dashboardSnapshotAt : null,
        },
      };
    },
    LoadedRecent: ({ seq, data }) => ({
      model: { ...model, recent: Remote.succeed(model.recent, seq, data) },
    }),
    FailedRecent: ({ seq, failure }) => ({
      model: { ...model, recent: Remote.fail(model.recent, seq, failure) },
    }),
    ClickedRetry: () => {
      const ws = ctx.workspace;
      if (ws === null) return { model };
      const dashboard = Remote.load(model.dashboard);
      const recent = Remote.load(model.recent);
      return {
        model: { ...model, dashboard, recent },
        commands: [
          loadDashboardCommand(ws.id, Remote.seqOf(dashboard)),
          loadRecentCommand(ws.id, Remote.seqOf(recent), "networkFirst"),
        ],
      };
    },
    ClickedDismissChecklist: () => ({
      model: { ...model, checklistHidden: true },
    }),
    QuickAction: ({ message: action }) => {
      const result = updateQuickAction(model.quickAction, action, ctx);
      const next = { ...model, quickAction: result.model };
      const base =
        result.paymentSaved === true
          ? updateImpl(next, Message.ClickedRetry(), ctx)
          : { model: next };
      const commands = Arr.map(result.commands ?? [], (command) =>
        Command.map(command, (nested) => Message.QuickAction({ message: nested })),
      );
      return { ...base, commands: base.commands ?? commands, outMessage: result.outMessage };
    },
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

export const subscriptions = ({ workspace }: PageContext) =>
  workspace === null
    ? []
    : [
        Subscription.make("dashboard-documents-cache", workspace.id, (workspaceId) =>
          Stream.map(
            localCacheChanges(workspaceId, ["contacts", "documents", "expenses", "priceListItems"]),
            () => Message.CacheChanged(),
          ),
        ),
      ];

const titleImpl = (_model: Model, ctx: PageContext): string => txt(ctx.locale, "title");

export const title: {
  (ctx: PageContext): (_model: Model) => string;
  (_model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const toNumber = (bd: BigDecimal.BigDecimal): number => {
  const n = Number(BigDecimal.format(bd));
  return Number.isFinite(n) ? Math.max(0, n) : 0;
};

const renderCashflowSvg = (
  locale: PageContext["locale"],
  points: DashboardView["cashflow"],
): Markup => {
  if (points.length === 0) {
    return <p class={cn(ui.muted, ui.small)}>{txt(locale, "cashflowEmpty")}</p>;
  }
  const groups = Arr.map(points, (point) => ({
    label: Str.slice(5)(point.month),
    bars: [
      { value: toNumber(point.in.amount), tone: "primary" as const },
      { value: toNumber(point.out.amount), tone: "secondary" as const },
    ],
  }));

  return (
    <div class={ui.stack}>
      <BarChart label={txt(locale, "cashflowAria")} groups={groups} />
      <div class="flex items-center gap-4 text-xs text-on-surface-variant">
        <span>
          <span class="mr-1.5 inline-block size-2.5 rounded-badge bg-primary align-middle" />
          {txt(locale, "cashflowIn")}
        </span>
        <span>
          <span class="mr-1.5 inline-block size-2.5 rounded-badge bg-outline align-middle" />
          {txt(locale, "cashflowOut")}
        </span>
      </div>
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
  const slug = ws.slug;
  const canCreateDraft = canRole(ws.role, "document.draft");
  const canPayment = !ws.closed && canRole(ws.role, "payment.write");
  const canShare = !ws.closed && canRole(ws.role, "document.read");
  const quickActionSend = (message: QuickActionMessage) => send(Message.QuickAction({ message }));
  const dashData = Remote.dataOf(model.dashboard);
  const recentData = Remote.dataOf(model.recent);

  return (
    <Page>
      {[
        <PageHeader
          title={txt(locale, "title")}
          actions={
            canCreateDraft
              ? [
                  <LinkButton
                    label={txt(locale, "newProforma")}
                    href={href({ _tag: "DocumentNew", ws: slug, kind: "proforma" })}
                  />,
                  <LinkButton
                    label={txt(locale, "newInvoice")}
                    href={href({ _tag: "DocumentNew", ws: slug, kind: "invoice" })}
                    variant="primary"
                  />,
                ]
              : []
          }
        />,
        <CachedReadNotice locale={locale} confirmedAt={model.dashboardSnapshotAt} />,
        ...renderDashboardError(send, locale, model.dashboard),
        renderKpis(locale, dashData),
        <div class="grid grid-cols-1 items-start gap-4 @split:grid-cols-[minmax(0,1.45fr)_minmax(300px,1fr)]">
          <div class={ui.stack}>
            <Card>
              <CardTitle title={txt(locale, "cashflowTitle")} />
              {dashData === undefined ? (
                <SkeletonBarChart
                  columns={12}
                  paired={true}
                  legend={[
                    { label: txt(locale, "cashflowIn"), cls: "bg-primary" },
                    { label: txt(locale, "cashflowOut"), cls: "bg-outline" },
                  ]}
                />
              ) : (
                renderCashflowSvg(locale, dashData.cashflow)
              )}
            </Card>
            {renderRecentActivity(locale, slug, dashData?.recentActivity)}
          </div>
          <div class={ui.stack}>
            {renderMostOverdue(
              quickActionSend,
              locale,
              slug,
              dashData?.overdueDocuments,
              canPayment,
              canShare,
              model.quickAction,
            )}
            {!model.checklistHidden &&
              renderChecklist(send, locale, slug, canCreateDraft, recentData)}
          </div>
        </div>,
        renderQuickActionDialog({ send: quickActionSend, locale, model: model.quickAction }),
      ]}
    </Page>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);

const renderKpis = (locale: PageContext["locale"], dashData: DashboardView | undefined) => {
  const dashKpisClass = "grid grid-cols-1 gap-3 @kpi:grid-cols-2 @split:grid-cols-4";
  return dashData === undefined ? (
    <div class={dashKpisClass} data-slot="dashboard-kpis" aria-busy={String(true)}>
      <SkeletonKpi label={txt(locale, "kpiRevenue")} />
      <SkeletonKpi label={txt(locale, "kpiUnpaid")} />
      <SkeletonKpi label={txt(locale, "kpiOverdue")} />
      <SkeletonKpi label={txt(locale, "kpiExpenses")} />
    </div>
  ) : (
    <div class={dashKpisClass} data-slot="dashboard-kpis">
      <Kpi label={txt(locale, "kpiRevenue")} value={fmtMoney(locale, dashData.revenue)} />
      <Kpi label={txt(locale, "kpiUnpaid")} value={fmtMoney(locale, dashData.unpaid)} />
      <Kpi
        label={txt(locale, "kpiOverdue")}
        value={fmtMoney(locale, dashData.overdue.total)}
        {...(dashData.overdue.count > 0
          ? {
              note: (
                <Badge
                  label={txt(locale, "kpiOverdueCount", { count: dashData.overdue.count })}
                  tone="overdue"
                />
              ),
            }
          : {})}
      />
      <Kpi
        label={txt(locale, "kpiExpenses")}
        value={fmtMoney(locale, dashData.expenses)}
        {...(dashData.incompleteExpenses > 0
          ? {
              note: (
                <Badge
                  label={txt(locale, "kpiIncomplete", { count: dashData.incompleteExpenses })}
                  tone="proforma"
                />
              ),
            }
          : {})}
      />
    </div>
  );
};

const renderChecklist = (
  send: Send<Message>,
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  canCreateDraft: boolean,
  recentData: ReadonlyArray<DocumentSummaryData> | undefined,
) => {
  const hasIssuedDoc = Arr.some(recentData ?? [], (doc) => doc.status === "issued");
  return [
    <Card>
      <CardTitle
        title={txt(locale, "checklistTitle")}
        actions={[
          <Button
            label={txt(locale, "checklistDismiss")}
            onClick={send(Message.ClickedDismissChecklist())}
            variant="ghost"
            small={true}
          />,
        ]}
      />
      <ul class="m-0 flex list-none flex-col p-0">
        {Arr.map(
          [
            {
              done: true,
              title: txt(locale, "checkEntity"),
              sub: txt(locale, "checkEntitySub"),
              cta: txt(locale, "checkEntityCta"),
              to: href({ _tag: "Settings", ws: slug, section: "issuingEntity" }),
            },
            {
              done: true,
              title: txt(locale, "checkBank"),
              sub: txt(locale, "checkBankSub"),
              cta: txt(locale, "checkBankCta"),
              to: href({ _tag: "Settings", ws: slug, section: "bankAccounts" }),
            },
            ...(canCreateDraft
              ? [
                  {
                    done: hasIssuedDoc,
                    title: txt(locale, "checkInvoice"),
                    sub: txt(locale, "checkInvoiceSub"),
                    cta: txt(locale, "checkInvoiceCta"),
                    to: href({ _tag: "DocumentNew", ws: slug, kind: "invoice" }),
                  },
                ]
              : []),
            {
              done: false,
              title: txt(locale, "checkTemplate"),
              sub: txt(locale, "checkTemplateSub"),
              cta: txt(locale, "checkTemplateCta"),
              to: href({ _tag: "Templates", ws: slug }),
            },
          ],
          (item) => (
            <li class="flex items-center gap-3 border-b border-outline-variant py-2.5 last:border-b-0 last:pb-0">
              <span
                class={cn(
                  "inline-flex size-5 flex-none items-center justify-center rounded-badge border",
                  item.done
                    ? "border-transparent bg-paid-container text-on-paid-container"
                    : "border-outline text-on-surface-variant",
                )}
              >
                {item.done && <Icon name="check" size={14} />}
              </span>
              <div class="flex min-w-0 flex-1 flex-col gap-0.5">
                <strong>{item.title}</strong>
                <span class={cn(ui.small, ui.muted)}>{item.sub}</span>
              </div>
              <span class="ml-auto flex-none" data-slot="checklist-cta">
                <LinkButton label={item.cta} href={item.to} small={true} />
              </span>
            </li>
          ),
        )}
      </ul>
    </Card>,
  ];
};

// The anchor's pseudo-element extends the preview link across the row.
const docRowClass =
  "relative flex items-center justify-between gap-3 border-b border-outline-variant py-2.5 last:border-b-0 last:pb-0 hover:bg-surface-container-low";
const docRowLinkClass =
  "font-medium no-underline after:absolute after:inset-0 after:content-[''] hover:underline focus-visible:outline-none focus-visible:after:rounded-control focus-visible:after:outline-2 focus-visible:after:outline-primary";
const docListClass = "m-0 flex flex-col p-0";

const renderMostOverdue = (
  send: (message: QuickActionMessage) => Action,
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  documents: DashboardView["overdueDocuments"] | undefined,
  canPayment: boolean,
  canShare: boolean,
  quickAction: QuickActionModel,
) => {
  const { t } = translator(locale);
  const cardTitle = t("dashboard.overdue.title");
  return (
    <Card>
      <CardTitle
        title={cardTitle}
        actions={[
          <LinkButton
            label={txt(locale, "allDocuments")}
            href={href({ _tag: "Documents", ws: slug, query: { overdue: true } })}
            variant="ghost"
            small={true}
          />,
        ]}
      />
      {renderOverdueBody(
        send,
        locale,
        slug,
        documents,
        cardTitle,
        canPayment,
        canShare,
        quickAction,
      )}
    </Card>
  );
};

const renderOverdueBody = (
  send: (message: QuickActionMessage) => Action,
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  documents: DashboardView["overdueDocuments"] | undefined,
  cardTitle: string,
  canPayment: boolean,
  canShare: boolean,
  quickAction: QuickActionModel,
) => {
  if (documents === undefined) return <SkeletonDocList rows={3} />;
  if (documents.length === 0) {
    return <EmptyState title={translator(locale).t("dashboard.overdue.empty")} />;
  }
  return (
    <ol class={docListClass} aria-label={cardTitle}>
      {Arr.map(documents, (doc) =>
        renderOverdueRow(send, locale, slug, doc, canPayment, canShare, quickAction),
      )}
    </ol>
  );
};

const renderOverdueRow = (
  send: (message: QuickActionMessage) => Action,
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  doc: DashboardView["overdueDocuments"][number],
  canPayment: boolean,
  canShare: boolean,
  quickAction: QuickActionModel,
) => {
  const { t } = translator(locale);
  const { dueOn } = doc;
  const linkLabel = documentSingleLineTitle({
    contactName: doc.contact.name,
    number: doc.number,
    fallbackLabel: t(enumKey({ name: "documentKind", value: doc.kind })),
  });
  return (
    <li key={doc.id} class={docRowClass}>
      <div class="flex min-w-0 flex-col gap-0.5">
        <a
          class={docRowLinkClass}
          href={href({ _tag: "Document", ws: slug, id: doc.id, tab: "preview" })}
        >
          {linkLabel}
        </a>
        <div class={ui.row}>
          {dueOn !== null && (
            <time class={cn(ui.small, ui.muted)} use={(builder) => builder.attr("datetime", dueOn)}>
              {txt(locale, "dueLabel", { date: fmtDate(locale, dueOn) })}
            </time>
          )}
          <Badge label={t("common.time.daysOverdue", { count: doc.daysOverdue })} tone="overdue" />
        </div>
      </div>
      <div class="relative z-10 ml-auto flex items-center gap-2">
        <Amount value={fmtMoney(locale, doc.outstanding)} />
        {doc.kind === "invoice" &&
          (canPayment || canShare) &&
          renderQuickActionMenu({
            number: doc.number ?? linkLabel,
            id: doc.id,
            paymentLabel: quickActionTitle({ locale, kind: "payment" }),
            shareLabel: quickActionTitle({ locale, kind: "share" }),
            send,
            canPayment,
            canShare,
            busy: quickAction.busy || quickAction.selection !== null,
          })}
      </div>
    </li>
  );
};

const renderRecentActivityBody = (
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  events: DashboardView["recentActivity"] | undefined,
  cardTitle: string,
) => {
  const { t } = translator(locale);
  if (events === undefined) return <SkeletonDocList rows={4} />;
  if (events.length === 0) return <EmptyState title={t("dashboard.recent.empty")} />;
  return (
    <ol class={docListClass} aria-label={cardTitle}>
      {Arr.map(events, ({ id, kind, at, document: doc }) => (
        <li key={id} class={docRowClass}>
          <a
            class={docRowLinkClass}
            href={href({ _tag: "Document", ws: slug, id: doc.id, tab: "preview" })}
          >
            {t(`dashboard.recent.${kind}`, {
              number: doc.number ?? t(enumKey({ name: "documentKind", value: doc.kind })),
              contact: doc.contact.name,
            })}
          </a>
          <time class={cn(ui.small, ui.muted)} use={(builder) => builder.attr("datetime", at)}>
            {fmtDateTime(locale, at)}
          </time>
        </li>
      ))}
    </ol>
  );
};

const renderRecentActivity = (
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  events: DashboardView["recentActivity"] | undefined,
) => {
  const { t } = translator(locale);
  const cardTitle = t("dashboard.recent.title");
  return (
    <Card>
      <CardTitle title={cardTitle} />
      {renderRecentActivityBody(locale, slug, events, cardTitle)}
    </Card>
  );
};

const renderDashboardError = (
  send: Send<Message>,
  locale: PageContext["locale"],
  dashboard: Model["dashboard"],
) => {
  const t = translator(locale);
  return dashboard._tag === "Failed"
    ? [
        <Banner
          text={textOf(t, dashboard.failure.text)}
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
    : [];
};
