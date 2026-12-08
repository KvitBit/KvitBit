import type {
  DocumentKind,
  NumberingSeriesId,
  NumberingSeriesView,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { idempotencyHeaders, inWorkspace } from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { Plus } from "lucide-react-native";
import { useCallback, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { type ApiRunner, useApi, useRemote } from "../../runtime/api-runtime";
import { runRequestIntent } from "../../runtime/request-intent";
import { useSession } from "../../session/session-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  CardListSkeleton,
  RemoteView,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { requestOwner } from "../request-owner";
import { forkFeatureEffect } from "../ui-effect";
import { hasCounterToken, previewSeriesNumbers } from "./numbering-preview";
import { canEditWorkspaceSettings } from "./permissions";
import {
  type FormErrorState,
  fieldErrorText,
  formErrorFrom,
  noFormError,
} from "./settings-feedback";

const DOCUMENT_KINDS: ReadonlyArray<DocumentKind> = [
  "invoice",
  "proforma",
  "payment_tax_document",
  "credit_note",
];

const PATTERN_TOKENS = ["YYYY", "YY", "MM", "NNNN"] as const;

interface SeriesDraft {
  readonly id?: NumberingSeriesId;
  readonly kind: DocumentKind;
  readonly name: string;
  readonly pattern: string;
  readonly nextNumber: string;
  readonly isDefault: boolean;
}

/** Settings -> Numbering series (flow 10.5): per-kind series, pattern tokens, next-3 preview. */
export function NumberingSection() {
  const { workspace } = useWorkspace();
  const api = useApi();
  const { state: session } = useSession();
  const i18n = useI18n();
  const { t } = i18n;
  const overlay = useOverlay();

  const editable = canEditWorkspaceSettings(workspace.role, workspace.closed);
  const remote = useRemote(
    useCallback(
      (client: OnlineClient) => client.workspace.listSeries({ params: inWorkspace(workspace.id) }),
      [workspace.id],
    ),
  );

  const [draft, setDraft] = useState<SeriesDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);

  const openEditor = (nextDraft: SeriesDraft | null) => {
    setDraft(nextDraft);
    setErrorState(noFormError);
  };

  const handleSave = Effect.fn("numbering-section.handleSave")(function* () {
    if (!editable || draft === null || session.status !== "signed-in" || saving === true) return;
    if (!hasCounterToken(draft.pattern)) return;
    const owner = requestOwner([api.origin, session.user.id, workspace.id]);
    if (owner === null) return;
    setSaving(true);
    setErrorState(noFormError);

    const result = yield* saveSeries(api, workspace.id, owner, draft);
    setSaving(false);
    if (result._tag !== "Ok") {
      setErrorState(formErrorFrom(result.error, i18n));
      return;
    }
    setDraft(null);
    remote.reload();
    overlay.toast(t("common.toast.saved"));
  });

  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<CardListSkeleton cards={3} label={t("common.state.loading")} />}
    >
      {(allSeries) => (
        <View className="gap-4">
          {!editable && <Banner text={t("settings.readOnly")} tone="info" />}
          {errorState.banner !== null && <Banner text={errorState.banner} tone="error" />}

          <NumberingSeriesList
            allSeries={allSeries}
            editable={editable}
            onOpenEditor={openEditor}
          />

          {editable && draft !== null && (
            <NumberingSeriesEditor
              draft={draft}
              saving={saving}
              errorState={errorState}
              onChange={setDraft}
              onSave={() => forkFeatureEffect(handleSave())}
              onCancel={() => openEditor(null)}
            />
          )}
        </View>
      )}
    </RemoteView>
  );
}

function NumberingSeriesList({
  allSeries,
  editable,
  onOpenEditor,
}: {
  allSeries: ReadonlyArray<NumberingSeriesView>;
  editable: boolean;
  onOpenEditor: (draft: SeriesDraft) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {editable && (
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            testID="numbering-add"
            kind="tonal"
            icon={Plus}
            label={t("settings.numbering.add")}
            onPress={() => onOpenEditor(emptySeriesDraft())}
          />
        </View>
      )}

      {Arr.map(DOCUMENT_KINDS, (kind) => (
        <NumberingSeriesGroup
          key={kind}
          kind={kind}
          items={Arr.filter(allSeries, (series) => series.kind === kind)}
          editable={editable}
          onOpenEditor={onOpenEditor}
        />
      ))}
    </>
  );
}

function NumberingSeriesGroup({
  kind,
  items,
  editable,
  onOpenEditor,
}: {
  kind: DocumentKind;
  items: ReadonlyArray<NumberingSeriesView>;
  editable: boolean;
  onOpenEditor: (draft: SeriesDraft) => void;
}) {
  const { t } = useI18n();
  if (items.length === 0) return null;
  return (
    <Section
      title={t("settings.numbering.forKind", {
        kind: t(`enum.documentKindPlural.${kind}`),
      })}
    >
      {Arr.map(items, (series) => (
        <Card key={series.id}>
          <View className="flex-row items-center gap-2">
            <View className="flex-1">
              <Text variant="titleSmall">{series.name}</Text>
              <Text variant="meta" color="onSurfaceVariant" numeric>
                {series.pattern} · {series.nextNumber}
              </Text>
            </View>
            {series.isDefault && <Badge label={t("settings.numbering.default")} tone="success" />}
          </View>
          {editable && (
            <View className="flex-row flex-wrap items-center gap-2">
              <Button
                kind="outlined"
                label={t("common.action.edit")}
                onPress={() =>
                  onOpenEditor({
                    id: series.id,
                    kind: series.kind,
                    name: series.name,
                    pattern: series.pattern,
                    nextNumber: String(series.nextCounter),
                    isDefault: series.isDefault,
                  })
                }
              />
            </View>
          )}
        </Card>
      ))}
    </Section>
  );
}

function NumberingSeriesEditor({
  draft,
  saving,
  errorState,
  onChange,
  onSave,
  onCancel,
}: {
  draft: SeriesDraft;
  saving: boolean;
  errorState: FormErrorState;
  onChange: (draft: SeriesDraft) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const i18n = useI18n();
  const { t, local } = i18n;
  const validPattern = hasCounterToken(draft.pattern);
  const preview: ReadonlyArray<string> | null = previewSeriesNumbers(
    Str.trim(draft.pattern),
    Math.max(1, parseNextNumber(draft) || 1),
  );

  return (
    <Section title={draft.id === undefined ? t("settings.numbering.add") : t("common.action.edit")}>
      <Card>
        <SegmentedChoice<DocumentKind>
          label={t("common.field.type")}
          value={draft.kind}
          choices={Arr.map(DOCUMENT_KINDS, (kind) => ({
            value: kind,
            label: t(`enum.documentKind.${kind}`),
          }))}
          onChange={(kind) => onChange({ ...draft, kind })}
        />
        <TextField
          label={t("common.field.name")}
          value={draft.name}
          error={fieldErrorText(errorState, ["name"], i18n)}
          onChangeText={(name) => onChange({ ...draft, name })}
        />
        <TextField
          label={t("settings.numbering.pattern")}
          supporting={t("settings.numbering.patternHint")}
          value={draft.pattern}
          autoCapitalize="characters"
          error={
            !validPattern
              ? local({
                  cs: "Formát musí obsahovat alespoň jeden znak N pro pořadové číslo.",
                  en: "Pattern must include at least one N token for the counter.",
                  pl: "Wzorzec musi zawierać co najmniej jeden znak N dla licznika.",
                  sk: "Formát musí obsahovať aspoň jeden znak N pre počítadlo.",
                  uk: "Шаблон номера має містити принаймні один символ N для лічильника.",
                  vi: "Mẫu số phải chứa ít nhất một ký tự N cho bộ đếm.",
                })
              : fieldErrorText(errorState, ["pattern"], i18n)
          }
          onChangeText={(pattern) => onChange({ ...draft, pattern })}
        />
        <View className="flex-row flex-wrap items-center gap-2">
          {Arr.map(PATTERN_TOKENS, (tok) => (
            <Button
              key={tok}
              kind="outlined"
              label={`+${tok}`}
              onPress={() =>
                onChange({
                  ...draft,
                  pattern: draft.pattern === "" ? tok : `${draft.pattern}-${tok}`,
                })
              }
            />
          ))}
        </View>
        <TextField
          label={local({
            cs: "Další číslo",
            en: "Next number",
            pl: "Następny numer",
            sk: "Ďalšie číslo",
            uk: "Наступний номер",
            vi: "Số tiếp theo",
          })}
          value={draft.nextNumber}
          keyboardType="number-pad"
          error={fieldErrorText(errorState, ["nextNumber"], i18n)}
          onChangeText={(nextNumber) => onChange({ ...draft, nextNumber })}
        />
        {preview !== null && (
          <Text variant="meta" color="onSurfaceVariant" numeric>
            {t("settings.numbering.nextNumbers", { numbers: Arr.join(preview, ", ") })}
          </Text>
        )}
        <SwitchRow
          label={t("settings.numbering.makeDefault")}
          value={draft.isDefault}
          onChange={(isDefault) => onChange({ ...draft, isDefault })}
        />
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            testID="numbering-save"
            kind="filled"
            label={t("common.action.save")}
            busy={saving}
            disabled={Str.trim(draft.name) === "" || !validPattern}
            onPress={onSave}
          />
          <Button kind="text" label={t("common.action.cancel")} onPress={onCancel} />
        </View>
      </Card>
    </Section>
  );
}

function saveSeries(api: ApiRunner, workspaceId: WorkspaceId, owner: string, draft: SeriesDraft) {
  const payload = seriesInput(draft);
  const seriesId = draft.id;
  if (seriesId === undefined) {
    return Effect.promise(() =>
      runRequestIntent(owner, "workspace/createSeries", payload, (key) =>
        api.run((client) =>
          client.workspace.createSeries({
            params: inWorkspace(workspaceId),
            headers: idempotencyHeaders(key),
            payload,
          }),
        ),
      ),
    );
  }
  return Effect.promise(() =>
    api.run((client) =>
      client.workspace.updateSeries({
        params: inWorkspace(workspaceId, { seriesId }),
        payload,
      }),
    ),
  );
}

function seriesInput(draft: SeriesDraft) {
  const nextNumber = parseNextNumber(draft);
  const payload = {
    kind: draft.kind,
    name: Str.trim(draft.name),
    pattern: Str.trim(draft.pattern),
    isDefault: draft.isDefault,
  };
  if (Number.isInteger(nextNumber) && nextNumber >= 1) return { ...payload, nextNumber };
  return payload;
}

function parseNextNumber(draft: SeriesDraft) {
  return Number.parseInt(Str.trim(draft.nextNumber), 10);
}

function emptySeriesDraft(): SeriesDraft {
  return {
    kind: "invoice",
    name: "",
    pattern: "YYYY-NNNN",
    nextNumber: "1",
    isDefault: false,
  };
}
