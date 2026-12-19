/** Workspaces module (core-ports section 4.1). Interface only. */

import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";
import type { Caller, Channel, MemberCaller } from "../caller";
import { EmailTexts } from "../emailTexts";
import type { Conflict, Forbidden, Invalid, NotFound, Unavailable } from "../errors";
import type { InvitationId, InvitationToken, NumberingSeriesId } from "../ids";
import {
  BankAccountId,
  InvitationId as InvitationIdSchema,
  NumberingSeriesId as NumberingSeriesIdSchema,
  UserId,
  WorkspaceId,
} from "../ids";
import type { OnClaimError, RequestOptions } from "../ports";
import type { FileDownload } from "../shared";
import { Hex, ThemeSource } from "../theme";
import type { ClientRef, DocumentKind } from "../vocabulary";
import {
  type BrandingImage,
  CurrencyCode,
  DocumentKind as DocumentKindSchema,
  ImageRef,
  IsoDate,
  Locale,
  PaymentMethod,
  PdfTemplate,
  Role,
  TaxRegime,
  WorkspaceSlug,
} from "../vocabulary";

export const WorkspaceSummary = Schema.Struct({
  id: WorkspaceId,
  slug: WorkspaceSlug,
  name: Schema.String,
  role: Role, // the caller's role
  memberCount: Schema.Int, // lets the edge guard account deletion (flow 1.9)
  taxRegime: TaxRegime,
  closed: Schema.Boolean,
});
export type WorkspaceSummary = typeof WorkspaceSummary.Type;

export const WorkspaceBranding = Schema.Struct({
  pdfTemplate: PdfTemplate, // default "classic"
  accentColor: Hex,
  footerText: Schema.NullOr(Schema.String), // at most 500 chars
  theme: Schema.NullOr(ThemeSource),
  logo: Schema.NullOr(ImageRef),
  stamp: Schema.NullOr(ImageRef),
});
export type WorkspaceBranding = typeof WorkspaceBranding.Type;

export const BrandingPatch = Schema.Struct({
  pdfTemplate: Schema.optional(PdfTemplate),
  accentColor: Schema.optional(Hex),
  footerText: Schema.String.pipe(Schema.NullOr, Schema.optional),
  theme: ThemeSource.pipe(Schema.NullOr, Schema.optional),
});
export type BrandingPatch = typeof BrandingPatch.Type;

export const WorkspaceAddress = Schema.Struct({
  street: Schema.String,
  city: Schema.String,
  postalCode: Schema.String,
  country: Schema.String,
});
export type WorkspaceAddress = typeof WorkspaceAddress.Type;

/** The legal identity printed on every document (W1: exactly one per Workspace). */
export const IssuingEntity = Schema.Struct({
  name: Schema.String,
  ico: Schema.NullOr(Schema.String),
  dic: Schema.NullOr(Schema.String),
  address: WorkspaceAddress,
  legalForm: Schema.NullOr(Schema.String),
  /** §435 commercial register line. */
  registerEntry: Schema.NullOr(Schema.String),
  email: Schema.NullOr(Schema.String),
  phone: Schema.NullOr(Schema.String),
  web: Schema.NullOr(Schema.String),
});
export type IssuingEntity = typeof IssuingEntity.Type;

/** One Tax Regime period (W2): applies to tax points on or after `effectiveFrom`. */
export const TaxRegimePeriod = Schema.Struct({ regime: TaxRegime, effectiveFrom: IsoDate });
export type TaxRegimePeriod = typeof TaxRegimePeriod.Type;

export const PaymentRounding = Schema.Literals(["none", "whole_unit"]);
export type PaymentRounding = typeof PaymentRounding.Type;

/** Workspace billing defaults (the Workspace level of the override chain, core-ports 4.2). */
export const WorkspaceDefaults = Schema.Struct({
  currency: CurrencyCode,
  language: Locale,
  dueDays: Schema.Int,
  paymentMethod: PaymentMethod,
  defaultNote: Schema.NullOr(Schema.String),
  paymentRounding: PaymentRounding,
  paymentTaxDocumentAutoSend: Schema.Boolean,
});
export type WorkspaceDefaults = typeof WorkspaceDefaults.Type;

/** The Workspace reminder schedule (rule D16, `WorkspaceReminderPolicy`). */
export const ReminderSchedule = Schema.Struct({
  enabled: Schema.Boolean,
  proformas: Schema.Boolean,
  offsetsDays: Schema.Array(Schema.Int),
});
export type ReminderSchedule = typeof ReminderSchedule.Type;

export const SeriesByKind = Schema.Record(
  DocumentKindSchema,
  Schema.optionalKey(NumberingSeriesIdSchema),
);
export type SeriesByKind = typeof SeriesByKind.Type;

/** IBAN, BIC, currency, default per currency (ui-port notes). */
export const BankAccountInput = Schema.Struct({
  name: Schema.String.pipe(Schema.NullOr, Schema.optional),
  iban: Schema.String,
  bic: Schema.String.pipe(Schema.NullOr, Schema.optional),
  currency: CurrencyCode,
  /** Makes it the default account for its currency; the first account of a currency is. */
  isDefault: Schema.optional(Schema.Boolean),
});
export type BankAccountInput = typeof BankAccountInput.Type;

export const BankAccountView = Schema.Struct({
  id: BankAccountId,
  name: Schema.NullOr(Schema.String),
  iban: Schema.String,
  bic: Schema.NullOr(Schema.String),
  currency: CurrencyCode,
  isDefault: Schema.Boolean,
  revision: Schema.Int,
});
export type BankAccountView = typeof BankAccountView.Type;

export const WorkspaceView = Schema.Struct({
  id: WorkspaceId,
  slug: WorkspaceSlug,
  name: Schema.String,
  closed: Schema.Boolean,
  revision: Schema.Int,
  issuingEntity: IssuingEntity,
  /** The regime in force today (Prague). */
  taxRegime: TaxRegime,
  taxRegimeHistory: Schema.Array(TaxRegimePeriod),
  defaults: Schema.Struct({
    ...WorkspaceDefaults.fields,
    /** The default Numbering Series of each kind (W3). */
    preferredSeriesByKind: SeriesByKind,
  }),
  reminderPolicy: ReminderSchedule,
  emailTexts: EmailTexts.pipe(Schema.NullOr, Schema.optional),
  bankAccounts: Schema.Array(BankAccountView),
  branding: WorkspaceBranding,
});
export type WorkspaceView = typeof WorkspaceView.Type;

/** Onboarding input. */
export const NewWorkspace = Schema.Struct({
  /** Required unless `ico` prefills it from the registry. */
  name: Schema.optional(Schema.String),
  slug: Schema.optional(WorkspaceSlug), // default: derived from the name, made unique
  ico: Schema.optional(Schema.String),
  taxRegime: Schema.optional(TaxRegime),
  defaults: Schema.optional(
    Schema.Struct({
      currency: Schema.optional(CurrencyCode),
      language: Schema.optional(Locale),
    }),
  ),
});
export type NewWorkspace = typeof NewWorkspace.Type;

/** Address replaces as a whole. */
export const IssuingEntityPatch = Schema.Struct({
  name: Schema.optional(Schema.String),
  ico: Schema.String.pipe(Schema.NullOr, Schema.optional),
  dic: Schema.String.pipe(Schema.NullOr, Schema.optional),
  address: Schema.optional(WorkspaceAddress),
  legalForm: Schema.String.pipe(Schema.NullOr, Schema.optional),
  registerEntry: Schema.String.pipe(Schema.NullOr, Schema.optional),
  email: Schema.String.pipe(Schema.NullOr, Schema.optional),
  phone: Schema.String.pipe(Schema.NullOr, Schema.optional),
  web: Schema.String.pipe(Schema.NullOr, Schema.optional),
  /** A Tax Regime change; documents with an earlier tax point keep the old regime (W2). */
  taxRegime: Schema.optional(TaxRegimePeriod),
});
export type IssuingEntityPatch = typeof IssuingEntityPatch.Type;

export const WorkspaceSettingsPatch = Schema.Struct({
  emailTexts: Schema.optional(EmailTexts),
  name: Schema.optional(Schema.String),
  slug: Schema.optional(WorkspaceSlug),
  branding: Schema.optional(BrandingPatch),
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
export type WorkspaceSettingsPatch = typeof WorkspaceSettingsPatch.Type;

export const ProvisionSeriesInput = Schema.Struct({
  kind: DocumentKindSchema,
  name: Schema.NonEmptyString,
  pattern: Schema.NonEmptyString,
  nextNumber: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(1)))),
  isDefault: Schema.optionalKey(Schema.Boolean),
});
export type ProvisionSeriesInput = typeof ProvisionSeriesInput.Type;

export const ProvisionWorkspaceInput = Schema.Struct({
  workspace: NewWorkspace,
  issuingEntity: Schema.optionalKey(IssuingEntityPatch),
  bankAccount: Schema.optionalKey(BankAccountInput),
  series: ProvisionSeriesInput.pipe(Schema.Array, Schema.optionalKey),
});
export type ProvisionWorkspaceInput = typeof ProvisionWorkspaceInput.Type;

export const InvitationRole = Schema.Literals(["admin", "member", "accountant"]);
export const InvitationStatus = Schema.Literals(["pending", "expired", "revoked", "accepted"]);

export const MemberView = Schema.Struct({
  userId: UserId,
  name: Schema.String,
  email: Schema.String,
  role: Role,
  joinedAt: Schema.String,
});
export type MemberView = typeof MemberView.Type;

export const InvitationView = Schema.Struct({
  id: InvitationIdSchema,
  email: Schema.String,
  role: InvitationRole,
  status: InvitationStatus,
  invitedBy: Schema.Struct({ userId: UserId, name: Schema.String }),
  createdAt: Schema.String,
  expiresAt: Schema.String,
});
export type InvitationView = typeof InvitationView.Type;

export const InvitationPeek = Schema.Struct({
  workspaceName: Schema.String,
  inviterName: Schema.String,
  role: InvitationRole,
  email: Schema.String, // shown and locked on the sign-up form (flow 2.5)
  status: InvitationStatus,
  expiresAt: Schema.String,
});
export type InvitationPeek = typeof InvitationPeek.Type;

export const RegistryResult = Schema.Struct({
  ico: Schema.String,
  name: Schema.String,
  address: Schema.Struct({
    street: Schema.String,
    city: Schema.String,
    postalCode: Schema.String,
    country: Schema.String,
  }),
  dic: Schema.NullOr(Schema.String), // presence does not prove VAT-payer status
  legalForm: Schema.String,
  registerEntry: Schema.NullOr(Schema.String), // §435 commercial register line
  terminatedOn: Schema.NullOr(IsoDate), // the editor warns about a dissolved company
});
export type RegistryResult = typeof RegistryResult.Type;

export const NumberingSeriesView = Schema.Struct({
  id: NumberingSeriesIdSchema,
  kind: DocumentKindSchema,
  name: Schema.String,
  pattern: Schema.String,
  isDefault: Schema.Boolean,
  periodKey: Schema.String, // Numbering.periodKey for today (Prague): "2026", "2026-11" or "all"
  nextCounter: Schema.Int, // counter the next issue in periodKey will try
  nextNumber: Schema.String, // Numbering.format of nextCounter, for the issue dialog
});
export type NumberingSeriesView = typeof NumberingSeriesView.Type;

export interface AccessEvent {
  readonly action: "apiKey.create" | "apiKey.revoke" | "grant.create" | "grant.revoke";
  readonly subject: {
    readonly entity: "ApiKey" | "McpGrant";
    readonly id: string;
    readonly name: string;
  };
  readonly onBehalfOf?: UserId; // the grant's Member, when an owner or admin revokes someone else's grant
}

export class Workspaces extends Context.Service<
  Workspaces,
  {
    // Account caller
    /** Onboarding. Prefills the Issuing Entity from CompanyRegistry when ico is given. Caller becomes owner. */
    readonly create: <E extends OnClaimError = never>(
      caller: Caller,
      input: NewWorkspace,
      opts?: RequestOptions<E>,
    ) => Effect.Effect<MemberCaller, Invalid | Conflict | Unavailable | Forbidden | E>;
    /** Atomic onboarding: creates the Workspace and applies optional initial entity, bank account, and series in one transaction. */
    readonly provision: <E extends OnClaimError = never>(
      caller: Caller,
      input: ProvisionWorkspaceInput,
      opts?: RequestOptions<E>,
    ) => Effect.Effect<WorkspaceView, Invalid | Conflict | Unavailable | Forbidden | E>;
    readonly listMine: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<WorkspaceSummary>, Unavailable | Forbidden>;
    /** The only way to obtain a MemberCaller. NotFound when the user is not a Member. */
    readonly enter: (
      caller: Caller,
      workspace: WorkspaceId,
      opts: {
        readonly scopes: MemberCaller["scopes"];
        readonly channel: Channel;
        readonly client?: ClientRef; // verified API Key or MCP grant; copied into MemberCaller.client and audit
      },
    ) => Effect.Effect<MemberCaller, NotFound | Unavailable | Forbidden>;
    readonly acceptInvitation: (
      caller: Caller,
      token: InvitationToken,
    ) => Effect.Effect<MemberCaller, NotFound | Conflict | Unavailable | Forbidden>;

    // Account caller (registry.lookup) or Member caller (contact.read)
    /** Read-only CompanyRegistry lookup: checksum first, 24 h cache, nothing saved. NotFound when ARES has no record. */
    readonly lookupCompany: (
      caller: Caller,
      ico: string,
    ) => Effect.Effect<RegistryResult, Invalid | NotFound | Unavailable | Forbidden>;

    // InvitationHolder caller
    /** What the invitation page shows before sign-up. Unknown tokens are NotFound; others show their status. */
    readonly peekInvitation: (
      caller: Caller,
    ) => Effect.Effect<InvitationPeek, NotFound | Unavailable>;

    // Member caller
    readonly current: (caller: Caller) => Effect.Effect<WorkspaceView, Unavailable | Forbidden>;
    readonly updateIssuingEntity: (
      caller: Caller,
      patch: IssuingEntityPatch,
      expectedRevision: number,
    ) => Effect.Effect<WorkspaceView, Invalid | Conflict | Unavailable | Forbidden>;
    /** Defaults, slug, reminder policy and branding (fields of WorkspaceSettingsPatch). */
    readonly updateSettings: (
      caller: Caller,
      patch: WorkspaceSettingsPatch,
      expectedRevision: number,
    ) => Effect.Effect<WorkspaceView, Invalid | Conflict | Unavailable | Forbidden>;
    readonly saveBankAccount: (
      caller: Caller,
      input: BankAccountInput & {
        readonly id?: BankAccountId;
        readonly expectedRevision?: number;
      },
      opts?: RequestOptions,
    ) => Effect.Effect<BankAccountView, Invalid | NotFound | Conflict | Unavailable | Forbidden>;
    /**
     * Archives the account. Issued documents keep their snapshot. When drafts, Templates or a
     * currency default use it, `replacement` (same currency) takes its place in the same
     * transaction; without one the call fails Conflict{illegal_transition, bank_account.in_use}.
     */
    readonly removeBankAccount: (
      caller: Caller,
      id: BankAccountId,
      replacement?: BankAccountId,
      expectedRevision?: number,
    ) => Effect.Effect<void, Invalid | NotFound | Conflict | Unavailable | Forbidden>;
    readonly configureSeries: (
      caller: Caller,
      input: {
        readonly id?: NumberingSeriesId;
        readonly kind: DocumentKind;
        readonly name: string;
        readonly pattern: string; // tokens: YYYY YY MM N…; e.g. "YYYY-NNNN", "FV-YY-NNN"
        readonly nextNumber?: number; // only raises the counter for the current period
        readonly isDefault?: boolean;
      },
      opts?: RequestOptions,
    ) => Effect.Effect<
      NumberingSeriesView,
      Invalid | NotFound | Conflict | Unavailable | Forbidden
    >;
    readonly listSeries: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<NumberingSeriesView>, Unavailable | Forbidden>;

    readonly setBrandingImage: <E = never>(
      caller: Caller,
      image: BrandingImage,
      file: {
        readonly contentType: string; // image/png or image/jpeg, at most 2 MB
        readonly bytes: Stream.Stream<Uint8Array, E>;
      },
    ) => Effect.Effect<ImageRef, Invalid | Unavailable | Forbidden | E>;
    readonly brandingImage: (
      caller: Caller,
      image: BrandingImage,
    ) => Effect.Effect<FileDownload, NotFound | Unavailable | Forbidden>;
    readonly removeBrandingImage: (
      caller: Caller,
      image: BrandingImage,
    ) => Effect.Effect<void, Unavailable | Forbidden>;
    /**
     * Renders a fixed sample document of `kind` with the current branding merged with
     * `branding`, through PdfRenderer. Persists nothing, allocates no number, writes no audit entry.
     */
    readonly previewBranding: (
      caller: Caller,
      input: {
        readonly branding: BrandingPatch;
        readonly kind: DocumentKind;
        readonly language: Locale;
      },
    ) => Effect.Effect<FileDownload, Invalid | Unavailable | Forbidden>;

    readonly members: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<MemberView>, Unavailable | Forbidden>;
    /** Pending and recently expired invitations (invitation.read). */
    readonly invitations: (
      caller: Caller,
    ) => Effect.Effect<ReadonlyArray<InvitationView>, Unavailable | Forbidden>;
    readonly invite: <E extends OnClaimError = never>(
      caller: Caller,
      email: string,
      role: Exclude<Role, "owner">,
      opts?: RequestOptions<E>,
    ) => Effect.Effect<InvitationView, Invalid | Conflict | Unavailable | Forbidden | E>;
    /** Sends the email again and extends expiry by 7 days. Pending invitations only. */
    readonly resendInvitation: (
      caller: Caller,
      id: InvitationId,
    ) => Effect.Effect<void, NotFound | Conflict | Unavailable | Forbidden>;
    readonly revokeInvitation: (
      caller: Caller,
      id: InvitationId,
    ) => Effect.Effect<void, NotFound | Unavailable | Forbidden>;
    /** `null` removes the Member. */
    readonly setRole: (
      caller: Caller,
      member: UserId,
      role: Exclude<Role, "owner"> | null,
    ) => Effect.Effect<void, NotFound | Conflict | Unavailable | Forbidden>;
    /** The caller leaves the Workspace. The owner must transfer ownership first (rule R3). */
    readonly leave: (caller: Caller) => Effect.Effect<void, Conflict | Unavailable | Forbidden>;
    readonly transferOwnership: <E extends OnClaimError = never>(
      caller: Caller,
      to: UserId,
      opts?: RequestOptions<E>,
    ) => Effect.Effect<void, NotFound | Conflict | Unavailable | Forbidden | E>;
    /** Makes the Workspace read-only. Purging is an operator task because of statutory retention. */
    readonly close: (
      caller: Caller,
      confirmName: string,
    ) => Effect.Effect<void, Invalid | Unavailable | Forbidden>;

    /**
     * Audit hook for credentials apps/server owns. The edge calls it after it creates or revokes
     * an API Key or MCP grant; core checks the matching apiKey.* or grant.* action and writes the entry.
     */
    readonly recordAccessEvent: (
      caller: Caller,
      event: AccessEvent,
    ) => Effect.Effect<void, Unavailable | Forbidden>;
  }
>()("@kvitbit/domain/modules/workspaces") {}
