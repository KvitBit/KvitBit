import {
  BankAccountInput,
  type CurrencyCode,
  IssuingEntityPatch,
  NewWorkspace,
  type ProvisionWorkspaceInput,
  type TaxRegime,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import type { Locale } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import type { OnboardingFormFields } from "./onboarding-persistence";

const withoutWhitespace = Str.replace(/\s+/g, "");

interface ProvisionPayload {
  workspace: NewWorkspace;
  issuingEntity?: IssuingEntityPatch;
  bankAccount?: BankAccountInput;
}

export function onboardingInput(fields: OnboardingFormFields): ProvisionWorkspaceInput {
  const name = Str.trim(fields.name);
  const ico = withoutWhitespace(fields.ico);
  const payload: ProvisionPayload = {
    workspace: workspaceInput(fields, name, ico),
  };
  const issuingEntity = issuingEntityInput(fields, name, ico);
  if (issuingEntity !== null) payload.issuingEntity = issuingEntity;
  const bankAccount = bankAccountInput(fields);
  if (bankAccount !== null) payload.bankAccount = bankAccount;
  return payload;
}

function workspaceInput(fields: OnboardingFormFields, name: string, ico: string) {
  const slug = Str.trim(fields.slug);
  // The server reports invalid user-entered slug and company ID as validation errors.
  const workspace: {
    name: string;
    slug?: WorkspaceSlug;
    ico?: string;
    taxRegime: TaxRegime;
    defaults: { currency: CurrencyCode; language: Locale };
  } = {
    name,
    taxRegime: fields.taxRegime,
    defaults: { currency: fields.currency, language: fields.docLocale },
  };
  if (slug !== "") workspace.slug = WorkspaceSlug.make(slug, { disableChecks: true });
  if (ico !== "") workspace.ico = ico;
  return NewWorkspace.make(workspace, { disableChecks: true });
}

function issuingEntityInput(fields: OnboardingFormFields, name: string, ico: string) {
  const dic = Str.trim(fields.dic);
  const street = Str.trim(fields.street);
  const city = Str.trim(fields.city);
  const postalCode = Str.trim(fields.postalCode);
  const registerEntry = Str.trim(fields.registerEntry);
  if (!Arr.some([dic, street, city, postalCode, registerEntry], Str.isNonEmpty)) return null;

  const address = issuerAddress(fields.country, street, city, postalCode);
  interface IssuerInput {
    name: string;
    ico?: string;
    dic?: string;
    address?: NonNullable<typeof address>;
    registerEntry?: string;
  }
  const issuer: IssuerInput = { name };
  if (ico !== "") issuer.ico = ico;
  if (dic !== "") issuer.dic = dic;
  if (address !== null) issuer.address = address;
  if (registerEntry !== "") issuer.registerEntry = registerEntry;
  return IssuingEntityPatch.make(issuer);
}

function issuerAddress(rawCountry: string, street: string, city: string, postalCode: string) {
  if (street === "" && city === "") return null;
  return { street, city, postalCode, country: Str.trim(rawCountry) || "CZ" };
}

function bankAccountInput(fields: OnboardingFormFields) {
  const iban = withoutWhitespace(fields.iban);
  if (iban === "") return null;
  const bic = Str.trim(fields.bic);
  interface BankInput {
    iban: string;
    bic?: string;
    currency: CurrencyCode;
    isDefault: boolean;
  }
  const bank: BankInput = {
    iban,
    currency: fields.currency,
    isDefault: true,
  };
  if (bic !== "") bank.bic = bic;
  return BankAccountInput.make(bank);
}
