import type { DocumentView } from "@kvitbit/domain/contract";
import { documentRowTitle, formatDate, formatMoney } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import * as BigDecimal from "effect/BigDecimal";
import { View } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import { Badge, Card, MetaLine, Text } from "../../ui";
import { documentStatusBadge, kindBadge, settlementBadge } from "./badges";

interface SummaryProps {
  readonly doc: DocumentView;
  readonly i18n: I18n;
  readonly numberLabel: string;
  readonly contactName: string;
}

type DocumentProps = Pick<SummaryProps, "doc" | "i18n">;

export function DetailSummary({ doc, i18n, numberLabel, contactName }: SummaryProps) {
  const { t, locale } = i18n;
  const heading = documentRowTitle({
    contactName,
    number: doc.number,
    draftLabel: numberLabel,
    date: formatDate({ locale, date: doc.dates.issuedOn }),
  });
  return (
    <Card>
      <View className="flex-row items-start gap-3">
        <View className="flex-1">
          <Text variant="titleMedium" numberOfLines={2}>
            {heading.title}
          </Text>
          <MetaLine parts={heading.meta} />
        </View>
        <View className="items-end gap-0.5">
          <Text variant="titleLarge" numeric>
            {formatMoney(locale, doc.totals.gross)}
          </Text>
          {doc.totals.vatCzk !== null ? (
            <Text variant="meta" color="onSurfaceVariant" numeric>
              {`${t("common.field.vat")} ${formatMoney(locale, doc.totals.vatCzk)}`}
            </Text>
          ) : null}
        </View>
      </View>
      <SummaryBadges doc={doc} i18n={i18n} />
      <SummaryDates doc={doc} i18n={i18n} />
    </Card>
  );
}

function SummaryBadges({ doc, i18n: { t } }: DocumentProps) {
  const statusB = documentStatusBadge(doc.status, t);
  const settleB = settlementBadge(doc.settlement, doc.overdue, t);
  const kindB = kindBadge(doc.kind, t);
  return (
    <View className="flex-row flex-wrap gap-1">
      <Badge label={kindB.label} tone={kindB.tone} />
      <Badge label={statusB.label} tone={statusB.tone} />
      {doc.status === "issued" ? <Badge label={settleB.label} tone={settleB.tone} /> : null}
      {doc.locked ? <Badge label={t("enum.badge.locked")} tone="neutral" /> : null}
    </View>
  );
}

function SummaryDates({ doc, i18n: { t, locale } }: DocumentProps) {
  const currency = doc.totals.gross.currency;
  return (
    <View className="gap-1">
      <Text variant="meta" color="onSurfaceVariant" numeric>
        {`${t("documents.editor.issueDate")}: ${formatDate({ locale, date: doc.dates.issuedOn })}`}
      </Text>
      {doc.dates.taxableSupplyOn !== null ? (
        <Text variant="meta" color="onSurfaceVariant" numeric>
          {`${t("documents.editor.taxableSupplyDate")}: ${formatDate({ locale, date: doc.dates.taxableSupplyOn })}`}
        </Text>
      ) : null}
      <Text variant="meta" color="onSurfaceVariant" numeric>
        {`${t("documents.editor.dueDate")}: ${formatDate({ locale, date: doc.dates.dueOn })}`}
      </Text>
      <Text variant="meta" color="onSurfaceVariant">
        {`${t("documents.editor.paymentMethod")}: ${t(enumKey({ name: "paymentMethod", value: doc.paymentMethod }))}`}
      </Text>
      {doc.fx !== null ? (
        <Text variant="meta" color="onSurfaceVariant" numeric>
          {`${t(enumKey({ name: "fxSource", value: doc.fx.source }))}: ${doc.fx.quantity} ${currency} = ${BigDecimal.format(doc.fx.rate)} CZK${
            doc.fx.fixingDate !== null
              ? ` (${formatDate({ locale, date: doc.fx.fixingDate })})`
              : ""
          }`}
        </Text>
      ) : null}
    </View>
  );
}
