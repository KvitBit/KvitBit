import { IssuingEntityPatch, type TaxRegime, type WorkspaceView } from "@kvitbit/domain/contract";
import { ifMatchHeaders, inWorkspace, type Remote, type UiError } from "@kvitbit/ui-port/api";
import { formatDate, parseIsoDate } from "@kvitbit/ui-port/format";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useApi, useScopedStoreRemote } from "../../runtime/api-runtime";
import {
  Badge,
  Card,
  DateField,
  ListRow,
  RemoteView,
  Section,
  SegmentedChoice,
  TaxRegimeSkeleton,
  Text,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { AutosaveStatus } from "../shared/autosave-status";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  useAutosave,
  whileCurrent,
} from "../shared/use-autosave";
import { canEditWorkspaceSettings } from "./permissions";
import {
  type FormErrorState,
  fieldErrorText,
  formErrorFrom,
  noFormError,
} from "./settings-feedback";
import { type ParsedWorkspace, parseWorkspaceView, todayIsoDate } from "./workspace-data";
import { WorkspaceSettingsFeedback } from "./workspace-settings-feedback";

const TAX_REGIMES: ReadonlyArray<TaxRegime> = ["non_vat_payer", "vat_payer", "identified_person"];

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

interface TaxRegimeDraft {
  readonly selectedRegime: TaxRegime;
  readonly effectiveFrom: string;
  readonly revision: number;
}

interface TaxRegimePayload {
  readonly revision: number;
  readonly regime: TaxRegime;
  readonly effectiveFrom: string;
}

function useTaxRegimeDraft(state: Remote<WorkspaceView, UiError>, currentRegime: TaxRegime) {
  const [draft, setDraft] = useState<TaxRegimeDraft>(() => ({
    selectedRegime: currentRegime,
    effectiveFrom: todayIsoDate(),
    revision: 1,
  }));
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);
  const hydratedRef = useRef(false);
  const reloadingFromRef = useRef<WorkspaceView | null>(null);

  useEffect(() => {
    if (
      state._tag !== "Ready" ||
      state.refreshing ||
      hydratedRef.current ||
      state.value === reloadingFromRef.current
    ) {
      return;
    }
    hydratedRef.current = true;
    reloadingFromRef.current = null;
    const parsed = parseWorkspaceView(state.value);
    setDraft((current) => ({
      ...current,
      selectedRegime: parsed.taxRegime,
      revision: parsed.revision,
    }));
    setErrorState(noFormError);
  }, [state]);

  const resetHydration = () => {
    reloadingFromRef.current = state._tag === "Ready" ? state.value : null;
    hydratedRef.current = false;
  };

  const updateDraft = (patch: Partial<TaxRegimeDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
  };

  return { draft, updateDraft, errorState, setErrorState, resetHydration };
}

function TaxRegimeHistory({
  taxRegime,
  taxRegimeHistory,
}: Pick<ParsedWorkspace, "taxRegime" | "taxRegimeHistory">) {
  const { t, local, locale } = useI18n();
  return (
    <>
      <Card>
        <Text variant="titleMedium">
          {t("settings.taxRegime.current", {
            regime: t(`enum.taxRegime.${taxRegime}`),
          })}
        </Text>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {t(`enum.taxRegimeHint.${taxRegime}`)}
        </Text>
      </Card>

      <Section
        title={local({
          cs: "Historie daňového režimu",
          en: "Regime history",
          pl: "Historia statusu VAT",
          sk: "História daňového režimu",
          uk: "Історія податкового режиму",
          vi: "Lịch sử chế độ thuế",
        })}
      >
        <Card density="list">
          {taxRegimeHistory.length === 0 ? (
            <ListRow
              title={t(`enum.taxRegime.${taxRegime}`)}
              badge={<Badge label={t("common.state.all")} tone="info" />}
            />
          ) : (
            Arr.map(taxRegimeHistory, (period, idx) => {
              const effectiveDate = parseIsoDate(period.effectiveFrom);
              const formattedEffectiveFrom =
                effectiveDate === undefined
                  ? period.effectiveFrom
                  : formatDate({ locale, date: effectiveDate });
              return (
                <ListRow
                  key={`${period.effectiveFrom}-${period.position}`}
                  title={t(`enum.taxRegime.${period.regime}`)}
                  subtitle={`${t("settings.taxRegime.effectiveFrom")}: ${formattedEffectiveFrom}`}
                  badge={
                    idx === taxRegimeHistory.length - 1 ? (
                      <Badge
                        label={local({
                          cs: "Aktuální",
                          en: "Current",
                          pl: "Aktualny",
                          sk: "Aktuálny",
                          uk: "Поточний",
                          vi: "Hiện tại",
                        })}
                        tone="success"
                      />
                    ) : undefined
                  }
                />
              );
            })
          )}
        </Card>
      </Section>
    </>
  );
}

function TaxRegimeChangeForm({
  selectedRegime,
  onSelectRegime,
  effectiveFrom,
  onChangeEffectiveFrom,
  onBlurEffectiveFrom,
  errorState,
}: {
  readonly selectedRegime: TaxRegime;
  readonly onSelectRegime: (regime: TaxRegime) => void;
  readonly effectiveFrom: string;
  readonly onChangeEffectiveFrom: (date: string) => void;
  readonly onBlurEffectiveFrom: () => void;
  readonly errorState: FormErrorState;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  return (
    <Section title={t("settings.taxRegime.change")}>
      <Card>
        <SegmentedChoice<TaxRegime>
          label={t("settings.taxRegime.title")}
          value={selectedRegime}
          choices={Arr.map(TAX_REGIMES, (regime) => ({
            value: regime,
            label: t(`enum.taxRegime.${regime}`),
          }))}
          onChange={onSelectRegime}
        />
        <Text variant="meta" color="onSurfaceVariant">
          {t(`enum.taxRegimeHint.${selectedRegime}`)}
        </Text>
        <DateField
          label={t("settings.taxRegime.effectiveFrom")}
          supporting={t("settings.taxRegime.keepsOld")}
          value={effectiveFrom}
          error={fieldErrorText(errorState, ["taxRegime", "effectiveFrom"], i18n)}
          onChange={onChangeEffectiveFrom}
          onBlur={onBlurEffectiveFrom}
          testID="tax-regime-effective-from"
        />
      </Card>
    </Section>
  );
}

function useTaxRegimeSettings() {
  const { workspace, reload: reloadWorkspaces } = useWorkspace();
  const api = useApi();
  const i18n = useI18n();

  const editable = canEditWorkspaceSettings(workspace.role, workspace.closed);
  const remote = useScopedStoreRemote({
    call: useCallback(
      (store: LocalStoreService) =>
        store.lookup({ kind: "workspace", workspaceId: workspace.id, policy: "networkFirst" }),
      [workspace.id],
    ),
    workspaceId: workspace.id,
    collections: [],
  });

  const { draft, updateDraft, errorState, setErrorState, resetHydration } = useTaxRegimeDraft(
    remote.state,
    workspace.taxRegime,
  );
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const autosave = useAutosave<TaxRegimePayload, WorkspaceView>({
    adapter: {
      write: Effect.fnUntraced(function* (
        { revision, regime, effectiveFrom }: TaxRegimePayload,
        isCurrent: () => boolean,
      ): Effect.fn.Return<AutosaveAdapterResult<WorkspaceView>> {
        if (!editable) return { _tag: "Confirmed" };
        const publishError = whileCurrent(isCurrent)(setErrorState);
        publishError(noFormError);
        const payload = IssuingEntityPatch.make({
          taxRegime: { regime, effectiveFrom },
        });
        const result = yield* Effect.promise(() =>
          api.run((client) =>
            client.workspace.updateIssuingEntity({
              params: inWorkspace(workspace.id),
              headers: ifMatchHeaders(revision),
              payload,
            }),
          ),
        );
        if (result._tag === "Ok") return { _tag: "Confirmed", value: result.value };
        publishError(formErrorFrom(result.error, i18n));
        return autosaveOutcomeFromError(result.error);
      }),
    },
    getPayload: () => ({
      revision: draftRef.current.revision,
      regime: draftRef.current.selectedRegime,
      effectiveFrom: Str.trim(draftRef.current.effectiveFrom),
    }),
    validate: () => ({
      valid: ISO_DATE_PATTERN.test(Str.trim(draftRef.current.effectiveFrom)),
    }),
    onAcknowledged: (value) => {
      draftRef.current = { ...draftRef.current, revision: value.revision };
    },
    onConfirmed: (value) => {
      if (value === undefined) return;
      updateDraft({ revision: value.revision });
      remote.set(value);
      reloadWorkspaces();
    },
  });

  const handleSelectRegime = (selectedRegime: TaxRegime) => {
    draftRef.current = { ...draftRef.current, selectedRegime };
    updateDraft({ selectedRegime });
    if (editable) autosave.markDirty("discrete");
  };

  const handleChangeEffectiveFrom = (effectiveFrom: string) => {
    draftRef.current = { ...draftRef.current, effectiveFrom };
    updateDraft({ effectiveFrom });
    if (editable) autosave.markDirty("text");
  };

  const handleReload = () => {
    resetHydration();
    remote.reloadWith((store) =>
      store.lookup({ kind: "workspace", workspaceId: workspace.id, policy: "serverOnly" }),
    );
    autosave.markReloaded();
  };

  return {
    remote,
    editable,
    draft,
    errorState,
    autosave,
    handleSelectRegime,
    handleChangeEffectiveFrom,
    handleReload,
  };
}

/** Settings -> Tax regime (flow 10.2): current regime, chronological history, and regime change. */
export function TaxRegimeSection() {
  const {
    remote,
    editable,
    draft,
    errorState,
    autosave,
    handleSelectRegime,
    handleChangeEffectiveFrom,
    handleReload,
  } = useTaxRegimeSettings();

  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<TaxRegimeSkeleton editable={editable} />}
    >
      {(raw) => {
        const parsed = parseWorkspaceView(raw);
        return (
          <View className="gap-4">
            <WorkspaceSettingsFeedback
              editable={editable}
              error={errorState}
              onReload={handleReload}
            />

            <TaxRegimeHistory
              taxRegime={parsed.taxRegime}
              taxRegimeHistory={parsed.taxRegimeHistory}
            />

            {editable && (
              <>
                <TaxRegimeChangeForm
                  selectedRegime={draft.selectedRegime}
                  onSelectRegime={handleSelectRegime}
                  effectiveFrom={draft.effectiveFrom}
                  onChangeEffectiveFrom={handleChangeEffectiveFrom}
                  onBlurEffectiveFrom={autosave.flush}
                  errorState={errorState}
                />
                <AutosaveStatus
                  state={autosave.state}
                  onRetry={autosave.retry}
                  onReload={handleReload}
                />
              </>
            )}
          </View>
        );
      }}
    </RemoteView>
  );
}
