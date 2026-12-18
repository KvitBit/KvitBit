import { formatBankAccount } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Banner,
  Card,
  CurrencySelect,
  LocaleSelect,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
} from "../../ui";
import { ReviewField } from "../shared/review-fields";
import type { BankAccountOption } from "./codecs";
import { EditorFxFields, type EditorFxStatus } from "./editor-fx-fields";
import {
  defaultBankAccountId,
  matchingBankAccounts,
  matchingSeries,
  PAYMENT_METHODS,
} from "./editor-model";
import type { EditorReferences } from "./editor-references";
import type { EditorDraftFields } from "./editor-state";

interface PaymentFields extends EditorDraftFields {
  readonly isIssued: boolean;
  readonly canAdmin: boolean;
  readonly hasSavedTerms: boolean;
  readonly showVat: boolean;
  readonly bankAccounts: ReadonlyArray<BankAccountOption>;
  readonly seriesList: EditorReferences["seriesList"];
  readonly fxStatus: EditorFxStatus;
}

export function EditorPaymentSection({
  draft,
  setDraft,
  isLocked,
  isIssued,
  canAdmin,
  hasSavedTerms,
  showVat,
  bankAccounts,
  seriesList,
  fxStatus,
}: PaymentFields) {
  const { t } = useI18n();
  return (
    <Section title={t("documents.editor.section.payment")}>
      <Card>
        <CurrencyChoice
          draft={draft}
          setDraft={setDraft}
          isLocked={isLocked}
          bankAccounts={bankAccounts}
        />
        <EditorFxFields draft={draft} setDraft={setDraft} isLocked={isLocked} status={fxStatus} />
        <SegmentedChoice
          label={t("documents.editor.paymentMethod")}
          value={draft.paymentMethod}
          choices={Arr.map(PAYMENT_METHODS, (m) => ({
            value: m,
            label: t(enumKey({ name: "paymentMethod", value: m })),
          }))}
          onChange={(paymentMethod) => {
            if (!isLocked) setDraft({ ...draft, paymentMethod });
          }}
        />
        <BankAccountChoice
          draft={draft}
          setDraft={setDraft}
          isLocked={isLocked}
          bankAccounts={bankAccounts}
        />
        <ReviewField name="series">
          <NumberingFields
            draft={draft}
            setDraft={setDraft}
            isLocked={isLocked}
            seriesList={seriesList}
            isIssued={isIssued}
            canAdmin={canAdmin}
            hasSavedTerms={hasSavedTerms}
          />
        </ReviewField>
        <SavedTermsFields
          draft={draft}
          setDraft={setDraft}
          isLocked={isLocked}
          hasSavedTerms={hasSavedTerms}
          showVat={showVat}
        />
        <View className="flex-row gap-2">
          <View className="flex-1">
            <TextField
              label={t("documents.editor.variableSymbol")}
              value={draft.variableSymbol}
              onChangeText={(value) => setDraft({ ...draft, variableSymbol: value })}
              keyboardType="number-pad"
              maxLength={10}
              disabled={isLocked}
            />
          </View>
          <View className="flex-1">
            <ReviewField name="orderNumber">
              <TextField
                label={t("documents.editor.orderNumber")}
                value={draft.orderNumber}
                onChangeText={(value) => setDraft({ ...draft, orderNumber: value })}
                disabled={isLocked}
              />
            </ReviewField>
          </View>
        </View>
      </Card>
    </Section>
  );
}

type BankAccountFields = EditorDraftFields & {
  readonly bankAccounts: ReadonlyArray<BankAccountOption>;
};

function CurrencyChoice({ draft, setDraft, isLocked, bankAccounts }: BankAccountFields) {
  const { t } = useI18n();
  return (
    <CurrencySelect
      label={t("documents.editor.currency")}
      value={draft.currency}
      disabled={isLocked}
      onChange={(currency) => {
        if (isLocked) return;
        setDraft({
          ...draft,
          currency,
          bankAccountId: defaultBankAccountId(bankAccounts, currency),
        });
      }}
    />
  );
}

function BankAccountChoice({ draft, setDraft, isLocked, bankAccounts }: BankAccountFields) {
  const { t } = useI18n();
  const currencyBankAccounts = matchingBankAccounts(bankAccounts, draft.currency);
  if (currencyBankAccounts.length === 0) {
    return (
      <Banner
        tone="warning"
        text={t("documents.editor.warning.no_bank_account_for_currency", {
          currency: draft.currency,
        })}
      />
    );
  }
  return (
    <SegmentedChoice
      label={t("documents.editor.bankAccount")}
      value={draft.bankAccountId}
      choices={Arr.map(currencyBankAccounts, (b) => {
        const display = formatBankAccount(b) ?? b.iban;
        return {
          value: b.id,
          label: (b.name ?? "") !== "" ? `${b.name} (${display})` : display,
        };
      })}
      onChange={(bankAccountId) => {
        if (!isLocked) setDraft({ ...draft, bankAccountId });
      }}
    />
  );
}

function savedValueChoice(local: ReturnType<typeof useI18n>["local"]) {
  return {
    value: "keep" as const,
    label: local({
      cs: "Ponechat uložené",
      en: "Keep saved value",
      pl: "Zachowaj zapisaną wartość",
      sk: "Ponechať uloženú hodnotu",
      uk: "Залишити збережене значення",
      vi: "Giữ giá trị đã lưu",
    }),
  };
}

function NumberingFields({
  draft,
  setDraft,
  isLocked,
  seriesList,
  isIssued,
  canAdmin,
  hasSavedTerms,
}: EditorDraftFields & {
  readonly seriesList: EditorReferences["seriesList"];
  readonly isIssued: boolean;
  readonly canAdmin: boolean;
  readonly hasSavedTerms: boolean;
}) {
  const { t } = useI18n();
  if (!isIssued) {
    return (
      <SeriesChoice
        draft={draft}
        setDraft={setDraft}
        isLocked={isLocked}
        seriesList={seriesList}
        hasSavedTerms={hasSavedTerms}
      />
    );
  }
  if (!canAdmin || isLocked) return null;
  return (
    <TextField
      label={t("documents.editor.overrideNumber")}
      value={draft.overrideNumber}
      onChangeText={(value) => setDraft({ ...draft, overrideNumber: value })}
    />
  );
}

function SeriesChoice({
  draft,
  setDraft,
  isLocked,
  seriesList,
  hasSavedTerms,
}: EditorDraftFields & {
  readonly seriesList: EditorReferences["seriesList"];
  readonly hasSavedTerms: boolean;
}) {
  const { t, local } = useI18n();
  const kindSeries = matchingSeries(seriesList, draft.kind);
  if (kindSeries.length === 0) return null;
  const selectedSeries = Option.getOrNull(
    Arr.findFirst(kindSeries, (series) => series.id === draft.seriesId),
  );
  const keepSaved = savedValueChoice(local);
  return (
    <>
      <SegmentedChoice
        label={t("documents.editor.series")}
        value={draft.seriesId ?? (hasSavedTerms ? null : "keep")}
        choices={[
          ...(!hasSavedTerms ? [keepSaved] : []),
          ...Arr.map(kindSeries, (s) => ({ value: s.id, label: s.name })),
        ]}
        onChange={(seriesId) => {
          if (!isLocked) setDraft({ ...draft, seriesId: seriesId === "keep" ? null : seriesId });
        }}
      />
      {selectedSeries !== null && (
        <Text variant="meta" color="onSurfaceVariant" numeric>
          {t("documents.editor.numberHint", { number: selectedSeries.nextNumber })}
        </Text>
      )}
    </>
  );
}

function SavedTermsFields({
  draft,
  setDraft,
  isLocked,
  hasSavedTerms,
  showVat,
}: EditorDraftFields & { readonly hasSavedTerms: boolean; readonly showVat: boolean }) {
  const { t, local } = useI18n();
  const keepSaved = savedValueChoice(local);
  const keepSavedLanguage = () => {
    if (!isLocked) setDraft({ ...draft, language: null });
  };
  return (
    <>
      <ReviewField name="language">
        <LocaleSelect
          label={t("documents.editor.language")}
          value={draft.language}
          disabled={isLocked}
          testID="editor-language"
          onChange={(language) => {
            if (!isLocked) setDraft({ ...draft, language });
          }}
          clear={
            hasSavedTerms ? undefined : { label: keepSaved.label, onSelect: keepSavedLanguage }
          }
        />
      </ReviewField>
      {showVat && (
        <VatPricingBasis
          draft={draft}
          setDraft={setDraft}
          isLocked={isLocked}
          hasSavedTerms={hasSavedTerms}
        />
      )}
    </>
  );
}

function VatPricingBasis({
  draft,
  setDraft,
  isLocked,
  hasSavedTerms,
}: EditorDraftFields & { readonly hasSavedTerms: boolean }) {
  const { t, local } = useI18n();
  if (hasSavedTerms) {
    return (
      <SwitchRow
        label={t("documents.editor.pricesIncludeVat")}
        value={draft.pricesIncludeVat === true}
        disabled={isLocked}
        onChange={(pricesIncludeVat) => setDraft({ ...draft, pricesIncludeVat })}
      />
    );
  }
  const keepSaved = savedValueChoice(local);
  let pricesIncludeVatChoice: "keep" | "inclusive" | "exclusive" = "exclusive";
  if (draft.pricesIncludeVat === null) pricesIncludeVatChoice = "keep";
  else if (draft.pricesIncludeVat === true) pricesIncludeVatChoice = "inclusive";
  return (
    <SegmentedChoice
      label={t("documents.editor.pricesIncludeVat")}
      value={pricesIncludeVatChoice}
      choices={[
        keepSaved,
        {
          value: "inclusive",
          label: local({
            cs: "S DPH",
            en: "Including VAT",
            pl: "Z VAT",
            sk: "S DPH",
            uk: "З ПДВ",
            vi: "Đã gồm thuế GTGT",
          }),
        },
        {
          value: "exclusive",
          label: local({
            cs: "Bez DPH",
            en: "Excluding VAT",
            pl: "Bez VAT",
            sk: "Bez DPH",
            uk: "Без ПДВ",
            vi: "Chưa gồm thuế GTGT",
          }),
        },
      ]}
      onChange={(basis) => {
        if (!isLocked)
          setDraft({
            ...draft,
            pricesIncludeVat: basis === "keep" ? null : basis === "inclusive",
          });
      }}
    />
  );
}
