/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Bank Movements list & detail / split reconciliation views (Screens 02 & 03: `02-v3.html`, `03-v1.html`).
 * Icons, colours, and proximity lead; zero filler copy; explainers sit behind compact ⓘ InfoTips.
 */
import {
  BankMovementId,
  type BankMovementStatus,
  DocumentId,
  ExpenseId,
  type WorkspaceSlug,
} from "@kvitbit/domain/contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import { textOf, translator } from "../../app/i18n";
import type { PageContext } from "../../app/page";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import {
  ActionButton,
  Badge,
  type BadgeTone,
  Banner,
  Button,
  Card,
  CardTitle,
  Dialog,
  EmptyState,
  InfoTip,
  Input,
  LinkButton,
  Mono,
  Page,
  PageHeader,
  SearchInput,
  Select,
  Skeleton,
  SkeletonTable,
  Table,
  TextField,
} from "../../ui/kit";
import { SkeletonDocList, SkeletonFieldGrid, SkeletonPageHeader } from "../../ui/skeletons";
import { cn, ui } from "../../ui/styles";
import {
  type AllocationRec,
  type BankAccountOption,
  type BankMovementSummaryRec,
  type BankMovementViewRec,
  bmCopy,
  type CandidateRec,
  Message,
  type Model,
  movementRemainingNumber,
  parseAmountNumber,
  proportionPercents,
  type SearchTargetOption,
  type StagedAllocationRow,
  sumStagedAmount,
} from "./bank-movements-shared";
import { canWrite, dateText, enumLabel, formatDecimalFixed, moneyText } from "./shared";

const STATUS_FILTERS: ReadonlyArray<BankMovementStatus | null> = [
  null,
  "unmatched",
  "partially_matched",
  "matched",
  "ignored",
];

const statusTone = (status: BankMovementStatus): BadgeTone => {
  switch (status) {
    case "matched":
      return "paid";
    case "partially_matched":
      return "proforma";
    case "unmatched":
      return "overdue";
    case "ignored":
      return "neutral";
  }
};

const accountLabelOf = (
  accounts: ReadonlyArray<BankAccountOption>,
  bankAccountId: string,
): string | null =>
  Option.map(
    Arr.findFirst(accounts, (a) => a.id === bankAccountId),
    (a) => a.label,
  ).pipe(Option.getOrNull);

const signedAmount = (
  ctx: PageContext,
  direction: "in" | "out",
  amount: string,
  currency: string,
): string => {
  const formatted = moneyText(ctx.locale, amount, currency);
  return direction === "in" ? `+${formatted}` : `−${formatted}`;
};

const DirectionCircle = ({
  direction,
  title,
  large = false,
}: {
  readonly direction: "in" | "out";
  readonly title: string;
  readonly large?: boolean;
}): Markup => (
  <span
    class={cn(
      "inline-flex flex-none items-center justify-center rounded-full",
      large ? "size-7" : "size-6",
      direction === "in"
        ? "bg-paid-container text-on-paid-container"
        : "bg-surface-container-high text-on-surface-variant",
    )}
    role="img"
    title={title}
    aria-label={title}
  >
    <Icon name={direction === "in" ? "arrowDown" : "arrowUp"} size={large ? 16 : 14} />
  </span>
);

const targetHref = (ws: WorkspaceSlug, kind: "document" | "expense", id: string): string =>
  kind === "document"
    ? href({ _tag: "Document", ws, id: DocumentId.make(id), tab: "preview" })
    : href({ _tag: "Expense", ws, id: ExpenseId.make(id), mode: "view" });

// --- List View (Screen 02 / `02-v3.html`) --------------------------------------------------------

const viewListFilters = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup => {
  const query = model.route._tag === "BankMovements" ? model.route.query : {};
  const accounts = Remote.dataOf(model.accounts) ?? [];
  const activeStatus = query.status ?? null;
  const activeDir = query.direction ?? null;
  return (
    <search class="flex flex-wrap items-center gap-2" data-slot="bank-movements-filters">
      <fieldset
        class={cn(ui.row, "m-0 border-0 p-0")}
        aria-label={tr.t("bankMovements.list.filter.status")}
      >
        {Arr.map(STATUS_FILTERS, (status) => {
          const active = activeStatus === status;
          const label =
            status === null
              ? tr.t("bankMovements.list.filter.all")
              : enumLabel(tr, "bankMovementStatus", status);
          return (
            <ActionButton
              look="pill"
              aria-current={active ? "true" : undefined}
              data-testid={`bm-filter-status-${status ?? "all"}`}
              onClick={send(Message.SelectedStatusFilter({ status }))}
            >
              {label}
            </ActionButton>
          );
        })}
      </fieldset>
      <fieldset
        class={cn(ui.row, "m-0 border-0 p-0")}
        aria-label={tr.t("bankMovements.list.filter.direction")}
      >
        <ActionButton
          look="pill"
          aria-current={activeDir === null ? "true" : undefined}
          data-testid="bm-filter-dir-all"
          onClick={send(Message.SelectedDirectionFilter({ direction: null }))}
        >
          {bmCopy(ctx.locale, "allDirections")}
        </ActionButton>
        <ActionButton
          look="pill"
          aria-current={activeDir === "in" ? "true" : undefined}
          aria-label={enumLabel(tr, "bankMovementDirection", "in")}
          data-testid="bm-filter-dir-in"
          onClick={send(Message.SelectedDirectionFilter({ direction: "in" }))}
        >
          <span class="inline-flex items-center text-paid">
            <Icon name="arrowDown" size={14} />
          </span>
        </ActionButton>
        <ActionButton
          look="pill"
          aria-current={activeDir === "out" ? "true" : undefined}
          aria-label={enumLabel(tr, "bankMovementDirection", "out")}
          data-testid="bm-filter-dir-out"
          onClick={send(Message.SelectedDirectionFilter({ direction: "out" }))}
        >
          <Icon name="arrowUp" size={14} />
        </ActionButton>
      </fieldset>
      {accounts.length > 0 && (
        <Select
          id="bm-filter-account"
          label={tr.t("bankMovements.list.filter.account")}
          value={query.bankAccountId ?? ""}
          compact={true}
          options={[
            { value: "", label: bmCopy(ctx.locale, "allAccounts") },
            ...Arr.map(accounts, (a) => ({ value: a.id, label: a.label })),
          ]}
          onChange={(value) =>
            send(Message.SelectedAccountFilter({ bankAccountId: value === "" ? null : value }))
          }
        />
      )}
      <form
        class="min-w-44 flex-1"
        use={(el) => el.on("submit", send(Message.SubmittedSearch()), { preventDefault: true })}
      >
        <SearchInput
          name="bm-search"
          value={model.searchInput}
          placeholder={tr.t("bankMovements.list.search")}
          clearLabel={tr.t("common.action.clear")}
          onInput={(value) => send(Message.ChangedSearchInput({ value }))}
          onClear={send(Message.ClearedSearch())}
        />
      </form>
    </search>
  );
};

const viewMovementPartyCell = (
  m: BankMovementSummaryRec,
  tr: ReturnType<typeof translator>,
  ws: WorkspaceSlug,
): Markup => (
  <div class="flex items-center gap-2.5 min-w-0">
    <DirectionCircle
      direction={m.direction}
      title={enumLabel(tr, "bankMovementDirection", m.direction)}
    />
    <div class="flex min-w-0 flex-col gap-0.5">
      <a
        data-row-primary="true"
        class="truncate font-medium text-on-surface no-underline hover:underline"
        href={href({ _tag: "BankMovement", ws, id: BankMovementId.make(m.id) })}
      >
        {m.counterpartyName ?? m.counterpartyAccount ?? m.message ?? "—"}
      </a>
      <div class={ui.row}>
        {m.variableSymbol !== null && (
          <span class={cn(ui.small, ui.muted, ui.mono)}>
            {tr.t("bankMovements.list.column.vs")} {m.variableSymbol}
          </span>
        )}
        {m.primaryTargetLabel !== null && <Badge label={m.primaryTargetLabel} tone="outline" />}
      </div>
    </div>
  </div>
);

const viewMovementStatusCell = (
  m: BankMovementSummaryRec,
  tr: ReturnType<typeof translator>,
): Markup => {
  const statusLabel = enumLabel(tr, "bankMovementStatus", m.status);
  const reasonLabel =
    m.reviewReason === null ? null : enumLabel(tr, "bankMovementReviewReason", m.reviewReason);
  return (
    <div class={ui.row}>
      <Badge label={statusLabel} tone={statusTone(m.status)} />
      {m.reviewReason === "possible_duplicate" && (
        <span class="inline-flex items-center text-overdue" title={reasonLabel ?? undefined}>
          <Icon name="alert" size={14} />
        </span>
      )}
      {reasonLabel !== null && m.status !== "matched" && m.status !== "ignored" && (
        <InfoTip id={`kb-bm-reason-${m.id}`} label={statusLabel} text={reasonLabel} />
      )}
    </div>
  );
};

const viewMovementsTable = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  ws: WorkspaceSlug,
  items: ReadonlyArray<BankMovementSummaryRec>,
): Markup => {
  const accounts = Remote.dataOf(model.accounts) ?? [];
  return (
    <Table<BankMovementSummaryRec>
      caption={tr.t("bankMovements.list.title")}
      rows={items}
      rowKey={(m) => m.id}
      columns={[
        {
          header: tr.t("bankMovements.list.column.counterparty"),
          cell: (m) => viewMovementPartyCell(m, tr, ws),
        },
        {
          header: tr.t("bankMovements.list.column.date"),
          cell: (m) => {
            const acc = accountLabelOf(accounts, m.bankAccountId);
            return (
              <div class="flex flex-col gap-0.5">
                <span class={ui.num}>{dateText(ctx.locale, m.bookedOn)}</span>
                {acc !== null && <span class={cn(ui.small, ui.muted)}>{acc}</span>}
              </div>
            );
          },
        },
        {
          header: tr.t("bankMovements.list.column.amount"),
          align: "end",
          numeric: true,
          cell: (m) => (
            <div class="flex flex-col items-end gap-0.5">
              <span class={cn(ui.mono, "font-semibold", m.direction === "in" && "text-paid")}>
                {signedAmount(ctx, m.direction, m.amount.amount, m.amount.currency)}
              </span>
              {m.status === "partially_matched" && (
                <span class={cn(ui.small, "text-proforma", ui.num)}>
                  {bmCopy(ctx.locale, "leftAmount", {
                    amount: moneyText(
                      ctx.locale,
                      m.remainingAmount.amount,
                      m.remainingAmount.currency,
                    ),
                  })}
                </span>
              )}
            </div>
          ),
        },
        {
          header: tr.t("bankMovements.list.column.status"),
          cell: (m) => viewMovementStatusCell(m, tr),
        },
        {
          header: "",
          align: "end",
          cell: (m) => (
            <LinkButton
              label={movementActionLabel(ctx.locale, m.status)}
              href={href({ _tag: "BankMovement", ws, id: BankMovementId.make(m.id) })}
              variant={
                m.status === "unmatched" || m.status === "partially_matched" ? "primary" : "ghost"
              }
              small={true}
            />
          ),
        },
      ]}
    />
  );
};

const movementActionLabel = (
  locale: PageContext["locale"],
  status: BankMovementViewRec["status"],
): string => {
  if (status === "partially_matched") return bmCopy(locale, "allocateAction");
  if (status === "unmatched") return bmCopy(locale, "reviewAction");
  return bmCopy(locale, "openAction");
};

const viewListBody = (
  model: Model,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
  ws: Model["route"]["ws"],
  items: ReadonlyArray<BankMovementSummaryRec>,
  loading: boolean,
): Markup => {
  if (loading) {
    return (
      <SkeletonTable
        headers={[
          tr.t("bankMovements.list.column.counterparty"),
          tr.t("bankMovements.list.column.date"),
          { label: tr.t("bankMovements.list.column.amount"), align: "end" },
          tr.t("bankMovements.list.column.status"),
          { label: "", align: "end" },
        ]}
        rows={6}
      />
    );
  }
  if (items.length === 0) {
    return (
      <Card>
        <EmptyState
          title={tr.t("bankMovements.list.empty.title")}
          body={tr.t("bankMovements.list.empty.body")}
          action={
            <LinkButton
              label={tr.t("bankMovements.list.empty.cta")}
              href={href({ _tag: "Settings", ws, section: "bankAccounts" })}
              variant="primary"
            />
          }
        />
      </Card>
    );
  }
  return viewMovementsTable(model, ctx, tr, ws, items);
};

const viewListPage = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const tr = translator(ctx.locale);
  const ws = model.route.ws;
  const items = Remote.dataOf(model.list) ?? [];
  const loading = model.list._tag === "Idle" || model.list._tag === "Loading";
  return (
    <Page>
      <div class={ui.spread}>
        <div class={ui.row}>
          <h1>{tr.t("bankMovements.list.title")}</h1>
          <InfoTip
            id="kb-bm-list-tip"
            label={tr.t("bankMovements.list.title")}
            text={bmCopy(ctx.locale, "listTip")}
          />
        </div>
        <LinkButton
          label={bmCopy(ctx.locale, "feedsButton")}
          href={href({ _tag: "Settings", ws, section: "bankAccounts" })}
          variant="secondary"
          small={true}
          testId="bm-open-feeds"
        />
      </div>
      {viewListFilters(model, ctx, send, tr)}
      {model.list._tag === "Failed" && (
        <Banner
          tone="error"
          text={textOf(tr, model.list.failure.text)}
          action={
            <Button
              label={tr.t("common.action.retry")}
              small={true}
              onClick={send(Message.ClickedRetryList())}
            />
          }
        />
      )}
      {viewListBody(model, ctx, tr, ws, items, loading)}
    </Page>
  );
};

// --- Detail & Split Reconciliation View (Screen 03 / `03-v1.html`) -------------------------------

const viewProportionBar = (
  m: BankMovementViewRec,
  stagedTotal: number,
  ctx: PageContext,
): Markup => {
  const pct = proportionPercents(m, stagedTotal);
  const currency = m.amount.currency;
  const remainingAfterStaged = Math.max(0, movementRemainingNumber(m) - stagedTotal);
  const ignoredNum = parseAmountNumber(m.ignoredAmount.amount);
  return (
    <div class="flex flex-col gap-1.5">
      <div
        class="flex h-2 w-full overflow-hidden rounded-full bg-surface-container-high"
        role="img"
        aria-label={bmCopy(ctx.locale, "remainingLegend", {
          amount: moneyText(ctx.locale, formatDecimalFixed(remainingAfterStaged, 2), currency),
        })}
      >
        {pct.linked > 0 && <div class="bg-paid" style={{ width: `${pct.linked}%` }} />}
        {pct.staged > 0 && <div class="bg-primary" style={{ width: `${pct.staged}%` }} />}
        {pct.ignored > 0 && <div class="bg-outline" style={{ width: `${pct.ignored}%` }} />}
        {pct.remaining > 0 && <div class="bg-proforma/45" style={{ width: `${pct.remaining}%` }} />}
      </div>
      <div class={cn(ui.spread, ui.small)}>
        <div class={ui.row}>
          <span class={ui.num}>
            <span class="mr-1 inline-block size-2 rounded-full bg-paid" />
            {bmCopy(ctx.locale, "linkedLegend", {
              amount: moneyText(ctx.locale, m.allocatedAmount.amount, currency),
            })}
          </span>
          {stagedTotal > 0 && (
            <span class={ui.num}>
              <span class="mr-1 inline-block size-2 rounded-full bg-primary" />
              {bmCopy(ctx.locale, "stagedLegend", {
                amount: moneyText(ctx.locale, formatDecimalFixed(stagedTotal, 2), currency),
              })}
            </span>
          )}
          {ignoredNum > 0 && (
            <span class={cn(ui.num, ui.muted)}>
              <span class="mr-1 inline-block size-2 rounded-full bg-outline" />
              {bmCopy(ctx.locale, "ignoredLegend", {
                amount: moneyText(ctx.locale, m.ignoredAmount.amount, currency),
              })}
            </span>
          )}
        </div>
        <span class={cn(ui.num, "font-semibold text-proforma")}>
          {bmCopy(ctx.locale, "remainingLegend", {
            amount: moneyText(ctx.locale, formatDecimalFixed(remainingAfterStaged, 2), currency),
          })}
        </span>
      </div>
    </div>
  );
};

const viewMetadataGrid = (
  m: BankMovementViewRec,
  tr: ReturnType<typeof translator>,
  ctx: PageContext,
): Markup => {
  const ksSs =
    m.constantSymbol === null && m.specificSymbol === null
      ? "—"
      : `${m.constantSymbol ?? "—"} / ${m.specificSymbol ?? "—"}`;
  const cells: ReadonlyArray<readonly [string, Markup | string]> = [
    [
      tr.t("bankMovements.detail.counterpartyAccount"),
      <Mono value={m.counterpartyAccount ?? "—"} />,
    ],
    [bmCopy(ctx.locale, "ksSsLabel"), <Mono value={ksSs} />],
    [tr.t("bankMovements.detail.provider"), enumLabel(tr, "bankProvider", m.bankProvider)],
    [tr.t("bankMovements.detail.providerRef"), <Mono value={m.providerRef ?? "—"} />],
    ...(m.message !== null ? [[tr.t("bankMovements.detail.message"), m.message] as const] : []),
    ...(m.reviewReason !== null
      ? [
          [
            tr.t("bankMovements.detail.reviewReason"),
            enumLabel(tr, "bankMovementReviewReason", m.reviewReason),
          ] as const,
        ]
      : []),
    ...(m.ignoreReason !== null
      ? [[tr.t("bankMovements.detail.ignoreReason"), m.ignoreReason] as const]
      : []),
  ];
  return (
    <div class="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3 border-t border-outline-variant pt-3">
      {Arr.map(cells, ([label, value]) => (
        <div class="flex flex-col gap-0.5">
          <span class={cn(ui.small, ui.muted)}>{label}</span>
          <span class="text-xs break-words">{value}</span>
        </div>
      ))}
    </div>
  );
};

const viewDuplicateBanner = (
  m: BankMovementViewRec,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  ws: WorkspaceSlug,
): Markup | null => {
  const dup = m.possibleDuplicate;
  if (dup === null) return null;
  const dupHref = targetHref(ws, dup.targetKind, dup.targetId);
  return (
    <div
      class="flex flex-col gap-3 rounded-card border border-overdue/50 bg-overdue-container/25 p-4"
      data-testid="bm-duplicate-banner"
    >
      <div class={ui.spread}>
        <div class={ui.row}>
          <Badge
            label={enumLabel(tr, "bankMovementReviewReason", "possible_duplicate")}
            tone="overdue"
          />
          <a class={cn(ui.mono, "font-semibold underline")} href={dupHref}>
            {dup.targetLabel ?? dup.targetId}
          </a>
        </div>
        <InfoTip
          id="kb-bm-dup-tip"
          label={enumLabel(tr, "bankMovementReviewReason", "possible_duplicate")}
          text={bmCopy(ctx.locale, "duplicateTip")}
        />
      </div>
      <div class="grid grid-cols-1 gap-2 @lg:grid-cols-2">
        <div class="flex items-center justify-between gap-2 rounded-control border border-outline-variant bg-surface-container-lowest px-3 py-2">
          <div class="flex flex-col gap-0.5">
            <span class={cn(ui.small, ui.muted)}>{bmCopy(ctx.locale, "bankMovementBox")}</span>
            <span class={cn(ui.num, "text-xs")}>{dateText(ctx.locale, m.bookedOn)}</span>
          </div>
          <span class={cn(ui.mono, "font-semibold", m.direction === "in" && "text-paid")}>
            {signedAmount(ctx, m.direction, m.amount.amount, m.amount.currency)}
          </span>
        </div>
        <div class="flex items-center justify-between gap-2 rounded-control border border-outline-variant bg-surface-container-lowest px-3 py-2">
          <div class="flex flex-col gap-0.5">
            <span class={cn(ui.small, ui.muted)}>{bmCopy(ctx.locale, "existingPaymentBox")}</span>
            <span class={cn(ui.num, "text-xs")}>
              {dateText(ctx.locale, dup.paidOn)} · {dup.method}
            </span>
          </div>
          <span class={cn(ui.mono, "font-semibold")}>
            {moneyText(ctx.locale, dup.amount.amount, dup.amount.currency)}
          </span>
        </div>
      </div>
      {writable &&
        m.status === "unmatched" &&
        parseAmountNumber(m.allocatedAmount.amount) === 0 && (
          <div class="flex justify-end gap-2">
            <Button
              label={bmCopy(ctx.locale, "ignoreDuplicate")}
              variant="primary"
              small={true}
              testId="bm-ignore-duplicate"
              onClick={send(Message.OpenedIgnoreDialog({ mode: "ignore" }))}
            />
          </div>
        )}
    </div>
  );
};

const viewLinkedAllocationRow = (
  a: AllocationRec,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
  writable: boolean,
  ws: WorkspaceSlug,
): Markup => (
  <div
    key={a.paymentId}
    class="flex flex-wrap items-center justify-between gap-2 rounded-control border border-outline-variant bg-surface-container-lowest px-3 py-2"
    data-testid={`bm-allocation-${a.paymentId}`}
  >
    <div class={ui.row}>
      <span class="inline-flex text-paid">
        <Icon name="check" size={16} />
      </span>
      <div class="flex flex-col gap-0.5">
        <div class={ui.row}>
          <a
            class={cn(ui.mono, "font-semibold no-underline hover:underline")}
            href={targetHref(ws, a.targetKind, a.targetId)}
          >
            {a.targetLabel ?? a.targetId}
          </a>
          <Badge
            label={
              a.documentKind !== null
                ? enumLabel(tr, "documentKind", a.documentKind)
                : enumLabel(tr, "entity", "Expense")
            }
            tone="outline"
          />
        </div>
        <span class={cn(ui.small, ui.muted)}>
          {a.counterpartyName ?? "—"} · {dateText(ctx.locale, a.paidOn)}
        </span>
      </div>
    </div>
    <div class={ui.row}>
      <span class={cn(ui.mono, "font-semibold")}>
        {moneyText(ctx.locale, a.amount.amount, a.amount.currency)}
      </span>
      {writable && (
        <Button
          label=""
          ariaLabel={tr.t("common.action.remove")}
          icon={<Icon name="trash" size={14} />}
          variant="ghost"
          small={true}
          testId={`bm-remove-payment-${a.paymentId}`}
          onClick={send(
            Message.RequestedRemovePayment({
              paymentId: a.paymentId,
              targetKind: a.targetKind,
              targetId: a.targetId,
            }),
          )}
        />
      )}
    </div>
  </div>
);

const viewStagedRow = (
  row: StagedAllocationRow,
  index: number,
  currency: string,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup => (
  <div
    key={`${row.targetKind}:${row.targetId}`}
    class="flex flex-wrap items-center justify-between gap-2 rounded-control border border-primary/50 bg-primary-container/20 px-3 py-2"
    data-testid={`bm-staged-${row.targetId}`}
  >
    <div class="flex min-w-0 flex-1 flex-col gap-1">
      <div class={ui.row}>
        <strong class={ui.mono}>{row.label}</strong>
        {row.sublabel !== null && <span class={cn(ui.small, ui.muted)}>{row.sublabel}</span>}
      </div>
      <Input
        id={`bm-staged-note-${index}`}
        value={row.note}
        placeholder={tr.t("bankMovements.detail.allocationNote")}
        aria-label={tr.t("bankMovements.detail.allocationNote")}
        class="max-w-xs"
        onInput={({ value }) => send(Message.ChangedStagedNote({ index, value }))}
      />
    </div>
    <div class={ui.row}>
      <Input
        id={`bm-staged-amount-${index}`}
        value={row.amount}
        tone="monoNum"
        inputmode="decimal"
        aria-label={tr.t("bankMovements.detail.allocationAmount")}
        data-testid={`bm-staged-amount-${row.targetId}`}
        class="w-28"
        onInput={({ value }) => send(Message.ChangedStagedAmount({ index, value }))}
      />
      <span class={cn(ui.small, ui.muted)}>{currency}</span>
      <Button
        label=""
        ariaLabel={tr.t("bankMovements.detail.removeSplit")}
        icon={<Icon name="close" size={14} />}
        variant="ghost"
        small={true}
        testId={`bm-staged-remove-${row.targetId}`}
        onClick={send(Message.RemovedStagedTarget({ index }))}
      />
    </div>
  </div>
);

const viewCandidateRow = (c: CandidateRec, ctx: PageContext, send: Send<Message>): Markup => (
  <div
    key={`${c.targetKind}:${c.targetId}`}
    class="flex flex-wrap items-center justify-between gap-2 rounded-control border border-dashed border-outline-variant px-3 py-2"
    data-testid={`bm-candidate-${c.targetId}`}
  >
    <div class="flex flex-col gap-0.5">
      <div class={ui.row}>
        <strong class={ui.mono}>{c.label ?? c.targetId}</strong>
        <Badge label={bmCopy(ctx.locale, "suggestedBadge")} tone="neutral" />
      </div>
      <span class={cn(ui.small, ui.muted, ui.num)}>
        {c.counterpartyName ?? "—"} ·{" "}
        {bmCopy(ctx.locale, "duePrefix", {
          amount: moneyText(ctx.locale, c.outstanding.amount, c.outstanding.currency),
        })}
      </span>
    </div>
    <Button
      label={bmCopy(ctx.locale, "addTarget")}
      icon={<Icon name="plus" size={14} />}
      small={true}
      testId={`bm-add-candidate-${c.targetId}`}
      onClick={send(
        Message.AddedStagedTarget({
          targetKind: c.targetKind,
          targetId: c.targetId,
          label: c.label ?? c.targetId,
          sublabel: c.counterpartyName,
          suggestedAmount: c.outstanding.amount,
        }),
      )}
    />
  </div>
);

const viewSearchTargetRow = (
  item: SearchTargetOption,
  ctx: PageContext,
  send: Send<Message>,
): Markup => (
  <div
    key={`${item.targetKind}:${item.targetId}`}
    class="flex flex-wrap items-center justify-between gap-2 rounded-control border border-dashed border-outline-variant px-3 py-2"
    data-testid={`bm-search-target-${item.targetId}`}
  >
    <div class="flex flex-col gap-0.5">
      <strong class={ui.mono}>{item.label}</strong>
      <span class={cn(ui.small, ui.muted, ui.num)}>
        {item.sublabel ?? "—"} · {moneyText(ctx.locale, item.suggestedAmount, item.currency)}
      </span>
    </div>
    <Button
      label={bmCopy(ctx.locale, "addTarget")}
      icon={<Icon name="plus" size={14} />}
      small={true}
      testId={`bm-add-search-target-${item.targetId}`}
      onClick={send(
        Message.AddedStagedTarget({
          targetKind: item.targetKind,
          targetId: item.targetId,
          label: item.label,
          sublabel: item.sublabel,
          suggestedAmount: item.suggestedAmount,
        }),
      )}
    />
  </div>
);

const viewAllocationBuilder = (
  model: Model,
  m: BankMovementViewRec,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup => {
  const stagedIds = new Set(Arr.map(model.staged, (r) => `${r.targetKind}:${r.targetId}`));
  const openCandidates = Arr.filter(
    m.candidates,
    (c) => !stagedIds.has(`${c.targetKind}:${c.targetId}`),
  );
  const searchResults = Arr.filter(
    Remote.dataOf(model.targetResults) ?? [],
    (item) => !stagedIds.has(`${item.targetKind}:${item.targetId}`),
  );
  return (
    <div class="flex flex-col gap-2.5 border-t border-outline-variant pt-3">
      {model.staged.length > 0 && (
        <div class={ui.stack}>
          {Arr.map(model.staged, (row, index) =>
            viewStagedRow(row, index, m.amount.currency, send, tr),
          )}
        </div>
      )}
      {model.allocationError !== null && <Banner tone="error" text={model.allocationError} />}
      <search>
        <form
          class="flex items-center gap-2"
          use={(el) =>
            el.on("submit", send(Message.SubmittedTargetSearch()), { preventDefault: true })
          }
        >
          <SearchInput
            name="bm-target-search"
            value={model.targetSearch}
            placeholder={bmCopy(
              ctx.locale,
              m.direction === "in" ? "searchTargetIn" : "searchTargetOut",
            )}
            clearLabel={tr.t("common.action.clear")}
            onInput={(value) => send(Message.ChangedTargetSearch({ value }))}
          />
          <Button
            label={tr.t("common.action.search")}
            type="submit"
            small={true}
            busy={Remote.isPending(model.targetResults)}
            testId="bm-search-targets-submit"
          />
        </form>
      </search>
      {searchResults.length > 0 && (
        <div class={ui.stack}>
          {Arr.map(searchResults, (item) => viewSearchTargetRow(item, ctx, send))}
        </div>
      )}
      {openCandidates.length > 0 && (
        <div class={ui.stack}>{Arr.map(openCandidates, (c) => viewCandidateRow(c, ctx, send))}</div>
      )}
    </div>
  );
};

const viewDetailActionsFooter = (
  model: Model,
  m: BankMovementViewRec,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup => {
  const remaining = movementRemainingNumber(m);
  const allocated = parseAmountNumber(m.allocatedAmount.amount);
  const ignored = parseAmountNumber(m.ignoredAmount.amount);
  const canIgnoreAll = m.status === "unmatched" && allocated === 0;
  const canIgnoreRem = m.status === "partially_matched" && remaining > 0;
  const canReopen = m.status === "ignored" || ignored > 0;
  return (
    <div class="flex flex-wrap items-center justify-between gap-2 border-t border-outline-variant pt-3">
      <div class={ui.row}>
        {canIgnoreAll && (
          <Button
            label={tr.t("bankMovements.detail.ignore")}
            icon={<Icon name="ban" size={14} />}
            small={true}
            busy={model.mutating}
            testId="bm-action-ignore"
            onClick={send(Message.OpenedIgnoreDialog({ mode: "ignore" }))}
          />
        )}
        {canIgnoreRem && (
          <div class={ui.row}>
            <Button
              label={tr.t("bankMovements.detail.ignoreRemainder")}
              icon={<Icon name="ban" size={14} />}
              small={true}
              busy={model.mutating}
              testId="bm-action-ignore-remainder"
              onClick={send(Message.OpenedIgnoreDialog({ mode: "ignoreRemainder" }))}
            />
            <InfoTip
              id="kb-bm-ignore-rem-tip"
              label={tr.t("bankMovements.detail.ignoreRemainder")}
              text={bmCopy(ctx.locale, "ignoreRemainderTip")}
            />
          </div>
        )}
        {canReopen && (
          <Button
            label={tr.t("bankMovements.detail.reopen")}
            icon={<Icon name="refresh" size={14} />}
            small={true}
            busy={model.mutating}
            testId="bm-action-reopen"
            onClick={send(Message.ClickedReopen())}
          />
        )}
      </div>
      {model.staged.length > 0 && remaining > 0 && (
        <Button
          label={tr.t("bankMovements.detail.allocateSubmit")}
          variant="primary"
          busy={model.allocating}
          testId="bm-submit-allocate"
          onClick={send(Message.ClickedAllocate())}
        />
      )}
    </div>
  );
};

const viewIgnoreDialog = (
  model: Model,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup | null => {
  const dialog = model.ignoreDialog;
  if (dialog === null) return null;
  const label =
    dialog.mode === "ignore"
      ? tr.t("bankMovements.detail.ignore")
      : tr.t("bankMovements.detail.ignoreRemainder");
  return (
    <Dialog
      id="kb-bm-ignore-dialog"
      title={label}
      body={[
        <TextField
          id="kb-bm-ignore-reason"
          label={tr.t("bankMovements.detail.ignoreReason")}
          placeholder={tr.t("bankMovements.detail.ignoreReasonPlaceholder")}
          value={dialog.reason}
          onInput={(value) => send(Message.ChangedIgnoreReason({ value }))}
        />,
      ]}
      actions={[
        <Button
          label={tr.t("common.action.cancel")}
          onClick={send(Message.ClosedIgnoreDialog())}
        />,
        <Button
          label={label}
          variant="primary"
          busy={model.mutating}
          testId="bm-confirm-ignore"
          onClick={send(Message.ConfirmedIgnore())}
        />,
      ]}
      onClose={send(Message.ClosedIgnoreDialog())}
    />
  );
};

const viewRemovePaymentDialog = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup | null => {
  const dialog = model.removePayment;
  if (dialog === null) return null;
  return (
    <Dialog
      id="kb-bm-remove-payment-dialog"
      title={bmCopy(ctx.locale, "removePaymentTitle")}
      alert={true}
      body={[
        <TextField
          id="kb-bm-remove-payment-reason"
          label={bmCopy(ctx.locale, "removePaymentReason")}
          value={dialog.reason}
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
          variant="danger"
          busy={model.mutating}
          testId="bm-confirm-remove-payment"
          onClick={send(Message.ConfirmedRemovePayment())}
        />,
      ]}
      onClose={send(Message.CancelledRemovePayment())}
    />
  );
};

const viewDetailDialogs = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): ReadonlyArray<Markup> => {
  const ignore = viewIgnoreDialog(model, send, tr);
  const remove = viewRemovePaymentDialog(model, ctx, send, tr);
  return [...(ignore !== null ? [ignore] : []), ...(remove !== null ? [remove] : [])];
};

const viewDetailHeaderCard = (
  model: Model,
  m: BankMovementViewRec,
  ctx: PageContext,
  tr: ReturnType<typeof translator>,
): Markup => {
  const accounts = Remote.dataOf(model.accounts) ?? [];
  const accountName = accountLabelOf(accounts, m.bankAccountId);
  const stagedTotal = sumStagedAmount(model.staged);
  const subtitleParts = Arr.filter(
    [
      dateText(ctx.locale, m.bookedOn),
      accountName,
      m.variableSymbol !== null
        ? `${tr.t("bankMovements.list.column.vs")} ${m.variableSymbol}`
        : null,
    ],
    (v): v is string => v !== null,
  );
  return (
    <Card>
      <div class={ui.spread}>
        <div class={ui.row}>
          <DirectionCircle
            direction={m.direction}
            title={enumLabel(tr, "bankMovementDirection", m.direction)}
            large={true}
          />
          <div class="flex flex-col gap-0.5">
            <div class={ui.row}>
              <h1>
                {m.counterpartyName ?? m.counterpartyAccount ?? tr.t("bankMovements.detail.title")}
              </h1>
              <Badge
                label={enumLabel(tr, "bankMovementStatus", m.status)}
                tone={statusTone(m.status)}
              />
            </div>
            <span class={cn(ui.small, ui.muted, ui.mono)}>{Arr.join(subtitleParts, " · ")}</span>
          </div>
        </div>
        <span class={cn(ui.mono, "text-lg font-semibold", m.direction === "in" && "text-paid")}>
          {signedAmount(ctx, m.direction, m.amount.amount, m.amount.currency)}
        </span>
      </div>
      {viewProportionBar(m, stagedTotal, ctx)}
      {viewMetadataGrid(m, tr, ctx)}
    </Card>
  );
};

const viewActionFailureBanner = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup | null => {
  if (model.actionFailure === null) return null;
  const retryableSync = model.actionFailure.tag === "PendingSync" && model.staged.length > 0;
  return (
    <Banner
      tone={model.actionFailure.tag === "PendingSync" ? "warning" : "error"}
      text={textOf(tr, model.actionFailure.text)}
      action={
        retryableSync ? (
          <Button
            label={bmCopy(ctx.locale, "pendingSyncRetry")}
            small={true}
            testId="bm-retry-allocate"
            onClick={send(Message.ClickedAllocate())}
          />
        ) : undefined
      }
    />
  );
};

const viewAllocationsCard = (
  model: Model,
  m: BankMovementViewRec,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup => {
  const ws = model.route.ws;
  const writable = canWrite(ctx);
  const remaining = movementRemainingNumber(m);
  return (
    <Card>
      <div class={ui.spread}>
        <div class={ui.row}>
          <h2>{tr.t("bankMovements.detail.allocations")}</h2>
          <InfoTip
            id="kb-bm-allocations-tip"
            label={tr.t("bankMovements.detail.allocations")}
            text={bmCopy(ctx.locale, "allocationsTip")}
          />
        </div>
      </div>
      {m.allocations.length === 0 ? (
        <p class={cn(ui.small, ui.muted)}>{tr.t("bankMovements.detail.allocationsEmpty")}</p>
      ) : (
        <div class={ui.stack}>
          {Arr.map(m.allocations, (a) => viewLinkedAllocationRow(a, ctx, send, tr, writable, ws))}
        </div>
      )}
      {writable && remaining > 0 && viewAllocationBuilder(model, m, ctx, send, tr)}
      {writable && viewDetailActionsFooter(model, m, ctx, send, tr)}
    </Card>
  );
};

const viewDetailContent = (
  model: Model,
  m: BankMovementViewRec,
  ctx: PageContext,
  send: Send<Message>,
  tr: ReturnType<typeof translator>,
): Markup => (
  <div class={ui.stack}>
    {viewDetailHeaderCard(model, m, ctx, tr)}
    {viewActionFailureBanner(model, ctx, send, tr)}
    {viewDuplicateBanner(m, ctx, send, tr, canWrite(ctx), model.route.ws)}
    {viewAllocationsCard(model, m, ctx, send, tr)}
    {viewDetailDialogs(model, ctx, send, tr)}
  </div>
);

const viewDetailPage = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const tr = translator(ctx.locale);
  const ws = model.route.ws;
  const loaded = Remote.dataOf(model.detail);
  const backLink = (
    <LinkButton
      label={bmCopy(ctx.locale, "backToList")}
      href={href({ _tag: "BankMovements", ws, query: {} })}
      variant="ghost"
      small={true}
    />
  );

  if (model.detail._tag === "Failed") {
    return (
      <Page>
        <PageHeader title={tr.t("bankMovements.detail.title")} eyebrow={backLink} />
        <Banner
          tone="error"
          text={textOf(tr, model.detail.failure.text)}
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

  if (loaded === undefined) {
    return (
      <Page>
        <SkeletonPageHeader eyebrow={backLink} title={tr.t("bankMovements.detail.title")} />
        <Card>
          <Skeleton width="100%" height="0.5rem" radius="control" />
          <SkeletonFieldGrid fields={4} gridClass={ui.formGridAuto} />
        </Card>
        <Card>
          <CardTitle title={tr.t("bankMovements.detail.allocations")} />
          <SkeletonDocList rows={3} />
        </Card>
      </Page>
    );
  }

  return (
    <Page>
      <div class={ui.row}>{backLink}</div>
      {viewDetailContent(model, loaded, ctx, send, tr)}
    </Page>
  );
};

export const viewBankMovementsPage: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(
  3,
  (model: Model, ctx: PageContext, send: Send<Message>): Markup =>
    model.route._tag === "BankMovements"
      ? viewListPage(model, ctx, send)
      : viewDetailPage(model, ctx, send),
);
