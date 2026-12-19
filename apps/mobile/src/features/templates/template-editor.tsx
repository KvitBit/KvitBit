import type { PaymentMethod, VatTreatment } from "@kvitbit/domain/contract";
import type { AutosaveInput } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import Play from "lucide-react-native/icons/play";
import Plus from "lucide-react-native/icons/plus";
import Send from "lucide-react-native/icons/send";
import Trash2 from "lucide-react-native/icons/trash";
import type { ReactNode } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Button,
  Card,
  type Choice,
  CurrencySelect,
  LocaleSelect,
  Section,
  SegmentedChoice,
  TextField,
} from "../../ui";
import { EXPENSE_VAT_TREATMENTS, PAYMENT_METHODS } from "../expenses/model";
import type { TemplateFormState } from "./model";

export type TemplateFormUpdater = (form: TemplateFormState) => TemplateFormState;

interface TemplateFields {
  readonly form: TemplateFormState;
  readonly onFieldChange: (updater: TemplateFormUpdater, input?: AutosaveInput) => void;
  readonly onBlur: () => void;
  readonly errMsg: (key: string) => string | null;
}

interface TemplateContactChoices {
  readonly contactChoices: ReadonlyArray<Choice<string>>;
}
type TemplateLineDraft = TemplateFormState["lines"][number];
type UseTemplate = (as: "draft" | "issued") => void;

function TemplateUseActions({
  actionBusy,
  onUse,
}: {
  readonly actionBusy: boolean;
  readonly onUse: UseTemplate;
}) {
  const { local } = useI18n();
  return (
    <Card>
      <View className="flex-row flex-wrap gap-2">
        <Button
          kind="tonal"
          icon={Send}
          label={local({
            cs: "Vystavit nyní",
            en: "Issue now",
            pl: "Wystaw teraz",
            sk: "Vystaviť teraz",
            uk: "Виставити зараз",
            vi: "Phát hành ngay",
          })}
          busy={actionBusy}
          onPress={() => {
            onUse("issued");
          }}
          testID="template-issue-now"
        />
        <Button
          kind="outlined"
          icon={Play}
          label={local({
            cs: "Vytvořit koncept",
            en: "Create draft",
            pl: "Utwórz wersję roboczą",
            sk: "Vytvoriť koncept",
            uk: "Створити чернетку",
            vi: "Tạo bản nháp",
          })}
          disabled={actionBusy}
          onPress={() => {
            onUse("draft");
          }}
          testID="template-create-draft"
        />
      </View>
    </Card>
  );
}

function TemplateContactField({
  form,
  onFieldChange,
  onBlur,
  contactChoices,
  errMsg,
}: TemplateFields & TemplateContactChoices) {
  const { t } = useI18n();
  if (contactChoices.length > 0) {
    return (
      <SegmentedChoice<string>
        label={t("enum.entity.Contact")}
        value={form.contact || null}
        choices={contactChoices}
        onChange={(contact) => onFieldChange((f) => ({ ...f, contact }), "discrete")}
      />
    );
  }
  return (
    <TextField
      label={t("enum.entity.Contact")}
      placeholder="Contact ID"
      value={form.contact}
      onChangeText={(contact) => onFieldChange((f) => ({ ...f, contact }), "text")}
      onBlur={onBlur}
      error={errMsg("contact")}
    />
  );
}

function TemplateDetailsFields(props: TemplateFields & TemplateContactChoices) {
  const { form, onFieldChange, onBlur, errMsg, contactChoices } = props;
  const { t } = useI18n();
  return (
    <Section title={t("templates.editor.title")}>
      <TextField
        label={t("templates.editor.name")}
        value={form.name}
        onChangeText={(name) => onFieldChange((f) => ({ ...f, name }), "text")}
        onBlur={onBlur}
        error={errMsg("name")}
        testID="template-name"
      />
      <SegmentedChoice<"invoice" | "proforma">
        label={t("common.field.type")}
        value={form.kind}
        choices={[
          { value: "invoice", label: t("enum.issueAs.invoice") },
          { value: "proforma", label: t("enum.issueAs.proforma") },
        ]}
        onChange={(kind) => onFieldChange((f) => ({ ...f, kind }), "discrete")}
      />
      <TemplateContactField
        form={form}
        onFieldChange={onFieldChange}
        onBlur={onBlur}
        contactChoices={contactChoices}
        errMsg={errMsg}
      />
      <CurrencySelect
        label={t("common.field.currency")}
        value={form.currency}
        onChange={(currency) => onFieldChange((f) => ({ ...f, currency }), "discrete")}
      />
      <LocaleSelect
        label={t("common.field.language")}
        value={form.language}
        testID="template-language"
        onChange={(language) => onFieldChange((f) => ({ ...f, language }), "discrete")}
      />
      <TextField
        label={t("templates.editor.dueInDays")}
        keyboardType="number-pad"
        value={form.dueInDays}
        onChangeText={(dueInDays) => onFieldChange((f) => ({ ...f, dueInDays }), "text")}
        onBlur={onBlur}
        error={errMsg("dueInDays")}
      />
      <SegmentedChoice<PaymentMethod>
        label={t("contacts.editor.defaults.paymentMethod")}
        value={form.paymentMethod}
        choices={Arr.map(PAYMENT_METHODS, (m) => ({
          value: m,
          label: t(`enum.paymentMethod.${m}`),
        }))}
        onChange={(paymentMethod) => onFieldChange((f) => ({ ...f, paymentMethod }), "discrete")}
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

function TemplateLineFields({
  line,
  idx,
  removable,
  onFieldChange,
  onBlur,
  errMsg,
}: Pick<TemplateFields, "onFieldChange" | "onBlur" | "errMsg"> & {
  readonly line: TemplateLineDraft;
  readonly idx: number;
  readonly removable: boolean;
}) {
  const { t } = useI18n();
  const updateLine = (change: Partial<TemplateLineDraft>, input: AutosaveInput) =>
    onFieldChange(
      (form) => ({
        ...form,
        lines: Arr.map(form.lines, (current, index) =>
          index === idx ? { ...current, ...change } : current,
        ),
      }),
      input,
    );

  return (
    <Card>
      <TextField
        label={t("common.field.description")}
        value={line.description}
        onChangeText={(description) => updateLine({ description }, "text")}
        onBlur={onBlur}
        error={errMsg(`lines.${idx}.description`)}
      />
      <View className="flex-row items-end gap-2">
        <View className="flex-1">
          <TextField
            label={t("common.field.quantity")}
            keyboardType="decimal-pad"
            value={line.quantity}
            onChangeText={(quantity) => updateLine({ quantity }, "text")}
            onBlur={onBlur}
            error={errMsg(`lines.${idx}.quantity`)}
          />
        </View>
        <View className="flex-1">
          <TextField
            label={t("common.field.unit")}
            value={line.unit}
            onChangeText={(unit) => updateLine({ unit }, "text")}
            onBlur={onBlur}
          />
        </View>
        <View className="flex-1">
          <TextField
            label={t("common.field.unitPrice")}
            keyboardType="decimal-pad"
            value={line.unitPrice}
            onChangeText={(unitPrice) => updateLine({ unitPrice }, "text")}
            onBlur={onBlur}
            error={errMsg(`lines.${idx}.unitPrice`)}
          />
        </View>
      </View>
      <SegmentedChoice<VatTreatment>
        value={line.vat}
        choices={Arr.map(EXPENSE_VAT_TREATMENTS, (tr) => ({
          value: tr,
          label: t(`enum.vatTreatment.${tr}`),
        }))}
        onChange={(vat) => updateLine({ vat }, "discrete")}
      />
      {removable && (
        <Button
          kind="text"
          icon={Trash2}
          label={t("common.action.remove")}
          onPress={() =>
            onFieldChange(
              (f) => ({ ...f, lines: Arr.filter(f.lines, (_, i) => i !== idx) }),
              "discrete",
            )
          }
        />
      )}
    </Card>
  );
}

function TemplateLinesFields({ form, onFieldChange, onBlur, errMsg }: TemplateFields) {
  const { t, local } = useI18n();
  return (
    <Section
      title={local({
        cs: "Položky",
        en: "Lines",
        pl: "Pozycje",
        sk: "Položky",
        uk: "Позиції",
        vi: "Các mục",
      })}
      action={
        <Button
          kind="text"
          icon={Plus}
          label={t("common.action.add")}
          onPress={() =>
            onFieldChange(
              (f) => ({
                ...f,
                lines: [
                  ...f.lines,
                  {
                    id: `line-${DateTime.toEpochMillis(DateTime.nowUnsafe())}-${f.lines.length}`,
                    description: "",
                    quantity: "1",
                    unit: "ks",
                    unitPrice: "",
                    vat: "standard",
                  },
                ],
              }),
              "discrete",
            )
          }
        />
      }
    >
      {Arr.map(form.lines, (line, idx) => (
        <TemplateLineFields
          key={line.id}
          line={line}
          idx={idx}
          removable={form.lines.length > 1}
          onFieldChange={onFieldChange}
          onBlur={onBlur}
          errMsg={errMsg}
        />
      ))}
    </Section>
  );
}

export function TemplateEditor({
  canUse,
  actionBusy,
  onUse,
  autosaveStatus,
  ...fields
}: TemplateFields &
  TemplateContactChoices & {
    readonly canUse: boolean;
    readonly actionBusy: boolean;
    readonly onUse: UseTemplate;
    readonly autosaveStatus?: ReactNode | undefined;
  }) {
  return (
    <>
      {autosaveStatus}
      {canUse && <TemplateUseActions actionBusy={actionBusy} onUse={onUse} />}
      <TemplateDetailsFields {...fields} />
      <TemplateLinesFields
        form={fields.form}
        onFieldChange={fields.onFieldChange}
        onBlur={fields.onBlur}
        errMsg={fields.errMsg}
      />
    </>
  );
}
