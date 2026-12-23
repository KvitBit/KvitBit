import type { ImportSessionView } from "@kvitbit/api-contract";
import {
  canImportData,
  findImportIssue,
  type ImportSessionIssue,
  importSessionCopy,
  presentAbandonConfirmation,
  presentImportSessionScreen,
} from "@kvitbit/ui-port/view-models";
import { useEffect, useState } from "react";
import { BackHandler, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useSession } from "../../session/session-provider";
import { Banner } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { useScreenHeaderOverride } from "../shared/screen-header-override";
import { ImportIssueCompareScreen } from "./import-issue-compare";
import { ImportIssueFieldScreen } from "./import-issue-field";
import { ImportIssueFileScreen } from "./import-issue-file";
import { ImportIssuePaymentScreen } from "./import-issue-payment";
import { ImportIssueSavedNumberScreen } from "./import-issue-saved-number";
import { ImportIssueUnsupportedScreen } from "./import-issue-unsupported";
import { ImportPreview } from "./import-preview";
import { ImportSessionAbandonScreen } from "./import-session-abandon";
import { fileIssueForReplacement, openRecordTarget } from "./import-session-api";
import { ImportSessionClosedScreen } from "./import-session-closed";
import { ImportPaymentFocusScreen, ImportSessionOverviewScreen } from "./import-session-overview";
import { StandaloneBackBar } from "./import-session-parts";
import { ImportSessionProgressScreen } from "./import-session-progress";
import { ImportSessionSummaryScreen } from "./import-session-summary";
import { ChooseImportProvider, ImportLossyDialog, ImportUpload } from "./import-upload";
import { type ImportStep, type ImportWizardController, useImportWizard } from "./use-import";

export function ImportWizard() {
  const { workspace } = useWorkspace();
  const { state: session } = useSession();
  const { t } = useI18n();
  const userId = session.status === "signed-in" ? session.user.id : null;
  return canImportData(workspace.role) && !workspace.closed ? (
    <Wizard key={`${userId ?? ""}:${workspace.id}`} />
  ) : (
    <Banner text={t("common.state.readOnlyHint")} tone="info" />
  );
}

const headerTitleForStep = (
  step: ImportStep,
  copy: ReturnType<typeof importSessionCopy>,
): string | null => {
  if (step.tag === "choose") return null;
  if (step.tag === "session" && step.view.kind !== "root") return copy.backToIssues;
  return copy.header;
};

function Wizard() {
  const wizard = useImportWizard();
  const { locale } = useI18n();
  const copy = importSessionCopy(locale);
  const title = headerTitleForStep(wizard.step, copy);

  const hosted = useScreenHeaderOverride(
    title === null ? null : { title, onBack: () => wizard.goBack() },
  );

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => wizard.goBack());
    return () => subscription.remove();
  }, [wizard]);

  const activeSessionId = wizard.step.tag === "session" ? wizard.step.session.id : null;
  const reloadLabel =
    wizard.error?.shouldReload === true && activeSessionId !== null
      ? wizard.error.reloadLabel
      : null;

  return (
    <View className="gap-4">
      {!hosted && title !== null && (
        <StandaloneBackBar label={title} onBack={() => wizard.goBack()} />
      )}
      {wizard.error !== null &&
        (reloadLabel !== null && activeSessionId !== null ? (
          <Banner
            text={wizard.error.message}
            tone="error"
            action={{
              label: reloadLabel,
              onPress: () => {
                wizard.reloadSession(activeSessionId);
              },
            }}
          />
        ) : (
          <Banner text={wizard.error.message} tone="error" />
        ))}
      <WizardStep wizard={wizard} />
      <LossyDialogHost wizard={wizard} />
    </View>
  );
}

function WizardStep({ wizard }: { readonly wizard: ImportWizardController }) {
  const { step } = wizard;
  switch (step.tag) {
    case "choose":
      return (
        <ChooseImportProvider
          choose={wizard.choose}
          sessions={wizard.sessions}
          busy={wizard.busy !== null}
          onOpenSession={wizard.openSession}
        />
      );
    case "upload":
    case "lossy":
      return <ImportUpload provider={step.provider} wizard={wizard} />;
    case "preview":
      return (
        <ImportPreview provider={step.provider} inspection={step.inspection} wizard={wizard} />
      );
    case "session":
      return <SessionStepView session={step.session} view={step.view} wizard={wizard} />;
  }
}

function SessionStepView({
  session,
  view,
  wizard,
}: {
  readonly session: ImportSessionView;
  readonly view: Extract<ImportStep, { readonly tag: "session" }>["view"];
  readonly wizard: ImportWizardController;
}) {
  const { locale } = useI18n();
  const { workspace } = useWorkspace();

  if (view.kind === "abandon") {
    return (
      <ImportSessionAbandonScreen
        view={presentAbandonConfirmation({ session, locale })}
        busy={wizard.busy === "abandon"}
        blocked={wizard.resolveBlocked}
        onKeepOpen={wizard.backToSessionRoot}
        onConfirmAbandon={() => wizard.abandonSession(session)}
      />
    );
  }

  if (view.kind === "replace_file") {
    const fileIssue = fileIssueForReplacement({ session, fileId: view.fileId });
    if (fileIssue !== null) {
      return (
        <ImportIssueFileScreen
          key={`file:${view.fileId}`}
          issue={fileIssue}
          session={session}
          busyPreview={wizard.busy === "replace_preview"}
          busyApply={wizard.busy === "replace_apply"}
          blocked={wizard.resolveBlocked}
          onPickAndPreview={(onPicked) =>
            wizard.pickAndPreviewReplacement(session, view.fileId, onPicked)
          }
          onApply={(file) => wizard.applyReplacement(session, view.fileId, file)}
        />
      );
    }
  }

  if (view.kind === "issue") {
    const issue = findImportIssue({ session, issueId: view.issueId });
    if (issue !== null) {
      return (
        <SessionIssueView key={view.issueId} session={session} issue={issue} wizard={wizard} />
      );
    }
  }

  return (
    <SessionRootView
      session={session}
      wizard={wizard}
      onOpenRecord={(target) => openRecordTarget({ ws: workspace.slug, target })}
    />
  );
}

function SessionRootView({
  session,
  wizard,
  onOpenRecord,
}: {
  readonly session: ImportSessionView;
  readonly wizard: ImportWizardController;
  readonly onOpenRecord: (target: Parameters<typeof openRecordTarget>[0]["target"]) => void;
}) {
  const { locale } = useI18n();
  const { workspace } = useWorkspace();
  const screen = presentImportSessionScreen({
    session,
    locale,
    online: wizard.online,
    resumedItem: wizard.resumedItem,
  });

  switch (screen._tag) {
    case "Progress":
      return (
        <ImportSessionProgressScreen
          view={screen.view}
          copyFeedback={wizard.copyFeedback}
          busy={wizard.busy !== null}
          onBackToImports={() => wizard.leaveSession(session)}
          onCopyReference={wizard.copyReference}
          onOpenRecord={onOpenRecord}
          onAbandon={wizard.openAbandon}
          onSelectFile={(fileId) => wizard.openFileReplacement(fileId)}
        />
      );
    case "Overview": {
      const single = session.open.length === 1 ? session.open[0] : undefined;
      if (wizard.cameFromChecking && single?._tag === "AmbiguousPayment") {
        return (
          <ImportPaymentFocusScreen
            session={session}
            issue={single}
            overview={screen.view}
            copyFeedback={wizard.copyFeedback}
            busy={wizard.busy !== null}
            onCompare={() => wizard.openIssue(single.item.key)}
            onDecideLater={() => wizard.leaveSession(session)}
            onCopyReference={wizard.copyReference}
            onAbandon={wizard.openAbandon}
            onSelectFile={(fileId) => wizard.openFileReplacement(fileId)}
          />
        );
      }
      return (
        <ImportSessionOverviewScreen
          view={screen.view}
          copyFeedback={wizard.copyFeedback}
          busy={wizard.busy !== null}
          onOpenIssue={wizard.openIssue}
          onCopyReference={wizard.copyReference}
          onAbandon={wizard.openAbandon}
          onSelectFile={(fileId) => wizard.openFileReplacement(fileId)}
        />
      );
    }
    case "Closed":
      return (
        <ImportSessionClosedScreen
          view={screen.view}
          copyFeedback={wizard.copyFeedback}
          onBackToImports={() => wizard.leaveSession(session)}
          onStartAnother={() => wizard.leaveSession(session)}
          onCopyReference={wizard.copyReference}
        />
      );
    case "Summary":
      return (
        <ImportSessionSummaryScreen
          view={screen.view}
          copyFeedback={wizard.copyFeedback}
          onGoToInvoices={() =>
            navigate({ _tag: "Documents", ws: workspace.slug, query: {} }, { replace: true })
          }
          onImportMore={() => wizard.leaveSession(session)}
          onOpenRecord={onOpenRecord}
          onCopyReference={wizard.copyReference}
        />
      );
  }
}

function SessionIssueView({
  session,
  issue,
  wizard,
}: {
  readonly session: ImportSessionView;
  readonly issue: ImportSessionIssue;
  readonly wizard: ImportWizardController;
}) {
  const { workspace } = useWorkspace();
  const busyResolve = wizard.busy === "resolve";
  const onOpenRecord = (target: Parameters<typeof openRecordTarget>[0]["target"]) =>
    openRecordTarget({ ws: workspace.slug, target });

  switch (issue._tag) {
    case "NumberTaken":
    case "PossibleDuplicate":
      return (
        <ImportIssueCompareScreen
          sessionId={session.id}
          issue={issue}
          provider={session.provider}
          busy={busyResolve}
          blocked={wizard.resolveBlocked}
          onCheck={wizard.checkResolutions}
          onResolve={(resolutions, action) => wizard.resolveIssues(session, resolutions, action)}
          registerSubBack={wizard.registerSubBack}
        />
      );
    case "SavedWithDifferentNumber":
      return (
        <ImportIssueSavedNumberScreen
          sessionId={session.id}
          issue={issue}
          provider={session.provider}
          busy={busyResolve}
          blocked={wizard.resolveBlocked}
          onCheck={wizard.checkResolutions}
          onResolve={(resolutions) => wizard.resolveIssues(session, resolutions)}
          onDecideLater={wizard.backToSessionRoot}
          onOpenRecord={onOpenRecord}
          registerSubBack={wizard.registerSubBack}
        />
      );
    case "AmbiguousPayment":
      return (
        <ImportIssuePaymentScreen
          issue={issue}
          provider={session.provider}
          busy={busyResolve}
          blocked={wizard.resolveBlocked}
          onResolve={(resolutions) => wizard.resolveIssues(session, resolutions)}
          onDecideLater={wizard.backToSessionRoot}
          onOpenRecord={onOpenRecord}
        />
      );
    case "InvalidField":
      return (
        <ImportIssueFieldScreen
          sessionId={session.id}
          issue={issue}
          provider={session.provider}
          busy={busyResolve}
          blocked={wizard.resolveBlocked}
          onCheck={wizard.checkResolutions}
          onResolve={(resolutions) => wizard.resolveIssues(session, resolutions)}
          registerSubBack={wizard.registerSubBack}
        />
      );
    case "Unsupported":
      return (
        <ImportIssueUnsupportedScreen
          issue={issue}
          busy={busyResolve}
          blocked={wizard.resolveBlocked}
          onSkip={(resolutions) => wizard.resolveIssues(session, resolutions)}
          onReplaceFile={(fileId) => wizard.openFileReplacement(fileId, issue.item.key)}
          onDecideLater={wizard.backToSessionRoot}
        />
      );
    case "UnreadableFile":
      return (
        <ImportIssueFileScreen
          issue={issue}
          session={session}
          busyPreview={wizard.busy === "replace_preview"}
          busyApply={wizard.busy === "replace_apply"}
          blocked={wizard.resolveBlocked}
          onPickAndPreview={(onPicked) =>
            wizard.pickAndPreviewReplacement(session, issue.fileId, onPicked)
          }
          onApply={(file) => wizard.applyReplacement(session, issue.fileId, file)}
        />
      );
  }
}

function LossyDialogHost({ wizard }: { readonly wizard: ImportWizardController }) {
  const { step } = wizard;
  const activeLossy =
    step.tag === "lossy" ? { provider: step.provider, inspection: step.inspection } : null;
  const [rendered, setRendered] = useState(activeLossy);
  if (
    activeLossy !== null &&
    (rendered === null ||
      rendered.provider !== activeLossy.provider ||
      rendered.inspection !== activeLossy.inspection)
  ) {
    setRendered(activeLossy);
  }
  const shown = activeLossy ?? rendered;
  if (shown === null) return null;
  return (
    <ImportLossyDialog
      visible={activeLossy !== null}
      onDismissed={() => setRendered(null)}
      provider={shown.provider}
      inspection={shown.inspection}
      wizard={wizard}
    />
  );
}
