import type { DeliveryObservation } from "@kvitbit/ui-port/api";
import {
  describeImportOutcome,
  type ImportOutcomeView,
  type ImportResult,
  type ImportStatusLookupError,
  type ImportStatusView,
  importCopy,
  importOutcomeCopy,
  isSkippedImportItem,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import Copy from "lucide-react-native/icons/copy";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import Share2 from "lucide-react-native/icons/share-2";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { Badge, type BadgeTone, Banner, Button, Card, Text } from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";

const mobileBadgeTone = (tone: ImportOutcomeView["badgeTone"]): BadgeTone => {
  switch (tone) {
    case "success":
      return "success";
    case "error":
      return "danger";
    case "warning":
      return "warning";
    case "info":
      return "info";
  }
};

export function ImportReferenceCard({
  reference,
  attemptId,
  copyFeedback,
  onCopy,
}: {
  readonly reference: string;
  readonly attemptId?: string | null | undefined;
  readonly copyFeedback: "idle" | "copied" | "failed";
  readonly onCopy: (reference: string) => void;
}) {
  const { locale } = useI18n();
  const copy = importOutcomeCopy(locale);
  const feedbackText = {
    idle: null,
    copied: copy.copiedReference,
    failed: copy.copyFailed,
  }[copyFeedback];
  return (
    <Card>
      <View className="gap-2">
        <Text variant="labelMedium" color="onSurfaceVariant">
          {copy.referenceLabel}
        </Text>
        <Text variant="bodyMedium" selectable>
          {reference}
        </Text>
        {attemptId !== undefined && attemptId !== null && (
          <Text variant="bodySmall" color="onSurfaceVariant" selectable>
            {`${copy.attemptLabel}: ${attemptId}`}
          </Text>
        )}
        <View className="flex-row items-center gap-3">
          <Button
            kind="outlined"
            icon={Copy}
            label={copy.copyReference}
            onPress={() => onCopy(reference)}
          />
          {feedbackText !== null && (
            <View accessibilityLiveRegion="polite">
              <Text variant="bodySmall" color="onSurfaceVariant">
                {feedbackText}
              </Text>
            </View>
          )}
        </View>
      </View>
    </Card>
  );
}

export interface MobileOutcomeProps {
  readonly handle: string | null;
  readonly status: ImportStatusView | null;
  readonly requestId: string | null;
  readonly delivery: DeliveryObservation | null;
  readonly statusLookupError: ImportStatusLookupError | null;
  readonly fallbackReason: string | null;
  readonly recovered: boolean;
  readonly checking: boolean;
  readonly sharing: boolean;
  readonly copyFeedback: "idle" | "copied" | "failed";
  readonly canReturnToPreview: boolean;
  readonly canStartCorrection: boolean;
  readonly warnings: ImportResult["warnings"];
  readonly dismissLabel?: string;
  readonly onCheckStatus: () => void;
  readonly onCopyReference: (reference: string) => void;
  readonly onReturnToPreview: () => void;
  readonly onStartCorrection: () => void;
  readonly onShareWarnings: () => void;
  readonly onDismiss: (() => void) | null;
}

export function ImportOutcome(props: MobileOutcomeProps) {
  const { locale } = useI18n();
  const { workspace } = useWorkspace();
  const copy = importCopy(locale);
  const outcomeCopy = importOutcomeCopy(locale);
  const view = describeImportOutcome(
    {
      canDismiss: props.onDismiss !== null,
      canReturnToPreview: props.canReturnToPreview,
      status: props.status,
      handle: props.handle,
      requestId: props.requestId,
      delivery: props.delivery,
      statusLookupError: props.statusLookupError,
      fallbackReason: props.fallbackReason,
      recovered: props.recovered,
    },
    locale,
  );
  const detailRows = Arr.filter(
    [
      [outcomeCopy.reasonLabel, view.reasonText],
      [outcomeCopy.operationLabel, view.operationText],
      [outcomeCopy.lastConfirmedLabel, view.lastConfirmedText],
      [outcomeCopy.deliveryLabel, view.deliveryText],
    ] as const,
    (entry): entry is readonly [string, string] => entry[1] !== null,
  );
  const skipped = Arr.filter(props.warnings, isSkippedImportItem).length;
  const showInvoices =
    props.statusLookupError !== "forbidden" &&
    ((props.status?.committed ?? 0) > 0 || props.status?.state === "completed");

  return (
    <View className="gap-4">
      <View className="flex-row items-center justify-between gap-2">
        <Text variant="headlineSmall" accessibilityRole="header" className="flex-1">
          {view.title}
        </Text>
        <Badge label={view.badgeLabel} tone={mobileBadgeTone(view.badgeTone)} />
      </View>
      {view.recoveredNotice !== null && <Banner text={view.recoveredNotice} tone="info" />}
      {view.uncertaintyText !== null && <Banner text={view.uncertaintyText} tone="warning" />}
      {view.lookupErrorText !== null && <Banner text={view.lookupErrorText} tone="error" />}
      {view.counts.length > 0 && (
        <Card>
          <View className="flex-row flex-wrap gap-y-4">
            {Arr.map(view.counts, (item) => (
              <View key={item.key} className="w-1/2 gap-1">
                <Text variant="headlineSmall">{item.count}</Text>
                <Text variant="bodySmall" color="onSurfaceVariant">
                  {item.label}
                </Text>
              </View>
            ))}
          </View>
        </Card>
      )}
      {detailRows.length > 0 && (
        <Card>
          <View className="gap-2">
            {Arr.map(detailRows, ([label, value]) => (
              <View key={label} className="gap-0.5">
                <Text variant="labelMedium" color="onSurfaceVariant">
                  {label}
                </Text>
                <Text variant="bodyMedium">{value}</Text>
              </View>
            ))}
          </View>
        </Card>
      )}
      <Card>
        <View className="gap-1">
          <Text variant="labelLarge">{outcomeCopy.actionLabel}</Text>
          <Text variant="bodyMedium">{view.actionText}</Text>
          {view.showSupportNote && (
            <Text variant="bodySmall" color="onSurfaceVariant">
              {outcomeCopy.noExportUploadNotice}
            </Text>
          )}
        </View>
      </Card>
      {view.reference !== null && (
        <ImportReferenceCard
          reference={view.reference}
          attemptId={view.attemptId}
          copyFeedback={props.copyFeedback}
          onCopy={props.onCopyReference}
        />
      )}
      {props.warnings.length > 0 && (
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
            busy={props.sharing}
            onPress={props.onShareWarnings}
          />
        </View>
      )}
      {view.canCheckStatus && (
        <Button
          icon={RefreshCw}
          label={props.checking ? outcomeCopy.checkingStatus : outcomeCopy.checkStatus}
          busy={props.checking}
          onPress={props.onCheckStatus}
        />
      )}
      {showInvoices && (
        <Button
          kind={view.canCheckStatus ? "outlined" : "filled"}
          label={copy.invoices}
          icon={ArrowRight}
          onPress={() =>
            navigate({ _tag: "Documents", ws: workspace.slug, query: {} }, { replace: true })
          }
        />
      )}
      {props.canStartCorrection && (
        <Button
          kind="outlined"
          label={outcomeCopy.startCorrection}
          onPress={props.onStartCorrection}
        />
      )}
      {props.canReturnToPreview && (
        <Button
          kind="outlined"
          label={outcomeCopy.backToPreview}
          onPress={props.onReturnToPreview}
        />
      )}
      {props.onDismiss !== null && (
        <Button
          kind="text"
          label={props.dismissLabel ?? outcomeCopy.dismiss}
          onPress={props.onDismiss}
        />
      )}
    </View>
  );
}
