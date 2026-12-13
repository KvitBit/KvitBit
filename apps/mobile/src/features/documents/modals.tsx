/**
 * Action modals for the Document detail screen: record/remove payment, send email, cancel,
 * create credit note, and unlock.
 */

import type {
  CurrencyCode,
  DeliveryPurpose,
  DocumentView,
  LineId,
  Locale,
} from "@kvitbit/domain/contract";
import { IsoDate, MoneyMath } from "@kvitbit/domain/contract";
import { describeError } from "@kvitbit/ui-port/api";
import { formatMoney, parseIsoDate } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import type { PaymentDraft } from "@kvitbit/ui-port/local";
import * as Arr from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Predicate from "effect/Predicate";
import * as EffectRecord from "effect/Record";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import type { LocalCopy } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { useTheme } from "../../theme/theme-provider";
import {
  BackdropModal,
  Banner,
  Button,
  LocaleSelect,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
} from "../../ui";
import { useKeyboardInset, withKeyboardBottomPadding } from "../../ui/keyboard";
import { KeyboardAwareScrollView } from "../../ui/keyboard-scroll-view";
import { useInsetPadding } from "../../ui/safe-area";
import {
  decimalToInputString,
  type LineItemView,
  parseDecimalInput,
  todayIsoPrague,
} from "./codecs";
import { PAYMENT_METHODS } from "./editor-model";
import {
  type PaymentTarget,
  paymentCopy,
  useDocumentPayment,
  useSavedPayment,
} from "./payment-draft";
import {
  isPreviewReady,
  type PreviewCall,
  type ServerPreview,
  TOTALS_ROWS,
  useValuesPreview,
} from "./server-preview";
import { PreviewRow, PreviewTotalsRows, ServerPreviewCard } from "./server-preview-view";

const emailSeparator = /[\s,;]+/;

function DialogShell(props: {
  readonly visible: boolean;
  readonly title: string;
  readonly onClose: () => void;
  readonly children: React.ReactNode;
  readonly actions: React.ReactNode;
}) {
  const theme = useTheme();
  const keyboardInset = useKeyboardInset();
  const padding = withKeyboardBottomPadding({
    padding: useInsetPadding({ base: 16 }),
    keyboardInset,
    base: 16,
  });
  return (
    <BackdropModal visible={props.visible} onClose={props.onClose} backdropStyle={padding}>
      <View
        className="max-h-[88%] w-full max-w-xl gap-3 bg-surface-container-high p-6"
        style={{ borderRadius: theme.shape.panel + 12 }}
      >
        <Text variant="headlineSmall">{props.title}</Text>
        <KeyboardAwareScrollView
          keyboardInset={keyboardInset}
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-3"
        >
          {props.children}
        </KeyboardAwareScrollView>
        <View className="flex-row justify-end gap-2">{props.actions}</View>
      </View>
    </BackdropModal>
  );
}

// --- Record payment modal -----------------------------------------------------------------------

interface PaymentProps extends PaymentTarget {
  readonly visible: boolean;
  readonly defaultAmount: BigDecimal.BigDecimal | null;
  readonly showPtdNotice: boolean;
}

export function RecordPaymentModal(props: PaymentProps) {
  return props.visible ? (
    <LoadPayment key={`${props.workspaceId}:${props.doc.id}`} {...props} />
  ) : null;
}

function LoadPayment(props: PaymentProps) {
  const { t, text } = useI18n();
  const { state, reload } = useSavedPayment(props);
  if (state._tag === "Ready") return <PaymentForm {...props} initial={state.value} />;
  return (
    <DialogShell
      visible
      title={t("documents.payment.title")}
      onClose={props.onClose}
      actions={<Button kind="text" label={t("common.action.cancel")} onPress={props.onClose} />}
    >
      {state._tag === "Failed" ? (
        <>
          <Banner text={text(describeError(state.error).text)} />
          <Button kind="text" label={t("common.action.retry")} onPress={reload} />
        </>
      ) : (
        <Text>{t("common.state.loading")}</Text>
      )}
    </DialogShell>
  );
}

function PaymentForm(props: PaymentProps & { readonly initial: PaymentDraft | null }) {
  const { t, local } = useI18n();
  const payment = useDocumentPayment(props);
  const fields = usePaymentFields(props);
  const { draft, note, setNote, error, stale, setAmountEdited } = fields;
  const { amount: amountText, paidOn, method } = draft;
  const edit = (changes: Parameters<typeof fields.edit>[0]) => {
    payment.edited();
    fields.edit(changes);
  };
  return (
    <DialogShell
      visible
      title={t("documents.payment.title")}
      onClose={() => {
        if (payment.busy === false) props.onClose();
      }}
      actions={
        <>
          <Button
            kind="text"
            disabled={payment.busy}
            label={t("common.action.cancel")}
            onPress={props.onClose}
          />
          <Button
            kind="filled"
            label={t("documents.payment.title")}
            disabled={stale}
            busy={payment.busy}
            testID="payment-modal-submit"
            onPress={() => submitPayment(fields, payment, local)}
          />
        </>
      }
    >
      <Text variant="meta" color="onSurfaceVariant">
        {local(paymentCopy.help)}
      </Text>
      {stale && <Banner text={local(paymentCopy.stale)} />}
      {payment.failure !== null && <Banner text={payment.failure} />}
      {error !== null && <Banner text={error} />}
      {props.showPtdNotice && <Banner tone="info" text={t("documents.payment.ptdNotice")} />}
      <Text variant="meta" color="onSurfaceVariant">
        {t("documents.payment.currencyFixed", { currency: props.doc.totals.gross.currency })}
      </Text>
      <TextField
        label={t("documents.payment.amount")}
        value={amountText}
        onChangeText={(amount) => {
          setAmountEdited(true);
          edit({ amount });
        }}
        keyboardType="decimal-pad"
        testID="payment-amount-input"
      />
      <TextField
        label={t("documents.payment.date")}
        value={paidOn}
        onChangeText={(value) => edit({ paidOn: value })}
        placeholder="YYYY-MM-DD"
        testID="payment-date-input"
      />
      <SegmentedChoice
        label={t("documents.payment.method")}
        value={method}
        choices={Arr.map(PAYMENT_METHODS, (m) => ({
          value: m,
          label: t(enumKey({ name: "paymentMethod", value: m })),
        }))}
        onChange={(value) => edit({ method: value })}
      />
      <TextField
        testID="payment-note-input"
        label={t("common.field.note")}
        value={note}
        onChangeText={setNote}
      />
      {payment.message !== null && <Banner tone="info" text={payment.message} />}
      {stale ? (
        <Button
          kind="outlined"
          disabled={payment.busy}
          label={local(paymentCopy.discard)}
          testID="payment-draft-discard"
          onPress={payment.discard}
        />
      ) : (
        <Button
          kind="outlined"
          disabled={payment.busy}
          label={local(paymentCopy.save)}
          testID="payment-draft-save"
          onPress={() => payment.save(draft)}
        />
      )}
    </DialogShell>
  );
}

function usePaymentFields(props: PaymentProps & { readonly initial: PaymentDraft | null }) {
  const [draft, setDraft] = useState<PaymentDraft>(
    () =>
      props.initial ?? {
        amount: props.defaultAmount === null ? "" : decimalToInputString(props.defaultAmount),
        method: props.doc.paymentMethod,
        paidOn: todayIsoPrague(),
        revision: props.doc.revision,
      },
  );
  const [amountEdited, setAmountEdited] = useState(props.initial !== null);
  const amountText =
    amountEdited === true || props.defaultAmount === null
      ? draft.amount
      : decimalToInputString(props.defaultAmount);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const stale = draft.revision !== props.doc.revision;
  const edit = (changes: Partial<Pick<PaymentDraft, "amount" | "method" | "paidOn">>) => {
    setError(null);
    setDraft((current) => ({ ...current, ...changes }));
  };

  return {
    draft: { ...draft, amount: amountText },
    note,
    setNote,
    error,
    setError,
    edit,
    setAmountEdited,
    stale,
  };
}

function submitPayment(
  fields: ReturnType<typeof usePaymentFields>,
  payment: ReturnType<typeof useDocumentPayment>,
  local: ReturnType<typeof useI18n>["local"],
) {
  const { draft, note, setError } = fields;
  const { amount: amountText, paidOn } = draft;
  const parsedAmount = parseDecimalInput(amountText);
  if (
    parsedAmount === null ||
    BigDecimal.isLessThanOrEqualTo(parsedAmount, BigDecimal.fromBigInt(0n))
  ) {
    setError(
      local({
        cs: "Zadejte kladnou částku.",
        en: "Enter a positive amount.",
        pl: "Wpisz dodatnią kwotę.",
        sk: "Zadajte kladnú sumu.",
        uk: "Введіть додатну суму.",
        vi: "Nhập số tiền dương.",
      }),
    );
    return;
  }
  if (parseIsoDate(paidOn) === undefined) {
    setError(
      local({
        cs: "Použijte datum RRRR-MM-DD.",
        en: "Use YYYY-MM-DD date format.",
        pl: "Wpisz datę w formacie RRRR-MM-DD.",
        sk: "Zadajte dátum vo formáte RRRR-MM-DD.",
        uk: "Введіть дату у форматі РРРР-ММ-ДД.",
        vi: "Nhập ngày theo định dạng YYYY-MM-DD.",
      }),
    );
    return;
  }
  setError(null);
  const trimmed = Str.trim(note);
  const date = { paidOn: IsoDate.make(paidOn) };
  payment.confirm({
    draft,
    values: trimmed === "" ? date : { ...date, note: trimmed },
    amount: parsedAmount,
  });
}

// --- Remove payment modal -----------------------------------------------------------------------

export function RemovePaymentModal(props: {
  readonly visible: boolean;
  readonly hasTaxDocument: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (reason: string) => void;
}) {
  const { t, local } = useI18n();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (props.visible) {
      setReason("");
      setError(null);
    }
  }, [props.visible]);

  const submit = () => {
    if (Str.trim(reason) === "") {
      setError(
        local({
          cs: "Zadejte důvod odstranění.",
          en: "Enter a reason.",
          pl: "Wpisz powód usunięcia.",
          sk: "Zadajte dôvod odstránenia.",
          uk: "Введіть причину видалення.",
          vi: "Nhập lý do xóa.",
        }),
      );
      return;
    }
    setError(null);
    props.onSubmit(Str.trim(reason));
  };

  return (
    <DialogShell
      visible={props.visible}
      title={t("documents.payment.removeTitle")}
      onClose={props.onClose}
      actions={
        <>
          <Button kind="text" label={t("common.action.cancel")} onPress={props.onClose} />
          <Button
            kind="danger"
            label={t("common.action.remove")}
            busy={props.busy}
            testID="remove-payment-submit"
            onPress={submit}
          />
        </>
      }
    >
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("documents.payment.removeBody")}
      </Text>
      {props.hasTaxDocument && (
        <Banner
          tone="warning"
          text={local({
            cs: "Vystavený daňový doklad k přijaté platbě zůstane zachován; opravte jej dobropisem.",
            en: "The issued payment tax document stays issued and needs a credit note if wrong.",
            pl: "Wystawiona faktura zaliczkowa pozostanie bez zmian; jeśli jest błędna, wystaw fakturę korygującą.",
            sk: "Vystavený daňový doklad k prijatej platbe zostane zachovaný; ak je chybný, opravte ho opravným daňovým dokladom.",
            uk: "Виставлений податковий документ до отриманого платежу залишиться чинним; якщо він помилковий, виправте його коригувальним податковим документом.",
            vi: "Chứng từ thuế cho khoản thanh toán đã phát hành vẫn được giữ nguyên; nếu sai, hãy điều chỉnh bằng hóa đơn điều chỉnh.",
          })}
        />
      )}
      <TextField
        label={t("common.confirm.reasonLabel")}
        value={reason}
        onChangeText={setReason}
        error={error}
        testID="remove-payment-reason"
      />
    </DialogShell>
  );
}

// --- Send email modal ---------------------------------------------------------------------------

export interface SendEmailFormValues {
  readonly to: ReadonlyArray<string>;
  readonly language: Locale;
  readonly purpose: DeliveryPurpose;
  readonly reminders: boolean;
}

export interface SendPreview {
  readonly to: ReadonlyArray<string>;
  readonly subject: string;
  readonly body?: string | null | undefined;
  readonly attachments: ReadonlyArray<{ readonly filename: string }>;
}

export function SendEmailModal(props: {
  readonly visible: boolean;
  readonly numberLabel: string;
  readonly defaultRecipients: ReadonlyArray<string>;
  readonly defaultLanguage: Locale;
  readonly busy: boolean;
  readonly previewCall: PreviewCall<SendEmailFormValues, SendPreview>;
  readonly onClose: () => void;
  readonly onSubmit: (values: SendEmailFormValues) => void;
}) {
  const { t } = useI18n();
  const defaultRecipients = Arr.join(props.defaultRecipients, ", ");
  const [recipientsText, setRecipientsText] = useState(defaultRecipients);
  const [language, setLanguage] = useState<Locale>(props.defaultLanguage);
  const [purpose, setPurpose] = useState<DeliveryPurpose>("document");
  const [reminders, setReminders] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (props.visible) {
      setRecipientsText(defaultRecipients);
      setLanguage(props.defaultLanguage);
      setPurpose("document");
      setReminders(true);
      setError(null);
    }
  }, [props.visible, defaultRecipients, props.defaultLanguage]);

  const values = useMemo(() => {
    const to = parseRecipients(recipientsText);
    return to.length === 0 ? null : { to, language, purpose, reminders };
  }, [recipientsText, language, purpose, reminders]);
  const preview = useValuesPreview({
    active: props.visible,
    values,
    keyOf: sendKey,
    call: props.previewCall,
  });

  const submit = () => {
    if (values === null) {
      setError(t("documents.send.noRecipient"));
      return;
    }
    if (!isPreviewReady(preview)) return;
    setError(null);
    props.onSubmit(values);
  };

  return (
    <DialogShell
      visible={props.visible}
      title={t("documents.send.title", { number: props.numberLabel })}
      onClose={props.onClose}
      actions={
        <>
          <Button
            kind="text"
            label={t("common.action.close")}
            accessibilityLabel={t("common.action.close")}
            testID="send-email-dismiss"
            onPress={props.onClose}
          />
          <Button
            kind="filled"
            label={t("documents.send.submit")}
            busy={props.busy}
            disabled={values !== null && !isPreviewReady(preview)}
            testID="send-email-submit"
            onPress={submit}
          />
        </>
      }
    >
      <TextField
        label={t("documents.send.to")}
        value={recipientsText}
        onChangeText={setRecipientsText}
        placeholder="billing@example.cz"
        keyboardType="email-address"
        autoCapitalize="none"
        error={error}
        testID="send-email-to"
      />
      <LocaleSelect
        label={t("documents.send.language")}
        value={language}
        onChange={setLanguage}
        inline
        testID="send-email-language"
      />
      <SegmentedChoice
        label={t("documents.send.purpose")}
        value={purpose}
        choices={[
          { value: "document", label: t(enumKey({ name: "deliveryPurpose", value: "document" })) },
          { value: "reminder", label: t(enumKey({ name: "deliveryPurpose", value: "reminder" })) },
        ]}
        onChange={setPurpose}
      />
      {purpose === "document" && (
        <SwitchRow
          label={t("documents.send.reminders")}
          description={t("documents.send.remindersHint")}
          value={reminders}
          onChange={setReminders}
        />
      )}
      <Text variant="meta" color="onSurfaceVariant">
        {t("documents.send.attachPdf")}
      </Text>
      <SendPreviewCard preview={preview} />
    </DialogShell>
  );
}

function SendPreviewCard({ preview }: { readonly preview: ServerPreview<SendPreview> }) {
  const { t, local } = useI18n();
  return (
    <ServerPreviewCard preview={preview} rows={3} testID="send-preview">
      {(value) => (
        <>
          <PreviewRow
            label={t("documents.send.to")}
            value={Arr.join(value.to, ", ")}
            testID="send-preview-to"
          />
          <PreviewRow
            label={local({
              cs: "Předmět",
              en: "Subject",
              pl: "Temat",
              sk: "Predmet",
              uk: "Тема",
              vi: "Tiêu đề",
            })}
            value={value.subject}
          />
          {Predicate.isNotNullish(value.body) && (
            <PreviewRow
              label={local({
                cs: "Zpráva",
                en: "Message",
                pl: "Wiadomość",
                sk: "Správa",
                uk: "Повідомлення",
                vi: "Nội dung",
              })}
              value={value.body}
            />
          )}
          <PreviewRow
            label={local({
              cs: "Přílohy",
              en: "Attachments",
              pl: "Załączniki",
              sk: "Prílohy",
              uk: "Вкладення",
              vi: "Tệp đính kèm",
            })}
            value={Arr.join(
              Arr.map(value.attachments, (a) => a.filename),
              ", ",
            )}
            testID="send-preview-attachments"
          />
        </>
      )}
    </ServerPreviewCard>
  );
}

function parseRecipients(text: string) {
  return Arr.filter(
    Arr.map(Str.split(text, emailSeparator), (s) => Str.trim(s)),
    (s) => s.length > 0,
  );
}

function sendKey(values: SendEmailFormValues) {
  return Arr.join([values.language, values.purpose, String(values.reminders), ...values.to], "\n");
}

// --- Cancel document modal ----------------------------------------------------------------------

export function CancelDocumentModal(props: {
  readonly visible: boolean;
  readonly numberLabel: string;
  readonly isTaxDocument: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (values: { readonly reason: string; readonly on?: IsoDate }) => void;
}) {
  const { t, local } = useI18n();
  const [reason, setReason] = useState("");
  const [onDate, setOnDate] = useState<string>(() => todayIsoPrague());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (props.visible) {
      setReason("");
      setOnDate(todayIsoPrague());
      setError(null);
    }
  }, [props.visible]);

  const submit = () => {
    if (Str.trim(reason) === "") {
      setError(
        local({
          cs: "Zadejte důvod storna.",
          en: "Enter a reason.",
          pl: "Wpisz powód anulowania.",
          sk: "Zadajte dôvod storna.",
          uk: "Введіть причину скасування.",
          vi: "Nhập lý do hủy.",
        }),
      );
      return;
    }
    if (Str.trim(onDate) !== "" && parseIsoDate(onDate) === undefined) {
      setError(
        local({
          cs: "Použijte datum RRRR-MM-DD.",
          en: "Use YYYY-MM-DD date format.",
          pl: "Wpisz datę w formacie RRRR-MM-DD.",
          sk: "Zadajte dátum vo formáte RRRR-MM-DD.",
          uk: "Введіть дату у форматі РРРР-ММ-ДД.",
          vi: "Nhập ngày theo định dạng YYYY-MM-DD.",
        }),
      );
      return;
    }
    setError(null);
    const value = { reason: Str.trim(reason) };
    props.onSubmit(Str.trim(onDate) === "" ? value : { ...value, on: IsoDate.make(onDate) });
  };

  return (
    <DialogShell
      visible={props.visible}
      title={t("documents.cancel.title", { number: props.numberLabel })}
      onClose={props.onClose}
      actions={
        <>
          <Button kind="text" label={t("common.action.cancel")} onPress={props.onClose} />
          <Button
            kind="danger"
            label={t("documents.cancel.confirm")}
            busy={props.busy}
            testID="cancel-document-submit"
            onPress={submit}
          />
        </>
      }
    >
      <Banner
        tone="warning"
        text={
          props.isTaxDocument ? t("documents.cancel.taxBody") : t("documents.cancel.nonTaxBody")
        }
      />
      <TextField
        label={t("documents.cancel.reason")}
        value={reason}
        onChangeText={setReason}
        error={error}
        testID="cancel-reason-input"
      />
      <TextField
        label={t("documents.cancel.date")}
        value={onDate}
        onChangeText={setOnDate}
        placeholder="YYYY-MM-DD"
      />
    </DialogShell>
  );
}

// --- Credit note modal --------------------------------------------------------------------------

export interface CreditNoteFormValues {
  readonly reason: string;
  readonly correctedOn?: IsoDate;
  readonly lines:
    | "full"
    | ReadonlyArray<{
        readonly line: LineId;
        readonly quantity?: BigDecimal.BigDecimal;
      }>;
}

function selectedCreditNoteLines(
  mode: "full" | "partial",
  lines: ReadonlyArray<LineItemView>,
  quantities: Readonly<Record<string, string>>,
): CreditNoteFormValues["lines"] | null {
  if (mode === "full") return "full";

  const selected: Array<{ readonly line: LineId; readonly quantity: BigDecimal.BigDecimal }> = [];
  for (const line of lines) {
    const parsed = parseDecimalInput(quantities[line.id] ?? "");
    if (parsed !== null && BigDecimal.isGreaterThan(parsed, BigDecimal.fromBigInt(0n))) {
      selected.push({ line: line.id, quantity: parsed });
    }
  }
  return selected.length === 0 ? null : selected;
}

const creditNoteErrorCopy = {
  reason: {
    cs: "Zadejte důvod opravy.",
    en: "Enter a correction reason.",
    pl: "Wpisz przyczynę korekty.",
    sk: "Zadajte dôvod opravy.",
    uk: "Введіть причину коригування.",
    vi: "Nhập lý do điều chỉnh.",
  },
  date: {
    cs: "Použijte datum RRRR-MM-DD.",
    en: "Use YYYY-MM-DD date format.",
    pl: "Wpisz datę w formacie RRRR-MM-DD.",
    sk: "Zadajte dátum vo formáte RRRR-MM-DD.",
    uk: "Введіть дату у форматі РРРР-ММ-ДД.",
    vi: "Nhập ngày theo định dạng YYYY-MM-DD.",
  },
  lines: {
    cs: "Vyberte alespoň jednu položku s kladným množstvím.",
    en: "Enter a positive quantity on at least one line.",
    pl: "Wpisz dodatnią ilość w co najmniej jednej pozycji.",
    sk: "Zadajte kladné množstvo aspoň pri jednej položke.",
    uk: "Введіть додатну кількість принаймні в одній позиції.",
    vi: "Nhập số lượng dương cho ít nhất một mục.",
  },
} satisfies Readonly<Record<string, LocalCopy>>;

function creditNoteValues(
  reason: string,
  correctedOn: string,
  mode: "full" | "partial",
  parsedLines: ReadonlyArray<LineItemView>,
  quantities: Readonly<Record<string, string>>,
): Result.Result<CreditNoteFormValues, keyof typeof creditNoteErrorCopy> {
  const trimmedReason = Str.trim(reason);
  if (trimmedReason === "") return Result.fail("reason");

  const hasCorrectedOn = Str.trim(correctedOn) !== "";
  if (hasCorrectedOn && parseIsoDate(correctedOn) === undefined) return Result.fail("date");

  const base = { reason: trimmedReason };
  const values = hasCorrectedOn ? { ...base, correctedOn: IsoDate.make(correctedOn) } : base;
  const lines = selectedCreditNoteLines(mode, parsedLines, quantities);
  if (lines === null) return Result.fail("lines");
  return Result.succeed({ ...values, lines });
}

interface CreditNoteProps {
  readonly visible: boolean;
  readonly doc: DocumentView;
  readonly parsedLines: ReadonlyArray<LineItemView>;
  readonly busy: boolean;
  readonly previewCall: PreviewCall<CreditNoteFormValues, Pick<DocumentView, "totals">>;
  readonly onClose: () => void;
  readonly onSubmit: (values: CreditNoteFormValues) => void;
}

export function CreditNoteModal(props: CreditNoteProps) {
  // Cache refreshes can replace line objects without changing the document.
  return props.visible ? (
    <CreditNoteForm key={`${props.doc.id}:${props.doc.revision}`} {...props} />
  ) : null;
}

function CreditNoteForm(props: CreditNoteProps) {
  const { t, local } = useI18n();
  const form = useCreditNoteForm(props.parsedLines);
  const { mode, setMode, reason, setReason, correctedOn, setCorrectedOn, error, setError } = form;
  const { values } = form;
  const valid = Result.isSuccess(values) ? values.success : null;
  const preview = useValuesPreview({
    active: props.visible,
    values: valid,
    keyOf: creditNoteKey,
    call: props.previewCall,
  });
  const confirmable = valid !== null && isPreviewReady(preview);

  const submit = () => {
    if (Result.isFailure(values)) {
      setError(local(creditNoteErrorCopy[values.failure]));
      return;
    }
    if (!confirmable) return;
    setError(null);
    props.onSubmit(values.success);
  };

  return (
    <DialogShell
      visible={props.visible}
      title={t("documents.creditNote.title", { number: props.doc.number ?? "" })}
      onClose={props.onClose}
      actions={
        <>
          <Button kind="text" label={t("common.action.cancel")} onPress={props.onClose} />
          <Button
            kind="filled"
            label={t("documents.creditNote.submit")}
            busy={props.busy}
            disabled={valid !== null && !confirmable}
            testID="credit-note-submit"
            onPress={submit}
          />
        </>
      }
    >
      {error !== null && <Banner text={error} />}
      <Banner tone="info" text={t("documents.creditNote.inheritsRate")} />
      <SegmentedChoice
        value={mode}
        choices={[
          { value: "full", label: t("documents.creditNote.full") },
          { value: "partial", label: t("documents.creditNote.partial") },
        ]}
        onChange={setMode}
      />
      <TextField
        label={t("documents.creditNote.reason")}
        placeholder={t("documents.creditNote.reasonHint")}
        value={reason}
        onChangeText={setReason}
        testID="credit-note-reason"
      />
      <TextField
        label={t("common.field.date")}
        value={correctedOn}
        onChangeText={setCorrectedOn}
        placeholder="YYYY-MM-DD"
      />
      {mode === "partial" && (
        <CreditNoteLineFields
          lines={props.parsedLines}
          currency={props.doc.totals.gross.currency}
          quantities={form.quantities}
          setQuantities={form.setQuantities}
        />
      )}
      <ServerPreviewCard preview={preview} rows={TOTALS_ROWS} testID="credit-note-preview">
        {(value) => <PreviewTotalsRows totals={value.totals} testID="credit-note-preview" />}
      </ServerPreviewCard>
    </DialogShell>
  );
}

function useCreditNoteForm(parsedLines: ReadonlyArray<LineItemView>) {
  const [mode, setMode] = useState<"full" | "partial">("full");
  const [reason, setReason] = useState("");
  const [correctedOn, setCorrectedOn] = useState<string>(() => todayIsoPrague());
  const [quantities, setQuantities] = useState<Record<string, string>>(() =>
    EffectRecord.fromEntries(
      Arr.map(parsedLines, (line) => [line.id, decimalToInputString(line.quantity)] as const),
    ),
  );
  const [error, setError] = useState<string | null>(null);

  const values = useMemo(
    () => creditNoteValues(reason, correctedOn, mode, parsedLines, quantities),
    [reason, correctedOn, mode, parsedLines, quantities],
  );
  return {
    mode,
    setMode,
    reason,
    setReason,
    correctedOn,
    setCorrectedOn,
    quantities,
    setQuantities,
    error,
    setError,
    values,
  };
}

function CreditNoteLineFields(props: {
  readonly lines: ReadonlyArray<LineItemView>;
  readonly currency: CurrencyCode;
  readonly quantities: Readonly<Record<string, string>>;
  readonly setQuantities: React.Dispatch<React.SetStateAction<Record<string, string>>>;
}) {
  const { t, locale } = useI18n();
  return (
    <View className="gap-2">
      <Text variant="labelMedium" color="onSurfaceVariant">
        {t("documents.creditNote.pickLines")}
      </Text>
      {Arr.map(props.lines, (line) => (
        <TextField
          key={line.id}
          label={`${line.description} (${formatMoney(
            locale,
            MoneyMath.make(line.unitPrice, props.currency),
          )})`}
          value={props.quantities[line.id] ?? ""}
          onChangeText={(value) => props.setQuantities((prev) => ({ ...prev, [line.id]: value }))}
          keyboardType="decimal-pad"
        />
      ))}
    </View>
  );
}

function creditNoteKey(values: CreditNoteFormValues) {
  return Arr.join(
    [
      values.reason,
      values.correctedOn ?? "",
      ...(values.lines === "full"
        ? ["full"]
        : Arr.map(values.lines, (l) =>
            l.quantity === undefined
              ? l.line
              : `${l.line}=${l.quantity.value}e-${l.quantity.scale}`,
          )),
    ],
    "\n",
  );
}

// --- Unlock document modal ----------------------------------------------------------------------

export function UnlockDocumentModal(props: {
  readonly visible: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (reason: string) => void;
}) {
  const { t, local } = useI18n();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (props.visible) {
      setReason("");
      setError(null);
    }
  }, [props.visible]);

  const submit = () => {
    if (Str.trim(reason) === "") {
      setError(
        local({
          cs: "Zadejte důvod odemknutí.",
          en: "Enter a reason.",
          pl: "Wpisz powód odblokowania.",
          sk: "Zadajte dôvod odomknutia.",
          uk: "Введіть причину розблокування.",
          vi: "Nhập lý do mở khóa.",
        }),
      );
      return;
    }
    setError(null);
    props.onSubmit(Str.trim(reason));
  };

  return (
    <DialogShell
      visible={props.visible}
      title={t("documents.detail.unlockTitle")}
      onClose={props.onClose}
      actions={
        <>
          <Button kind="text" label={t("common.action.cancel")} onPress={props.onClose} />
          <Button
            kind="filled"
            label={t("documents.detail.unlock")}
            busy={props.busy}
            testID="unlock-document-submit"
            onPress={submit}
          />
        </>
      }
    >
      <Text variant="bodyMedium" color="onSurfaceVariant">
        {t("documents.detail.unlockBody")}
      </Text>
      <TextField
        label={t("common.confirm.reasonLabel")}
        value={reason}
        onChangeText={setReason}
        error={error}
        testID="unlock-reason-input"
      />
    </DialogShell>
  );
}
