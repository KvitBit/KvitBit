import { UiSchema } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import type { RecordPaymentInput, SendInput } from "@kvitbit/api-contract";
/**
 * Screen 11 — Document Detail & Action Dialogs: invoice preview, Payments list, Share Link
 * create/copy/revoke, Send email dialog, Record Payment dialog, Proforma -> PTD -> Final Invoice
 * settlement flow, Issue Credit Note dialog, Lock/Unlock/Cancel, PDF download link, Audit History.
 */
import {
  AuditEntry,
  DeliveryPurpose,
  type DocumentId,
  DocumentView,
  Locale,
  MoneyMath,
  PaymentId,
  PaymentMethod,
  ShareViewEvent,
  type WorkspaceId,
} from "@kvitbit/domain";
import { I18n } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type * as Types from "effect/Types";
import { Failure } from "../../app/api";
import type { PageCommand } from "../../app/commands";
import { type Copy, copy, textOf, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import type { Markup } from "../../ui/html";
import {
  amount,
  badge,
  banner,
  button,
  card,
  cardTitle,
  checkbox,
  dialog,
  dl,
  emptyState,
  linkButton,
  mono,
  page,
  pageHeader,
  selectField,
  separator,
  skeleton,
  table,
  tabs,
  textField,
} from "../../ui/kit";
import { buttonVariants, cn, ui } from "../../ui/styles";
import {
  apiCommand,
  canRole,
  copyTextCommand,
  type DocumentAction,
  documentBadges,
  documentHasFinalInvoice,
  fmtDate,
  fmtDateTime,
  fmtMoney,
  fmtNum,
  fmtVatRate,
  formatAddress,
  idempotencyHeaders,
  ifMatch,
  isIsoDateString,
  kindBadge,
  mintRequestKeyCommand,
  PaymentViewData,
  parseDecimalText,
  preserveRequestKey,
  readContactSnapshot,
  readIssuerSnapshot,
  readLines,
  readPayments,
  sharedCopy,
  todayPrague,
} from "./shared";

export const Route = RouteCases.Document;
export type Route = typeof Route.Type;

const CopyTable: Copy<
  | "title"
  | "draftTitle"
  | "backToList"
  | "editAction"
  | "issueAction"
  | "sendAction"
  | "recordPaymentAction"
  | "finalInvoiceAction"
  | "creditNoteAction"
  | "lockAction"
  | "unlockAction"
  | "cancelAction"
  | "pdfAction"
  | "discardDraftAction"
  | "tabPreview"
  | "tabPayments"
  | "tabShare"
  | "tabHistory"
  | "tabsLabel"
  | "issuerLabel"
  | "customerLabel"
  | "issuedOn"
  | "taxableSupplyOn"
  | "dueOn"
  | "paymentMethod"
  | "bankAccount"
  | "colDesc"
  | "colQty"
  | "colPrice"
  | "colVat"
  | "colTotal"
  | "linesCaption"
  | "vatSummary"
  | "netTotal"
  | "vatTotal"
  | "grandTotal"
  | "vatCzkTotal"
  | "statutoryNotes"
  | "relatedDocs"
  | "deliveriesTitle"
  | "noDeliveries"
  | "paymentsEmpty"
  | "paymentsCaption"
  | "payColDate"
  | "payColMethod"
  | "payColAmount"
  | "payColNote"
  | "payColTaxDoc"
  | "payColActions"
  | "removePayment"
  | "viewTaxDoc"
  | "shareTitle"
  | "shareCreate"
  | "shareCopy"
  | "shareRevoke"
  | "shareNone"
  | "shareDraftBlocked"
  | "shareStats"
  | "shareEventsTitle"
  | "shareEventsEmpty"
  | "historyEmpty"
  | "dlgSendTitle"
  | "dlgSendTo"
  | "dlgSendLanguage"
  | "dlgSendPurpose"
  | "dlgSendReminders"
  | "dlgSendSubmit"
  | "dlgPayTitle"
  | "dlgPayAmount"
  | "dlgPayDate"
  | "dlgPayMethod"
  | "dlgPayNote"
  | "dlgPaySubmit"
  | "dlgPayPtdToast"
  | "dlgCancelTitle"
  | "dlgCancelReason"
  | "dlgCancelSubmit"
  | "dlgCreditTitle"
  | "dlgCreditReason"
  | "dlgCreditSubmit"
  | "dlgUnlockTitle"
  | "dlgUnlockReason"
  | "dlgUnlockSubmit"
  | "dlgRemovePayTitle"
  | "dlgRemovePayReason"
  | "dlgRemovePaySubmit"
  | "dlgFinalTitle"
  | "dlgFinalBody"
  | "dlgFinalSubmit"
  | "dlgIssueTitle"
  | "dlgIssueBody"
  | "dlgIssueSubmit"
  | "toastSent"
  | "toastPaid"
  | "toastLocked"
  | "toastUnlocked"
  | "toastCancelled"
  | "toastShareCreated"
  | "toastShareRevoked"
  | "toastPaymentRemoved"
  | "toastIssued"
> = {
  cs: {
    title: "Doklad",
    draftTitle: "Koncept dokladu",
    backToList: "Zpět na doklady",
    editAction: "Upravit",
    issueAction: "Vystavit",
    sendAction: "Odeslat e-mailem",
    recordPaymentAction: "Zaznamenat platbu",
    finalInvoiceAction: "Vystavit vyúčtovací fakturu",
    creditNoteAction: "Vystavit opravný doklad",
    lockAction: "Uzamknout",
    unlockAction: "Odemknout",
    cancelAction: "Stornovat",
    pdfAction: "Stáhnout PDF",
    discardDraftAction: "Smazat koncept",
    tabPreview: "Náhled",
    tabPayments: "Platby",
    tabShare: "Sdílený odkaz",
    tabHistory: "Historie",
    tabsLabel: "Sekce dokladu",
    issuerLabel: "Vystavitel",
    customerLabel: "Odběratel",
    issuedOn: "Datum vystavení",
    taxableSupplyOn: "DUZP",
    dueOn: "Datum splatnosti",
    paymentMethod: "Způsob úhrady",
    bankAccount: "Bankovní účet",
    colDesc: "Položka",
    colQty: "Množství",
    colPrice: "Cena / ks",
    colVat: "DPH",
    colTotal: "Celkem",
    linesCaption: "Položky dokladu",
    vatSummary: "Rekapitulace DPH",
    netTotal: "Základ celkem",
    vatTotal: "DPH celkem",
    grandTotal: "Celkem k úhradě",
    vatCzkTotal: "DPH v CZK",
    statutoryNotes: "Zákonné údaje",
    relatedDocs: "Související doklady",
    deliveriesTitle: "Odeslání e-mailem",
    noDeliveries: "Doklad zatím nebyl odeslán.",
    paymentsEmpty: "K tomuto dokladu nejsou zaznamenány žádné platby.",
    paymentsCaption: "Seznam plateb",
    payColDate: "Datum",
    payColMethod: "Způsob",
    payColAmount: "Částka",
    payColNote: "Poznámka",
    payColTaxDoc: "Daňový doklad",
    payColActions: "Akce",
    removePayment: "Odebrat",
    viewTaxDoc: "Zobrazit DDP",
    shareTitle: "Veřejný odkaz pro odběratele",
    shareCreate: "Vytvořit sdílený odkaz",
    shareCopy: "Kopírovat odkaz",
    shareRevoke: "Zneplatnit odkaz",
    shareNone: "Sdílený odkaz zatím nebyl vytvořen.",
    shareDraftBlocked: "Sdílený odkaz lze vytvořit až po vystavení dokladu.",
    shareStats: "Zobrazení: {views}",
    shareEventsTitle: "Poslední přístupy",
    shareEventsEmpty: "Zatím žádná zobrazení ani stažení.",
    historyEmpty: "Zatím žádné záznamy v historii.",
    dlgSendTitle: "Odeslat doklad e-mailem",
    dlgSendTo: "Příjemci (oddělení čárkou)",
    dlgSendLanguage: "Jazyk e-mailu",
    dlgSendPurpose: "Typ zprávy",
    dlgSendReminders: "Zapnout automatické upomínky",
    dlgSendSubmit: "Odeslat",
    dlgPayTitle: "Zaznamenat platbu",
    dlgPayAmount: "Částka",
    dlgPayDate: "Datum platby",
    dlgPayMethod: "Způsob úhrady",
    dlgPayNote: "Poznámka",
    dlgPaySubmit: "Uložit platbu",
    dlgPayPtdToast: "Platba uložena a vystaven daňový doklad k platbě {number}.",
    dlgCancelTitle: "Stornovat doklad",
    dlgCancelReason: "Důvod storna",
    dlgCancelSubmit: "Stornovat doklad",
    dlgCreditTitle: "Vystavit opravný daňový doklad",
    dlgCreditReason: "Důvod opravy",
    dlgCreditSubmit: "Vystavit dobropis",
    dlgUnlockTitle: "Odemknout doklad",
    dlgUnlockReason: "Důvod odemčení",
    dlgUnlockSubmit: "Odemknout",
    dlgRemovePayTitle: "Odebrat platbu",
    dlgRemovePayReason: "Důvod odebrání",
    dlgRemovePaySubmit: "Odebrat platbu",
    dlgFinalTitle: "Vystavit vyúčtovací fakturu",
    dlgFinalBody: "Vystaví konečnou fakturu k této záloze a odečte zaplacené zálohy (§37a).",
    dlgFinalSubmit: "Vystavit vyúčtovací fakturu",
    dlgIssueTitle: "Vystavit koncept",
    dlgIssueBody: "Konceptu bude přiděleno číslo z číselné řady a doklad bude vystaven.",
    dlgIssueSubmit: "Vystavit doklad",
    toastSent: "E-mail byl zařazen k odeslání.",
    toastPaid: "Platba byla zaznamenána.",
    toastLocked: "Doklad byl uzamčen.",
    toastUnlocked: "Doklad byl odemčen.",
    toastCancelled: "Doklad byl stornován.",
    toastShareCreated: "Sdílený odkaz byl vytvořen.",
    toastShareRevoked: "Sdílený odkaz byl zneplatněn.",
    toastPaymentRemoved: "Platba byla odebrána.",
    toastIssued: "Doklad byl vystaven.",
  },
  en: {
    title: "Document",
    draftTitle: "Draft document",
    backToList: "Back to documents",
    editAction: "Edit",
    issueAction: "Issue",
    sendAction: "Send email",
    recordPaymentAction: "Record payment",
    finalInvoiceAction: "Issue final invoice",
    creditNoteAction: "Issue credit note",
    lockAction: "Lock",
    unlockAction: "Unlock",
    cancelAction: "Cancel document",
    pdfAction: "Download PDF",
    discardDraftAction: "Discard draft",
    tabPreview: "Preview",
    tabPayments: "Payments",
    tabShare: "Share link",
    tabHistory: "History",
    tabsLabel: "Document sections",
    issuerLabel: "Issuer",
    customerLabel: "Customer",
    issuedOn: "Issue date",
    taxableSupplyOn: "Tax point",
    dueOn: "Due date",
    paymentMethod: "Payment method",
    bankAccount: "Bank account",
    colDesc: "Description",
    colQty: "Qty",
    colPrice: "Unit price",
    colVat: "VAT",
    colTotal: "Total",
    linesCaption: "Document line items",
    vatSummary: "VAT summary",
    netTotal: "Net total",
    vatTotal: "VAT total",
    grandTotal: "Amount due",
    vatCzkTotal: "VAT in CZK",
    statutoryNotes: "Statutory notes",
    relatedDocs: "Related documents",
    deliveriesTitle: "Email deliveries",
    noDeliveries: "This document has not been emailed yet.",
    paymentsEmpty: "No payments recorded for this document.",
    paymentsCaption: "Payments list",
    payColDate: "Date",
    payColMethod: "Method",
    payColAmount: "Amount",
    payColNote: "Note",
    payColTaxDoc: "Tax document",
    payColActions: "Actions",
    removePayment: "Remove",
    viewTaxDoc: "View PTD",
    shareTitle: "Public share link",
    shareCreate: "Create share link",
    shareCopy: "Copy link",
    shareRevoke: "Revoke link",
    shareNone: "No active share link yet.",
    shareDraftBlocked: "Share links are available once the document is issued.",
    shareStats: "Views: {views}",
    shareEventsTitle: "Recent activity",
    shareEventsEmpty: "No views or downloads yet.",
    historyEmpty: "No audit entries yet.",
    dlgSendTitle: "Send document by email",
    dlgSendTo: "Recipients (comma-separated)",
    dlgSendLanguage: "Email language",
    dlgSendPurpose: "Message type",
    dlgSendReminders: "Enable automatic overdue reminders",
    dlgSendSubmit: "Send",
    dlgPayTitle: "Record payment",
    dlgPayAmount: "Amount",
    dlgPayDate: "Payment date",
    dlgPayMethod: "Payment method",
    dlgPayNote: "Note",
    dlgPaySubmit: "Record payment",
    dlgPayPtdToast: "Payment recorded and payment tax document {number} issued.",
    dlgCancelTitle: "Cancel document",
    dlgCancelReason: "Cancellation reason",
    dlgCancelSubmit: "Cancel document",
    dlgCreditTitle: "Issue credit note",
    dlgCreditReason: "Correction reason",
    dlgCreditSubmit: "Issue credit note",
    dlgUnlockTitle: "Unlock document",
    dlgUnlockReason: "Unlock reason",
    dlgUnlockSubmit: "Unlock",
    dlgRemovePayTitle: "Remove payment",
    dlgRemovePayReason: "Removal reason",
    dlgRemovePaySubmit: "Remove payment",
    dlgFinalTitle: "Issue final invoice",
    dlgFinalBody: "Issues the final invoice for this proforma and deducts paid advances (§37a).",
    dlgFinalSubmit: "Issue final invoice",
    dlgIssueTitle: "Issue draft",
    dlgIssueBody: "Assigns the next number from the numbering series and issues this document.",
    dlgIssueSubmit: "Issue document",
    toastSent: "Email queued for delivery.",
    toastPaid: "Payment recorded.",
    toastLocked: "Document locked.",
    toastUnlocked: "Document unlocked.",
    toastCancelled: "Document cancelled.",
    toastShareCreated: "Share link created.",
    toastShareRevoked: "Share link revoked.",
    toastPaymentRemoved: "Payment removed.",
    toastIssued: "Document issued.",
  },
};

const txt = copy(CopyTable);

const ActiveDialog = Schema.NullOr(
  Schema.Literals([
    "issue",
    "payment",
    "send",
    "cancel",
    "correct",
    "unlock",
    "final",
    "removePayment",
  ]),
);

const DetailBundle = Schema.Struct({
  doc: DocumentView,
  payments: Schema.Array(PaymentViewData),
  history: Schema.Array(AuditEntry),
  shareViews: Schema.Array(ShareViewEvent),
});

const PendingWriteKind = Schema.Literals([
  "send",
  "payment",
  "cancel",
  "correct",
  "final",
  "issue",
]);
type PendingWriteKind = typeof PendingWriteKind.Type;

export const Model = Schema.Struct({
  route: Route,
  detail: Remote.remoteSchema(DetailBundle),
  activeDialog: ActiveDialog,
  busy: Schema.Boolean,
  dialogError: Schema.NullOr(Schema.String),
  pendingRequestKey: Schema.NullOr(Schema.String),
  pendingAction: Schema.NullOr(PendingWriteKind),
  // Send dialog
  sendTo: Schema.String,
  sendLanguage: Schema.Literals(["cs", "en"]),
  sendPurpose: Schema.Literals(["document", "reminder"]),
  sendReminders: Schema.Boolean,
  // Payment dialog
  payAmount: Schema.String,
  payDate: Schema.String,
  payMethod: Schema.Literals(["bank_transfer", "cash", "card", "other"]),
  payNote: Schema.String,
  // Reason dialogs (cancel, credit note, unlock, removePayment)
  reasonText: Schema.String,
  removingPaymentId: Schema.NullOr(Schema.String),
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  LoadedDetail: { seq: Remote.Seq, data: DetailBundle },
  FailedDetail: { seq: Remote.Seq, failure: Failure },
  ClickedRetry: {},
  OpenedDialog: { dialog: ActiveDialog, paymentId: Schema.optionalKey(Schema.String) },
  ClosedDialog: {},
  GotRequestKey: { action: PendingWriteKind, key: Schema.String },
  ChangedSendTo: { value: Schema.String },
  ChangedSendLanguage: { value: Schema.String },
  ChangedSendPurpose: { value: Schema.String },
  ToggledSendReminders: { checked: Schema.Boolean },
  SubmittedSend: {},
  ChangedPayAmount: { value: Schema.String },
  ChangedPayDate: { value: Schema.String },
  ChangedPayMethod: { value: Schema.String },
  ChangedPayNote: { value: Schema.String },
  SubmittedPayment: {},
  ChangedReason: { value: Schema.String },
  SubmittedCancel: {},
  SubmittedCreditNote: {},
  SubmittedUnlock: {},
  SubmittedRemovePayment: {},
  SubmittedFinalInvoice: {},
  SubmittedIssueDraft: {},
  ClickedLock: {},
  ClickedDiscardDraft: {},
  ClickedCreateShare: {},
  ClickedCopyShare: { url: Schema.String },
  CopiedShare: { ok: Schema.Boolean },
  ClickedRevokeShare: {},
  ActionSucceeded: {
    toast: Schema.String,
    navigateTo: Schema.optionalKey(Schema.String),
    reload: Schema.Boolean,
  },
  ActionFailed: { failure: Failure },
});
export type Message = typeof Message.Type;

const loadDetailCommand = (
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  seq: Remote.Seq,
): PageCommand<Message> =>
  apiCommand(
    Message,
    "LoadDocumentDetail",
    (c) =>
      Effect.all(
        {
          doc: c.documents.get({ params: { workspaceId, documentId } }),
          payments: c.payments.listForDocument({ params: { workspaceId, documentId } }),
          history: c.documents.history({ params: { workspaceId, documentId } }),
          shareViews: c.shareLinks
            .views({ params: { workspaceId, documentId }, query: { limit: 25 } })
            .pipe(
              Effect.map((p) => p.items),
              Effect.orElseSucceed(() => []),
            ),
        },
        { concurrency: 1 },
      ),
    (res): Message =>
      Message.LoadedDetail({
        seq,
        data: {
          doc: res.doc,
          payments: readPayments(res.payments),
          history: res.history,
          shareViews: res.shareViews,
        },
      }),
    (failure): Message => Message.FailedDetail({ seq, failure }),
  );

const dialogPermissions = {
  send: "document.send",
  payment: "payment.write",
  removePayment: "payment.write",
  issue: "document.issue",
  cancel: "document.cancel",
  correct: "document.correct",
  unlock: "document.unlock",
  final: "document.finalInvoice",
} satisfies Record<NonNullable<typeof ActiveDialog.Type>, DocumentAction>;

const documentActions = (
  doc: DocumentView,
  role: NonNullable<PageContext["workspace"]>["role"] | undefined,
) => {
  const issued = doc.status === "issued";
  const draft = doc.status === "draft";
  return {
    issue: draft && canRole(role, "document.issue"),
    edit: (draft || issued) && !doc.locked && canRole(role, "document.edit"),
    payment:
      issued &&
      (doc.kind === "invoice" || doc.kind === "proforma") &&
      canRole(role, "payment.write"),
    final:
      issued &&
      doc.kind === "proforma" &&
      (doc.settlement === "paid" ||
        doc.settlement === "partially_paid" ||
        doc.settlement === "overpaid") &&
      !documentHasFinalInvoice(doc) &&
      canRole(role, "document.finalInvoice"),
    correct:
      issued &&
      (doc.kind === "invoice" || doc.kind === "payment_tax_document") &&
      canRole(role, "document.correct"),
    send: issued && canRole(role, "document.send"),
    lock: issued && !doc.locked && canRole(role, "document.lock"),
    unlock: issued && doc.locked && canRole(role, "document.unlock"),
    cancel: issued && canRole(role, "document.cancel"),
    discard: draft && canRole(role, "document.draft"),
    share: canRole(role, "share.write"),
    removePayment: canRole(role, "payment.write"),
  };
};

const initImpl = (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const today = todayPrague();
  const initialDialog = route.dialog ?? null;
  const allowedDialog =
    initialDialog !== null && canRole(ctx.workspace?.role, dialogPermissions[initialDialog])
      ? initialDialog
      : null;
  const base: Model = {
    route,
    detail: Remote.idle,
    activeDialog: allowedDialog,
    busy: false,
    dialogError: null,
    pendingRequestKey: null,
    pendingAction: null,
    sendTo: "",
    sendLanguage: ctx.locale,
    sendPurpose: "document",
    sendReminders: true,
    payAmount: "",
    payDate: today,
    payMethod: "bank_transfer",
    payNote: "",
    reasonText: "",
    removingPaymentId: null,
  };
  if (ctx.workspace === null) return { model: base };
  const detail = Remote.load(Remote.idle);
  return {
    model: { ...base, detail },
    commands: [loadDetailCommand(ctx.workspace.id, route.id, Remote.seqOf(detail))],
  };
};

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, initImpl);

const reloadDetail = (
  model: Model,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
): {
  readonly model: Model;
  readonly commands: ReadonlyArray<PageCommand<Message>>;
} => {
  const detail = Remote.load(model.detail);
  return {
    model: { ...model, detail },
    commands: [loadDetailCommand(workspaceId, documentId, Remote.seqOf(detail))],
  };
};

const executeIdempotentWrite = (
  model: Model,
  action: PendingWriteKind,
  key: string,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  bundle: typeof DetailBundle.Type | undefined,
  locale: PageContext["locale"],
): PageReturn<Model, Message> => {
  const base: Model = {
    ...model,
    busy: true,
    dialogError: null,
    pendingRequestKey: key,
    pendingAction: action,
  };
  const headers = idempotencyHeaders(key);
  switch (action) {
    case "send": {
      return writeSend(model, base, ws, route, headers, locale);
    }
    case "payment": {
      return writePayment(bundle, model, route, base, ws, headers, locale);
    }
    case "cancel": {
      return writeCancel(model, base, ws, route, headers, locale);
    }
    case "correct": {
      return writeCorrect(model, base, ws, route, headers, locale);
    }
    case "final":
      return writeFinal(base, ws, route, headers, locale);
    case "issue": {
      return writeIssue(bundle, model, base, ws, route, headers, locale);
    }
  }
};

const writeSend = (
  model: Model,
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
) => {
  const recipients = Arr.filter(
    Arr.map(Str.split(model.sendTo, ","), (s) => Str.trim(s)),
    (s) => s !== "",
  );
  const payload: Types.Mutable<SendInput> = {
    language: Locale.make(model.sendLanguage),
    purpose: DeliveryPurpose.make(model.sendPurpose),
    reminders: model.sendReminders,
  };
  if (recipients.length > 0) payload.to = recipients;
  return {
    model: base,
    commands: [
      apiCommand(
        Message,
        "SendDocument",
        (c) =>
          c.documents.send({
            params: { workspaceId: ws.id, documentId: route.id },
            headers,
            payload,
          }),
        (): Message => Message.ActionSucceeded({ toast: txt(locale, "toastSent"), reload: true }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const writePayment = (
  bundle: typeof DetailBundle.Type | undefined,
  model: Model,
  route: Route,
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
) => {
  if (bundle === undefined) return { model: { ...model, busy: false } };
  const parsed = parseDecimalText(model.payAmount);
  const amountVal =
    parsed !== undefined ? MoneyMath.make(parsed, bundle.doc.totals.gross.currency) : undefined;
  const paidOn = isIsoDateString(model.payDate) ? model.payDate : undefined;
  const payload: Types.Mutable<RecordPaymentInput> = {
    target: { document: route.id },
    method: PaymentMethod.make(model.payMethod),
  };
  if (amountVal !== undefined) payload.amount = amountVal;
  if (paidOn !== undefined) payload.paidOn = paidOn;
  const note = Str.trim(model.payNote);
  if (note !== "") payload.note = note;
  return {
    model: base,
    commands: [
      apiCommand(
        Message,
        "RecordPayment",
        (c) =>
          c.payments.record({
            params: { workspaceId: ws.id },
            headers,
            payload,
          }),
        (res): Message => recordedPayment(locale, res.issued[0]),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const recordedPayment = (
  locale: PageContext["locale"],
  ptd: { readonly number: string | null } | undefined,
): Message => {
  const toast =
    ptd !== undefined && ptd.number !== null
      ? txt(locale, "dlgPayPtdToast", { number: ptd.number })
      : txt(locale, "toastPaid");
  return Message.ActionSucceeded({ toast, reload: true });
};

const writeCancel = (
  model: Model,
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
) => {
  const reason = Str.trim(model.reasonText);
  return {
    model: base,
    commands: [
      apiCommand(
        Message,
        "CancelDocument",
        (c) =>
          c.documents.cancel({
            params: { workspaceId: ws.id, documentId: route.id },
            headers,
            payload: { reason },
          }),
        (): Message =>
          Message.ActionSucceeded({
            toast: txt(locale, "toastCancelled"),
            reload: true,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const writeCorrect = (
  model: Model,
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
) => {
  const reason = Str.trim(model.reasonText);
  return {
    model: base,
    commands: [
      apiCommand(
        Message,
        "IssueCreditNote",
        (c) =>
          c.documents.correct({
            params: { workspaceId: ws.id, documentId: route.id },
            headers,
            payload: { reason, lines: "full" },
          }),
        (creditNote): Message =>
          Message.ActionSucceeded({
            toast: txt(locale, "toastIssued"),
            navigateTo: href({
              _tag: "Document",
              ws: route.ws,
              id: creditNote.id,
              tab: "preview",
            }),
            reload: false,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const writeFinal = (
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
): PageReturn<Model, Message> => ({
  model: base,
  commands: [
    apiCommand(
      Message,
      "IssueFinalInvoice",
      (c) =>
        c.documents.issueFinalInvoice({
          params: { workspaceId: ws.id, documentId: route.id },
          headers,
          payload: {},
        }),
      (finalInv): Message =>
        Message.ActionSucceeded({
          toast: txt(locale, "toastIssued"),
          navigateTo: href({
            _tag: "Document",
            ws: route.ws,
            id: finalInv.id,
            tab: "preview",
          }),
          reload: false,
        }),
      (failure): Message => Message.ActionFailed({ failure }),
    ),
  ],
});

const writeIssue = (
  bundle: typeof DetailBundle.Type | undefined,
  model: Model,
  base: Model,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  headers: ReturnType<typeof idempotencyHeaders>,
  locale: PageContext["locale"],
) => {
  if (bundle === undefined) return { model: { ...model, busy: false } };
  return {
    model: base,
    commands: [
      apiCommand(
        Message,
        "IssueDraftFromDetail",
        (c) =>
          c.documents.issueDraft({
            params: { workspaceId: ws.id, documentId: route.id },
            headers: { ...headers, ...ifMatch(bundle.doc.revision) },
            payload: {},
          }),
        (): Message => Message.ActionSucceeded({ toast: txt(locale, "toastIssued"), reload: true }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const startIdempotentWrite = (
  model: Model,
  action: PendingWriteKind,
  ws: NonNullable<PageContext["workspace"]>,
  route: Route,
  bundle: typeof DetailBundle.Type | undefined,
  locale: PageContext["locale"],
): PageReturn<Model, Message> => {
  if (model.pendingRequestKey !== null && model.pendingAction === action) {
    return executeIdempotentWrite(
      model,
      action,
      model.pendingRequestKey,
      ws,
      route,
      bundle,
      locale,
    );
  }
  return {
    model: { ...model, busy: true, dialogError: null, pendingAction: action },
    commands: [
      mintRequestKeyCommand(`MintKey_${action}`, (key) => Message.GotRequestKey({ action, key })),
    ],
  };
};

const updateImpl = (
  model: Model,
  message: Message,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const ws = ctx.workspace;
  const route = model.route;
  const bundle = Remote.dataOf(model.detail);

  const actions = bundle === undefined ? undefined : documentActions(bundle.doc, ws?.role);
  const canStart = (action: keyof ReturnType<typeof documentActions>) =>
    actions?.[action] === true &&
    model.detail._tag === "Loaded" &&
    !model.busy &&
    (model.pendingAction === null || model.pendingAction === action);
  const canSubmit = (currentDialog: NonNullable<typeof ActiveDialog.Type>) =>
    model.activeDialog === currentDialog && canStart(currentDialog);
  if ((model.busy || model.pendingAction !== null) && editedFieldTag.test(message._tag))
    return { model };

  const submitWrite = (action: PendingWriteKind) =>
    submitIdempotentWrite(model, ctx, bundle, canSubmit, action);
  return Message.match(message, {
    LoadedDetail: (reply) => onLoadedDetail(model, ws, reply),
    FailedDetail: ({ seq, failure }) => ({
      model: { ...model, detail: Remote.fail(model.detail, seq, failure) },
    }),
    ClickedRetry: () => onClickedRetry(ws, model, route),
    OpenedDialog: (reply) => onOpenedDialog(canStart, model, reply),
    ClosedDialog: () => onClosedDialog(model),
    GotRequestKey: (reply) => onGotRequestKey(model, ws, actions, route, bundle, ctx, reply),
    ...detailDialogHandlers(model, ws, canSubmit, submitWrite, route, ctx),
    ...detailActionHandlers(model, ws, bundle, canStart, route, ctx),
    ActionSucceeded: (reply) => onActionSucceeded(model, ws, route, reply),
    ActionFailed: (reply) => onActionFailed(model, ctx, reply),
  } satisfies MessageHandlers<Message, PageReturn<Model, Message>>);
};

const detailDialogHandlers = (
  model: Model,
  ws: PageContext["workspace"],
  canSubmit: (dialog: NonNullable<typeof ActiveDialog.Type>) => boolean,
  submitWrite: (action: PendingWriteKind) => PageReturn<Model, Message>,
  route: Route,
  ctx: PageContext,
) =>
  ({
    ChangedSendTo: ({ value }) => ({
      model: { ...model, sendTo: value },
    }),
    ChangedSendLanguage: ({ value }) => ({
      model: {
        ...model,
        sendLanguage: value === "en" ? "en" : "cs",
      },
    }),
    ChangedSendPurpose: ({ value }) => ({
      model: {
        ...model,
        sendPurpose: value === "reminder" ? "reminder" : "document",
      },
    }),
    ToggledSendReminders: ({ checked }) => ({
      model: { ...model, sendReminders: checked },
    }),
    SubmittedSend: () => submitWrite("send"),
    ChangedPayAmount: ({ value }) => ({
      model: { ...model, payAmount: value },
    }),
    ChangedPayDate: ({ value }) => ({
      model: { ...model, payDate: value },
    }),
    ChangedPayMethod: (reply) => onChangedPayMethod(model, reply),
    ChangedPayNote: ({ value }) => ({
      model: { ...model, payNote: value },
    }),
    SubmittedPayment: () => submitWrite("payment"),
    ChangedReason: ({ value }) => ({
      model: { ...model, reasonText: value },
    }),
    SubmittedCancel: () => submitWrite("cancel"),
    SubmittedCreditNote: () => submitWrite("correct"),
    SubmittedUnlock: () => onSubmittedUnlock(ws, canSubmit, model, route, ctx),
    SubmittedRemovePayment: () => onSubmittedRemovePayment(ws, canSubmit, model, ctx),
    SubmittedFinalInvoice: () => submitWrite("final"),
    SubmittedIssueDraft: () => submitWrite("issue"),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const detailActionHandlers = (
  model: Model,
  ws: PageContext["workspace"],
  bundle: typeof DetailBundle.Type | undefined,
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  route: Route,
  ctx: PageContext,
) =>
  ({
    ClickedLock: () => onClickedLock(ws, canStart, model, route, ctx),
    ClickedDiscardDraft: () => onClickedDiscardDraft(ws, bundle, canStart, model, route, ctx),
    ClickedCreateShare: () => onClickedCreateShare(ws, bundle, canStart, model, route, ctx),
    ClickedCopyShare: ({ url }) => ({
      model,
      commands: [copyTextCommand(url, (ok) => Message.CopiedShare({ ok }))],
    }),
    CopiedShare: (reply) => onCopiedShare(model, ctx, reply),
    ClickedRevokeShare: () => onClickedRevokeShare(ws, bundle, canStart, model, route, ctx),
  }) satisfies Partial<MessageHandlers<Message, PageReturn<Model, Message>>>;

const onClosedDialog = (model: Model) =>
  model.busy
    ? { model }
    : {
        model: {
          ...model,
          activeDialog: null,
          dialogError: model.pendingAction === null ? null : model.dialogError,
          removingPaymentId: null,
        },
      };

const onChangedPayMethod = (
  model: Model,
  { value }: Extract<Message, { readonly _tag: "ChangedPayMethod" }>,
): PageReturn<Model, Message> => ({
  model: {
    ...model,
    payMethod: value === "cash" || value === "card" || value === "other" ? value : "bank_transfer",
  },
});

const onCopiedShare = (
  model: Model,
  ctx: PageContext,
  { ok }: Extract<Message, { readonly _tag: "CopiedShare" }>,
) => ({
  model,
  outMessage: Intent_.toast(
    ok ? sharedCopy(ctx.locale, "copied") : sharedCopy(ctx.locale, "copyFailed"),
    ok ? "info" : "error",
  ),
});

const onActionFailed = (
  model: Model,
  ctx: PageContext,
  { failure }: Extract<Message, { readonly _tag: "ActionFailed" }>,
) =>
  model.busy
    ? {
        model: {
          ...model,
          busy: false,
          dialogError: textOf(translator(ctx.locale), failure.text),
          pendingRequestKey: preserveRequestKey(failure) ? model.pendingRequestKey : null,
          pendingAction: preserveRequestKey(failure) ? model.pendingAction : null,
        },
        outMessage:
          model.activeDialog === null
            ? Intent_.toast(textOf(translator(ctx.locale), failure.text), "error")
            : undefined,
      }
    : { model };

const submitIdempotentWrite = (
  model: Model,
  ctx: PageContext,
  bundle: typeof DetailBundle.Type | undefined,
  canSubmit: (dialog: NonNullable<typeof ActiveDialog.Type>) => boolean,
  action: PendingWriteKind,
): PageReturn<Model, Message> => {
  if (ctx.workspace === null || !canSubmit(action)) return { model };
  if ((action === "payment" || action === "issue") && bundle === undefined) return { model };
  if ((action === "cancel" || action === "correct") && Str.trim(model.reasonText) === "") {
    return { model };
  }
  return startIdempotentWrite(model, action, ctx.workspace, model.route, bundle, ctx.locale);
};

const onLoadedDetail = (
  model: Model,
  ws: PageContext["workspace"],
  { seq, data }: Extract<Message, { readonly _tag: "LoadedDetail" }>,
) => {
  const detail = Remote.succeed(model.detail, seq, data);
  if (detail === model.detail) return { model };
  const contact = readContactSnapshot(data.doc.contact);
  const allowed = documentActions(data.doc, ws?.role);
  return {
    model: {
      ...model,
      detail,
      activeDialog:
        model.activeDialog !== null && allowed[model.activeDialog] ? model.activeDialog : null,
      sendTo: model.sendTo === "" ? Arr.join(contact?.billingEmails ?? [], ", ") : model.sendTo,
      payAmount:
        model.payAmount === ""
          ? data.doc.totals.gross.amount.pipe(BigDecimal.normalize, BigDecimal.format)
          : model.payAmount,
      payMethod: data.doc.paymentMethod,
    },
  };
};

const onClickedRetry = (ws: PageContext["workspace"], model: Model, route: Route) => {
  if (ws === null || model.busy || model.pendingAction !== null) return { model };
  return reloadDetail(model, ws.id, route.id);
};

const onOpenedDialog = (
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  model: Model,
  { dialog: dlg, paymentId }: Extract<Message, { readonly _tag: "OpenedDialog" }>,
) => {
  if (dlg === null || !canStart(dlg)) return { model };
  if (model.pendingAction === dlg) return { model: { ...model, activeDialog: dlg } };
  return {
    model: {
      ...model,
      activeDialog: dlg,
      dialogError: null,
      reasonText: "",
      removingPaymentId: paymentId ?? null,
    },
  };
};

const onGotRequestKey = (
  model: Model,
  ws: PageContext["workspace"],
  actions: ReturnType<typeof documentActions> | undefined,
  route: Route,
  bundle: typeof DetailBundle.Type | undefined,
  ctx: PageContext,
  { action, key }: Extract<Message, { readonly _tag: "GotRequestKey" }>,
) => {
  if (!model.busy || model.pendingAction !== action || model.pendingRequestKey !== null)
    return { model };
  if (ws === null || actions?.[action] !== true || model.activeDialog !== action) {
    return { model: { ...model, busy: false, pendingAction: null } };
  }
  return executeIdempotentWrite(model, action, key, ws, route, bundle, ctx.locale);
};

const onSubmittedUnlock = (
  ws: PageContext["workspace"],
  canSubmit: (currentDialog: NonNullable<typeof ActiveDialog.Type>) => boolean,
  model: Model,
  route: Route,
  ctx: PageContext,
) => {
  if (ws === null || !canSubmit("unlock") || Str.trim(model.reasonText) === "") {
    return { model };
  }
  const reason = Str.trim(model.reasonText);
  return {
    model: { ...model, busy: true, dialogError: null },
    commands: [
      apiCommand(
        Message,
        "UnlockDocument",
        (c) =>
          c.documents.unlock({
            params: { workspaceId: ws.id, documentId: route.id },
            payload: { reason },
          }),
        (): Message =>
          Message.ActionSucceeded({ toast: txt(ctx.locale, "toastUnlocked"), reload: true }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onSubmittedRemovePayment = (
  ws: PageContext["workspace"],
  canSubmit: (currentDialog: NonNullable<typeof ActiveDialog.Type>) => boolean,
  model: Model,
  ctx: PageContext,
) => {
  if (
    ws === null ||
    !canSubmit("removePayment") ||
    model.removingPaymentId === null ||
    Str.trim(model.reasonText) === ""
  ) {
    return { model };
  }
  const paymentId = PaymentId.make(model.removingPaymentId);
  const reason = Str.trim(model.reasonText);
  return {
    model: { ...model, busy: true, dialogError: null },
    commands: [
      apiCommand(
        Message,
        "RemovePayment",
        (c) =>
          c.payments.remove({
            params: { workspaceId: ws.id, paymentId },
            payload: { reason },
          }),
        (): Message =>
          Message.ActionSucceeded({
            toast: txt(ctx.locale, "toastPaymentRemoved"),
            reload: true,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onClickedLock = (
  ws: PageContext["workspace"],
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  model: Model,
  route: Route,
  ctx: PageContext,
) => {
  if (ws === null || !canStart("lock")) return { model };
  return {
    model: { ...model, busy: true },
    commands: [
      apiCommand(
        Message,
        "LockDocument",
        (c) => c.documents.lock({ params: { workspaceId: ws.id, documentId: route.id } }),
        (): Message =>
          Message.ActionSucceeded({ toast: txt(ctx.locale, "toastLocked"), reload: true }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onClickedDiscardDraft = (
  ws: PageContext["workspace"],
  bundle: typeof DetailBundle.Type | undefined,
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  model: Model,
  route: Route,
  ctx: PageContext,
) => {
  if (ws === null || bundle === undefined || !canStart("discard")) {
    return { model };
  }
  return {
    model: { ...model, busy: true },
    commands: [
      apiCommand(
        Message,
        "DiscardDraft",
        (c) =>
          c.documents.discardDraft({
            params: { workspaceId: ws.id, documentId: route.id },
            headers: ifMatch(bundle.doc.revision),
          }),
        (): Message =>
          Message.ActionSucceeded({
            toast: txt(ctx.locale, "toastCancelled"),
            navigateTo: href({ _tag: "Documents", ws: route.ws, query: {} }),
            reload: false,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onClickedCreateShare = (
  ws: PageContext["workspace"],
  bundle: typeof DetailBundle.Type | undefined,
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  model: Model,
  route: Route,
  ctx: PageContext,
) => {
  if (ws === null || bundle === undefined || !canStart("share") || bundle.doc.share !== null)
    return { model };
  return {
    model: { ...model, busy: true },
    commands: [
      apiCommand(
        Message,
        "CreateShareLink",
        (c) => c.shareLinks.create({ params: { workspaceId: ws.id, documentId: route.id } }),
        (): Message =>
          Message.ActionSucceeded({
            toast: txt(ctx.locale, "toastShareCreated"),
            reload: true,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onClickedRevokeShare = (
  ws: PageContext["workspace"],
  bundle: typeof DetailBundle.Type | undefined,
  canStart: (action: keyof ReturnType<typeof documentActions>) => boolean,
  model: Model,
  route: Route,
  ctx: PageContext,
) => {
  if (ws === null || bundle === undefined || bundle.doc.share === null || !canStart("share"))
    return { model };
  return {
    model: { ...model, busy: true },
    commands: [
      apiCommand(
        Message,
        "RevokeShareLink",
        (c) => c.shareLinks.revoke({ params: { workspaceId: ws.id, documentId: route.id } }),
        (): Message =>
          Message.ActionSucceeded({
            toast: txt(ctx.locale, "toastShareRevoked"),
            reload: true,
          }),
        (failure): Message => Message.ActionFailed({ failure }),
      ),
    ],
  };
};

const onActionSucceeded = (
  model: Model,
  ws: PageContext["workspace"],
  route: Route,
  { toast, navigateTo, reload }: Extract<Message, { readonly _tag: "ActionSucceeded" }>,
) => {
  if (!model.busy) return { model };
  const nextBase: Model = {
    ...model,
    busy: false,
    activeDialog: null,
    dialogError: null,
    removingPaymentId: null,
    pendingRequestKey: null,
    pendingAction: null,
  };
  if (navigateTo !== undefined) {
    return { model: nextBase, outMessage: Intent_.navigate(navigateTo) };
  }
  if (reload && ws !== null) {
    const refreshed = reloadDetail(nextBase, ws.id, route.id);
    return { ...refreshed, outMessage: Intent_.toast(toast) };
  }
  return { model: nextBase, outMessage: Intent_.toast(toast) };
};

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, updateImpl);

const titleImpl = (model: Model, ctx: PageContext): string => {
  const bundle = Remote.dataOf(model.detail);
  if (bundle === undefined) return txt(ctx.locale, "title");
  return bundle.doc.number ?? txt(ctx.locale, "draftTitle");
};

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, titleImpl);

const renderActiveDialog = (
  h: Html.H<Message>,
  model: Model,
  locale: PageContext["locale"],
): ReadonlyArray<Markup<Message>> => {
  const t = translator(locale);
  const fieldsDisabled = model.busy || model.pendingAction !== null;
  const err =
    model.dialogError !== null ? [banner(h, { text: model.dialogError, tone: "error" })] : [];
  switch (model.activeDialog) {
    case null:
      return [];
    case "send":
      return renderDialogSend(h, locale, err, fieldsDisabled, model, t);
    case "payment":
      return renderDialogPayment(h, locale, err, fieldsDisabled, model, t);
    case "cancel":
      return renderDialogCancel(h, locale, err, fieldsDisabled, model);
    case "correct":
      return renderDialogCorrect(h, locale, err, fieldsDisabled, model);
    case "unlock":
      return renderDialogUnlock(h, locale, err, fieldsDisabled, model);
    case "removePayment":
      return renderDialogRemovePayment(h, locale, err, fieldsDisabled, model);
    case "final":
      return renderDialogFinal(h, locale, err, model);
    case "issue":
      return renderDialogIssue(h, locale, err, model);
  }
};

const renderDialogSend = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup<Message>>,
  fieldsDisabled: boolean,
  model: Model,
  t: ReturnType<typeof translator>,
) => [
  dialog(h, {
    id: "dlg-send",
    title: txt(locale, "dlgSendTitle"),
    onClose: Message.ClosedDialog(),
    body: [
      ...err,
      textField(h, {
        disabled: fieldsDisabled,
        id: "send-to",
        label: txt(locale, "dlgSendTo"),
        value: model.sendTo,
        onInput: (value) => Message.ChangedSendTo({ value }),
      }),
      selectField(h, {
        disabled: fieldsDisabled,
        id: "send-lang",
        label: txt(locale, "dlgSendLanguage"),
        value: model.sendLanguage,
        onChange: (value) => Message.ChangedSendLanguage({ value }),
        options: [
          { value: "cs", label: textOf(t, I18n.enumText({ name: "locale", value: "cs" })) },
          { value: "en", label: textOf(t, I18n.enumText({ name: "locale", value: "en" })) },
        ],
      }),
      selectField(h, {
        disabled: fieldsDisabled,
        id: "send-purpose",
        label: txt(locale, "dlgSendPurpose"),
        value: model.sendPurpose,
        onChange: (value) => Message.ChangedSendPurpose({ value }),
        options: [
          {
            value: "document",
            label: textOf(t, I18n.enumText({ name: "deliveryPurpose", value: "document" })),
          },
          {
            value: "reminder",
            label: textOf(t, I18n.enumText({ name: "deliveryPurpose", value: "reminder" })),
          },
        ],
      }),
      checkbox(h, {
        disabled: fieldsDisabled,
        id: "send-reminders",
        label: txt(locale, "dlgSendReminders"),
        checked: model.sendReminders,
        onToggle: (checked) => Message.ToggledSendReminders({ checked }),
      }),
    ],
    actions: [
      button(h, { label: sharedCopy(locale, "cancel"), onClick: Message.ClosedDialog() }),
      button(h, {
        label: txt(locale, "dlgSendSubmit"),
        onClick: Message.SubmittedSend(),
        variant: "primary",
        busy: model.busy,
      }),
    ],
  }),
];

const renderDialogPayment = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup<Message>>,
  fieldsDisabled: boolean,
  model: Model,
  t: ReturnType<typeof translator>,
) => [
  dialog(h, {
    id: "dlg-payment",
    title: txt(locale, "dlgPayTitle"),
    onClose: Message.ClosedDialog(),
    body: [
      ...err,
      textField(h, {
        disabled: fieldsDisabled,
        id: "pay-amount",
        label: txt(locale, "dlgPayAmount"),
        value: model.payAmount,
        onInput: (value) => Message.ChangedPayAmount({ value }),
        mono: true,
      }),
      textField(h, {
        disabled: fieldsDisabled,
        id: "pay-date",
        label: txt(locale, "dlgPayDate"),
        type: "date",
        value: model.payDate,
        onInput: (value) => Message.ChangedPayDate({ value }),
      }),
      selectField(h, {
        disabled: fieldsDisabled,
        id: "pay-method",
        label: txt(locale, "dlgPayMethod"),
        value: model.payMethod,
        onChange: (value) => Message.ChangedPayMethod({ value }),
        options: [
          {
            value: "bank_transfer",
            label: textOf(t, I18n.enumText({ name: "paymentMethod", value: "bank_transfer" })),
          },
          {
            value: "cash",
            label: textOf(t, I18n.enumText({ name: "paymentMethod", value: "cash" })),
          },
          {
            value: "card",
            label: textOf(t, I18n.enumText({ name: "paymentMethod", value: "card" })),
          },
          {
            value: "other",
            label: textOf(t, I18n.enumText({ name: "paymentMethod", value: "other" })),
          },
        ],
      }),
      textField(h, {
        disabled: fieldsDisabled,
        id: "pay-note",
        label: txt(locale, "dlgPayNote"),
        value: model.payNote,
        onInput: (value) => Message.ChangedPayNote({ value }),
      }),
    ],
    actions: [
      button(h, { label: sharedCopy(locale, "cancel"), onClick: Message.ClosedDialog() }),
      button(h, {
        label: txt(locale, "dlgPaySubmit"),
        onClick: Message.SubmittedPayment(),
        variant: "primary",
        busy: model.busy,
      }),
    ],
  }),
];

const renderDialogCancel = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup<Message>>,
  fieldsDisabled: boolean,
  model: Model,
) => [
  dialog(h, {
    id: "dlg-cancel",
    title: txt(locale, "dlgCancelTitle"),
    onClose: Message.ClosedDialog(),
    alert: true,
    body: [
      ...err,
      textField(h, {
        disabled: fieldsDisabled,
        id: "cancel-reason",
        label: txt(locale, "dlgCancelReason"),
        value: model.reasonText,
        onInput: (value) => Message.ChangedReason({ value }),
        required: true,
      }),
    ],
    actions: [
      button(h, { label: sharedCopy(locale, "cancel"), onClick: Message.ClosedDialog() }),
      button(h, {
        label: txt(locale, "dlgCancelSubmit"),
        onClick: Message.SubmittedCancel(),
        variant: "danger",
        disabled: Str.trim(model.reasonText) === "",
        busy: model.busy,
      }),
    ],
  }),
];

const renderDialogCorrect = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup<Message>>,
  fieldsDisabled: boolean,
  model: Model,
) => [
  dialog(h, {
    id: "dlg-correct",
    title: txt(locale, "dlgCreditTitle"),
    onClose: Message.ClosedDialog(),
    body: [
      ...err,
      textField(h, {
        disabled: fieldsDisabled,
        id: "credit-reason",
        label: txt(locale, "dlgCreditReason"),
        value: model.reasonText,
        onInput: (value) => Message.ChangedReason({ value }),
        required: true,
      }),
    ],
    actions: [
      button(h, { label: sharedCopy(locale, "cancel"), onClick: Message.ClosedDialog() }),
      button(h, {
        label: txt(locale, "dlgCreditSubmit"),
        onClick: Message.SubmittedCreditNote(),
        variant: "primary",
        disabled: Str.trim(model.reasonText) === "",
        busy: model.busy,
      }),
    ],
  }),
];

const renderDialogUnlock = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup<Message>>,
  fieldsDisabled: boolean,
  model: Model,
) => [
  dialog(h, {
    id: "dlg-unlock",
    title: txt(locale, "dlgUnlockTitle"),
    onClose: Message.ClosedDialog(),
    body: [
      ...err,
      textField(h, {
        disabled: fieldsDisabled,
        id: "unlock-reason",
        label: txt(locale, "dlgUnlockReason"),
        value: model.reasonText,
        onInput: (value) => Message.ChangedReason({ value }),
        required: true,
      }),
    ],
    actions: [
      button(h, { label: sharedCopy(locale, "cancel"), onClick: Message.ClosedDialog() }),
      button(h, {
        label: txt(locale, "dlgUnlockSubmit"),
        onClick: Message.SubmittedUnlock(),
        variant: "primary",
        disabled: Str.trim(model.reasonText) === "",
        busy: model.busy,
      }),
    ],
  }),
];

const renderDialogRemovePayment = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup<Message>>,
  fieldsDisabled: boolean,
  model: Model,
) => [
  dialog(h, {
    id: "dlg-remove-pay",
    title: txt(locale, "dlgRemovePayTitle"),
    onClose: Message.ClosedDialog(),
    alert: true,
    body: [
      ...err,
      textField(h, {
        disabled: fieldsDisabled,
        id: "remove-pay-reason",
        label: txt(locale, "dlgRemovePayReason"),
        value: model.reasonText,
        onInput: (value) => Message.ChangedReason({ value }),
        required: true,
      }),
    ],
    actions: [
      button(h, { label: sharedCopy(locale, "cancel"), onClick: Message.ClosedDialog() }),
      button(h, {
        label: txt(locale, "dlgRemovePaySubmit"),
        onClick: Message.SubmittedRemovePayment(),
        variant: "danger",
        disabled: Str.trim(model.reasonText) === "",
        busy: model.busy,
      }),
    ],
  }),
];

const renderDialogFinal = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup<Message>>,
  model: Model,
) => [
  dialog(h, {
    id: "dlg-final",
    title: txt(locale, "dlgFinalTitle"),
    onClose: Message.ClosedDialog(),
    body: [...err, h.p.children([txt(locale, "dlgFinalBody")])],
    actions: [
      button(h, { label: sharedCopy(locale, "cancel"), onClick: Message.ClosedDialog() }),
      button(h, {
        label: txt(locale, "dlgFinalSubmit"),
        onClick: Message.SubmittedFinalInvoice(),
        variant: "primary",
        busy: model.busy,
      }),
    ],
  }),
];

const renderDialogIssue = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  err: ReadonlyArray<Markup<Message>>,
  model: Model,
) => [
  dialog(h, {
    id: "dlg-issue",
    title: txt(locale, "dlgIssueTitle"),
    onClose: Message.ClosedDialog(),
    body: [...err, h.p.children([txt(locale, "dlgIssueBody")])],
    actions: [
      button(h, { label: sharedCopy(locale, "cancel"), onClick: Message.ClosedDialog() }),
      button(h, {
        label: txt(locale, "dlgIssueSubmit"),
        onClick: Message.SubmittedIssueDraft(),
        variant: "primary",
        busy: model.busy,
      }),
    ],
  }),
];

const viewImpl = (model: Model, ctx: PageContext, h: Html.H<Message>) => {
  const { locale } = ctx;

  const ws = ctx.workspace;
  const route = model.route;
  if (ws === null) {
    return page(h, [banner(h, { text: sharedCopy(locale, "noWorkspace"), tone: "error" })]);
  }
  const slug = ws.slug;
  const bundle = Remote.dataOf(model.detail);

  if (model.detail._tag === "Failed") {
    return renderDetailFailure(h, locale, slug, model.detail.failure);
  }

  if (bundle === undefined) {
    return renderDetailLoading(h, locale);
  }

  const { doc, payments } = bundle;
  const contact = readContactSnapshot(doc.contact);
  const permissions = documentActions(doc, ws.role);

  return page(h, [
    pageHeader(h, {
      eyebrow: h.div
        .class(ui.row)
        .children([kindBadge(h, locale, doc.kind), ...documentBadges(h, locale, doc)]),
      title: doc.number ?? txt(locale, "draftTitle"),
      subtitle: contact?.name,
      actions: renderDocumentActions(h, locale, model.busy, doc, ws, permissions),
    }),
    renderDetailTabs(h, locale, route, slug, doc, payments),
    renderDetailTab(h, locale, model, ws, bundle, permissions),
    ...(model.activeDialog !== null && permissions[model.activeDialog]
      ? renderActiveDialog(h, model, locale)
      : []),
  ]);
};

const renderDetailTab = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  model: Model,
  ws: NonNullable<PageContext["workspace"]>,
  bundle: typeof DetailBundle.Type,
  permissions: ReturnType<typeof documentActions>,
) => {
  const { doc, payments, history, shareViews } = bundle;
  switch (model.route.tab) {
    case "payments":
      return renderPaymentsTab(
        h,
        locale,
        payments,
        ws.slug,
        permissions.payment,
        permissions.removePayment,
      );
    case "share":
      return renderShareTab(h, locale, doc, shareViews, model.busy, permissions.share);
    case "history":
      return renderHistoryTab(h, locale, history);
    default:
      return renderPreviewTab(h, locale, doc, ws);
  }
};

const primaryActions = [
  { dialog: "issue", label: "issueAction", variant: "primary" },
  { dialog: "payment", label: "recordPaymentAction", variant: "primary" },
  { dialog: "final", label: "finalInvoiceAction", variant: "primary" },
  { dialog: "send", label: "sendAction", variant: "secondary" },
] as const;

const renderDocumentActions = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  busy: boolean,
  doc: DocumentView,
  ws: NonNullable<PageContext["workspace"]>,
  permissions: ReturnType<typeof documentActions>,
) => [
  ...Arr.flatMap(primaryActions, (action) =>
    permissions[action.dialog]
      ? [
          button(h, {
            label: txt(locale, action.label),
            variant: action.variant,
            onClick: Message.OpenedDialog({ dialog: action.dialog }),
          }),
        ]
      : [],
  ),
  ...renderDocumentLinks(h, locale, doc, ws, permissions),
  ...renderDocumentStateActions(h, locale, busy, permissions),
];

const renderDocumentLinks = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  doc: DocumentView,
  ws: NonNullable<PageContext["workspace"]>,
  { edit: canEdit, correct: canCreditNote }: ReturnType<typeof documentActions>,
) => {
  const slug = ws.slug;
  const pdfUrl = `/api/v1/workspaces/${ws.id}/documents/${doc.id}/pdf`;
  const actions: Array<Markup<Message>> = [];
  if (canEdit) {
    actions.push(
      linkButton(h, {
        label: txt(locale, "editAction"),
        href: href({ _tag: "DocumentEdit", ws: slug, id: doc.id }),
      }),
    );
  }
  if (canCreditNote) {
    actions.push(
      button(h, {
        label: txt(locale, "creditNoteAction"),
        onClick: Message.OpenedDialog({ dialog: "correct" }),
      }),
    );
  }
  if (doc.status === "issued") {
    actions.push(
      h.a
        .class(buttonVariants({ variant: "secondary" }))
        .attr("href", pdfUrl)
        .attr("target", "_blank")
        .attr("rel", "noopener")
        .children([txt(locale, "pdfAction")]),
    );
  }
  return actions;
};

const renderDocumentStateActions = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  busy: boolean,
  {
    unlock: canUnlock,
    lock: canLock,
    cancel: canCancel,
    discard: canDiscardDraft,
  }: ReturnType<typeof documentActions>,
) => {
  const actions: Array<Markup<Message>> = [];
  if (canUnlock) {
    actions.push(
      button(h, {
        label: txt(locale, "unlockAction"),
        onClick: Message.OpenedDialog({ dialog: "unlock" }),
        variant: "ghost",
      }),
    );
  } else if (canLock) {
    actions.push(
      button(h, {
        label: txt(locale, "lockAction"),
        onClick: Message.ClickedLock(),
        variant: "ghost",
        busy,
      }),
    );
  }
  if (canCancel) {
    actions.push(
      button(h, {
        label: txt(locale, "cancelAction"),
        onClick: Message.OpenedDialog({ dialog: "cancel" }),
        variant: "danger",
      }),
    );
  }
  if (canDiscardDraft) {
    actions.push(
      button(h, {
        label: txt(locale, "discardDraftAction"),
        onClick: Message.ClickedDiscardDraft(),
        variant: "danger",
        busy,
      }),
    );
  }
  return actions;
};

const renderDetailFailure = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  failure: Failure,
) =>
  page(h, [
    pageHeader(h, {
      title: txt(locale, "title"),
      actions: [
        linkButton(h, {
          label: txt(locale, "backToList"),
          href: href({ _tag: "Documents", ws: slug, query: {} }),
          variant: "ghost",
        }),
      ],
    }),
    banner(h, {
      text: textOf(translator(locale), failure.text),
      tone: "error",
      action: button(h, {
        label: sharedCopy(locale, "retry"),
        onClick: Message.ClickedRetry(),
        small: true,
      }),
    }),
  ]);

const renderDetailLoading = (h: Html.H<Message>, locale: PageContext["locale"]) =>
  page(h, [
    pageHeader(h, { title: txt(locale, "title") }),
    card(h, [
      h.div
        .class(ui.stack)
        .attr("aria-busy", String(true))
        .children([
          skeleton(h, "35%", "1.5rem"),
          skeleton(h, "100%", "8rem"),
          skeleton(h, "100%", "10rem"),
        ]),
    ]),
  ]);

const renderDetailTabs = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  route: Route,
  slug: NonNullable<PageContext["workspace"]>["slug"],
  doc: DocumentView,
  payments: (typeof DetailBundle.Type)["payments"],
) =>
  tabs(h, {
    label: txt(locale, "tabsLabel"),
    selected: route.tab,
    items: [
      {
        id: "preview",
        label: txt(locale, "tabPreview"),
        href: href({ _tag: "Document", ws: slug, id: doc.id, tab: "preview" }),
      },
      {
        id: "payments",
        label: `${txt(locale, "tabPayments")} (${payments.length})`,
        href: href({ _tag: "Document", ws: slug, id: doc.id, tab: "payments" }),
      },
      {
        id: "share",
        label: txt(locale, "tabShare"),
        href: href({ _tag: "Document", ws: slug, id: doc.id, tab: "share" }),
      },
      {
        id: "history",
        label: txt(locale, "tabHistory"),
        href: href({ _tag: "Document", ws: slug, id: doc.id, tab: "history" }),
      },
    ],
  });

const renderPaymentsTab = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  payments: (typeof DetailBundle.Type)["payments"],
  slug: NonNullable<PageContext["workspace"]>["slug"],
  canRecordPayment: boolean,
  canRemovePayment: boolean,
) =>
  card(h, [
    cardTitle(h, txt(locale, "tabPayments"), [
      ...(canRecordPayment
        ? [
            button(h, {
              label: txt(locale, "recordPaymentAction"),
              onClick: Message.OpenedDialog({ dialog: "payment" }),
              variant: "primary",
              small: true,
            }),
          ]
        : []),
    ]),
    payments.length === 0
      ? emptyState(h, { title: txt(locale, "paymentsEmpty") })
      : table(h, {
          caption: txt(locale, "paymentsCaption"),
          rows: payments,
          rowKey: (p) => p.id,
          columns: [
            {
              header: txt(locale, "payColDate"),
              numeric: true,
              cell: (p) => fmtDate(locale, p.paidOn),
            },
            {
              header: txt(locale, "payColMethod"),
              cell: (p) =>
                textOf(
                  translator(locale),
                  I18n.enumText({ name: "paymentMethod", value: p.method }),
                ),
            },
            {
              header: txt(locale, "payColAmount"),
              align: "end",
              numeric: true,
              cell: (p) => amount(h, fmtMoney(locale, p.amount)),
            },
            { header: txt(locale, "payColNote"), cell: (p) => p.note ?? "—" },
            {
              header: txt(locale, "payColTaxDoc"),
              cell: (p) =>
                p.taxDocument === null
                  ? "—"
                  : linkButton(h, {
                      label: txt(locale, "viewTaxDoc"),
                      href: href({ _tag: "Document", ws: slug, id: p.taxDocument, tab: "preview" }),
                      small: true,
                    }),
            },
            ...(canRemovePayment
              ? [
                  {
                    header: txt(locale, "payColActions"),
                    align: "end" as const,
                    cell: (p: PaymentViewData) =>
                      button(h, {
                        label: txt(locale, "removePayment"),
                        onClick: Message.OpenedDialog({ dialog: "removePayment", paymentId: p.id }),
                        variant: "ghost",
                        small: true,
                      }),
                  },
                ]
              : []),
          ],
        }),
  ]);

const vatTotalRowClass = cn("flex items-baseline justify-between gap-3 py-1.5", ui.num);
const auditListClass = "m-0 flex list-none flex-col p-0";
const auditItemClass = "flex flex-col gap-1 border-b border-outline-variant py-2.5 last:border-b-0";

const renderShareTab = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  doc: DocumentView,
  shareViews: (typeof DetailBundle.Type)["shareViews"],
  busy: boolean,
  canWriteShare: boolean,
) =>
  card(h, [
    cardTitle(h, txt(locale, "shareTitle")),
    doc.status === "draft"
      ? banner(h, { text: txt(locale, "shareDraftBlocked"), tone: "info" })
      : doc.share === null
        ? emptyState(h, {
            title: txt(locale, "shareNone"),
            action: canWriteShare
              ? button(h, {
                  label: txt(locale, "shareCreate"),
                  onClick: Message.ClickedCreateShare(),
                  variant: "primary",
                  busy,
                })
              : undefined,
          })
        : h.div.class(ui.stack).children([
            h.div
              .attr("data-slot", "share-url")
              .class(
                "flex items-center gap-2 overflow-x-auto rounded-control border border-outline-variant bg-surface-container-low px-2.5 py-2",
              )
              .children([
                h.span
                  .class(cn(ui.mono, "flex-1"))
                  .attr("data-feedback-private", "")
                  .children([doc.share.url]),
                button(h, {
                  label: txt(locale, "shareCopy"),
                  onClick: Message.ClickedCopyShare({ url: doc.share.url }),
                  small: true,
                }),
                ...(canWriteShare
                  ? [
                      button(h, {
                        label: txt(locale, "shareRevoke"),
                        onClick: Message.ClickedRevokeShare(),
                        variant: "danger",
                        small: true,
                        busy,
                      }),
                    ]
                  : []),
              ]),
            h.span
              .class(cn(ui.small, ui.muted, ui.num))
              .children([txt(locale, "shareStats", { views: doc.share.views })]),
            h.h3.children([txt(locale, "shareEventsTitle")]),
            renderShareEvents(shareViews, h, locale),
          ]),
  ]);

const renderShareEvents = (
  shareViews: (typeof DetailBundle.Type)["shareViews"],
  h: Html.H<Message>,
  locale: PageContext["locale"],
) =>
  shareViews.length === 0
    ? h.p.class(cn(ui.small, ui.muted)).children([txt(locale, "shareEventsEmpty")])
    : h.ul.class(auditListClass).children(
        Arr.map(shareViews, (ev) =>
          h.li
            .key(ev.id)
            .class(auditItemClass)
            .children([
              h.div
                .class(ui.spread)
                .children([
                  h.span.children([
                    `${textOf(translator(locale), I18n.enumText({ name: "shareEvent", value: ev.kind }))} · ${textOf(translator(locale), I18n.enumText({ name: "device", value: ev.device }))}`,
                  ]),
                  h.span
                    .class(cn(ui.small, ui.muted, ui.num))
                    .children([fmtDateTime(locale, ev.at)]),
                ]),
            ]),
        ),
      );

const renderHistoryTab = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  history: (typeof DetailBundle.Type)["history"],
) =>
  card(h, [
    cardTitle(h, txt(locale, "tabHistory")),
    history.length === 0
      ? emptyState(h, { title: txt(locale, "historyEmpty") })
      : h.ul.class(auditListClass).children(
          Arr.map(history, (entry) =>
            h.li
              .key(entry.id)
              .class(auditItemClass)
              .children([
                h.div
                  .class(ui.spread)
                  .children([
                    h.span.class(ui.mono).children([entry.action]),
                    h.span
                      .class(cn(ui.small, ui.muted, ui.num))
                      .children([fmtDateTime(locale, entry.at)]),
                  ]),
                ...(entry.reason !== null
                  ? [h.span.class(cn(ui.small, ui.muted)).children([entry.reason])]
                  : []),
              ]),
          ),
        ),
  ]);

const renderPreviewTab = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  doc: DocumentView,
  ws: NonNullable<PageContext["workspace"]>,
) => {
  const slug = ws.slug;
  const t = translator(locale);
  const issuer = readIssuerSnapshot(doc.issuer);
  const contact = readContactSnapshot(doc.contact);
  const lines = readLines(doc.lines);
  return h.div
    .class(
      "grid grid-cols-1 items-start gap-4 min-[1025px]:grid-cols-[minmax(0,1.6fr)_minmax(280px,0.85fr)]",
    )
    .children([
      h.section
        .class(
          "flex flex-col gap-4 rounded-panel border border-outline-variant bg-surface-container-lowest p-5",
        )
        .children([
          h.div
            .class(ui.spread)
            .children([
              h.div
                .class(ui.row)
                .children([
                  kindBadge(h, locale, doc.kind),
                  mono(h, doc.number ?? txt(locale, "draftTitle")),
                ]),
              amount(h, fmtMoney(locale, doc.totals.gross)),
            ]),
          renderDocumentParties(h, locale, ws.name, issuer, contact),
          renderDocumentDates(h, locale, doc, issuer),
          table(h, {
            caption: txt(locale, "linesCaption"),
            rows: lines,
            rowKey: (l) => l.id,
            columns: [
              { header: txt(locale, "colDesc"), cell: (l) => l.description },
              {
                header: txt(locale, "colQty"),
                align: "end",
                numeric: true,
                cell: (l) =>
                  `${fmtNum(locale, l.quantity)}${l.unit !== null && l.unit !== "" ? ` ${l.unit}` : ""}`,
              },
              {
                header: txt(locale, "colPrice"),
                align: "end",
                numeric: true,
                cell: (l) => fmtNum(locale, l.unitPrice, 2),
              },
              {
                header: txt(locale, "colVat"),
                align: "end",
                numeric: true,
                cell: (l) => fmtVatRate(locale, l.ratePercent),
              },
              {
                header: txt(locale, "colTotal"),
                align: "end",
                numeric: true,
                cell: (l) => fmtNum(locale, l.amount, 2),
              },
            ],
          }),
          h.div
            .class(ui.stack)
            .children([
              h.div
                .class(vatTotalRowClass)
                .children([
                  h.span.class(ui.muted).children([txt(locale, "netTotal")]),
                  amount(h, fmtMoney(locale, doc.totals.net)),
                ]),
              h.div
                .class(vatTotalRowClass)
                .children([
                  h.span.class(ui.muted).children([txt(locale, "vatTotal")]),
                  amount(h, fmtMoney(locale, doc.totals.vat)),
                ]),
              h.div
                .class(
                  cn(
                    vatTotalRowClass,
                    "mt-1 border-t border-outline-variant pt-2.5 font-display text-[1.125rem] font-[var(--kb-font-display-weight)]",
                  ),
                )
                .children([
                  h.span.children([txt(locale, "grandTotal")]),
                  amount(h, fmtMoney(locale, doc.totals.gross)),
                ]),
              ...(doc.totals.vatCzk !== null
                ? [
                    h.div
                      .class(cn(vatTotalRowClass, ui.small, ui.muted))
                      .children([
                        h.span.children([txt(locale, "vatCzkTotal")]),
                        amount(h, fmtMoney(locale, doc.totals.vatCzk)),
                      ]),
                  ]
                : []),
            ]),
          ...(doc.statutoryNotes.length > 0
            ? [
                separator(h),
                h.div
                  .class(ui.stack)
                  .children([
                    h.span.class(cn(ui.small, ui.muted)).children([txt(locale, "statutoryNotes")]),
                    ...Arr.map(doc.statutoryNotes, (n) => h.p.class(ui.small).children([n.text])),
                  ]),
              ]
            : []),
        ]),
      h.div.class(ui.stack).children([
        ...(doc.related.length > 0
          ? [
              card(h, [
                cardTitle(h, txt(locale, "relatedDocs")),
                h.div.class("flex flex-col gap-2").children(
                  Arr.map(doc.related, (rel) =>
                    h.a
                      .class(
                        "flex items-center justify-between gap-2 rounded-control border border-outline-variant bg-surface-container-low px-2.5 py-2 no-underline hover:border-outline",
                      )
                      .attr(
                        "href",
                        href({ _tag: "Document", ws: slug, id: rel.id, tab: "preview" }),
                      )
                      .children([
                        h.div
                          .class(ui.stack)
                          .children([
                            h.span
                              .class(cn(ui.small, ui.muted))
                              .children([
                                textOf(
                                  t,
                                  I18n.enumText({ name: "documentRelation", value: rel.relation }),
                                ),
                              ]),
                            mono(h, rel.number),
                          ]),
                        kindBadge(h, locale, rel.kind),
                      ]),
                  ),
                ),
              ]),
            ]
          : []),
        renderDeliveries(h, locale, doc, t),
      ]),
    ]);
};

const renderDeliveries = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  doc: DocumentView,
  t: ReturnType<typeof translator>,
) =>
  card(h, [
    cardTitle(h, txt(locale, "deliveriesTitle")),
    doc.deliveries.length === 0
      ? h.p.class(cn(ui.small, ui.muted)).children([txt(locale, "noDeliveries")])
      : h.ul.class(auditListClass).children(
          Arr.map(doc.deliveries, (del) =>
            h.li
              .key(del.id)
              .class(auditItemClass)
              .children([
                h.div
                  .class(ui.spread)
                  .children([
                    h.span.class(ui.small).children([Arr.join(del.to, ", ")]),
                    badge(
                      h,
                      textOf(t, I18n.enumText({ name: "deliveryStatus", value: del.status })),
                      del.status === "sent"
                        ? "paid"
                        : del.status === "failed"
                          ? "error"
                          : "neutral",
                    ),
                  ]),
                h.span.class(cn(ui.footnote, ui.num)).children([fmtDateTime(locale, del.at)]),
              ]),
          ),
        ),
  ]);

const renderDocumentParties = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  workspaceName: string,
  issuer: ReturnType<typeof readIssuerSnapshot>,
  contact: ReturnType<typeof readContactSnapshot>,
) =>
  h.div
    .class("grid grid-cols-1 gap-4 border-y border-outline-variant py-3 min-[641px]:grid-cols-2")
    .children([
      h.div
        .class("flex flex-col gap-1")
        .children([
          h.span
            .class("text-[0.6875rem] uppercase tracking-[0.04em] text-on-surface-variant")
            .children([txt(locale, "issuerLabel")]),
          h.strong.children([issuer?.name ?? workspaceName]),
          ...(issuer !== undefined
            ? [
                h.span.class(ui.small).children([formatAddress(issuer.address)]),
                ...(issuer.ico !== null
                  ? [h.span.class(cn(ui.small, ui.mono)).children([`IČO ${issuer.ico}`])]
                  : []),
                ...(issuer.dic !== null
                  ? [h.span.class(cn(ui.small, ui.mono)).children([`DIČ ${issuer.dic}`])]
                  : []),
              ]
            : []),
        ]),
      h.div
        .class("flex flex-col gap-1")
        .children([
          h.span
            .class("text-[0.6875rem] uppercase tracking-[0.04em] text-on-surface-variant")
            .children([txt(locale, "customerLabel")]),
          h.strong.children([contact?.name ?? "—"]),
          ...(contact !== undefined
            ? [
                h.span.class(ui.small).children([formatAddress(contact.address)]),
                ...(contact.ico !== null
                  ? [h.span.class(cn(ui.small, ui.mono)).children([`IČO ${contact.ico}`])]
                  : []),
                ...(contact.dic !== null
                  ? [h.span.class(cn(ui.small, ui.mono)).children([`DIČ ${contact.dic}`])]
                  : []),
              ]
            : []),
        ]),
    ]);

const renderDocumentDates = (
  h: Html.H<Message>,
  locale: PageContext["locale"],
  doc: DocumentView,
  issuer: ReturnType<typeof readIssuerSnapshot>,
) =>
  dl(h, [
    [txt(locale, "issuedOn"), h.span.class(ui.num).children([fmtDate(locale, doc.dates.issuedOn)])],
    ...(doc.dates.taxableSupplyOn !== null
      ? [
          [
            txt(locale, "taxableSupplyOn"),
            h.span.class(ui.num).children([fmtDate(locale, doc.dates.taxableSupplyOn)]),
          ] as const,
        ]
      : []),
    [txt(locale, "dueOn"), h.span.class(ui.num).children([fmtDate(locale, doc.dates.dueOn)])],
    [
      txt(locale, "paymentMethod"),
      textOf(
        translator(locale),
        I18n.enumText({ name: "paymentMethod", value: doc.paymentMethod }),
      ),
    ],
    ...(issuer?.bankAccount !== null && issuer?.bankAccount !== undefined
      ? [
          [
            txt(locale, "bankAccount"),
            mono(h, issuer.bankAccount.iban ?? issuer.bankAccount.accountNumber ?? "—"),
          ] as const,
        ]
      : []),
  ]);

export const view: {
  (ctx: PageContext, h: Html.H<Message>): (model: Model) => ReturnType<typeof viewImpl>;
  (model: Model, ctx: PageContext, h: Html.H<Message>): ReturnType<typeof viewImpl>;
} = Fn.dual(3, viewImpl);

const editedFieldTag = /^(Changed|Toggled)/;
