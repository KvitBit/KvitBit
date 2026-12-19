import type { RecordPaymentInput, RecordPaymentResult } from "@kvitbit/api-contract";
import {
  type ContactId,
  type DocumentId,
  type DocumentView,
  MoneyMath,
  type ReportView,
  type WorkspaceSummary,
} from "@kvitbit/domain/contract";
import {
  type ApiResult,
  describeError,
  idempotencyHeaders,
  type Remote,
} from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import { useMemo, useState } from "react";
import { View } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { useApi, useManualStoreRemote, useRemote } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import {
  Banner,
  Button,
  FilterSheet,
  IconButton,
  ListSkeleton,
  RemoteView,
  useOverlay,
} from "../../ui";
import { canWriteWorkspace } from "../dashboard/model";
import { decodeReportView } from "../reports/model";
import { runFeatureEffect } from "../ui-effect";
import { parseContactSnapshot, todayIsoPrague } from "./codecs";
import { type RecordPaymentFormValues, RecordPaymentModal } from "./modals";
import { requestErrorText, usePaymentMutation } from "./request-mutation";

export function DocumentQuickActions({
  documentId,
  workspace,
  invoiceNumber,
  canRecordPayment,
  canCopyShareLink,
  onActionComplete,
  testID,
}: {
  readonly documentId: DocumentId;
  readonly workspace: WorkspaceSummary;
  readonly invoiceNumber: string | null;
  readonly canRecordPayment: boolean;
  readonly canCopyShareLink: boolean;
  readonly onActionComplete: () => void;
  readonly testID: string;
}) {
  const [open, setOpen] = useState(false);
  const { local } = useI18n();
  if (!(canRecordPayment || canCopyShareLink)) return null;
  const title = local({
    cs: "Rychlé akce",
    en: "Quick actions",
    pl: "Szybkie akcje",
    sk: "Rýchle akcie",
    uk: "Швидкі дії",
    vi: "Thao tác nhanh",
  });
  return (
    <>
      <IconButton
        icon={Ellipsis}
        label={quickActionLabel(local, invoiceNumber)}
        testID={testID}
        onPress={() => setOpen(true)}
      />
      {open === true && (
        <QuickActionsSheet
          documentId={documentId}
          workspace={workspace}
          canRecordPayment={canRecordPayment}
          canCopyShareLink={canCopyShareLink}
          onActionComplete={onActionComplete}
          title={title}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

const quickActionLabel = (local: I18n["local"], number: string | null) =>
  local({
    cs: `Rychlé akce pro fakturu ${number ?? ""}`,
    en: `Quick actions for invoice ${number ?? ""}`,
    pl: `Szybkie akcje dla faktury ${number ?? ""}`,
    sk: `Rýchle akcie pre faktúru ${number ?? ""}`,
    uk: `Швидкі дії для рахунку ${number ?? ""}`,
    vi: `Thao tác nhanh cho hóa đơn ${number ?? ""}`,
  });

function QuickActionsSheet({
  documentId,
  workspace,
  canRecordPayment,
  canCopyShareLink,
  onActionComplete,
  title,
  onClose,
}: {
  readonly documentId: DocumentId;
  readonly workspace: WorkspaceSummary;
  readonly canRecordPayment: boolean;
  readonly canCopyShareLink: boolean;
  readonly onActionComplete: () => void;
  readonly title: string;
  readonly onClose: () => void;
}) {
  const { t, local, text } = useI18n();
  const { run, store } = useApi();
  const overlay = useOverlay();
  const [mode, setMode] = useState<"menu" | "payment" | "copy">("menu");
  const [closing, setClosing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const docRemote = useManualStoreRemote(
    useMemo(() => currentDocument(workspace.id, documentId), [workspace.id, documentId]),
  );
  const doc = docRemote.state._tag === "Ready" ? docRemote.state.value : null;
  const requestClose = () => setClosing(true);
  const handleDismissed = () => {
    if (closing === true) onClose();
  };
  const handleCopyShareLink = (loaded: DocumentView) => {
    setError(null);
    setMode("copy");
    runFeatureEffect(
      copyShareLink({
        doc: loaded,
        workspaceId: workspace.id,
        run,
        store,
        onRefresh: docRemote.set,
        local,
        text,
        overlay,
        t,
        onFailure: (message) => {
          setError(message);
          setMode("menu");
        },
        onSuccess: requestClose,
      }),
    );
  };
  return (
    <>
      <FilterSheet
        visible={closing === false && mode !== "payment"}
        title={title}
        closeLabel={t("common.action.close")}
        onClose={requestClose}
        onDismissed={handleDismissed}
        testID="document-quick-actions-sheet"
      >
        {error !== null && <Banner text={error} />}
        <RemoteView
          state={docRemote.state}
          onRetry={docRemote.reload}
          loading={<ListSkeleton rows={2} label={t("common.state.loading")} />}
        >
          {(loaded) => (
            <QuickActionsBody
              mode={mode}
              doc={loaded}
              workspace={workspace}
              canRecordPayment={canRecordPayment}
              canCopyShareLink={canCopyShareLink}
              onRecordPayment={() => setMode("payment")}
              onCopyShareLink={() => handleCopyShareLink(loaded)}
            />
          )}
        </RemoteView>
      </FilterSheet>
      {mode === "payment" && doc !== null && (
        <PaymentQuickAction
          doc={doc}
          workspace={workspace}
          onActionComplete={onActionComplete}
          onClose={onClose}
        />
      )}
    </>
  );
}

function QuickActionsBody({
  mode,
  doc,
  workspace,
  canRecordPayment,
  canCopyShareLink,
  onRecordPayment,
  onCopyShareLink,
}: {
  readonly mode: "menu" | "payment" | "copy";
  readonly doc: DocumentView;
  readonly workspace: WorkspaceSummary;
  readonly canRecordPayment: boolean;
  readonly canCopyShareLink: boolean;
  readonly onRecordPayment: () => void;
  readonly onCopyShareLink: () => void;
}) {
  const { t } = useI18n();
  if (mode === "copy") return <ListSkeleton rows={1} label={t("common.state.loading")} />;
  return (
    <QuickActionMenu
      doc={doc}
      canRecordPayment={canRecordPayment}
      canCopyShareLink={canCopyShareLink && canShare(doc, workspace)}
      onRecordPayment={onRecordPayment}
      onCopyShareLink={onCopyShareLink}
    />
  );
}

const canShare = (doc: DocumentView, workspace: WorkspaceSummary) =>
  doc.share !== null || canWriteWorkspace(workspace);

const currentDocument =
  (workspaceId: WorkspaceSummary["id"], id: DocumentId) => (store: LocalStoreService) =>
    store
      .get({ collection: "documents", workspaceId, id, policy: "serverOnly" })
      .pipe(Effect.map((got) => got.value));

function QuickActionMenu({
  doc,
  canRecordPayment,
  canCopyShareLink,
  onRecordPayment,
  onCopyShareLink,
}: {
  readonly doc: DocumentView;
  readonly canRecordPayment: boolean;
  readonly canCopyShareLink: boolean;
  readonly onRecordPayment: () => void;
  readonly onCopyShareLink: () => void;
}) {
  const { t, local } = useI18n();
  return (
    <View className="gap-2">
      {canRecordPayment && (
        <Button
          kind="filled"
          label={t("documents.detail.actions.recordPayment")}
          testID="quick-action-record-payment"
          onPress={onRecordPayment}
        />
      )}
      {canCopyShareLink ? (
        <Button
          kind="outlined"
          label={copyShareLabel(doc, t, local)}
          testID="quick-action-copy-share-link"
          onPress={onCopyShareLink}
        />
      ) : (
        <Banner tone="info" text={t("documents.share.none")} />
      )}
    </View>
  );
}

const copyShareLabel = (doc: DocumentView, t: I18n["t"], local: I18n["local"]) =>
  doc.share === null
    ? local({
        cs: "Vytvořit odkaz a zkopírovat",
        en: "Create link and copy",
        pl: "Utwórz link i skopiuj",
        sk: "Vytvoriť odkaz a skopírovať",
        uk: "Створити посилання й скопіювати",
        vi: "Tạo liên kết và sao chép",
      })
    : t("documents.share.copy");

interface CopyShareLinkParams {
  readonly store: ReturnType<typeof useApi>["store"];
  readonly onRefresh: (doc: DocumentView) => void;
  readonly doc: DocumentView;
  readonly workspaceId: WorkspaceSummary["id"];
  readonly run: ReturnType<typeof useApi>["run"];
  readonly local: I18n["local"];
  readonly text: I18n["text"];
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly t: I18n["t"];
  readonly onFailure: (message: string) => void;
  readonly onSuccess: () => void;
}

const copyShareLink = Effect.fn("copyShareLink")(function* (params: CopyShareLinkParams) {
  const current = yield* fromMobilePromise(() =>
    params.store(currentDocument(params.workspaceId, params.doc.id)),
  );
  if (current._tag === "Err") {
    params.onFailure(params.text(describeError(current.error).text));
    return;
  }
  params.onRefresh(current.value);
  // A copy tap never authorizes creating a replacement for a revoked link.
  if (current.value.share === null && params.doc.share !== null) {
    params.onFailure(params.t("documents.share.none"));
    return;
  }
  const url = yield* shareUrl({ ...params, doc: current.value });
  if (url === null) return;
  const { copyText } = yield* fromMobilePromise(() => import("./clipboard"));
  const copied = yield* fromMobilePromise(() => copyText(url));
  if (copied) {
    params.overlay.toast(params.t("common.toast.linkCopied"));
    params.onSuccess();
  } else {
    params.onFailure(clipboardError(params.local));
  }
});

const shareUrl = (params: CopyShareLinkParams) =>
  params.doc.share !== null
    ? Effect.succeed(params.doc.share.url)
    : fromMobilePromise(() =>
        params.run((api) =>
          api.shareLinks.create({
            params: { workspaceId: params.workspaceId, documentId: params.doc.id },
          }),
        ),
      ).pipe(
        Effect.map((result) => {
          if (result._tag === "Err") {
            params.onFailure(params.text(describeError(result.error).text));
            return null;
          }
          return result.value.url;
        }),
      );

const clipboardError = (local: I18n["local"]) =>
  local({
    cs: "Odkaz se nepodařilo zkopírovat.",
    en: "Could not copy link.",
    pl: "Nie udało się skopiować linku.",
    sk: "Odkaz sa nepodarilo skopírovať.",
    uk: "Не вдалося скопіювати посилання.",
    vi: "Không thể sao chép liên kết.",
  });

function PaymentQuickAction({
  doc,
  workspace,
  onActionComplete,
  onClose,
}: {
  readonly doc: DocumentView;
  readonly workspace: WorkspaceSummary;
  readonly onActionComplete: () => void;
  readonly onClose: () => void;
}) {
  const { t, local, text } = useI18n();
  const overlay = useOverlay();
  const runPayment = usePaymentMutation(workspace.id);
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [openedPayment, setOpenedPayment] = useState(false);
  const today = useMemo(() => todayIsoPrague(), []);
  const contactId = parseContactSnapshot(doc.contact).contactId;
  const receivablesRemote = useReceivables(workspace.id, today, contactId);
  const receivable = getReceivable(receivablesRemote.state, doc.id);
  if (closing === false && receivable !== null && openedPayment === false) {
    setOpenedPayment(true);
  }
  // The modal resets edited fields when its default changes, including during a retry.
  const balance = receivable?.outstanding.amount;
  const defaultAmount = useMemo(() => amountOf(balance ?? "0"), [balance]);
  const requestClose = () => setClosing(true);
  const handleLoadingDismissed = () => {
    if (closing === true && openedPayment === false) onClose();
  };
  const handlePaymentDismissed = () => {
    if (closing === true) onClose();
  };
  return (
    <>
      <FilterSheet
        visible={closing === false && openedPayment === false}
        title={t("documents.payment.title")}
        closeLabel={t("common.action.close")}
        onClose={requestClose}
        onDismissed={handleLoadingDismissed}
        testID="document-quick-actions-payment-loading"
      >
        <RemoteView
          state={receivablesRemote.state}
          onRetry={receivablesRemote.reload}
          loading={<ListSkeleton rows={1} label={t("common.state.loading")} />}
        >
          {() => <NoOutstandingBalance />}
        </RemoteView>
      </FilterSheet>
      {openedPayment === true && (
        <RecordPaymentModal
          visible={closing === false}
          currency={doc.totals.gross.currency}
          defaultAmount={defaultAmount}
          defaultMethod={doc.paymentMethod}
          showPtdNotice={false}
          busy={busy}
          onClose={requestClose}
          onDismissed={handlePaymentDismissed}
          onSubmit={(values) => {
            setBusy(true);
            runFeatureEffect(
              recordPayment({
                doc,
                workspace,
                values,
                runPayment,
                t,
                errorTranslator: { local, text },
                overlay,
                onActionComplete,
                onClose: requestClose,
                setBusy,
              }),
            );
          }}
        />
      )}
    </>
  );
}

function useReceivables(
  workspaceId: WorkspaceSummary["id"],
  today: ReturnType<typeof todayIsoPrague>,
  contactId: ContactId | null,
) {
  return useRemote(
    useMemo(
      () => (api) =>
        api.reports.run({
          params: { workspaceId, report: "receivables" },
          query:
            contactId === null ? { from: today, to: today } : { from: today, to: today, contactId },
        }),
      [workspaceId, today, contactId],
    ),
  );
}

const getReceivable = (state: Remote<ReportView>, documentId: DocumentId) => {
  if (state._tag !== "Ready") return null;
  const decoded = decodeReportView(state.value, "receivables");
  if (decoded.report !== "receivables") return null;
  const rows = Arr.flatMap(decoded.buckets, (bucket) => bucket.documents);
  return Option.getOrNull(Arr.findFirst(rows, (row) => row.id === documentId));
};

const amountOf = (amount: string) =>
  Option.getOrElse(BigDecimal.fromString(amount), () => BigDecimal.fromBigInt(0n));

function NoOutstandingBalance() {
  const { local } = useI18n();
  return (
    <Banner
      tone="info"
      text={local({
        cs: "K této faktuře už není evidována dlužná částka.",
        en: "This invoice no longer has an outstanding balance.",
        pl: "Ta faktura nie ma już zaległej kwoty.",
        sk: "K tejto faktúre už nie je evidovaná dlžná suma.",
        uk: "За цим рахунком більше немає непогашеного залишку.",
        vi: "Hóa đơn này không còn số dư chưa thanh toán.",
      })}
    />
  );
}

const recordPayment = (params: {
  readonly doc: DocumentView;
  readonly workspace: WorkspaceSummary;
  readonly values: RecordPaymentFormValues;
  readonly runPayment: ReturnType<typeof usePaymentMutation>;
  readonly t: I18n["t"];
  readonly errorTranslator: Pick<I18n, "local" | "text">;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly onActionComplete: () => void;
  readonly onClose: () => void;
  readonly setBusy: (busy: boolean) => void;
}) => {
  const payload = paymentPayload(params.doc, params.values);
  return fromMobilePromise(() =>
    params.runPayment(`payments.record:document:${params.doc.id}`, payload, (api, key) =>
      api.payments.record({
        params: { workspaceId: params.workspace.id },
        headers: idempotencyHeaders(key),
        payload,
      }),
    ),
  ).pipe(Effect.tap((result) => Effect.sync(() => finishPayment(result, params))));
};

const finishPayment = (
  result: ApiResult<RecordPaymentResult>,
  params: Parameters<typeof recordPayment>[0],
) => {
  params.setBusy(false);
  if (result._tag === "Err") {
    params.overlay.toast(requestErrorText(result.error, params.errorTranslator));
    return;
  }
  params.overlay.toast(params.t("documents.payment.recorded"));
  params.onActionComplete();
  params.onClose();
};

const paymentPayload = (doc: DocumentView, values: RecordPaymentFormValues): RecordPaymentInput => {
  const common = {
    target: { document: doc.id },
    amount: MoneyMath.make(values.amount, doc.totals.gross.currency),
    paidOn: values.paidOn,
    method: values.method,
  };
  return values.note === "" ? common : { ...common, note: values.note };
};
