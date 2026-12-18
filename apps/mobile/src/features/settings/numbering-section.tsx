import type {
  DocumentKind,
  NumberingSeriesId,
  NumberingSeriesView,
  WorkspaceId,
} from "@kvitbit/domain/contract";
import { idempotencyHeaders, inWorkspace } from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import Plus from "lucide-react-native/icons/plus";
import { useCallback, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { type ApiRunner, useApi, useScopedStoreRemote } from "../../runtime/api-runtime";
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
import { AutosaveStatus } from "../shared/autosave-status";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  useAutosave,
  useAutosaveRefresh,
  whileCurrent,
} from "../shared/use-autosave";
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

interface ExistingSeriesDraft extends SeriesDraft {
  readonly id: NumberingSeriesId;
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
  const remote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store.lookup({ kind: "series", workspaceId: workspace.id, policy: "networkFirst" }),
      [workspace.id],
    ),
    workspaceId: workspace.id,
    collections: [],
  });

  const [draft, setDraft] = useState<SeriesDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const refreshList = useAutosaveRefresh(remote.reload);
  const reloadAfterConflict = useAutosaveRefresh(
    useCallback(
      () =>
        remote.reloadWith((store) =>
          store.lookup({ kind: "series", workspaceId: workspace.id, policy: "serverOnly" }),
        ),
      [remote.reloadWith, workspace.id],
    ),
  );
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);

  const openEditor = (nextDraft: SeriesDraft | null) => {
    setDraft(nextDraft);
    setErrorState(noFormError);
  };

  const handleCreate = Effect.fn("numbering-section.handleCreate")(function* () {
    if (session.status !== "signed-in") return;
    if (!canStartSeriesCreate(draft, editable, session, saving)) return;
    if (!isSeriesDraftValid(draft)) return;
    const owner = requestOwner([api.origin, session.user.id, workspace.id]);
    if (owner === null) return;
    setSaving(true);
    setErrorState(noFormError);

    const result = yield* createSeries(api, workspace.id, owner, draft);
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
        <NumberingSectionBody
          api={api}
          workspaceId={workspace.id}
          allSeries={allSeries}
          editable={editable}
          draft={draft}
          saving={saving}
          errorState={errorState}
          setErrorState={setErrorState}
          onOpenEditor={openEditor}
          onChangeDraft={setDraft}
          onCreate={() => forkFeatureEffect(handleCreate())}
          onReload={refreshList}
          onConflictReload={reloadAfterConflict}
        />
      )}
    </RemoteView>
  );
}

function canStartSeriesCreate(
  draft: SeriesDraft | null,
  editable: boolean,
  session: ReturnType<typeof useSession>["state"],
  saving: boolean,
): draft is SeriesDraft {
  return (
    draft !== null &&
    editable &&
    draft.id === undefined &&
    session.status === "signed-in" &&
    !saving
  );
}

function NumberingSectionBody({
  api,
  workspaceId,
  allSeries,
  editable,
  draft,
  saving,
  errorState,
  setErrorState,
  onOpenEditor,
  onChangeDraft,
  onCreate,
  onReload,
  onConflictReload,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly allSeries: ReadonlyArray<NumberingSeriesView>;
  readonly editable: boolean;
  readonly draft: SeriesDraft | null;
  readonly saving: boolean;
  readonly errorState: FormErrorState;
  readonly setErrorState: (error: FormErrorState) => void;
  readonly onOpenEditor: (draft: SeriesDraft | null) => void;
  readonly onChangeDraft: (draft: SeriesDraft) => void;
  readonly onCreate: () => void;
  readonly onReload: () => void;
  readonly onConflictReload: () => void;
}) {
  const { t } = useI18n();
  return (
    <View className="gap-4">
      {!editable && <Banner text={t("settings.readOnly")} tone="info" />}
      {errorState.banner !== null && <Banner text={errorState.banner} tone="error" />}

      <NumberingSeriesList allSeries={allSeries} editable={editable} onOpenEditor={onOpenEditor} />

      {editable && draft !== null && draft.id !== undefined && (
        <NumberingSeriesAutosaveEditor
          key={draft.id}
          api={api}
          workspaceId={workspaceId}
          initialDraft={{ ...draft, id: draft.id }}
          errorState={errorState}
          setErrorState={setErrorState}
          onSaved={onReload}
          onReload={onConflictReload}
        />
      )}

      {editable && draft !== null && draft.id === undefined && (
        <NumberingSeriesCreateEditor
          draft={draft}
          saving={saving}
          errorState={errorState}
          onChange={onChangeDraft}
          onCreate={onCreate}
        />
      )}
    </View>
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
    <Section
      title={t("settings.nav.numbering")}
      action={
        editable ? (
          <Button
            testID="numbering-add"
            kind="tonal"
            icon={Plus}
            label={t("settings.numbering.add")}
            onPress={() => onOpenEditor(emptySeriesDraft())}
          />
        ) : undefined
      }
      className="gap-4"
    >
      {Arr.map(DOCUMENT_KINDS, (kind) => (
        <NumberingSeriesGroup
          key={kind}
          kind={kind}
          items={Arr.filter(allSeries, (series) => series.kind === kind)}
          editable={editable}
          onOpenEditor={onOpenEditor}
        />
      ))}
    </Section>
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

function NumberingSeriesAutosaveEditor({
  api,
  workspaceId,
  initialDraft,
  errorState,
  setErrorState,
  onSaved,
  onReload,
}: {
  readonly api: ApiRunner;
  readonly workspaceId: WorkspaceId;
  readonly initialDraft: ExistingSeriesDraft;
  readonly errorState: FormErrorState;
  readonly setErrorState: (error: FormErrorState) => void;
  readonly onSaved: () => void;
  readonly onReload: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const [draft, setDraft] = useState<ExistingSeriesDraft>(initialDraft);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const autosave = useAutosave<ExistingSeriesDraft, void>({
    adapter: {
      write: Effect.fnUntraced(function* (
        current: ExistingSeriesDraft,
        isCurrent: () => boolean,
      ): Effect.fn.Return<AutosaveAdapterResult<void>> {
        const publishError = whileCurrent(isCurrent)(setErrorState);
        publishError(noFormError);
        const result = yield* updateSeries(api, workspaceId, current);
        if (result._tag === "Ok") {
          onSaved();
          return { _tag: "Confirmed" };
        }
        publishError(formErrorFrom(result.error, i18n));
        return autosaveOutcomeFromError(result.error);
      }),
    },
    getPayload: () => draftRef.current,
    validate: () => ({ valid: isSeriesDraftValid(draftRef.current) }),
  });

  const handleChange = (next: SeriesDraft, kind: "text" | "discrete") => {
    const updated: ExistingSeriesDraft = { ...next, id: draft.id };
    draftRef.current = updated;
    setDraft(updated);
    autosave.markDirty(kind);
  };

  const handleReload = () => {
    onReload();
    autosave.markReloaded();
  };

  return (
    <Section title={t("common.action.edit")}>
      <Card>
        <NumberingSeriesFields
          draft={draft}
          errorState={errorState}
          onChangeTextField={(next) => handleChange(next, "text")}
          onChangeDiscreteField={(next) => handleChange(next, "discrete")}
          onBlurTextField={autosave.flush}
        />
        <AutosaveStatus state={autosave.state} onRetry={autosave.retry} onReload={handleReload} />
      </Card>
    </Section>
  );
}

function NumberingSeriesCreateEditor({
  draft,
  saving,
  errorState,
  onChange,
  onCreate,
}: {
  readonly draft: SeriesDraft;
  readonly saving: boolean;
  readonly errorState: FormErrorState;
  readonly onChange: (draft: SeriesDraft) => void;
  readonly onCreate: () => void;
}) {
  const { t } = useI18n();
  return (
    <Section title={t("settings.numbering.add")}>
      <Card>
        <NumberingSeriesFields
          draft={draft}
          errorState={errorState}
          onChangeTextField={onChange}
          onChangeDiscreteField={onChange}
        />
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            testID="numbering-save"
            kind="filled"
            label={t("settings.numbering.add")}
            busy={saving}
            disabled={!isSeriesDraftValid(draft)}
            onPress={onCreate}
          />
        </View>
      </Card>
    </Section>
  );
}

function NumberingSeriesFields({
  draft,
  errorState,
  onChangeTextField,
  onChangeDiscreteField,
  onBlurTextField,
}: {
  readonly draft: SeriesDraft;
  readonly errorState: FormErrorState;
  readonly onChangeTextField: (draft: SeriesDraft) => void;
  readonly onChangeDiscreteField: (draft: SeriesDraft) => void;
  readonly onBlurTextField?: () => void;
}) {
  const i18n = useI18n();
  const { t, local } = i18n;
  const validPattern = hasCounterToken(draft.pattern);
  const preview = previewForDraft(draft);

  return (
    <>
      <SegmentedChoice<DocumentKind>
        label={t("common.field.type")}
        value={draft.kind}
        choices={Arr.map(DOCUMENT_KINDS, (kind) => ({
          value: kind,
          label: t(`enum.documentKind.${kind}`),
        }))}
        onChange={(kind) => onChangeDiscreteField({ ...draft, kind })}
      />
      <TextField
        label={t("common.field.name")}
        value={draft.name}
        error={fieldErrorText(errorState, ["name"], i18n)}
        onChangeText={(name) => onChangeTextField({ ...draft, name })}
        onBlur={onBlurTextField}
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
        onChangeText={(pattern) => onChangeTextField({ ...draft, pattern })}
        onBlur={onBlurTextField}
      />
      <View className="flex-row flex-wrap items-center gap-2">
        {Arr.map(PATTERN_TOKENS, (tok) => (
          <Button
            key={tok}
            kind="outlined"
            label={`+${tok}`}
            onPress={() =>
              onChangeDiscreteField({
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
        onChangeText={(nextNumber) => onChangeTextField({ ...draft, nextNumber })}
        onBlur={onBlurTextField}
      />
      {preview !== null && (
        <Text variant="meta" color="onSurfaceVariant" numeric>
          {t("settings.numbering.nextNumbers", { numbers: Arr.join(preview, ", ") })}
        </Text>
      )}
      <SwitchRow
        label={t("settings.numbering.makeDefault")}
        value={draft.isDefault}
        onChange={(isDefault) => onChangeDiscreteField({ ...draft, isDefault })}
      />
    </>
  );
}

function createSeries(api: ApiRunner, workspaceId: WorkspaceId, owner: string, draft: SeriesDraft) {
  const payload = seriesInput(draft);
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

function updateSeries(api: ApiRunner, workspaceId: WorkspaceId, draft: ExistingSeriesDraft) {
  const payload = seriesInput(draft);
  return Effect.promise(() =>
    api.run((client) =>
      client.workspace.updateSeries({
        params: inWorkspace(workspaceId, { seriesId: draft.id }),
        payload,
      }),
    ),
  );
}

function previewForDraft(draft: SeriesDraft): ReadonlyArray<string> | null {
  return previewSeriesNumbers(Str.trim(draft.pattern), Math.max(1, parseNextNumber(draft) || 1));
}

function isSeriesDraftValid(draft: SeriesDraft): boolean {
  return (
    Str.trim(draft.name) !== "" && hasCounterToken(draft.pattern) && previewForDraft(draft) !== null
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
