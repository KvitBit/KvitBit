import { AccountPreferences, BrandingView } from "@kvitbit/api-contract";
import {
  BankAccountView,
  NumberingSeriesView,
  TaxFilingDefaults,
  TaxProfileView,
  TemplateView,
  type WorkspaceId,
  WorkspaceView,
} from "@kvitbit/domain/contract";
import * as Schema from "effect/Schema";
import type { ReadPolicy } from "./store";

export const LOOKUP_SCHEMAS = {
  workspace: WorkspaceView,
  series: Schema.Array(NumberingSeriesView),
  bankAccounts: Schema.Array(BankAccountView),
  taxDefaults: TaxFilingDefaults,
  taxProfile: TaxProfileView,
  templates: Schema.Array(TemplateView),
  branding: BrandingView,
  preferences: AccountPreferences,
};

export type LookupKind = keyof typeof LOOKUP_SCHEMAS;
export type LookupValue<K extends LookupKind> = (typeof LOOKUP_SCHEMAS)[K]["Type"];
export type LookupRequest<K extends LookupKind = LookupKind> = {
  readonly kind: K;
  readonly policy?: ReadPolicy;
} & (K extends "preferences"
  ? { readonly kind: "preferences"; readonly workspaceId?: never }
  : { readonly kind: K; readonly workspaceId: WorkspaceId });
