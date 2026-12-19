/**
 * Workspaces module (core-ports 4.1). The parent integration wires `WorkspacesLive` into the
 * package entry point; until then everything is exported from here.
 *
 * `WorkspacesLive` requires CoreStore | IdGenerator | WorkspacesRepo | WorkspaceSeries |
 * UserDirectory | RegistryLookup | BlobStorage | InvitationDelivery | InvitationTokens |
 * BrandingPreview | BankAccountReferences. `RegistryLookup` is shared with `Contacts.fromIco` (W9), so it is
 * required, never provided here.
 */
import * as Layer from "effect/Layer";
import { AlertsTestLayer } from "../notifications/emit";
import { IssuerSnapshotsLive } from "./issuer";
import { WorkspacesLive } from "./live";
import {
  BankAccountReferencesFake,
  BrandingPreviewFake,
  CaptureInvitationDelivery,
  type DirectoryUser,
  InvitationTokensFake,
  UserDirectoryFake,
  WorkspaceSeriesMemory,
} from "./ports";
import { RegistryLookup } from "./registry";
import { WorkspacesRepoMemory } from "./repo";
import { WorkspaceSnapshotsLive } from "./snapshots";

export type {
  IssuerBankAccount,
  IssuerForDocument,
} from "./issuer";
export {
  czechAccountNumber,
  IssuerSnapshots,
  IssuerSnapshotsLive,
} from "./issuer";
export type { WorkspacesImpl, WorkspacesRequirements } from "./live";
export { MemberCallerSchema, makeWorkspaces, WorkspacesLive } from "./live";
export {
  Address,
  BankAccountFields,
  BankAccountRow,
  BankAccountViewFields,
  Branding,
  DEFAULT_BRANDING,
  DEFAULT_REMINDERS,
  InvitationRole,
  InvitationRow,
  IssuingEntity,
  IssuingEntityPatchFields,
  MembershipRow,
  NewWorkspaceFields,
  PaymentRounding,
  ReminderSchedule,
  SeriesByKind,
  SettingsPatchFields,
  SlugAliasRow,
  StoredImageRef,
  TaxRegimePeriod,
  toPublicBranding,
  WorkspaceDefaults,
  WorkspaceRow,
  WorkspaceViewFields,
} from "./model";
export type {
  BrandingPreviewInput,
  DirectoryUser,
  InvitationSend,
  SeriesInput,
} from "./ports";
export {
  BankAccountReferences,
  BankAccountReferencesFake,
  BankMailFeedRevoker,
  BrandingPreview,
  BrandingPreviewFake,
  CaptureInvitationDelivery,
  DEFAULT_SERIES_PATTERNS,
  InvitationDelivery,
  InvitationTokens,
  InvitationTokensFake,
  UserDirectory,
  UserDirectoryFake,
  WorkspaceSeries,
  WorkspaceSeriesMemory,
} from "./ports";
export {
  icoChecksumInvalid,
  isValidIco,
  REGISTRY_CACHE_TTL,
  RegistryLookup,
  validateIco,
} from "./registry";
export {
  BankAccounts,
  INVITATION_PENDING_EMAIL_UNIQUE,
  INVITATION_TOKEN_UNIQUE,
  Invitations,
  MEMBERSHIP_USER_UNIQUE,
  Memberships,
  SLUG_ALIAS_UNIQUE,
  SlugAliases,
  WORKSPACE_SLUG_UNIQUE,
  Workspaces,
  WorkspacesRepo,
  WorkspacesRepoMemory,
} from "./repo";
export { isValidIban, pragueDate, regimeOn, slugify } from "./rules";
export type { WorkspaceSnapshot } from "./snapshots";
export {
  WorkspaceSnapshots,
  WorkspaceSnapshotsLive,
} from "./snapshots";

/**
 * `WorkspacesLive` + `WorkspaceSnapshotsLive` + `IssuerSnapshotsLive` on in-memory repositories and fakes. Requires the
 * ports of `InMemoryPortsLive` (CoreStore | MemoryTables | IdGenerator | CompanyRegistry |
 * BlobStorage); provides the fakes' controls too.
 */
export const WorkspacesTestLayer = (users: ReadonlyArray<DirectoryUser> = []) => {
  const deps = Layer.mergeAll(
    WorkspacesRepoMemory,
    WorkspaceSeriesMemory,
    UserDirectoryFake.layer(users),
    RegistryLookup.layer,
    CaptureInvitationDelivery.layer,
    InvitationTokensFake,
    BrandingPreviewFake,
    BankAccountReferencesFake.layer,
    AlertsTestLayer,
  );
  return Layer.mergeAll(
    WorkspacesLive,
    IssuerSnapshotsLive.pipe(Layer.provideMerge(WorkspaceSnapshotsLive)),
  ).pipe(Layer.provideMerge(deps));
};
