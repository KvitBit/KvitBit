import {
  type ContactRole,
  type CurrencyCode,
  ISO_CURRENCY_OPTIONS,
  type PaymentMethod,
} from "@kvitbit/domain/contract";
import { type FieldIssue, issuesAt, partitionIssues, type UiError } from "@kvitbit/ui-port/api";
import { type AddressField, applyAddressInputChange, legalFormHint } from "@kvitbit/ui-port/format";
import { enumKey } from "@kvitbit/ui-port/i18n";
import { type Autosave, type AutosaveInput, OverrideForm } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { Building2, Plus, Search, Trash2 } from "lucide-react-native";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import {
  Banner,
  Button,
  Card,
  type Choice,
  Icon,
  IconButton,
  LocaleSelect,
  SearchableSelect,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
} from "../../ui";
import { AutosaveStatus } from "../shared/autosave-status";
import { ReviewField, ReviewFields } from "../shared/review-fields";
import {
  COMMON_COUNTRIES,
  CONTACT_PAYMENT_METHODS,
  type ContactFormErrorCode,
  type ContactFormState,
  isValidEmail,
} from "./model";

const INHERIT = "__inherit__";

interface ContactEditorViewProps {
  readonly isNew: boolean;
  readonly form: ContactFormState;
  readonly onChangeForm: (
    updater: (prev: ContactFormState) => ContactFormState,
    input?: AutosaveInput,
  ) => void;
  readonly clientErrors: Readonly<Partial<Record<string, ContactFormErrorCode>>>;
  readonly serverIssues: ReadonlyArray<FieldIssue>;
  readonly bannerError: string | null;
  readonly staleRevision: boolean;
  readonly review?: import("react").ReactNode;
  readonly duplicateIco: boolean;
  readonly onReloadLatest: () => void;
  readonly onOpenContactsSearch: () => void;
  readonly onLookupAres: () => void;
  readonly lookingUpAres: boolean;
  readonly aresNotice: {
    readonly tone: "info" | "warning" | "error";
    readonly text: string;
  } | null;
  readonly onSave?: (() => void) | undefined;
  readonly saving: boolean;
  readonly autosave?:
    | {
        readonly state: Autosave<UiError>;
        readonly onRetry: () => void;
        readonly onReload: () => void;
      }
    | undefined;
}

type ContactFieldsProps = Pick<ContactEditorViewProps, "form" | "onChangeForm">;
type ValidatedContactFieldsProps = ContactFieldsProps & {
  readonly fieldError: (path: ReadonlyArray<string>) => string | null;
};

export function ContactEditorView(props: ContactEditorViewProps) {
  const fieldError = useContactFieldError(props);
  const fields = { form: props.form, onChangeForm: props.onChangeForm, fieldError };
  const country = Str.toUpperCase(Str.trim(props.form.country));
  const czech = country === "CZ";

  return (
    <ReviewFields>
      <View className="gap-4">
        {props.review}
        <ContactEditorNotices {...props} />
        <ContactCountry {...fields} country={country} />
        <ContactRegistryFields {...fields} {...props} czech={czech} />
        <ContactIdentityFields {...fields} czech={czech} />
        <ContactAddressFields {...fields} czech={czech} />
        <ReviewField name="billingEmails">
          <ContactBillingEmails {...fields} saving={props.saving} />
        </ReviewField>
        <ContactBillingOverrides {...fields} />
        <ContactEditorActions {...props} />
      </View>
    </ReviewFields>
  );
}

function contactErrorMessage(
  code: ContactFormErrorCode | undefined,
  { t, local }: Pick<ReturnType<typeof useI18n>, "t" | "local">,
): string | null {
  if (code === undefined) return null;
  switch (code) {
    case "name_required":
      return local({
        cs: "Zadejte název kontaktu.",
        en: "Enter a contact name.",
        pl: "Wpisz nazwę kontaktu.",
        sk: "Zadajte názov kontaktu.",
        uk: "Введіть назву контакту.",
        vi: "Nhập tên liên hệ.",
      });
    case "roles_required":
      return local({
        cs: "Vyberte alespoň jednu roli.",
        en: "Select at least one role.",
        pl: "Wybierz co najmniej jedną rolę.",
        sk: "Vyberte aspoň jednu rolu.",
        uk: "Виберіть принаймні одну роль.",
        vi: "Chọn ít nhất một vai trò.",
      });
    case "ico_format":
      return t("issue.form.ico_format");
    case "ico_checksum":
      return t("issue.ico.checksum");
    case "country_invalid":
      return local({
        cs: "Zadejte dvoupísmenný kód země (např. CZ).",
        en: "Enter a 2-letter ISO country code (e.g. CZ).",
        pl: "Wpisz dwuliterowy kod kraju ISO (np. CZ).",
        sk: "Zadajte dvojpísmenový kód štátu ISO (napr. CZ).",
        uk: "Введіть дволітерний код країни ISO (наприклад, CZ).",
        vi: "Nhập mã quốc gia ISO gồm 2 chữ cái (ví dụ: CZ).",
      });
    case "due_days_invalid":
      return local({
        cs: "Splatnost musí být nezáporné celé číslo.",
        en: "Due days must be a non-negative whole number.",
        pl: "Termin płatności musi być nieujemną liczbą całkowitą.",
        sk: "Splatnosť musí byť nezáporné celé číslo.",
        uk: "Термін оплати має бути цілим невід’ємним числом.",
        vi: "Hạn thanh toán phải là số nguyên không âm.",
      });
    case "reminder_offsets_invalid":
      return local({
        cs: "Zadejte dny oddělené čárkou (např. 3, 7, 14).",
        en: "Enter comma-separated whole days (e.g. 3, 7, 14).",
        pl: "Wpisz liczby dni oddzielone przecinkami (np. 3, 7, 14).",
        sk: "Zadajte dni oddelené čiarkou (napr. 3, 7, 14).",
        uk: "Введіть цілі числа днів через кому (наприклад, 3, 7, 14).",
        vi: "Nhập số ngày nguyên, cách nhau bằng dấu phẩy (ví dụ: 3, 7, 14).",
      });
  }
}

function useContactFieldError(
  props: Pick<ContactEditorViewProps, "clientErrors" | "serverIssues">,
) {
  const i18n = useI18n();
  return (path: ReadonlyArray<string>): string | null => {
    const key = Arr.join(path, ".");
    const localMsg = contactErrorMessage(props.clientErrors[key], i18n);
    if (localMsg !== null) return localMsg;
    const server = issuesAt(props.serverIssues, path)[0];
    return server !== undefined ? i18n.text(server.text) : null;
  };
}

function ContactEditorNotices(
  props: Pick<
    ContactEditorViewProps,
    | "isNew"
    | "staleRevision"
    | "onReloadLatest"
    | "duplicateIco"
    | "onOpenContactsSearch"
    | "bannerError"
    | "serverIssues"
  >,
) {
  const { t, local, text } = useI18n();
  const ownedPaths = useMemo(
    () =>
      new Set([
        "name",
        "roles",
        "ico",
        "dic",
        "legalForm",
        "address.street",
        "address.city",
        "address.postalCode",
        "address.country",
        "billingEmails",
        "phone",
        "note",
        "defaults.dueDays",
        "defaults.reminderPolicy",
      ]),
    [],
  );

  const partitioned = useMemo(
    () =>
      partitionIssues(props.serverIssues, (path) =>
        ownedPaths.has(Arr.join(Arr.map(path, String), ".")),
      ),
    [props.serverIssues, ownedPaths],
  );
  return (
    <>
      {!props.isNew && (
        <Banner
          tone="info"
          text={local({
            cs: "Úprava kontaktu nemění již vystavené doklady.",
            en: "Editing a contact does not change already issued documents.",
            pl: "Edycja kontaktu nie zmienia już wystawionych dokumentów.",
            sk: "Úprava kontaktu nemení už vystavené doklady.",
            uk: "Редагування контакту не змінює вже виставлених документів.",
            vi: "Việc chỉnh sửa liên hệ không làm thay đổi các chứng từ đã phát hành.",
          })}
        />
      )}

      {props.staleRevision && (
        <Banner
          tone="warning"
          text={t("error.conflict.revision_changed")}
          action={{ label: t("common.action.reload"), onPress: props.onReloadLatest }}
        />
      )}

      {props.duplicateIco && (
        <Banner
          tone="error"
          text={t("contacts.editor.duplicate")}
          action={{ label: t("contacts.editor.openExisting"), onPress: props.onOpenContactsSearch }}
        />
      )}

      {props.bannerError !== null && !props.staleRevision && !props.duplicateIco && (
        <Banner tone="error" text={props.bannerError} />
      )}

      {partitioned.summary.length > 0 && (
        <Banner
          tone="error"
          text={Arr.join(
            Arr.map(partitioned.summary, (i) => text(i.text)),
            " ",
          )}
        />
      )}
    </>
  );
}

function ContactCountry({
  form,
  onChangeForm,
  country,
  fieldError,
}: ValidatedContactFieldsProps & { readonly country: string }) {
  const { t, local } = useI18n();
  const countryChoices: ReadonlyArray<Choice<string>> = useMemo(
    () => Arr.map(COMMON_COUNTRIES, (code) => ({ value: code, label: code })),
    [],
  );
  return (
    <Card>
      <SegmentedChoice
        label={t("common.field.country")}
        value={country}
        choices={countryChoices}
        onChange={(selectedCountry) =>
          onChangeForm((prev) => ({ ...prev, country: selectedCountry }))
        }
      />
      <TextField
        label={local({
          cs: "Kód země",
          en: "Country code",
          pl: "Kod kraju",
          sk: "Kód štátu",
          uk: "Код країни",
          vi: "Mã quốc gia",
        })}
        value={form.country}
        onChangeText={(customCountry) =>
          onChangeForm((prev) => ({
            ...prev,
            country: Str.slice(0, 2)(Str.toUpperCase(customCountry)),
          }))
        }
        autoCapitalize="characters"
        maxLength={2}
        error={fieldError(["address", "country"])}
      />
    </Card>
  );
}

function ContactRegistryFields(
  props: ValidatedContactFieldsProps &
    Pick<ContactEditorViewProps, "lookingUpAres" | "onLookupAres" | "aresNotice"> & {
      readonly czech: boolean;
    },
) {
  const { t } = useI18n();
  const { form, onChangeForm, fieldError, czech } = props;
  if (!czech && form.ico === "") return null;
  return (
    <Card>
      {czech && (
        <View className="flex-row items-center gap-2">
          <Icon icon={Building2} size={20} color="onSurfaceVariant" />
          <Text variant="titleMedium" className="flex-1">
            {t("contacts.editor.icoFirst")}
          </Text>
        </View>
      )}
      <TextField
        label={t("common.field.ico")}
        value={form.ico}
        onChangeText={(ico) => onChangeForm((prev) => ({ ...prev, ico }))}
        keyboardType="number-pad"
        placeholder="27074358"
        error={fieldError(["ico"])}
        testID="contact-ico-input"
        action={
          czech ? (
            <Button
              kind="tonal"
              icon={Search}
              label={t("contacts.editor.lookup")}
              busy={props.lookingUpAres}
              onPress={props.onLookupAres}
              testID="contact-ares-lookup"
            />
          ) : undefined
        }
      />
      {czech && props.aresNotice !== null && (
        <Banner tone={props.aresNotice.tone} text={props.aresNotice.text} />
      )}
    </Card>
  );
}

function ContactIdentityFields({
  form,
  onChangeForm,
  fieldError,
  czech,
}: ValidatedContactFieldsProps & { readonly czech: boolean }) {
  const { t, local, locale } = useI18n();
  const toggleRole = (role: ContactRole, enabled: boolean) => {
    onChangeForm((prev) => {
      const next = enabled
        ? [...new Set([...prev.roles, role])]
        : Arr.filter(prev.roles, (r) => r !== role);
      return { ...prev, roles: next };
    });
  };
  return (
    <Section title={t("contacts.detail.particulars")}>
      <Card>
        <ReviewField name="identity">
          <TextField
            label={t("contacts.editor.companyName")}
            value={form.name}
            onChangeText={(name) => onChangeForm((prev) => ({ ...prev, name }))}
            error={fieldError(["name"])}
            testID="contact-name-input"
          />
        </ReviewField>
        <TextField
          label={
            czech
              ? t("common.field.dic")
              : local({
                  cs: "DIČ",
                  en: "VAT ID",
                  pl: "Numer VAT",
                  sk: "IČ DPH",
                  uk: "Номер платника ПДВ",
                  vi: "Mã số thuế GTGT",
                })
          }
          value={form.dic}
          onChangeText={(dic) => onChangeForm((prev) => ({ ...prev, dic }))}
          autoCapitalize="characters"
          placeholder={czech ? "CZ27074358" : undefined}
          error={fieldError(["dic"])}
        />
        <TextField
          label={local({
            cs: "Právní forma",
            en: "Legal form",
            pl: "Forma prawna",
            sk: "Právna forma",
            uk: "Організаційно-правова форма",
            vi: "Loại hình pháp lý",
          })}
          value={form.legalForm}
          supporting={legalFormHint(form.legalForm, locale)}
          onChangeText={(legalForm) => onChangeForm((prev) => ({ ...prev, legalForm }))}
          error={fieldError(["legalForm"])}
        />
        <ReviewField name="roles">
          <SwitchRow
            label={t(enumKey({ name: "contactRole", value: "customer" }))}
            value={form.roles.includes("customer")}
            onChange={(v) => toggleRole("customer", v)}
          />
        </ReviewField>
        <SwitchRow
          label={t(enumKey({ name: "contactRole", value: "supplier" }))}
          value={form.roles.includes("supplier")}
          onChange={(v) => toggleRole("supplier", v)}
        />
        {fieldError(["roles"]) !== null && (
          <Text variant="bodySmall" color="error">
            {fieldError(["roles"])}
          </Text>
        )}
        <ReviewField name="phone">
          <TextField
            label={t("common.field.phone")}
            value={form.phone}
            onChangeText={(phone) => onChangeForm((prev) => ({ ...prev, phone }))}
            keyboardType="phone-pad"
          />
        </ReviewField>
        <ReviewField name="note">
          <TextField
            label={t("common.field.note")}
            value={form.note}
            onChangeText={(note) => onChangeForm((prev) => ({ ...prev, note }))}
            multiline
          />
        </ReviewField>
      </Card>
    </Section>
  );
}

function ContactAddressFields({
  form,
  onChangeForm,
  czech,
}: ContactFieldsProps & { readonly czech: boolean }) {
  const { t } = useI18n();
  const updateAddressField = (field: Exclude<AddressField, "country">, value: string) => {
    onChangeForm((prev) => {
      const pasted = applyAddressInputChange(
        {
          street: prev.street,
          city: prev.city,
          postalCode: prev.postalCode,
          country: prev.country,
        },
        field,
        value,
        { defaultCountry: "CZ" },
      );
      return pasted === undefined ? { ...prev, [field]: value } : { ...prev, ...pasted };
    });
  };
  return (
    <Section title={t("common.field.address")}>
      <Card>
        <TextField
          label={t(czech ? "common.field.street" : "common.field.address")}
          value={form.street}
          onChangeText={(street) => updateAddressField("street", street)}
          multiline={!czech}
        />
        <TextField
          label={t("common.field.city")}
          value={form.city}
          onChangeText={(city) => updateAddressField("city", city)}
        />
        <TextField
          label={t("common.field.postalCode")}
          value={form.postalCode}
          onChangeText={(postalCode) => updateAddressField("postalCode", postalCode)}
        />
      </Card>
    </Section>
  );
}

function ContactBillingEmails(props: ContactFieldsProps & Pick<ContactEditorViewProps, "saving">) {
  const { t, local } = useI18n();
  const { form, onChangeForm } = props;
  const [newEmail, setNewEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const addEmail = () => {
    const trimmed = Str.trim(newEmail);
    if (!isValidEmail(trimmed)) {
      setEmailError(
        local({
          cs: "Zadejte platný e-mail.",
          en: "Enter a valid email address.",
          pl: "Wpisz prawidłowy adres e-mail.",
          sk: "Zadajte platnú e-mailovú adresu.",
          uk: "Введіть коректну email-адресу.",
          vi: "Nhập địa chỉ email hợp lệ.",
        }),
      );
      return;
    }
    if (form.billingEmails.includes(trimmed)) {
      setNewEmail("");
      setEmailError(null);
      return;
    }
    onChangeForm((prev) => ({ ...prev, billingEmails: [...prev.billingEmails, trimmed] }));
    setNewEmail("");
    setEmailError(null);
  };

  const removeEmail = (email: string) => {
    onChangeForm((prev) => ({
      ...prev,
      billingEmails: Arr.filter(prev.billingEmails, (e) => e !== email),
    }));
  };
  return (
    <Section title={t("contacts.editor.invoicingEmails")}>
      <Card>
        {Arr.map(form.billingEmails, (email) => (
          <View key={email} className="flex-row items-center gap-2">
            <Text variant="bodyMedium" className="flex-1">
              {email}
            </Text>
            <IconButton
              icon={Trash2}
              label={t("common.action.remove")}
              onPress={() => removeEmail(email)}
            />
          </View>
        ))}
        <TextField
          label={t("common.field.email")}
          value={newEmail}
          disabled={props.saving}
          onChangeText={(v) => {
            setNewEmail(v);
            setEmailError(null);
          }}
          keyboardType="email-address"
          autoCapitalize="none"
          placeholder="billing@example.com"
          error={emailError}
          action={
            <Button
              kind="outlined"
              icon={Plus}
              label={t("contacts.editor.addEmail")}
              onPress={addEmail}
            />
          }
        />
      </Card>
    </Section>
  );
}

function ContactBillingOverrides({ form, onChangeForm, fieldError }: ValidatedContactFieldsProps) {
  const { t } = useI18n();
  const currencyChoices: ReadonlyArray<Choice<CurrencyCode | typeof INHERIT>> = useMemo(
    () => [
      { value: INHERIT, label: t("contacts.override.workspaceDefault") },
      ...ISO_CURRENCY_OPTIONS,
    ],
    [t],
  );

  const paymentMethodChoices: ReadonlyArray<Choice<PaymentMethod | typeof INHERIT>> = useMemo(
    () => [
      { value: INHERIT, label: t("contacts.override.workspaceDefault") },
      ...Arr.map(CONTACT_PAYMENT_METHODS, (method) => ({
        value: method,
        label: t(enumKey({ name: "paymentMethod", value: method })),
      })),
    ],
    [t],
  );

  return (
    <Section title={t("contacts.editor.defaults.title")}>
      <Card>
        <Text variant="bodySmall" color="onSurfaceVariant">
          {t("contacts.editor.defaults.intro")}
        </Text>

        <ReviewField name="billing">
          <SearchableSelect
            label={t("contacts.editor.defaults.currency")}
            value={form.overrides.current.currency ?? INHERIT}
            options={currencyChoices}
            onChange={(val) =>
              onChangeForm((prev) => ({
                ...prev,
                overrides:
                  val === INHERIT
                    ? OverrideForm.clear(prev.overrides, "currency")
                    : OverrideForm.set(prev.overrides, "currency", val),
              }))
            }
          />
        </ReviewField>

        <ReviewField name="language">
          <LocaleSelect
            label={t("contacts.editor.defaults.language")}
            value={form.overrides.current.language ?? null}
            testID="contact-language"
            onChange={(language) =>
              onChangeForm((prev) => ({
                ...prev,
                overrides: OverrideForm.set(prev.overrides, "language", language),
              }))
            }
            clear={{
              label: t("contacts.override.workspaceDefault"),
              onSelect: () =>
                onChangeForm((prev) => ({
                  ...prev,
                  overrides: OverrideForm.clear(prev.overrides, "language"),
                })),
            }}
          />
        </ReviewField>

        <TextField
          label={t("contacts.editor.defaults.dueDays")}
          value={form.dueDaysText}
          onChangeText={(dueDaysText) => onChangeForm((prev) => ({ ...prev, dueDaysText }))}
          keyboardType="number-pad"
          placeholder={t("contacts.override.workspaceDefault")}
          error={fieldError(["defaults", "dueDays"])}
        />

        <SegmentedChoice
          label={t("contacts.editor.defaults.paymentMethod")}
          value={form.overrides.current.paymentMethod ?? INHERIT}
          choices={paymentMethodChoices}
          onChange={(val) =>
            onChangeForm((prev) => ({
              ...prev,
              overrides:
                val === INHERIT
                  ? OverrideForm.clear(prev.overrides, "paymentMethod")
                  : OverrideForm.set(prev.overrides, "paymentMethod", val),
            }))
          }
        />

        <ReviewField name="defaultNote">
          <TextField
            label={t("contacts.editor.defaults.note")}
            value={form.overrides.current.defaultNote ?? ""}
            onChangeText={(val) =>
              onChangeForm((prev) => ({
                ...prev,
                overrides:
                  Str.trim(val) === ""
                    ? OverrideForm.clear(prev.overrides, "defaultNote")
                    : OverrideForm.set(prev.overrides, "defaultNote", val),
              }))
            }
            placeholder={t("contacts.override.workspaceDefault")}
            multiline
          />
        </ReviewField>
        <ReviewField name="reminderPolicy">
          <ContactReminderOverride {...{ form, onChangeForm, fieldError }} />
        </ReviewField>
      </Card>
    </Section>
  );
}

function ContactReminderOverride({ form, onChangeForm, fieldError }: ValidatedContactFieldsProps) {
  const { t } = useI18n();
  const reminderChoices: ReadonlyArray<Choice<"inherit" | "disabled" | "custom">> = useMemo(
    () => [
      { value: "inherit", label: t(enumKey({ name: "reminderMode", value: "inherit" })) },
      { value: "disabled", label: t(enumKey({ name: "reminderMode", value: "disabled" })) },
      { value: "custom", label: t(enumKey({ name: "reminderMode", value: "custom" })) },
    ],
    [t],
  );
  const currentReminderMode = form.overrides.current.reminderPolicy?.mode ?? "inherit";
  return (
    <>
      <SegmentedChoice
        label={t("contacts.editor.defaults.reminders")}
        value={currentReminderMode}
        choices={reminderChoices}
        onChange={(mode) =>
          onChangeForm((prev) => ({
            ...prev,
            overrides:
              mode === "inherit"
                ? OverrideForm.setReminderPolicy(prev.overrides, { mode: "inherit" })
                : mode === "disabled"
                  ? OverrideForm.setReminderPolicy(prev.overrides, { mode: "disabled" })
                  : OverrideForm.setReminderPolicy(prev.overrides, {
                      mode: "custom",
                      offsetsDays: [3, 7, 14],
                    }),
            reminderOffsetsText:
              mode === "custom" && Str.trim(prev.reminderOffsetsText) === ""
                ? "3, 7, 14"
                : prev.reminderOffsetsText,
          }))
        }
      />

      {currentReminderMode === "custom" && (
        <TextField
          label={t("contacts.editor.defaults.reminderOffsets")}
          value={form.reminderOffsetsText}
          onChangeText={(reminderOffsetsText) =>
            onChangeForm((prev) => ({ ...prev, reminderOffsetsText }))
          }
          placeholder="3, 7, 14"
          error={fieldError(["defaults", "reminderPolicy"])}
        />
      )}
    </>
  );
}

function ContactEditorActions(
  props: Pick<ContactEditorViewProps, "isNew" | "saving" | "onSave" | "autosave">,
) {
  const { t } = useI18n();
  if (!props.isNew) {
    if (props.autosave === undefined) return null;
    return (
      <View className="mt-1">
        <AutosaveStatus
          state={props.autosave.state}
          onRetry={props.autosave.onRetry}
          onReload={props.autosave.onReload}
        />
      </View>
    );
  }
  return (
    <View className="mt-1 flex-row flex-wrap gap-2">
      <Button
        label={t("common.action.create")}
        busy={props.saving}
        onPress={() => props.onSave?.()}
        testID="contact-save-button"
      />
    </View>
  );
}
