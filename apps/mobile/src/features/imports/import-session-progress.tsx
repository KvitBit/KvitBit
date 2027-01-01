import type {
  ImportRecordLinkTarget,
  ImportSessionProgressView,
} from "@kvitbit/ui-port/view-models";
import { View } from "react-native";
import { Button, LoadingIndicator, Text } from "../../ui";
import {
  DividerBlock,
  ImportSessionDetailsSection,
  InlineRecordLink,
} from "./import-session-parts";
import type { CopyFeedback } from "./use-import";

export function ImportSessionProgressScreen({
  view,
  copyFeedback,
  busy,
  onBackToImports,
  onCopyReference,
  onOpenRecord,
  onAbandon,
  onSelectFile,
}: {
  readonly view: ImportSessionProgressView;
  readonly copyFeedback: CopyFeedback;
  readonly busy: boolean;
  readonly onBackToImports: () => void;
  readonly onCopyReference: (reference: string) => void;
  readonly onOpenRecord: (target: ImportRecordLinkTarget) => void;
  readonly onAbandon: () => void;
  readonly onSelectFile: (fileId: string) => void;
}) {
  return (
    <View className="gap-4">
      <View className="gap-1.5" accessibilityLiveRegion="polite">
        <View className="flex-row items-center gap-3">
          {view.showSpinner && <LoadingIndicator />}
          <Text variant="headlineSmall" accessibilityRole="header" className="min-w-0 flex-1">
            {view.heading}
          </Text>
        </View>
        <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
          {view.summary}
        </Text>
      </View>

      {view.progressCard !== null && (
        <DividerBlock>
          <Text variant="titleMedium" accessibilityRole="header">
            {view.progressCard.heading}
          </Text>
          <View
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: 100, now: view.progressCard.percent }}
            className="my-1.5 h-1.5 w-full overflow-hidden rounded bg-outline-variant"
          >
            <View
              className="h-full rounded bg-primary"
              style={{ width: `${view.progressCard.percent}%` }}
            />
          </View>
          <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
            {view.progressCard.caption}
          </Text>
        </DividerBlock>
      )}

      {view.itemCard !== null && (
        <DividerBlock>
          <Text variant="titleMedium" accessibilityRole="header">
            {view.itemCard.heading}
          </Text>
          <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
            {view.itemCard.primaryLine}
          </Text>
          {view.itemCard.secondaryLine !== null && (
            <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
              {view.itemCard.secondaryLine}
            </Text>
          )}
          {view.itemCard.link !== null && (
            <InlineRecordLink
              label={view.itemCard.link.label}
              onPress={() => {
                if (view.itemCard?.link !== null && view.itemCard?.link !== undefined) {
                  onOpenRecord(view.itemCard.link.target);
                }
              }}
            />
          )}
        </DividerBlock>
      )}

      {view.checkStatusCard !== null && (
        <DividerBlock>
          <Text variant="titleMedium" accessibilityRole="header" numeric>
            {view.checkStatusCard.heading}
          </Text>
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {view.checkStatusCard.body}
          </Text>
        </DividerBlock>
      )}

      <DividerBlock>
        <Text variant="titleMedium" accessibilityRole="header">
          {view.asideHeading}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {view.asideBody}
        </Text>
        {view.asideNote !== null && (
          <Text variant="bodySmall" color="onSurfaceVariant">
            {view.asideNote}
          </Text>
        )}
        <View className="pt-2">
          <Button
            kind={view.backEmphasis === "primary" ? "filled" : "outlined"}
            label={view.backLabel}
            disabled={busy}
            onPress={onBackToImports}
          />
        </View>
      </DividerBlock>

      <ImportSessionDetailsSection
        details={view.details}
        copyFeedback={copyFeedback}
        onCopyReference={onCopyReference}
        onAbandon={view.details.canAbandon ? onAbandon : undefined}
        onSelectFile={onSelectFile}
        disabled={busy}
      />
    </View>
  );
}
