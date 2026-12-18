import type { PaymentId, PaymentMethod } from "@kvitbit/domain/contract";
import { CurrencyCode } from "@kvitbit/domain/contract";
import { describeError, type Remote, UiError } from "@kvitbit/ui-port/api";
import { formatDate, formatMoney } from "@kvitbit/ui-port/format";
import * as Arr from "effect/Array";
import ArrowUpDown from "lucide-react-native/icons/arrow-up-down";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import Download from "lucide-react-native/icons/download";
import Paperclip from "lucide-react-native/icons/paperclip";
import Share2 from "lucide-react-native/icons/share-2";
import Trash2 from "lucide-react-native/icons/trash";
import Upload from "lucide-react-native/icons/upload";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { useTheme } from "../../theme/theme-provider";
import {
  Badge,
  type BadgeTone,
  Banner,
  Button,
  Card,
  DateField,
  IconButton,
  ListRow,
  ListSkeleton,
  RemoteView,
  Section,
  SegmentedChoice,
  Text,
  TextField,
} from "../../ui";
import { useWorkspace } from "../../workspace/workspace-provider";
import type { RejectedReceipt } from "./capture-queue";
import {
  decodeExpenseDetail,
  decodePayment,
  deductibilityPercent,
  type ExpenseAttachmentData,
  type ExpenseDetailData,
  type ExpensePaymentData,
  type ExpenseSettlement,
  formatBytes,
  PAYMENT_METHODS,
} from "./model";

interface ExpensePaymentsProps {
  readonly writable: boolean;
  readonly paymentsRemote: {
    readonly state: Remote<readonly unknown[], UiError>;
    readonly reload: () => void;
  };
  readonly showPaymentForm: boolean;
  readonly payAmount: string;
  readonly payDate: string;
  readonly payMethod: PaymentMethod;
  readonly payNote: string;
  readonly payBusy: boolean;
  readonly setPayAmount: (amount: string) => void;
  readonly setPayDate: (date: string) => void;
  readonly setPayMethod: (method: PaymentMethod) => void;
  readonly setPayNote: (note: string) => void;
  readonly setShowPaymentForm: (show: boolean) => void;
  readonly openPaymentEditor: (detail: ExpenseDetailData) => void;
  readonly handleRecordPayment: (detail: ExpenseDetailData) => void;
  readonly handleRemovePayment: (paymentId: PaymentId) => void;
}

interface ExpenseAttachmentsProps {
  readonly writable: boolean;
  readonly uploading: boolean;
  readonly uploadProgress: number;
  readonly transferBusyId: string | null;
  readonly handleAddAttachment: () => void;
  readonly handleAttachmentAction: (
    attachment: ExpenseAttachmentData,
    action: "open" | "share",
  ) => void;
  readonly handleDetachAttachment: (attachment: ExpenseAttachmentData) => void;
  readonly rejectedReceipts: RejectedReceiptProps;
}

interface RejectedReceiptProps {
  readonly writable: boolean;
  readonly rejected: readonly RejectedReceipt[];
  readonly dismiss: (key: string) => void;
}

export function ExpenseDetailView({
  raw,
  payments,
  attachments,
}: {
  readonly raw: Parameters<typeof decodeExpenseDetail>[0];
  readonly payments: ExpensePaymentsProps;
  readonly attachments: ExpenseAttachmentsProps;
}) {
  const { text } = useI18n();
  const detail = decodeExpenseDetail(raw);
  if (detail === null) return <Banner text={text(describeError(UiError.unexpected()).text)} />;
  return (
    <>
      <ExpenseOverview detail={detail} />
      <ExpenseVatBreakdown detail={detail} />
      <ExpensePayments detail={detail} {...payments} />
      <ExpenseAttachments attachments={detail.attachments} {...attachments} />
    </>
  );
}

const settlementTone = (s: ExpenseSettlement): BadgeTone => {
  switch (s) {
    case "paid":
      return "success";
    case "partially_paid":
      return "warning";
    case "overpaid":
      return "info";
    case "unpaid":
      return "neutral";
  }
};

function ExpenseOverview({ detail }: { readonly detail: ExpenseDetailData }) {
  const { t, locale, local } = useI18n();
  const totalLabel =
    detail.total !== null && detail.currency !== null
      ? formatMoney(locale, {
          amount: detail.total,
          currency: detail.currency,
        })
      : (detail.total ?? "—");
  const czkLabel =
    detail.totalCzk !== null && detail.currency !== "CZK"
      ? formatMoney(locale, { amount: detail.totalCzk, currency: CurrencyCode.make("CZK") })
      : null;
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <Text variant="headlineSmall" className="flex-1">
          {detail.supplier?.name ??
            detail.supplierDocumentNumber ??
            local({
              cs: "Neúplný náklad",
              en: "Incomplete expense",
              pl: "Niekompletny wydatek",
              sk: "Neúplný náklad",
              uk: "Неповна витрата",
              vi: "Chi phí chưa đầy đủ",
            })}
        </Text>
        <Badge
          label={t(`enum.expenseStatus.${detail.status}`)}
          tone={detail.status === "complete" ? "info" : "warning"}
        />
      </View>
      <Text variant="titleLarge" numeric>
        {totalLabel}
      </Text>
      {czkLabel !== null && (
        <Text variant="meta" color="onSurfaceVariant" numeric>
          {t("expenses.editor.czkEquivalent", { amount: czkLabel })}
        </Text>
      )}
      <View className="flex-row flex-wrap gap-2">
        <Badge
          label={t(`enum.settlement.${detail.payment.settlement}`)}
          tone={settlementTone(detail.payment.settlement)}
        />
        <Badge
          label={`${local({ cs: "Odpočet DPH", en: "Deductible", pl: "Odliczenie VAT", sk: "Odpočet DPH", uk: "Податковий кредит з ПДВ", vi: "Khấu trừ thuế GTGT" })}: ${deductibilityPercent(detail.deductibility)} %`}
          tone="neutral"
        />
      </View>
      <ExpenseMetadata detail={detail} />
    </Card>
  );
}

function ExpenseMetadata({ detail }: { readonly detail: ExpenseDetailData }) {
  const { t } = useI18n();
  return (
    <>
      {detail.supplierDocumentNumber !== null && (
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {t("expenses.editor.number")}: {detail.supplierDocumentNumber}
        </Text>
      )}
      {detail.variableSymbol !== null && (
        <Text variant="bodyMedium" color="onSurfaceVariant" numeric testID="expense-detail-vs">
          {`${t("expenses.detail.variableSymbol")}: ${detail.variableSymbol}`}
        </Text>
      )}
      <ExpenseDates issuedOn={detail.issuedOn} dueOn={detail.dueOn} />
      {detail.category !== null && (
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {t("common.field.category")}: {detail.category}
        </Text>
      )}
      {detail.note !== null && <Text variant="bodyMedium">{detail.note}</Text>}
    </>
  );
}

function ExpenseDates({ issuedOn, dueOn }: Pick<ExpenseDetailData, "issuedOn" | "dueOn">) {
  const { t, locale } = useI18n();
  return (
    <>
      {issuedOn !== null && (
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {t("expenses.editor.issueDate")}: {formatDate({ locale, date: issuedOn })}
        </Text>
      )}
      {dueOn !== null && (
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {t("expenses.editor.dueDate")}: {formatDate({ locale, date: dueOn })}
        </Text>
      )}
    </>
  );
}

function ExpenseVatBreakdown({ detail }: { readonly detail: ExpenseDetailData }) {
  const { t, locale } = useI18n();
  if (detail.buckets.length === 0) return null;
  return (
    <Section title={t("expenses.editor.vatBreakdown")}>
      {Arr.map(detail.buckets, (b) => (
        <ListRow
          key={`${b.treatment}-${b.ratePercent}`}
          title={`${t(`enum.vatTreatment.${b.treatment}`)} (${b.ratePercent} %)`}
          subtitle={`${t("expenses.editor.base")}: ${b.base} · ${t("expenses.editor.vat")}: ${b.vat}`}
          trailing={
            detail.currency !== null
              ? formatMoney(locale, {
                  amount: b.gross,
                  currency: detail.currency,
                })
              : b.gross
          }
        />
      ))}
    </Section>
  );
}

function ExpensePayments({
  detail,
  ...props
}: ExpensePaymentsProps & { readonly detail: ExpenseDetailData }) {
  const { t } = useI18n();
  const { writable, paymentsRemote } = props;
  return (
    <Section
      title={t("enum.scopeArea.payments")}
      action={
        writable ? <RecordPaymentButton detail={detail} onPress={props.openPaymentEditor} /> : null
      }
    >
      {writable && props.showPaymentForm && <ExpensePaymentForm detail={detail} {...props} />}
      <RemoteView
        state={paymentsRemote.state}
        cachedNotice={true}
        onRetry={paymentsRemote.reload}
        loading={<ListSkeleton rows={2} showLeading={false} label={t("common.state.loading")} />}
      >
        {(rawPayments) => (
          <ExpensePaymentHistory
            rawPayments={rawPayments}
            writable={writable}
            handleRemovePayment={props.handleRemovePayment}
          />
        )}
      </RemoteView>
    </Section>
  );
}

function RecordPaymentButton({
  detail,
  onPress,
}: {
  readonly detail: ExpenseDetailData;
  readonly onPress: ExpensePaymentsProps["openPaymentEditor"];
}) {
  const { t } = useI18n();
  return (
    <Button
      kind="tonal"
      label={
        detail.payment.settlement === "unpaid"
          ? t("expenses.detail.markPaid")
          : t("expenses.detail.partialPayment")
      }
      onPress={() => onPress(detail)}
      testID="expense-record-payment-toggle"
    />
  );
}

function ExpensePaymentForm({
  detail,
  payAmount,
  setPayAmount,
  payDate,
  setPayDate,
  payMethod,
  setPayMethod,
  payNote,
  setPayNote,
  setShowPaymentForm,
  payBusy,
  handleRecordPayment,
}: ExpensePaymentsProps & { readonly detail: ExpenseDetailData }) {
  const { t } = useI18n();
  return (
    <Card>
      <TextField
        label={t("common.field.amount")}
        keyboardType="decimal-pad"
        value={payAmount}
        onChangeText={setPayAmount}
      />
      <DateField
        label={t("common.field.date")}
        value={payDate}
        onChange={setPayDate}
        testID="expense-payment-date"
      />
      <SegmentedChoice<PaymentMethod>
        value={payMethod}
        choices={Arr.map(PAYMENT_METHODS, (m) => ({
          value: m,
          label: t(`enum.paymentMethod.${m}`),
        }))}
        onChange={setPayMethod}
      />
      <TextField label={t("common.field.note")} value={payNote} onChangeText={setPayNote} />
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button
          kind="text"
          label={t("common.action.cancel")}
          onPress={() => setShowPaymentForm(false)}
        />
        <Button
          label={t("common.action.confirm")}
          busy={payBusy}
          onPress={() => handleRecordPayment(detail)}
          testID="expense-record-payment-submit"
        />
      </View>
    </Card>
  );
}

function ExpensePaymentHistory({
  rawPayments,
  writable,
  handleRemovePayment,
}: Pick<ExpensePaymentsProps, "writable" | "handleRemovePayment"> & {
  readonly rawPayments: readonly unknown[];
}) {
  const { t } = useI18n();
  const payments = Arr.filter(
    Arr.map(rawPayments, (payment) => decodePayment(payment)),
    (p): p is NonNullable<typeof p> => p !== null,
  );
  if (payments.length === 0) {
    return (
      <Text variant="meta" color="onSurfaceVariant">
        {t("common.state.none")}
      </Text>
    );
  }
  return (
    <>
      {Arr.map(payments, (payment) => (
        <ExpensePaymentRow
          key={payment.id}
          p={payment}
          writable={writable}
          handleRemovePayment={handleRemovePayment}
        />
      ))}
    </>
  );
}

function ExpensePaymentRow({
  p,
  writable,
  handleRemovePayment,
}: Pick<ExpensePaymentsProps, "writable" | "handleRemovePayment"> & {
  readonly p: ExpensePaymentData;
}) {
  const { t, locale } = useI18n();
  const theme = useTheme();
  const { workspace } = useWorkspace();
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <View className="flex-1">
          <Text variant="row" numeric>
            {formatMoney(locale, p.amount)}
          </Text>
          <Text variant="meta" color="onSurfaceVariant">
            {formatDate({ locale, date: p.paidOn })} · {t(`enum.paymentMethod.${p.method}`)}
          </Text>
          {p.note !== null && <Text variant="bodySmall">{p.note}</Text>}
          {p.bankMovementId !== null && (
            <Pressable
              testID={`expense-payment-movement-${p.id}`}
              accessibilityRole="button"
              onPress={() => {
                if (p.bankMovementId === null) return;
                navigate({ _tag: "BankMovement", ws: workspace.slug, id: p.bankMovementId });
              }}
              className="mt-1 flex-row items-center gap-1 self-start rounded-badge bg-secondary-container px-2 py-0.5 active:opacity-75"
            >
              <ArrowUpDown size={12} color={theme.colors.onSecondaryContainer} />
              <Text variant="labelMedium" color="onSecondaryContainer">
                {t("bankMovements.detail.title")}
              </Text>
              <ArrowUpRight size={12} color={theme.colors.onSecondaryContainer} />
            </Pressable>
          )}
        </View>
        {writable && (
          <IconButton
            icon={Trash2}
            label={t("common.action.remove")}
            onPress={() => handleRemovePayment(p.id)}
          />
        )}
      </View>
    </Card>
  );
}

export function RejectedExpenseReceipts(props: RejectedReceiptProps) {
  const { t } = useI18n();
  if (props.rejected.length === 0) return null;
  return (
    <Section title={t("expenses.detail.attachments")}>
      <RejectedReceiptRows {...props} />
    </Section>
  );
}

function RejectedReceiptRows({ rejected, writable, dismiss }: RejectedReceiptProps) {
  return Arr.map(rejected, (item) => (
    <RejectedReceiptRow key={item.key} item={item} writable={writable} dismiss={dismiss} />
  ));
}

function RejectedReceiptRow({
  item,
  writable,
  dismiss,
}: Pick<RejectedReceiptProps, "writable" | "dismiss"> & { readonly item: RejectedReceipt }) {
  const { t, text } = useI18n();
  const view = describeError(item.error);
  const issueText =
    view.issues.length > 0
      ? Arr.join(
          Arr.map(view.issues, (issue) => text(issue.text)),
          " · ",
        )
      : text(view.text);
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <Paperclip size={18} />
        <View className="flex-1">
          <Text variant="row" numberOfLines={1}>
            {item.name}
          </Text>
          <Text variant="meta" color="onSurfaceVariant">
            {item.contentType} · {formatBytes(item.size)}
          </Text>
          <Text variant="bodySmall" color="error">
            {issueText}
          </Text>
        </View>
        <Badge label={t("enum.captureJob.failed")} tone="danger" />
        {writable && (
          <IconButton
            icon={Trash2}
            label={t("common.action.discard")}
            onPress={() => dismiss(item.key)}
          />
        )}
      </View>
    </Card>
  );
}

function ExpenseAttachments({
  attachments,
  ...props
}: ExpenseAttachmentsProps & { readonly attachments: ExpenseDetailData["attachments"] }) {
  const { t } = useI18n();
  return (
    <Section title={t("expenses.detail.attachments")} action={<ExpenseUploadButton {...props} />}>
      <ExpenseAttachmentRows {...props} attachments={attachments} />
    </Section>
  );
}

function ExpenseAttachmentRows({
  attachments,
  rejectedReceipts,
  ...props
}: ExpenseAttachmentsProps & {
  readonly attachments: ExpenseDetailData["attachments"];
}): ReactNode {
  const { t } = useI18n();
  if (attachments.length === 0 && rejectedReceipts.rejected.length === 0) {
    return (
      <Text variant="meta" color="onSurfaceVariant">
        {t("common.state.none")}
      </Text>
    );
  }
  return (
    <>
      <RejectedReceiptRows {...rejectedReceipts} />
      {Arr.map(attachments, (att) => (
        <ExpenseAttachmentRow key={att.id} att={att} {...props} />
      ))}
    </>
  );
}

function ExpenseUploadButton({
  writable,
  uploading,
  uploadProgress,
  handleAddAttachment,
}: Pick<
  ExpenseAttachmentsProps,
  "writable" | "uploading" | "uploadProgress" | "handleAddAttachment"
>) {
  const { t } = useI18n();
  if (!writable) return null;
  return (
    <Button
      kind="outlined"
      icon={Upload}
      label={
        uploading === true
          ? t("common.state.uploadingPercent", { percent: uploadProgress })
          : t("expenses.detail.addFiles")
      }
      busy={uploading}
      onPress={() => handleAddAttachment()}
      testID="expense-add-attachment"
    />
  );
}

function ExpenseAttachmentRow({
  att,
  writable,
  transferBusyId,
  handleAttachmentAction,
  handleDetachAttachment,
}: Pick<
  ExpenseAttachmentsProps,
  "writable" | "transferBusyId" | "handleAttachmentAction" | "handleDetachAttachment"
> & { readonly att: ExpenseAttachmentData }) {
  const { t } = useI18n();
  return (
    <Card>
      <View className="flex-row items-center gap-2">
        <Paperclip size={18} />
        <View className="flex-1">
          <Text variant="row" numberOfLines={1}>
            {att.name}
          </Text>
          <Text variant="meta" color="onSurfaceVariant">
            {att.contentType} · {formatBytes(att.bytes)}
          </Text>
        </View>
      </View>
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button
          kind="tonal"
          icon={Download}
          label={t("common.action.open")}
          busy={transferBusyId === att.id}
          onPress={() => handleAttachmentAction(att, "open")}
          testID={`attachment-open-${att.id}`}
        />
        <Button
          kind="outlined"
          icon={Share2}
          label={t("common.action.share")}
          disabled={transferBusyId === att.id}
          onPress={() => handleAttachmentAction(att, "share")}
          testID={`attachment-share-${att.id}`}
        />
        {writable && (
          <IconButton
            icon={Trash2}
            label={t("expenses.attachmentViewer.detach")}
            onPress={() => handleDetachAttachment(att)}
          />
        )}
      </View>
    </Card>
  );
}
