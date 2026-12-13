import type { Locale, WorkspaceSlug } from "@kvitbit/domain/contract";
import { documentRowTitle, formatDate, formatMoney } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { Badge, type BadgeTone, Banner, Card, EmptyState, ListRow, Section, Text } from "../../ui";
import type { AgingBucketKey, DecodedReport, ReceivableDocumentRow } from "./model";

const agingTone = (bucket: AgingBucketKey): BadgeTone => {
  if (bucket === "not_due") return "info";
  if (bucket === "1_30") return "warning";
  return "danger";
};

function IncompleteExpenseNotice({ count }: { readonly count: number | null }) {
  const { local } = useI18n();
  const text =
    count === null
      ? local({
          cs: "Počet neúplných nákladů v této odpovědi chybí. Součty mohou neúplné náklady vynechávat.",
          en: "This response has no incomplete expense count. Totals may exclude incomplete expenses.",
          pl: "W tej odpowiedzi brakuje liczby niekompletnych wydatków. Sumy mogą je pomijać.",
          sk: "V tejto odpovedi chýba počet neúplných nákladov. Súhrny ich môžu vynechávať.",
          uk: "У цій відповіді немає кількості неповних витрат. Підсумки можуть їх не враховувати.",
          vi: "Phản hồi này không có số lượng chi phí chưa đầy đủ. Tổng có thể chưa tính các chi phí đó.",
        })
      : count === 0
        ? local({
            cs: "Při vytvoření přehledu nebyly v pracovním prostoru žádné neúplné náklady.",
            en: "No incomplete expenses were present in this workspace when the report was generated.",
            pl: "W chwili tworzenia raportu w obszarze roboczym nie było niekompletnych wydatków.",
            sk: "Pri vytvorení prehľadu neboli v pracovnom priestore žiadne neúplné náklady.",
            uk: "На момент створення звіту в робочому просторі не було неповних витрат.",
            vi: "Khi tạo báo cáo, không có chi phí chưa đầy đủ trong không gian làm việc này.",
          })
        : local({
            cs: `V pracovním prostoru je ${count} neúplných nákladů, které tento přehled nezahrnuje.`,
            en: `${count} incomplete expenses exist in this workspace and are excluded from this report.`,
            pl: `W obszarze roboczym jest ${count} niekompletnych wydatków, które raport pomija.`,
            sk: `V pracovnom priestore je ${count} neúplných nákladov, ktoré tento prehľad nezahŕňa.`,
            uk: `У робочому просторі є ${count} неповних витрат, які не враховано у звіті.`,
            vi: `Không gian làm việc có ${count} chi phí chưa đầy đủ và báo cáo này không tính chúng.`,
          });
  return <Banner tone={count === 0 ? "info" : "warning"} text={text} />;
}

const agingLabel = (local: ReturnType<typeof useI18n>["local"], bucket: AgingBucketKey): string => {
  switch (bucket) {
    case "not_due":
      return local({
        cs: "Před splatností",
        en: "Not due",
        pl: "Przed terminem",
        sk: "Pred splatnosťou",
        uk: "Термін не настав",
        vi: "Chưa đến hạn",
      });
    case "1_30":
      return local({
        cs: "1–30 dní po splatnosti",
        en: "1–30 days overdue",
        pl: "1–30 dni po terminie",
        sk: "1–30 dní po splatnosti",
        uk: "1–30 днів прострочення",
        vi: "Quá hạn 1–30 ngày",
      });
    case "31_60":
      return local({
        cs: "31–60 dní po splatnosti",
        en: "31–60 days overdue",
        pl: "31–60 dni po terminie",
        sk: "31–60 dní po splatnosti",
        uk: "31–60 днів прострочення",
        vi: "Quá hạn 31–60 ngày",
      });
    case "61_90":
      return local({
        cs: "61–90 dní po splatnosti",
        en: "61–90 days overdue",
        pl: "61–90 dni po terminie",
        sk: "61–90 dní po splatnosti",
        uk: "61–90 днів прострочення",
        vi: "Quá hạn 61–90 ngày",
      });
    case "over_90":
      return local({
        cs: "Nad 90 dní po splatnosti",
        en: "Over 90 days overdue",
        pl: "Ponad 90 dni po terminie",
        sk: "Viac ako 90 dní po splatnosti",
        uk: "Понад 90 днів прострочення",
        vi: "Quá hạn trên 90 ngày",
      });
  }
};

function VatSummaryReportBody({
  data,
}: {
  readonly data: Extract<DecodedReport, { report: "vat_summary" }>;
}) {
  const { t, local, locale } = useI18n();
  return (
    <>
      <Banner
        tone="info"
        text={local({
          cs: "Orientační souhrn DPH v CZK. Nenahrazuje daňové přiznání.",
          en: "Informational VAT summary in CZK. Not a tax filing.",
          pl: "Orientacyjne zestawienie VAT w CZK. Nie zastępuje deklaracji podatkowej.",
          sk: "Orientačný prehľad DPH v CZK. Nenahrádza daňové priznanie.",
          uk: "Довідковий підсумок ПДВ у CZK. Не замінює податкову декларацію.",
          vi: "Tổng hợp thuế GTGT bằng CZK chỉ để tham khảo. Không thay thế tờ khai thuế.",
        })}
      />
      <IncompleteExpenseNotice count={data.incomplete} />
      <View className="flex-row flex-wrap gap-2">
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.vat.output")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.output)}
          </Text>
        </Card>
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.vat.input")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.input)}
          </Text>
        </Card>
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.vat.balance")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.payable)}
          </Text>
        </Card>
      </View>

      <Section title={t("reports.suite.vat.output")}>
        {data.output.length === 0 ? (
          <Text variant="meta" color="onSurfaceVariant">
            {t("reports.suite.empty")}
          </Text>
        ) : (
          Arr.map(data.output, (line) => (
            <ListRow
              key={`out-${line.month}-${line.treatment}-${line.ratePercent}`}
              title={`${line.month} · ${t(`enum.vatTreatment.${line.treatment}`)} (${line.ratePercent} %)`}
              subtitle={`${t("expenses.editor.base")}: ${formatMoney(locale, line.base)} · ${line.documents.length}×`}
              trailing={formatMoney(locale, line.vat)}
            />
          ))
        )}
      </Section>

      <Section title={t("reports.suite.vat.input")}>
        {data.input.length === 0 ? (
          <Text variant="meta" color="onSurfaceVariant">
            {t("reports.suite.empty")}
          </Text>
        ) : (
          Arr.map(data.input, (line) => (
            <ListRow
              key={`in-${line.month}-${line.treatment}-${line.ratePercent}`}
              title={`${line.month} · ${t(`enum.vatTreatment.${line.treatment}`)} (${line.ratePercent} %)`}
              subtitle={`${t("expenses.editor.base")}: ${formatMoney(locale, line.base)} · ${line.documents.length}×`}
              trailing={formatMoney(locale, line.vat)}
            />
          ))
        )}
      </Section>
    </>
  );
}

function ProfitReportBody({
  data,
}: {
  readonly data: Extract<DecodedReport, { report: "profit" }>;
}) {
  const { t, locale } = useI18n();
  return (
    <>
      <IncompleteExpenseNotice count={data.incomplete} />
      <View className="flex-row flex-wrap gap-2">
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.profit.revenue")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.revenue)}
          </Text>
        </Card>
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.profit.expenses")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.expenses)}
          </Text>
        </Card>
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.profit.result")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.profit)}
          </Text>
        </Card>
      </View>
      {data.rows.length === 0 ? (
        <EmptyState title={t("reports.suite.empty")} />
      ) : (
        <Section title={t("enum.reportKind.profit")}>
          {Arr.map(data.rows, (row) => (
            <ListRow
              key={row.month}
              title={row.month}
              subtitle={`${t("reports.suite.profit.revenue")}: ${formatMoney(locale, row.revenue)} · ${t("reports.suite.profit.expenses")}: ${formatMoney(locale, row.expenses)}`}
              trailing={formatMoney(locale, row.profit)}
            />
          ))}
        </Section>
      )}
    </>
  );
}

function ReceivablesReportBody({
  data,
  workspaceSlug,
}: {
  readonly data: Extract<DecodedReport, { report: "receivables" }>;
  readonly workspaceSlug: WorkspaceSlug;
}) {
  const { t, locale, local } = useI18n();
  return (
    <>
      <View className="flex-row flex-wrap gap-2">
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.receivables.unpaid")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.total)}
          </Text>
        </Card>
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.receivables.overdue")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.overdue.total)}
          </Text>
          <Text variant="meta" color="onSurfaceVariant">
            {data.overdue.count}×
          </Text>
        </Card>
      </View>

      {Arr.every(data.buckets, (b) => b.documents.length === 0) ? (
        <EmptyState title={t("reports.suite.empty")} />
      ) : (
        Arr.map(
          Arr.filter(data.buckets, (b) => b.count > 0),
          (b) => (
            <Section
              key={b.bucket}
              title={`${agingLabel(local, b.bucket)} (${b.count})`}
              action={<Badge label={formatMoney(locale, b.total)} tone={agingTone(b.bucket)} />}
            >
              {Arr.map(b.documents, (doc) => (
                <ReceivableDocumentListRow
                  key={doc.id}
                  doc={doc}
                  locale={locale}
                  workspaceSlug={workspaceSlug}
                />
              ))}
            </Section>
          ),
        )
      )}
    </>
  );
}

function ReceivableDocumentListRow({
  doc,
  locale,
  workspaceSlug,
}: {
  readonly doc: ReceivableDocumentRow;
  readonly locale: Locale;
  readonly workspaceSlug: WorkspaceSlug;
}) {
  const row = documentRowTitle({
    contactName: doc.contact.name,
    number: doc.number,
    date: doc.dueOn === null ? null : formatDate({ locale, date: doc.dueOn }),
    fallbackLabel: doc.id,
  });
  return (
    <ListRow
      title={row.title}
      subtitle={row.meta}
      trailing={formatMoney(locale, doc.outstandingCzk)}
      {...(doc.currency !== "CZK" ? { trailingSub: formatMoney(locale, doc.outstanding) } : {})}
      onPress={() =>
        navigate({
          _tag: "Document",
          ws: workspaceSlug,
          id: doc.id,
          tab: "preview",
        })
      }
    />
  );
}

function AmountsReportBody({
  data,
}: {
  readonly data: Extract<DecodedReport, { report: "expenses" | "revenue" }>;
}) {
  const { t, locale } = useI18n();
  return (
    <>
      {data.report === "expenses" && <IncompleteExpenseNotice count={data.incomplete} />}
      <View className="flex-row flex-wrap gap-2">
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("expenses.editor.base")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.net)}
          </Text>
        </Card>
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("common.field.vat")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.vat)}
          </Text>
        </Card>
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("common.field.total")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.gross)}
          </Text>
        </Card>
      </View>
      {data.rows.length === 0 ? (
        <EmptyState title={t("reports.suite.empty")} />
      ) : (
        <Section title={t(`enum.reportKind.${data.report}`)}>
          {Arr.map(data.rows, (row) => (
            <ListRow
              key={row.key}
              title={row.label ?? (row.key === "" ? t("common.state.none") : row.key)}
              subtitle={`${row.count}× · ${t("expenses.editor.base")}: ${formatMoney(locale, row.net)}`}
              trailing={formatMoney(locale, row.gross)}
              {...(row.original !== null ? { trailingSub: formatMoney(locale, row.original) } : {})}
            />
          ))}
        </Section>
      )}
    </>
  );
}

function CashflowReportBody({
  data,
}: {
  readonly data: Extract<DecodedReport, { report: "cashflow" }>;
}) {
  const { t, locale } = useI18n();
  return (
    <>
      <View className="flex-row flex-wrap gap-2">
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.cashflow.in")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.in)}
          </Text>
        </Card>
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.cashflow.out")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.out)}
          </Text>
        </Card>
        <Card className="min-w-35 flex-1">
          <Text variant="labelMedium" color="onSurfaceVariant">
            {t("reports.suite.cashflow.net")}
          </Text>
          <Text variant="titleMedium" numeric>
            {formatMoney(locale, data.totals.net)}
          </Text>
        </Card>
      </View>
      {data.points.length === 0 ? (
        <EmptyState title={t("reports.suite.empty")} />
      ) : (
        <Section title={t("enum.reportKind.cashflow")}>
          {Arr.map(data.points, (pt) => (
            <ListRow
              key={pt.month}
              title={pt.month}
              subtitle={`+ ${formatMoney(locale, pt.in)} / − ${formatMoney(locale, pt.out)}`}
              trailing={formatMoney(locale, pt.net)}
            />
          ))}
        </Section>
      )}
    </>
  );
}

export function ReportBody({
  data,
  workspaceSlug,
}: {
  readonly data: DecodedReport;
  readonly workspaceSlug: WorkspaceSlug;
}) {
  switch (data.report) {
    case "vat_summary":
      return <VatSummaryReportBody data={data} />;
    case "profit":
      return <ProfitReportBody data={data} />;
    case "receivables":
      return <ReceivablesReportBody data={data} workspaceSlug={workspaceSlug} />;
    case "revenue":
    case "expenses":
      return <AmountsReportBody data={data} />;
    case "cashflow":
      return <CashflowReportBody data={data} />;
  }
}
