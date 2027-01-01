import type { ImportCheckResponse, ImportResolution } from "@kvitbit/api-contract";
import type { Locale } from "@kvitbit/domain/contract";
import {
  buildEditFieldResolution,
  buildImportSeparatelyResolution,
  buildSkipResolution,
  buildUseExistingResolution,
  type ComparedLineView,
  type ComparisonRowView,
  type ImportProvider,
  type InvoiceConflictIssue,
  importSessionCopy,
  importSessionReasonText,
  presentInvoiceComparison,
  validateImportFieldValue,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, Text, TextField } from "../../ui";
import { DisclosureToggle, DividerBlock } from "./import-session-parts";
import type { ImportErrorAction } from "./use-import";

type CheckResultItem = (typeof ImportCheckResponse.Type)["results"][number];

/** Screens 02 (`NumberTaken`) and 02b (`PossibleDuplicate`): Compare invoices and preview payments. */
export function ImportIssueCompareScreen({
  sessionId,
  issue,
  provider,
  busy,
  blocked,
  onCheck,
  onResolve,
  registerSubBack,
}: {
  readonly sessionId: string;
  readonly issue: InvoiceConflictIssue;
  readonly provider: ImportProvider;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onCheck: (
    sessionId: string,
    resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>,
    onResult: (results: ReadonlyArray<CheckResultItem> | null) => void,
  ) => void;
  readonly onResolve: (
    resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>,
    action?: ImportErrorAction,
  ) => void;
  readonly registerSubBack: (handler: (() => boolean) | null) => void;
}) {
  const { locale } = useI18n();
  const view = presentInvoiceComparison({ issue, provider, locale });
  const [showLines, setShowLines] = useState<boolean>(false);
  const [editingNumber, setEditingNumber] = useState<boolean>(false);

  useEffect(() => {
    if (!editingNumber) {
      registerSubBack(null);
      return;
    }
    registerSubBack(() => {
      setEditingNumber(false);
      return true;
    });
    return () => registerSubBack(null);
  }, [editingNumber, registerSubBack]);

  const confirmExisting = () => {
    const resolution = buildUseExistingResolution(issue);
    if (resolution !== null) onResolve([resolution], "use_existing");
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
        <InvoiceComparisonTable
          importedLabel={view.importedColumnLabel}
          existingLabel={view.existingColumnLabel}
          rows={view.rows}
        />
        <DisclosureToggle
          testID="compare-lines-toggle"
          label={view.compareLinesLabel}
          expanded={showLines}
          onPress={() => setShowLines((open) => !open)}
        />
        {showLines && (
          <View className="gap-3 pb-2">
            <LineItemsBlock
              title={view.importedColumnLabel}
              lines={view.importedLines}
              vatLabel={view.vatLabel}
              vatText={view.importedVat.text}
              headers={view.lineHeaders}
            />
            <LineItemsBlock
              title={view.existingColumnLabel}
              lines={view.existingLines}
              vatLabel={view.vatLabel}
              vatText={view.existingVat.text}
              headers={view.lineHeaders}
            />
          </View>
        )}
      </View>

      <View className="gap-3">
        {view.payments.length > 0 && (
          <View className="gap-1">
            <Text variant="titleMedium" accessibilityRole="header">
              {view.paymentsHeading}
            </Text>
            {Arr.map(view.payments, (payment) => (
              <View
                key={payment.key}
                className="flex-row items-center justify-between gap-2 border-t border-outline-variant py-3"
              >
                <View className="min-w-0 flex-1 gap-0.5">
                  <Text variant="bodyLarge" numeric>
                    {payment.amount.text}
                  </Text>
                  <Text variant="bodySmall" color="onSurfaceVariant" numeric>
                    {payment.note !== null ? `${payment.paidOn} · ${payment.note}` : payment.paidOn}
                  </Text>
                </View>
                <Text
                  variant={payment.emphasizeEffect ? "labelLarge" : "bodySmall"}
                  color={payment.emphasizeEffect ? "onSurface" : "onSurfaceVariant"}
                >
                  {payment.effectLabel}
                </Text>
              </View>
            ))}
          </View>
        )}

        <Text variant="bodyMedium" color="onSurfaceVariant">
          {view.outcomeText}
        </Text>
        <Button
          label={view.confirmLabel}
          busy={busy}
          disabled={!view.canConfirmExisting || blocked}
          onPress={confirmExisting}
        />
      </View>

      <DividerBlock>
        <Text variant="titleMedium" accessibilityRole="header">
          {view.alternativesHeading}
        </Text>
        {editingNumber ? (
          <CorrectNumberForm
            issue={issue}
            sessionId={sessionId}
            busy={busy}
            blocked={blocked}
            onCheck={onCheck}
            onSave={(number) =>
              onResolve([
                buildEditFieldResolution({ key: issue.item.key, field: "number", value: number }),
              ])
            }
            onCancel={() => setEditingNumber(false)}
          />
        ) : (
          <View className="gap-2 pt-1">
            {view.canCorrectNumber && view.correctNumberLabel !== null && (
              <Button
                kind="outlined"
                label={view.correctNumberLabel}
                disabled={busy}
                onPress={() => setEditingNumber(true)}
              />
            )}
            {view.canImportSeparately &&
              view.importSeparatelyLabel !== null &&
              issue._tag === "PossibleDuplicate" && (
                <Button
                  kind="outlined"
                  label={view.importSeparatelyLabel}
                  disabled={busy || blocked}
                  onPress={() => onResolve([buildImportSeparatelyResolution(issue)])}
                />
              )}
            <Button
              kind="outlined"
              label={view.skipLabel}
              disabled={busy || blocked}
              onPress={() => onResolve([buildSkipResolution(issue.item.key)])}
            />
          </View>
        )}
      </DividerBlock>
    </View>
  );
}

function InvoiceComparisonTable({
  importedLabel,
  existingLabel,
  rows,
}: {
  readonly importedLabel: string;
  readonly existingLabel: string;
  readonly rows: ReadonlyArray<ComparisonRowView>;
}) {
  return (
    <View>
      <View className="flex-row items-start gap-2 border-b border-outline-variant py-2.5">
        <View className="w-[26%]" />
        <Text variant="labelLarge" className="min-w-0 flex-1">
          {importedLabel}
        </Text>
        <Text variant="labelLarge" className="min-w-0 flex-1">
          {existingLabel}
        </Text>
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
            mono={row.monospace}
            numeric={!row.monospace}
            className="min-w-0 flex-1"
          >
            {row.importedValue}
          </Text>
          <Text
            variant={row.isDifferent ? "labelLarge" : "bodyMedium"}
            mono={row.monospace}
            numeric={!row.monospace}
            className="min-w-0 flex-1"
          >
            {row.existingValue}
          </Text>
        </View>
      ))}
    </View>
  );
}

function LineItemsBlock({
  title,
  lines,
  vatLabel,
  vatText,
  headers,
}: {
  readonly title: string;
  readonly lines: ReadonlyArray<ComparedLineView>;
  readonly vatLabel: string;
  readonly vatText: string;
  readonly headers: {
    readonly description: string;
    readonly quantity: string;
    readonly unitPrice: string;
    readonly vatRate: string;
  };
}) {
  return (
    <View className="gap-1.5 border-t border-outline-variant pt-3">
      <View className="flex-row items-baseline justify-between gap-2">
        <Text variant="labelLarge">{title}</Text>
        <Text variant="bodySmall" color="onSurfaceVariant" numeric>
          {`${vatLabel}: ${vatText}`}
        </Text>
      </View>
      {Arr.map(lines, (line, index) => (
        <View
          // biome-ignore lint/suspicious/noArrayIndexKey: Invoice lines may repeat descriptions.
          key={index}
          className="flex-row items-start justify-between gap-2 border-t border-outline-variant py-2"
        >
          <Text variant="bodySmall" className="min-w-0 flex-1">
            {line.description}
          </Text>
          <Text variant="bodySmall" color="onSurfaceVariant" numeric>
            {line.quantity !== null
              ? `${line.quantity} × ${line.unitPrice} · ${headers.vatRate} ${line.ratePercent}%`
              : `${line.unitPrice} · ${headers.vatRate} ${line.ratePercent}%`}
          </Text>
        </View>
      ))}
    </View>
  );
}

function evaluateNumberDraft(params: {
  readonly issue: InvoiceConflictIssue;
  readonly draft: string;
  readonly checking: boolean;
  readonly checkResult: CheckResultItem | null;
  readonly blocked: boolean;
  readonly locale: Locale;
}) {
  const catalog = importSessionCopy(params.locale);
  const validation = validateImportFieldValue({
    field: "number",
    value: params.draft,
    locale: params.locale,
    currentValue: params.issue.imported.number,
    takenValues: [params.issue.existing.number],
  });
  if (!validation.valid) {
    return {
      errorText: Str.trim(params.draft) === "" ? null : validation.error,
      supporting: undefined,
      canSave: false,
      normalized: null,
    };
  }
  if (params.checking) {
    return {
      errorText: null,
      supporting: catalog.savedNumber.checkingNumber,
      canSave: false,
      normalized: validation.normalized,
    };
  }
  if (params.checkResult?.problem !== null && params.checkResult?.problem !== undefined) {
    return {
      errorText: importSessionReasonText(params.checkResult.problem.reason, params.locale),
      supporting: undefined,
      canSave: false,
      normalized: validation.normalized,
    };
  }
  return {
    errorText: null,
    supporting: params.checkResult !== null ? catalog.savedNumber.numberAvailable : undefined,
    canSave: !params.blocked,
    normalized: validation.normalized,
  };
}

function CorrectNumberForm({
  issue,
  sessionId,
  busy,
  blocked,
  onCheck,
  onSave,
  onCancel,
}: {
  readonly issue: InvoiceConflictIssue;
  readonly sessionId: string;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onCheck: (
    sessionId: string,
    resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>,
    onResult: (results: ReadonlyArray<CheckResultItem> | null) => void,
  ) => void;
  readonly onSave: (number: string) => void;
  readonly onCancel: () => void;
}) {
  const { locale } = useI18n();
  const catalog = importSessionCopy(locale);
  const [draft, setDraft] = useState(issue.imported.number);
  const [checking, setChecking] = useState<boolean>(false);
  const [checkResult, setCheckResult] = useState<CheckResultItem | null>(null);
  const seqRef = useRef(0);

  const state = evaluateNumberDraft({ issue, draft, checking, checkResult, blocked, locale });

  const handleChange = (nextValue: string) => {
    setDraft(nextValue);
    setCheckResult(null);
    const checked = validateImportFieldValue({
      field: "number",
      value: nextValue,
      locale,
      currentValue: issue.imported.number,
      takenValues: [issue.existing.number],
    });
    if (!checked.valid) {
      setChecking(false);
      return;
    }
    const seq = ++seqRef.current;
    setChecking(true);
    onCheck(
      sessionId,
      [
        buildEditFieldResolution({
          key: issue.item.key,
          field: "number",
          value: checked.normalized,
        }),
      ],
      (results) => {
        if (seq !== seqRef.current) return;
        setChecking(false);
        setCheckResult(results?.[0] ?? null);
      },
    );
  };

  return (
    <View className="gap-3 pt-2">
      <TextField
        testID="compare-correct-number-input"
        label={catalog.fieldFix.fieldLabels.number}
        value={draft}
        onChangeText={handleChange}
        error={state.errorText}
        supporting={state.supporting}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <Button
        label={catalog.savedNumber.saveNewNumber}
        busy={busy}
        disabled={!state.canSave}
        onPress={() => {
          if (state.normalized !== null) onSave(state.normalized);
        }}
      />
      <Button
        kind="outlined"
        label={catalog.savedNumber.cancel}
        disabled={busy}
        onPress={onCancel}
      />
    </View>
  );
}
