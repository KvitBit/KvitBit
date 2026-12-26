import type { ImportAbandonConfirmView } from "@kvitbit/ui-port/view-models";
import { View } from "react-native";
import { Button, Text } from "../../ui";
import { DividerBlock } from "./import-session-parts";

/** Screen 08b: Abandon confirmation. Never mentions deleting files. */
export function ImportSessionAbandonScreen({
  view,
  busy,
  blocked,
  onKeepOpen,
  onConfirmAbandon,
}: {
  readonly view: ImportAbandonConfirmView;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onKeepOpen: () => void;
  readonly onConfirmAbandon: () => void;
}) {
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
        <Text variant="titleMedium">{view.staysHeading}</Text>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {view.staysBody}
        </Text>
      </DividerBlock>

      {view.droppedHeading !== null && (
        <DividerBlock>
          <Text variant="titleMedium">{view.droppedHeading}</Text>
          {view.droppedBody !== null && (
            <Text variant="bodyMedium" color="onSurfaceVariant">
              {view.droppedBody}
            </Text>
          )}
        </DividerBlock>
      )}

      <DividerBlock>
        <Text variant="titleMedium">{view.cannotResumeHeading}</Text>
      </DividerBlock>

      <View className="gap-3 border-t border-outline-variant pt-4">
        <Button kind="outlined" label={view.keepOpenLabel} disabled={busy} onPress={onKeepOpen} />
        <Button
          kind="danger"
          label={view.confirmLabel}
          busy={busy}
          disabled={blocked}
          onPress={onConfirmAbandon}
        />
      </View>
    </View>
  );
}
