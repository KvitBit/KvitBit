import {
  hasSelectedImportItems,
  type ImportInspection,
  type ImportProvider,
  type ImportSessionSummaryValue,
  importCopy,
  importGuide,
  importProviders,
  importSessionCopy,
  presentImportSessionListRow,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import FilePlus2 from "lucide-react-native/icons/file-plus-corner";
import FileText from "lucide-react-native/icons/file-text";
import ReceiptText from "lucide-react-native/icons/receipt-text";
import X from "lucide-react-native/icons/x";
import { Pressable, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { BackdropModal, Button, Card, Icon, IconButton, Section, Text } from "../../ui";
import { useInsetPadding } from "../../ui/safe-area";
import type { ImportWizardController } from "./use-import";

function ProviderIcon({ monogram }: { readonly monogram: string | null }) {
  return (
    <View className="size-10 shrink-0 items-center justify-center rounded-lg bg-surface-container">
      {monogram === null ? (
        <Icon icon={ReceiptText} color="onSurfaceVariant" />
      ) : (
        <Text variant="labelMedium" color="onSurface">
          {monogram}
        </Text>
      )}
    </View>
  );
}

function OpenImportsList({
  sessions,
  busy,
  onOpen,
}: {
  readonly sessions: readonly ImportSessionSummaryValue[];
  readonly busy: boolean;
  readonly onOpen: (sessionId: string) => void;
}) {
  const { locale } = useI18n();
  const sessionCopy = importSessionCopy(locale);
  const now = DateTime.formatIso(DateTime.nowUnsafe());
  return (
    <View className="gap-3">
      <Text variant="titleMedium" accessibilityRole="header">
        {sessionCopy.openImportsHeading}
      </Text>
      {Arr.map(sessions, (summary) => {
        const row = presentImportSessionListRow({ summary, locale, now });
        return (
          <View
            key={row.id}
            testID={`open-import-${row.id}`}
            className="gap-3 border-t border-outline-variant py-4"
          >
            <View className="flex-row items-start gap-3">
              <ProviderIcon monogram={row.providerMonogram} />
              <View className="min-w-0 flex-1 gap-1">
                <Text variant="titleSmall">{row.title}</Text>
                <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
                  {row.progressText}
                </Text>
                <Text variant="bodySmall" color="onSurfaceVariant" numeric>
                  {row.metaLine}
                </Text>
              </View>
            </View>
            <Button
              kind={row.actionEmphasis === "primary" ? "filled" : "outlined"}
              label={row.actionLabel}
              disabled={busy}
              onPress={() => onOpen(row.id)}
            />
          </View>
        );
      })}
    </View>
  );
}

function StackedProviderPicker({
  choose,
  heading,
}: {
  readonly choose: (provider: ImportProvider) => void;
  readonly heading: string;
}) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  return (
    <View className="gap-3 border-t border-outline-variant pt-5">
      <Text variant="titleMedium" accessibilityRole="header">
        {heading}
      </Text>
      <View className="gap-2">
        {Arr.map(importProviders, (provider) => {
          const label = provider.id === "other" ? copy.other : provider.name;
          return (
            <Pressable
              key={provider.id}
              accessibilityRole="button"
              accessibilityLabel={label}
              onPress={() => choose(provider.id)}
              className="min-h-14 flex-row items-center gap-3 rounded-control border border-outline-variant px-3 py-2 active:opacity-80"
            >
              <ProviderIcon monogram={provider.monogram} />
              <Text variant="bodyLarge" className="min-w-0 flex-1">
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function ChooseImportProvider({
  choose,
  sessions = [],
  busy = false,
  onOpenSession,
}: {
  readonly choose: (provider: ImportProvider) => void;
  readonly sessions?: readonly ImportSessionSummaryValue[] | undefined;
  readonly busy?: boolean | undefined;
  readonly onOpenSession?: ((sessionId: string) => void) | undefined;
}) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  const sessionCopy = importSessionCopy(locale);

  if (sessions.length > 0 && onOpenSession !== undefined) {
    return (
      <View className="gap-2">
        <OpenImportsList sessions={sessions} busy={busy} onOpen={onOpenSession} />
        <StackedProviderPicker choose={choose} heading={sessionCopy.startAnotherHeading} />
      </View>
    );
  }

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
              className={provider.id === "other" ? "w-full" : "w-[49%]"}
            >
              <View className="min-h-16 justify-center gap-2">
                <ProviderIcon monogram={provider.monogram} />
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
  readonly wizard: ImportWizardController;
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
  readonly wizard: ImportWizardController;
}) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  const review = { provider, inspection };
  const canContinue = hasSelectedImportItems({
    preview: inspection.preview,
    include: wizard.include,
  });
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
