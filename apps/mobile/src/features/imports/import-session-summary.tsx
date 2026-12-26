import type { ImportRecordLinkTarget, ImportSummaryView } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { View } from "react-native";
import { Button, Text } from "../../ui";
import { ImportSessionDetailsSection, InlineRecordLink } from "./import-session-parts";
import type { CopyFeedback } from "./use-import";

/** Screens 09 (all added) and 09b (added + not-added list with record links). */
export function ImportSessionSummaryScreen({
  view,
  copyFeedback,
  onGoToInvoices,
  onImportMore,
  onOpenRecord,
  onCopyReference,
}: {
  readonly view: ImportSummaryView;
  readonly copyFeedback: CopyFeedback;
  readonly onGoToInvoices: () => void;
  readonly onImportMore: () => void;
  readonly onOpenRecord: (target: ImportRecordLinkTarget) => void;
  readonly onCopyReference: (reference: string) => void;
}) {
  return (
    <View className="gap-4">
      <View className="gap-1">
        <Text variant="headlineSmall" accessibilityRole="header">
          {view.heading}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
          {view.summaryLine}
        </Text>
      </View>

      <View className="gap-2">
        {view.addedHeading !== null && (
          <Text variant="titleMedium" accessibilityRole="header">
            {view.addedHeading}
          </Text>
        )}
        <View className="border-b border-outline-variant">
          {Arr.map(view.counts, (row) => (
            <View
              key={row.kind}
              className="flex-row items-center justify-between gap-4 border-t border-outline-variant py-3"
            >
              <Text variant="bodyLarge">{row.label}</Text>
              <Text variant="titleMedium" numeric>
                {row.added}
              </Text>
            </View>
          ))}
        </View>
      </View>

      {view.notAdded.length > 0 && (
        <View className="gap-2 pt-2">
          {view.notAddedHeading !== null && (
            <Text variant="titleMedium" accessibilityRole="header">
              {view.notAddedHeading}
            </Text>
          )}
          {Arr.map(view.notAdded, (entry) => (
            <View key={entry.key} className="gap-1 border-t border-outline-variant py-3">
              <Text variant="titleSmall">{entry.title}</Text>
              <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
                {entry.subtitle}
              </Text>
              {entry.linkLabel !== null && entry.linkTarget !== null && (
                <InlineRecordLink
                  label={entry.linkLabel}
                  onPress={() => {
                    if (entry.linkTarget !== null) onOpenRecord(entry.linkTarget);
                  }}
                />
              )}
            </View>
          ))}
        </View>
      )}

      <View className="gap-3 pt-2">
        <Button label={view.goToInvoicesLabel} onPress={onGoToInvoices} />
        <Button kind="outlined" label={view.importMoreLabel} onPress={onImportMore} />
      </View>

      <ImportSessionDetailsSection
        details={view.details}
        copyFeedback={copyFeedback}
        onCopyReference={onCopyReference}
      />
    </View>
  );
}
