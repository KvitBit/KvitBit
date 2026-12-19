import {
  type ImportInspection,
  type ImportProvider,
  importCopy,
  importGuide,
  importProviders,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import FilePlus2 from "lucide-react-native/icons/file-plus-corner";
import FileText from "lucide-react-native/icons/file-text";
import ReceiptText from "lucide-react-native/icons/receipt-text";
import X from "lucide-react-native/icons/x";
import { Image, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { BackdropModal, Button, Card, Icon, IconButton, Section, Text } from "../../ui";
import { useInsetPadding } from "../../ui/safe-area";
import type { useImportWizard } from "./use-import";

export function ChooseImportProvider({
  choose,
}: {
  readonly choose: (provider: ImportProvider) => void;
}) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  return (
    <View className="gap-4">
      <Text variant="headlineSmall" accessibilityRole="header">
        {copy.choose}
      </Text>
      <View className="flex-row flex-wrap justify-between gap-y-2">
        {Arr.map(importProviders, (provider) => {
          const label = provider.id === "other" ? copy.other : provider.name;
          return (
            <Card
              key={provider.id}
              accessibilityLabel={label}
              onPress={() => choose(provider.id)}
              style={{ width: provider.id === "other" ? "100%" : "49%" }}
            >
              <View className="min-h-16 justify-center gap-2">
                <View className="size-10 items-center justify-center rounded-lg bg-surface-container">
                  {provider.favicon === null ? (
                    <Icon icon={ReceiptText} color="onSurfaceVariant" />
                  ) : (
                    <Image
                      source={{ uri: provider.favicon }}
                      resizeMode="contain"
                      className="size-7"
                    />
                  )}
                </View>
                <Text variant="labelLarge">{label}</Text>
              </View>
            </Card>
          );
        })}
      </View>
    </View>
  );
}

export function ImportUpload({
  provider,
  wizard,
}: {
  readonly provider: ImportProvider;
  readonly wizard: ReturnType<typeof useImportWizard>;
}) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  const title =
    provider === "other"
      ? copy.export
      : copy.exportFrom(
          Option.getOrUndefined(Arr.findFirst(importProviders, (item) => item.id === provider))
            ?.name ?? provider,
        );
  return (
    <View className="gap-4">
      <Text variant="headlineSmall" accessibilityRole="header">
        {title}
      </Text>
      <Section title={copy.instructions}>
        <Card>
          {Arr.map(importGuide(locale, provider), (instruction, index) => (
            <View key={instruction} className="flex-row items-start gap-3">
              <Text variant="labelLarge" color="primary">
                {index + 1}
              </Text>
              <Text variant="bodyMedium" className="flex-1">
                {instruction}
              </Text>
            </View>
          ))}
        </Card>
      </Section>
      <Section title={copy.upload}>
        <Card>
          {Arr.map(wizard.files, (file, index) => (
            <View key={file.uri} className="flex-row items-center gap-2">
              <Icon icon={FileText} color="onSurfaceVariant" />
              <Text variant="bodyMedium" className="flex-1">
                {file.name}
              </Text>
              <IconButton
                icon={X}
                label={`${copy.remove} ${file.name}`}
                disabled={wizard.busy !== null}
                onPress={() => wizard.remove(index)}
              />
            </View>
          ))}
          <Button
            kind="outlined"
            icon={FilePlus2}
            label={copy.addFiles}
            busy={wizard.busy === "pick"}
            disabled={wizard.busy !== null}
            onPress={wizard.addFiles}
          />
        </Card>
      </Section>
      <Button
        label={copy.continue}
        busy={wizard.busy === "inspect"}
        disabled={wizard.busy !== null || wizard.files.length === 0}
        onPress={() => wizard.inspect(provider)}
      />
      <Button
        kind="text"
        label={copy.back}
        disabled={wizard.busy !== null}
        onPress={wizard.restart}
      />
    </View>
  );
}

export function ImportLossyDialog({
  visible = true,
  onDismissed,
  provider,
  inspection,
  wizard,
}: {
  readonly visible?: boolean | undefined;
  readonly onDismissed?: (() => void) | undefined;
  readonly provider: ImportProvider;
  readonly inspection: ImportInspection;
  readonly wizard: ReturnType<typeof useImportWizard>;
}) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  const review = { provider, inspection };
  const canContinue =
    wizard.include.contacts || wizard.include.documents || wizard.include.expenses;
  const padding = useInsetPadding({ base: 16 });
  return (
    <BackdropModal
      visible={visible}
      onClose={() => wizard.back(provider)}
      onDismissed={onDismissed}
      backdropClassName="justify-center"
      backdropStyle={padding}
    >
      <Card>
        <Text variant="titleLarge" accessibilityRole="header">
          {copy.incomplete}
        </Text>
        <Text variant="bodyMedium">{copy.incompleteDetails}</Text>
        <Text variant="bodySmall" color="onSurfaceVariant">
          {Arr.join(
            Arr.map(inspection.lossyWarnings, (warning) => warning.fileName),
            ", ",
          )}
        </Text>
        <Button label={copy.useXml} onPress={() => wizard.replaceLossy(review)} />
        {canContinue && (
          <Button
            kind="outlined"
            label={copy.continueLossy}
            onPress={() => wizard.acceptLossy(review)}
          />
        )}
        <Button kind="text" label={copy.back} onPress={() => wizard.back(provider)} />
      </Card>
    </BackdropModal>
  );
}
