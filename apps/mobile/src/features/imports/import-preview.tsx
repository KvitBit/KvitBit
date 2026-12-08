import {
  type ImportInspection,
  type ImportProvider,
  type ImportSelection,
  type ImportWarning,
  importCopy,
  importWarningReason,
  isSkippedImportItem,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { useState } from "react";
import { Modal, ScrollView, Switch, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "../../i18n/i18n-provider";
import { Banner, Button, Card, Text } from "../../ui";
import { EDGE_TO_EDGE_MODAL, insetPadding } from "../../ui/safe-area";
import { importCategories, type useImportWizard } from "./use-import";

const previewCounts = (
  preview: ImportInspection["preview"],
): Record<keyof ImportSelection, number> => ({
  contacts: preview.contactsTotal,
  documents: preview.invoicesCount + preview.proformasCount,
  payments: preview.paymentsCount,
  expenses: preview.expensesCount,
});

const unavailableCategory = (category: keyof ImportSelection, include: ImportSelection) =>
  (category === "documents" && !include.contacts) ||
  (category === "payments" && !include.documents && !include.expenses);

function WarningRows({ warnings }: { readonly warnings: readonly ImportWarning[] }) {
  const { locale } = useI18n();
  return Arr.map(warnings, (warning, index) => (
    <View
      // biome-ignore lint/suspicious/noArrayIndexKey: The inspection response is an immutable list with potentially identical warnings.
      key={index}
      className="gap-1 border-b border-outline-variant py-3"
    >
      <Text variant="labelLarge">{warning.documentNumber ?? warning.externalId}</Text>
      <Text variant="bodyMedium">{importWarningReason(warning, locale)}</Text>
      <Text variant="bodySmall" color="onSurfaceVariant">
        {Arr.join(
          Arr.filter(
            [warning.contactName, warning.date, warning.total],
            (value): value is string => value !== undefined,
          ),
          " · ",
        )}
      </Text>
    </View>
  ));
}

export function ImportDetailsSheet({
  warnings,
  onClose,
}: {
  readonly warnings: readonly ImportWarning[];
  readonly onClose: () => void;
}) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  const skipped = Arr.filter(warnings, isSkippedImportItem);
  const notices = Arr.filter(warnings, (warning) => !isSkippedImportItem(warning));
  const insets = useSafeAreaInsets();
  return (
    <Modal animationType="slide" transparent onRequestClose={onClose} {...EDGE_TO_EDGE_MODAL}>
      <View
        className="flex-1 justify-end bg-black/40"
        style={insetPadding({ insets, base: 0, edges: ["top"] })}
      >
        <View
          className="max-h-[80%] gap-3 rounded-t-2xl bg-surface"
          style={insetPadding({ insets, base: 16, edges: ["bottom", "left", "right"] })}
          accessibilityViewIsModal
        >
          <Text variant="titleLarge" accessibilityRole="header">
            {copy.details}
          </Text>
          <ScrollView>
            {skipped.length > 0 && <Banner text={copy.skipNotice} tone="warning" />}
            <WarningRows warnings={skipped} />
            <WarningRows warnings={notices} />
          </ScrollView>
          <Button label={copy.close} kind="outlined" onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

export function ImportPreview({
  provider,
  inspection,
  wizard,
}: {
  readonly provider: ImportProvider;
  readonly inspection: ImportInspection;
  readonly wizard: ReturnType<typeof useImportWizard>;
}) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  const [details, setDetails] = useState(false);
  const counts = previewCounts(inspection.preview);
  const selected = Arr.some(
    importCategories,
    (category) => wizard.include[category] && counts[category] > 0,
  );
  return (
    <View className="gap-4">
      <Text variant="headlineSmall" accessibilityRole="header">
        {copy.preview}
      </Text>
      <Card>
        {Arr.map(importCategories, (category) => (
          <View key={category} className="min-h-12 flex-row items-center gap-3">
            <Text variant="bodyMedium" className="flex-1">
              {copy[category]}
            </Text>
            <Text variant="labelLarge">{counts[category]}</Text>
            <Switch
              accessibilityLabel={copy[category]}
              value={wizard.include[category]}
              disabled={counts[category] === 0 || unavailableCategory(category, wizard.include)}
              onValueChange={() => wizard.toggle(category)}
            />
          </View>
        ))}
        <Text variant="bodySmall" color="onSurfaceVariant">
          {copy.matches(inspection.preview.contactsMatchedByIco)}
        </Text>
      </Card>
      {!wizard.include.contacts && <Text variant="bodySmall">{copy.documentsNeedContacts}</Text>}
      {!(wizard.include.documents || wizard.include.expenses) && (
        <Text variant="bodySmall">{copy.paymentsNeedRecords}</Text>
      )}
      {Arr.every(importCategories, (category) => counts[category] === 0) && (
        <Banner text={copy.noData} tone="warning" />
      )}
      {inspection.preview.warnings.length > 0 && (
        <Button kind="outlined" label={copy.showDetails} onPress={() => setDetails(true)} />
      )}
      {details === true && (
        <ImportDetailsSheet
          warnings={inspection.preview.warnings}
          onClose={() => setDetails(false)}
        />
      )}
      <Button
        label={copy.start}
        disabled={!selected || wizard.busy !== null}
        onPress={() => wizard.execute({ provider, inspection })}
      />
      <Button
        kind="text"
        label={copy.back}
        disabled={wizard.busy !== null}
        onPress={() => wizard.back(provider)}
      />
    </View>
  );
}
