import {
  describeImportOutcome,
  type ImportInspection,
  type ImportProvider,
  type ImportSelection,
  type ImportWarning,
  importCopy,
  importOutcomeCopy,
  importWarningReason,
  isSkippedImportItem,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { useState } from "react";
import { ScrollView, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { BackdropModal, Banner, Button, Card, Text, useMeasureSheet } from "../../ui";
import { TouchSwitch } from "../../ui/controls";
import { insetPadding, useWindowInsets } from "../../ui/safe-area";
import { ImportReferenceCard } from "./import-outcome";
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

function ImportDetailsPanel({
  skipped,
  notices,
  onClose,
}: {
  readonly skipped: readonly ImportWarning[];
  readonly notices: readonly ImportWarning[];
  readonly onClose: () => void;
}) {
  const { locale } = useI18n();
  const copy = importCopy(locale);
  const insets = useWindowInsets();
  const measureSheet = useMeasureSheet();
  return (
    <View
      onLayout={measureSheet}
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
  );
}

export function ImportDetailsSheet({
  visible = true,
  warnings,
  onClose,
}: {
  readonly visible?: boolean;
  readonly warnings: readonly ImportWarning[];
  readonly onClose: () => void;
}) {
  const skipped = Arr.filter(warnings, isSkippedImportItem);
  const notices = Arr.filter(warnings, (warning) => !isSkippedImportItem(warning));
  const insets = useWindowInsets();
  return (
    <BackdropModal
      visible={visible}
      animationType="slide"
      onClose={onClose}
      backdropClassName="justify-end"
      backdropStyle={insetPadding({ insets, base: 0, edges: ["top"] })}
    >
      <ImportDetailsPanel skipped={skipped} notices={notices} onClose={onClose} />
    </BackdropModal>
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
            <TouchSwitch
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
      {wizard.predecessor !== null && (
        <Banner text={importOutcomeCopy(locale).correctionNotice} tone="info" />
      )}
      {inspection.preview.warnings.length > 0 && (
        <>
          <Button kind="outlined" label={copy.showDetails} onPress={() => setDetails(true)} />
          <ImportDetailsSheet
            visible={details}
            warnings={inspection.preview.warnings}
            onClose={() => setDetails(false)}
          />
        </>
      )}
      {wizard.preAdmissionFailure !== null && (
        <PreAdmissionErrorNotice
          failure={wizard.preAdmissionFailure}
          copyFeedback={wizard.copyFeedback}
          onCopy={wizard.copyReference}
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

function PreAdmissionErrorNotice({
  failure,
  copyFeedback,
  onCopy,
}: {
  readonly failure: NonNullable<ReturnType<typeof useImportWizard>["preAdmissionFailure"]>;
  readonly copyFeedback: "idle" | "copied" | "failed";
  readonly onCopy: (reference: string) => void;
}) {
  const { locale } = useI18n();
  const view = describeImportOutcome(
    {
      status: null,
      handle: null,
      requestId: failure.requestId,
      delivery: failure.delivery,
      statusLookupError: null,
      fallbackReason: failure.reason,
      recovered: false,
    },
    locale,
  );
  const summary = Arr.join(
    Arr.filter(
      [view.title, view.reasonText, view.deliveryText, view.actionText],
      (text): text is string => text !== null,
    ),
    " · ",
  );
  return (
    <View className="gap-2">
      <Banner text={summary} tone="error" />
      {view.reference !== null && (
        <ImportReferenceCard
          reference={view.reference}
          copyFeedback={copyFeedback}
          onCopy={onCopy}
        />
      )}
    </View>
  );
}
