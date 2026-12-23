import type { ImportCheckResponse, ImportResolution } from "@kvitbit/api-contract";
import {
  buildChangeSavedNumberResolution,
  buildKeepSavedNumberResolution,
  type ImportProvider,
  type ImportRecordLinkTarget,
  type ImportSavedNumberView,
  presentSavedNumberIssue,
  type SavedDocumentCardView,
  type SavedNumberIssue,
  validateImportFieldValue,
} from "@kvitbit/ui-port/view-models";
import type * as Arr from "effect/Array";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Button, Text, TextField } from "../../ui";
import { DividerBlock, InlineRecordLink } from "./import-session-parts";

type CheckResultItem = (typeof ImportCheckResponse.Type)["results"][number];

function checkSavedNumberDraft(params: {
  readonly next: string;
  readonly sessionId: string;
  readonly issue: SavedNumberIssue;
  readonly locale: ReturnType<typeof useI18n>["locale"];
  readonly seqRef: { current: number };
  readonly onCheck: (
    sessionId: string,
    resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>,
    onResult: (results: ReadonlyArray<CheckResultItem> | null) => void,
  ) => void;
  readonly setDraftNumber: (value: string) => void;
  readonly setChecking: (value: boolean) => void;
  readonly setCheckResult: (value: CheckResultItem | null) => void;
}) {
  params.setDraftNumber(params.next);
  params.setCheckResult(null);
  const taken = params.issue.holder !== null ? [params.issue.holder.number] : [];
  const checked = validateImportFieldValue({
    field: "number",
    value: params.next,
    locale: params.locale,
    currentValue: params.issue.saved.number,
    takenValues: taken,
  });
  if (!checked.valid) {
    params.setChecking(false);
    return;
  }
  const resolution = buildChangeSavedNumberResolution({
    issue: params.issue,
    number: checked.normalized,
  });
  if (resolution === null) return;
  const seq = ++params.seqRef.current;
  params.setChecking(true);
  params.onCheck(params.sessionId, [resolution], (results) => {
    if (seq !== params.seqRef.current) return;
    params.setChecking(false);
    params.setCheckResult(results?.[0] ?? null);
  });
}

/** Screens 03 (keep/change), 03b (edit saved number), 03c (possible duplicate). */
export function ImportIssueSavedNumberScreen({
  sessionId,
  issue,
  provider,
  busy,
  blocked,
  onCheck,
  onResolve,
  onDecideLater,
  onOpenRecord,
  registerSubBack,
}: {
  readonly sessionId: string;
  readonly issue: SavedNumberIssue;
  readonly provider: ImportProvider;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onCheck: (
    sessionId: string,
    resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>,
    onResult: (results: ReadonlyArray<CheckResultItem> | null) => void,
  ) => void;
  readonly onResolve: (resolutions: Arr.NonEmptyReadonlyArray<ImportResolution>) => void;
  readonly onDecideLater: () => void;
  readonly onOpenRecord: (target: ImportRecordLinkTarget) => void;
  readonly registerSubBack: (handler: (() => boolean) | null) => void;
}) {
  const { locale } = useI18n();
  const [editing, setEditing] = useState<boolean>(false);
  const [reviewDuplicateExpanded, setReviewDuplicateExpanded] = useState<boolean>(false);
  const [draftNumber, setDraftNumber] = useState("");
  const [checking, setChecking] = useState<boolean>(false);
  const [checkResult, setCheckResult] = useState<CheckResultItem | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    if (!editing) {
      registerSubBack(null);
      return;
    }
    registerSubBack(() => {
      setEditing(false);
      return true;
    });
    return () => registerSubBack(null);
  }, [editing, registerSubBack]);

  const view = presentSavedNumberIssue({
    issue,
    provider,
    locale,
    editing,
    reviewDuplicateExpanded,
    draftNumber,
    checking,
    checkResult,
  });

  const handleNumberChange = (next: string) =>
    checkSavedNumberDraft({
      next,
      sessionId,
      issue,
      locale,
      seqRef,
      onCheck,
      setDraftNumber,
      setChecking,
      setCheckResult,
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

      <SavedDocumentCard card={view.savedCard} onOpenRecord={onOpenRecord} />
      {view.holderCard !== null && (
        <SavedDocumentCard card={view.holderCard} onOpenRecord={onOpenRecord} />
      )}

      <SavedNumberModePanel
        view={view}
        busy={busy}
        blocked={blocked}
        onReviewDuplicate={() => setReviewDuplicateExpanded(true)}
        onDecideLater={onDecideLater}
        onKeep={() => onResolve([buildKeepSavedNumberResolution(issue)])}
        onStartEdit={() => setEditing(true)}
        onCancelEdit={() => setEditing(false)}
        onNumberChange={handleNumberChange}
        onSaveNumber={() => {
          const resolution = buildChangeSavedNumberResolution({ issue, number: draftNumber });
          if (resolution !== null) onResolve([resolution]);
        }}
      />
    </View>
  );
}

function SavedDocumentCard({
  card,
  onOpenRecord,
}: {
  readonly card: SavedDocumentCardView;
  readonly onOpenRecord: (target: ImportRecordLinkTarget) => void;
}) {
  return (
    <DividerBlock>
      <Text variant="titleSmall" accessibilityRole="header">
        {card.heading}
      </Text>
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text variant="titleMedium" mono>
          {card.number}
        </Text>
        {card.documentId !== null && (
          <InlineRecordLink
            label={card.openLabel}
            onPress={() => {
              if (card.documentId !== null) {
                onOpenRecord({ kind: "document", id: card.documentId });
              }
            }}
          />
        )}
      </View>
      <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
        {card.summaryLine}
      </Text>
      <Text variant="bodyMedium" color="onSurfaceVariant" numeric>
        {card.issuedLine}
      </Text>
    </DividerBlock>
  );
}

function SavedNumberModePanel({
  view,
  busy,
  blocked,
  onReviewDuplicate,
  onDecideLater,
  onKeep,
  onStartEdit,
  onCancelEdit,
  onNumberChange,
  onSaveNumber,
}: {
  readonly view: ImportSavedNumberView;
  readonly busy: boolean;
  readonly blocked: boolean;
  readonly onReviewDuplicate: () => void;
  readonly onDecideLater: () => void;
  readonly onKeep: () => void;
  readonly onStartEdit: () => void;
  readonly onCancelEdit: () => void;
  readonly onNumberChange: (next: string) => void;
  readonly onSaveNumber: () => void;
}) {
  if (view.mode === "possible_duplicate" && view.possibleDuplicate !== null) {
    return (
      <DividerBlock>
        <Text variant="titleMedium" accessibilityRole="header">
          {view.possibleDuplicate.heading}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {view.possibleDuplicate.body}
        </Text>
        <Text variant="bodySmall" color="onSurfaceVariant">
          {view.possibleDuplicate.note}
        </Text>
        <View className="gap-2 pt-2">
          <Button
            label={view.possibleDuplicate.reviewLabel}
            disabled={busy}
            onPress={onReviewDuplicate}
          />
          <Button
            kind="outlined"
            label={view.possibleDuplicate.laterLabel}
            disabled={busy}
            onPress={onDecideLater}
          />
        </View>
      </DividerBlock>
    );
  }

  if (view.mode === "edit") {
    return (
      <DividerBlock>
        <TextField
          testID="saved-number-input"
          label={view.edit.label}
          value={view.edit.value}
          onChangeText={onNumberChange}
          error={view.edit.statusTone === "error" ? view.edit.statusText : null}
          supporting={
            view.edit.statusTone !== "error" ? (view.edit.statusText ?? undefined) : undefined
          }
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Text variant="bodySmall" color="onSurfaceVariant">
          {view.edit.reservedNote}
        </Text>
        <View className="gap-2 pt-2">
          <Button
            label={view.edit.saveLabel}
            busy={busy}
            disabled={!view.edit.canSave || blocked}
            onPress={onSaveNumber}
          />
          <Button
            kind="outlined"
            label={view.edit.cancelLabel}
            disabled={busy}
            onPress={onCancelEdit}
          />
        </View>
        {view.dependentsNextHint !== null && (
          <Text variant="bodySmall" color="onSurfaceVariant">
            {view.dependentsNextHint}
          </Text>
        )}
      </DividerBlock>
    );
  }

  return (
    <DividerBlock>
      <Text variant="titleMedium" accessibilityRole="header">
        {view.choice.heading}
      </Text>
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {view.choice.body}
      </Text>
      <View className="gap-2 pt-2">
        <Button label={view.choice.keepLabel} busy={busy} disabled={blocked} onPress={onKeep} />
        {view.choice.canChangeNumber && (
          <Button
            kind="outlined"
            label={view.choice.changeLabel}
            disabled={busy}
            onPress={onStartEdit}
          />
        )}
      </View>
      {view.dependentsNextHint !== null && (
        <Text variant="bodySmall" color="onSurfaceVariant">
          {view.dependentsNextHint}
        </Text>
      )}
    </DividerBlock>
  );
}
