import {
  canDismissImportOutcome,
  canImportData,
  type ImportResult,
  type ImportSelection,
  type ImportStatusView,
  importCopy,
  isSkippedImportItem,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import Share2 from "lucide-react-native/icons/share-2";
import { useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useSession } from "../../session/session-provider";
import { Badge, Banner, Button, Card, LoadingIndicator, Text } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { ImportOutcome } from "./import-outcome";
import { ImportPreview } from "./import-preview";
import { ChooseImportProvider, ImportLossyDialog, ImportUpload } from "./import-upload";
import {
  canReturnToPreview,
  eligibleCorrectionPredecessor,
  importCategories,
  type OutcomeStep,
  useImportWizard,
} from "./use-import";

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

function Wizard() {
  const wizard = useImportWizard();
  return (
    <View className="gap-4">
      {wizard.error !== null && <Banner text={wizard.error} />}
      <WizardStep wizard={wizard} />
      <LossyDialogHost wizard={wizard} />
    </View>
  );
}

function WizardStep({ wizard }: { readonly wizard: ReturnType<typeof useImportWizard> }) {
  const { step } = wizard;
  switch (step.tag) {
    case "choose":
      return <ChooseImportProvider choose={wizard.choose} />;
    case "upload":
    case "lossy":
      return <ImportUpload provider={step.provider} wizard={wizard} />;
    case "preview":
      return (
        <ImportPreview provider={step.provider} inspection={step.inspection} wizard={wizard} />
      );
    case "importing":
      return <ImportProgress include={step.include} />;
    case "outcome":
      return <OutcomeStepView step={step} wizard={wizard} />;
    case "done":
      return <ImportDone result={step.result} wizard={wizard} />;
  }
}

function OutcomeStepView({
  step,
  wizard,
}: {
  readonly step: OutcomeStep;
  readonly wizard: ReturnType<typeof useImportWizard>;
}) {
  const predecessor =
    step.statusLookupError === null ? eligibleCorrectionPredecessor(step.status) : null;
  const provider = step.provider;
  const canStartCorrection = predecessor !== null && provider !== null;
  const onStartCorrection = () => {
    if (predecessor === null || provider === null) return;
    wizard.startCorrection(provider, predecessor, step.handle);
  };
  return (
    <ImportOutcome
      handle={step.handle}
      status={step.status}
      requestId={step.requestId}
      delivery={step.delivery}
      statusLookupError={step.statusLookupError}
      fallbackReason={step.fallbackReason}
      recovered={step.recovered}
      checking={wizard.busy === "status"}
      sharing={wizard.busy === "share"}
      copyFeedback={wizard.copyFeedback}
      canReturnToPreview={canReturnToPreview(step)}
      canStartCorrection={canStartCorrection}
      warnings={step.warnings}
      onCheckStatus={() => wizard.checkStatus(step)}
      onCopyReference={wizard.copyReference}
      onReturnToPreview={() => wizard.returnToPreview(step)}
      onStartCorrection={onStartCorrection}
      onShareWarnings={() => wizard.shareWarnings(step.warnings)}
      onDismiss={canDismissImportOutcome(step) ? () => wizard.dismissOutcome(step) : null}
    />
  );
}

function ImportProgress({ include }: { readonly include: ImportSelection }) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  return (
    <Card>
      <View className="flex-row items-center gap-3" accessibilityLiveRegion="polite">
        <LoadingIndicator />
        <Text variant="titleMedium">{copy.importing}</Text>
      </View>
      <View className="flex-row gap-1">
        {Arr.map(importCategories, (category) => (
          <View key={category} className="flex-1 gap-1">
            <View
              className={
                include[category] ? "h-1 rounded bg-primary" : "h-1 rounded bg-outline-variant"
              }
            />
            <Text variant="bodySmall" color="onSurfaceVariant">
              {copy[category]}
            </Text>
          </View>
        ))}
      </View>
    </Card>
  );
}

const noop = () => undefined;

const doneWarnings = (result: ImportResult): ImportResult["warnings"] =>
  result.outcome?.warnings !== undefined && result.outcome.warnings.length > 0
    ? result.outcome.warnings
    : result.warnings;

const hasReportableIssues = (
  outcome: ImportStatusView,
  warnings: ImportResult["warnings"],
): boolean => warnings.length > 0 || outcome.skipped > 0 || outcome.blocked > 0;

function ImportDone({
  result,
  wizard,
}: {
  readonly result: ImportResult;
  readonly wizard: ReturnType<typeof useImportWizard>;
}) {
  if (result.outcome !== undefined) {
    return <CanonicalImportDone result={result} outcome={result.outcome} wizard={wizard} />;
  }
  return <LegacyImportDone result={result} wizard={wizard} />;
}

function CanonicalImportDone({
  result,
  outcome,
  wizard,
}: {
  readonly result: ImportResult;
  readonly outcome: ImportStatusView;
  readonly wizard: ReturnType<typeof useImportWizard>;
}) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  const warnings = doneWarnings(result);
  const donePredecessor = hasReportableIssues(outcome, warnings)
    ? eligibleCorrectionPredecessor(outcome)
    : null;
  const onStartCorrection = () => {
    if (donePredecessor === null) return;
    wizard.startCorrection(result.provider, donePredecessor, null);
  };
  return (
    <ImportOutcome
      handle={null}
      status={outcome}
      requestId={null}
      delivery={null}
      statusLookupError={null}
      fallbackReason={null}
      recovered={false}
      checking={false}
      sharing={wizard.busy === "share"}
      copyFeedback={wizard.copyFeedback}
      canReturnToPreview={false}
      canStartCorrection={donePredecessor !== null}
      warnings={warnings}
      dismissLabel={copy.restart}
      onCheckStatus={noop}
      onCopyReference={wizard.copyReference}
      onReturnToPreview={noop}
      onStartCorrection={onStartCorrection}
      onShareWarnings={() => wizard.shareWarnings(warnings)}
      onDismiss={wizard.restart}
    />
  );
}

function LegacyImportDone({
  result,
  wizard,
}: {
  readonly result: ImportResult;
  readonly wizard: ReturnType<typeof useImportWizard>;
}) {
  const { locale } = useI18n();
  const { workspace } = useWorkspace();
  const copy = importCopy(locale);
  const skipped = Arr.filter(result.warnings, isSkippedImportItem).length;
  return (
    <View className="gap-4">
      <View className="flex-row items-center justify-between gap-2">
        <Text variant="headlineSmall" accessibilityRole="header">
          {copy.complete}
        </Text>
        <Badge label={copy.done} tone="success" />
      </View>
      <Card>
        <View className="flex-row flex-wrap gap-y-4">
          {Arr.map(importCategories, (category) => (
            <View key={category} className="w-1/2 gap-1">
              <Text variant="headlineSmall">{result[`${category}Imported`]}</Text>
              <Text variant="bodyMedium" color="onSurfaceVariant">
                {copy[category]}
              </Text>
            </View>
          ))}
        </View>
      </Card>
      {result.warnings.length > 0 && (
        <View className="gap-2">
          <Banner
            text={
              skipped > 0 ? `${copy.skipped(skipped)}. ${copy.addSkippedManually}` : copy.details
            }
            tone={skipped > 0 ? "warning" : "info"}
          />
          <Button
            kind="outlined"
            icon={Share2}
            label={copy.share}
            busy={wizard.busy === "share"}
            onPress={() => wizard.share(result)}
          />
        </View>
      )}
      <Button
        label={copy.invoices}
        icon={ArrowRight}
        onPress={() =>
          navigate({ _tag: "Documents", ws: workspace.slug, query: {} }, { replace: true })
        }
      />
      <Button label={copy.restart} kind="text" onPress={wizard.restart} />
    </View>
  );
}

function LossyDialogHost({ wizard }: { readonly wizard: ReturnType<typeof useImportWizard> }) {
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
