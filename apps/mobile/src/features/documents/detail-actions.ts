import type { RecordPaymentInput } from "@kvitbit/api-contract";
import {
  type DocumentView,
  type Locale,
  MoneyMath,
  type PaymentId,
  type PdfTemplate,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import { describeError, idempotencyHeaders, ifMatchHeaders } from "@kvitbit/ui-port/api";
import { formatMoney } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import type { DocumentDialog } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import type * as Types from "effect/Types";
import { Share } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import { navigate } from "../../navigation/routes";
import type { Transfer } from "../../platform/transfer";
import { type ApiRunner, unwrapWritten } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import type { Overlay } from "../../ui/overlay-context";
import { runFeatureEffect } from "../ui-effect";
import { copyText } from "./clipboard";
import type { CreditNoteFormValues, RecordPaymentFormValues, SendEmailFormValues } from "./modals";
import {
  requestErrorText,
  type usePaymentMutation,
  type useRequestMutation,
  type useRequestOwner,
} from "./request-mutation";
import { recordImportedDraftWrite } from "./template-import";

export type DetailDialog = DocumentDialog | "unlock" | null;

export interface RemovingPayment {
  readonly id: PaymentId;
  readonly hasTaxDocument: boolean;
}

interface DetailActionContext {
  readonly workspace: WorkspaceSummary;
  readonly i18n: I18n;
  readonly run: ApiRunner["run"];
  readonly store: ApiRunner["store"];
  readonly requestOwner: ReturnType<typeof useRequestOwner>;
  readonly runMutation: ReturnType<typeof useRequestMutation>;
  readonly runPayment: ReturnType<typeof usePaymentMutation>;
  readonly transfer: Transfer;
  readonly overlay: Overlay;
  readonly setActiveDialog: (dialog: DetailDialog) => void;
  readonly setRemovingPayment: (payment: RemovingPayment | null) => void;
  readonly setBusyAction: (action: string | null) => void;
  readonly setActionError: (error: string | null) => void;
  readonly reportError: (message: string) => void;
  readonly setDocument: (document: DocumentView) => void;
  readonly reloadDocument: () => void;
  readonly reloadPayments: () => void;
  readonly pdfTemplate: PdfTemplate;
  readonly pdfLanguage: Locale;
}

const handleIssue = Effect.fn("handleIssue")(function* (
  context: DetailActionContext,
  doc: DocumentView,
) {
  const {
    workspace,
    i18n,
    requestOwner,
    runMutation,
    overlay,
    setBusyAction,
    setActionError,
    reportError,
    setDocument,
  } = context;
  const { t, local } = i18n;
  const confirmed = yield* fromMobilePromise(() =>
    overlay.confirm({
      title: t("documents.issue.title", {
        kind: t(enumKey({ name: "documentKind", value: doc.kind })),
      }),
      body: t("documents.issue.irreversible"),
      confirmLabel: t("documents.issue.confirm"),
      cancelLabel: t("common.action.cancel"),
    }),
  );
  if (!confirmed) return;
  setBusyAction("issue");
  setActionError(null);
  const result = yield* fromMobilePromise(() =>
    runMutation(`documents.issueDraft:${doc.id}`, { revision: doc.revision }, (api, key) =>
      api.documents.issueDraft({
        params: { workspaceId: workspace.id, documentId: doc.id },
        headers: { ...ifMatchHeaders(doc.revision), ...idempotencyHeaders(key) },
        payload: {},
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  setDocument(result.value);
  if (requestOwner !== null) {
    const checkpointSaved = yield* recordImportedDraftWrite(
      requestOwner,
      doc.id,
      null,
      doc.revision,
      result.value.revision,
    ).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!checkpointSaved) {
      reportError(
        local({
          cs: "Doklad byl vystaven, ale nastavení šablony se na tomto zařízení nepodařilo uložit.",
          en: "The document was issued, but its template settings could not be saved on this device.",
          pl: "Dokument został wystawiony, ale nie udało się zapisać ustawień szablonu na tym urządzeniu.",
          sk: "Doklad bol vystavený, ale nastavenia šablóny sa na tomto zariadení nepodarilo uložiť.",
          uk: "Документ виставлено, але налаштування шаблону не вдалося зберегти на цьому пристрої.",
          vi: "Chứng từ đã được phát hành, nhưng không thể lưu cài đặt mẫu trên thiết bị này.",
        }),
      );
      return;
    }
  }
  overlay.toast(t("documents.issue.done", { number: result.value.number ?? "" }));
}, runFeatureEffect);

function discardDraftDocument(
  store: DetailActionContext["store"],
  workspaceId: DetailActionContext["workspace"]["id"],
  doc: DocumentView,
) {
  return fromMobilePromise(() =>
    store((s) =>
      s
        .write("documents.discardDraft", {
          workspaceId,
          documentId: doc.id,
          expectedRevision: doc.revision,
        })
        .pipe(
          Effect.flatMap(unwrapWritten({ store: s, scope: { _tag: "Workspace", workspaceId } })),
        ),
    ),
  );
}

const handleDiscard = Effect.fn("handleDiscard")(function* (
  context: DetailActionContext,
  doc: DocumentView,
) {
  const { workspace, i18n, store, overlay, setBusyAction, setActionError, reportError } = context;
  const { t } = i18n;
  const confirmed = yield* fromMobilePromise(() =>
    overlay.confirm({
      title: t("documents.list.deleteDraft.title"),
      body: t("documents.list.deleteDraft.body"),
      confirmLabel: t("documents.list.deleteDraft.confirm"),
      cancelLabel: t("common.action.cancel"),
      destructive: true,
    }),
  );
  if (!confirmed) return;
  setBusyAction("discard");
  setActionError(null);
  const result = yield* discardDraftDocument(store, workspace.id, doc);
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  overlay.toast(t("common.toast.deleted"));
  navigate({ _tag: "Documents", ws: workspace.slug, query: {} }, { replace: true });
}, runFeatureEffect);

const handleLock = Effect.fn("handleLock")(function* (
  context: DetailActionContext,
  doc: DocumentView,
) {
  const { workspace, i18n, run, overlay, setBusyAction, setActionError, reportError, setDocument } =
    context;
  const { t } = i18n;
  const confirmed = yield* fromMobilePromise(() =>
    overlay.confirm({
      title: t("documents.detail.lock"),
      body: t("documents.editor.locked"),
      confirmLabel: t("documents.detail.lock"),
      cancelLabel: t("common.action.cancel"),
    }),
  );
  if (!confirmed) return;
  setBusyAction("lock");
  setActionError(null);
  const result = yield* fromMobilePromise(() =>
    run((api) =>
      api.documents.lock({
        params: { workspaceId: workspace.id, documentId: doc.id },
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  setDocument(result.value);
  overlay.toast(t("documents.detail.locked"));
}, runFeatureEffect);

const handleUnlock = Effect.fn("handleUnlock")(function* (
  context: DetailActionContext,
  doc: DocumentView,
  reason: string,
) {
  const {
    workspace,
    i18n,
    run,
    overlay,
    setActiveDialog,
    setBusyAction,
    setActionError,
    reportError,
    setDocument,
  } = context;
  const { t } = i18n;
  setBusyAction("unlock");
  setActionError(null);
  const result = yield* fromMobilePromise(() =>
    run((api) =>
      api.documents.unlock({
        params: { workspaceId: workspace.id, documentId: doc.id },
        payload: { reason },
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  setActiveDialog(null);
  setDocument(result.value);
  overlay.toast(t("documents.detail.unlock"));
}, runFeatureEffect);

const handleCancel = Effect.fn("handleCancel")(function* (
  context: DetailActionContext,
  doc: DocumentView,
  values: { readonly reason: string; readonly on?: DocumentView["dates"]["issuedOn"] },
) {
  const {
    workspace,
    i18n,
    runMutation,
    overlay,
    setActiveDialog,
    setBusyAction,
    setActionError,
    reportError,
    setDocument,
  } = context;
  const { t } = i18n;
  setBusyAction("cancel");
  setActionError(null);
  const reason = { reason: values.reason };
  const payload = values.on === undefined ? reason : { ...reason, on: values.on };
  const result = yield* fromMobilePromise(() =>
    runMutation(`documents.cancel:${doc.id}`, payload, (api, key) =>
      api.documents.cancel({
        params: { workspaceId: workspace.id, documentId: doc.id },
        headers: idempotencyHeaders(key),
        payload,
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  setActiveDialog(null);
  setDocument(result.value.document);
  overlay.toast(t("documents.cancel.done"));
  if (result.value.creditNote !== null) {
    navigate({
      _tag: "Document",
      ws: workspace.slug,
      id: result.value.creditNote.id,
      tab: "preview",
    });
  }
}, runFeatureEffect);

/** Shared by the send preview and the send itself, so the preview covers what is sent. */
export const sendPayload = (values: SendEmailFormValues) => {
  const destination = {
    to: [...values.to],
    language: values.language,
    purpose: values.purpose,
  };
  return values.purpose === "document"
    ? { ...destination, reminders: values.reminders }
    : destination;
};

/** Shared by the credit note preview and the correction itself. */
export const correctionPayload = (values: CreditNoteFormValues) => {
  const correction = { reason: values.reason, lines: values.lines };
  return values.correctedOn === undefined
    ? correction
    : { ...correction, correctedOn: values.correctedOn };
};

const handleIssueFinalInvoice = Effect.fn("handleIssueFinalInvoice")(function* (
  context: DetailActionContext,
  doc: DocumentView,
) {
  const {
    workspace,
    i18n,
    run,
    runMutation,
    overlay,
    setBusyAction,
    setActionError,
    reportError,
    reloadDocument,
  } = context;
  const { t, locale, local } = i18n;
  const payload = {};
  const params = { workspaceId: workspace.id, documentId: doc.id };
  // The confirmation opens only after a server preview, so it states the server's amount due.
  setBusyAction("final");
  setActionError(null);
  const preview = yield* fromMobilePromise(() =>
    run((api) => api.documents.previewFinalInvoice({ params, payload })),
  );
  setBusyAction(null);
  if (preview._tag === "Err") {
    reportError(requestErrorText(preview.error, i18n));
    return;
  }
  const confirmed = yield* fromMobilePromise(() =>
    overlay.confirm({
      title: t("documents.settlement.issueFinal"),
      body: `${t("documents.settlement.deductionPreview", {
        amount: formatMoney(locale, doc.totals.gross),
      })}\n${local({ cs: "K úhradě", en: "Amount due", pl: "Pozostało do zapłaty", sk: "Zostáva uhradiť", uk: "Залишок до сплати", vi: "Số tiền còn phải trả" })}: ${formatMoney(
        locale,
        preview.value.totals.gross,
      )}`,
      confirmLabel: t("documents.settlement.issueFinal"),
      cancelLabel: t("common.action.cancel"),
    }),
  );
  if (!confirmed) return;
  setBusyAction("final");
  setActionError(null);
  const result = yield* fromMobilePromise(() =>
    runMutation(`documents.issueFinalInvoice:${doc.id}`, payload, (api, key) =>
      api.documents.issueFinalInvoice({
        params: { workspaceId: workspace.id, documentId: doc.id },
        headers: idempotencyHeaders(key),
        payload,
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  reloadDocument();
  overlay.toast(t("documents.settlement.finalIssued", { number: result.value.number ?? "" }));
  navigate({
    _tag: "Document",
    ws: workspace.slug,
    id: result.value.id,
    tab: "preview",
  });
}, runFeatureEffect);

const handleCreateCreditNote = Effect.fn("handleCreateCreditNote")(function* (
  context: DetailActionContext,
  doc: DocumentView,
  values: CreditNoteFormValues,
) {
  const {
    workspace,
    i18n,
    runMutation,
    overlay,
    setActiveDialog,
    setBusyAction,
    setActionError,
    reportError,
    reloadDocument,
  } = context;
  const { t } = i18n;
  setBusyAction("creditNote");
  setActionError(null);
  const payload = correctionPayload(values);
  const result = yield* fromMobilePromise(() =>
    runMutation(`documents.correct:${doc.id}`, payload, (api, key) =>
      api.documents.correct({
        params: { workspaceId: workspace.id, documentId: doc.id },
        headers: idempotencyHeaders(key),
        payload,
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  setActiveDialog(null);
  reloadDocument();
  overlay.toast(t("documents.creditNote.issued", { number: result.value.number ?? "" }));
  navigate({
    _tag: "Document",
    ws: workspace.slug,
    id: result.value.id,
    tab: "preview",
  });
}, runFeatureEffect);

const handleRecordPayment = Effect.fn("handleRecordPayment")(function* (
  context: DetailActionContext,
  doc: DocumentView,
  values: RecordPaymentFormValues,
) {
  const {
    workspace,
    i18n,
    runPayment,
    overlay,
    setActiveDialog,
    setBusyAction,
    setActionError,
    reportError,
    reloadDocument,
    reloadPayments,
  } = context;
  const { t } = i18n;
  setBusyAction("payment");
  setActionError(null);
  const payload: Types.Mutable<RecordPaymentInput> = {
    target: { document: doc.id },
    amount: MoneyMath.make(values.amount, doc.totals.gross.currency),
    paidOn: values.paidOn,
    method: values.method,
  };
  if (values.note !== "") payload.note = values.note;
  const result = yield* fromMobilePromise(() =>
    runPayment(`payments.record:document:${doc.id}`, payload, (api, key) =>
      api.payments.record({
        params: { workspaceId: workspace.id },
        headers: idempotencyHeaders(key),
        payload,
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  setActiveDialog(null);
  reloadDocument();
  reloadPayments();
  const issuedPtd = result.value.issued[0];
  overlay.toast(
    issuedPtd !== undefined
      ? `${t("documents.payment.recorded")} · ${issuedPtd.number ?? ""}`
      : t("documents.payment.recorded"),
  );
}, runFeatureEffect);

const handleRemovePayment = Effect.fn("handleRemovePayment")(function* (
  context: DetailActionContext,
  doc: DocumentView,
  paymentId: PaymentId,
  reason: string,
) {
  const {
    workspace,
    i18n,
    run,
    overlay,
    setRemovingPayment,
    setBusyAction,
    setActionError,
    reportError,
    reloadDocument,
    reloadPayments,
  } = context;
  const { t } = i18n;
  setBusyAction("removePayment");
  setActionError(null);
  const result = yield* fromMobilePromise(() =>
    run((api) =>
      api.payments.remove({
        parent: { documentId: doc.id },
        params: { workspaceId: workspace.id, paymentId },
        payload: { reason },
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  setRemovingPayment(null);
  reloadDocument();
  reloadPayments();
  overlay.toast(t("common.toast.deleted"));
}, runFeatureEffect);

const handleSendEmail = Effect.fn("handleSendEmail")(function* (
  context: DetailActionContext,
  doc: DocumentView,
  values: SendEmailFormValues,
) {
  const {
    workspace,
    i18n,
    runMutation,
    overlay,
    setActiveDialog,
    setBusyAction,
    setActionError,
    reportError,
    reloadDocument,
  } = context;
  const { t } = i18n;
  setBusyAction("send");
  setActionError(null);
  const payload = sendPayload(values);
  const result = yield* fromMobilePromise(() =>
    runMutation(`documents.send:${doc.id}`, payload, (api, key) =>
      api.documents.send({
        params: { workspaceId: workspace.id, documentId: doc.id },
        headers: idempotencyHeaders(key),
        payload,
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  setActiveDialog(null);
  reloadDocument();
  overlay.toast(t("documents.send.sent", { email: Arr.join(values.to, ", ") }));
}, runFeatureEffect);

const handleCreateShareLink = Effect.fn("handleCreateShareLink")(function* (
  context: DetailActionContext,
  doc: DocumentView,
) {
  const {
    workspace,
    i18n,
    run,
    overlay,
    setBusyAction,
    setActionError,
    reportError,
    reloadDocument,
  } = context;
  const { t } = i18n;
  setBusyAction("shareCreate");
  setActionError(null);
  const result = yield* fromMobilePromise(() =>
    run((api) =>
      api.shareLinks.create({
        params: { workspaceId: workspace.id, documentId: doc.id },
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  reloadDocument();
  yield* fromMobilePromise(() => copyText(result.value.url));
  overlay.toast(t("common.toast.linkCopied"));
}, runFeatureEffect);

const handleRevokeShareLink = Effect.fn("handleRevokeShareLink")(function* (
  context: DetailActionContext,
  doc: DocumentView,
) {
  const {
    workspace,
    i18n,
    run,
    overlay,
    setBusyAction,
    setActionError,
    reportError,
    reloadDocument,
  } = context;
  const { t } = i18n;
  const confirmed = yield* fromMobilePromise(() =>
    overlay.confirm({
      title: t("documents.share.revokeTitle"),
      body: t("documents.share.revokeBody"),
      confirmLabel: t("documents.share.revoke"),
      cancelLabel: t("common.action.cancel"),
      destructive: true,
    }),
  );
  if (!confirmed) return;
  setBusyAction("shareRevoke");
  setActionError(null);
  const result = yield* fromMobilePromise(() =>
    run((api) =>
      api.shareLinks.revoke({
        params: { workspaceId: workspace.id, documentId: doc.id },
      }),
    ),
  );
  setBusyAction(null);
  if (result._tag === "Err") {
    reportError(requestErrorText(result.error, i18n));
    return;
  }
  reloadDocument();
  overlay.toast(t("common.action.revoke"));
}, runFeatureEffect);

const handleCopyShareLink = Effect.fn("handleCopyShareLink")(function* (
  context: DetailActionContext,
  url: string,
) {
  const { i18n, overlay } = context;
  const { t, local } = i18n;
  const copied = yield* fromMobilePromise(() => copyText(url));
  overlay.toast(
    copied
      ? t("common.toast.linkCopied")
      : local({
          cs: "Odkaz se nepodařilo zkopírovat.",
          en: "Could not copy link.",
          pl: "Nie udało się skopiować linku.",
          sk: "Odkaz sa nepodarilo skopírovať.",
          uk: "Не вдалося скопіювати посилання.",
          vi: "Không thể sao chép liên kết.",
        }),
  );
}, runFeatureEffect);

const handleShareLinkSheet = (context: DetailActionContext, url: string, numberLabel: string) =>
  runFeatureEffect(
    fromMobilePromise(() => Share.share({ message: url, url, title: numberLabel })).pipe(
      Effect.asVoid,
      Effect.catch(() => fromMobilePromise(() => handleCopyShareLink(context, url))),
    ),
  );

const handlePdf = Effect.fn("handlePdf")(function* (
  context: DetailActionContext,
  doc: DocumentView,
  mode: "open" | "share",
) {
  const {
    workspace,
    i18n,
    transfer,
    overlay,
    setBusyAction,
    setActionError,
    reportError,
    pdfTemplate,
    pdfLanguage,
  } = context;
  const { t } = i18n;
  setBusyAction(`pdf-${mode}`);
  setActionError(null);
  const filename = `${Str.replace(/[^a-zA-Z0-9._-]+/g, "_")(doc.number ?? "draft")}.pdf`;
  const downloaded = yield* fromMobilePromise(() =>
    transfer.download({
      path: `/workspaces/${workspace.id}/documents/${doc.id}/pdf`,
      query: {
        template: pdfTemplate,
        language: pdfLanguage,
        disposition: mode === "open" ? "inline" : "attachment",
      },
      filename,
      contentType: "application/pdf",
    }),
  );
  if (downloaded._tag === "Err") {
    setBusyAction(null);
    reportError(i18n.text(describeError(downloaded.error).text));
    return;
  }
  const delivered =
    mode === "open"
      ? yield* fromMobilePromise(() => transfer.open(downloaded.value))
      : yield* fromMobilePromise(() => transfer.share(downloaded.value));
  setBusyAction(null);
  if (delivered._tag === "Err") {
    reportError(i18n.text(describeError(delivered.error).text));
    return;
  }
  overlay.toast(
    mode === "open" ? t("documents.detail.actions.downloadPdf") : t("common.action.share"),
  );
}, runFeatureEffect);

export const makeDetailActions = (context: DetailActionContext) => ({
  handleIssue: handleIssue.bind(null, context),
  handleDiscard: handleDiscard.bind(null, context),
  handleLock: handleLock.bind(null, context),
  handleUnlock: handleUnlock.bind(null, context),
  handleCancel: handleCancel.bind(null, context),
  handleIssueFinalInvoice: handleIssueFinalInvoice.bind(null, context),
  handleCreateCreditNote: handleCreateCreditNote.bind(null, context),
  handleRecordPayment: handleRecordPayment.bind(null, context),
  handleRemovePayment: handleRemovePayment.bind(null, context),
  handleSendEmail: handleSendEmail.bind(null, context),
  handleCreateShareLink: handleCreateShareLink.bind(null, context),
  handleRevokeShareLink: handleRevokeShareLink.bind(null, context),
  handleCopyShareLink: handleCopyShareLink.bind(null, context),
  handleShareLinkSheet: handleShareLinkSheet.bind(null, context),
  handlePdf: handlePdf.bind(null, context),
});

export type DetailActions = ReturnType<typeof makeDetailActions>;
