import type { ImportCheckResponse, ImportResolution } from "@kvitbit/api-contract";
import {
  buildBulkEditResolutions,
  buildEditFieldResolution,
  buildSkipResolution,
  type ImportInvalidFieldView,
  type ImportProvider,
  type InvalidFieldIssue,
  initBulkSelection,
  presentBulkFieldPreview,
  presentInvalidFieldFix,
  toggleBulkSelection,
  validateImportFieldValue,
} from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import ArrowRight from "lucide-react-native/icons/arrow-right";
import Check from "lucide-react-native/icons/check";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, DateField, Icon, Text, TextField } from "../../ui";
import { DividerBlock } from "./import-session-parts";

type CheckResultItem = (typeof ImportCheckResponse.Type)["results"][number];

/** Screens 05 (valid field fix), 05c (inline validation error), and 05b (bulk preview). */
export function ImportIssueFieldScreen(props: FieldScreenProps) {
  const { locale } = useI18n();
  const state = useFieldIssueState(props, locale);

  if (state.bulkOpen && state.view.normalizedValue !== null) {
    return (
      <BulkFieldPreview
        issue={props.issue}
        newValue={state.view.normalizedValue}
        selectedKeys={state.selectedKeys}
        checkResults={state.bulkCheckResults}
        busy={props.busy}
        blocked={props.blocked}
        onToggleKey={state.toggleKey}
        onSubmit={state.submitBulk}
        onChangeValue={state.closeBulk}
      />
    );
  }

  return (
    <SingleFieldFixForm
      view={state.view}
      issue={props.issue}
      busy={props.busy}
      blocked={props.blocked}
      onChange={state.handleChange}
      onSubmit={state.submitSingle}
      onSkip={() => props.onResolve([buildSkipResolution(props.issue.item.key)])}
      onOpenBulk={state.openBulkPreview}
    />
  );
}

interface FieldScreenProps {
  readonly sessionId: string;
  readonly issue: InvalidFieldIssue;
  readonly provider: ImportProvider;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onCheck: (
    sessionId: string,
    resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>,
    onResult: (results: ReadonlyArray<CheckResultItem> | null) => void,
  ) => void;
  readonly onResolve: (resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>) => void;
  readonly registerSubBack: (handler: (() => boolean) | null) => void;
}

function checkFieldEdit(params: {
  readonly next: string;
  readonly sessionId: string;
  readonly issue: InvalidFieldIssue;
  readonly locale: ReturnType<typeof useI18n>["locale"];
  readonly seqRef: { current: number };
  readonly onCheck: FieldScreenProps["onCheck"];
  readonly setValue: (value: string) => void;
  readonly setServerProblem: (reason: string | null) => void;
}) {
  params.setValue(params.next);
  params.setServerProblem(null);
  const checked = validateImportFieldValue({
    field: params.issue.field,
    value: params.next,
    locale: params.locale,
  });
  if (!checked.valid) return;
  const seq = ++params.seqRef.current;
  const resolution = buildEditFieldResolution({
    key: params.issue.item.key,
    field: params.issue.field,
    value: checked.normalized,
  });
  params.onCheck(params.sessionId, [resolution], (results) => {
    if (seq === params.seqRef.current)
      params.setServerProblem(results?.[0]?.problem?.reason ?? null);
  });
}

function checkBulkEdits(params: {
  readonly sessionId: string;
  readonly issue: InvalidFieldIssue;
  readonly normalizedValue: string;
  readonly keys: ReadonlyArray<string>;
  readonly seqRef: { current: number };
  readonly onCheck: FieldScreenProps["onCheck"];
  readonly setBulkCheckResults: (results: ReadonlyArray<CheckResultItem>) => void;
}) {
  const resolutions = buildBulkEditResolutions({
    keys: params.keys,
    field: params.issue.field,
    value: params.normalizedValue,
  });
  if (!Arr.isReadonlyArrayNonEmpty(resolutions)) return;
  const seq = ++params.seqRef.current;
  params.onCheck(params.sessionId, resolutions, (results) => {
    if (seq !== params.seqRef.current) return;
    if (results !== null) params.setBulkCheckResults(results);
  });
}

function useFieldIssueState(props: FieldScreenProps, locale: ReturnType<typeof useI18n>["locale"]) {
  const [value, setValue] = useState(props.issue.sourceValue ?? "");
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [bulkOpen, setBulkOpen] = useState<boolean>(false);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlyArray<string>>(() =>
    initBulkSelection(props.issue),
  );
  const [bulkCheckResults, setBulkCheckResults] = useState<ReadonlyArray<CheckResultItem>>([]);
  const seqRef = useRef(0);

  useEffect(() => {
    if (!bulkOpen) {
      props.registerSubBack(null);
      return;
    }
    props.registerSubBack(() => {
      setBulkOpen(false);
      return true;
    });
    return () => props.registerSubBack(null);
  }, [bulkOpen, props.registerSubBack]);

  const view = presentInvalidFieldFix({
    issue: props.issue,
    provider: props.provider,
    locale,
    value,
    serverProblem,
  });

  const handleChange = (next: string) =>
    checkFieldEdit({
      next,
      sessionId: props.sessionId,
      issue: props.issue,
      locale,
      seqRef,
      onCheck: props.onCheck,
      setValue,
      setServerProblem,
    });

  const openBulkPreview = () => {
    if (view.normalizedValue === null) return;
    const initial = initBulkSelection(props.issue);
    setSelectedKeys(initial);
    setBulkCheckResults([]);
    setBulkOpen(true);
    checkBulkEdits({
      sessionId: props.sessionId,
      issue: props.issue,
      normalizedValue: view.normalizedValue,
      keys: initial,
      seqRef,
      onCheck: props.onCheck,
      setBulkCheckResults,
    });
  };

  const submitSingle = () => {
    if (view.normalizedValue === null) return;
    props.onResolve([
      buildEditFieldResolution({
        key: props.issue.item.key,
        field: props.issue.field,
        value: view.normalizedValue,
      }),
    ]);
  };

  const submitBulk = () => {
    if (view.normalizedValue === null) return;
    const resolutions = buildBulkEditResolutions({
      keys: selectedKeys,
      field: props.issue.field,
      value: view.normalizedValue,
    });
    if (Arr.isReadonlyArrayNonEmpty(resolutions)) props.onResolve(resolutions);
  };

  return {
    view,
    bulkOpen,
    selectedKeys,
    bulkCheckResults,
    handleChange,
    openBulkPreview,
    closeBulk: () => setBulkOpen(false),
    toggleKey: (key: string) =>
      setSelectedKeys((current) => toggleBulkSelection({ selected: current, key })),
    submitSingle,
    submitBulk,
  };
}

function SingleFieldFixForm({
  view,
  issue,
  busy,
  blocked,
  onChange,
  onSubmit,
  onSkip,
  onOpenBulk,
}: {
  readonly view: ImportInvalidFieldView;
  readonly issue: InvalidFieldIssue;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onChange: (next: string) => void;
  readonly onSubmit: () => void;
  readonly onSkip: () => void;
  readonly onOpenBulk: () => void;
}) {
  const showNumber = view.itemNumber !== null && view.itemNumber !== view.itemHeading;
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
        <View className="flex-row flex-wrap items-baseline gap-1.5">
          <Text variant="titleMedium">{view.itemHeading}</Text>
          {showNumber && (
            <>
              <Text variant="titleMedium" color="onSurfaceVariant">
                ·
              </Text>
              <Text variant="titleMedium" mono>
                {view.itemNumber}
              </Text>
            </>
          )}
        </View>
        {view.itemSubtitle !== "" && (
          <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
            {view.itemSubtitle}
          </Text>
        )}
      </DividerBlock>

      <DividerBlock>
        {view.inputKind === "date" ? (
          <DateField
            testID="field-fix-date"
            label={view.inputLabel}
            value={view.value}
            onChange={onChange}
            error={view.errorText}
            supporting={view.hintText ?? undefined}
            disabled={busy}
          />
        ) : (
          <TextField
            testID="field-fix-input"
            label={view.inputLabel}
            value={view.value}
            onChangeText={onChange}
            error={view.errorText}
            supporting={view.hintText ?? undefined}
            disabled={busy}
            keyboardType={view.inputKind === "amount" ? "decimal-pad" : "default"}
            autoCapitalize={view.inputKind === "text" && issue.field === "name" ? "words" : "none"}
            autoCorrect={false}
          />
        )}

        <View className="gap-2 pt-2">
          <Button
            label={view.submitLabel}
            busy={busy}
            disabled={!view.canSubmit || blocked}
            onPress={onSubmit}
          />
          <Button
            kind="outlined"
            label={view.skipLabel}
            disabled={busy || blocked}
            onPress={onSkip}
          />
        </View>

        {view.bulkOffer !== null && (
          <View className="gap-1 border-t border-outline-variant pt-4">
            <Text variant="bodyMedium" color="onSurfaceVariant">
              {view.bulkOffer.text}
            </Text>
            <View className="self-start">
              <Button
                kind="text"
                icon={ArrowRight}
                label={view.bulkOffer.actionLabel}
                disabled={view.bulkOffer.disabled || busy}
                onPress={onOpenBulk}
              />
            </View>
          </View>
        )}
      </DividerBlock>
    </View>
  );
}

function BulkFieldPreview({
  issue,
  newValue,
  selectedKeys,
  checkResults,
  busy,
  blocked,
  onToggleKey,
  onSubmit,
  onChangeValue,
}: {
  readonly issue: InvalidFieldIssue;
  readonly newValue: string;
  readonly selectedKeys: ReadonlyArray<string>;
  readonly checkResults: ReadonlyArray<CheckResultItem>;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onToggleKey: (key: string) => void;
  readonly onSubmit: () => void;
  readonly onChangeValue: () => void;
}) {
  const { locale } = useI18n();
  const view = presentBulkFieldPreview({
    issue,
    locale,
    newValue,
    selectedKeys,
    checkResults,
  });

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

      <View>
        {Arr.map(view.rows, (row) => (
          <Pressable
            key={row.key}
            testID={`bulk-row-${row.key}`}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: row.selected }}
            aria-checked={row.selected}
            onPress={() => onToggleKey(row.key)}
            className="min-h-14 flex-row items-center gap-3 border-t border-outline-variant py-3 active:opacity-80"
          >
            <View
              className={
                row.selected
                  ? "size-5 items-center justify-center rounded-control border border-primary bg-primary"
                  : "size-5 items-center justify-center rounded-control border border-outline"
              }
            >
              {row.selected && <Icon icon={Check} size={14} color="onPrimary" />}
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text variant="titleSmall" mono={row.number !== null}>
                {row.number ?? row.name ?? row.key}
              </Text>
              <Text variant="bodySmall" color="onSurfaceVariant" numeric>
                {row.subtitle}
              </Text>
              {row.problemText !== null && (
                <Text variant="bodySmall" color="error">
                  {row.problemText}
                </Text>
              )}
            </View>
            {row.total !== null && (
              <Text variant="bodySmall" color="onSurfaceVariant" numeric>
                {row.total.text}
              </Text>
            )}
          </Pressable>
        ))}
      </View>

      <DividerBlock>
        <Text variant="titleMedium" accessibilityRole="header">
          {view.asideHeading}
        </Text>
        <View className="flex-row flex-wrap items-center gap-2">
          <Text variant="titleMedium" color="onSurfaceVariant" numeric>
            {view.beforeValue}
          </Text>
          <Text variant="titleMedium" color="onSurfaceVariant">
            →
          </Text>
          <Text variant="titleMedium" numeric>
            {view.afterValue}
          </Text>
        </View>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {view.summaryText}
        </Text>
        <View className="gap-2 pt-2">
          <Button
            label={view.submitLabel}
            busy={busy}
            disabled={!view.canSubmit || blocked}
            onPress={onSubmit}
          />
          <Button kind="text" label={view.changeLabel} disabled={busy} onPress={onChangeValue} />
        </View>
      </DividerBlock>
    </View>
  );
}
