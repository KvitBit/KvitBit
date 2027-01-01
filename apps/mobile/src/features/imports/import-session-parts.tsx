import type { ImportSessionDetailsView } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import ArrowLeft from "lucide-react-native/icons/arrow-left";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import ChevronUp from "lucide-react-native/icons/chevron-up";
import Copy from "lucide-react-native/icons/copy";
import FileText from "lucide-react-native/icons/file-text";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import { Button, Icon, Text } from "../../ui";
import type { CopyFeedback } from "./use-import";

/** Standalone back header shown only when `ImportWizard` is rendered outside `SettingsScreen`. */
export function StandaloneBackBar({
  label,
  onBack,
}: {
  readonly label: string;
  readonly onBack: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onBack}
      className="min-h-12 flex-row items-center gap-3 self-start py-1 active:opacity-70"
    >
      <Icon icon={ArrowLeft} size={20} color="onSurface" />
      <Text variant="titleMedium">{label}</Text>
    </Pressable>
  );
}

/** Section divider block matching the hairline-separated layout of screens 01–09b. */
export function DividerBlock({
  children,
  topBorder = true,
}: {
  readonly children: ReactNode;
  readonly topBorder?: boolean | undefined;
}) {
  return (
    <View className={topBorder ? "gap-2 border-t border-outline-variant pt-4" : "gap-2"}>
      {children}
    </View>
  );
}

/** Accessible 48dp disclosure trigger with chevron and expanded state. */
export function DisclosureToggle({
  label,
  expanded,
  onPress,
  testID,
}: {
  readonly label: string;
  readonly expanded: boolean;
  readonly onPress: () => void;
  readonly testID?: string | undefined;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={onPress}
      className="min-h-12 flex-row items-center gap-1.5 self-start py-2 active:opacity-70"
    >
      <Text variant="labelLarge" color="primary">
        {label}
      </Text>
      <Icon icon={expanded ? ChevronUp : ChevronDown} size={18} color="primary" />
    </Pressable>
  );
}

/** Inline 48dp record link button (e.g. "Open invoice ↗", "View all payments ↗"). */
export function InlineRecordLink({
  label,
  onPress,
  testID,
}: {
  readonly label: string;
  readonly onPress: () => void;
  readonly testID?: string | undefined;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="link"
      onPress={onPress}
      className="min-h-12 flex-row items-center gap-1.5 self-start py-2 active:opacity-70"
    >
      <Text variant="labelLarge" color="primary">
        {label}
      </Text>
      <Icon icon={ArrowUpRight} size={16} color="primary" />
    </Pressable>
  );
}

/** Collapsible "Import details" / "Import details and options" block (files, support ref, abandon). */
export function ImportSessionDetailsSection({
  details,
  copyFeedback,
  onCopyReference,
  onAbandon,
  onSelectFile,
  disabled = false,
}: {
  readonly details: ImportSessionDetailsView;
  readonly copyFeedback: CopyFeedback;
  readonly onCopyReference: (reference: string) => void;
  readonly onAbandon?: (() => void) | undefined;
  readonly onSelectFile?: ((fileId: string) => void) | undefined;
  readonly disabled?: boolean | undefined;
}) {
  const [expanded, setExpanded] = useState<boolean>(false);

  return (
    <View className="border-t border-outline-variant pt-2">
      <DisclosureToggle
        testID="import-details-toggle"
        label={details.toggleLabel}
        expanded={expanded}
        onPress={() => setExpanded((open) => !open)}
      />
      {expanded && (
        <View className="gap-4 pb-2 pt-2">
          {details.files.length > 0 && (
            <View className="gap-2">
              {Arr.map(details.files, (file) => {
                const body = (
                  <View className="min-h-12 flex-row items-center gap-3 border-t border-outline-variant py-3">
                    <Icon icon={FileText} size={20} color="onSurfaceVariant" />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text variant="labelLarge">{file.name}</Text>
                      <Text variant="bodySmall" color={file.isError ? "error" : "onSurfaceVariant"}>
                        {file.statusText}
                      </Text>
                    </View>
                  </View>
                );
                if (file.isError && onSelectFile !== undefined) {
                  return (
                    <Pressable
                      key={file.id}
                      accessibilityRole="button"
                      onPress={() => onSelectFile(file.id)}
                      className="active:opacity-75"
                    >
                      {body}
                    </Pressable>
                  );
                }
                return <View key={file.id}>{body}</View>;
              })}
            </View>
          )}

          <View className="gap-2 border-t border-outline-variant pt-3">
            <Text variant="labelMedium" color="onSurfaceVariant">
              {details.referenceLabel}
            </Text>
            <Text variant="bodySmall" mono selectable>
              {details.reference}
            </Text>
            <Text variant="bodySmall" color="onSurfaceVariant">
              {details.referenceNote}
            </Text>
            <View className="self-start pt-1" accessibilityLiveRegion="polite">
              <Button
                kind="outlined"
                icon={Copy}
                label={copyFeedback === "copied" ? details.copiedLabel : details.copyLabel}
                onPress={() => onCopyReference(details.reference)}
              />
            </View>
          </View>

          {details.canAbandon && details.abandonLabel !== null && onAbandon !== undefined && (
            <View className="border-t border-outline-variant pt-3">
              <Button
                kind="outlined"
                label={details.abandonLabel}
                disabled={disabled}
                onPress={onAbandon}
              />
            </View>
          )}
        </View>
      )}
    </View>
  );
}
