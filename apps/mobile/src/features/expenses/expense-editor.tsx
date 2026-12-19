import type { VatTreatment } from "@kvitbit/domain/contract";
import type { AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import Plus from "lucide-react-native/icons/plus";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Banner,
  Button,
  Card,
  CurrencySelect,
  DateField,
  Section,
  SegmentedChoice,
  TextField,
} from "../../ui";
import { InfoHint } from "../shared/info-hint";
import { runFeatureSync } from "../ui-effect";
import {
  type DeductibilityMode,
  EXPENSE_VAT_TREATMENTS,
  type ExpenseFormState,
  type VatRowDraft,
  vatBreakdownDifference,
} from "./model";

export type ExpenseFormUpdater = (form: ExpenseFormState) => ExpenseFormState;

interface FormSectionProps {
  readonly form: ExpenseFormState;
  readonly onFieldChange: (updater: ExpenseFormUpdater, input?: AutosaveInput) => void;
  readonly onBlur: () => void;
  readonly errMsg: (key: string) => string | null;
}

interface ExpenseEditorProps extends FormSectionProps {
  readonly autosaveStatus: ReactNode;
  readonly bannerError: string | null;
  readonly rejectedReceipts: ReactNode;
}

export function ExpenseEditor(props: ExpenseEditorProps) {
  const { form, onFieldChange, onBlur, autosaveStatus, bannerError, rejectedReceipts } = props;
  const { t } = useI18n();
  return (
    <>
      {autosaveStatus}
      {bannerError !== null && <Banner text={bannerError} />}
      {rejectedReceipts}
      <SegmentedChoice
        label={t("common.field.status")}
        value={form.status}
        choices={[
          { value: "complete", label: t("enum.expenseStatus.complete") },
          { value: "incomplete", label: t("enum.expenseStatus.incomplete") },
        ]}
        onChange={(status) => onFieldChange((f) => ({ ...f, status }), "discrete")}
      />
      <ExpenseSupplierFields
        form={form}
        onFieldChange={onFieldChange}
        onBlur={onBlur}
        errMsg={props.errMsg}
      />
      <ExpenseDateFields
        form={form}
        onFieldChange={onFieldChange}
        onBlur={onBlur}
        errMsg={props.errMsg}
      />
      <ExpenseAmountFields
        form={form}
        onFieldChange={onFieldChange}
        onBlur={onBlur}
        errMsg={props.errMsg}
      />
      <ExpenseVatFields
        form={form}
        onFieldChange={onFieldChange}
        onBlur={onBlur}
        errMsg={props.errMsg}
      />
      <ExpenseCategoryFields form={form} onFieldChange={onFieldChange} onBlur={onBlur} />
    </>
  );
}

function ExpenseSupplierFields({ form, onFieldChange, onBlur, errMsg }: FormSectionProps) {
  const { t } = useI18n();
  return (
    <Section title={t("expenses.editor.supplier")}>
      <TextField
        label={t("common.field.name")}
        value={form.supplierName}
        onChangeText={(supplierName) =>
          onFieldChange((f) => ({ ...f, supplierName, supplierContactId: null }), "text")
        }
        onBlur={onBlur}
        error={errMsg("supplier.manual.name")}
      />
      <TextField
        label={t("common.field.ico")}
        keyboardType="number-pad"
        value={form.supplierIco}
        onChangeText={(supplierIco) =>
          onFieldChange((f) => ({ ...f, supplierIco, supplierContactId: null }), "text")
        }
        onBlur={onBlur}
        error={errMsg("supplier.ico")}
      />
      <TextField
        label={t("common.field.dic")}
        autoCapitalize="characters"
        value={form.supplierDic}
        onChangeText={(supplierDic) =>
          onFieldChange((f) => ({ ...f, supplierDic, supplierContactId: null }), "text")
        }
        onBlur={onBlur}
      />
      {form.supplierContactId === null && (
        <TextField
          label={t("expenses.editor.supplierCountry")}
          placeholder="CZ"
          value={form.supplierCountry}
          onChangeText={(supplierCountry) =>
            onFieldChange((f) => ({ ...f, supplierCountry }), "text")
          }
          autoCapitalize="characters"
          maxLength={2}
          onBlur={onBlur}
          error={errMsg("supplier.manual.country")}
        />
      )}
      <TextField
        label={t("expenses.editor.number")}
        value={form.supplierDocumentNumber}
        onChangeText={(supplierDocumentNumber) =>
          onFieldChange((f) => ({ ...f, supplierDocumentNumber }), "text")
        }
        onBlur={onBlur}
      />
      <TextField
        testID="expense-variable-symbol"
        label={t("expenses.editor.variableSymbol")}
        labelAction={<InfoHint text={t("expenses.editor.variableSymbolHint")} />}
        keyboardType="number-pad"
        maxLength={10}
        value={form.variableSymbol}
        onChangeText={(variableSymbol) => onFieldChange((f) => ({ ...f, variableSymbol }), "text")}
        onBlur={onBlur}
        error={errMsg("variableSymbol")}
      />
    </Section>
  );
}

function ExpenseDateFields({ form, onFieldChange, onBlur, errMsg }: FormSectionProps) {
  const { t } = useI18n();
  return (
    <Section title={t("common.field.date")}>
      <DateField
        label={t("expenses.editor.issueDate")}
        value={form.issuedOn}
        onChange={(issuedOn) => onFieldChange((f) => ({ ...f, issuedOn }), "text")}
        onBlur={onBlur}
        clearable={form.status !== "complete"}
        error={errMsg("issuedOn")}
        testID="expense-issued-on"
      />
      <DateField
        label={t("expenses.editor.taxableSupplyDate")}
        value={form.taxableSupplyOn}
        onChange={(taxableSupplyOn) => onFieldChange((f) => ({ ...f, taxableSupplyOn }), "text")}
        onBlur={onBlur}
        clearable
        error={errMsg("taxableSupplyOn")}
        testID="expense-taxable-supply-on"
      />
      <DateField
        label={t("expenses.editor.dueDate")}
        value={form.dueOn}
        onChange={(dueOn) => onFieldChange((f) => ({ ...f, dueOn }), "text")}
        onBlur={onBlur}
        clearable
        error={errMsg("dueOn")}
        testID="expense-due-on"
      />
    </Section>
  );
}

function ExpenseAmountFields({ form, onFieldChange, onBlur, errMsg }: FormSectionProps) {
  const { t, local } = useI18n();
  return (
    <Section title={t("common.field.amount")}>
      <CurrencySelect
        label={t("common.field.currency")}
        value={form.currency}
        onChange={(currency) => onFieldChange((f) => ({ ...f, currency }), "discrete")}
      />
      <TextField
        label={t("expenses.editor.gross")}
        keyboardType="decimal-pad"
        value={form.total}
        onChangeText={(total) => onFieldChange((f) => ({ ...f, total }), "text")}
        onBlur={onBlur}
        error={errMsg("total")}
        testID="expense-total"
      />

      <SegmentedChoice<DeductibilityMode>
        label={local({
          cs: "Odpočet DPH",
          en: "VAT deductibility",
          pl: "Odliczenie VAT",
          sk: "Odpočet DPH",
          uk: "Податковий кредит з ПДВ",
          vi: "Khấu trừ thuế GTGT",
        })}
        value={form.deductibilityMode}
        choices={[
          {
            value: "full",
            label: local({
              cs: "100 %",
              en: "Full (100%)",
              pl: "100 %",
              sk: "100 %",
              uk: "100 %",
              vi: "100 %",
            }),
          },
          {
            value: "partial",
            label: local({
              cs: "Částečný",
              en: "Partial %",
              pl: "Częściowe",
              sk: "Čiastočný",
              uk: "Частковий",
              vi: "Một phần",
            }),
          },
          {
            value: "none",
            label: local({
              cs: "0 %",
              en: "None (0%)",
              pl: "0 %",
              sk: "0 %",
              uk: "0 %",
              vi: "0 %",
            }),
          },
        ]}
        onChange={(deductibilityMode) =>
          onFieldChange((f) => ({ ...f, deductibilityMode }), "discrete")
        }
      />
      {form.deductibilityMode === "partial" && (
        <TextField
          label={local({
            cs: "Procento odpočtu (1–99)",
            en: "Deductible % (1–99)",
            pl: "Procent odliczenia (1–99)",
            sk: "Percento odpočtu (1–99)",
            uk: "Відсоток податкового кредиту (1–99)",
            vi: "Tỷ lệ khấu trừ % (1–99)",
          })}
          keyboardType="number-pad"
          value={form.deductiblePercent}
          onChangeText={(deductiblePercent) =>
            onFieldChange((f) => ({ ...f, deductiblePercent }), "text")
          }
          onBlur={onBlur}
          error={errMsg("deductiblePercent")}
        />
      )}
    </Section>
  );
}

function ExpenseVatFields({ form, onFieldChange, onBlur, errMsg }: FormSectionProps) {
  const { t } = useI18n();
  const vatDiff = vatBreakdownDifference(form.total, form.vatRows);
  return (
    <Section
      title={t("expenses.editor.vatBreakdown")}
      action={
        <Button
          kind="text"
          icon={Plus}
          label={t("expenses.editor.addVatRow")}
          onPress={() =>
            onFieldChange(
              (f) => ({
                ...f,
                vatRows: [
                  ...f.vatRows,
                  {
                    id: `vat-${runFeatureSync(Clock.currentTimeMillis)}-${f.vatRows.length}`,
                    treatment: "standard",
                    base: "",
                    vat: "0",
                  },
                ],
              }),
              "discrete",
            )
          }
        />
      }
    >
      {Arr.map(form.vatRows, (row, idx) => (
        <ExpenseVatRow
          key={row.id}
          row={row}
          idx={idx}
          onFieldChange={onFieldChange}
          onBlur={onBlur}
          errMsg={errMsg}
        />
      ))}
      {vatDiff !== null && vatDiff !== 0 && (
        <Banner
          tone="warning"
          text={t("expenses.editor.difference", { amount: `${vatDiff} ${form.currency}` })}
        />
      )}
    </Section>
  );
}

function updateVatRow(
  onFieldChange: FormSectionProps["onFieldChange"],
  idx: number,
  patch: Partial<VatRowDraft>,
  input: AutosaveInput,
) {
  onFieldChange(
    (form) => ({
      ...form,
      vatRows: Arr.map(form.vatRows, (row, index) => (index === idx ? { ...row, ...patch } : row)),
    }),
    input,
  );
}

function ExpenseVatRow({
  row,
  idx,
  onFieldChange,
  onBlur,
  errMsg,
}: Omit<FormSectionProps, "form"> & {
  readonly row: VatRowDraft;
  readonly idx: number;
}) {
  const { t } = useI18n();
  return (
    <Card>
      <SegmentedChoice<VatTreatment>
        value={row.treatment}
        choices={Arr.map(EXPENSE_VAT_TREATMENTS, (tr) => ({
          value: tr,
          label: t(`enum.vatTreatment.${tr}`),
        }))}
        onChange={(treatment) => updateVatRow(onFieldChange, idx, { treatment }, "discrete")}
      />
      <View className="flex-row gap-2">
        <View className="flex-1">
          <TextField
            label={t("expenses.editor.base")}
            keyboardType="decimal-pad"
            value={row.base}
            onChangeText={(base) => updateVatRow(onFieldChange, idx, { base }, "text")}
            onBlur={onBlur}
            error={errMsg(`vat.${idx}.base`)}
          />
        </View>
        <View className="flex-1">
          <TextField
            label={t("expenses.editor.vat")}
            keyboardType="decimal-pad"
            value={row.vat}
            onChangeText={(vat) => updateVatRow(onFieldChange, idx, { vat }, "text")}
            onBlur={onBlur}
            error={errMsg(`vat.${idx}.vat`)}
          />
        </View>
      </View>
      <Button
        kind="text"
        label={t("common.action.remove")}
        onPress={() =>
          onFieldChange(
            (f) => ({ ...f, vatRows: Arr.filter(f.vatRows, (_, i) => i !== idx) }),
            "discrete",
          )
        }
      />
    </Card>
  );
}

function ExpenseCategoryFields({
  form,
  onFieldChange,
  onBlur,
}: Pick<FormSectionProps, "form" | "onFieldChange" | "onBlur">) {
  const { t } = useI18n();
  return (
    <Section title={t("common.field.category")}>
      <TextField
        label={t("common.field.category")}
        value={form.category}
        onChangeText={(category) => onFieldChange((f) => ({ ...f, category }), "text")}
        onBlur={onBlur}
      />
      <TextField
        label={t("common.field.tags")}
        supporting={t("expenses.editor.tagsHint")}
        value={form.tags}
        onChangeText={(tags) => onFieldChange((f) => ({ ...f, tags }), "text")}
        onBlur={onBlur}
      />
      <TextField
        label={t("common.field.note")}
        multiline
        value={form.note}
        onChangeText={(note) => onFieldChange((f) => ({ ...f, note }), "text")}
        onBlur={onBlur}
      />
    </Section>
  );
}
