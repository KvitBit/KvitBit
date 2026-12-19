/**
 * Workspaces module data model (core-ports 4.1): stored rows, the concrete shapes of the inputs
 * the domain leaves open (`NewWorkspace`, `IssuingEntityPatch`, `WorkspaceSettingsPatch`,
 * `BankAccountInput`), and the views built from them.
 */
import {
  WorkspaceAddress as Address,
  BankAccountId,
  BankAccountInput,
  BankAccountView as BankAccountViewFields,
  CurrencyCode,
  EmailTexts,
  Hex,
  ImageRef,
  InvitationId,
  IssuingEntity,
  IssuingEntityPatch as IssuingEntityPatchFields,
  Locale,
  PaymentMethod,
  PaymentRounding,
  PdfTemplate,
  type WorkspaceBranding as PublicBranding,
  ReminderSchedule,
  Role,
  SeriesByKind,
  TaxRegime,
  TaxRegimePeriod,
  ThemeSource,
  UserId,
  WorkspaceDefaults,
  WorkspaceId,
  WorkspaceSlug,
  WorkspaceView as WorkspaceViewFields,
} from "@kvitbit/domain/contract";
import { BlobKey } from "@kvitbit/domain/ports";
import * as Schema from "effect/Schema";

/** Stored branding image reference: keeps `blobKey` alongside the public `ImageRef` fields. */
export const StoredImageRef = Schema.Struct({
  ...ImageRef.fields,
  blobKey: Schema.optional(BlobKey),
});
export type StoredImageRef = typeof StoredImageRef.Type;

export const toPublicImageRef = (ref: StoredImageRef): ImageRef => ({
  sha256: ref.sha256,
  contentType: ref.contentType,
  bytes: ref.bytes,
  updatedAt: ref.updatedAt,
});

export const toPublicBranding = (branding: Branding): PublicBranding => ({
  ...branding,
  logo: branding.logo === null ? null : toPublicImageRef(branding.logo),
  stamp: branding.stamp === null ? null : toPublicImageRef(branding.stamp),
});

export const Branding = Schema.Struct({
  pdfTemplate: PdfTemplate,
  accentColor: Hex,
  footerText: Schema.NullOr(Schema.String),
  theme: Schema.NullOr(ThemeSource),
  logo: Schema.NullOr(StoredImageRef),
  stamp: Schema.NullOr(StoredImageRef),
});
export type Branding = typeof Branding.Type;

export {
  Address,
  BankAccountViewFields,
  IssuingEntity,
  IssuingEntityPatchFields,
  PaymentRounding,
  ReminderSchedule,
  SeriesByKind,
  TaxRegimePeriod,
  WorkspaceDefaults,
  WorkspaceViewFields,
};

export const DEFAULT_BRANDING: Branding = {
  pdfTemplate: "classic",
  accentColor: "#1F5FAF",
  footerText: null,
  theme: null,
  logo: null,
  stamp: null,
};

export const DEFAULT_REMINDERS: ReminderSchedule = {
  enabled: true,
  proformas: false,
  offsetsDays: [3, 10, 30],
};

// Rows --------------------------------------------------------------------------------------

export const WorkspaceRow = Schema.Struct({
  id: WorkspaceId,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  slug: WorkspaceSlug,
  name: Schema.String,
  closed: Schema.Boolean,
  closedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  issuingEntity: IssuingEntity,
  /** Sorted by `effectiveFrom`, never empty. */
  taxRegimes: Schema.Array(TaxRegimePeriod),
  defaults: WorkspaceDefaults,
  /** Default bank account per currency code. */
  bankAccountByCurrency: Schema.Record(Schema.String, BankAccountId),
  reminders: ReminderSchedule,
  emailTexts: EmailTexts.pipe(Schema.NullOr, Schema.optional),
  branding: Branding,
});
export type WorkspaceRow = typeof WorkspaceRow.Type;

/** A former slug that keeps redirecting for 90 days (W6). */
export const SlugAliasRow = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  slug: Schema.String,
  expiresAt: Schema.String,
});
export type SlugAliasRow = typeof SlugAliasRow.Type;

export const MembershipRow = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  userId: UserId,
  role: Role,
  joinedAt: Schema.String,
  /**
   * When the member was removed or left (soft delete), else null. A removed row is invisible to
   * reads; it lets a repeated removal succeed (C6) and is reactivated when the user rejoins.
   */
  removedAt: Schema.NullOr(Schema.String),
});
export type MembershipRow = typeof MembershipRow.Type;

export const InvitationRole = Schema.Literals(["admin", "member", "accountant"]);
export type InvitationRole = typeof InvitationRole.Type;

export const InvitationRow = Schema.Struct({
  id: InvitationId,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  email: Schema.String,
  emailLower: Schema.String,
  role: InvitationRole,
  /** The workflow's expire step stores `expired`; reads also derive it from `expiresAt`. */
  status: Schema.Literals(["pending", "expired", "revoked", "accepted"]),
  /** SHA-256 hex of the current token; the token itself is never stored. */
  tokenHash: Schema.String,
  /** 0 on invite, + 1 per resend; each epoch has its own token and email. */
  sendEpoch: Schema.Int,
  /** When the current epoch's email was requested (resend cooldown, C6). */
  lastSentAt: Schema.String,
  /** When delivery of the current epoch started successfully (J1); null on each new epoch. */
  workflowStartedAt: Schema.NullOr(Schema.String),
  invitedBy: UserId,
  createdAt: Schema.String,
  expiresAt: Schema.String,
  acceptedBy: Schema.NullOr(UserId),
});
export type InvitationRow = typeof InvitationRow.Type;

export const BankAccountRow = Schema.Struct({
  id: BankAccountId,
  workspaceId: WorkspaceId,
  revision: Schema.Int,
  name: Schema.NullOr(Schema.String),
  iban: Schema.String,
  bic: Schema.NullOr(Schema.String),
  currency: CurrencyCode,
  archivedAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type BankAccountRow = typeof BankAccountRow.Type;

// Inputs ------------------------------------------------------------------------------------

/** Permissive `NewWorkspace` decode schema so core can report `workspace.slug_invalid`. */
export const NewWorkspaceFields = Schema.Struct({
  /** Required unless `ico` prefills it from the registry. */
  name: Schema.optional(Schema.String),
  slug: Schema.optional(Schema.String),
  ico: Schema.optional(Schema.String),
  taxRegime: Schema.optional(TaxRegime),
  defaults: Schema.optional(
    Schema.Struct({
      currency: Schema.optional(CurrencyCode),
      language: Schema.optional(Locale),
    }),
  ),
});
export type NewWorkspaceFields = typeof NewWorkspaceFields.Type;

/** Permissive `WorkspaceSettingsPatch` decode schema so core can report slug/theme/accent issue codes. */
export const SettingsPatchFields = Schema.Struct({
  emailTexts: Schema.optional(EmailTexts),
  name: Schema.optional(Schema.String),
  slug: Schema.optional(Schema.String),
  branding: Schema.optional(
    Schema.Struct({
      pdfTemplate: Schema.optional(PdfTemplate),
      accentColor: Schema.optional(Hex),
      footerText: Schema.String.pipe(Schema.NullOr, Schema.optional),
      theme: ThemeSource.pipe(Schema.NullOr, Schema.optional),
    }),
  ),
  defaults: Schema.optional(
    Schema.Struct({
      currency: Schema.optional(CurrencyCode),
      language: Schema.optional(Locale),
      dueDays: Schema.optional(Schema.Int),
      paymentMethod: Schema.optional(PaymentMethod),
      defaultNote: Schema.String.pipe(Schema.NullOr, Schema.optional),
      paymentRounding: Schema.optional(PaymentRounding),
      paymentTaxDocumentAutoSend: Schema.optional(Schema.Boolean),
      /** Makes each named series the default of its kind (W3). */
      preferredSeriesByKind: Schema.optional(SeriesByKind),
    }),
  ),
  reminderPolicy: Schema.optional(
    Schema.Struct({
      enabled: Schema.optional(Schema.Boolean),
      proformas: Schema.optional(Schema.Boolean),
      offsetsDays: Schema.Int.pipe(Schema.Array, Schema.optional),
    }),
  ),
});
export type SettingsPatchFields = typeof SettingsPatchFields.Type;

/** Full `saveBankAccount` input: `BankAccountInput` plus optional `id` and `expectedRevision`. */
export const BankAccountFields = Schema.Struct({
  id: Schema.optional(BankAccountId),
  expectedRevision: Schema.optional(Schema.Int),
  ...BankAccountInput.fields,
});
export type BankAccountFields = typeof BankAccountFields.Type;
