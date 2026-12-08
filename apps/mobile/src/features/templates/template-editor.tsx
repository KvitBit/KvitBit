import type { Locale, PaymentMethod, VatTreatment } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as DateTime from "effect/DateTime";
import { Play, Plus, Send, Trash2 } from "lucide-react-native";
import type { Dispatch, SetStateAction } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { localeChoices } from "../../i18n/locale-choices";
import {
  Button,
  Card,
  type Choice,
  CurrencySelect,
  Section,
  SegmentedChoice,
  TextField,
} from "../../ui";
import { EXPENSE_VAT_TREATMENTS, PAYMENT_METHODS } from "../expenses/model";
import type { TemplateFormState } from "./model";

interface TemplateFields {
  readonly form: TemplateFormState;
  readonly setForm: Dispatch<SetStateAction<TemplateFormState>>;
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
  setForm,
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
        onChange={(contact) => setForm((f) => ({ ...f, contact }))}
      />
    );
  }
  return (
    <TextField
      label={t("enum.entity.Contact")}
      placeholder="Contact ID"
      value={form.contact}
      onChangeText={(contact) => setForm((f) => ({ ...f, contact }))}
      error={errMsg("contact")}
    />
  );
}

function TemplateDetailsFields(props: TemplateFields & TemplateContactChoices) {
  const { form, setForm, errMsg, contactChoices } = props;
  const { t } = useI18n();
  return (
    <Section title={t("templates.editor.title")}>
      <TextField
        label={t("templates.editor.name")}
        value={form.name}
        onChangeText={(name) => setForm((f) => ({ ...f, name }))}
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
        onChange={(kind) => setForm((f) => ({ ...f, kind }))}
      />
      <TemplateContactField
        form={form}
        setForm={setForm}
        contactChoices={contactChoices}
        errMsg={errMsg}
      />
      <CurrencySelect
        label={t("common.field.currency")}
        value={form.currency}
        onChange={(currency) => setForm((f) => ({ ...f, currency }))}
      />
      <SegmentedChoice<Locale>
        label={t("common.field.language")}
        value={form.language}
        choices={localeChoices(t)}
        onChange={(language) => setForm((f) => ({ ...f, language }))}
      />
      <TextField
        label={t("templates.editor.dueInDays")}
        keyboardType="number-pad"
        value={form.dueInDays}
        onChangeText={(dueInDays) => setForm((f) => ({ ...f, dueInDays }))}
        error={errMsg("dueInDays")}
      />
      <SegmentedChoice<PaymentMethod>
        label={t("contacts.editor.defaults.paymentMethod")}
        value={form.paymentMethod}
        choices={Arr.map(PAYMENT_METHODS, (m) => ({
          value: m,
          label: t(`enum.paymentMethod.${m}`),
        }))}
        onChange={(paymentMethod) => setForm((f) => ({ ...f, paymentMethod }))}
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

function TemplateLineFields({
  line,
  idx,
  removable,
  setForm,
  errMsg,
}: Pick<TemplateFields, "setForm" | "errMsg"> & {
  readonly line: TemplateLineDraft;
  readonly idx: number;
  readonly removable: boolean;
}) {
  const { t } = useI18n();
  const updateLine = (change: Partial<TemplateLineDraft>) =>
    setForm((form) => ({
      ...form,
      lines: Arr.map(form.lines, (current, index) =>
        index === idx ? { ...current, ...change } : current,
      ),
    }));

  return (
    <Card>
      <TextField
        label={t("common.field.description")}
        value={line.description}
        onChangeText={(description) => updateLine({ description })}
        error={errMsg(`lines.${idx}.description`)}
      />
      <View className="flex-row items-end gap-2">
        <View className="flex-1">
          <TextField
            label={t("common.field.quantity")}
            keyboardType="decimal-pad"
            value={line.quantity}
            onChangeText={(quantity) => updateLine({ quantity })}
            error={errMsg(`lines.${idx}.quantity`)}
          />
        </View>
        <View className="flex-1">
          <TextField
            label={t("common.field.unit")}
            value={line.unit}
            onChangeText={(unit) => updateLine({ unit })}
          />
        </View>
        <View className="flex-1">
          <TextField
            label={t("common.field.unitPrice")}
            keyboardType="decimal-pad"
            value={line.unitPrice}
            onChangeText={(unitPrice) => updateLine({ unitPrice })}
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
        onChange={(vat) => updateLine({ vat })}
      />
      {removable && (
        <Button
          kind="text"
          icon={Trash2}
          label={t("common.action.remove")}
          onPress={() =>
            setForm((f) => ({ ...f, lines: Arr.filter(f.lines, (_, i) => i !== idx) }))
          }
        />
      )}
    </Card>
  );
}

function TemplateLinesFields({ form, setForm, errMsg }: TemplateFields) {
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
            setForm((f) => ({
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
            }))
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
          setForm={setForm}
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
  ...fields
}: TemplateFields &
  TemplateContactChoices & {
    readonly canUse: boolean;
    readonly actionBusy: boolean;
    readonly onUse: UseTemplate;
  }) {
  return (
    <>
      {canUse && <TemplateUseActions actionBusy={actionBusy} onUse={onUse} />}
      <TemplateDetailsFields {...fields} />
      <TemplateLinesFields form={fields.form} setForm={fields.setForm} errMsg={fields.errMsg} />
    </>
  );
}
