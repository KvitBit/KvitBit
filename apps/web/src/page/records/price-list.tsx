/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { Subscription, UiSchema, View } from "@effect/ui";
/**
 * Price List screen (Screen 16, route `PriceList`).
 * Saved catalog items with search, archived toggle, inline/sheet create & edit,
 * currency/unit/VAT defaults, archive confirmation, and zero-CLS shimmer skeleton.
 */
import {
  CurrencyCode,
  PriceListItemId,
  PriceListItemInput,
  VatTreatment,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format } from "@kvitbit/ui-port";
import { Autosave, type AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { cachedList, Failure, queuedWrite, request, type WriteHandlers } from "../../app/api";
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
} from "../../app/page";
import { pendingLabels } from "../../app/pending";
import * as Remote from "../../app/remote";
import { BrowserRoutes } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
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
  Page,
  PageHeader,
  PendingBadge,
  RowSyncGlyph,
  SearchInput,
  SelectField,
  type SkeletonHeader,
  SkeletonTable,
  Table,
  TextArea,
  TextField,
} from "../../ui/kit";
import { cn, ui } from "../../ui/styles";
import {
  adoptReplay,
  type OverlaidRow,
  overlayRows,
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
  enumLabel,
  moneyText,
  newIdempotencyKey,
  normalizePriceListItem,
  PriceListItemRecord,
  parseUserDecimal,
  VAT_TREATMENTS,
  vatRatePercent,
} from "./shared";

export const Route = RouteCases.PriceList;
export type Route = typeof Route.Type;

const tLocal = copy({
  cs: {
    newItem: "Nová položka ceníku",
    editItem: "Upravit položku",
    vatDefault: "Výchozí (dle režimu prostoru)",
    archiveTitle: "Archivovat položku?",
    archiveBody:
      "Položka {name} se přestane nabízet v novém dokladu. Stávající doklady zůstanou beze změny.",
    priceInvalid: "Zadejte platnou cenu (např. 1500 nebo 70,50).",
    nameRequired: "Zadejte název položky.",
    archivedBadge: "Archivováno",
    activeBadge: "Aktivní",
    countLabel: "{count} položek",
    staleNotice: "Položka byla mezitím upravena. Načtěte aktuální stav.",
  },
  en: {
    newItem: "New price list item",
    editItem: "Edit item",
    vatDefault: "Default (by workspace tax regime)",
    archiveTitle: "Archive item?",
    archiveBody:
      "{name} will no longer appear in new document suggestions. Existing documents stay unchanged.",
    priceInvalid: "Enter a valid price (e.g. 1500 or 70.50).",
    nameRequired: "Enter an item name.",
    archivedBadge: "Archived",
    activeBadge: "Active",
    countLabel: "{count} items",
    staleNotice: "This item changed elsewhere. Reload to get the latest version.",
  },
  pl: {
    newItem: "Nowa pozycja cennika",
    editItem: "Edytuj pozycję",
    vatDefault: "Domyślna (według statusu VAT przestrzeni)",
    archiveTitle: "Zarchiwizować pozycję?",
    archiveBody:
      "Pozycja {name} przestanie pojawiać się w podpowiedziach w nowych dokumentach. Istniejące dokumenty pozostaną bez zmian.",
    priceInvalid: "Wpisz prawidłową cenę (np. 1500 lub 70,50).",
    nameRequired: "Podaj nazwę pozycji.",
    archivedBadge: "Zarchiwizowana",
    activeBadge: "Aktywna",
    countLabel: "Pozycje: {count}",
    staleNotice:
      "Ta pozycja została zmieniona w innym miejscu. Wczytaj ją ponownie, aby zobaczyć najnowszą wersję.",
  },
  sk: {
    newItem: "Nová položka cenníka",
    editItem: "Upraviť položku",
    vatDefault: "Predvolené (podľa daňového režimu priestoru)",
    archiveTitle: "Archivovať položku?",
    archiveBody:
      "Položka {name} sa prestane ponúkať v nových dokladoch. Existujúce doklady zostanú nezmenené.",
    priceInvalid: "Zadajte platnú cenu (napr. 1500 alebo 70,50).",
    nameRequired: "Zadajte názov položky.",
    archivedBadge: "Archivovaná",
    activeBadge: "Aktívna",
    countLabel: "Počet položiek: {count}",
    staleNotice: "Položka bola medzitým upravená. Načítajte aktuálny stav.",
  },
  uk: {
    newItem: "Нова позиція прайс-листа",
    editItem: "Редагувати позицію",
    vatDefault: "Типово (за податковим режимом робочого простору)",
    archiveTitle: "Архівувати позицію?",
    archiveBody:
      "Позиція {name} більше не пропонуватиметься в нових документах. Наявні документи залишаться без змін.",
    priceInvalid: "Введіть дійсну ціну (напр. 1500 або 70,50).",
    nameRequired: "Введіть назву позиції.",
    archivedBadge: "Архівована",
    activeBadge: "Активна",
    countLabel: "Позицій: {count}",
    staleNotice:
      "Цю позицію змінено в іншому місці. Перезавантажте, щоб отримати актуальну версію.",
  },
  vi: {
    newItem: "Mục bảng giá mới",
    editItem: "Sửa mục",
    vatDefault: "Mặc định (theo chế độ thuế của không gian làm việc)",
    archiveTitle: "Lưu trữ mục?",
    archiveBody:
      "{name} sẽ không còn xuất hiện trong gợi ý khi tạo chứng từ mới. Các chứng từ hiện có không thay đổi.",
    priceInvalid: "Nhập giá hợp lệ (ví dụ 1500 hoặc 70,50).",
    nameRequired: "Nhập tên mục.",
    archivedBadge: "Đã lưu trữ",
    activeBadge: "Đang hoạt động",
    countLabel: "{count} mục",
    staleNotice: "Mục này đã được thay đổi ở nơi khác. Tải lại để xem phiên bản mới nhất.",
  },
});

const EditorDraft = Schema.Struct({
  id: Schema.NullOr(Schema.String),
  revision: Schema.NullOr(Schema.Int),
  name: Schema.String,
  description: Schema.String,
  unit: Schema.String,
  unitPrice: Schema.String,
  currency: Schema.String,
  vat: Schema.String, // "" means null (workspace default)
  idempotencyKey: Schema.String,
  saving: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  autosave: AutosaveModel,
  closingAfterSave: Schema.Boolean,
});
type EditorDraft = typeof EditorDraft.Type;

export const Model = Schema.Struct({
  route: Route,
  search: Schema.String,
  includeArchived: Schema.Boolean,
  pending: Schema.Array(PendingRecord),
  items: PriceListItemRecord.pipe(Schema.Array, Remote.remoteSchema),
  editor: Schema.NullOr(EditorDraft),
  confirmArchive: Schema.NullOr(PriceListItemRecord),
  archiving: Schema.Boolean,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  LoadedItems: { seq: Schema.Int, items: Schema.Array(PriceListItemRecord) },
  ValidatedItems: { seq: Schema.Int, items: Schema.Array(PriceListItemRecord) },
  FailedItems: { seq: Schema.Int, failure: Failure },
  CacheChanged: {},
  PendingChanged: { pending: Schema.Array(PendingRecord) },
  EditPending: { id: Schema.String },
  QueuedItem: {},
  ChangedSearch: { value: Schema.String },
  SubmittedSearch: {},
  ClearedSearch: {},
  ToggledIncludeArchived: { checked: Schema.Boolean },
  ClickedRetry: {},
  ClickedNew: {},
  ClickedEdit: { item: PriceListItemRecord },
  ClickedCloseEditor: {},
  ChangedField: {
    field: Schema.Literals(["name", "description", "unit", "unitPrice", "currency", "vat"]),
    value: Schema.String,
  },
  SubmittedEditor: {},
  SavedItem: { item: PriceListItemRecord },
  FailedSave: { failure: Failure },
  AutosaveDue: { seq: Schema.Int },
  BlurredEditor: {},
  Replayed: { replay: Schema.NullOr(Replay) },
  AutosaveConfirmed: { editorKey: Schema.String, seq: Schema.Int, item: PriceListItemRecord },
  AutosaveSettled: { editorKey: Schema.String, seq: Schema.Int, outcome: AutosaveOutcome },
  ClickedRetryAutosave: {},
  ClickedReloadAutosave: {},
  RequestedArchive: { item: PriceListItemRecord },
  CancelledArchive: {},
  ConfirmedArchive: {},
  ArchivedItem: { id: Schema.String },
  FailedArchive: { failure: Failure },
});
export type Message = typeof Message.Type;

const loadItemsCommand = (
  workspaceId: string,
  seq: number,
  text: string,
  includeArchived: boolean,
  policy?: "cacheFirst" | "networkFirst" | "serverOnly",
): PageCommand<Message> =>
  apiCommand(
    Message,
    "PriceList.LoadItems",
    cachedList(
      {
        collection: "priceListItems",
        workspaceId: WorkspaceId.make(workspaceId),
        policy: policy ?? "cacheFirst",
        query: {
          text: Str.trim(text) === "" ? undefined : Str.trim(text),
          includeArchived: includeArchived || undefined,
        },
      },
      (raw): Message => {
        const items = Arr.map(raw, normalizePriceListItem);
        return policy === "serverOnly"
          ? Message.ValidatedItems({ seq, items })
          : Message.LoadedItems({ seq, items });
      },
      (failure): Message => Message.FailedItems({ seq, failure }),
    ),
  );

const writeItemHandlers = (
  draft: EditorDraft,
  seq?: number,
): WriteHandlers<"priceList.create" | "priceList.update", Message> => {
  if (seq === undefined) {
    return {
      confirmed: (raw) => Message.SavedItem({ item: normalizePriceListItem(raw) }),
      queued: () => Message.QueuedItem(),
      failed: (failure) => Message.FailedSave({ failure }),
    };
  }
  return {
    confirmed: (raw) =>
      Message.AutosaveConfirmed({
        editorKey: draft.idempotencyKey,
        seq,
        item: normalizePriceListItem(raw),
      }),
    queued: (edit) =>
      Message.AutosaveSettled({
        editorKey: draft.idempotencyKey,
        seq,
        outcome: { _tag: "Queued", intentId: edit.intentId },
      }),
    failed: (failure) =>
      Message.AutosaveSettled({
        editorKey: draft.idempotencyKey,
        seq,
        outcome: autosaveFailure(failure),
      }),
  };
};

function writeItem(ws: string, draft: EditorDraft, seq?: number) {
  const workspaceId = WorkspaceId.make(ws);
  const payload = PriceListItemInput.make({
    name: Str.trim(draft.name),
    description: Str.trim(draft.description) || null,
    unit: Str.trim(draft.unit) || null,
    unitPrice: BigDecimal.fromStringUnsafe(String(parseUserDecimal(draft.unitPrice) ?? 0)),
    currency: CurrencyCode.make(draft.currency),
    vat: draft.vat !== "" && Schema.is(VatTreatment)(draft.vat) ? draft.vat : null,
  });
  const handlers = writeItemHandlers(draft, seq);
  const name = seq === undefined ? "PriceList.SaveItem" : "PriceList.AutosaveItem";
  if (draft.id === null) {
    return apiCommand(
      Message,
      name,
      queuedWrite<"priceList.create", Message>(
        "priceList.create",
        { workspaceId, payload, requestKey: draft.idempotencyKey },
        handlers,
      ),
    );
  }
  return apiCommand(
    Message,
    name,
    recordRef({ workspaceId, group: "priceList", editor: draft, id: draft.id }).pipe(
      Effect.flatMap((target) =>
        queuedWrite<"priceList.update", Message>(
          "priceList.update",
          {
            workspaceId,
            payload,
            itemId: target.id,
            expectedRevision: target.revision,
          },
          handlers,
        ),
      ),
    ),
  );
}

const archiveItemCommand = (workspaceId: string, itemId: string): PageCommand<Message> =>
  apiCommand(
    Message,
    "PriceListArchiveItem",
    request(
      (client) =>
        client.priceList.archive({
          params: {
            workspaceId: WorkspaceId.make(workspaceId),
            itemId: PriceListItemId.make(itemId),
          },
        }),
      (): Message => Message.ArchivedItem({ id: itemId }),
      (failure): Message => Message.FailedArchive({ failure }),
    ),
  );

const priceListGate = (draft: EditorDraft, pending: Model["pending"]) => ({
  valid: Str.trim(draft.name) !== "" && parseUserDecimal(draft.unitPrice) !== null,
  pending: pendingRows({ pending, id: draft.id }),
});

const priceListAutosaveRun = (wsId: string, draft: EditorDraft) => ({
  timer: "PriceListAutosaveDebounce",
  due: (seq: number): Message => Message.AutosaveDue({ seq }),
  write: (seq: number): PageCommand<Message> => writeItem(wsId, draft, seq),
});

const defaultVatForRegime = (
  regime: NonNullable<PageContext["workspace"]>["taxRegime"] | undefined,
): string => (regime === undefined || regime === "vat_payer" ? "standard" : "outside_scope");

const emptyDraft = (
  regime: NonNullable<PageContext["workspace"]>["taxRegime"] | undefined,
): EditorDraft => ({
  id: null,
  revision: null,
  name: "",
  description: "",
  unit: "hod",
  unitPrice: "",
  currency: "CZK",
  vat: defaultVatForRegime(regime),
  idempotencyKey: newIdempotencyKey("pli"),
  saving: false,
  error: null,
  autosave: Autosave.init(),
  closingAfterSave: false,
});

const PendingItemFields = Schema.Struct({
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  unit: Schema.NullOr(Schema.String),
  unitPrice: Schema.String,
  currency: Schema.String,
  vat: Schema.NullOr(Schema.String),
});

const draftFromItem = (
  item: typeof PendingItemFields.Type & { readonly id: string; readonly revision: number | null },
): EditorDraft => ({
  id: item.id,
  revision: item.revision,
  name: item.name,
  description: item.description ?? "",
  unit: item.unit ?? "",
  unitPrice: item.unitPrice,
  currency: item.currency,
  vat: item.vat ?? "",
  idempotencyKey: newIdempotencyKey("pli"),
  saving: false,
  error: null,
  autosave: Autosave.init(),
  closingAfterSave: false,
});

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const search = route.text ?? "";
  const location = Option.getOrUndefined(BrowserRoutes.parse(ctx.path));
  const includeArchived = location?._tag === "PriceList" && location.search.archived === "1";
  const items = Remote.load<ReadonlyArray<PriceListItemRecord>>(Remote.idle);
  const wsId = ctx.workspace?.id;
  return {
    model: {
      route,
      search,
      includeArchived,
      items,
      pending: [],
      editor: null,
      confirmArchive: null,
      archiving: false,
    },
    commands:
      wsId === undefined
        ? []
        : [loadItemsCommand(wsId, Remote.seqOf(items), search, includeArchived)],
  };
});

type UpdateHandlers = MessageHandlers<Message, PageReturn<Model, Message>>;

const applySearch = (
  model: Model,
  ctx: PageContext,
  route: Route,
  search: string,
): PageReturn<Model, Message> => {
  const trimmed = Str.trim(search);
  const text = trimmed === "" ? undefined : { text: trimmed };
  const archived = model.includeArchived ? { archived: "1" as const } : undefined;
  const path = BrowserRoutes.print(
    BrowserRoutes.PriceList({ params: { ws: route.ws }, search: { ...text, ...archived } }),
  );
  const next = { model: { ...model, search: trimmed } };
  return path === ctx.path ? next : { ...next, outMessage: Intent_.navigate(path) };
};

const listHandlers = (
  model: Model,
  ctx: PageContext,
  wsId: string | undefined,
  route: Route,
  committedSearch: string,
) =>
  ({
    CacheChanged: () => {
      if (wsId === undefined || model.editor?.autosave.status._tag === "Stale") return { model };
      const items = Remote.load(model.items);
      return {
        model: { ...model, items },
        commands: [
          loadItemsCommand(wsId, Remote.seqOf(items), committedSearch, model.includeArchived),
        ],
      };
    },
    LoadedItems: ({ seq, items }) => ({
      model: { ...model, items: Remote.succeed(model.items, seq, items) },
    }),

    ValidatedItems: ({ seq, items }) => {
      const next = Remote.succeed(model.items, seq, items);
      if (next === model.items) return { model };
      const editor = model.editor?.autosave.status._tag === "Stale" ? null : model.editor;
      return { model: { ...model, items: next, editor } };
    },
    FailedItems: ({ seq, failure }) => ({
      model: { ...model, items: Remote.fail(model.items, seq, failure) },
    }),

    ChangedSearch: ({ value }) => ({ model: { ...model, search: value } }),

    SubmittedSearch: () => applySearch(model, ctx, route, model.search),
    // The list follows the URL, so clearing an applied search applies at once; clearing
    // unsubmitted text only empties the field.
    ClearedSearch: () =>
      committedSearch === ""
        ? { model: { ...model, search: "" } }
        : applySearch(model, ctx, route, ""),

    ToggledIncludeArchived: ({ checked }) => {
      const nextItems = Remote.load(model.items);
      return {
        model: { ...model, includeArchived: checked, items: nextItems },
        commands:
          wsId === undefined
            ? []
            : [loadItemsCommand(wsId, Remote.seqOf(nextItems), committedSearch, checked)],
      };
    },

    ClickedRetry: () => {
      const nextItems = Remote.load(model.items);
      return {
        model: { ...model, items: nextItems },
        commands:
          wsId === undefined
            ? []
            : [
                loadItemsCommand(
                  wsId,
                  Remote.seqOf(nextItems),
                  committedSearch,
                  model.includeArchived,
                  "networkFirst",
                ),
              ],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const applyPriceListAutosaveStep = (
  model: Model,
  ed: EditorDraft,
  wsId: string,
  step: {
    readonly state: AutosaveModel;
    readonly directive: Parameters<typeof autosaveCommands>[0];
  },
): PageReturn<Model, Message> => {
  const updated: EditorDraft = { ...ed, autosave: step.state };
  return {
    model: { ...model, editor: updated },
    commands: autosaveCommands(step.directive, priceListAutosaveRun(wsId, updated)),
  };
};

const handlePriceListAutosaveConfirmed = (
  model: Model,
  { seq, item, editorKey }: Extract<Message, { _tag: "AutosaveConfirmed" }>,
  wsId: string | undefined,
): PageReturn<Model, Message> => {
  const existing = Remote.dataOf(model.items) ?? [];
  const updatedList = Arr.map(existing, (i) => (i.id === item.id ? item : i));
  const nextItems = {
    _tag: "Loaded" as const,
    seq: Remote.seqOf(model.items),
    data: updatedList,
  };
  const ed = model.editor;
  if (
    ed === null ||
    ed.idempotencyKey !== editorKey ||
    ed.autosave.status._tag !== "Saving" ||
    ed.autosave.status.seq !== seq ||
    wsId === undefined
  ) {
    return { model: { ...model, items: nextItems } };
  }
  const withRev: EditorDraft = {
    ...ed,
    id: item.id,
    revision: item.revision,
    autosave: { ...ed.autosave, sessionIntents: [] },
  };
  const gate = priceListGate(withRev, model.pending);
  const step = Autosave.settle(
    withRev.autosave,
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
  if (withRev.closingAfterSave && step.state.status._tag === "Saved") {
    return { model: { ...model, items: nextItems, editor: null } };
  }
  const nextClosing = withRev.closingAfterSave && step.state.status._tag === "Saving";
  return applyPriceListAutosaveStep(
    { ...model, items: nextItems },
    { ...withRev, closingAfterSave: nextClosing },
    wsId,
    step,
  );
};

const priceListAutosaveHandlers = (model: Model, wsId: string | undefined) =>
  ({
    Replayed: ({ replay }) => ({
      model: { ...model, editor: adoptReplay({ editor: model.editor, replay }) },
    }),
    AutosaveDue: ({ seq }) => {
      const ed = model.editor;
      if (ed === null || ed.id === null || wsId === undefined) return { model };
      return applyPriceListAutosaveStep(
        model,
        ed,
        wsId,
        Autosave.due(ed.autosave, seq, priceListGate(ed, model.pending)),
      );
    },

    BlurredEditor: () => {
      const ed = model.editor;
      if (ed === null || ed.id === null || wsId === undefined) return { model };
      return applyPriceListAutosaveStep(
        model,
        ed,
        wsId,
        Autosave.flush(ed.autosave, priceListGate(ed, model.pending)),
      );
    },

    AutosaveConfirmed: (message) => handlePriceListAutosaveConfirmed(model, message, wsId),

    AutosaveSettled: (message) => settleWrite(model, message, wsId),
    ClickedRetryAutosave: () => {
      const ed = model.editor;
      if (ed === null || ed.id === null || wsId === undefined) return { model };
      return applyPriceListAutosaveStep(
        model,
        ed,
        wsId,
        Autosave.retry(ed.autosave, priceListGate(ed, model.pending)),
      );
    },

    ClickedReloadAutosave: () => {
      if (wsId === undefined) return { model };
      const next = Remote.load(model.items);
      return {
        model: { ...model, items: next },
        commands: [
          loadItemsCommand(
            wsId,
            Remote.seqOf(next),
            model.search,
            model.includeArchived,
            "serverOnly",
          ),
        ],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const settleWrite = (
  model: Model,
  { seq, editorKey, outcome }: Extract<Message, { _tag: "AutosaveSettled" }>,
  wsId: string | undefined,
): PageReturn<Model, Message> => {
  const ed = model.editor;
  if (ed === null || ed.id === null || wsId === undefined) return { model };
  if (
    ed.idempotencyKey !== editorKey ||
    ed.autosave.status._tag !== "Saving" ||
    ed.autosave.status.seq !== seq
  )
    return { model };
  if (outcome._tag === "Queued" && ed.closingAfterSave && ed.autosave.status.trailing === "None")
    return { model: { ...model, editor: null } };
  const cleared: EditorDraft = { ...ed, closingAfterSave: false };
  return applyPriceListAutosaveStep(
    model,
    cleared,
    wsId,
    Autosave.settle(cleared.autosave, seq, outcome, priceListGate(cleared, model.pending)),
  );
};

const handlePriceListSubmitted = (
  model: Model,
  ctx: PageContext,
  wsId: string | undefined,
): PageReturn<Model, Message> => {
  if (model.editor === null || model.editor.saving || wsId === undefined) return { model };
  if (Str.trim(model.editor.name) === "") {
    return {
      model: {
        ...model,
        editor: { ...model.editor, error: tLocal(ctx.locale, "nameRequired") },
      },
    };
  }
  if (parseUserDecimal(model.editor.unitPrice) === null) {
    return {
      model: {
        ...model,
        editor: { ...model.editor, error: tLocal(ctx.locale, "priceInvalid") },
      },
    };
  }
  const nextEditor: EditorDraft = { ...model.editor, saving: true, error: null };
  return {
    model: { ...model, editor: nextEditor },
    commands: [writeItem(wsId, nextEditor)],
  };
};

const handlePriceListSaved = (
  model: Model,
  item: PriceListItemRecord,
  tr: ReturnType<typeof translator>,
): PageReturn<Model, Message> => {
  const existing = Remote.dataOf(model.items) ?? [];
  const idx = Option.getOrElse(
    Arr.findFirstIndex(existing, (i) => i.id === item.id),
    () => -1,
  );
  const updated =
    idx >= 0 ? Arr.map(existing, (i) => (i.id === item.id ? item : i)) : [item, ...existing];
  const nextSeq = Remote.seqOf(model.items);
  return {
    model: {
      ...model,
      items: { _tag: "Loaded", seq: nextSeq, data: updated },
      editor: null,
    },
    outMessage: Intent_.toast(tr.t("common.toast.saved"), "info"),
  };
};

const handleClosePriceListEditor = (
  model: Model,
  wsId: string | undefined,
): PageReturn<Model, Message> => {
  const ed = model.editor;
  if (ed === null || ed.id === null || wsId === undefined) {
    return { model: { ...model, editor: null } };
  }
  const step = Autosave.flush(ed.autosave, priceListGate(ed, model.pending));
  if (step.state.status._tag === "Saving") {
    const updated: EditorDraft = { ...ed, autosave: step.state, closingAfterSave: true };
    return {
      model: { ...model, editor: updated },
      commands: autosaveCommands(step.directive, priceListAutosaveRun(wsId, updated)),
    };
  }
  return {
    model: { ...model, editor: null },
    commands: autosaveCommands(step.directive, priceListAutosaveRun(wsId, ed)),
  };
};

const openPending = (model: Model, record: PendingRecord) => {
  const fields = Schema.decodeUnknownOption(PendingItemFields)(record.payload);
  if (Option.isNone(fields)) return { model };
  const editor = draftFromItem({ ...fields.value, id: record.id, revision: record.revision });
  return {
    model: {
      ...model,
      editor: { ...editor, autosave: { ...editor.autosave, sessionIntents: record.intentIds } },
    },
  };
};

const editorHandlers = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  wsId: string | undefined,
) =>
  ({
    ClickedNew: () => ({
      model: { ...model, editor: emptyDraft(ctx.workspace?.taxRegime) },
    }),

    ClickedCloseEditor: () => handleClosePriceListEditor(model, wsId),

    ChangedField: ({ field, value }) => {
      if (model.editor === null) return { model };
      const nextEd: EditorDraft = {
        ...model.editor,
        [field]: value,
        error: null,
        closingAfterSave: false,
      };
      if (nextEd.id === null || wsId === undefined) return { model: { ...model, editor: nextEd } };
      const input: AutosaveInput = field === "currency" || field === "vat" ? "discrete" : "text";
      const step = Autosave.edit(nextEd.autosave, input);
      const updated: EditorDraft = { ...nextEd, autosave: step.state };
      return {
        model: { ...model, editor: updated },
        commands: autosaveCommands(step.directive, priceListAutosaveRun(wsId, updated)),
      };
    },

    SubmittedEditor: () => handlePriceListSubmitted(model, ctx, wsId),

    SavedItem: ({ item }) => handlePriceListSaved(model, item, tr),

    FailedSave: ({ failure }) => {
      if (model.editor === null) return { model };
      const msg = failure.staleRevision
        ? tLocal(ctx.locale, "staleNotice")
        : textOf(tr, failure.text);
      return {
        model: { ...model, editor: { ...model.editor, saving: false, error: msg } },
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const pendingHandlers = (model: Model, ctx: PageContext, wsId: string | undefined) =>
  ({
    PendingChanged: ({ pending }) => {
      const next = { ...model, pending };
      const ed = model.editor;
      if (ed === null || ed.id === null || wsId === undefined) return { model: next };
      const step = Autosave.pendingChanged(ed.autosave, priceListGate(ed, pending));
      const result = applyPriceListAutosaveStep(next, ed, wsId, step);
      return {
        ...result,
        commands: [
          ...(result.commands ?? []),
          ...replayCommands({
            message: Message,
            reply: Message.Replayed,
            wsId,
            group: "priceList",
            editor: ed,
            pending,
          }),
        ],
      };
    },
    EditPending: ({ id }) => {
      const row = Option.getOrUndefined(Arr.findFirst(model.pending, (r) => r.id === id));
      return row !== undefined ? openPending(model, row) : { model };
    },
    QueuedItem: () => ({
      model: { ...model, editor: null },
      outMessage: Intent_.toast(pendingLabels(ctx.locale).label, "info"),
    }),
    ClickedEdit: ({ item }) => {
      const row = Option.getOrUndefined(Arr.findFirst(model.pending, (r) => r.id === item.id));
      return row !== undefined
        ? openPending(model, row)
        : { model: { ...model, editor: draftFromItem(item) } };
    },
  }) satisfies Partial<UpdateHandlers>;

const archiveHandlers = (
  model: Model,
  tr: ReturnType<typeof translator>,
  wsId: string | undefined,
) =>
  ({
    RequestedArchive: ({ item }) => ({
      model: { ...model, confirmArchive: item },
    }),

    CancelledArchive: () => ({
      model: { ...model, confirmArchive: null },
    }),

    ConfirmedArchive: () => {
      if (
        model.confirmArchive === null ||
        wsId === undefined ||
        Arr.some(model.pending, (r) => r.id === model.confirmArchive?.id)
      )
        return { model };
      return {
        model: { ...model, archiving: true },
        commands: [archiveItemCommand(wsId, model.confirmArchive.id)],
      };
    },

    ArchivedItem: ({ id }) => {
      const targetName = model.confirmArchive?.name ?? "";
      const existing = Remote.dataOf(model.items) ?? [];
      const updated = model.includeArchived
        ? Arr.map(existing, (i) => (i.id === id ? { ...i, archived: true } : i))
        : Arr.filter(existing, (i) => i.id !== id);
      return {
        model: {
          ...model,
          items: { _tag: "Loaded", seq: Remote.seqOf(model.items), data: updated },
          confirmArchive: null,
          archiving: false,
          editor: model.editor?.id === id ? null : model.editor,
        },
        outMessage: Intent_.toast(tr.t("common.toast.archived", { name: targetName }), "info"),
      };
    },

    FailedArchive: ({ failure }) => ({
      model: { ...model, archiving: false, confirmArchive: null },
      outMessage: Intent_.toast(textOf(tr, failure.text), "error"),
    }),
  }) satisfies Partial<UpdateHandlers>;

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> => {
  const tr = translator(ctx.locale);
  const wsId = ctx.workspace?.id;
  const route = model.route;
  const committedSearch = route.text ?? "";

  return Message.match(message, {
    ...listHandlers(model, ctx, wsId, route, committedSearch),
    ...editorHandlers(model, ctx, tr, wsId),
    ...pendingHandlers(model, ctx, wsId),
    ...priceListAutosaveHandlers(model, wsId),
    ...archiveHandlers(model, tr, wsId),
  } satisfies UpdateHandlers);
});

export const subscriptions = ({ workspace }: PageContext) =>
  workspace === null
    ? []
    : [
        Subscription.make("price-list-pending", workspace.id, (workspaceId) =>
          Stream.map(pendingRecords({ workspaceId, group: "priceList" }), (pending) =>
            Message.PendingChanged({ pending }),
          ),
        ),
        Subscription.make("price-list-cache", workspace.id, (workspaceId) =>
          Stream.map(localCacheChanges(workspaceId, ["priceListItems"]), () =>
            Message.CacheChanged(),
          ),
        ),
      ];

export const title: {
  (ctx: PageContext): (_model: Model) => string;
  (_model: Model, ctx: PageContext): string;
} = Fn.dual(2, (_model: Model, ctx: PageContext): string =>
  translator(ctx.locale).t("priceList.title"),
);

const formatVatLabel = (locale: PageContext["locale"], treatment: string | null): string => {
  const tr = translator(locale);
  if (!Schema.is(VatTreatment)(treatment)) return "—";
  const label = enumLabel(tr, "vatTreatment", treatment);
  const rate = vatRatePercent(treatment);
  if (rate === 0) return label;
  return tr.t("priceList.vatToday", {
    treatment: label,
    rate: Format.formatVatRate(locale, rate),
  });
};

const viewPriceListToolbar = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  items: ReadonlyArray<PriceListItemRecord> | undefined,
): Markup => (
  <div data-slot={"rec-toolbar"} class={"flex flex-wrap items-center justify-between gap-3"}>
    <search>
      <form
        class={ui.row}
        {...{ action: Str.split(ctx.path, "?")[0] ?? ctx.path }}
        use={(element) =>
          element.on("submit", send(Message.SubmittedSearch()), { preventDefault: true })
        }
      >
        <div class={"relative max-w-sm flex-1 basis-60"}>
          <SearchInput
            name={"text"}
            value={model.search}
            placeholder={tr.t("priceList.search")}
            clearLabel={tr.t("common.action.clearSearch")}
            onClear={send(Message.ClearedSearch())}
            ariaLabel={tr.t("priceList.search")}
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
        <Button label={tr.t("common.action.search")} type={"submit"} />
      </form>
    </search>
    <div class={ui.row}>
      <Checkbox
        id={"pricelist-include-archived"}
        label={tr.t("priceList.showArchived")}
        checked={model.includeArchived}
        onToggle={(checked) => send(Message.ToggledIncludeArchived({ checked }))}
      />
      {items !== undefined && (
        <span class={cn(ui.small, ui.muted, ui.num)}>
          {tLocal(ctx.locale, "countLabel", { count: items.length })}
        </span>
      )}
    </div>
  </div>
);

/** What a row shows: the confirmed record, or a pending create's queued fields. */
type RowFields = typeof PendingItemFields.Type & { readonly archived: boolean };
type PriceRow = OverlaidRow<PriceListItemRecord> & { readonly fields: RowFields };

const priceRows = (
  items: ReadonlyArray<PriceListItemRecord>,
  pending: ReadonlyArray<PendingRecord>,
): ReadonlyArray<PriceRow> =>
  Arr.flatMap(overlayRows(items, pending), (row): ReadonlyArray<PriceRow> => {
    if (row.record !== null) return [{ ...row, fields: row.record }];
    const fields = Schema.decodeUnknownOption(PendingItemFields)(row.pending?.payload);
    return Option.isSome(fields) ? [{ ...row, fields: { ...fields.value, archived: false } }] : [];
  });

const viewPriceListItemName = (item: RowFields): Markup => (
  <div class={cn(ui.stack, item.archived && "opacity-65")} style={{ "--kb-gap": "2px" }}>
    <strong>{item.name}</strong>
    {item.description !== null && item.description !== "" && (
      <span class={cn(ui.small, ui.muted)}>{item.description}</span>
    )}
  </div>
);

const editRowMessage = (row: PriceRow): Message =>
  row.record === null
    ? Message.EditPending({ id: row.id })
    : Message.ClickedEdit({ item: row.record });

/** Trailing cell: the row's edit action plus its reserved sync glyph (ADR-0018 L1/L2). */
const viewRowActions = (
  row: PriceRow,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
): Markup => (
  <span class="inline-flex items-center justify-end gap-2">
    {writable && (
      <Button
        data-row-primary="true"
        label={tr.t("common.action.edit")}
        variant={"ghost"}
        small={true}
        onClick={send(editRowMessage(row))}
      />
    )}
    <RowSyncGlyph sync={row.pending?.sync ?? "synced"} {...pendingLabels(ctx.locale)} />
  </span>
);

const viewPriceListTable = (
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  rows: ReadonlyArray<PriceRow>,
): Markup => (
  <Table<PriceRow>
    caption={tr.t("priceList.title")}
    rows={rows}
    rowKey={(row) => row.id}
    columns={[
      {
        header: tr.t("priceList.column.name"),
        cell: (row) => viewPriceListItemName(row.fields),
      },
      {
        header: tr.t("priceList.column.unit"),
        cell: (row) => <span class={ui.muted}>{row.fields.unit ?? "—"}</span>,
      },
      {
        header: tr.t("priceList.column.price"),
        align: "end",
        numeric: true,
        cell: (row) => moneyText(ctx.locale, row.fields.unitPrice, row.fields.currency),
      },
      {
        header: tr.t("priceList.column.vat"),
        cell: (row) => formatVatLabel(ctx.locale, row.fields.vat),
      },
      {
        header: tr.t("common.field.status"),
        cell: (row) =>
          row.fields.archived ? (
            <Badge label={tLocal(ctx.locale, "archivedBadge")} tone={"outline"} />
          ) : (
            <Badge label={tLocal(ctx.locale, "activeBadge")} tone={"paid"} />
          ),
      },
      {
        header: "",
        align: "end",
        cell: (row) => viewRowActions(row, ctx, send, tr, writable),
      },
    ]}
  />
);

const viewPriceListItems = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  headers: ReadonlyArray<SkeletonHeader>,
  items: ReadonlyArray<PriceListItemRecord> | undefined,
): Markup => {
  if (model.items._tag === "Loading" || model.items._tag === "Idle") {
    return <SkeletonTable headers={headers} rows={6} />;
  }
  const rows = priceRows(items ?? [], model.pending);
  if (model.items._tag === "Failed") {
    // Offline creates stay visible as rows even when the list itself cannot load.
    const banner = (
      <Banner
        text={textOf(tr, model.items.failure.text)}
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
    return rows.length === 0 ? (
      banner
    ) : (
      <div class={ui.stack}>
        {banner}
        {viewPriceListTable(ctx, send, tr, writable, rows)}
      </div>
    );
  }
  if (rows.length === 0) {
    const action = writable
      ? {
          action: (
            <Button
              label={tr.t("priceList.empty.cta")}
              variant={"primary"}
              icon={<Icon name={"plus"} size={16} />}
              onClick={send(Message.ClickedNew())}
            />
          ),
        }
      : undefined;
    return <EmptyState title={tr.t("priceList.empty.title")} {...action} />;
  }
  return viewPriceListTable(ctx, send, tr, writable, rows);
};

const priceListEditorActions = (
  ed: EditorDraft,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
) => [
  ...(ed.id !== null
    ? [
        <AutosaveStatus
          locale={ctx.locale}
          state={ed.autosave}
          onRetry={send(Message.ClickedRetryAutosave())}
          onReload={send(Message.ClickedReloadAutosave())}
        />,
      ]
    : []),
  <Button
    label={tr.t("common.action.close")}
    variant={"ghost"}
    small={true}
    onClick={send(Message.ClickedCloseEditor())}
  />,
];

const priceListEditorFooter = (
  pending: boolean,
  ed: EditorDraft,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
) => (
  <CardActions
    start={
      ed.id !== null && ed.revision !== null && !pending ? (
        <Button
          label={tr.t("common.action.archive")}
          variant={"danger"}
          small={true}
          onClick={send(
            Message.RequestedArchive({
              item: {
                id: ed.id,
                name: ed.name,
                description: ed.description || null,
                unit: ed.unit || null,
                unitPrice: ed.unitPrice,
                currency: ed.currency,
                vat: ed.vat || null,
                archived: false,
                revision: ed.revision,
              },
            }),
          )}
        />
      ) : undefined
    }
  >
    {ed.id === null && (
      <Button
        label={tr.t("common.action.create")}
        variant={"primary"}
        type={"submit"}
        busy={ed.saving}
      />
    )}
  </CardActions>
);

const priceListEditorGrid = (
  ed: EditorDraft,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
) => (
  <div data-slot={"form-grid"} class={ui.formGrid}>
    <TextField
      id={"pli-price"}
      label={tr.t("common.field.unitPrice")}
      value={ed.unitPrice}
      required={true}
      mono={true}
      onInput={(value) => send(Message.ChangedField({ field: "unitPrice", value }))}
    />
    <SelectField
      id={"pli-currency"}
      label={tr.t("common.field.currency")}
      value={ed.currency}
      options={CURRENCY_SELECT_OPTIONS}
      searchable={true}
      searchPlaceholder={tr.t("common.action.search")}
      emptyText={tr.t("common.state.noMatches")}
      onChange={(value) => send(Message.ChangedField({ field: "currency", value }))}
    />
    <TextField
      id={"pli-unit"}
      label={tr.t("common.field.unit")}
      value={ed.unit}
      placeholder={tr.t("common.unit.hour")}
      onInput={(value) => send(Message.ChangedField({ field: "unit", value }))}
    />
    <div class="@form:col-span-2">
      <SelectField
        id={"pli-vat"}
        class="min-w-[min(100%,18rem)]"
        label={tr.t("common.field.vat")}
        value={ed.vat}
        options={[
          { value: "", label: tLocal(ctx.locale, "vatDefault") },
          ...Arr.map(VAT_TREATMENTS, (v) => ({
            value: v,
            label: formatVatLabel(ctx.locale, v),
          })),
        ]}
        onChange={(value) => send(Message.ChangedField({ field: "vat", value }))}
      />
    </div>
  </div>
);

const viewPriceListEditor = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup =>
  model.editor === null ? (
    View.text("")
  ) : (
    <Card>
      <CardTitle
        title={
          model.editor.id === null ? tLocal(ctx.locale, "newItem") : tLocal(ctx.locale, "editItem")
        }
        actions={priceListEditorActions(model.editor, ctx, send, tr)}
      />
      {PendingBadge({
        edits: Arr.filter(model.pending, (r) => r.id === model.editor?.id),
        ...pendingLabels(ctx.locale),
      })}
      <form
        class={ui.stack}
        use={(element) => {
          const isCreate = model.editor?.id === null;
          const withSubmit = element.on(
            "submit",
            send(isCreate ? Message.SubmittedEditor() : Message.BlurredEditor()),
            { preventDefault: true },
          );
          return isCreate ? withSubmit : withSubmit.on("focusout", send(Message.BlurredEditor()));
        }}
      >
        {model.editor.error !== null && <Banner text={model.editor.error} tone={"error"} />}
        <TextField
          id={"pli-name"}
          label={tr.t("priceList.column.name")}
          value={model.editor.name}
          required={true}
          onInput={(value) => send(Message.ChangedField({ field: "name", value }))}
        />
        <TextArea
          id={"pli-desc"}
          label={tr.t("common.field.description")}
          value={model.editor.description}
          onInput={(value) => send(Message.ChangedField({ field: "description", value }))}
        />
        {priceListEditorGrid(model.editor, ctx, send, tr)}
        {priceListEditorFooter(
          Arr.some(model.pending, (r) => r.id === model.editor?.id),
          model.editor,
          send,
          tr,
        )}
      </form>
    </Card>
  );

const viewArchiveDialog = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup =>
  model.confirmArchive === null ? (
    View.text("")
  ) : (
    <Dialog
      id={"pricelist-archive-dialog"}
      title={tLocal(ctx.locale, "archiveTitle")}
      onClose={send(Message.CancelledArchive())}
      alert={true}
      body={[<p>{tLocal(ctx.locale, "archiveBody", { name: model.confirmArchive.name })}</p>]}
      actions={[
        <Button label={tr.t("common.action.cancel")} onClick={send(Message.CancelledArchive())} />,
        <Button
          label={tr.t("common.action.archive")}
          variant={"danger"}
          busy={model.archiving}
          onClick={send(Message.ConfirmedArchive())}
        />,
      ]}
    />
  );

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const tr = translator(ctx.locale);
  const writable = canWrite(ctx);
  const items = Remote.dataOf(model.items);
  const headers: ReadonlyArray<SkeletonHeader> = [
    tr.t("priceList.column.name"),
    tr.t("priceList.column.unit"),
    { label: tr.t("priceList.column.price"), align: "end" },
    { label: tr.t("priceList.column.vat"), align: "end" },
    tr.t("common.field.status"),
    { label: "", align: "end" },
  ];

  const toolbar = viewPriceListToolbar(model, ctx, send, tr, items);

  const listBody = viewPriceListItems(model, ctx, send, tr, writable, headers, items);

  const editorPanel = viewPriceListEditor(model, ctx, send, tr);

  const archiveModal = viewArchiveDialog(model, ctx, send, tr);

  return (
    <Page>
      <PageHeader
        title={tr.t("priceList.title")}
        actions={
          writable
            ? [
                <Button
                  label={tr.t("priceList.new")}
                  variant={"primary"}
                  icon={<Icon name={"plus"} size={16} />}
                  onClick={send(Message.ClickedNew())}
                />,
              ]
            : []
        }
      />
      {toolbar}
      <div
        class={
          model.editor === null
            ? "grid grid-cols-1 gap-4"
            : "grid grid-cols-1 items-start gap-4 @split:grid-cols-[minmax(0,1.4fr)_minmax(300px,0.9fr)]"
        }
      >
        {listBody}
        {editorPanel}
      </div>
      {archiveModal}
    </Page>
  );
});
