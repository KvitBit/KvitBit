import type { TaxRegime } from "@kvitbit/domain/contract";
import { enumText, type Locale } from "@kvitbit/ui-port/i18n";
import * as Str from "effect/String";
import { Building2, Search } from "lucide-react-native";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { localeChoices } from "../../i18n/locale-choices";
import {
  Banner,
  Button,
  Card,
  CurrencySelect,
  Screen,
  Section,
  SegmentedChoice,
  Text,
  TextField,
} from "../../ui";
import type { OnboardingFormFields, OnboardingStep } from "./onboarding-persistence";
import { type AresStatus, useOnboarding } from "./use-onboarding";

const TOTAL_STEPS = 3;

function defaultSeriesPreview(regime: TaxRegime): string {
  return regime === "vat_payer"
    ? "YYYY-NNNN, ZF-YYYY-NNNN, DD-YYYY-NNNN, OD-YYYY-NNNN"
    : "YYYY-NNNN, ZF-YYYY-NNNN, OD-YYYY-NNNN";
}

export function OnboardingScreen(props: { readonly initialStep?: number }) {
  const { t } = useI18n();
  const wizard = useOnboarding(props.initialStep);
  const { step, fields, busy, hydrating, progress, errorBanner, updateField } = wizard;
  const canGoBack = step > 1 && progress === null;

  const steps = {
    1: <EntityStep fields={fields} busy={busy} updateField={updateField} entity={wizard.entity} />,
    2: <TaxStep fields={fields} updateField={updateField} />,
    3: (
      <BankStep
        fields={fields}
        updateField={updateField}
        busy={busy}
        showUnsavedNotice={progress === null}
      />
    ),
  };

  return (
    <Screen
      maxWidth="narrow"
      title={t("onboarding.wizard.title")}
      footer={
        <WizardFooter
          step={step}
          busy={busy}
          hydrating={hydrating}
          canGoBack={canGoBack}
          onBack={wizard.handleBack}
          onNext={wizard.handleNext}
          onCreate={wizard.handleCreate}
        />
      }
    >
      <Text variant="labelMedium" color="onSurfaceVariant">
        {t("onboarding.wizard.stepOf", { step, steps: TOTAL_STEPS })}
      </Text>
      {errorBanner !== null && <Banner tone="error" text={errorBanner} />}
      {steps[step]}
      <View className="flex-row items-center gap-1 opacity-60">
        <Building2 size={14} />
        <Text variant="meta" color="onSurfaceVariant">
          {Str.trim(fields.name) || t("onboarding.wizard.entity.workspaceName")}
        </Text>
      </View>
    </Screen>
  );
}

function WizardFooter({
  step,
  busy,
  hydrating,
  canGoBack,
  onBack,
  onNext,
  onCreate,
}: {
  readonly step: OnboardingStep;
  readonly busy: boolean;
  readonly hydrating: boolean;
  readonly canGoBack: boolean;
  readonly onBack: () => void;
  readonly onNext: () => void;
  readonly onCreate: () => void;
}) {
  const { t } = useI18n();
  return (
    <>
      {canGoBack && (
        <Button
          kind="outlined"
          label={t("common.action.back")}
          onPress={onBack}
          disabled={busy}
          testID="onboarding-back"
        />
      )}
      {step < TOTAL_STEPS ? (
        <Button
          label={t("common.action.next")}
          onPress={onNext}
          disabled={busy}
          testID="onboarding-next"
        />
      ) : (
        <Button
          label={busy === true ? t("onboarding.wizard.creating") : t("onboarding.wizard.submit")}
          onPress={onCreate}
          busy={busy}
          disabled={hydrating}
          testID="onboarding-submit"
        />
      )}
    </>
  );
}

interface StepFields {
  readonly fields: OnboardingFormFields;
  readonly updateField: ReturnType<typeof useOnboarding>["updateField"];
}

function EntityStep({
  fields,
  updateField,
  busy,
  entity,
}: StepFields & {
  readonly busy: boolean;
  readonly entity: ReturnType<typeof useOnboarding>["entity"];
}) {
  const { t } = useI18n();
  const { ico, name, dic, street, city, postalCode, registerEntry, slug } = fields;
  const { aresStatus, nameError, onLookup, onNameChange, updateAddressField } = entity;
  return (
    <Section title={t("onboarding.wizard.step.entity")}>
      <Card>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {t("onboarding.wizard.entity.intro")}
        </Text>
        <View className="flex-row items-end gap-2">
          <View className="flex-1">
            <TextField
              label={t("common.field.ico")}
              value={ico}
              onChangeText={(value) => updateField("ico", value)}
              keyboardType="number-pad"
              disabled={busy === true || aresStatus._tag === "loading"}
              testID="onboarding-ico"
            />
          </View>
          <Button
            kind="tonal"
            icon={Search}
            label={
              aresStatus._tag === "loading"
                ? t("onboarding.wizard.entity.lookingUp")
                : t("onboarding.wizard.entity.lookup")
            }
            onPress={onLookup}
            busy={aresStatus._tag === "loading"}
            disabled={Str.trim(ico).length === 0 || busy}
            testID="onboarding-ares-lookup"
          />
        </View>

        <AresBanner status={aresStatus} />

        <TextField
          label={t("onboarding.wizard.entity.legalName")}
          value={name}
          onChangeText={onNameChange}
          error={nameError}
          disabled={busy}
          testID="onboarding-name"
        />
        <TextField
          label={t("common.field.dic")}
          value={dic}
          onChangeText={(value) => updateField("dic", value)}
          autoCapitalize="characters"
          disabled={busy}
          testID="onboarding-dic"
        />
        <TextField
          label={t("common.field.street")}
          value={street}
          onChangeText={(value) => updateAddressField("street", value)}
          disabled={busy}
          testID="onboarding-street"
        />
        <View className="flex-row gap-2">
          <View className="flex-1">
            <TextField
              label={t("common.field.city")}
              value={city}
              onChangeText={(value) => updateAddressField("city", value)}
              disabled={busy}
              testID="onboarding-city"
            />
          </View>
          <View className="w-30">
            <TextField
              label={t("common.field.postalCode")}
              value={postalCode}
              onChangeText={(value) => updateAddressField("postalCode", value)}
              disabled={busy}
              testID="onboarding-postal"
            />
          </View>
        </View>
        <TextField
          label={t("onboarding.wizard.entity.registerEntry")}
          value={registerEntry}
          onChangeText={(value) => updateField("registerEntry", value)}
          supporting={t("onboarding.wizard.entity.registerEntryHint")}
          disabled={busy}
        />
        <TextField
          label={t("onboarding.wizard.entity.slug")}
          value={slug}
          onChangeText={(value) => updateField("slug", value)}
          autoCapitalize="none"
          supporting={t("common.state.optional")}
          disabled={busy}
        />
      </Card>
    </Section>
  );
}

function AresBanner({ status }: { readonly status: AresStatus }) {
  const { t, local } = useI18n();
  switch (status._tag) {
    case "found":
      return status.terminatedOn === null ? (
        <Banner tone="info" text={t("onboarding.wizard.entity.found")} />
      ) : (
        <Banner
          tone="warning"
          text={local({
            cs: `ARES: firma má datum zániku (${status.terminatedOn}). Zkontrolujte údaje.`,
            en: `ARES reports this company terminated on ${status.terminatedOn}. Verify details.`,
            pl: `Według ARES firma zakończyła działalność ${status.terminatedOn}. Sprawdź dane.`,
            sk: `Podľa ARES firma zanikla ${status.terminatedOn}. Skontrolujte údaje.`,
            uk: `Згідно з ARES, компанія припинила діяльність ${status.terminatedOn}. Перевірте дані.`,
            vi: `Theo ARES, công ty này đã chấm dứt hoạt động vào ngày ${status.terminatedOn}. Hãy kiểm tra lại thông tin.`,
          })}
        />
      );
    case "not_found":
      return <Banner tone="warning" text={t("onboarding.wizard.entity.notFound")} />;
    case "unavailable":
      return <Banner tone="warning" text={t("onboarding.wizard.entity.aresDown")} />;
    case "error":
      return <Banner tone="error" text={status.message} />;
    default:
      return null;
  }
}

function TaxStep({ fields, updateField }: StepFields) {
  const { t, text } = useI18n();
  const { taxRegime, currency, docLocale } = fields;
  return (
    <Section title={t("onboarding.wizard.step.tax")}>
      <Card>
        <Text variant="bodyMedium" color="onSurfaceVariant">
          {t("onboarding.wizard.tax.intro")}
        </Text>
        <SegmentedChoice<TaxRegime>
          label={t("onboarding.wizard.step.tax")}
          value={taxRegime}
          onChange={(value) => updateField("taxRegime", value)}
          choices={[
            {
              value: "non_vat_payer",
              label: text(enumText({ name: "taxRegime", value: "non_vat_payer" })),
            },
            {
              value: "vat_payer",
              label: text(enumText({ name: "taxRegime", value: "vat_payer" })),
            },
            {
              value: "identified_person",
              label: text(enumText({ name: "taxRegime", value: "identified_person" })),
            },
          ]}
        />
        <CurrencySelect
          label={t("common.field.currency")}
          value={currency}
          onChange={(value) => updateField("currency", value)}
        />
        <SegmentedChoice<Locale>
          label={t("common.field.language")}
          value={docLocale}
          onChange={(value) => updateField("docLocale", value)}
          choices={localeChoices(t)}
        />
      </Card>
    </Section>
  );
}

function BankStep({
  fields,
  updateField,
  busy,
  showUnsavedNotice,
}: StepFields & {
  readonly busy: boolean;
  readonly showUnsavedNotice: boolean;
}) {
  const { t } = useI18n();
  const { iban, bic, taxRegime } = fields;
  return (
    <>
      <Section title={t("onboarding.wizard.step.bank")}>
        <Card>
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {t("onboarding.wizard.bank.intro")}
          </Text>
          <TextField
            label="IBAN"
            value={iban}
            onChangeText={(value) => updateField("iban", value)}
            autoCapitalize="characters"
            supporting={t("onboarding.wizard.bank.optional")}
            disabled={busy}
            testID="onboarding-iban"
          />
          <TextField
            label="BIC / SWIFT"
            value={bic}
            onChangeText={(value) => updateField("bic", value)}
            autoCapitalize="characters"
            supporting={t("common.state.optional")}
            disabled={busy}
          />
          {Str.trim(iban).length === 0 && (
            <Banner tone="warning" text={t("onboarding.wizard.bank.noQrWarning")} />
          )}
        </Card>
      </Section>

      <Section title={t("onboarding.wizard.step.numbering")}>
        <Card>
          <Text variant="bodyMedium" color="onSurfaceVariant">
            {t("onboarding.wizard.numbering.intro")}
          </Text>
          <Text variant="bodyMedium">
            {t("onboarding.wizard.numbering.preview", {
              numbers: defaultSeriesPreview(taxRegime),
            })}
          </Text>
          {showUnsavedNotice && (
            <Text variant="meta" color="onSurfaceVariant">
              {t("onboarding.wizard.nothingSaved")}
            </Text>
          )}
        </Card>
      </Section>
    </>
  );
}
