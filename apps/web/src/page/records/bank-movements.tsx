/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Bank Movements page (ADR-0015, routes `BankMovements` | `BankMovement`).
 * - List with URL-backed status, direction, bank account, and search filters.
 * - Detail with proportion bar, possible-duplicate comparison, linked payments (with remove),
 *   interactive split allocation builder (`If-Match` + `Idempotency-Key`, `PendingSync` handling),
 *   and Ignore / Ignore remainder / Reopen actions.
 */
import { Subscription } from "@effect/ui";
import {
  BankAccountId,
  type BankMovementAllocationInput,
  BankMovementId,
  DocumentId,
  ExpenseId,
  PaymentId,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Api, Format } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Str from "effect/String";
import { cachedGet, cachedList, lookupStrict, request } from "../../app/api";
import type { PageCommand } from "../../app/commands";
import { translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import { localCacheChanges } from "../../app/local-cache-subscription";
import type { MessageHandlers, PageContext, PageReturn } from "../../app/page";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import {
  type BankAccountOption,
  type BankMovementViewRec,
  bmCopy,
  buildAllocationInputs,
  Message,
  type Model,
  normalizeMovementSummary,
  normalizeMovementView,
  type Route,
  type SearchTargetOption,
  suggestedStageAmount,
} from "./bank-movements-shared";
import { viewBankMovementsPage } from "./bank-movements-views";
import { apiCommand, moneyText, newIdempotencyKey, normalizeExpenseSummary } from "./shared";

export { Message, Model, Route } from "./bank-movements-shared";

// --- Local wire decoders for lookup/search items -------------------------------------------------

const BankAccountWire = Schema.Struct({
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
  currency: Schema.String,
  accountNumber: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
  iban: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
});

const decodeBankAccount = Schema.decodeUnknownOption(BankAccountWire);

const DocumentWire = Schema.Struct({
  id: Schema.String,
  number: Schema.NullOr(Schema.String),
  settlement: Schema.String,
  contact: Schema.Struct({ name: Schema.String }),
  total: Schema.Struct({ amount: Schema.BigDecimal, currency: Schema.String }),
});

// Opaque document list fields can arrive as wire JSON strings (`total.amount: "1500"`).
const decodeDocument = Schema.decodeUnknownOption(
  Schema.Union([DocumentWire, Schema.toCodecJson(DocumentWire)]),
);

const matchesExpenseSearch = (
  text: string,
  exp: ReturnType<typeof normalizeExpenseSummary>,
): boolean => {
  const q = Str.toLowerCase(Str.trim(text));
  if (q === "") return true;
  const hay = Str.toLowerCase(
    Arr.join(
      Arr.filter(
        [exp.supplierName, exp.supplierDocumentNumber, exp.variableSymbol, exp.total, exp.id],
        (v): v is string => v !== null && v !== undefined,
      ),
      " ",
    ),
  );
  return Str.includes(q)(hay);
};

// --- Commands ------------------------------------------------------------------------------------

const cmdLoadAccounts = (workspaceId: WorkspaceId, seq: number): PageCommand<Message> =>
  apiCommand(
    Message,
    "BankMovements.LoadAccounts",
    lookupStrict({ kind: "bankAccounts", workspaceId, policy: "cacheFirst" }).pipe(
      Effect.map(
        (items): Message =>
          Message.LoadedAccounts({
            seq,
            items: Arr.filterMap(items, (raw) =>
              Option.match(decodeBankAccount(raw), {
                onNone: () => Result.failVoid,
                onSome: (a): Result.Result<BankAccountOption, void> =>
                  Result.succeed({
                    id: a.id,
                    label:
                      a.name ??
                      Format.formatBankAccount({
                        accountNumber: a.accountNumber ?? null,
                        iban: a.iban ?? null,
                      }) ??
                      a.id,
                    currency: a.currency,
                  }),
              }),
            ),
          }),
      ),
      Effect.catch((failure) => Effect.succeed(Message.FailedAccounts({ seq, failure }))),
    ),
  );

type ListQuery = Extract<Route, { readonly _tag: "BankMovements" }>["query"];

type QueryPatch = {
  readonly [K in keyof ListQuery]?: ListQuery[K] | undefined;
};

const emptyListQuery = (): { -readonly [K in keyof ListQuery]: ListQuery[K] } => ({});

const cleanListQuery = (q: QueryPatch): ListQuery => {
  const out = emptyListQuery();
  if (q.status !== undefined) out.status = q.status;
  if (q.direction !== undefined) out.direction = q.direction;
  if (q.bankAccountId !== undefined) out.bankAccountId = q.bankAccountId;
  const trimmed = q.search === undefined ? "" : Str.trim(q.search);
  if (trimmed !== "") out.search = trimmed;
  return out;
};

const cmdLoadList = (
  workspaceId: WorkspaceId,
  route: Extract<Route, { readonly _tag: "BankMovements" }>,
  seq: number,
  policy: "cacheFirst" | "networkFirst" = "cacheFirst",
): PageCommand<Message> =>
  apiCommand(
    Message,
    "BankMovements.List",
    cachedList(
      {
        collection: "bankMovements",
        workspaceId,
        policy,
        query: { ...cleanListQuery(route.query), limit: 100 },
      },
      (page): Message =>
        Message.LoadedList({
          seq,
          items: Arr.map(page.items, normalizeMovementSummary),
        }),
      (failure): Message => Message.FailedList({ seq, failure }),
    ),
  );

const cmdLoadDetail = (
  workspaceId: WorkspaceId,
  movementId: string,
  seq: number,
  policy: "cacheFirst" | "networkFirst" = "cacheFirst",
): PageCommand<Message> =>
  apiCommand(
    Message,
    "BankMovements.Get",
    cachedGet(
      { collection: "bankMovements", workspaceId, id: movementId, policy },
      (raw): Message => Message.LoadedDetail({ seq, movement: normalizeMovementView(raw) }),
      (failure): Message => Message.FailedDetail({ seq, failure }),
    ),
  );

const cmdSearchDocuments = (
  workspaceId: WorkspaceId,
  text: string,
  seq: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "BankMovements.SearchDocs",
    cachedList(
      {
        collection: "documents",
        workspaceId,
        policy: "networkFirst",
        query: { text, status: "issued", limit: 15 },
      },
      (page): Message =>
        Message.LoadedTargetResults({
          seq,
          items: Arr.filterMap(page.items, (raw) =>
            Option.match(decodeDocument(raw), {
              onNone: () => Result.failVoid,
              onSome: (doc): Result.Result<SearchTargetOption, void> =>
                doc.settlement === "paid" || doc.settlement === "credited"
                  ? Result.failVoid
                  : Result.succeed({
                      targetKind: "document",
                      targetId: doc.id,
                      label: doc.number ?? doc.id,
                      sublabel: doc.contact.name,
                      suggestedAmount: doc.total.amount.pipe(
                        BigDecimal.normalize,
                        BigDecimal.format,
                      ),
                      currency: doc.total.currency,
                    }),
            }),
          ),
        }),
      (failure): Message => Message.FailedTargetResults({ seq, failure }),
    ),
  );

const cmdSearchExpenses = (
  workspaceId: WorkspaceId,
  text: string,
  seq: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "BankMovements.SearchExpenses",
    cachedList(
      {
        collection: "expenses",
        workspaceId,
        policy: "networkFirst",
        query: { limit: 50 },
      },
      (page): Message =>
        Message.LoadedTargetResults({
          seq,
          items: Arr.flatMap(page.items, (raw): ReadonlyArray<SearchTargetOption> => {
            const exp = normalizeExpenseSummary(raw);
            if (
              exp.settlement === "paid" ||
              exp.total === null ||
              exp.currency === null ||
              !matchesExpenseSearch(text, exp)
            ) {
              return [];
            }
            return [
              {
                targetKind: "expense",
                targetId: exp.id,
                label: exp.supplierDocumentNumber ?? exp.supplierName ?? exp.id,
                sublabel: exp.supplierName,
                suggestedAmount: exp.total,
                currency: exp.currency,
              },
            ];
          }),
        }),
      (failure): Message => Message.FailedTargetResults({ seq, failure }),
    ),
  );

const cmdAllocate = (
  workspaceId: WorkspaceId,
  movementId: BankMovementId,
  expectedRevision: number,
  requestKey: string,
  allocations: readonly [BankMovementAllocationInput, ...BankMovementAllocationInput[]],
): PageCommand<Message> =>
  apiCommand(
    Message,
    "BankMovements.Allocate",
    request(
      (c) =>
        c.bankMovements.allocate({
          params: { workspaceId, movementId },
          headers: {
            ...Api.idempotencyHeaders(requestKey),
            "if-match": `"${expectedRevision}"`,
          },
          payload: { allocations },
        }),
      (raw): Message => Message.AllocatedMovement({ movement: normalizeMovementView(raw) }),
      (failure): Message => Message.FailedAllocate({ failure }),
    ),
  );

const cmdIgnore = (
  workspaceId: WorkspaceId,
  movementId: BankMovementId,
  expectedRevision: number,
  mode: "ignore" | "ignoreRemainder",
  reason: string,
): PageCommand<Message> => {
  const trimmed = Str.trim(reason);
  const payload = trimmed === "" ? {} : { reason: trimmed };
  const headers = { "if-match": `"${expectedRevision}"` };
  return apiCommand(
    Message,
    mode === "ignore" ? "BankMovements.Ignore" : "BankMovements.IgnoreRemainder",
    request(
      (c) =>
        mode === "ignore"
          ? c.bankMovements.ignore({ params: { workspaceId, movementId }, headers, payload })
          : c.bankMovements.ignoreRemainder({
              params: { workspaceId, movementId },
              headers,
              payload,
            }),
      (raw): Message =>
        Message.UpdatedMovement({
          movement: normalizeMovementView(raw),
          kind: mode === "ignore" ? "ignored" : "ignoredRemainder",
        }),
      (failure): Message => Message.FailedMovementAction({ failure }),
    ),
  );
};

const cmdReopen = (
  workspaceId: WorkspaceId,
  movementId: BankMovementId,
  expectedRevision: number,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "BankMovements.Reopen",
    request(
      (c) =>
        c.bankMovements.reopen({
          params: { workspaceId, movementId },
          headers: { "if-match": `"${expectedRevision}"` },
        }),
      (raw): Message =>
        Message.UpdatedMovement({ movement: normalizeMovementView(raw), kind: "reopened" }),
      (failure): Message => Message.FailedMovementAction({ failure }),
    ),
  );

const cmdRemoveLinkedPayment = (
  workspaceId: WorkspaceId,
  paymentId: string,
  targetKind: "document" | "expense",
  targetId: string,
  reason: string,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "BankMovements.RemovePayment",
    request(
      (c) =>
        c.payments.remove({
          parent:
            targetKind === "document"
              ? { documentId: DocumentId.make(targetId) }
              : { expenseId: ExpenseId.make(targetId) },
          params: { workspaceId, paymentId: PaymentId.make(paymentId) },
          payload: { reason: Str.trim(reason) || "Removed from bank movement" },
        }),
      (): Message => Message.RemovedPayment(),
      (failure): Message => Message.FailedMovementAction({ failure }),
    ),
  );

// --- Init & Subscriptions ------------------------------------------------------------------------

const workspaceIdOf = (ctx: PageContext): WorkspaceId | undefined =>
  ctx.workspace !== null ? WorkspaceId.make(ctx.workspace.id) : undefined;

const initialModel = (route: Route): Model => ({
  route,
  searchInput: route._tag === "BankMovements" ? (route.query.search ?? "") : "",
  accounts: Remote.idle,
  list: Remote.idle,
  detail: Remote.idle,
  staged: [],
  allocateKey: newIdempotencyKey("bm-alloc"),
  allocating: false,
  allocationError: null,
  targetSearch: "",
  targetResults: Remote.idle,
  ignoreDialog: null,
  mutating: false,
  removePayment: null,
  actionFailure: null,
});

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const base = initialModel(route);
  const wsId = workspaceIdOf(ctx);
  if (wsId === undefined) return { model: base };
  const accounts = Remote.load(base.accounts);
  if (route._tag === "BankMovements") {
    const list = Remote.load(base.list);
    return {
      model: { ...base, accounts, list },
      commands: [
        cmdLoadAccounts(wsId, Remote.seqOf(accounts)),
        cmdLoadList(wsId, route, Remote.seqOf(list)),
      ],
    };
  }
  const detail = Remote.load(base.detail);
  return {
    model: { ...base, accounts, detail },
    commands: [
      cmdLoadAccounts(wsId, Remote.seqOf(accounts)),
      cmdLoadDetail(wsId, route.id, Remote.seqOf(detail)),
    ],
  };
});

export const subscriptions = (ctx: PageContext) =>
  ctx.workspace === null
    ? []
    : [
        Subscription.make("bank-movements-cache", ctx.workspace.id, (workspaceId) =>
          Stream.map(localCacheChanges(workspaceId, ["bankMovements"]), () =>
            Message.CacheChanged(),
          ),
        ),
      ];

// --- Update --------------------------------------------------------------------------------------

const navigateWithQuery = (model: Model, patch: QueryPatch): PageReturn<Model, Message> => {
  if (model.route._tag !== "BankMovements") return { model };
  const nextQuery = cleanListQuery({ ...model.route.query, ...patch });
  return {
    model,
    outMessage: Intent_.navigate(
      href({ _tag: "BankMovements", ws: model.route.ws, query: nextQuery }),
      true,
    ),
  };
};

const reloadCurrent = (
  model: Model,
  wsId: WorkspaceId | undefined,
  policy: "cacheFirst" | "networkFirst",
): PageReturn<Model, Message> => {
  if (wsId === undefined) return { model };
  if (model.route._tag === "BankMovements") {
    const list = Remote.load(model.list);
    return {
      model: { ...model, list },
      commands: [cmdLoadList(wsId, model.route, Remote.seqOf(list), policy)],
    };
  }
  const detail = Remote.load(model.detail);
  return {
    model: { ...model, detail },
    commands: [cmdLoadDetail(wsId, model.route.id, Remote.seqOf(detail), policy)],
  };
};

const submitAllocation = (
  model: Model,
  ctx: PageContext,
  wsId: WorkspaceId | undefined,
): PageReturn<Model, Message> => {
  const movement = Remote.dataOf(model.detail);
  if (wsId === undefined || movement === undefined) return { model };
  const built = buildAllocationInputs(
    model.staged,
    movement.amount.currency,
    movement.remainingAmount.amount,
  );
  if (built._tag === "InvalidAmount") {
    return { model: { ...model, allocationError: bmCopy(ctx.locale, "invalidAmount") } };
  }
  if (built._tag === "ExceedsRemaining") {
    return {
      model: {
        ...model,
        allocationError: bmCopy(ctx.locale, "exceedsRemaining", {
          remaining: moneyText(
            ctx.locale,
            movement.remainingAmount.amount,
            movement.remainingAmount.currency,
          ),
        }),
      },
    };
  }
  return {
    model: { ...model, allocating: true, allocationError: null, actionFailure: null },
    commands: [
      cmdAllocate(
        wsId,
        BankMovementId.make(movement.id),
        movement.revision,
        model.allocateKey,
        built.allocations,
      ),
    ],
  };
};

const updatedDetailModel = (model: Model, movement: BankMovementViewRec): Model => ({
  ...model,
  detail: { _tag: "Loaded", seq: Remote.seqOf(model.detail) + 1, data: movement },
  staged: [],
  allocateKey: newIdempotencyKey("bm-alloc"),
  allocating: false,
  allocationError: null,
  ignoreDialog: null,
  mutating: false,
  actionFailure: null,
});

const toastForUpdateKind = (
  ctx: PageContext,
  kind: "ignored" | "ignoredRemainder" | "reopened",
): string => {
  const tr = translator(ctx.locale);
  if (kind === "ignored") return tr.t("bankMovements.detail.ignoredToast");
  if (kind === "ignoredRemainder") return tr.t("bankMovements.detail.remainderIgnoredToast");
  return tr.t("bankMovements.detail.reopenedToast");
};

const listHandlers = (model: Model, wsId: WorkspaceId | undefined) =>
  ({
    LoadedAccounts: ({ seq, items }) => ({
      model: { ...model, accounts: Remote.succeed(model.accounts, seq, items) },
    }),
    FailedAccounts: ({ seq, failure }) => ({
      model: { ...model, accounts: Remote.fail(model.accounts, seq, failure) },
    }),
    LoadedList: ({ seq, items }) => ({
      model: { ...model, list: Remote.succeed(model.list, seq, items) },
    }),
    FailedList: ({ seq, failure }) => ({
      model: { ...model, list: Remote.fail(model.list, seq, failure) },
    }),
    ClickedRetryList: () => reloadCurrent(model, wsId, "networkFirst"),
    ChangedSearchInput: ({ value }) => ({ model: { ...model, searchInput: value } }),
    SubmittedSearch: () =>
      navigateWithQuery(model, { search: Str.trim(model.searchInput) || undefined }),
    ClearedSearch: () => navigateWithQuery({ ...model, searchInput: "" }, { search: undefined }),
    SelectedStatusFilter: ({ status }) => navigateWithQuery(model, { status: status ?? undefined }),
    SelectedDirectionFilter: ({ direction }) =>
      navigateWithQuery(model, { direction: direction ?? undefined }),
    SelectedAccountFilter: ({ bankAccountId }) =>
      navigateWithQuery(model, {
        bankAccountId: bankAccountId === null ? undefined : BankAccountId.make(bankAccountId),
      }),
    CacheChanged: () => reloadCurrent(model, wsId, "cacheFirst"),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const stagingHandlers = (model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) =>
  ({
    ChangedTargetSearch: ({ value }) => ({ model: { ...model, targetSearch: value } }),
    SubmittedTargetSearch: () => {
      const movement = Remote.dataOf(model.detail);
      if (wsId === undefined || movement === undefined) return { model };
      const targetResults = Remote.load(model.targetResults);
      const seq = Remote.seqOf(targetResults);
      const text = Str.trim(model.targetSearch);
      return {
        model: { ...model, targetResults },
        commands: [
          movement.direction === "in"
            ? cmdSearchDocuments(wsId, text, seq)
            : cmdSearchExpenses(wsId, text, seq),
        ],
      };
    },
    LoadedTargetResults: ({ seq, items }) => ({
      model: { ...model, targetResults: Remote.succeed(model.targetResults, seq, items) },
    }),
    FailedTargetResults: ({ seq, failure }) => ({
      model: { ...model, targetResults: Remote.fail(model.targetResults, seq, failure) },
    }),
    AddedStagedTarget: ({ targetKind, targetId, label, sublabel, suggestedAmount }) => {
      const movement = Remote.dataOf(model.detail);
      if (
        movement === undefined ||
        Arr.some(model.staged, (r) => r.targetKind === targetKind && r.targetId === targetId)
      ) {
        return { model };
      }
      const amount = suggestedStageAmount(movement, model.staged, suggestedAmount);
      return {
        model: {
          ...model,
          allocationError: null,
          staged: [...model.staged, { targetKind, targetId, label, sublabel, amount, note: "" }],
        },
      };
    },
    ChangedStagedAmount: ({ index, value }) => ({
      model: {
        ...model,
        allocationError: null,
        staged: Option.getOrElse(
          Arr.modify(model.staged, index, (r) => ({ ...r, amount: value })),
          () => model.staged,
        ),
      },
    }),
    ChangedStagedNote: ({ index, value }) => ({
      model: {
        ...model,
        staged: Option.getOrElse(
          Arr.modify(model.staged, index, (r) => ({ ...r, note: value })),
          () => model.staged,
        ),
      },
    }),
    RemovedStagedTarget: ({ index }) => ({
      model: { ...model, allocationError: null, staged: Arr.remove(model.staged, index) },
    }),
    ClickedAllocate: () => submitAllocation(model, ctx, wsId),
    AllocatedMovement: ({ movement }) => ({
      model: updatedDetailModel(model, movement),
      outMessage: Intent_.toast(
        translator(ctx.locale).t("bankMovements.detail.allocatedToast"),
        "info",
      ),
    }),
    FailedAllocate: ({ failure }) => ({
      model: {
        ...model,
        allocating: false,
        actionFailure: failure,
        // Keep allocateKey on retryable or PendingSync errors so retries stay idempotent.
        allocateKey:
          failure.retryable || failure.tag === "PendingSync"
            ? model.allocateKey
            : newIdempotencyKey("bm-alloc"),
      },
    }),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const detailActionHandlers = (model: Model, ctx: PageContext, wsId: WorkspaceId | undefined) =>
  ({
    LoadedDetail: ({ seq, movement }) => ({
      model: { ...model, detail: Remote.succeed(model.detail, seq, movement) },
    }),
    FailedDetail: ({ seq, failure }) => ({
      model: { ...model, detail: Remote.fail(model.detail, seq, failure) },
    }),
    ClickedRetryDetail: () => reloadCurrent(model, wsId, "networkFirst"),
    OpenedIgnoreDialog: ({ mode }) => ({
      model: { ...model, actionFailure: null, ignoreDialog: { mode, reason: "" } },
    }),
    ChangedIgnoreReason: ({ value }) => ({
      model:
        model.ignoreDialog === null
          ? model
          : { ...model, ignoreDialog: { ...model.ignoreDialog, reason: value } },
    }),
    ClosedIgnoreDialog: () => ({ model: { ...model, ignoreDialog: null } }),
    ConfirmedIgnore: () => {
      const movement = Remote.dataOf(model.detail);
      if (wsId === undefined || movement === undefined || model.ignoreDialog === null) {
        return { model };
      }
      return {
        model: { ...model, mutating: true, actionFailure: null },
        commands: [
          cmdIgnore(
            wsId,
            BankMovementId.make(movement.id),
            movement.revision,
            model.ignoreDialog.mode,
            model.ignoreDialog.reason,
          ),
        ],
      };
    },
    ClickedReopen: () => {
      const movement = Remote.dataOf(model.detail);
      if (wsId === undefined || movement === undefined) return { model };
      return {
        model: { ...model, mutating: true, actionFailure: null },
        commands: [cmdReopen(wsId, BankMovementId.make(movement.id), movement.revision)],
      };
    },
    UpdatedMovement: ({ movement, kind }) => ({
      model: updatedDetailModel(model, movement),
      outMessage: Intent_.toast(toastForUpdateKind(ctx, kind), "info"),
    }),
    FailedMovementAction: ({ failure }) => ({
      model: {
        ...model,
        mutating: false,
        ignoreDialog: null,
        removePayment: null,
        actionFailure: failure,
      },
    }),
    RequestedRemovePayment: ({ paymentId, targetKind, targetId }) => ({
      model: {
        ...model,
        actionFailure: null,
        removePayment: { paymentId, targetKind, targetId, reason: "" },
      },
    }),
    ChangedRemovePaymentReason: ({ value }) => ({
      model:
        model.removePayment === null
          ? model
          : { ...model, removePayment: { ...model.removePayment, reason: value } },
    }),
    CancelledRemovePayment: () => ({ model: { ...model, removePayment: null } }),
    ConfirmedRemovePayment: () => {
      const target = model.removePayment;
      if (wsId === undefined || target === null) return { model };
      return {
        model: { ...model, mutating: true, actionFailure: null },
        commands: [
          cmdRemoveLinkedPayment(
            wsId,
            target.paymentId,
            target.targetKind,
            target.targetId,
            target.reason,
          ),
        ],
      };
    },
    RemovedPayment: () => {
      const base = { ...model, mutating: false, removePayment: null };
      const reloaded = reloadCurrent(base, wsId, "networkFirst");
      return {
        ...reloaded,
        outMessage: Intent_.toast(bmCopy(ctx.locale, "paymentRemoved"), "info"),
      };
    },
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> => {
  const wsId = workspaceIdOf(ctx);
  return Message.match(message, {
    ...listHandlers(model, wsId),
    ...stagingHandlers(model, ctx, wsId),
    ...detailActionHandlers(model, ctx, wsId),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);
});

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, (model: Model, ctx: PageContext): string => {
  const tr = translator(ctx.locale);
  if (model.route._tag === "BankMovements") return tr.t("bankMovements.list.title");
  const detail = Remote.dataOf(model.detail);
  const label = detail?.counterpartyName ?? detail?.variableSymbol;
  return label !== null && label !== undefined
    ? `${tr.t("bankMovements.detail.title")} · ${label}`
    : tr.t("bankMovements.detail.title");
});

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(
  3,
  (model: Model, ctx: PageContext, send: Send<Message>): Markup =>
    viewBankMovementsPage(model, ctx, send),
);
