import type { RecordPaymentInput } from "@kvitbit/api-contract";
import { type DocumentView, MoneyMath, type WorkspaceId } from "@kvitbit/domain/contract";
import { idempotencyHeaders, ifMatchHeaders, isAutoRetryable, UiError } from "@kvitbit/ui-port/api";
import type { LocalStoreShape, PaymentDraft } from "@kvitbit/ui-port/local";
import type * as BigDecimal from "effect/BigDecimal";
import * as Effect from "effect/Effect";
import { useMemo, useRef, useState } from "react";
import type { I18n, LocalCopy } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { type ApiRunner, useApi, useManualStoreRemote } from "../../runtime/api-runtime";
import { fromMobilePromise } from "../../runtime/request-intent";
import { useOverlay } from "../../ui";
import { runFeatureEffect } from "../ui-effect";
import { requestErrorText, usePaymentMutation } from "./request-mutation";

export const paymentCopy = {
  help: {
    en: "Confirm online to record the payment. Drafts stay on this device without notes and never submit automatically.",
    cs: "Platbu potvrdíte online. Koncept zůstane na tomto zařízení bez poznámky a nikdy se neodešle automaticky.",
    sk: "Platbu potvrdíte online. Koncept ostane na tomto zariadení bez poznámky a nikdy sa neodošle automaticky.",
    pl: "Potwierdź płatność online. Szkic pozostanie na tym urządzeniu bez notatki i nigdy nie wyśle się automatycznie.",
    uk: "Підтвердьте платіж онлайн. Чернетка зберігається на цьому пристрої без примітки й не надсилається автоматично.",
    vi: "Xác nhận trực tuyến để ghi nhận thanh toán. Bản nháp trên thiết bị này không lưu ghi chú và không tự gửi.",
  },
  save: {
    en: "Save draft on device",
    cs: "Uložit koncept do zařízení",
    sk: "Uložiť koncept do zariadenia",
    pl: "Zapisz szkic na urządzeniu",
    uk: "Зберегти чернетку на пристрої",
    vi: "Lưu bản nháp trên thiết bị",
  },
  saved: {
    en: "Local draft saved. Check payment history before confirming.",
    cs: "Koncept uložen v zařízení. Před potvrzením zkontrolujte historii plateb.",
    sk: "Koncept uložený v zariadení. Pred potvrdením skontrolujte históriu platieb.",
    pl: "Szkic zapisany lokalnie. Przed potwierdzeniem sprawdź historię płatności.",
    uk: "Чернетку збережено локально. Перед підтвердженням перевірте історію платежів.",
    vi: "Đã lưu bản nháp trên thiết bị. Kiểm tra lịch sử thanh toán trước khi xác nhận.",
  },
  unavailable: {
    en: "Could not save a draft on this device. Keep this form open.",
    cs: "Koncept nelze uložit do zařízení. Nechte formulář otevřený.",
    sk: "Koncept sa nedá uložiť do zariadenia. Nechajte formulár otvorený.",
    pl: "Nie można zapisać szkicu na urządzeniu. Zostaw formularz otwarty.",
    uk: "Не вдалося зберегти чернетку на пристрої. Залиште форму відкритою.",
    vi: "Không thể lưu bản nháp trên thiết bị này. Hãy giữ biểu mẫu mở.",
  },
  stale: {
    en: "The document changed. Check the balance and payment history before starting over.",
    cs: "Doklad se změnil. Než začnete znovu, zkontrolujte zůstatek a historii plateb.",
    sk: "Doklad sa zmenil. Pred novým zadaním skontrolujte zostatok a históriu platieb.",
    pl: "Dokument się zmienił. Sprawdź saldo i historię płatności przed ponownym wpisaniem.",
    uk: "Документ змінився. Перш ніж почати знову, перевірте залишок та історію платежів.",
    vi: "Chứng từ đã thay đổi. Kiểm tra số dư và lịch sử thanh toán trước khi nhập lại.",
  },
  discard: {
    en: "Discard draft",
    cs: "Zahodit koncept",
    sk: "Zahodiť koncept",
    pl: "Odrzuć szkic",
    uk: "Видалити чернетку",
    vi: "Bỏ bản nháp",
  },
  clearFailed: {
    en: "Could not remove the local draft. Check payment history before using it again.",
    cs: "Místní koncept nelze odstranit. Před dalším použitím zkontrolujte historii plateb.",
    sk: "Miestny koncept sa nedá odstrániť. Pred ďalším použitím skontrolujte históriu platieb.",
    pl: "Nie można usunąć lokalnego szkicu. Sprawdź historię płatności przed ponownym użyciem.",
    uk: "Не вдалося видалити чернетку. Перевірте історію платежів перед повторним використанням.",
    vi: "Không thể xóa bản nháp trên thiết bị. Kiểm tra lịch sử thanh toán trước khi dùng lại.",
  },
} satisfies Record<string, LocalCopy>;

export interface PaymentTarget {
  readonly doc: DocumentView;
  readonly workspaceId: WorkspaceId;
  readonly onRecorded: () => void;
  readonly onClose: () => void;
}

export function useSavedPayment({ workspaceId, doc: { id: documentId } }: PaymentTarget) {
  return useManualStoreRemote(
    useMemo(
      () => (store: LocalStoreShape) =>
        store.paymentDraft({ action: "read", workspaceId, documentId }),
      [workspaceId, documentId],
    ),
  );
}

interface PaymentContext extends PaymentTarget {
  readonly i18n: I18n;
  readonly store: ApiRunner["store"];
  readonly runPayment: ReturnType<typeof usePaymentMutation>;
  readonly overlay: ReturnType<typeof useOverlay>;
  readonly setFailure: (message: string | null) => void;
  readonly setMessage: (message: string | null) => void;
}

export function useDocumentPayment(
  props: PaymentTarget & { readonly initial: PaymentDraft | null },
) {
  const { store } = useApi();
  const i18n = useI18n();
  const [message, setMessage] = useState(
    props.initial === null ? null : i18n.local(paymentCopy.saved),
  );
  const [failure, setFailure] = useState<string | null>(null);
  const context: PaymentContext = {
    ...props,
    i18n,
    store,
    setMessage,
    setFailure,
    overlay: useOverlay(),
    runPayment: usePaymentMutation(props.workspaceId),
  };
  const { busy, execute } = usePaymentAction(context);
  return {
    busy,
    message,
    failure,
    edited: () => setMessage(null),
    save: (draft: PaymentDraft) => execute(save(context, draft)),
    confirm: (payment: PaymentConfirmation) => execute(confirm(context, payment)),
    discard: () => execute(discard(context)),
  };
}

function usePaymentAction({ i18n, setFailure }: PaymentContext) {
  const [busy, setBusy] = useState(false);
  const active = useRef<boolean>(false);
  const finish = () => {
    active.current = false;
    setBusy(false);
  };
  const failed = () => setFailure(requestErrorText(UiError.unexpected(), i18n));
  const execute = <E>(effect: Effect.Effect<void, E>) => {
    if (active.current === true) return;
    active.current = true;
    setBusy(true);
    setFailure(null);
    runFeatureEffect(
      effect.pipe(
        Effect.catch(() => Effect.sync(failed)),
        Effect.ensuring(Effect.sync(finish)),
      ),
    );
  };
  return { busy, execute };
}

interface PaymentConfirmation {
  readonly draft: PaymentDraft;
  readonly values: Pick<RecordPaymentInput, "paidOn" | "note">;
  readonly amount: BigDecimal.BigDecimal;
}

const confirm = Effect.fn("recordDocumentPayment")(function* (
  context: PaymentContext,
  { draft, values, amount }: PaymentConfirmation,
) {
  const { doc, workspaceId, runPayment } = context;
  if (draft.revision !== doc.revision) return;
  const payload: RecordPaymentInput = {
    target: { document: doc.id },
    amount: MoneyMath.make(amount, doc.totals.gross.currency),
    method: draft.method,
    ...values,
  };
  const result = yield* fromMobilePromise(() =>
    runPayment(`payments.record:document:${doc.id}`, payload, (api, key) =>
      api.payments.record({
        params: { workspaceId },
        headers: { ...ifMatchHeaders(doc.revision), ...idempotencyHeaders(key) },
        payload,
      }),
    ),
  );
  if (result._tag === "Err") {
    if (isAutoRetryable(result.error) || result.error._tag === "PendingSync")
      yield* save(context, draft);
    const error = requestErrorText(result.error, context.i18n);
    context.setFailure(error);
    context.overlay.toast(error);
    return;
  }
  const cleared = yield* clear(context);
  recorded(context, result.value.issued[0]?.number, cleared);
});

function recorded(context: PaymentContext, number: string | null | undefined, cleared: boolean) {
  const { t, local } = context.i18n;
  const label = t("documents.payment.recorded");
  const receipt = number !== undefined && number !== null ? `${label} · ${number}` : label;
  context.overlay.toast(cleared ? receipt : `${receipt} · ${local(paymentCopy.clearFailed)}`);
  context.onClose();
  context.onRecorded();
}

const save = Effect.fn("savePaymentDraft")(function* (
  { store, workspaceId, doc, setMessage, i18n }: PaymentContext,
  draft: PaymentDraft,
) {
  const result = yield* fromMobilePromise(() =>
    store((s) => s.paymentDraft({ workspaceId, documentId: doc.id, action: "save", draft })),
  );
  setMessage(
    i18n.local(
      result._tag === "Ok" && result.value !== null ? paymentCopy.saved : paymentCopy.unavailable,
    ),
  );
});

const discard = Effect.fn("discardPaymentDraft")(function* (context: PaymentContext) {
  if (yield* clear(context)) context.onClose();
  else context.setFailure(context.i18n.local(paymentCopy.clearFailed));
});

const clear = ({ store, workspaceId, doc }: PaymentContext) =>
  fromMobilePromise(() =>
    store((s) => s.paymentDraft({ workspaceId, documentId: doc.id, action: "clear" })),
  ).pipe(
    Effect.map((result) => result._tag === "Ok"),
    Effect.orElseSucceed(() => false),
  );
