import type { ImportReplacePreview, ImportSessionView } from "@kvitbit/api-contract";
import {
  type FilePreviewGroupView,
  presentFileReplacement,
  type UnreadableFileIssue,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import FileText from "lucide-react-native/icons/file-text";
import { useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, Icon, Text } from "../../ui";
import type { PickedImportFile } from "./import-files";
import { DisclosureToggle, DividerBlock } from "./import-session-parts";

type ReplacePreviewValue = typeof ImportReplacePreview.Type;

function PreviewGroupRow({ group }: { readonly group: FilePreviewGroupView }) {
  const [expanded, setExpanded] = useState<boolean>(false);
  return (
    <View className="gap-1 border-t border-outline-variant py-3">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text variant="titleMedium">{group.title}</Text>
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {group.description}
          </Text>
        </View>
        {group.items.length > 0 && (
          <DisclosureToggle
            testID={`preview-group-${group.kind}`}
            label={group.viewItemsLabel}
            expanded={expanded}
            onPress={() => setExpanded((open) => !open)}
          />
        )}
      </View>
      {expanded && (
        <View className="gap-1.5 pt-2">
          {Arr.map(group.items, (item) => (
            <View key={item.key} className="border-t border-outline-variant pt-1.5">
              <Text variant="bodySmall" color="onSurfaceVariant" numeric>
                {item.line}
              </Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

/** Screens 06 (pick file), 06b (valid preview), and 06c (wrong/broken replacement file). */
export function ImportIssueFileScreen({
  issue,
  session,
  busyPreview,
  busyApply,
  blocked,
  onPickAndPreview,
  onApply,
}: {
  readonly issue: UnreadableFileIssue;
  readonly session: ImportSessionView;
  readonly busyPreview: boolean;
  readonly busyApply: boolean;
  readonly blocked: boolean;
  readonly onPickAndPreview: (
    onPicked: (file: PickedImportFile, preview: ReplacePreviewValue) => void,
  ) => void;
  readonly onApply: (file: PickedImportFile) => void;
}) {
  const { locale } = useI18n();
  const [selectedFile, setSelectedFile] = useState<PickedImportFile | null>(null);
  const [preview, setPreview] = useState<ReplacePreviewValue | null>(null);

  const view = presentFileReplacement({
    issue,
    session,
    locale,
    selectedFileName: selectedFile?.name ?? null,
    preview,
  });

  const handleChooseFile = () => {
    onPickAndPreview((file, nextPreview) => {
      setSelectedFile(file);
      setPreview(nextPreview);
    });
  };

  return (
    <View className="gap-4">
      <View className="gap-1">
        <Text variant="headlineSmall" accessibilityRole="header">
          {view.heading}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {view.subtitle}
        </Text>
      </View>

      {view.mode === "pick" && (
        <>
          <View>
            {Arr.map(view.files, (file) => (
              <View
                key={file.id}
                className="flex-row items-center gap-3 border-t border-outline-variant py-3.5"
              >
                <Icon icon={FileText} size={22} color="onSurfaceVariant" />
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text variant="titleSmall">{file.name}</Text>
                  <Text variant="bodySmall" color={file.isError ? "error" : "onSurfaceVariant"}>
                    {file.statusText}
                  </Text>
                </View>
              </View>
            ))}
          </View>
          <DividerBlock>
            <Text variant="titleMedium" accessibilityRole="header">
              {view.instructionsHeading}
            </Text>
            <Text variant="bodyMedium" color="onSurfaceVariant">
              {view.instructionsText}
            </Text>
            <View className="pt-2">
              <Button
                label={view.chooseFileLabel}
                busy={busyPreview}
                disabled={busyApply}
                onPress={handleChooseFile}
              />
            </View>
            <Text variant="bodySmall" color="onSurfaceVariant">
              {view.hintText}
            </Text>
          </DividerBlock>
        </>
      )}

      {view.mode === "wrong_file" && view.wrongFile !== null && (
        <>
          <View className="flex-row items-center gap-3 border-t border-outline-variant py-3.5">
            <Icon icon={FileText} size={22} color="onSurfaceVariant" />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text variant="titleSmall">{view.wrongFile.selectedFileName}</Text>
              <Text variant="bodySmall" color="error" accessibilityLiveRegion="polite">
                {view.wrongFile.errorText}
              </Text>
            </View>
          </View>
          <Text variant="bodySmall" color="onSurfaceVariant">
            {view.hintText}
          </Text>
          <DividerBlock>
            <Text variant="titleMedium" accessibilityRole="header">
              {view.instructionsHeading}
            </Text>
            <Text variant="bodyMedium" color="onSurfaceVariant">
              {view.instructionsText}
            </Text>
            <View className="pt-2">
              <Button
                label={view.chooseFileLabel}
                busy={busyPreview}
                disabled={busyApply}
                onPress={handleChooseFile}
              />
            </View>
          </DividerBlock>
        </>
      )}

      {view.mode === "preview" && view.preview !== null && (
        <>
          <View>
            {Arr.map(view.preview.groups, (group) => (
              <PreviewGroupRow key={group.kind} group={group} />
            ))}
          </View>
          <DividerBlock>
            <Text variant="titleMedium" accessibilityRole="header">
              {view.preview.asideHeading}
            </Text>
            <Text variant="bodyMedium" color="onSurfaceVariant">
              {view.preview.asideBody}
            </Text>
            <View className="gap-2 pt-2">
              <Button
                label={view.preview.confirmLabel}
                busy={busyApply}
                disabled={busyPreview || blocked || selectedFile === null}
                onPress={() => {
                  if (selectedFile !== null) onApply(selectedFile);
                }}
              />
              <Button
                kind="text"
                label={view.chooseFileLabel}
                disabled={busyPreview || busyApply}
                onPress={handleChooseFile}
              />
            </View>
          </DividerBlock>
        </>
      )}
    </View>
  );
}
