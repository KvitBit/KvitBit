import type {
  CurrencyCode,
  DocumentView,
  Locale,
  PdfTemplate,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import { MoneyMath } from "@kvitbit/domain/contract";
import {
  formatDateTime,
  formatMoney,
  formatQuantity,
  formatVatRate,
} from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import Ban from "lucide-react-native/icons/ban";
import Copy from "lucide-react-native/icons/copy";
import CreditCard from "lucide-react-native/icons/credit-card";
import Download from "lucide-react-native/icons/download";
import FileCheck2 from "lucide-react-native/icons/file-check-corner";
import FileMinus2 from "lucide-react-native/icons/file-minus-corner";
import Lock from "lucide-react-native/icons/lock";
import Unlock from "lucide-react-native/icons/lock-open";
import Mail from "lucide-react-native/icons/mail";
import Edit3 from "lucide-react-native/icons/pen-line";
import Send from "lucide-react-native/icons/send";
import Share2 from "lucide-react-native/icons/share-2";
import Trash2 from "lucide-react-native/icons/trash";
import type { ComponentProps } from "react";
import { View } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import { navigate } from "../../navigation/routes";
import {
  Badge,
  Button,
  Card,
  ListRow,
  LocaleSelect,
  Section,
  SegmentedChoice,
  Text,
} from "../../ui";
import { type DocumentActionFlags, deliveryStatusTone } from "./badges";
import { type ContactSnapshotView, type LineItemView, parseIssuerSnapshot } from "./codecs";
import type { DetailActions, DetailDialog } from "./detail-actions";
import { DetailParties, DetailTotals } from "./detail-overview-totals";

export interface DetailPdfOptions {
  readonly pdfTemplate: PdfTemplate;
  readonly setPdfTemplate: (value: PdfTemplate) => void;
  readonly pdfLanguage: Locale;
  readonly setPdfLanguage: (value: Locale) => void;
}

interface OverviewProps {
  readonly doc: DocumentView;
  readonly i18n: I18n;
  readonly workspaceSlug: WorkspaceSlug;
  readonly contact: ContactSnapshotView;
  readonly lines: ReadonlyArray<LineItemView>;
  readonly flags: DocumentActionFlags;
  readonly handlers: DetailActions;
  readonly busyAction: string | null;
  readonly setActiveDialog: (value: DetailDialog) => void;
  readonly pdf: DetailPdfOptions;
}

export function DetailOverview({
  doc,
  i18n,
  workspaceSlug,
  contact,
  lines,
  flags,
  handlers,
  busyAction,
  setActiveDialog,
  pdf,
}: OverviewProps) {
  return (
    <View className="gap-4">
      <LifecycleActions
        doc={doc}
        i18n={i18n}
        workspaceSlug={workspaceSlug}
        flags={flags}
        handlers={handlers}
        busyAction={busyAction}
        setActiveDialog={setActiveDialog}
      />
      <PdfActions doc={doc} i18n={i18n} handlers={handlers} busyAction={busyAction} pdf={pdf} />
      <DetailParties doc={doc} i18n={i18n} contact={contact} />
      <LineItems doc={doc} i18n={i18n} lines={lines} currency={doc.totals.gross.currency} />
      <DetailTotals doc={doc} i18n={i18n} />
      <RelatedDocuments doc={doc} i18n={i18n} workspaceSlug={workspaceSlug} />
      <Deliveries doc={doc} i18n={i18n} />
    </View>
  );
}

function AvailableAction({
  visible,
  ...props
}: ComponentProps<typeof Button> & { readonly visible: boolean }) {
  return visible ? <Button {...props} /> : null;
}

type LifecycleProps = Omit<OverviewProps, "contact" | "lines" | "pdf">;

function LifecycleActions({
  doc,
  i18n: { t, local },
  workspaceSlug,
  flags,
  handlers,
  busyAction,
  setActiveDialog,
}: LifecycleProps) {
  const { handleIssue, handleIssueFinalInvoice, handleLock, handleDiscard } = handlers;
  return (
    <Section
      title={local({
        cs: "Akce",
        en: "Actions",
        pl: "Akcje",
        sk: "Akcie",
        uk: "Дії",
        vi: "Thao tác",
      })}
    >
      <Card>
        <View className="flex-row flex-wrap gap-2">
          <AvailableAction
            visible={flags.canIssue}
            kind="filled"
            icon={Send}
            label={t("documents.detail.actions.issue")}
            busy={busyAction === "issue"}
            testID="detail-action-issue"
            onPress={() => handleIssue(doc)}
          />
          <AvailableAction
            visible={flags.canEdit}
            kind="tonal"
            icon={Edit3}
            label={t("documents.detail.actions.edit")}
            testID="detail-action-edit"
            onPress={() => navigate({ _tag: "DocumentEdit", ws: workspaceSlug, id: doc.id })}
          />
          <AvailableAction
            visible={flags.canRecordPayment}
            kind="filled"
            icon={CreditCard}
            label={t("documents.detail.actions.recordPayment")}
            testID="detail-action-payment"
            onPress={() => setActiveDialog("payment")}
          />
          <AvailableAction
            visible={flags.canSendEmail}
            kind="tonal"
            icon={Mail}
            label={t("documents.detail.actions.send")}
            testID="detail-action-send"
            onPress={() => setActiveDialog("send")}
          />
          <AvailableAction
            visible={flags.canIssueFinalInvoice}
            kind="tonal"
            icon={FileCheck2}
            label={t("documents.detail.actions.finalInvoice")}
            busy={busyAction === "final"}
            testID="detail-action-final"
            onPress={() => handleIssueFinalInvoice(doc)}
          />
          <AvailableAction
            visible={flags.canCreateCreditNote}
            kind="outlined"
            icon={FileMinus2}
            label={t("documents.detail.actions.creditNote")}
            testID="detail-action-credit-note"
            onPress={() => setActiveDialog("correct")}
          />
          <AvailableAction
            visible={flags.canLock}
            kind="outlined"
            icon={Lock}
            label={t("documents.detail.lock")}
            busy={busyAction === "lock"}
            testID="detail-action-lock"
            onPress={() => handleLock(doc)}
          />
          <AvailableAction
            visible={flags.canUnlock}
            kind="outlined"
            icon={Unlock}
            label={t("documents.detail.unlock")}
            testID="detail-action-unlock"
            onPress={() => setActiveDialog("unlock")}
          />
          <AvailableAction
            visible={flags.canDuplicate}
            kind="outlined"
            icon={Copy}
            label={t("documents.detail.actions.duplicate")}
            testID="detail-action-duplicate"
            onPress={() =>
              navigate({
                _tag: "DocumentNew",
                ws: workspaceSlug,
                kind: doc.kind === "proforma" ? "proforma" : "invoice",
                from: { _tag: "Duplicate", id: doc.id },
              })
            }
          />
          <AvailableAction
            visible={flags.canCancel}
            kind="danger"
            icon={Ban}
            label={t("documents.detail.actions.cancel")}
            testID="detail-action-cancel"
            onPress={() => setActiveDialog("cancel")}
          />
          <AvailableAction
            visible={flags.canDiscard}
            kind="danger"
            icon={Trash2}
            label={t("documents.editor.discard")}
            busy={busyAction === "discard"}
            testID="detail-action-discard"
            onPress={() => handleDiscard(doc)}
          />
        </View>
      </Card>
    </Section>
  );
}

type PdfProps = Pick<OverviewProps, "doc" | "i18n" | "handlers" | "busyAction" | "pdf">;

function PdfActions({ doc, i18n: { t }, handlers: { handlePdf }, busyAction, pdf }: PdfProps) {
  const { pdfTemplate, setPdfTemplate, pdfLanguage, setPdfLanguage } = pdf;
  return (
    <Section title={t("documents.detail.tab.pdf")}>
      <Card>
        <SegmentedChoice
          label={t("shared.pdfPreview.template")}
          value={pdfTemplate}
          choices={[
            {
              value: "classic",
              label: t(enumKey({ name: "pdfTemplate", value: "classic" })),
            },
            {
              value: "modern_minimal",
              label: t(enumKey({ name: "pdfTemplate", value: "modern_minimal" })),
            },
          ]}
          onChange={setPdfTemplate}
        />
        <LocaleSelect
          label={t("shared.pdfPreview.language")}
          value={pdfLanguage}
          onChange={setPdfLanguage}
          testID="detail-pdf-language"
        />
        <View className="flex-row flex-wrap gap-2">
          <Button
            kind="tonal"
            icon={Download}
            label={t("documents.detail.actions.downloadPdf")}
            busy={busyAction === "pdf-open"}
            testID="detail-pdf-download"
            onPress={() => handlePdf(doc, "open")}
          />
          <Button
            kind="outlined"
            icon={Share2}
            label={t("common.action.share")}
            busy={busyAction === "pdf-share"}
            testID="detail-pdf-share"
            onPress={() => handlePdf(doc, "share")}
          />
        </View>
      </Card>
    </Section>
  );
}

function LineItems({
  doc,
  i18n: { t, locale },
  lines,
  currency,
}: Pick<OverviewProps, "doc" | "i18n" | "lines"> & { readonly currency: CurrencyCode }) {
  const issuer = parseIssuerSnapshot(doc.issuer);
  const showVat =
    issuer.regime === "vat_payer" || Arr.some(lines, (l) => l.treatment !== "outside_scope");
  const inclVat = doc.pricesIncludeVat ?? doc.kind === "payment_tax_document";
  let totalLabel = t("documents.editor.line.total");
  if (showVat) {
    totalLabel = inclVat
      ? t("documents.editor.line.totalInclVat")
      : t("documents.editor.line.totalExclVat");
  }
  return (
    <Section
      title={t("documents.editor.section.lines")}
      action={
        <Text variant="meta" color="onSurfaceVariant">
          {totalLabel}
        </Text>
      }
    >
      <Card density="list">
        {Arr.map(lines, (line) => (
          <ListRow
            key={line.id}
            title={line.description}
            subtitle={`${formatQuantity({ locale, value: line.quantity })}${(line.unit ?? "") !== "" ? ` ${line.unit}` : ""} × ${formatMoney(
              locale,
              MoneyMath.make(line.unitPrice, currency),
            )} · ${t("common.field.vat")} ${formatVatRate(locale, Number(BigDecimal.format(line.ratePercent)))}`}
            trailing={formatMoney(locale, MoneyMath.make(line.amount, currency))}
          />
        ))}
      </Card>
    </Section>
  );
}

function RelatedDocuments({
  doc,
  i18n: { t },
  workspaceSlug,
}: Pick<OverviewProps, "doc" | "i18n" | "workspaceSlug">) {
  if (doc.related.length === 0) return null;
  return (
    <Section title={t("documents.detail.related")}>
      <Card density="list">
        {Arr.map(doc.related, (rel) => (
          <ListRow
            key={`${rel.relation}-${rel.id}`}
            testID={`related-doc-${rel.id}`}
            title={rel.number}
            subtitle={`${t(enumKey({ name: "documentRelation", value: rel.relation }))} · ${t(enumKey({ name: "documentKind", value: rel.kind }))}`}
            onPress={() =>
              navigate({
                _tag: "Document",
                ws: workspaceSlug,
                id: rel.id,
                tab: "preview",
              })
            }
          />
        ))}
      </Card>
    </Section>
  );
}

function Deliveries({ doc, i18n: { t, locale } }: Pick<OverviewProps, "doc" | "i18n">) {
  if (doc.deliveries.length === 0) return null;
  return (
    <Section title={t("documents.detail.deliveries")}>
      <Card density="list">
        {Arr.map(doc.deliveries, (del) => (
          <ListRow
            key={del.id}
            title={t("documents.detail.deliveryTo", {
              email: Arr.join(del.to, ", "),
            })}
            subtitle={`${t(enumKey({ name: "deliveryPurpose", value: del.purpose }))} · ${formatDateTime({ locale, instant: del.at })}`}
            badge={
              <Badge
                label={t(enumKey({ name: "deliveryStatus", value: del.status }))}
                tone={deliveryStatusTone(del.status)}
              />
            }
          />
        ))}
      </Card>
    </Section>
  );
}
