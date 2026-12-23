import type { ImportClosedSessionView } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { useState } from "react";
import { View } from "react-native";
import { Button, Text } from "../../ui";
import {
  DisclosureToggle,
  DividerBlock,
  ImportSessionDetailsSection,
} from "./import-session-parts";
import type { CopyFeedback } from "./use-import";

/** Screen 08c: Closed import (expired after 30 days or abandoned). */
export function ImportSessionClosedScreen({
  view,
  copyFeedback,
  onBackToImports,
  onStartAnother,
  onCopyReference,
}: {
  readonly view: ImportClosedSessionView;
  readonly copyFeedback: CopyFeedback;
  readonly onBackToImports: () => void;
  readonly onStartAnother: () => void;
  readonly onCopyReference: (reference: string) => void;
}) {
  const [showItems, setShowItems] = useState<boolean>(false);

  return (
    <View className="gap-4">
      <View className="gap-1">
        <Text variant="headlineSmall" accessibilityRole="header">
          {view.heading}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
          {view.subtitle}
        </Text>
      </View>

      <DividerBlock>
        <Text variant="titleMedium">{view.importedHeading}</Text>
        {view.importedBody !== null && (
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {view.importedBody}
          </Text>
        )}
      </DividerBlock>

      {view.notImportedHeading !== null && (
        <DividerBlock>
          <Text variant="titleMedium">{view.notImportedHeading}</Text>
          {view.notImportedBody !== null && (
            <Text variant="bodyMedium" color="onSurfaceVariant">
              {view.notImportedBody}
            </Text>
          )}
          {view.viewNotImportedLabel !== null && view.notImportedItems.length > 0 && (
            <View className="gap-1">
              <DisclosureToggle
                testID="closed-not-imported-toggle"
                label={view.viewNotImportedLabel}
                expanded={showItems}
                onPress={() => setShowItems((open) => !open)}
              />
              {showItems && (
                <View className="gap-2 pb-1">
                  {Arr.map(view.notImportedItems, (item) => (
                    <View key={item.key} className="border-t border-outline-variant pt-2">
                      <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
                        {item.line}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          )}
        </DividerBlock>
      )}

      <View className="gap-3 border-t border-outline-variant pt-4">
        <Button label={view.startAnotherLabel} onPress={onStartAnother} />
        <Button kind="outlined" label={view.backLabel} onPress={onBackToImports} />
      </View>

      <ImportSessionDetailsSection
        details={view.details}
        copyFeedback={copyFeedback}
        onCopyReference={onCopyReference}
      />
    </View>
  );
}
