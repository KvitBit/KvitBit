import { DocumentId, type Locale, type PdfTemplate } from "@kvitbit/domain/contract";
import { Remote } from "@kvitbit/ui-port/api";
import { documentSingleLineTitle } from "@kvitbit/ui-port/format";
import type { DocumentDialog } from "@kvitbit/ui-port/view-models";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate, param } from "../../navigation/routes";
import { useTransfer } from "../../platform/transfer";
import { useApi } from "../../runtime/api-runtime";
import {
  Banner,
  type Choice,
  DocumentDetailSkeleton,
  RemoteView,
  Screen,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import {
  usePaymentMutation,
  useRequestMutation,
  useRequestOwner,
} from "../shared/request-mutation";
import { parseContactSnapshot } from "./codecs";
import { type DetailDialog, makeDetailActions, type RemovingPayment } from "./detail-actions";
import { DetailContent } from "./detail-content";
import { type DetailTab, useDetailRemotes } from "./detail-remotes";

export function DocumentDetailScreen() {
  const { workspace } = useWorkspace();
  const i18n = useI18n();
  const { t, locale } = i18n;
  const { run, store } = useApi();
  const requestOwner = useRequestOwner(workspace.id);
  const runMutation = useRequestMutation(workspace.id);
  const runPayment = usePaymentMutation(workspace.id);
  const transfer = useTransfer();
  const overlay = useOverlay();
  const params = useLocalSearchParams<{
    id?: string | string[];
    tab?: string | string[];
    dialog?: string | string[];
  }>();

  const documentId = Option.getOrNull(Schema.decodeUnknownOption(DocumentId)(param(params.id)));
  const [tab, setTab] = useState<DetailTab>(() => parseTab(param(params.tab)));
  const [activeDialog, setActiveDialog] = useState<DetailDialog>(() =>
    parseDialog(param(params.dialog)),
  );
  const [removingPayment, setRemovingPayment] = useState<RemovingPayment | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pdfTemplate, setPdfTemplate] = useState<PdfTemplate>("classic");
  const [pdfLanguage, setPdfLanguage] = useState<Locale>(locale);

  const remotes = useDetailRemotes({ workspaceId: workspace.id, documentId, tab });
  const { docRemote, paymentsRemote, reloadAll } = remotes;

  const tabChoices: ReadonlyArray<Choice<DetailTab>> = useMemo(
    () => [
      { value: "preview", label: t("documents.detail.tab.overview") },
      { value: "payments", label: t("documents.detail.tab.payments") },
      { value: "share", label: t("documents.share.title") },
      { value: "history", label: t("documents.detail.tab.history") },
    ],
    [t],
  );

  const reportError = useCallback(
    (message: string) => {
      setActionError(message);
      overlay.toast(message);
    },
    [overlay],
  );

  const handlers = makeDetailActions({
    workspace,
    i18n,
    run,
    store,
    requestOwner,
    runMutation,
    runPayment,
    transfer,
    overlay,
    setActiveDialog,
    setRemovingPayment,
    setBusyAction,
    setActionError,
    reportError,
    setDocument: docRemote.set,
    reloadDocument: docRemote.reload,
    reloadPayments: paymentsRemote.reload,
    pdfTemplate,
    pdfLanguage,
  });

  return (
    <Screen
      title={
        docRemote.state._tag === "Ready"
          ? documentSingleLineTitle({
              contactName: parseContactSnapshot(docRemote.state.value.contact).name,
              number: docRemote.state.value.number,
              draftLabel: t("documents.list.draftNumber"),
            })
          : t("documents.list.title")
      }
      back={() =>
        router.canGoBack()
          ? router.back()
          : navigate({ _tag: "Documents", ws: workspace.slug, query: {} }, { replace: true })
      }
      onRefresh={reloadAll}
      refreshing={Remote.isBusy(docRemote.state)}
    >
      {actionError !== null && <Banner text={actionError} />}
      <RemoteView
        state={docRemote.state}
        onRetry={docRemote.reload}
        loading={<DocumentDetailSkeleton label={t("common.state.loading")} />}
      >
        {(doc) => (
          <DetailContent
            doc={doc}
            workspace={workspace}
            i18n={i18n}
            remotes={remotes}
            handlers={handlers}
            tab={tab}
            tabChoices={tabChoices}
            setTab={setTab}
            busyAction={busyAction}
            dialogs={{ activeDialog, setActiveDialog, removingPayment, setRemovingPayment }}
            pdf={{ pdfTemplate, setPdfTemplate, pdfLanguage, setPdfLanguage }}
          />
        )}
      </RemoteView>
    </Screen>
  );
}

const parseTab = (value: string | undefined): DetailTab =>
  value === "payments" || value === "share" || value === "history" ? value : "preview";

const parseDialog = (value: string | undefined): DocumentDialog | null =>
  value === "issue" ||
  value === "payment" ||
  value === "send" ||
  value === "cancel" ||
  value === "correct"
    ? value
    : null;
