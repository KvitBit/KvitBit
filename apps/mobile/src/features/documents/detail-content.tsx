import type { DocumentView, WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import { View } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import { Banner, type Choice, SegmentedChoice } from "../../ui";
import { type DocumentActionFlags, documentActions } from "./badges";
import {
  type ContactSnapshotView,
  type LineItemView,
  parseContactSnapshot,
  parseLineView,
} from "./codecs";
import type { DetailActions } from "./detail-actions";
import { type DetailDialogState, DetailDialogs } from "./detail-dialogs";
import { DetailHistory } from "./detail-history";
import { DetailOverview, type DetailPdfOptions } from "./detail-overview";
import { DetailPayments } from "./detail-payments";
import type { DetailRemotes, DetailTab } from "./detail-remotes";
import { DetailShare } from "./detail-share";
import { DetailSummary } from "./detail-summary";

interface DetailContentProps {
  readonly doc: DocumentView;
  readonly workspace: WorkspaceSummary;
  readonly i18n: I18n;
  readonly remotes: DetailRemotes;
  readonly handlers: DetailActions;
  readonly tab: DetailTab;
  readonly tabChoices: ReadonlyArray<Choice<DetailTab>>;
  readonly setTab: (tab: DetailTab) => void;
  readonly busyAction: string | null;
  readonly dialogs: DetailDialogState;
  readonly pdf: DetailPdfOptions;
}

export function DetailContent(props: DetailContentProps) {
  const { doc, workspace, i18n, remotes, handlers, tab, tabChoices, setTab, busyAction, dialogs } =
    props;
  const { t, locale } = i18n;
  const flags = documentActions(doc, workspace.role);
  const contact = parseContactSnapshot(doc.contact);
  const lines = Arr.map(doc.lines, parseLineView);
  const numberLabel = doc.number ?? t("documents.list.draftNumber");

  return (
    <View className="gap-4">
      <DetailSummary doc={doc} i18n={i18n} numberLabel={numberLabel} contactName={contact.name} />
      {doc.locked ? <Banner tone="info" text={t("documents.editor.locked")} /> : null}
      <SegmentedChoice value={tab} choices={tabChoices} onChange={setTab} />
      <DetailTabContent
        props={props}
        flags={flags}
        contact={contact}
        lines={lines}
        numberLabel={numberLabel}
      />
      <DetailDialogs
        doc={doc}
        workspace={workspace}
        locale={locale}
        numberLabel={numberLabel}
        contact={contact}
        lines={lines}
        handlers={handlers}
        paymentsRemote={remotes.paymentsRemote}
        busyAction={busyAction}
        dialogs={dialogs}
      />
    </View>
  );
}

interface TabContentProps {
  readonly props: DetailContentProps;
  readonly flags: DocumentActionFlags;
  readonly contact: ContactSnapshotView;
  readonly lines: ReadonlyArray<LineItemView>;
  readonly numberLabel: string;
}

function DetailTabContent({ props, flags, contact, lines, numberLabel }: TabContentProps) {
  const { doc, workspace, i18n, remotes, handlers, tab, busyAction, dialogs, pdf } = props;
  switch (tab) {
    case "preview":
      return (
        <DetailOverview
          doc={doc}
          i18n={i18n}
          workspaceSlug={workspace.slug}
          contact={contact}
          lines={lines}
          flags={flags}
          handlers={handlers}
          busyAction={busyAction}
          setActiveDialog={dialogs.setActiveDialog}
          pdf={pdf}
        />
      );
    case "payments":
      return (
        <DetailPayments
          doc={doc}
          i18n={i18n}
          workspaceSlug={workspace.slug}
          canRecordPayment={flags.canRecordPayment}
          canRemovePayment={flags.canRemovePayment}
          paymentsRemote={remotes.paymentsRemote}
          openPaymentDialog={() => dialogs.setActiveDialog("payment")}
          setRemovingPayment={dialogs.setRemovingPayment}
        />
      );
    case "share":
      return (
        <DetailShare
          doc={doc}
          i18n={i18n}
          numberLabel={numberLabel}
          canManageShareLink={flags.canManageShareLink}
          handlers={handlers}
          busyAction={busyAction}
          shareViewsRemote={remotes.shareViewsRemote}
        />
      );
    case "history":
      return <DetailHistory i18n={i18n} historyRemote={remotes.historyRemote} />;
  }
}
