import { CurrencyCode, type DocumentView, MoneyMath } from "@kvitbit/domain/contract";
import { formatMoney, formatVatRate } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { Card, Section, Text } from "../../ui";
import type { EditorCalculation } from "./editor-calculation";
import type { EditorDraft } from "./editor-model";
import { type ServerPreview, TOTALS_ROWS } from "./server-preview";
import { PreviewTotalsRows, ServerPreviewCard } from "./server-preview-view";

export function EditorPreview({
  preview,
  serverPreview,
  currency,
  showVat,
  pricesIncludeVat,
}: {
  readonly preview: EditorCalculation["preview"];
  readonly serverPreview: ServerPreview<Pick<DocumentView, "totals">>;
  readonly currency: EditorDraft["currency"];
  readonly showVat: boolean;
  readonly pricesIncludeVat: EditorDraft["pricesIncludeVat"];
}) {
  const { local } = useI18n();
  if (preview !== null)
    return (
      <PreviewTotals
        preview={preview}
        serverPreview={serverPreview}
        currency={currency}
        showVat={showVat}
      />
    );
  if (pricesIncludeVat !== null || !showVat) return null;
  return (
    <Text variant="meta" color="onSurfaceVariant">
      {local({
        cs: "Pro náhled vyberte, zda ceny zahrnují DPH.",
        en: "Choose a VAT pricing basis to preview changes.",
        pl: "Aby zobaczyć podgląd, wybierz, czy ceny zawierają VAT.",
        sk: "Pre náhľad vyberte, či sú ceny vrátane DPH.",
        uk: "Щоб переглянути зміни, виберіть, чи ціни включають ПДВ.",
        vi: "Chọn giá đã gồm hay chưa gồm thuế GTGT để xem trước thay đổi.",
      })}
    </Text>
  );
}

type Preview = NonNullable<EditorCalculation["preview"]>;

function PreviewTotals({
  preview,
  serverPreview,
  currency,
  showVat,
}: {
  readonly preview: Preview;
  readonly serverPreview: ServerPreview<Pick<DocumentView, "totals">>;
  readonly currency: EditorDraft["currency"];
  readonly showVat: boolean;
}) {
  const { t, locale } = useI18n();
  return (
    <Section title={t("documents.editor.section.preview")}>
      <Card>
        {Arr.map(preview.breakdown.buckets, (bucket) => (
          <PreviewVatBucket
            key={`${bucket.treatment}-${String(bucket.ratePercent)}`}
            bucket={bucket}
            currency={currency}
          />
        ))}
        <View className="flex-row items-center justify-between gap-3">
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {t("documents.editor.totals.subtotalExclVat")}
          </Text>
          <Text variant="bodyMedium" numeric>
            {formatMoney(locale, preview.breakdown.net)}
          </Text>
        </View>
        <View className="flex-row items-center justify-between gap-3">
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {t("common.field.vat")}
          </Text>
          <Text variant="bodyMedium" numeric>
            {formatMoney(locale, preview.breakdown.vat)}
          </Text>
        </View>
        <View className="flex-row items-center justify-between gap-3">
          <Text variant="titleMedium">{t("documents.editor.totals.totalDue")}</Text>
          <Text variant="titleMedium" numeric testID="editor-preview-total">
            {formatMoney(locale, preview.breakdown.gross)}
          </Text>
        </View>
        {preview.breakdown.vatCzk !== null && (
          <View className="flex-row items-center justify-between gap-3">
            <Text variant="meta" color="onSurfaceVariant">
              {`${t("common.field.vat")} (CZK)`}
            </Text>
            <Text variant="meta" color="onSurfaceVariant" numeric testID="editor-preview-vat-czk">
              {formatMoney(locale, preview.breakdown.vatCzk)}
            </Text>
          </View>
        )}
        {!showVat && (
          <Text variant="meta" color="onSurfaceVariant">
            {t("documents.editor.nonVatFooter")}
          </Text>
        )}
      </Card>
      <ServerPreviewCard preview={serverPreview} rows={TOTALS_ROWS} testID="editor-server-preview">
        {(value) => <PreviewTotalsRows totals={value.totals} testID="editor-server-preview" />}
      </ServerPreviewCard>
    </Section>
  );
}

function PreviewVatBucket({
  bucket,
  currency,
}: {
  readonly bucket: Preview["breakdown"]["buckets"][number];
  readonly currency: EditorDraft["currency"];
}) {
  const { t, locale } = useI18n();
  return (
    <View className="flex-row items-center justify-between gap-3">
      <Text variant="bodyMedium" className="flex-1">
        {`${t(enumKey({ name: "vatTreatment", value: bucket.treatment }))} (${formatVatRate(locale, Number(BigDecimal.format(bucket.ratePercent)))})`}
      </Text>
      <View className="items-end gap-0.5">
        <Text variant="bodyMedium" numeric>
          {`${t("documents.editor.totals.base")} ${formatMoney(
            locale,
            MoneyMath.make(bucket.base, currency),
          )} · ${t("common.field.vat")} ${formatMoney(
            locale,
            MoneyMath.make(bucket.vat, currency),
          )}`}
        </Text>
        {bucket.vatCzk !== null && (
          <Text variant="meta" color="onSurfaceVariant" numeric>
            {`CZK ${t("common.field.vat")}: ${formatMoney(
              locale,
              MoneyMath.make(bucket.vatCzk, CurrencyCode.make("CZK")),
            )}`}
          </Text>
        )}
      </View>
    </View>
  );
}
