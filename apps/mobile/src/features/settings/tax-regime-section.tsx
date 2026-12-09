import { IssuingEntityPatch, type TaxRegime, type WorkspaceView } from "@kvitbit/domain/contract";
import { ifMatchHeaders, inWorkspace, type Remote, type UiError } from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { type I18n, useI18n } from "../../i18n/i18n-provider";
import { useApi, useRemote } from "../../runtime/api-runtime";
import {
  Badge,
  Button,
  Card,
  ListRow,
  type Overlay,
  RemoteView,
  Section,
  SegmentedChoice,
  TaxRegimeSkeleton,
  Text,
  TextField,
  useOverlay,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { forkFeatureEffect } from "../ui-effect";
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

const ISO_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

function useTaxRegimeDraft(state: Remote<WorkspaceView, UiError>, currentRegime: TaxRegime) {
  const [selectedRegime, setSelectedRegime] = useState<TaxRegime>(currentRegime);
  const [effectiveFrom, setEffectiveFrom] = useState(todayIsoDate);
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);

  useEffect(() => {
    if (state._tag !== "Ready") return;
    setSelectedRegime(parseWorkspaceView(state.value).taxRegime);
    setErrorState(noFormError);
  }, [state]);

  return {
    selectedRegime,
    setSelectedRegime,
    effectiveFrom,
    setEffectiveFrom,
    errorState,
    setErrorState,
  };
}

function confirmChangeBody(i18n: I18n, regime: TaxRegime, date: string) {
  const body = i18n.t("settings.taxRegime.confirmBody", { date });
  if (regime !== "vat_payer") return body;
  return `${body} ${i18n.local({
    cs: "Pro plátce DPH bude připravena číselná řada daňových dokladů k přijaté platbě.",
    en: "A default Payment Tax Document numbering series will be added for VAT payers.",
    pl: "Dla czynnych podatników VAT zostanie dodana domyślna seria numeracji faktur zaliczkowych.",
    sk: "Pre platiteľov DPH sa pripraví predvolený číselný rad daňových dokladov k prijatej platbe.",
    uk: "Для платників ПДВ буде додано типову серію нумерації податкових документів до отриманих платежів.",
    vi: "Với đối tượng nộp thuế GTGT, một dãy đánh số mặc định dành cho chứng từ thuế cho khoản thanh toán sẽ được thêm vào.",
  })}`;
}

function confirmTaxRegimeChange(overlay: Overlay, i18n: I18n, regime: TaxRegime, date: string) {
  const { t } = i18n;
  return Effect.promise(() =>
    overlay.confirm({
      title: t("settings.taxRegime.confirmTitle", { regime: t(`enum.taxRegime.${regime}`) }),
      body: confirmChangeBody(i18n, regime, date),
      confirmLabel: t("common.action.confirm"),
      cancelLabel: t("common.action.cancel"),
    }),
  );
}

function TaxRegimeHistory({
  taxRegime,
  taxRegimeHistory,
}: Pick<ParsedWorkspace, "taxRegime" | "taxRegimeHistory">) {
  const { t, local } = useI18n();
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
            Arr.map(taxRegimeHistory, (period, idx) => (
              <ListRow
                key={`${period.effectiveFrom}-${period.regime}`}
                title={t(`enum.taxRegime.${period.regime}`)}
                subtitle={`${t("settings.taxRegime.effectiveFrom")}: ${period.effectiveFrom}`}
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
            ))
          )}
        </Card>
      </Section>
    </>
  );
}

function TaxRegimeChangeForm({
  selectedRegime,
  setSelectedRegime,
  effectiveFrom,
  setEffectiveFrom,
  errorState,
  saving,
  unchanged,
  onSubmit,
}: {
  readonly selectedRegime: TaxRegime;
  readonly setSelectedRegime: (regime: TaxRegime) => void;
  readonly effectiveFrom: string;
  readonly setEffectiveFrom: (date: string) => void;
  readonly errorState: FormErrorState;
  readonly saving: boolean;
  readonly unchanged: boolean;
  readonly onSubmit: () => void;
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
          onChange={setSelectedRegime}
        />
        <Text variant="meta" color="onSurfaceVariant">
          {t(`enum.taxRegimeHint.${selectedRegime}`)}
        </Text>
        <TextField
          label={t("settings.taxRegime.effectiveFrom")}
          supporting={t("settings.taxRegime.keepsOld")}
          value={effectiveFrom}
          placeholder="YYYY-MM-DD"
          error={fieldErrorText(errorState, ["taxRegime", "effectiveFrom"], i18n)}
          onChangeText={setEffectiveFrom}
        />
        <Button
          testID="tax-regime-submit"
          kind="filled"
          label={t("settings.taxRegime.change")}
          busy={saving}
          disabled={unchanged || !ISO_DATE_SHAPE.test(Str.trim(effectiveFrom))}
          onPress={onSubmit}
        />
      </Card>
    </Section>
  );
}

function useTaxRegimeSettings() {
  const { workspace, reload: reloadWorkspaces } = useWorkspace();
  const api = useApi();
  const i18n = useI18n();
  const { t } = i18n;
  const overlay = useOverlay();

  const editable = canEditWorkspaceSettings(workspace.role, workspace.closed);
  const remote = useRemote(
    useCallback(
      (client: OnlineClient) => client.workspace.current({ params: inWorkspace(workspace.id) }),
      [workspace.id],
    ),
  );

  const {
    selectedRegime,
    setSelectedRegime,
    effectiveFrom,
    setEffectiveFrom,
    errorState,
    setErrorState,
  } = useTaxRegimeDraft(remote.state, workspace.taxRegime);
  const [saving, setSaving] = useState(false);

  const handleChangeRegime = Effect.fn("tax-regime-section.handleChangeRegime")(function* (
    currentRevision: number,
  ) {
    if (!editable) return;
    const date = Str.trim(effectiveFrom);
    const confirmed = yield* confirmTaxRegimeChange(overlay, i18n, selectedRegime, date);
    if (confirmed !== true) return;

    setSaving(true);
    setErrorState(noFormError);
    const payload = IssuingEntityPatch.make({
      taxRegime: { regime: selectedRegime, effectiveFrom: date },
    });

    const result = yield* Effect.promise(() =>
      api.run((client) =>
        client.workspace.updateIssuingEntity({
          params: inWorkspace(workspace.id),
          headers: ifMatchHeaders(currentRevision),
          payload,
        }),
      ),
    );
    setSaving(false);
    if (result._tag === "Ok") {
      remote.set(result.value);
      reloadWorkspaces();
      overlay.toast(t("common.toast.saved"));
    } else {
      setErrorState(formErrorFrom(result.error, i18n));
    }
  });

  return {
    remote,
    editable,
    selectedRegime,
    setSelectedRegime,
    effectiveFrom,
    setEffectiveFrom,
    errorState,
    saving,
    changeRegime: (revision: number) => forkFeatureEffect(handleChangeRegime(revision)),
  };
}

/** Settings -> Tax regime (flow 10.2): current regime, chronological history, and regime change. */
export function TaxRegimeSection() {
  const {
    remote,
    editable,
    selectedRegime,
    setSelectedRegime,
    effectiveFrom,
    setEffectiveFrom,
    errorState,
    saving,
    changeRegime,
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
              onReload={remote.reload}
            />

            <TaxRegimeHistory
              taxRegime={parsed.taxRegime}
              taxRegimeHistory={parsed.taxRegimeHistory}
            />

            {editable && (
              <TaxRegimeChangeForm
                selectedRegime={selectedRegime}
                setSelectedRegime={setSelectedRegime}
                effectiveFrom={effectiveFrom}
                setEffectiveFrom={setEffectiveFrom}
                errorState={errorState}
                saving={saving}
                unchanged={selectedRegime === parsed.taxRegime}
                onSubmit={() => changeRegime(parsed.revision)}
              />
            )}
          </View>
        );
      }}
    </RemoteView>
  );
}
