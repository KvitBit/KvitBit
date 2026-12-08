import { CurrencyCode, type DocumentView, MoneyMath } from "@kvitbit/domain/contract";
import { formatBankAccount, formatMoney, formatVatRate } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import { View } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import { Card, Section, Text } from "../../ui";
import { type ContactSnapshotView, formatAddress, parseIssuerSnapshot } from "./codecs";

interface DocumentProps {
  readonly doc: DocumentView;
  readonly i18n: I18n;
}

export function DetailParties({
  doc,
  i18n: { t, local },
  contact,
}: DocumentProps & { readonly contact: ContactSnapshotView }) {
  const issuer = parseIssuerSnapshot(doc.issuer);
  return (
    <Section title={t("documents.editor.section.parties")}>
      <Card>
        <Text variant="labelMedium" color="onSurfaceVariant">
          {local({
            cs: "Dodavatel",
            en: "Issuer",
            pl: "Sprzedawca",
            sk: "Dodávateľ",
            uk: "Постачальник",
            vi: "Bên bán",
          })}
        </Text>
        <Text variant="titleSmall">{issuer.name}</Text>
        <PartyAddressAndTaxIds party={issuer} />
        {issuer.bankAccount !== null && (
          <Text variant="meta" color="onSurfaceVariant" numeric>
            {`${t("documents.editor.bankAccount")}: ${
              formatBankAccount({
                ...issuer.bankAccount,
                currency: doc.totals.gross.currency,
              }) ?? ""
            }`}
          </Text>
        )}

        <View className="h-2" />

        <Text variant="labelMedium" color="onSurfaceVariant">
          {t("documents.editor.contact")}
        </Text>
        <Text variant="titleSmall">{contact.name}</Text>
        <PartyAddressAndTaxIds party={contact} />
        {contact.billingEmails.length > 0 && (
          <Text variant="meta" color="onSurfaceVariant">
            {Arr.join(contact.billingEmails, ", ")}
          </Text>
        )}
      </Card>
    </Section>
  );
}

function PartyAddressAndTaxIds({
  party,
}: {
  readonly party: Pick<ContactSnapshotView, "address" | "ico" | "dic">;
}) {
  const address = formatAddress(party.address);
  return (
    <>
      {address !== "" && (
        <Text variant="meta" color="onSurfaceVariant">
          {address}
        </Text>
      )}
      <PartyTaxIds ico={party.ico} dic={party.dic} />
    </>
  );
}

function PartyTaxIds({ ico, dic }: Pick<ContactSnapshotView, "ico" | "dic">) {
  if (ico === null && dic === null) return null;
  const ids = [ico === null ? null : `IČO ${ico}`, dic === null ? null : `DIČ ${dic}`];
  return (
    <Text variant="meta" color="onSurfaceVariant" numeric>
      {Arr.join(
        Arr.filter(ids, (part): part is string => part !== null),
        " · ",
      )}
    </Text>
  );
}

export function DetailTotals({ doc, i18n: { t, locale } }: DocumentProps) {
  const currency = doc.totals.gross.currency;
  return (
    <Section title={t("documents.editor.totals.total")}>
      <Card>
        {Arr.map(doc.totals.buckets, (bucket) => (
          <View
            key={`${bucket.treatment}-${String(bucket.ratePercent)}`}
            className="flex-row items-center justify-between gap-3"
          >
            <View className="flex-1">
              <Text variant="bodyMedium">
                {`${t(enumKey({ name: "vatTreatment", value: bucket.treatment }))} (${formatVatRate(locale, Number(BigDecimal.format(bucket.ratePercent)))})`}
              </Text>
              <Text variant="meta" color="onSurfaceVariant" numeric>
                {`${t("documents.editor.totals.base")}: ${formatMoney(
                  locale,
                  MoneyMath.make(bucket.base, currency),
                )}`}
              </Text>
            </View>
            <View className="items-end gap-0.5">
              <Text variant="bodyMedium" numeric>
                {formatMoney(locale, MoneyMath.make(bucket.vat, currency))}
              </Text>
              {bucket.vatCzk !== null && (
                <Text variant="meta" color="onSurfaceVariant" numeric>
                  {formatMoney(locale, MoneyMath.make(bucket.vatCzk, CurrencyCode.make("CZK")))}
                </Text>
              )}
            </View>
          </View>
        ))}

        <View className="h-2" />

        <View className="flex-row items-center justify-between gap-3">
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {t("documents.editor.totals.subtotalExclVat")}
          </Text>
          <Text variant="bodyMedium" numeric>
            {formatMoney(locale, doc.totals.net)}
          </Text>
        </View>
        <View className="flex-row items-center justify-between gap-3">
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {t("common.field.vat")}
          </Text>
          <Text variant="bodyMedium" numeric>
            {formatMoney(locale, doc.totals.vat)}
          </Text>
        </View>
        {!BigDecimal.isZero(doc.totals.roundingAdjustment.amount) && (
          <View className="flex-row items-center justify-between gap-3">
            <Text variant="bodyMedium" color="onSurfaceVariant">
              {t("documents.editor.totals.rounding")}
            </Text>
            <Text variant="bodyMedium" numeric>
              {formatMoney(locale, doc.totals.roundingAdjustment, { signed: true })}
            </Text>
          </View>
        )}
        <View className="flex-row items-center justify-between gap-3">
          <Text variant="titleMedium">{t("documents.editor.totals.totalDue")}</Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, doc.totals.gross)}
          </Text>
        </View>
        {doc.totals.vatCzk !== null && (
          <View className="flex-row items-center justify-between gap-3">
            <Text variant="meta" color="onSurfaceVariant">
              {`${t("common.field.vat")} (CZK)`}
            </Text>
            <Text variant="meta" color="onSurfaceVariant" numeric>
              {formatMoney(locale, doc.totals.vatCzk)}
            </Text>
          </View>
        )}
        {Arr.map(doc.statutoryNotes, (note) => (
          <Text key={note.text} variant="meta" color="onSurfaceVariant">
            {note.text}
          </Text>
        ))}
      </Card>
    </Section>
  );
}
