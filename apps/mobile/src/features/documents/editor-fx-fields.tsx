import type { FxRateView } from "@kvitbit/domain/contract";
import { formatDate } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import * as BigDecimal from "effect/BigDecimal";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Banner, SegmentedChoice, Text, TextField } from "../../ui";
import type { EditorDraftFields } from "./editor-state";

export interface EditorFxStatus {
  readonly fxLoading: boolean;
  readonly cnbFx: FxRateView | null;
  readonly fxUnavailable: boolean;
  readonly error: string | undefined;
}

export function EditorFxFields({
  draft,
  setDraft,
  isLocked,
  status,
}: EditorDraftFields & { readonly status: EditorFxStatus }) {
  const { t } = useI18n();
  if (draft.currency === "CZK") return null;
  return (
    <View className="gap-2">
      <SegmentedChoice
        label={t("documents.editor.fx.title")}
        value={draft.fxMode}
        choices={[
          { value: "cnb", label: t(enumKey({ name: "fxSource", value: "cnb" })) },
          { value: "manual", label: t("documents.editor.fx.manual") },
        ]}
        onChange={(mode) => {
          if (!isLocked) setDraft({ ...draft, fxMode: mode });
        }}
      />
      {draft.fxMode === "cnb" ? (
        <CnbFxRate currency={draft.currency} status={status} />
      ) : (
        <ManualFxFields draft={draft} setDraft={setDraft} isLocked={isLocked} />
      )}
      {status.error !== undefined ? (
        <Text variant="bodySmall" color="error">
          {status.error}
        </Text>
      ) : null}
    </View>
  );
}

function CnbFxRate({
  currency,
  status: { fxLoading, cnbFx, fxUnavailable },
}: {
  readonly currency: EditorDraftFields["draft"]["currency"];
  readonly status: EditorFxStatus;
}) {
  const { t, locale } = useI18n();
  if (fxLoading === true) {
    return (
      <Text variant="meta" color="onSurfaceVariant">
        {t("documents.editor.fx.loading")}
      </Text>
    );
  }
  if (cnbFx !== null) {
    return (
      <Text variant="meta" color="onSurfaceVariant" numeric>
        {t("documents.editor.fx.cnb", {
          rate: BigDecimal.format(cnbFx.rate),
          quantity: cnbFx.quantity,
          currency,
          date: formatDate({ locale, date: cnbFx.fixingDate }),
        })}
      </Text>
    );
  }
  return fxUnavailable === true ? (
    <Banner tone="warning" text={t("documents.editor.fx.unavailable")} />
  ) : null;
}

function ManualFxFields({ draft, setDraft, isLocked }: EditorDraftFields) {
  const { t } = useI18n();
  return (
    <View className="flex-row gap-2">
      <View className="flex-1">
        <TextField
          label={t("documents.editor.fx.rate")}
          value={draft.manualFxRate}
          onChangeText={(value) => setDraft({ ...draft, manualFxRate: value })}
          keyboardType="decimal-pad"
          disabled={isLocked}
          testID="editor-fx-rate"
        />
      </View>
      <View className="flex-1">
        <TextField
          label={t("documents.editor.fx.quantity")}
          value={draft.manualFxQuantity}
          onChangeText={(value) => setDraft({ ...draft, manualFxQuantity: value })}
          keyboardType="number-pad"
          disabled={isLocked}
        />
      </View>
    </View>
  );
}
