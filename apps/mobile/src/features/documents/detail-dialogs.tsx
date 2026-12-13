import type { DocumentView, WorkspaceSummary } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import type { I18n } from "../../i18n/i18n-context";
import { type ContactSnapshotView, type LineItemView, parsePaymentView } from "./codecs";
import {
  correctionPayload,
  type DetailActions,
  type DetailDialog,
  type RemovingPayment,
  sendPayload,
} from "./detail-actions";
import type { DetailRemotes } from "./detail-remotes";
import {
  CancelDocumentModal,
  CreditNoteModal,
  RecordPaymentModal,
  RemovePaymentModal,
  SendEmailModal,
  UnlockDocumentModal,
} from "./modals";

export interface DetailDialogState {
  readonly activeDialog: DetailDialog;
  readonly setActiveDialog: (value: DetailDialog) => void;
  readonly removingPayment: RemovingPayment | null;
  readonly setRemovingPayment: (value: RemovingPayment | null) => void;
}

interface DialogProps {
  readonly doc: DocumentView;
  readonly workspace: WorkspaceSummary;
  readonly locale: I18n["locale"];
  readonly numberLabel: string;
  readonly contact: ContactSnapshotView;
  readonly lines: ReadonlyArray<LineItemView>;
  readonly handlers: DetailActions;
  readonly paymentsRemote: DetailRemotes["paymentsRemote"];
  readonly busyAction: string | null;
  readonly dialogs: DetailDialogState;
}

function paymentDefault(doc: DocumentView, paymentsRemote: DetailRemotes["paymentsRemote"]) {
  const payments =
    paymentsRemote.state._tag === "Ready"
      ? Arr.map(paymentsRemote.state.value, parsePaymentView)
      : [];
  const currency = doc.totals.gross.currency;
  const paidTotal = BigDecimal.sumAll(
    Arr.map(
      Arr.filter(payments, (p) => p.amount.currency === currency),
      (p) => p.amount.amount,
    ),
  );
  const remainingAmount = BigDecimal.subtract(doc.totals.gross.amount, paidTotal);
  return BigDecimal.isGreaterThan(remainingAmount, BigDecimal.fromBigInt(0n))
    ? remainingAmount
    : doc.totals.gross.amount;
}

export function DetailDialogs({
  doc,
  workspace,
  locale,
  numberLabel,
  contact,
  lines,
  handlers,
  paymentsRemote,
  busyAction,
  dialogs,
}: DialogProps) {
  const {
    handleRecordPayment,
    handleRemovePayment,
    handleSendEmail,
    handleCancel,
    handleCreateCreditNote,
    handleUnlock,
  } = handlers;
  const { activeDialog, setActiveDialog, removingPayment, setRemovingPayment } = dialogs;
  const closeDialog = () => setActiveDialog(null);
  const currency = doc.totals.gross.currency;
  const defaultPaymentAmount = paymentDefault(doc, paymentsRemote);
  const params = { workspaceId: workspace.id, documentId: doc.id };
  return (
    <>
      <RecordPaymentModal
        visible={activeDialog === "payment"}
        currency={currency}
        defaultAmount={defaultPaymentAmount}
        defaultMethod={doc.paymentMethod}
        showPtdNotice={doc.kind === "proforma" && workspace.taxRegime === "vat_payer"}
        busy={busyAction === "payment"}
        onClose={closeDialog}
        onSubmit={(values) => handleRecordPayment(doc, values)}
      />

      <RemovePaymentModal
        visible={removingPayment !== null}
        hasTaxDocument={removingPayment?.hasTaxDocument === true}
        busy={busyAction === "removePayment"}
        onClose={() => setRemovingPayment(null)}
        onSubmit={(reason) => {
          if (removingPayment !== null) {
            handleRemovePayment(doc, removingPayment.id, reason);
          }
        }}
      />

      <SendEmailModal
        visible={activeDialog === "send"}
        numberLabel={numberLabel}
        defaultRecipients={contact.billingEmails}
        defaultLanguage={locale}
        busy={busyAction === "send"}
        previewCall={(values) => (api) =>
          api.documents.previewSend({ params, payload: sendPayload(values) })
        }
        onClose={closeDialog}
        onSubmit={(values) => handleSendEmail(doc, values)}
      />

      <CancelDocumentModal
        visible={activeDialog === "cancel"}
        numberLabel={numberLabel}
        isTaxDocument={doc.taxDocument}
        busy={busyAction === "cancel"}
        onClose={closeDialog}
        onSubmit={(values) => handleCancel(doc, values)}
      />

      <CreditNoteModal
        visible={activeDialog === "correct"}
        doc={doc}
        parsedLines={lines}
        busy={busyAction === "creditNote"}
        previewCall={(values) => (api) =>
          api.documents.previewCorrection({ params, payload: correctionPayload(values) })
        }
        onClose={closeDialog}
        onSubmit={(values) => handleCreateCreditNote(doc, values)}
      />

      <UnlockDocumentModal
        visible={activeDialog === "unlock"}
        busy={busyAction === "unlock"}
        onClose={closeDialog}
        onSubmit={(reason) => handleUnlock(doc, reason)}
      />
    </>
  );
}
