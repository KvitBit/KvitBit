import type { DocumentView, PaymentView, WorkspaceSlug } from "@kvitbit/domain/contract";
import { formatDate, formatMoney } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import CreditCard from "lucide-react-native/icons/credit-card";
import Trash2 from "lucide-react-native/icons/trash";
import { View } from "react-native";
import type { I18n } from "../../i18n/i18n-context";
import { navigate } from "../../navigation/routes";
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  ListRow,
  ListSkeleton,
  RemoteView,
  Section,
} from "../../ui";
import { type PaymentRecordView, parsePaymentView } from "./codecs";
import type { RemovingPayment } from "./detail-actions";
import type { DetailRemotes } from "./detail-remotes";

interface PaymentListProps {
  readonly i18n: I18n;
  readonly workspaceSlug: WorkspaceSlug;
  readonly canRecordPayment: boolean;
  readonly canRemovePayment: boolean;
  readonly openPaymentDialog: () => void;
  readonly setRemovingPayment: (payment: RemovingPayment) => void;
}

interface PaymentsProps extends PaymentListProps {
  readonly doc: DocumentView;
  readonly paymentsRemote: DetailRemotes["paymentsRemote"];
}

export function DetailPayments({ doc, paymentsRemote, ...props }: PaymentsProps) {
  const {
    i18n: { t },
    canRecordPayment,
    openPaymentDialog,
  } = props;
  return (
    <Section
      title={t("documents.payment.list")}
      action={
        canRecordPayment ? (
          <Button
            kind="filled"
            icon={CreditCard}
            label={t("documents.detail.actions.recordPayment")}
            testID="payments-tab-record"
            onPress={openPaymentDialog}
          />
        ) : null
      }
    >
      {doc.kind === "proforma" && doc.status === "issued" && doc.settlement === "unpaid" && (
        <Banner tone="info" text={t("documents.settlement.notPaidYet")} />
      )}
      <RemoteView
        state={paymentsRemote.state}
        onRetry={paymentsRemote.reload}
        loading={<ListSkeleton rows={3} showLeading={false} label={t("common.state.loading")} />}
        cachedNotice={true}
      >
        {(rawPayments) => <PaymentList {...props} rawPayments={rawPayments} />}
      </RemoteView>
    </Section>
  );
}

function PaymentList({
  rawPayments,
  i18n,
  workspaceSlug,
  canRecordPayment,
  canRemovePayment,
  openPaymentDialog,
  setRemovingPayment,
}: PaymentListProps & { readonly rawPayments: ReadonlyArray<PaymentView> }) {
  const { t } = i18n;
  const list = Arr.map(rawPayments, parsePaymentView);
  if (list.length === 0) {
    return (
      <EmptyState
        title={t("documents.payment.empty")}
        {...(canRecordPayment
          ? {
              action: {
                label: t("documents.detail.actions.recordPayment"),
                onPress: openPaymentDialog,
              },
            }
          : {})}
      />
    );
  }
  return (
    <Card density="list">
      {Arr.map(list, (payment) => (
        <PaymentRow
          key={payment.id}
          payment={payment}
          i18n={i18n}
          workspaceSlug={workspaceSlug}
          canRemovePayment={canRemovePayment}
          setRemovingPayment={setRemovingPayment}
        />
      ))}
    </Card>
  );
}

function PaymentRow({
  payment,
  i18n: { t, locale },
  workspaceSlug,
  canRemovePayment,
  setRemovingPayment,
}: Pick<PaymentListProps, "i18n" | "workspaceSlug" | "canRemovePayment" | "setRemovingPayment"> & {
  readonly payment: PaymentRecordView;
}) {
  return (
    <View className="gap-1">
      <ListRow
        title={formatMoney(locale, payment.amount)}
        subtitle={`${formatDate({ locale, date: payment.paidOn })} · ${t(enumKey({ name: "paymentMethod", value: payment.method }))}${
          (payment.note ?? "") !== "" ? ` · ${payment.note}` : ""
        }`}
        {...(payment.taxDocument !== null
          ? {
              badge: (
                <Badge
                  label={t(
                    enumKey({
                      name: "documentKind",
                      value: "payment_tax_document",
                    }),
                  )}
                  tone="info"
                />
              ),
              onPress: () => {
                if (payment.taxDocument === null) return;
                navigate({
                  _tag: "Document",
                  ws: workspaceSlug,
                  id: payment.taxDocument,
                  tab: "preview",
                });
              },
            }
          : {})}
      />
      {canRemovePayment && (
        <View className="items-end pb-1">
          <Button
            kind="text"
            icon={Trash2}
            label={t("common.action.remove")}
            testID={`remove-payment-${payment.id}`}
            onPress={() =>
              setRemovingPayment({
                id: payment.id,
                hasTaxDocument: payment.taxDocument !== null,
              })
            }
          />
        </View>
      )}
    </View>
  );
}
