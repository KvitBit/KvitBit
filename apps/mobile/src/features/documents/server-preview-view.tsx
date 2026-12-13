import type { VatBreakdown } from "@kvitbit/domain/contract";
import { isRetryable } from "@kvitbit/ui-port/api";
import { formatMoney } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import type { ReactNode } from "react";
import { View } from "react-native";
import type { LocalCopy } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { Banner, Card, Skeleton, Text } from "../../ui";
import { requestErrorText } from "./request-mutation";
import type { ServerPreview } from "./server-preview";

const previewTitle: LocalCopy = {
  cs: "Náhled ze serveru",
  en: "Server preview",
  pl: "Podgląd z serwera",
  sk: "Náhľad zo servera",
  uk: "Попередній перегляд із сервера",
  vi: "Bản xem trước từ máy chủ",
};

/** Card that keeps its row layout while loading, so the result resolves in place. */
export function ServerPreviewCard<A>({
  preview,
  rows,
  testID,
  children,
}: {
  readonly preview: ServerPreview<A>;
  readonly rows: number;
  readonly testID: string;
  readonly children: (value: A) => ReactNode;
}) {
  const i18n = useI18n();
  if (preview._tag === "Off") return null;
  if (preview._tag === "Failed") {
    const message = requestErrorText(preview.error, i18n);
    if (preview.retry === undefined || !isRetryable(preview.error))
      return <Banner text={message} />;
    return (
      <Banner
        text={message}
        action={{ label: i18n.t("common.action.retry"), onPress: preview.retry }}
      />
    );
  }
  return (
    <View testID={testID}>
      <Card>
        <Text variant="labelMedium" color="onSurfaceVariant">
          {i18n.local(previewTitle)}
        </Text>
        {preview._tag === "Ready" ? (
          children(preview.value)
        ) : (
          <View
            className="gap-2"
            accessibilityRole="progressbar"
            accessibilityLabel={i18n.local(previewTitle)}
            testID={`${testID}-loading`}
          >
            {Arr.makeBy(rows, (row) => (
              <View key={row} className="min-h-6 flex-row items-center justify-between gap-3">
                <Skeleton className="h-4 w-28" />
                <Skeleton className="h-4 w-20" />
              </View>
            ))}
          </View>
        )}
      </Card>
    </View>
  );
}

export function PreviewRow({
  label,
  value,
  strong,
  testID,
}: {
  readonly label: string;
  readonly value: string;
  readonly strong?: boolean;
  readonly testID?: string;
}) {
  const emphasis = strong === true;
  const variant = emphasis ? "titleMedium" : "bodyMedium";
  return (
    <View className="min-h-6 flex-row flex-wrap items-center justify-between gap-x-3">
      <Text
        variant={variant}
        {...(emphasis ? {} : { color: "onSurfaceVariant" })}
        className="shrink"
      >
        {label}
      </Text>
      <Text variant={variant} numeric testID={testID}>
        {value}
      </Text>
    </View>
  );
}

/** Net, VAT and gross exactly as the server calculated them. */
export function PreviewTotalsRows({
  totals,
  testID,
}: {
  readonly totals: VatBreakdown;
  readonly testID: string;
}) {
  const { t, locale } = useI18n();
  return (
    <>
      <PreviewRow
        label={t("documents.editor.totals.subtotalExclVat")}
        value={formatMoney(locale, totals.net)}
      />
      <PreviewRow label={t("common.field.vat")} value={formatMoney(locale, totals.vat)} />
      <PreviewRow
        label={t("documents.editor.totals.totalDue")}
        value={formatMoney(locale, totals.gross)}
        strong
        testID={`${testID}-total`}
      />
    </>
  );
}
