import type { ImportResolution } from "@kvitbit/api-contract";
import {
  buildSkipResolution,
  presentUnsupportedIssue,
  type UnsupportedIssue,
} from "@kvitbit/ui-port/view-models";
import type * as Arr from "effect/Array";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, Text } from "../../ui";
import { DividerBlock } from "./import-session-parts";

/** Unsupported item screen: skip the item (and its dependents) or replace its source file. */
export function ImportIssueUnsupportedScreen({
  issue,
  busy,
  blocked,
  onSkip,
  onReplaceFile,
  onDecideLater,
}: {
  readonly issue: UnsupportedIssue;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onSkip: (resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>) => void;
  readonly onReplaceFile: (fileId: string) => void;
  readonly onDecideLater: () => void;
}) {
  const { locale } = useI18n();
  const view = presentUnsupportedIssue({ issue, locale });

  return (
    <View className="gap-4">
      <View className="gap-1">
        <Text variant="headlineSmall" accessibilityRole="header">
          {view.heading}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {view.reasonText}
        </Text>
      </View>

      <DividerBlock>
        <Text variant="titleMedium" numeric>
          {view.item.line}
        </Text>
        {view.dependentsText !== null && (
          <Text variant="bodySmall" color="onSurfaceVariant">
            {view.dependentsText}
          </Text>
        )}
      </DividerBlock>

      <DividerBlock>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {view.body}
        </Text>
        <View className="gap-2 pt-2">
          {view.canReplaceFile && view.fileId !== null && (
            <Button
              label={view.replaceFileLabel}
              disabled={busy}
              onPress={() => {
                if (view.fileId !== null) onReplaceFile(view.fileId);
              }}
            />
          )}
          <Button
            kind={view.canReplaceFile ? "outlined" : "filled"}
            label={view.skipLabel}
            busy={busy}
            disabled={blocked}
            onPress={() => onSkip([buildSkipResolution(issue.item.key)])}
          />
          <Button kind="text" label={view.laterLabel} disabled={busy} onPress={onDecideLater} />
        </View>
      </DividerBlock>
    </View>
  );
}
