import {
  CurrencyCode,
  type Locale,
  type PaymentMethod,
  WorkspaceSettingsPatch,
  type WorkspaceView,
} from "@kvitbit/domain/contract";
import type { Remote, UiError } from "@kvitbit/ui-port/api";
import type { LocalStoreService } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useScopedStoreRemote } from "../../runtime/api-runtime";
import {
  Card,
  CurrencySelect,
  FormSectionSkeleton,
  LocaleSelect,
  RemoteView,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import { AutosaveStatus } from "../shared/autosave-status";
import { canEditWorkspaceSettings } from "./permissions";
import { type FormErrorState, fieldErrorText, noFormError } from "./settings-feedback";
import { type PaymentRounding, parseWorkspaceView } from "./workspace-data";
import { WorkspaceSettingsFeedback } from "./workspace-settings-feedback";
import { useWorkspaceSettingsAutosave } from "./workspace-settings-save";

const PAYMENT_METHODS: ReadonlyArray<PaymentMethod> = ["bank_transfer", "cash", "card", "other"];
const ROUNDINGS: ReadonlyArray<PaymentRounding> = ["none", "whole_unit"];

interface DocumentDefaultsDraft {
  readonly currency: CurrencyCode;
  readonly language: Locale;
  readonly dueDays: string;
  readonly paymentMethod: PaymentMethod;
  readonly paymentRounding: PaymentRounding;
  readonly ptdAutoSend: boolean;
  readonly defaultNote: string;
}

const initialDraft: DocumentDefaultsDraft = {
  currency: CurrencyCode.make("CZK"),
  language: "cs",
  dueDays: "14",
  paymentMethod: "bank_transfer",
  paymentRounding: "none",
  ptdAutoSend: true,
  defaultNote: "",
};

function useDocumentDefaultsDraft(state: Remote<WorkspaceView, UiError>) {
  const [draft, setDraft] = useState(initialDraft);
  const [revision, setRevision] = useState(1);
  const [errorState, setErrorState] = useState<FormErrorState>(noFormError);
  const hydratedRef = useRef(false);
  const reloadingFromRef = useRef<WorkspaceView | null>(null);

  useEffect(() => {
    if (
      state._tag !== "Ready" ||
      state.refreshing ||
      hydratedRef.current ||
      state.value === reloadingFromRef.current
    )
      return;
    hydratedRef.current = true;
    reloadingFromRef.current = null;
    const parsed = parseWorkspaceView(state.value);
    const { defaults } = parsed;
    setDraft({
      currency: defaults.currency,
      language: defaults.language,
      dueDays: String(defaults.dueDays),
      paymentMethod: defaults.paymentMethod,
      paymentRounding: defaults.paymentRounding,
      ptdAutoSend: defaults.paymentTaxDocumentAutoSend,
      defaultNote: defaults.defaultNote ?? "",
    });
    setRevision(parsed.revision);
    setErrorState(noFormError);
  }, [state]);

  const resetHydration = () => {
    reloadingFromRef.current = state._tag === "Ready" ? state.value : null;
    hydratedRef.current = false;
  };

  const updateDraft = (patch: Partial<DocumentDefaultsDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
  };
  return { draft, updateDraft, revision, setRevision, errorState, setErrorState, resetHydration };
}

function DocumentDefaultsFields({
  draft,
  updateDraft,
  editable,
  validDueDays,
  errorState,
}: {
  readonly draft: DocumentDefaultsDraft;
  readonly updateDraft: (patch: Partial<DocumentDefaultsDraft>) => void;
  readonly editable: boolean;
  readonly validDueDays: boolean;
  readonly errorState: FormErrorState;
}) {
  const i18n = useI18n();
  const { t, local } = i18n;
  const updateChoice = (patch: Partial<DocumentDefaultsDraft>) => {
    if (editable) updateDraft(patch);
  };

  return (
    <Section title={t("settings.documentDefaults.title")}>
      <Card>
        <CurrencySelect
          label={t("common.field.currency")}
          value={draft.currency}
          onChange={(currency) => updateChoice({ currency })}
        />
        <LocaleSelect
          label={t("settings.documentDefaults.language")}
          value={draft.language}
          testID="document-defaults-language"
          onChange={(language) => updateChoice({ language })}
        />
        <TextField
          label={t("settings.documentDefaults.dueDays")}
          value={draft.dueDays}
          disabled={!editable}
          keyboardType="number-pad"
          error={
            !validDueDays
              ? local({
                  cs: "Zadejte počet dnů (0–365).",
                  en: "Enter a number of days (0–365).",
                  pl: "Podaj liczbę dni (0–365).",
                  sk: "Zadajte počet dní (0–365).",
                  uk: "Введіть кількість днів (0–365).",
                  vi: "Nhập số ngày (0–365).",
                })
              : fieldErrorText(errorState, ["defaults", "dueDays"], i18n)
          }
          onChangeText={(dueDays) => updateDraft({ dueDays })}
        />
        <SegmentedChoice<PaymentMethod>
          label={t("settings.documentDefaults.paymentMethod")}
          value={draft.paymentMethod}
          choices={Arr.map(PAYMENT_METHODS, (pm) => ({
            value: pm,
            label: t(`enum.paymentMethod.${pm}`),
          }))}
          onChange={(paymentMethod) => updateChoice({ paymentMethod })}
        />
        <SegmentedChoice<PaymentRounding>
          label={local({
            cs: "Zaokrouhlení celkové částky",
            en: "Total rounding",
            pl: "Zaokrąglenie kwoty całkowitej",
            sk: "Zaokrúhlenie celkovej sumy",
            uk: "Округлення загальної суми",
            vi: "Làm tròn tổng tiền",
          })}
          value={draft.paymentRounding}
          choices={Arr.map(ROUNDINGS, (r) => ({
            value: r,
            label:
              r === "none"
                ? local({
                    cs: "Bez zaokrouhlení",
                    en: "No rounding",
                    pl: "Bez zaokrąglenia",
                    sk: "Bez zaokrúhlenia",
                    uk: "Без округлення",
                    vi: "Không làm tròn",
                  })
                : local({
                    cs: "Na celé jednotky",
                    en: "Whole units",
                    pl: "Do pełnych jednostek",
                    sk: "Na celé jednotky",
                    uk: "До цілих одиниць",
                    vi: "Làm tròn đến đơn vị",
                  }),
          }))}
          onChange={(paymentRounding) => updateChoice({ paymentRounding })}
        />
        <SwitchRow
          label={local({
            cs: "Automaticky odesílat daňový doklad k platbě",
            en: "Auto-send payment tax document",
            pl: "Automatycznie wysyłaj fakturę zaliczkową",
            sk: "Automaticky odosielať daňový doklad k prijatej platbe",
            uk: "Автоматично надсилати податковий документ до отриманого платежу",
            vi: "Tự động gửi chứng từ thuế cho khoản thanh toán",
          })}
          value={draft.ptdAutoSend}
          disabled={!editable}
          onChange={(ptdAutoSend) => updateDraft({ ptdAutoSend })}
        />
        <TextField
          label={t("common.field.note")}
          value={draft.defaultNote}
          disabled={!editable}
          multiline
          error={fieldErrorText(errorState, ["defaults", "defaultNote"], i18n)}
          onChangeText={(defaultNote) => updateDraft({ defaultNote })}
        />
      </Card>
    </Section>
  );
}

/** Settings -> Document defaults (flow 10.6): billing defaults with optimistic revision check. */
export function DocumentDefaultsSection() {
  const { workspace } = useWorkspace();
  const i18n = useI18n();
  const { t } = i18n;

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

  const { draft, updateDraft, revision, setRevision, errorState, setErrorState, resetHydration } =
    useDocumentDefaultsDraft(remote.state);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const revisionRef = useRef(revision);
  revisionRef.current = revision;

  const parseDueDays = (raw: string) => {
    const parsed = Number.parseInt(Str.trim(raw), 10);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 365 ? parsed : null;
  };
  const validDueDays = parseDueDays(draft.dueDays) !== null;

  const autosave = useWorkspaceSettingsAutosave({
    workspaceId: workspace.id,
    editable,
    getRevision: () => revisionRef.current,
    makePatch: () => {
      const current = draftRef.current;
      return WorkspaceSettingsPatch.make({
        defaults: {
          currency: current.currency,
          language: current.language,
          dueDays: parseDueDays(current.dueDays) ?? 14,
          paymentMethod: current.paymentMethod,
          paymentRounding: current.paymentRounding,
          paymentTaxDocumentAutoSend: current.ptdAutoSend,
          defaultNote: Str.trim(current.defaultNote) || null,
        },
      });
    },
    validate: () => ({ valid: parseDueDays(draftRef.current.dueDays) !== null }),
    onAcknowledged: (value) => {
      revisionRef.current = value.revision;
    },
    onSaved: (value) => {
      remote.set(value);
      setRevision(value.revision);
    },
    setErrorState,
  });

  const handleUpdateDraft = (patch: Partial<DocumentDefaultsDraft>) => {
    draftRef.current = { ...draftRef.current, ...patch };
    updateDraft(patch);
    if (editable) {
      const isText = patch.dueDays !== undefined || patch.defaultNote !== undefined;
      autosave.markDirty(isText ? "text" : "discrete");
    }
  };

  const handleReload = () => {
    resetHydration();
    remote.reloadWith((store) =>
      store.lookup({ kind: "workspace", workspaceId: workspace.id, policy: "serverOnly" }),
    );
    autosave.markReloaded();
  };

  return (
    <RemoteView
      state={remote.state}
      onRetry={remote.reload}
      loading={<FormSectionSkeleton fields={5} label={t("common.state.loading")} />}
    >
      {() => (
        <View className="gap-4">
          <WorkspaceSettingsFeedback
            editable={editable}
            error={errorState}
            onReload={handleReload}
          />

          <Text variant="bodyMedium" color="onSurfaceVariant">
            {t("settings.documentDefaults.intro")}
          </Text>

          <DocumentDefaultsFields
            draft={draft}
            updateDraft={handleUpdateDraft}
            editable={editable}
            validDueDays={validDueDays}
            errorState={errorState}
          />

          {editable && (
            <AutosaveStatus
              state={autosave.state}
              onRetry={autosave.retry}
              onReload={handleReload}
            />
          )}
        </View>
      )}
    </RemoteView>
  );
}
