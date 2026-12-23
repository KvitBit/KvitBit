import type { ImportResolution } from "@kvitbit/api-contract";
import {
  type AmbiguousPaymentChoice,
  type AmbiguousPaymentIssue,
  buildAmbiguousPaymentResolution,
  type ImportProvider,
  type ImportRecordLinkTarget,
  INITIAL_AMBIGUOUS_PAYMENT_CHOICE,
  type PaymentComparisonRowView,
  presentAmbiguousPayment,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, Text } from "../../ui";
import { DividerBlock, InlineRecordLink } from "./import-session-parts";

function PaymentComparisonTable({
  importedLabel,
  existingLabel,
  hasExistingMatch,
  rows,
}: {
  readonly importedLabel: string;
  readonly existingLabel: string;
  readonly hasExistingMatch: boolean;
  readonly rows: ReadonlyArray<PaymentComparisonRowView>;
}) {
  return (
    <View>
      <View className="flex-row items-start gap-2 border-b border-outline-variant py-2.5">
        <View className="w-[26%]" />
        <Text variant="labelLarge" className="min-w-0 flex-1">
          {importedLabel}
        </Text>
        {hasExistingMatch && (
          <Text variant="labelLarge" className="min-w-0 flex-1">
            {existingLabel}
          </Text>
        )}
      </View>
      {Arr.map(rows, (row) => (
        <View
          key={row.field}
          className={
            row.isDifferent
              ? "-mx-2 flex-row items-start gap-2 border-b border-outline-variant bg-surface-container-high px-2 py-2.5"
              : "flex-row items-start gap-2 border-b border-outline-variant py-2.5"
          }
        >
          <Text
            variant={row.isDifferent ? "labelMedium" : "bodySmall"}
            color={row.isDifferent ? "onSurface" : "onSurfaceVariant"}
            className="w-[26%]"
          >
            {row.label}
          </Text>
          <Text
            variant={row.isDifferent ? "labelLarge" : "bodyMedium"}
            numeric
            className="min-w-0 flex-1"
          >
            {row.importedValue}
          </Text>
          {hasExistingMatch && (
            <Text
              variant={row.isDifferent ? "labelLarge" : "bodyMedium"}
              numeric
              className="min-w-0 flex-1"
            >
              {row.existingValue ?? "—"}
            </Text>
          )}
        </View>
      ))}
    </View>
  );
}

/** Screens 04, 04b, 04c: Review ambiguous payment (nothing preselected, explicit overpayment confirm). */
export function ImportIssuePaymentScreen({
  issue,
  provider,
  busy,
  blocked,
  onResolve,
  onDecideLater,
  onOpenRecord,
}: {
  readonly issue: AmbiguousPaymentIssue;
  readonly provider: ImportProvider;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onResolve: (resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>) => void;
  readonly onDecideLater: () => void;
  readonly onOpenRecord: (target: ImportRecordLinkTarget) => void;
}) {
  const { locale } = useI18n();
  const [selectedChoice, setSelectedChoice] = useState<AmbiguousPaymentChoice | null>(
    INITIAL_AMBIGUOUS_PAYMENT_CHOICE,
  );
  const view = presentAmbiguousPayment({ issue, provider, locale, selectedChoice });

  const handleConfirm = () => {
    const resolution = buildAmbiguousPaymentResolution({ issue, choice: selectedChoice });
    if (resolution !== null) onResolve([resolution]);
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

      <View className="gap-1">
        <View className="flex-row flex-wrap items-baseline gap-1.5">
          <Text variant="titleMedium">{view.documentCustomer}</Text>
          <Text variant="titleMedium" color="onSurfaceVariant">
            ·
          </Text>
          <Text variant="titleMedium" mono>
            {view.documentNumber}
          </Text>
        </View>
        <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
          {view.balanceLine}
        </Text>
      </View>

      <View className="gap-1">
        <PaymentComparisonTable
          importedLabel={view.importedColumnLabel}
          existingLabel={view.existingColumnLabel}
          hasExistingMatch={view.hasExistingMatch}
          rows={view.rows}
        />
        <InlineRecordLink
          label={view.viewAllPaymentsLabel}
          onPress={() => onOpenRecord({ kind: "document_payments", id: view.documentId })}
        />
      </View>

      <DividerBlock>
        <Text variant="titleMedium" accessibilityRole="header">
          {view.choiceHeading}
        </Text>
        <View accessibilityRole="radiogroup" className="gap-0">
          {Arr.map(view.choices, (option) => (
            <Pressable
              key={option.value}
              testID={`payment-choice-${option.value}`}
              accessibilityRole="radio"
              accessibilityState={{ selected: option.selected, checked: option.selected }}
              aria-checked={option.selected}
              onPress={() => setSelectedChoice(option.value)}
              className="min-h-14 flex-row items-start gap-3 border-b border-outline-variant py-3 active:opacity-80"
            >
              <View
                className={
                  option.selected
                    ? "mt-0.5 size-5 items-center justify-center rounded-full border-2 border-primary"
                    : "mt-0.5 size-5 items-center justify-center rounded-full border-2 border-outline"
                }
              >
                {option.selected && <View className="size-2.5 rounded-full bg-primary" />}
              </View>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text variant="labelLarge">{option.title}</Text>
                <Text variant="bodySmall" color="onSurfaceVariant">
                  {option.description}
                </Text>
              </View>
            </Pressable>
          ))}
        </View>

        {view.overpaymentWarning !== null && (
          <View accessibilityRole="alert" accessibilityLiveRegion="polite" className="pt-2">
            <Text variant="bodyMedium" color="error">
              {view.overpaymentWarning}
            </Text>
          </View>
        )}

        <View className="gap-2 pt-2">
          <Button
            kind="filled"
            label={view.confirmLabel}
            busy={busy}
            disabled={view.confirmDisabled || blocked}
            onPress={handleConfirm}
          />
          <Button kind="text" label={view.laterLabel} disabled={busy} onPress={onDecideLater} />
        </View>
      </DividerBlock>
    </View>
  );
}
