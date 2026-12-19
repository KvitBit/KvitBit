/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
import {
  ContactId,
  CurrencyCode,
  DocumentId,
  DocumentView,
  IsoDate,
  Money,
  type ReportView,
  type WorkspaceId,
} from "@kvitbit/domain";
import type { Action } from "@kvitbit/effect-ui-jsx/runtime";
import { Api, I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Failure } from "../../app/api";
import { type PageCommand, apiCommand as storeCommand } from "../../app/commands";
import { textOf, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import type { PageContext } from "../../app/page";
import type { Markup } from "../../ui/html";
import { Icon } from "../../ui/icons";
import { ActionButton, Button, Dialog } from "../../ui/kit";
import { UiMenu, UiMenuContent, UiMenuItem, UiMenuTrigger } from "../../ui/sdk";
import { cn, ui } from "../../ui/styles";
import { normalizeReport } from "../records/shared";
import {
  apiCommand,
  canRole,
  copyTextCommand,
  fmtDate,
  fmtMoney,
  getStrict,
  idempotencyHeaders,
  parseDecimalText,
  requestStrict,
  sharedCopy,
  todayPrague,
} from "./shared";

export const QuickActionSelection = Schema.Struct({
  kind: Schema.Literals(["payment", "share"]),
  id: DocumentId,
  number: Schema.String,
});
export type QuickActionSelection = typeof QuickActionSelection.Type;

export const QuickActionLoaded = Schema.Struct({
  kind: Schema.Literals(["payment", "share"]),
  id: DocumentId,
  document: DocumentView,
  outstanding: Schema.NullOr(Money),
  requestKey: Schema.String,
  paidOn: IsoDate,
});
export type QuickActionLoaded = typeof QuickActionLoaded.Type;

export const QuickActionModel = Schema.Struct({
  selection: Schema.NullOr(QuickActionSelection),
  action: Schema.NullOr(QuickActionLoaded),
  busy: Schema.Boolean,
});
export type QuickActionModel = typeof QuickActionModel.Type;

export const QuickActionMessage = UiSchema.TaggedEnum({
  Selected: QuickActionSelection.fields,
  Loaded: { data: QuickActionLoaded },
  Failed: { failure: Failure },
  Confirmed: {},
  CreatedShare: { url: Schema.String },
  CopiedShare: { ok: Schema.Boolean },
  PaymentSaved: {},
  Closed: {},
});
export type QuickActionMessage = typeof QuickActionMessage.Type;

export const emptyQuickActionModel: QuickActionModel = {
  selection: null,
  action: null,
  busy: false,
};

const decodeDocumentContactId = Schema.decodeUnknownOption(
  Schema.Struct({ contactId: Schema.NullOr(ContactId) }),
);

const documentContactId = (contact: DocumentView["contact"]): ContactId | undefined =>
  decodeDocumentContactId(contact).pipe(
    Option.flatMap(({ contactId }) => Option.fromNullishOr(contactId)),
    Option.getOrUndefined,
  );

const outstandingForDocument = (raw: ReportView, documentId: DocumentId): Money | null => {
  const report = normalizeReport(raw, "receivables");
  if (report.report !== "receivables") return null;
  const row = Arr.findFirst(
    Arr.flatMap(report.buckets, (bucket) => bucket.documents),
    (candidate) => candidate.id === documentId,
  );
  if (Option.isNone(row)) return null;
  const amount = parseDecimalText(row.value.outstanding.amount);
  const currency = Schema.decodeOption(CurrencyCode)(row.value.outstanding.currency);
  return amount !== undefined && Option.isSome(currency)
    ? { amount, currency: currency.value }
    : null;
};

const loadQuickAction = (workspaceId: WorkspaceId, selection: QuickActionSelection) =>
  storeCommand(
    QuickActionMessage,
    "LoadQuickDocumentAction",
    Effect.gen(function* () {
      const requestKey = yield* Api.uuidV7;
      const paidOn = todayPrague();
      const { value: document } = yield* getStrict({
        collection: "documents",
        workspaceId,
        id: selection.id,
        policy: "serverOnly",
      });
      if (selection.kind === "share") {
        return {
          kind: "share" as const,
          id: document.id,
          document,
          outstanding: null,
          requestKey,
          paidOn,
        };
      }
      const contactId = documentContactId(document.contact);
      const raw = yield* requestStrict((client) =>
        client.reports.run({
          params: { workspaceId, report: "receivables" },
          query:
            contactId === undefined
              ? { from: paidOn, to: paidOn }
              : { from: paidOn, to: paidOn, contactId },
        }),
      );
      return {
        kind: "payment" as const,
        id: document.id,
        document,
        outstanding: outstandingForDocument(raw, document.id),
        requestKey,
        paidOn,
      };
    }).pipe(
      Effect.map((data) => QuickActionMessage.Loaded({ data })),
      Effect.catch((failure) => Effect.succeed(QuickActionMessage.Failed({ failure }))),
    ),
  );

interface QuickActionUpdate {
  readonly model: QuickActionModel;
  readonly commands?: ReadonlyArray<PageCommand<QuickActionMessage>>;
  readonly outMessage?: ReturnType<typeof Intent_.toast>;
  readonly paymentSaved?: boolean;
}

const updateQuickActionImpl = (
  model: QuickActionModel,
  message: QuickActionMessage,
  ctx: PageContext,
): QuickActionUpdate =>
  QuickActionMessage.match(message, {
    Selected: (selection) => onQuickActionSelected(model, selection, ctx),
    Loaded: ({ data }) => onQuickActionLoaded(model, data, ctx),
    Failed: ({ failure }) => onQuickActionFailed(model, failure, ctx),
    Confirmed: () => onQuickActionConfirmed(model, ctx),
    CreatedShare: ({ url }) => onQuickShareCreated(model, url),
    CopiedShare: ({ ok }) => onQuickShareCopied(model, ok, ctx),
    PaymentSaved: () => onQuickPaymentSaved(ctx),
    Closed: () => onQuickActionClosed(model),
  });

export const updateQuickAction: {
  (message: QuickActionMessage, ctx: PageContext): (model: QuickActionModel) => QuickActionUpdate;
  (model: QuickActionModel, message: QuickActionMessage, ctx: PageContext): QuickActionUpdate;
} = Fn.dual(3, updateQuickActionImpl);

const onQuickActionSelected = (
  model: QuickActionModel,
  selection: QuickActionSelection,
  ctx: PageContext,
): QuickActionUpdate => {
  const ws = ctx.workspace;
  if (ws === null || ws.closed || model.busy || model.selection !== null) return { model };
  const action = selection.kind === "payment" ? "payment.write" : "document.read";
  if (!canRole(ws.role, action)) return { model };
  return {
    model: { ...model, selection, action: null },
    commands: [loadQuickAction(ws.id, selection)],
  };
};

const onQuickActionLoaded = (
  model: QuickActionModel,
  data: QuickActionLoaded,
  ctx: PageContext,
): QuickActionUpdate => {
  if (
    model.selection === null ||
    model.selection.id !== data.id ||
    model.selection.kind !== data.kind
  ) {
    return { model };
  }
  if (data.document.kind !== "invoice" || data.document.status !== "issued") {
    return {
      model: { ...model, selection: null },
      outMessage: Intent_.toast(ineligibleInvoiceToast(ctx.locale), "error"),
    };
  }
  if (data.kind === "share" && data.document.share !== null) {
    return {
      model: { ...model, selection: null, action: null, busy: true },
      commands: [
        copyTextCommand(data.document.share.url, (ok) => QuickActionMessage.CopiedShare({ ok })),
      ],
    };
  }
  if (data.kind === "share" && !canRole(ctx.workspace?.role, "share.write")) {
    return {
      model: emptyQuickActionModel,
      outMessage: Intent_.toast(translator(ctx.locale).t("documents.share.none"), "info"),
    };
  }
  if (data.kind === "payment" && data.outstanding === null) {
    return {
      model: { ...model, selection: null },
      outMessage: Intent_.toast(noOutstandingToast(ctx.locale), "error"),
    };
  }
  return { model: { selection: null, action: data, busy: false } };
};

const onQuickActionFailed = (
  model: QuickActionModel,
  failure: Failure,
  ctx: PageContext,
): QuickActionUpdate => ({
  model: { ...model, selection: null, busy: false },
  outMessage: Intent_.toast(textOf(translator(ctx.locale), failure.text), "error"),
});

const onQuickActionConfirmed = (model: QuickActionModel, ctx: PageContext): QuickActionUpdate => {
  const ws = ctx.workspace;
  const action = model.action;
  if (ws === null || ws.closed || action === null || model.busy) return { model };
  if (!canRole(ws.role, action.kind === "payment" ? "payment.write" : "share.write"))
    return { model };
  if (action.kind === "share") return createQuickShare(model, ws.id, action.document.id);
  if (action.outstanding === null) return { model: { ...model, action: null } };
  return recordQuickPayment(model, ws.id, action, action.outstanding);
};

const createQuickShare = (
  model: QuickActionModel,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
): QuickActionUpdate => ({
  model: { ...model, busy: true },
  commands: [
    apiCommand(
      QuickActionMessage,
      "CreateQuickShareLink",
      (client) => client.shareLinks.create({ params: { workspaceId, documentId } }),
      ({ url }) => QuickActionMessage.CreatedShare({ url }),
      (failure) => QuickActionMessage.Failed({ failure }),
    ),
  ],
});

const recordQuickPayment = (
  model: QuickActionModel,
  workspaceId: WorkspaceId,
  action: QuickActionLoaded,
  outstanding: Money,
): QuickActionUpdate => ({
  model: { ...model, busy: true },
  commands: [
    apiCommand(
      QuickActionMessage,
      "RecordQuickPayment",
      (client) =>
        client.payments.record({
          params: { workspaceId },
          headers: idempotencyHeaders(action.requestKey),
          payload: {
            target: { document: action.document.id },
            amount: outstanding,
            paidOn: action.paidOn,
            method: action.document.paymentMethod,
          },
        }),
      () => QuickActionMessage.PaymentSaved(),
      (failure) => QuickActionMessage.Failed({ failure }),
    ),
  ],
});

const onQuickShareCreated = (model: QuickActionModel, url: string): QuickActionUpdate => ({
  model: { ...model, selection: null, action: null, busy: true },
  commands: [copyTextCommand(url, (ok) => QuickActionMessage.CopiedShare({ ok }))],
});

const onQuickShareCopied = (
  model: QuickActionModel,
  ok: boolean,
  ctx: PageContext,
): QuickActionUpdate => ({
  model: { ...model, selection: null, action: null, busy: false },
  outMessage: Intent_.toast(
    ok ? sharedCopy(ctx.locale, "copied") : sharedCopy(ctx.locale, "copyFailed"),
    ok ? "info" : "error",
  ),
});

const onQuickPaymentSaved = (ctx: PageContext): QuickActionUpdate => ({
  model: emptyQuickActionModel,
  outMessage: Intent_.toast(paymentSavedToast(ctx.locale)),
  paymentSaved: true,
});

const onQuickActionClosed = (model: QuickActionModel): QuickActionUpdate =>
  model.busy ? { model } : { model: emptyQuickActionModel };

export const renderQuickActionMenu = (o: {
  readonly number: string;
  readonly id: DocumentId;
  readonly paymentLabel: string;
  readonly shareLabel: string;
  readonly send: (message: QuickActionMessage) => Action;
  readonly canPayment: boolean;
  readonly canShare: boolean;
  readonly busy: boolean;
}): Markup => (
  <UiMenu
    class="relative inline-block"
    onAction={({ value }: { readonly value: string }) =>
      value === "share"
        ? o.send(QuickActionMessage.Selected({ kind: "share", id: o.id, number: o.number }))
        : value === "payment"
          ? o.send(QuickActionMessage.Selected({ kind: "payment", id: o.id, number: o.number }))
          : undefined
    }
  >
    <UiMenuTrigger>
      <ActionButton
        look="iconGhost"
        class="min-h-11 w-11"
        aria-haspopup="menu"
        aria-label={
          o.canPayment
            ? `${o.paymentLabel} / ${o.shareLabel} · ${o.number}`
            : `${o.shareLabel} · ${o.number}`
        }
        data-testid={`document-row-actions-${o.id}`}
        disabled={o.busy}
      >
        <Icon name="more" />
      </ActionButton>
    </UiMenuTrigger>
    <UiMenuContent
      use={(builder) =>
        builder
          .class(
            "min-w-[180px] rounded-control border border-outline-variant bg-surface-container-lowest p-1 text-on-surface shadow-[0_8px_24px_-12px_color-mix(in_srgb,var(--md-sys-color-shadow)_40%,transparent)]",
          )
          .attr("side", "bottom")
          .attr("align", "end")
          .attr("side-offset", "4")
          .attr("hidden", "")
      }
    >
      {o.canPayment && (
        <UiMenuItem value="payment" label={o.paymentLabel} as-child>
          <ActionButton
            look="nav"
            class={cn(ui.menuItem, "min-h-11")}
            aria-label={`${o.paymentLabel} · ${o.number}`}
            data-testid={`document-row-payment-${o.id}`}
          >
            {o.paymentLabel}
          </ActionButton>
        </UiMenuItem>
      )}
      {o.canShare && (
        <UiMenuItem value="share" label={o.shareLabel} as-child>
          <ActionButton
            look="nav"
            class={cn(ui.menuItem, "min-h-11")}
            aria-label={`${o.shareLabel} · ${o.number}`}
            data-testid={`document-row-share-${o.id}`}
          >
            {o.shareLabel}
          </ActionButton>
        </UiMenuItem>
      )}
    </UiMenuContent>
  </UiMenu>
);

export const renderQuickActionDialog = (o: {
  readonly send: (message: QuickActionMessage) => Action;
  readonly locale: PageContext["locale"];
  readonly model: QuickActionModel;
}): Markup | null => {
  const { send, locale, model } = o;
  const action = model.action;
  if (action === null) return null;
  const isPayment = action.kind === "payment";
  const title = quickActionTitle({ locale, kind: action.kind });
  const body =
    isPayment && action.outstanding !== null
      ? paymentConfirmation(
          locale,
          action.document.number ?? "",
          action.outstanding,
          action.document.paymentMethod,
          action.paidOn,
        )
      : shareConfirmation(locale);
  return (
    <Dialog
      id={`document-quick-action-${action.document.id}`}
      title={title}
      body={[<p class={ui.muted}>{body}</p>]}
      actions={[
        <Button
          label={sharedCopy(locale, "cancel")}
          onClick={send(QuickActionMessage.Closed())}
          disabled={model.busy}
        />,
        <Button
          label={isPayment ? title : quickActionCreateShareLabel(locale)}
          variant="primary"
          onClick={send(QuickActionMessage.Confirmed())}
          busy={model.busy}
        />,
      ]}
      onClose={send(QuickActionMessage.Closed())}
    />
  );
};

export const quickActionTitle = (o: {
  readonly locale: PageContext["locale"];
  readonly kind: "payment" | "share";
}) => {
  const { locale, kind } = o;
  const labels = {
    cs: {
      payment: "Zaznamenat platbu",
      share: "Kopírovat odkaz",
      create: "Vytvořit odkaz a zkopírovat",
    },
    en: { payment: "Record payment", share: "Copy share link", create: "Create link and copy" },
    pl: { payment: "Zarejestruj płatność", share: "Kopiuj link", create: "Utwórz link i skopiuj" },
    sk: {
      payment: "Zapísať platbu",
      share: "Kopírovať odkaz",
      create: "Vytvoriť odkaz a skopírovať",
    },
    uk: {
      payment: "Записати платіж",
      share: "Скопіювати посилання",
      create: "Створити посилання й скопіювати",
    },
    vi: {
      payment: "Ghi nhận thanh toán",
      share: "Sao chép liên kết",
      create: "Tạo và sao chép liên kết",
    },
  } as const;
  return labels[locale][kind];
};

const paymentSavedToast = (locale: PageContext["locale"]) => {
  const messages = {
    cs: "Platba byla zaznamenána.",
    en: "Payment recorded.",
    pl: "Płatność została zarejestrowana.",
    sk: "Platba bola zaznamenaná.",
    uk: "Платіж записано.",
    vi: "Đã ghi nhận thanh toán.",
  } as const;
  return messages[locale];
};

const ineligibleInvoiceToast = (locale: PageContext["locale"]) => {
  const messages = {
    cs: "Rychlé akce jsou dostupné jen pro vystavené faktury.",
    en: "Quick actions are available for issued invoices only.",
    pl: "Szybkie działania są dostępne tylko dla wystawionych faktur.",
    sk: "Rýchle akcie sú dostupné len pre vystavené faktúry.",
    uk: "Швидкі дії доступні лише для виставлених рахунків.",
    vi: "Thao tác nhanh chỉ dùng được với hóa đơn đã phát hành.",
  } as const;
  return messages[locale];
};

const noOutstandingToast = (locale: PageContext["locale"]) => {
  const messages = {
    cs: "Faktura nemá žádný nedoplatek.",
    en: "This invoice has no outstanding balance.",
    pl: "Ta faktura nie ma pozostałej kwoty do zapłaty.",
    sk: "Na tej faktúre nezostáva žiadna suma na úhradu.",
    uk: "За цим рахунком немає залишку до сплати.",
    vi: "Hóa đơn này không còn số dư phải trả.",
  } as const;
  return messages[locale];
};

const quickActionCreateShareLabel = (locale: PageContext["locale"]) => {
  const labels = {
    cs: "Vytvořit odkaz a zkopírovat",
    en: "Create link and copy",
    pl: "Utwórz link i skopiuj",
    sk: "Vytvoriť odkaz a skopírovať",
    uk: "Створити посилання й скопіювати",
    vi: "Tạo và sao chép liên kết",
  } as const;
  return labels[locale];
};

const paymentConfirmation = (
  locale: PageContext["locale"],
  documentNumber: string,
  amount: Money,
  method: DocumentView["paymentMethod"],
  paidOn: IsoDate,
) => {
  const methodText = textOf(
    translator(locale),
    I18n.enumText({ name: "paymentMethod", value: method }),
  );
  const labels = {
    cs: `Doklad ${documentNumber} · ${fmtMoney(locale, amount)} · ${methodText} · ${fmtDate(locale, paidOn)}`,
    en: `Invoice ${documentNumber} · ${fmtMoney(locale, amount)} · ${methodText} · ${fmtDate(locale, paidOn)}`,
    pl: `Faktura ${documentNumber} · ${fmtMoney(locale, amount)} · ${methodText} · ${fmtDate(locale, paidOn)}`,
    sk: `Faktúra ${documentNumber} · ${fmtMoney(locale, amount)} · ${methodText} · ${fmtDate(locale, paidOn)}`,
    uk: `Рахунок ${documentNumber} · ${fmtMoney(locale, amount)} · ${methodText} · ${fmtDate(locale, paidOn)}`,
    vi: `Hóa đơn ${documentNumber} · ${fmtMoney(locale, amount)} · ${methodText} · ${fmtDate(locale, paidOn)}`,
  } as const;
  return labels[locale];
};

const shareConfirmation = (locale: PageContext["locale"]) => {
  const labels = {
    cs: "Aktivní odkaz se zkopíruje. Pokud neexistuje, vytvoří se veřejný odkaz. Každý, kdo odkaz zná, může doklad zobrazit.",
    en: "An active link will be copied. If none exists, a public link will be created. Anyone with the link can view this document.",
    pl: "Aktywny link zostanie skopiowany. Jeśli go nie ma, utworzymy publiczny link. Każda osoba z linkiem może zobaczyć dokument.",
    sk: "Aktívny odkaz sa skopíruje. Ak neexistuje, vytvorí sa verejný odkaz. Každý, kto má odkaz, môže zobraziť doklad.",
    uk: "Активне посилання буде скопійовано. Якщо його немає, буде створено публічне посилання. Кожен, хто має посилання, може переглянути документ.",
    vi: "Liên kết đang hoạt động sẽ được sao chép. Nếu chưa có, liên kết công khai sẽ được tạo. Bất kỳ ai có liên kết đều có thể xem chứng từ.",
  } as const;
  return labels[locale];
};
