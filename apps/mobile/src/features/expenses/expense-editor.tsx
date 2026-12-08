import type { VatTreatment } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Clock from "effect/Clock";
import { Plus } from "lucide-react-native";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Banner,
  Button,
  Card,
  CurrencySelect,
  Section,
  SegmentedChoice,
  TextField,
} from "../../ui";
import { runFeatureSync } from "../ui-effect";
import {
  type DeductibilityMode,
  EXPENSE_VAT_TREATMENTS,
  type ExpenseFormState,
  type VatRowDraft,
  vatBreakdownDifference,
} from "./model";

interface FormSectionProps {
  readonly form: ExpenseFormState;
  readonly setForm: Dispatch<SetStateAction<ExpenseFormState>>;
  readonly errMsg: (key: string) => string | null;
}

interface ExpenseEditorProps extends FormSectionProps {
  readonly bannerError: string | null;
  readonly rejectedReceipts: ReactNode;
}

export function ExpenseEditor(props: ExpenseEditorProps) {
  const { form, setForm, bannerError, rejectedReceipts } = props;
  const { t } = useI18n();
  return (
    <>
      {bannerError !== null && <Banner text={bannerError} />}
      {rejectedReceipts}
      <SegmentedChoice
        label={t("common.field.status")}
        value={form.status}
        choices={[
          { value: "complete", label: t("enum.expenseStatus.complete") },
          { value: "incomplete", label: t("enum.expenseStatus.incomplete") },
        ]}
        onChange={(status) => setForm((f) => ({ ...f, status }))}
      />
      <ExpenseSupplierFields form={form} setForm={setForm} errMsg={props.errMsg} />
      <ExpenseDateFields form={form} setForm={setForm} errMsg={props.errMsg} />
      <ExpenseAmountFields form={form} setForm={setForm} errMsg={props.errMsg} />
      <ExpenseVatFields form={form} setForm={setForm} errMsg={props.errMsg} />
      <ExpenseCategoryFields form={form} setForm={setForm} />
    </>
  );
}

export function ExpenseEditorFooter({
  isNew,
  saving,
  canSave,
  onCancel,
  onSave,
}: {
  readonly isNew: boolean;
  readonly saving: boolean;
  readonly canSave: boolean;
  readonly onCancel: () => void;
  readonly onSave: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {!isNew && <Button kind="text" label={t("common.action.cancel")} onPress={onCancel} />}
      <Button
        label={t("common.action.save")}
        busy={saving}
        disabled={!canSave}
        onPress={onSave}
        testID="expense-save"
      />
    </>
  );
}

function ExpenseSupplierFields({ form, setForm, errMsg }: FormSectionProps) {
  const { t } = useI18n();
  return (
    <Section title={t("expenses.editor.supplier")}>
      <TextField
        label={t("common.field.name")}
        value={form.supplierName}
        onChangeText={(supplierName) => setForm((f) => ({ ...f, supplierName }))}
        error={errMsg("supplier.manual.name")}
      />
      <TextField
        label={t("common.field.ico")}
        value={form.supplierIco}
        onChangeText={(supplierIco) => setForm((f) => ({ ...f, supplierIco }))}
        error={errMsg("supplier.ico")}
      />
      <TextField
        label={t("common.field.dic")}
        value={form.supplierDic}
        onChangeText={(supplierDic) => setForm((f) => ({ ...f, supplierDic }))}
      />
      <TextField
        label={t("expenses.editor.number")}
        value={form.supplierDocumentNumber}
        onChangeText={(supplierDocumentNumber) =>
          setForm((f) => ({ ...f, supplierDocumentNumber }))
        }
      />
    </Section>
  );
}

function ExpenseDateFields({ form, setForm, errMsg }: FormSectionProps) {
  const { t } = useI18n();
  return (
    <Section title={t("common.field.date")}>
      <TextField
        label={t("expenses.editor.issueDate")}
        placeholder="YYYY-MM-DD"
        value={form.issuedOn}
        onChangeText={(issuedOn) => setForm((f) => ({ ...f, issuedOn }))}
        error={errMsg("issuedOn")}
      />
      <TextField
        label={t("expenses.editor.taxableSupplyDate")}
        placeholder="YYYY-MM-DD"
        value={form.taxableSupplyOn}
        onChangeText={(taxableSupplyOn) => setForm((f) => ({ ...f, taxableSupplyOn }))}
        error={errMsg("taxableSupplyOn")}
      />
      <TextField
        label={t("expenses.editor.dueDate")}
        placeholder="YYYY-MM-DD"
        value={form.dueOn}
        onChangeText={(dueOn) => setForm((f) => ({ ...f, dueOn }))}
        error={errMsg("dueOn")}
      />
    </Section>
  );
}

function ExpenseAmountFields({ form, setForm, errMsg }: FormSectionProps) {
  const { t, local } = useI18n();
  return (
    <Section title={t("common.field.amount")}>
      <CurrencySelect
        label={t("common.field.currency")}
        value={form.currency}
        onChange={(currency) => setForm((f) => ({ ...f, currency }))}
      />
      <TextField
        label={t("expenses.editor.gross")}
        keyboardType="decimal-pad"
        value={form.total}
        onChangeText={(total) => setForm((f) => ({ ...f, total }))}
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
        onChange={(deductibilityMode) => setForm((f) => ({ ...f, deductibilityMode }))}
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
          onChangeText={(deductiblePercent) => setForm((f) => ({ ...f, deductiblePercent }))}
          error={errMsg("deductiblePercent")}
        />
      )}
    </Section>
  );
}

function ExpenseVatFields({ form, setForm, errMsg }: FormSectionProps) {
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
            setForm((f) => ({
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
            }))
          }
        />
      }
    >
      {Arr.map(form.vatRows, (row, idx) => (
        <ExpenseVatRow key={row.id} row={row} idx={idx} setForm={setForm} errMsg={errMsg} />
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
  setForm: FormSectionProps["setForm"],
  idx: number,
  patch: Partial<VatRowDraft>,
) {
  setForm((form) => ({
    ...form,
    vatRows: Arr.map(form.vatRows, (row, index) => (index === idx ? { ...row, ...patch } : row)),
  }));
}

function ExpenseVatRow({
  row,
  idx,
  setForm,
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
        onChange={(treatment) => updateVatRow(setForm, idx, { treatment })}
      />
      <View className="flex-row gap-2">
        <View className="flex-1">
          <TextField
            label={t("expenses.editor.base")}
            keyboardType="decimal-pad"
            value={row.base}
            onChangeText={(base) => updateVatRow(setForm, idx, { base })}
            error={errMsg(`vat.${idx}.base`)}
          />
        </View>
        <View className="flex-1">
          <TextField
            label={t("expenses.editor.vat")}
            keyboardType="decimal-pad"
            value={row.vat}
            onChangeText={(vat) => updateVatRow(setForm, idx, { vat })}
            error={errMsg(`vat.${idx}.vat`)}
          />
        </View>
      </View>
      <Button
        kind="text"
        label={t("common.action.remove")}
        onPress={() =>
          setForm((f) => ({ ...f, vatRows: Arr.filter(f.vatRows, (_, i) => i !== idx) }))
        }
      />
    </Card>
  );
}

function ExpenseCategoryFields({ form, setForm }: Pick<FormSectionProps, "form" | "setForm">) {
  const { t } = useI18n();
  return (
    <Section title={t("common.field.category")}>
      <TextField
        label={t("common.field.category")}
        value={form.category}
        onChangeText={(category) => setForm((f) => ({ ...f, category }))}
      />
      <TextField
        label={t("common.field.tags")}
        supporting={t("expenses.editor.tagsHint")}
        value={form.tags}
        onChangeText={(tags) => setForm((f) => ({ ...f, tags }))}
      />
      <TextField
        label={t("common.field.note")}
        multiline
        value={form.note}
        onChangeText={(note) => setForm((f) => ({ ...f, note }))}
      />
    </Section>
  );
}
