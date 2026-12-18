/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Command, Subscription, UiSchema } from "@effect/ui";
/**
 * Screen 09 — Documents List: Invoices, Proformas, Payment Tax Documents, Credit Notes.
 * Kind/status/settlement/overdue/search filters, badges, cursor pagination, zero-CLS loading
 * skeleton, and empty state.
 */
import {
  DocumentInput,
  DocumentSettlement,
  DocumentStatus,
  type WorkspaceId,
} from "@kvitbit/domain";
import type { Action, Send } from "@kvitbit/effect-ui-jsx/runtime";
import { I18n } from "@kvitbit/ui-port";
import { type LocalChange, LocalStore, pendingDraftInput } from "@kvitbit/ui-port/local";
import { importCopy } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { cachedList, Failure, failureOf, settle } from "../../app/api";
import { type PageCommand, RunApi, apiCommand as storeCommand } from "../../app/commands";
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
  Amount,
  Banner,
  Button,
  Checkbox,
  EmptyState,
  LinkButton,
  Mono,
  Page,
  PageHeader,
  PendingBadge,
  SearchInput,
  Select,
  SkeletonTable,
  Table,
  Tabs,
} from "../../ui/kit";
import { cn, ui } from "../../ui/styles";
import { canOpenImport, importHref } from "../import/access";
import { type QueryPatch, routeWithQuery, withoutText } from "./instance-key";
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
  canRole,
  DocumentSummaryData,
  documentBadges,
  fmtDate,
  fmtMoney,
  kindBadge,
  readSummaries,
  sharedCopy,
} from "./shared";

export const Route = RouteCases.Documents;
export type Route = typeof Route.Type;

const CopyTable: Copy<
  | "title"
  | "subtitle"
  | "newInvoice"
  | "newProforma"
  | "searchPlaceholder"
  | "searchLabel"
  | "statusLabel"
  | "settlementLabel"
  | "allStatuses"
  | "allSettlements"
  | "overdueOnly"
  | "clearFilters"
  | "tabsLabel"
  | "colNumber"
  | "colKind"
  | "colContact"
  | "colIssued"
  | "colDue"
  | "colStatus"
  | "colTotal"
  | "caption"
  | "draftNumber"
  | "emptyTitle"
  | "emptyFiltered"
  | "loadMore"
  | "showingCount"
  | "pendingDraftsTitle"
  | "continuePendingDraft"
> = {
  cs: {
    title: "Doklady",
    subtitle: "Faktury, zálohové faktury, daňové doklady k platbě a opravné daňové doklady",
    newInvoice: "Nová faktura",
    newProforma: "Nová zálohová faktura",
    searchPlaceholder: "Hledat podle čísla nebo odběratele…",
    searchLabel: "Hledat doklady",
    statusLabel: "Stav",
    settlementLabel: "Úhrada",
    allStatuses: "Všechny stavy",
    allSettlements: "Všechny úhrady",
    overdueOnly: "Jen po splatnosti",
    clearFilters: "Vymazat filtry",
    tabsLabel: "Druh dokladu",
    colNumber: "Číslo",
    colKind: "Druh",
    colContact: "Odběratel",
    colIssued: "Vystaveno",
    colDue: "Splatnost",
    colStatus: "Stav",
    colTotal: "Celkem",
    caption: "Seznam dokladů",
    draftNumber: "Koncept",
    emptyTitle: "Zatím nemáte žádné doklady",
    emptyFiltered: "Žádný doklad neodpovídá zvoleným filtrům.",
    loadMore: "Načíst další",
    showingCount: "Zobrazeno {count} dokladů",
    pendingDraftsTitle: "Koncepty v tomto zařízení",
    continuePendingDraft: "Pokračovat v úpravách",
  },
  en: {
    title: "Documents",
    subtitle: "Invoices, proformas, payment tax documents, and credit notes",
    newInvoice: "New invoice",
    newProforma: "New proforma",
    searchPlaceholder: "Search by number or customer…",
    searchLabel: "Search documents",
    statusLabel: "Status",
    settlementLabel: "Settlement",
    allStatuses: "All statuses",
    allSettlements: "All settlements",
    overdueOnly: "Overdue only",
    clearFilters: "Clear filters",
    tabsLabel: "Document kind",
    colNumber: "Number",
    colKind: "Kind",
    colContact: "Customer",
    colIssued: "Issued",
    colDue: "Due",
    colStatus: "Status",
    colTotal: "Total",
    caption: "Documents list",
    draftNumber: "Draft",
    emptyTitle: "No documents yet",
    emptyFiltered: "No documents match the current filters.",
    loadMore: "Load more",
    showingCount: "Showing {count} documents",
    pendingDraftsTitle: "Drafts on this device",
    continuePendingDraft: "Continue editing",
  },
  pl: {
    title: "Dokumenty",
    subtitle: "Faktury, faktury proforma, faktury zaliczkowe i faktury korygujące",
    newInvoice: "Nowa faktura",
    newProforma: "Nowa faktura proforma",
    searchPlaceholder: "Szukaj według numeru lub nabywcy…",
    searchLabel: "Szukaj dokumentów",
    statusLabel: "Status",
    settlementLabel: "Płatność",
    allStatuses: "Wszystkie statusy",
    allSettlements: "Wszystkie stany płatności",
    overdueOnly: "Tylko po terminie",
    clearFilters: "Wyczyść filtry",
    tabsLabel: "Rodzaj dokumentu",
    colNumber: "Numer",
    colKind: "Rodzaj",
    colContact: "Nabywca",
    colIssued: "Wystawiono",
    colDue: "Termin płatności",
    colStatus: "Status",
    colTotal: "Razem",
    caption: "Lista dokumentów",
    draftNumber: "Wersja robocza",
    emptyTitle: "Nie masz jeszcze dokumentów",
    emptyFiltered: "Żaden dokument nie pasuje do wybranych filtrów.",
    loadMore: "Wczytaj więcej",
    showingCount: "Wyświetlone dokumenty: {count}",
    pendingDraftsTitle: "Wersje robocze na tym urządzeniu",
    continuePendingDraft: "Kontynuuj edycję",
  },
  sk: {
    title: "Doklady",
    subtitle:
      "Faktúry, zálohové faktúry, daňové doklady k prijatej platbe a opravné daňové doklady",
    newInvoice: "Nová faktúra",
    newProforma: "Nová zálohová faktúra",
    searchPlaceholder: "Hľadať podľa čísla alebo odberateľa…",
    searchLabel: "Hľadať doklady",
    statusLabel: "Stav",
    settlementLabel: "Úhrada",
    allStatuses: "Všetky stavy",
    allSettlements: "Všetky úhrady",
    overdueOnly: "Len po splatnosti",
    clearFilters: "Zrušiť filtre",
    tabsLabel: "Druh dokladu",
    colNumber: "Číslo",
    colKind: "Druh",
    colContact: "Odberateľ",
    colIssued: "Vystavené",
    colDue: "Splatnosť",
    colStatus: "Stav",
    colTotal: "Spolu",
    caption: "Zoznam dokladov",
    draftNumber: "Koncept",
    emptyTitle: "Zatiaľ nemáte žiadne doklady",
    emptyFiltered: "Zvoleným filtrom nezodpovedá žiadny doklad.",
    loadMore: "Načítať ďalšie",
    showingCount: "Zobrazené doklady: {count}",
    pendingDraftsTitle: "Koncepty v tomto zariadení",
    continuePendingDraft: "Pokračovať v úpravách",
  },
  uk: {
    title: "Документи",
    subtitle: "Рахунки, проформи, податкові документи до платежів і коригувальні документи",
    newInvoice: "Новий рахунок",
    newProforma: "Нова проформа",
    searchPlaceholder: "Шукати за номером або клієнтом…",
    searchLabel: "Пошук документів",
    statusLabel: "Статус",
    settlementLabel: "Оплата",
    allStatuses: "Усі статуси",
    allSettlements: "Усі стани оплати",
    overdueOnly: "Лише прострочені",
    clearFilters: "Скинути фільтри",
    tabsLabel: "Тип документа",
    colNumber: "Номер",
    colKind: "Тип",
    colContact: "Клієнт",
    colIssued: "Виставлено",
    colDue: "Термін оплати",
    colStatus: "Статус",
    colTotal: "Разом",
    caption: "Список документів",
    draftNumber: "Чернетка",
    emptyTitle: "Документів ще немає",
    emptyFiltered: "Жоден документ не відповідає вибраним фільтрам.",
    loadMore: "Завантажити ще",
    showingCount: "Показано документів: {count}",
    pendingDraftsTitle: "Чернетки на цьому пристрої",
    continuePendingDraft: "Продовжити редагування",
  },
  vi: {
    title: "Chứng từ",
    subtitle: "Hóa đơn, hóa đơn chiếu lệ, chứng từ thuế cho khoản thanh toán và hóa đơn điều chỉnh",
    newInvoice: "Hóa đơn mới",
    newProforma: "Hóa đơn chiếu lệ mới",
    searchPlaceholder: "Tìm theo số hoặc khách hàng…",
    searchLabel: "Tìm chứng từ",
    statusLabel: "Trạng thái",
    settlementLabel: "Thanh toán",
    allStatuses: "Tất cả trạng thái",
    allSettlements: "Mọi tình trạng thanh toán",
    overdueOnly: "Chỉ quá hạn",
    clearFilters: "Xóa bộ lọc",
    tabsLabel: "Loại chứng từ",
    colNumber: "Số",
    colKind: "Loại",
    colContact: "Khách hàng",
    colIssued: "Ngày phát hành",
    colDue: "Hạn thanh toán",
    colStatus: "Trạng thái",
    colTotal: "Tổng cộng",
    caption: "Danh sách chứng từ",
    draftNumber: "Bản nháp",
    emptyTitle: "Chưa có chứng từ nào",
    emptyFiltered: "Không có chứng từ nào khớp với bộ lọc hiện tại.",
    loadMore: "Tải thêm",
    showingCount: "Đang hiển thị {count} chứng từ",
    pendingDraftsTitle: "Bản nháp trên thiết bị này",
    continuePendingDraft: "Tiếp tục chỉnh sửa",
  },
};

const txt = copy(CopyTable);

const DocumentsPageData = Schema.Struct({
  items: Schema.Array(DocumentSummaryData),
  nextCursor: Schema.NullOr(Schema.String),
  nextLocalOffset: Schema.Finite.pipe(Schema.NullOr, Schema.optionalKey),
  /** Queued edits over these rows; never merged into them (ADR-0014). */
  pending: Schema.Array(PendingEdit),
});
type DocumentsPageData = typeof DocumentsPageData.Type;

const PendingDraftItem = Schema.Struct({
  intentId: Schema.String,
  input: DocumentInput,
  pending: Schema.Array(PendingEdit),
});
type PendingDraftItem = typeof PendingDraftItem.Type;

export const Model = Schema.Struct({
  route: Route,
  searchInput: Schema.String,
  list: Remote.remoteSchema(DocumentsPageData),
  pendingDrafts: Remote.remoteSchema(PendingDraftItem.pipe(Schema.Array)),
  cacheDirty: Schema.Boolean,
  quickAction: QuickActionModel,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  Loaded: { seq: Remote.Seq, data: DocumentsPageData, append: Schema.Boolean },
  LoadedPendingDrafts: { seq: Remote.Seq, items: Schema.Array(PendingDraftItem) },
  FailedPendingDrafts: { seq: Remote.Seq, failure: Failure },
  Failed: { seq: Remote.Seq, failure: Failure },
  ChangedSearch: { value: Schema.String },
  SubmittedSearch: {},
  DebouncedSearch: {},
  ChangedUrlText: { text: Schema.String },
  SelectedStatus: { value: Schema.String },
  SelectedSettlement: { value: Schema.String },
  ToggledOverdue: { checked: Schema.Boolean },
  ClickedClearFilters: {},
  ClickedLoadMore: {},
  CacheChanged: {},
  PendingDraftsChanged: {},
  ClickedRetryPendingDrafts: {},
  ClickedRetry: {},
  QuickAction: { message: QuickActionMessage },
});
export type Message = typeof Message.Type;

const LOAD_DOCUMENTS = "LoadDocuments";
const SEARCH_DEBOUNCE_MS = 250;

// Screen 09: search is keyed `documents.search`; switch mode restarts the timer on every keystroke.
const DebounceSearch = Command.make("documents.search", { args: {}, mode: "switch" }, () =>
  Effect.as(Effect.sleep(SEARCH_DEBOUNCE_MS), Message.DebouncedSearch()),
);

const cancelPendingSearch = () => Command.interrupt(DebounceSearch);
const cancelLoads = () => Command.interrupt(RunApi, { name: LOAD_DOCUMENTS });

const documentsPageRequest = (
  workspaceId: WorkspaceId,
  query: Route["query"],
  cursor: string | undefined,
  policy: "cacheFirst" | "networkFirst" | undefined,
  localOffset: number | undefined,
) => {
  const request = {
    collection: "documents" as const,
    workspaceId,
    policy: policy ?? "cacheFirst",
    query: cursor === undefined ? { ...query, limit: 25 } : { ...query, cursor, limit: 25 },
  };
  if (localOffset !== undefined) return { ...request, localOffset };
  if (cursor === undefined) return { ...request, localOffset: 0 };
  return request;
};

const loadDocumentsCommand = (
  workspaceId: WorkspaceId,
  query: Route["query"],
  seq: Remote.Seq,
  cursor: string | undefined,
  append: boolean,
  policy?: "cacheFirst" | "networkFirst",
  localOffset?: number,
): PageCommand<Message> => {
  const request = documentsPageRequest(workspaceId, query, cursor, policy, localOffset);
  return storeCommand(
    Message,
    LOAD_DOCUMENTS,
    cachedList(
      request,
      (pageRes, meta): Message =>
        Message.Loaded({
          seq,
          data: {
            items: readSummaries(pageRes.items),
            nextCursor: pageRes.nextCursor,
            nextLocalOffset: meta.nextLocalOffset ?? null,
            pending: meta.pending,
          },
          append,
        }),
      (failure): Message => Message.Failed({ seq, failure }),
    ),
  );
};

const pendingDraftItems = (
  rows: Parameters<typeof pendingEdits>[0],
): ReadonlyArray<PendingDraftItem> =>
  Arr.filterMap(rows, (row) => {
    if (row.kind !== "documents.createDraft") return Result.failVoid;
    return Option.match(pendingDraftInput(rows, row.id), {
      onNone: () => Result.failVoid,
      onSome: (input) =>
        Result.succeed({
          intentId: row.id,
          input,
          pending: pendingEdits(
            Arr.filter(
              rows,
              (candidate) =>
                candidate.id === row.id ||
                (candidate.target?._tag === "Pending" && candidate.target.intentId === row.id),
            ),
          ),
        }),
    });
  });

const loadPendingDraftsCommand = (
  workspaceId: WorkspaceId,
  seq: Remote.Seq,
): PageCommand<Message> =>
  storeCommand(
    Message,
    "LoadPendingDrafts",
    LocalStore.pipe(
      Effect.flatMap((store) => store.outbox({ _tag: "Workspace", workspaceId })),
      Effect.map((rows) => Message.LoadedPendingDrafts({ seq, items: pendingDraftItems(rows) })),
      Effect.catch((error) =>
        Effect.succeed(Message.FailedPendingDrafts({ seq, failure: failureOf(error) })),
      ),
    ),
  );

const refreshDisplayedDocumentsCommand = (
  workspaceId: WorkspaceId,
  query: Route["query"],
  seq: Remote.Seq,
  itemCount: number,
): PageCommand<Message> =>
  storeCommand(
    Message,
    "RefreshDisplayedDocuments",
    settle(
      Effect.gen(function* () {
        const store = yield* LocalStore;
        let page = yield* store.list(
          documentsPageRequest(workspaceId, query, undefined, undefined, 0),
        );
        const items = [...page.value.items];
        while (items.length < itemCount) {
          const cursor = page.value.nextCursor ?? undefined;
          if (cursor === undefined && page.nextLocalOffset === undefined) break;
          page = yield* store.list(
            documentsPageRequest(workspaceId, query, cursor, undefined, page.nextLocalOffset),
          );
          items.push(...page.value.items);
        }
        return {
          items: readSummaries(items),
          nextCursor: page.value.nextCursor,
          nextLocalOffset: page.nextLocalOffset ?? null,
          pending: pendingEdits(page.pending),
        };
      }),
      (data): Message => Message.Loaded({ seq, data, append: false }),
      (failure): Message => Message.Failed({ seq, failure }),
    ),
  );

const initImpl = (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const ws = ctx.workspace;
  const initialSearch = route.query.text ?? "";
  if (ws === null) {
    return {
      model: {
        route,
        searchInput: initialSearch,
        list: Remote.idle,
        pendingDrafts: Remote.idle,
        cacheDirty: false,
        quickAction: emptyQuickActionModel,
      },
    };
  }
  const list = Remote.load(Remote.idle);
  const pendingDrafts = Remote.load(Remote.idle);
  return {
    model: {
      route,
      searchInput: initialSearch,
      list,
      pendingDrafts,
      cacheDirty: false,
      quickAction: emptyQuickActionModel,
    },
    commands: [
      loadDocumentsCommand(ws.id, route.query, Remote.seqOf(list), undefined, false),
      loadPendingDraftsCommand(ws.id, Remote.seqOf(pendingDrafts)),
    ],
  };
};

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const searchText = (input: string): string | undefined => Str.trim(input) || undefined;

// Filters remount the page, so they carry the typed search even before its debounce fires.
const navigateWithQuery = (model: Model, patch: QueryPatch) =>
  Intent_.navigate(
    href(routeWithQuery(model.route, { text: searchText(model.searchInput), ...patch })),
    true,
  );

export { instanceKey } from "./instance-key";

// The text arrives here after the page writes it to the URL, and when a link (the All tab) drops it.
export const subscriptions = ({ route }: PageContext) =>
  route._tag === "Documents"
    ? [
        Subscription.make("documents-url-text", route.query.text ?? "", (text) =>
          Stream.make(Message.ChangedUrlText({ text })),
        ),
      ]
    : [];

export const cacheSubscriptions = ({ route, workspace }: PageContext) =>
  route._tag === "Documents" && workspace !== null
    ? [
        Subscription.make("documents-cache", workspace.id, (workspaceId) =>
          Stream.map(localCacheChanges(workspaceId, ["documents"]), () => Message.CacheChanged()),
        ),
        Subscription.make("documents-outbox", workspace.id, pendingDraftMessages),
      ]
    : [];

const isWorkspaceOutbox = (change: LocalChange, workspaceId: WorkspaceId): boolean =>
  change._tag === "Outbox" &&
  change.scope._tag === "Workspace" &&
  change.scope.workspaceId === workspaceId;

const pendingDraftMessages = (workspaceId: WorkspaceId) =>
  LocalStore.pipe(
    Effect.map((store) =>
      Stream.filter(store.changes, (change) => isWorkspaceOutbox(change, workspaceId)).pipe(
        Stream.merge(Stream.succeed(null)),
        Stream.map(() => Message.PendingDraftsChanged()),
      ),
    ),
    Stream.unwrap,
  );

const reloadInPlace = (
  next: Model,
  ctx: PageContext,
  policy?: "cacheFirst" | "networkFirst",
): PageReturn<Model, Message> => {
  const ws = ctx.workspace;
  if (ws === null) return { model: next };
  const list = Remote.load(next.list);
  return {
    model: { ...next, list },
    commands: [
      cancelLoads(),
      loadDocumentsCommand(ws.id, next.route.query, Remote.seqOf(list), undefined, false, policy),
    ],
  };
};

const refreshPendingDrafts = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const workspaceId = ctx.workspace?.id;
  if (workspaceId === undefined) return { model };
  const pendingDrafts = Remote.load(model.pendingDrafts);
  return {
    model: { ...model, pendingDrafts },
    commands: [loadPendingDraftsCommand(workspaceId, Remote.seqOf(pendingDrafts))],
  };
};

const onQuickAction = (
  model: Model,
  ctx: PageContext,
  action: QuickActionMessage,
): PageReturn<Model, Message> => {
  const result = updateQuickAction(model.quickAction, action, ctx);
  const next = { ...model, quickAction: result.model };
  const base =
    result.paymentSaved === true ? reloadInPlace(next, ctx, "networkFirst") : { model: next };
  const commands = Arr.map(result.commands ?? [], (command) =>
    Command.map(command, (nested) => Message.QuickAction({ message: nested })),
  );
  return { ...base, commands: base.commands ?? commands, outMessage: result.outMessage };
};

// Mirrors the applied query in the URL; the replace keeps history clean and the page mounted.
const syncUrl = (result: PageReturn<Model, Message>): PageReturn<Model, Message> => ({
  ...result,
  outMessage: Intent_.navigate(href(result.model.route), true),
});

const applySearch = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const text = searchText(model.searchInput);
  if (text === model.route.query.text) return { model };
  return syncUrl(reloadInPlace({ ...model, route: routeWithQuery(model.route, { text }) }, ctx));
};

const followUrlText = (
  model: Model,
  ctx: PageContext,
  text: string,
): PageReturn<Model, Message> => {
  const route = routeWithQuery(model.route, { text });
  if (route.query.text === model.route.query.text) return { model };
  return reloadInPlace({ ...model, route, searchInput: text }, ctx);
};

const withCommand = (
  result: PageReturn<Model, Message>,
  command: PageCommand<Message>,
): PageReturn<Model, Message> => ({ ...result, commands: [command, ...(result.commands ?? [])] });

// Enter applies at once; the pending timer would only find the search already applied.
const submitSearch = (model: Model, ctx: PageContext): PageReturn<Model, Message> =>
  withCommand(applySearch(model, ctx), cancelPendingSearch());

const clearFilters = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const cleared: Route = { _tag: "Documents", ws: model.route.ws, query: {} };
  // Other filters are part of the page key, so clearing them remounts the page, which loads.
  if (href(withoutText(model.route)) !== href(cleared)) {
    return {
      model: { ...model, searchInput: "" },
      outMessage: Intent_.navigate(href(cleared), true),
    };
  }
  const result = syncUrl(reloadInPlace({ ...model, route: cleared, searchInput: "" }, ctx));
  return withCommand(result, cancelPendingSearch());
};

// A pending list may still hold the previous query's cursor, so the next page waits for it.
const loadMore = (model: Model, ctx: PageContext): PageReturn<Model, Message> => {
  const ws = ctx.workspace;
  const data = Remote.dataOf(model.list);
  if (
    ws === null ||
    data === undefined ||
    (data.nextCursor === null &&
      (data.nextLocalOffset === undefined || data.nextLocalOffset === null)) ||
    Remote.isPending(model.list)
  ) {
    return { model };
  }
  const hasLocalOffset = data.nextLocalOffset !== undefined && data.nextLocalOffset !== null;
  const cursor = hasLocalOffset ? undefined : (data.nextCursor ?? undefined);
  const list = Remote.load(model.list);
  return {
    model: { ...model, list },
    commands: [
      loadDocumentsCommand(
        ws.id,
        model.route.query,
        Remote.seqOf(list),
        cursor,
        true,
        undefined,
        data.nextLocalOffset ?? undefined,
      ),
    ],
  };
};

const startDocumentsRefresh = (
  model: Model,
  ctx: PageContext,
  displayedCount?: number,
): PageReturn<Model, Message> => {
  const ws = ctx.workspace;
  if (ws === null) return { model: { ...model, cacheDirty: false } };
  const list = Remote.load(model.list);
  const command =
    displayedCount === undefined
      ? loadDocumentsCommand(ws.id, model.route.query, Remote.seqOf(list), undefined, false)
      : refreshDisplayedDocumentsCommand(
          ws.id,
          model.route.query,
          Remote.seqOf(list),
          displayedCount,
        );
  return { model: { ...model, list, cacheDirty: false }, commands: [command] };
};

const onCacheChanged = (model: Model, ctx: PageContext): PageReturn<Model, Message> =>
  Remote.isPending(model.list)
    ? { model: { ...model, cacheDirty: true } }
    : startDocumentsRefresh(model, ctx, Remote.dataOf(model.list)?.items.length);

const onLoadedDocuments = (
  model: Model,
  ctx: PageContext,
  seq: Remote.Seq,
  data: DocumentsPageData,
  append: boolean,
): PageReturn<Model, Message> => {
  const existing = append ? Remote.dataOf(model.list) : undefined;
  const merged: DocumentsPageData =
    existing === undefined
      ? data
      : {
          items: [...existing.items, ...data.items],
          nextCursor: data.nextCursor,
          nextLocalOffset: data.nextLocalOffset ?? null,
          pending: data.pending,
        };
  const list = Remote.succeed(model.list, seq, merged);
  if (list === model.list) return { model };
  if (!model.cacheDirty) return { model: { ...model, list } };
  return startDocumentsRefresh({ ...model, list }, ctx, merged.items.length);
};

const onFailedDocuments = (
  model: Model,
  seq: Remote.Seq,
  failure: Failure,
): PageReturn<Model, Message> => {
  const list = Remote.fail(model.list, seq, failure);
  return list === model.list ? { model } : { model: { ...model, list, cacheDirty: false } };
};

const filterHandlers = (model: Model, ctx: PageContext) =>
  ({
    ChangedSearch: ({ value }) => ({
      model: { ...model, searchInput: value },
      commands: [DebounceSearch.make()],
    }),
    DebouncedSearch: () => applySearch(model, ctx),
    ChangedUrlText: ({ text }) => followUrlText(model, ctx, text),
    SubmittedSearch: () => submitSearch(model, ctx),
    SelectedStatus: ({ value }) => ({
      model,
      outMessage: navigateWithQuery(model, {
        status: Option.getOrUndefined(Schema.decodeUnknownOption(DocumentStatus)(value)),
      }),
    }),
    SelectedSettlement: ({ value }) => ({
      model,
      outMessage: navigateWithQuery(model, {
        settlement: Option.getOrUndefined(Schema.decodeUnknownOption(DocumentSettlement)(value)),
      }),
    }),
    ToggledOverdue: ({ checked }) => ({
      model,
      outMessage: navigateWithQuery(model, { overdue: checked ? true : undefined }),
    }),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const updateImpl = (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> =>
  Message.match(message, {
    QuickAction: ({ message: action }) => onQuickAction(model, ctx, action),
    CacheChanged: () => onCacheChanged(model, ctx),
    PendingDraftsChanged: () => refreshPendingDrafts(model, ctx),
    ClickedRetryPendingDrafts: () => refreshPendingDrafts(model, ctx),
    Loaded: ({ seq, data, append }) => onLoadedDocuments(model, ctx, seq, data, append),
    Failed: ({ seq, failure }) => onFailedDocuments(model, seq, failure),
    LoadedPendingDrafts: ({ seq, items }) => ({
      model: { ...model, pendingDrafts: Remote.succeed(model.pendingDrafts, seq, items) },
    }),
    FailedPendingDrafts: ({ seq, failure }) => ({
      model: { ...model, pendingDrafts: Remote.fail(model.pendingDrafts, seq, failure) },
    }),
    ...filterHandlers(model, ctx),
    ClickedClearFilters: () => clearFilters(model, ctx),
    ClickedLoadMore: () => loadMore(model, ctx),
    ClickedRetry: () => reloadInPlace(model, ctx, "networkFirst"),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (_model: Model, ctx: PageContext): string => txt(ctx.locale, "title");

export const title: {
  (ctx: PageContext): (_model: Model) => string;
  (_model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const activeTabId = (q: Route["query"]): string => {
  if (q.status === "draft") return "drafts";
  if (q.kind === "invoice") return "invoices";
  if (q.kind === "proforma") return "proformas";
  if (q.kind === "payment_tax_document") return "tax_documents";
  if (q.kind === "credit_note") return "credit_notes";
  return "all";
};

const viewImpl = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const { locale } = ctx;
  const route = model.route;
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
  const q = route.query;
  const hasFilters = hasDocumentFilters(q);
  return (
    <Page>
      <PageHeader
        title={txt(locale, "title")}
        subtitle={txt(locale, "subtitle")}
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
      />
      <Tabs
        label={txt(locale, "tabsLabel")}
        items={documentTabs(locale, slug)}
        selected={activeTabId(q)}
      />
      {renderFilters(send, locale, model, hasFilters)}
      {renderList(
        send,
        quickActionSend,
        locale,
        slug,
        model,
        hasFilters,
        canCreateDraft,
        canOpenImport(ctx),
        canPayment,
        canShare,
      )}
      {renderQuickActionDialog({ send: quickActionSend, locale, model: model.quickAction })}
    </Page>
  );
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, viewImpl);

const hasDocumentFilters = (q: Route["query"]): boolean =>
  q.kind !== undefined ||
  q.status !== undefined ||
  q.settlement !== undefined ||
  q.overdue === true ||
  (q.text !== undefined && q.text !== "");

const documentTabs = (
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
) => {
  const t = translator(locale);
  return [
    {
      id: "all",
      label: textOf(t, I18n.enumText({ name: "documentTab", value: "all" })),
      href: href({ _tag: "Documents", ws: slug, query: {} }),
    },
    {
      id: "drafts",
      label: textOf(t, I18n.enumText({ name: "documentTab", value: "drafts" })),
      href: href({ _tag: "Documents", ws: slug, query: { status: "draft" } }),
    },
    {
      id: "invoices",
      label: textOf(t, I18n.enumText({ name: "documentTab", value: "invoices" })),
      href: href({ _tag: "Documents", ws: slug, query: { kind: "invoice" } }),
    },
    {
      id: "proformas",
      label: textOf(t, I18n.enumText({ name: "documentTab", value: "proformas" })),
      href: href({ _tag: "Documents", ws: slug, query: { kind: "proforma" } }),
    },
    {
      id: "tax_documents",
      label: textOf(t, I18n.enumText({ name: "documentTab", value: "tax_documents" })),
      href: href({ _tag: "Documents", ws: slug, query: { kind: "payment_tax_document" } }),
    },
    {
      id: "credit_notes",
      label: textOf(t, I18n.enumText({ name: "documentTab", value: "credit_notes" })),
      href: href({ _tag: "Documents", ws: slug, query: { kind: "credit_note" } }),
    },
  ];
};

const renderFilters = (
  send: Send<Message>,
  locale: PageContext["locale"],
  model: Model,
  hasFilters: boolean,
) => {
  const t = translator(locale);
  const q = model.route.query;
  return (
    <div class="flex flex-wrap items-end justify-between gap-2.5">
      <form
        use={(builder) =>
          builder.on("submit", send(Message.SubmittedSearch()), { preventDefault: true })
        }
        class="flex flex-1 flex-wrap items-center gap-2"
      >
        <div class="min-w-55 max-w-90 flex-1 basis-60">
          <SearchInput
            value={model.searchInput}
            placeholder={txt(locale, "searchPlaceholder")}
            clearLabel={t.t("common.action.clearSearch")}
            ariaLabel={txt(locale, "searchLabel")}
            onInput={(value) => send(Message.ChangedSearch({ value }))}
          />
        </div>
        <Select
          id="docs-status"
          label={txt(locale, "statusLabel")}
          value={q.status ?? ""}
          class="w-auto min-w-38"
          onChange={(value) =>
            value === "" || Schema.is(DocumentStatus)(value)
              ? send(Message.SelectedStatus({ value }))
              : undefined
          }
          options={[
            { value: "", label: txt(locale, "allStatuses") },
            {
              value: "draft",
              label: textOf(t, I18n.enumText({ name: "documentStatus", value: "draft" })),
            },
            {
              value: "issued",
              label: textOf(t, I18n.enumText({ name: "documentStatus", value: "issued" })),
            },
            {
              value: "cancelled",
              label: textOf(t, I18n.enumText({ name: "documentStatus", value: "cancelled" })),
            },
          ]}
        />
        <Select
          id="docs-settlement"
          label={txt(locale, "settlementLabel")}
          value={q.settlement ?? ""}
          class="w-auto min-w-38"
          onChange={(value) =>
            value === "" || Schema.is(DocumentSettlement)(value)
              ? send(Message.SelectedSettlement({ value }))
              : undefined
          }
          options={[
            { value: "", label: txt(locale, "allSettlements") },
            {
              value: "unpaid",
              label: textOf(t, I18n.enumText({ name: "settlement", value: "unpaid" })),
            },
            {
              value: "partially_paid",
              label: textOf(t, I18n.enumText({ name: "settlement", value: "partially_paid" })),
            },
            {
              value: "paid",
              label: textOf(t, I18n.enumText({ name: "settlement", value: "paid" })),
            },
            {
              value: "overpaid",
              label: textOf(t, I18n.enumText({ name: "settlement", value: "overpaid" })),
            },
            {
              value: "credited",
              label: textOf(t, I18n.enumText({ name: "settlement", value: "credited" })),
            },
          ]}
        />
        <Checkbox
          id="docs-overdue"
          label={txt(locale, "overdueOnly")}
          checked={q.overdue === true}
          onToggle={(checked) => send(Message.ToggledOverdue({ checked }))}
        />
        {hasFilters && (
          <Button
            label={txt(locale, "clearFilters")}
            onClick={send(Message.ClickedClearFilters())}
            variant="ghost"
            small={true}
          />
        )}
      </form>
    </div>
  );
};

const renderList = (
  send: Send<Message>,
  quickSend: (message: QuickActionMessage) => Action,
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  model: Model,
  hasFilters: boolean,
  canCreateDraft: boolean,
  canImport: boolean,
  canPayment: boolean,
  canShare: boolean,
) => {
  const t = translator(locale);
  const headers = [
    txt(locale, "colNumber"),
    txt(locale, "colKind"),
    txt(locale, "colContact"),
    txt(locale, "colIssued"),
    txt(locale, "colDue"),
    txt(locale, "colStatus"),
    { label: txt(locale, "colTotal"), align: "end" as const },
  ];

  const data = Remote.dataOf(model.list);
  const pendingDrafts = Remote.dataOf(model.pendingDrafts) ?? [];
  const pendingDraftsFailed = model.pendingDrafts._tag === "Failed";
  const failed = model.list._tag === "Failed";

  return (
    <div class={ui.stack}>
      {failed && (
        <Banner
          text={textOf(t, model.list.failure.text)}
          tone="error"
          action={
            <Button
              label={sharedCopy(locale, "retry")}
              onClick={send(Message.ClickedRetry())}
              small={true}
            />
          }
        />
      )}
      {pendingDraftsFailed && (
        <Banner
          text={textOf(t, model.pendingDrafts.failure.text)}
          tone="error"
          action={
            <Button
              label={sharedCopy(locale, "retry")}
              onClick={send(Message.ClickedRetryPendingDrafts())}
              small={true}
            />
          }
        />
      )}
      {renderPendingDrafts(locale, slug, pendingDrafts)}
      {data !== undefined && data.items.length === 0 && queuedCreatesBadge(locale, data)}
      {data === undefined ? (
        failed ? (
          ""
        ) : (
          <SkeletonTable headers={headers} rows={6} />
        )
      ) : data.items.length === 0 ? (
        pendingDrafts.length === 0 && !pendingDraftsFailed ? (
          renderEmptyDocuments({ send, locale, slug, hasFilters, canCreateDraft, canImport })
        ) : (
          ""
        )
      ) : (
        renderDocumentTable(
          send,
          quickSend,
          locale,
          slug,
          data,
          Remote.isPending(model.list),
          canPayment,
          canShare,
          model.quickAction,
        )
      )}
    </div>
  );
};

const renderPendingDrafts = (
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  drafts: ReadonlyArray<PendingDraftItem>,
) =>
  drafts.length === 0 ? null : (
    <section class={ui.stack} aria-label={txt(locale, "pendingDraftsTitle")}>
      <h2 class={cn(ui.fieldLabel, "text-base")}>{txt(locale, "pendingDraftsTitle")}</h2>
      <ul class="m-0 flex list-none flex-col gap-2 p-0">
        {Arr.map(drafts, (draft) => (
          <li class="flex flex-wrap items-center justify-between gap-3 rounded-control border border-outline-variant bg-surface-container-low p-3">
            <span class="inline-flex items-center gap-2">
              {kindBadge(locale, draft.input.kind)}
              <PendingBadge edits={draft.pending} {...pendingLabels(locale)} />
            </span>
            <LinkButton
              label={txt(locale, "continuePendingDraft")}
              href={href({
                _tag: "DocumentNew",
                ws: slug,
                kind: draft.input.kind,
                from: { _tag: "Pending", id: draft.intentId },
              })}
            />
          </li>
        ))}
      </ul>
    </section>
  );

/** Queued draft creates have no confirmed row yet, so they show as one badge over the list. */
const queuedCreatesBadge = (locale: PageContext["locale"], data: DocumentsPageData) => (
  <PendingBadge
    edits={pendingCreates(data.pending, "documents.createDraft")}
    {...pendingLabels(locale)}
  />
);

const renderEmptyDocuments = ({
  send,
  locale,
  slug,
  hasFilters,
  canCreateDraft,
  canImport,
}: {
  readonly send: Send<Message>;
  readonly locale: PageContext["locale"];
  readonly slug: NonNullable<PageContext["workspace"]>["slug"];
  readonly hasFilters: boolean;
  readonly canCreateDraft: boolean;
  readonly canImport: boolean;
}): Markup => {
  if (hasFilters)
    return (
      <EmptyState
        title={txt(locale, "emptyFiltered")}
        action={
          <Button
            label={txt(locale, "clearFilters")}
            onClick={send(Message.ClickedClearFilters())}
          />
        }
      />
    );

  return (
    <EmptyState
      title={txt(locale, "emptyTitle")}
      action={
        canCreateDraft ? (
          <div class="flex flex-wrap justify-center gap-2">
            <LinkButton
              label={txt(locale, "newInvoice")}
              href={href({ _tag: "DocumentNew", ws: slug, kind: "invoice" })}
              variant="primary"
            />
            {canImport && <LinkButton label={importCopy(locale).title} href={importHref(slug)} />}
          </div>
        ) : undefined
      }
    />
  );
};

const renderDocumentTable = (
  send: Send<Message>,
  quickSend: (message: QuickActionMessage) => Action,
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  data: DocumentsPageData,
  pending: boolean,
  canPayment: boolean,
  canShare: boolean,
  quickAction: QuickActionModel,
) => (
  <div class={ui.stack}>
    {queuedCreatesBadge(locale, data)}
    <Table<DocumentsPageData["items"][number]>
      caption={txt(locale, "caption")}
      rows={data.items}
      rowKey={(row) => row.id}
      columns={[
        {
          header: txt(locale, "colNumber"),
          cell: (row) => {
            const invoice = row.kind === "invoice" && row.status === "issued";
            const paymentAvailable =
              invoice && (row.settlement === "unpaid" || row.settlement === "partially_paid");
            return (
              <span class="inline-flex items-center gap-2">
                <a
                  data-row-primary="true"
                  href={href({ _tag: "Document", ws: slug, id: row.id, tab: "preview" })}
                  class="font-medium no-underline hover:underline"
                >
                  <Mono value={row.number ?? txt(locale, "draftNumber")} />
                </a>
                {invoice && ((paymentAvailable && canPayment) || canShare)
                  ? renderQuickActionMenu({
                      number: row.number ?? txt(locale, "draftNumber"),
                      id: row.id,
                      paymentLabel: quickActionTitle({ locale, kind: "payment" }),
                      shareLabel: quickActionTitle({ locale, kind: "share" }),
                      send: quickSend,
                      canPayment: paymentAvailable && canPayment,
                      canShare,
                      busy: quickAction.busy || quickAction.selection !== null,
                    })
                  : ""}
              </span>
            );
          },
        },
        {
          header: txt(locale, "colKind"),
          cell: (row) => kindBadge(locale, row.kind),
        },
        {
          header: txt(locale, "colContact"),
          cell: (row) => row.contact.name,
        },
        {
          header: txt(locale, "colIssued"),
          numeric: true,
          cell: (row) => fmtDate(locale, row.issuedOn),
        },
        {
          header: txt(locale, "colDue"),
          numeric: true,
          cell: (row) => fmtDate(locale, row.dueOn),
        },
        {
          header: txt(locale, "colStatus"),
          cell: (row) => (
            <span class="inline-flex flex-wrap items-center gap-1">
              {documentBadges(locale, row)}
              <PendingBadge edits={pendingFor(data.pending, row.id)} {...pendingLabels(locale)} />
            </span>
          ),
        },
        {
          header: txt(locale, "colTotal"),
          align: "end",
          numeric: true,
          cell: (row) => <Amount value={fmtMoney(locale, row.total)} />,
        },
      ]}
    />
    <div class="flex items-center justify-between gap-3">
      <span class={cn(ui.small, ui.muted, ui.num)}>
        {txt(locale, "showingCount", { count: data.items.length })}
      </span>
      {(data.nextCursor !== null ||
        (data.nextLocalOffset !== undefined && data.nextLocalOffset !== null)) && (
        <Button
          label={txt(locale, "loadMore")}
          onClick={send(Message.ClickedLoadMore())}
          busy={pending}
        />
      )}
    </div>
  </div>
);
