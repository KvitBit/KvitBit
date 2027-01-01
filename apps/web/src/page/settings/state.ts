import { UiSchema } from "@effect/ui";
import {
  AddressBookKind,
  AddressBookView,
  ALL_SCOPES,
  ApiKeyCreated,
  ApiKeyId,
  ApiKeyView,
  BrandingView,
  ConnectedAppView,
  ContactsBackendSetting,
  WebhookCreated,
  WebhookDeliveriesPage,
  WebhookRedeliverResponse,
  WebhookRotateResponse,
  Webhooks,
  WebhookTestResult,
  WebhookView,
  WorkspaceNotificationPreferences,
  WorkspaceNotificationPreferenceView,
} from "@kvitbit/api-contract";
import {
  BankAccountId,
  CurrencyCode,
  EmailText,
  EmailTexts,
  ImageRef,
  InvitationId,
  InvitationView,
  MemberView,
  NumberingSeriesId,
  NumberingSeriesView,
  RegistryResult,
  UserId,
} from "@kvitbit/domain";
import {
  AlertTopic,
  BankMailFeedView,
  BankMailInboundLogView,
  Locale,
  NotificationChannel,
  WebhookDeliveryId,
  WebhookId,
} from "@kvitbit/domain/contract";
import { ViewModels } from "@kvitbit/ui-port";
import * as Fn from "effect/Function";
import * as Schema from "effect/Schema";
import { Failure } from "../../app/api";
import { AutosaveModel, AutosaveOutcome } from "../../app/autosave";
import { canManageWorkspaceSettings, type PageContext, RouteCases } from "../../app/page";
import { PendingEdit } from "../../app/pending";
import * as Remote from "../../app/remote";
import { ImportMessage, Wizard } from "../import/state";
import { BankAccount, WorkspaceDetail } from "./models";
import { TaxProfileMessage, TaxProfileState } from "./tax-profile-state";
import { WebhookDeliveriesState } from "./webhook-deliveries";

export const Route = Schema.Union([RouteCases.Settings, RouteCases.More]);
export type Route = typeof Route.Type;
export type SettingsSection = ViewModels.SettingsSection;

export const SETTINGS_SECTIONS: ReadonlyArray<SettingsSection> = [
  "issuingEntity",
  "taxRegime",
  "taxProfile",
  "bankAccounts",
  "branding",
  "numbering",
  "documentDefaults",
  "reminders",
  "team",
  "apiKeys",
  "notifications",
  "connectedApps",
  "addressBooks",
  "importData",
  "dangerZone",
  "about",
];

// --- Form Sub-Schemas ---------------------------------------------------------------------------

export const AutosaveFormKey = Schema.Literals([
  "entityForm",
  "taxForm",
  "bankForm",
  "brandingForm",
  "numberingForm",
  "defaultsForm",
  "remindersForm",
]);
export type AutosaveFormKey = typeof AutosaveFormKey.Type;

const EntityForm = Schema.Struct({
  name: Schema.String,
  ico: Schema.String,
  dic: Schema.String,
  legalForm: Schema.String,
  registerEntry: Schema.String,
  street: Schema.String,
  city: Schema.String,
  postalCode: Schema.String,
  country: Schema.String,
  email: Schema.String,
  phone: Schema.String,
  web: Schema.String,
  slug: Schema.String,
  lookingUpAres: Schema.Boolean,
  saving: Schema.Boolean,
  autosave: AutosaveModel,
});

const TaxRegimeForm = Schema.Struct({
  nextRegime: Schema.Literals(["vat_payer", "non_vat_payer", "identified_person"]),
  effectiveFrom: Schema.String,
  saving: Schema.Boolean,
  autosave: AutosaveModel,
});

const BankForm = Schema.Struct({
  editingId: Schema.NullOr(BankAccountId),
  name: Schema.String,
  iban: Schema.String,
  bic: Schema.String,
  currency: CurrencyCode,
  isDefault: Schema.Boolean,
  saving: Schema.Boolean,
  removingId: Schema.NullOr(BankAccountId),
  replacementId: Schema.String,
  autosave: AutosaveModel,
});

const RotateDialog = Schema.Union([
  Schema.TaggedStruct("Closed", {}),
  Schema.TaggedStruct("Confirming", {}),
  Schema.TaggedStruct("Rotating", {}),
]);

const BankMailFeedDraftState = Schema.Struct({
  enabled: Schema.Boolean,
  allowForwarded: Schema.Boolean,
  sendersText: Schema.String,
});

const DetachedBankMailSave = Schema.Struct({
  bankAccountId: BankAccountId,
  seq: Schema.Int,
  draft: BankMailFeedDraftState,
  trailing: Schema.NullOr(BankMailFeedDraftState),
  queuedIntentId: Schema.optionalKey(Schema.String),
});

const BankMailFeedPanel = Schema.Struct({
  selectedAccountId: Schema.NullOr(BankAccountId),
  enabled: Schema.Boolean,
  allowForwarded: Schema.Boolean,
  allowedSendersText: Schema.String,
  autosave: AutosaveModel,
  nextDetachedSeq: Schema.Int,
  detachedSaves: Schema.Array(DetachedBankMailSave),
  rotateDialog: RotateDialog,
  logsOpen: Schema.Boolean,
  logs: BankMailInboundLogView.pipe(Schema.Array, Remote.remoteSchema),
});

const BrandingForm = Schema.Struct({
  pdfTemplate: Schema.Literals(["classic", "modern_minimal"]),
  accentColor: Schema.String,
  footerText: Schema.String,
  themeChoice: Schema.String, // "" | ThemePresetId | "seed"
  themeSeed: Schema.String,
  previewLocale: Locale,
  saving: Schema.Boolean,
  uploading: Schema.NullOr(Schema.Literals(["logo", "stamp"])),
  previewingPdf: Schema.Boolean,
  autosave: AutosaveModel,
});

export const BRANDING_IMAGE_KINDS = ["logo", "stamp"] as const;
const BrandingImageKind = Schema.Literals(BRANDING_IMAGE_KINDS);
export type BrandingImageKind = typeof BrandingImageKind.Type;

/** A stored image slot keyed by the ref's sha256, so replace and remove refetch or clear it. */
const BrandingImageSlot = Schema.Union([
  Schema.TaggedStruct("Empty", {}),
  Schema.TaggedStruct("Loading", { sha256: Schema.String }),
  Schema.TaggedStruct("Ready", { sha256: Schema.String, src: Schema.String }),
  Schema.TaggedStruct("Failed", { sha256: Schema.String }),
]);
export type BrandingImageSlot = typeof BrandingImageSlot.Type;

const BrandingImages = Schema.Struct({ logo: BrandingImageSlot, stamp: BrandingImageSlot });

const NumberingForm = Schema.Struct({
  editingId: Schema.NullOr(NumberingSeriesId),
  kind: Schema.Literals(["invoice", "proforma", "payment_tax_document", "credit_note"]),
  name: Schema.String,
  pattern: Schema.String,
  nextNumber: Schema.String,
  isDefault: Schema.Boolean,
  saving: Schema.Boolean,
  autosave: AutosaveModel,
});

const DefaultsForm = Schema.Struct({
  currency: CurrencyCode,
  language: Locale,
  dueDays: Schema.String,
  paymentMethod: Schema.Literals(["bank_transfer", "cash", "card", "other"]),
  paymentRounding: Schema.Literals(["none", "whole_unit"]),
  defaultNote: Schema.String,
  paymentTaxDocumentAutoSend: Schema.Boolean,
  saving: Schema.Boolean,
  autosave: AutosaveModel,
});

const RemindersForm = Schema.Struct({
  enabled: Schema.Boolean,
  proformas: Schema.Boolean,
  offsetsDays: Schema.Array(Schema.Int),
  newOffset: Schema.String,
  paymentTaxDocumentAutoSend: Schema.Boolean,
  saving: Schema.Boolean,
  autosave: AutosaveModel,
});

const WorkspaceSubmission = Schema.Union([
  Schema.TaggedStruct("entityForm", { draft: EntityForm }),
  Schema.TaggedStruct("taxForm", { draft: TaxRegimeForm }),
  Schema.TaggedStruct("defaultsForm", { draft: DefaultsForm, emailTexts: EmailTexts }),
  Schema.TaggedStruct("remindersForm", { draft: RemindersForm, emailTexts: EmailTexts }),
]);
export type WorkspaceSubmission = typeof WorkspaceSubmission.Type;

const TeamDialog = Schema.Union([
  Schema.TaggedStruct("Closed", {}),
  Schema.TaggedStruct("ConfirmRemoveMember", { userId: UserId }),
  Schema.TaggedStruct("ConfirmLeave", {}),
]);

const TeamForm = Schema.Struct({
  inviteEmail: Schema.String,
  inviteRole: Schema.Literals(["admin", "member", "accountant"]),
  inviting: Schema.Boolean,
  dialog: TeamDialog,
});

const ApiKeysForm = Schema.Struct({
  creating: Schema.Boolean,
  name: Schema.String,
  expiresOn: Schema.String,
  accessMode: Schema.Literals(["read", "read_write", "custom"]),
  selectedScopes: Schema.Array(Schema.Literals(ALL_SCOPES)),
  saving: Schema.Boolean,
  createdSecret: Schema.NullOr(Schema.String),
  createdKeyName: Schema.NullOr(Schema.String),
  revokingId: Schema.NullOr(ApiKeyId),
});

/** Webhook management (ADR-0011, ADR-0016); `draft` is null while the create form is closed. */
const WebhooksForm = Schema.Struct({
  draft: Schema.NullOr(
    Schema.Struct({ name: Schema.String, url: Schema.String, topics: Schema.Array(AlertTopic) }),
  ),
  showErrors: Schema.Boolean,
  saving: Schema.Boolean,
  secret: Schema.NullOr(Schema.String),
  secretCopied: Schema.Boolean,
  busyId: Schema.NullOr(WebhookId),
  deletingId: Schema.NullOr(WebhookId),
  rotatingId: Schema.NullOr(WebhookId),
  rotateGraceSeconds: Schema.Int,
  expiringId: Schema.NullOr(WebhookId),
  testResult: Schema.NullOr(Schema.Struct({ id: WebhookId, result: WebhookTestResult })),
  deliveries: Schema.Record(Schema.String, WebhookDeliveriesState),
  overrideInFlight: Schema.Int,
  overrideCellSeq: Schema.Record(Schema.String, Schema.Int),
  webhookToggleSeq: Schema.Record(Schema.String, Schema.Int),
});

const ConnectedAppsForm = Schema.Struct({
  revokingGrantId: Schema.NullOr(Schema.String),
});

const TransferDialog = Schema.Union([
  Schema.TaggedStruct("Closed", {}),
  Schema.TaggedStruct("Confirming", {}),
  Schema.TaggedStruct("Submitting", {}),
]);

const DangerForm = Schema.Struct({
  exporting: Schema.Boolean,
  transferToUserId: Schema.String,
  transferDialog: TransferDialog,
  closeConfirmName: Schema.String,
  closing: Schema.Boolean,
});

const AddressBookField = Schema.Literals(["name", "url", "username", "password"]);
const AddressBookDraft = Schema.Struct({
  name: Schema.String,
  kind: AddressBookKind,
  url: Schema.String,
  username: Schema.String,
  password: Schema.String,
  clearCredentials: Schema.Boolean,
});
export type AddressBookDraft = typeof AddressBookDraft.Type;

export const Model = Schema.Struct({
  route: Route,
  importWizard: Wizard,
  refreshFailures: Schema.Struct({
    workspace: Schema.NullOr(Failure),
    branding: Schema.NullOr(Failure),
  }),
  workspace: Remote.remoteSchema(WorkspaceDetail),
  addressBooks: AddressBookView.pipe(Schema.Array, Remote.remoteSchema),
  contactsBackend: Remote.remoteSchema(ContactsBackendSetting),
  backendSwitch: Schema.Struct({ busy: Schema.Boolean, failure: Schema.NullOr(Failure) }),
  addressBookEditor: Schema.Struct({
    open: Schema.Boolean,
    bookId: Schema.NullOr(Schema.String),
    detail: Remote.remoteSchema(AddressBookView),
    draft: AddressBookDraft,
    busy: Schema.Boolean,
    dirty: Schema.Boolean,
    confirming: Schema.Boolean,
    failure: Schema.NullOr(Failure),
    createKey: Schema.NullOr(Schema.String),
    autosave: AutosaveModel,
  }),
  taxProfile: TaxProfileState,
  bankAccounts: BankAccount.pipe(Schema.Array, Remote.remoteSchema),
  bankMailFeeds: BankMailFeedView.pipe(Schema.Array, Remote.remoteSchema),
  bankMailFeedPanel: BankMailFeedPanel,
  branding: Remote.remoteSchema(BrandingView),
  series: NumberingSeriesView.pipe(Schema.Array, Remote.remoteSchema),
  members: MemberView.pipe(Schema.Array, Remote.remoteSchema),
  invitations: InvitationView.pipe(Schema.Array, Remote.remoteSchema),
  apiKeys: ApiKeyView.pipe(Schema.Array, Remote.remoteSchema),
  connectedApps: ConnectedAppView.pipe(Schema.Array, Remote.remoteSchema),
  overrides: Remote.remoteSchema(WorkspaceNotificationPreferences),
  webhooks: Remote.remoteSchema(Webhooks),
  entityForm: EntityForm,
  taxForm: TaxRegimeForm,
  bankForm: BankForm,
  brandingForm: BrandingForm,
  brandingImages: BrandingImages,
  numberingForm: NumberingForm,
  defaultsForm: DefaultsForm,
  emailTexts: EmailTexts,
  remindersForm: RemindersForm,
  teamForm: TeamForm,
  apiKeysForm: ApiKeysForm,
  connectedAppsForm: ConnectedAppsForm,
  webhooksForm: WebhooksForm,
  dangerForm: DangerForm,
  actionFailure: Schema.NullOr(Failure),
  /** Queued Workspace settings and branding edits; the confirmed reads stay unmerged. */
  pending: Schema.Array(PendingEdit),
  /** The latest outbox read; a `GotPending` for an older read is dropped. */
  pendingSeq: Schema.Int,
  /** Set by `ClickedReloadSettingsAutosave` so the reload replaces the stale draft. */
  autosaveReloading: Schema.NullOr(AutosaveFormKey),
});
export type Model = typeof Model.Type;

export const isAwaitingRevision: {
  (key: "workspace" | "branding"): (model: Model) => boolean;
  (model: Model, key: "workspace" | "branding"): boolean;
} = Fn.dual(
  2,
  (model: Model, key: "workspace" | "branding") =>
    model[key]._tag !== "Loaded" || model.refreshFailures[key] !== null,
);

export const isInitialRead = (remote: Remote.Remote<unknown>): boolean =>
  remote._tag === "Idle" || remote._tag === "Loading";

type SettingsRead =
  | "workspace"
  | "bankAccounts"
  | "branding"
  | "series"
  | "members"
  | "invitations"
  | "apiKeys"
  | "connectedApps"
  | "overrides"
  | "webhooks";

const sectionReads = {
  issuingEntity: ["workspace"],
  taxRegime: ["workspace"],
  taxProfile: [],
  bankAccounts: ["bankAccounts"],
  branding: ["workspace", "branding"],
  numbering: ["series"],
  documentDefaults: ["workspace"],
  reminders: ["workspace"],
  team: ["members", "invitations"],
  apiKeys: ["apiKeys"],
  notifications: ["overrides", "webhooks"],
  connectedApps: ["connectedApps"],
  addressBooks: [],
  importData: [],
  dangerZone: ["workspace", "members"],
  about: [],
} as const satisfies Record<SettingsSection, ReadonlyArray<SettingsRead>>;

export const settingsReads = (section: SettingsSection): ReadonlyArray<SettingsRead> =>
  sectionReads[section];

// --- Messages -----------------------------------------------------------------------------------

export const Message = UiSchema.TaggedEnum({
  Import: { message: ImportMessage },
  TaxProfile: { message: TaxProfileMessage },
  GotAddressBooks: { seq: Remote.Seq, data: Schema.Array(AddressBookView) },
  FailedAddressBooks: { seq: Remote.Seq, failure: Failure },
  GotContactsBackend: { seq: Remote.Seq, data: ContactsBackendSetting },
  FailedContactsBackend: { seq: Remote.Seq, failure: Failure },
  SwitchContactsBackend: { setting: ContactsBackendSetting },
  SwitchedContactsBackend: { setting: ContactsBackendSetting },
  FailedContactsBackendSwitch: { failure: Failure },
  RetryAddressBooks: {},
  OpenAddressBook: { bookId: Schema.NullOr(Schema.String) },
  GotAddressBook: { seq: Remote.Seq, book: AddressBookView },
  FailedAddressBook: { seq: Remote.Seq, failure: Failure },
  CloseAddressBook: {},
  ChangeAddressBookField: { field: AddressBookField, value: Schema.String },
  ChangeAddressBookKind: { kind: AddressBookKind },
  ClearAddressBookCredentials: { clear: Schema.Boolean },
  SaveAddressBook: {},
  SavedAddressBook: { book: AddressBookView, seq: Schema.optional(Schema.Int) },
  ConfirmRemoveAddressBook: { confirming: Schema.Boolean },
  RemoveAddressBook: {},
  RemovedAddressBook: { bookId: Schema.String },
  FailedAddressBookMutation: {
    failure: Failure,
    createKey: Schema.NullOr(Schema.String),
    seq: Schema.optional(Schema.Int),
    bookId: Schema.optional(Schema.String),
  },
  AddressBookAutosaveDue: { seq: Schema.Int },
  RetryAddressBookAutosave: {},
  ReloadAddressBookAutosave: {},

  OpenedSection: {
    section: RouteCases.Settings.fields.section,
    session: Schema.optionalKey(Schema.String),
    issue: Schema.optionalKey(Schema.String),
  },

  // Data loads
  GotWorkspace: { seq: Remote.Seq, data: WorkspaceDetail },
  FailedWorkspace: { seq: Remote.Seq, failure: Failure },
  GotBankAccounts: { seq: Remote.Seq, items: Schema.Array(BankAccount) },
  FailedBankAccounts: { seq: Remote.Seq, failure: Failure },
  GotBranding: { seq: Remote.Seq, data: BrandingView },
  FailedBranding: { seq: Remote.Seq, failure: Failure },
  GotSeries: { seq: Remote.Seq, items: Schema.Array(NumberingSeriesView) },
  FailedSeries: { seq: Remote.Seq, failure: Failure },
  GotMembers: { seq: Remote.Seq, items: Schema.Array(MemberView) },
  FailedMembers: { seq: Remote.Seq, failure: Failure },
  GotInvitations: { seq: Remote.Seq, items: Schema.Array(InvitationView) },
  FailedInvitations: { seq: Remote.Seq, failure: Failure },
  GotApiKeys: { seq: Remote.Seq, items: Schema.Array(ApiKeyView) },
  FailedApiKeys: { seq: Remote.Seq, failure: Failure },
  GotConnectedApps: { seq: Remote.Seq, items: Schema.Array(ConnectedAppView) },
  FailedConnectedApps: { seq: Remote.Seq, failure: Failure },

  // Issuing Entity
  PastedEntityAddress: {
    street: Schema.String,
    city: Schema.String,
    postalCode: Schema.String,
    country: Schema.String,
  },
  ChangedEntityField: {
    field: Schema.Literals([
      "name",
      "ico",
      "dic",
      "legalForm",
      "registerEntry",
      "street",
      "city",
      "postalCode",
      "country",
      "email",
      "phone",
      "web",
      "slug",
    ]),
    value: Schema.String,
  },
  ClickedAresLookup: {},
  GotAresResult: { result: RegistryResult },
  ClickedSaveEntity: {},
  SavedWorkspace: { data: WorkspaceDetail, submitted: Schema.optionalKey(WorkspaceSubmission) },
  QueuedWorkspace: { edit: PendingEdit, form: Schema.Literals(["defaultsForm", "remindersForm"]) },
  /** `pending` is `null` when the outbox read failed; the last good list stays. */
  GotPending: { seq: Schema.Int, pending: PendingEdit.pipe(Schema.Array, Schema.NullOr) },
  /** A whole-section save found an edit of its kind still queued (see `save-guard.ts`). */
  SaveBlocked: {
    form: Schema.Literals(["defaultsForm", "remindersForm", "brandingForm"]),
    pending: Schema.Array(PendingEdit),
  },

  // Tax Regime
  ChangedTaxRegime: {
    regime: Schema.Literals(["vat_payer", "non_vat_payer", "identified_person"]),
  },
  ChangedTaxEffectiveFrom: { value: Schema.String },

  // Bank Accounts
  ChangedBankField: {
    field: Schema.Literals(["name", "iban", "bic"]),
    value: Schema.String,
  },
  ChangedBankCurrency: { currency: CurrencyCode },
  ToggledBankDefault: { checked: Schema.Boolean },
  ClickedEditBank: { id: BankAccountId },
  ClickedNewBank: {},
  ClickedSaveBank: {},
  SavedBank: { item: BankAccount, silent: Schema.optionalKey(Schema.Boolean) },
  ClickedMakeBankDefault: { id: BankAccountId },
  FailedMakeBankDefault: {
    id: BankAccountId,
    currency: CurrencyCode,
    previousDefaultId: Schema.NullOr(BankAccountId),
    failure: Failure,
  },
  ClickedAskRemoveBank: { id: BankAccountId },
  ChangedBankReplacement: { value: Schema.String },
  ClickedCancelRemoveBank: {},
  ClickedConfirmRemoveBank: {},
  RemovedBank: { id: BankAccountId, replacement: Schema.optionalKey(BankAccountId) },

  // Bank Mail Feed (ADR-0015)
  GotBankMailFeeds: { seq: Remote.Seq, items: Schema.Array(BankMailFeedView) },
  FailedBankMailFeeds: { seq: Remote.Seq, failure: Failure },
  SelectedBankMailFeed: { bankAccountId: BankAccountId },
  ClosedBankMailFeed: {},
  ToggledBankMailEnabled: { bankAccountId: BankAccountId, enabled: Schema.Boolean },
  ToggledBankMailForwarded: { checked: Schema.Boolean },
  ChangedBankMailSenders: { value: Schema.String },
  BlurredBankMailSenders: {},
  BankMailFeedAutosaveDue: { seq: Schema.Int },
  ClickedRetryBankMailFeed: {},
  SavedBankMailFeed: { seq: Schema.Int, feed: BankMailFeedView },
  QueuedBankMailFeedSave: {
    bankAccountId: BankAccountId,
    seq: Schema.Int,
    edit: PendingEdit,
  },
  FailedBankMailFeedSave: {
    bankAccountId: BankAccountId,
    seq: Schema.Int,
    failure: Failure,
  },
  ClickedCopyBankMailAddress: { address: Schema.String },
  CopiedBankMailAddress: {},
  ClickedCopyForwardingCode: { code: Schema.String },
  CopiedForwardingCode: {},
  ClickedAskRotateBankMail: {},
  ClickedCancelRotateBankMail: {},
  ClickedConfirmRotateBankMail: {},
  RotatedBankMailFeed: { feed: BankMailFeedView },
  ToggledBankMailLogs: {},
  ClickedRefreshBankMailLogs: {},
  GotBankMailLogs: { seq: Remote.Seq, items: Schema.Array(BankMailInboundLogView) },
  FailedBankMailLogs: { seq: Remote.Seq, failure: Failure },
  FailedBankMailAction: { failure: Failure },

  // Branding
  SelectedPdfTemplate: { template: Schema.Literals(["classic", "modern_minimal"]) },
  ChangedAccentColor: { value: Schema.String },
  ChangedFooterText: { value: Schema.String },
  SelectedWorkspaceTheme: { choice: Schema.String },
  ChangedWorkspaceThemeSeed: { value: Schema.String },
  SelectedPreviewLocale: { locale: Locale },
  SelectedBrandingImage: {
    kind: Schema.Literals(["logo", "stamp"]),
    file: Schema.instanceOf(File),
  },
  UploadedBrandingImage: {
    kind: Schema.Literals(["logo", "stamp"]),
    ref: ImageRef,
  },
  ClickedRemoveBrandingImage: { kind: Schema.Literals(["logo", "stamp"]) },
  RemovedBrandingImage: { kind: Schema.Literals(["logo", "stamp"]) },
  GotBrandingImage: { kind: BrandingImageKind, sha256: Schema.String, src: Schema.String },
  FailedBrandingImage: { kind: BrandingImageKind, sha256: Schema.String },
  ClickedRetryBrandingImage: { kind: BrandingImageKind },
  ClickedSaveBranding: {},
  SavedBranding: { data: BrandingView },
  QueuedBranding: { edit: PendingEdit },
  ClickedPreviewPdf: {},
  FinishedPreviewPdf: {},

  // Numbering Series
  ChangedSeriesKind: {
    kind: Schema.Literals(["invoice", "proforma", "payment_tax_document", "credit_note"]),
  },
  ChangedSeriesField: {
    field: Schema.Literals(["name", "pattern", "nextNumber"]),
    value: Schema.String,
  },
  ClickedInsertToken: { token: Schema.String },
  ToggledSeriesDefault: { checked: Schema.Boolean },
  ClickedEditSeries: { id: NumberingSeriesId },
  ClickedNewSeries: {},
  ClickedSaveSeries: {},
  SavedSeries: { item: NumberingSeriesView },
  ClickedMakeSeriesDefault: { id: NumberingSeriesId },

  // Document Defaults
  ChangedDefaultCurrency: { currency: CurrencyCode },
  ChangedDefaultLanguage: { language: Locale },
  ChangedDefaultDueDays: { value: Schema.String },
  ChangedDefaultPaymentMethod: {
    method: Schema.Literals(["bank_transfer", "cash", "card", "other"]),
  },
  ChangedDefaultRounding: { rounding: Schema.Literals(["none", "whole_unit"]) },
  ChangedDefaultNote: { value: Schema.String },
  ToggledDefaultAutoSendPtd: { checked: Schema.Boolean },
  ClickedSaveDefaults: {},
  EditedEmailText: {
    purpose: Schema.Literals(["document", "reminder"]),
    language: Locale,
    patch: EmailText,
  },

  // Reminders
  ToggledRemindersEnabled: { checked: Schema.Boolean },
  ToggledRemindersProformas: { checked: Schema.Boolean },
  ChangedNewReminderOffset: { value: Schema.String },
  ClickedAddReminderOffset: {},
  ClickedRemoveReminderOffset: { day: Schema.Int },
  ToggledRemindersAutoSendPtd: { checked: Schema.Boolean },
  ClickedSaveReminders: {},

  // Team
  ChangedInviteEmail: { value: Schema.String },
  ChangedInviteRole: { role: Schema.Literals(["admin", "member", "accountant"]) },
  ClickedSendInvite: {},
  SentInvite: { item: InvitationView },
  ClickedResendInvite: { id: InvitationId },
  ResentInvite: {},
  ClickedRevokeInvite: { id: InvitationId },
  RevokedInvite: { id: InvitationId },
  ChangedMemberRole: {
    userId: UserId,
    role: Schema.Literals(["admin", "member", "accountant"]),
  },
  UpdatedMemberRole: {
    userId: UserId,
    role: Schema.Literals(["admin", "member", "accountant"]),
  },
  ClickedAskRemoveMember: { userId: UserId },
  ClickedCancelRemoveMember: {},
  ClickedConfirmRemoveMember: {},
  RemovedMember: { userId: UserId },
  ClickedAskLeave: {},
  ClickedCancelLeave: {},
  ClickedConfirmLeave: {},
  LeftWorkspace: {},

  // API Keys
  ClickedToggleCreateApiKey: {},
  ChangedApiKeyName: { value: Schema.String },
  ChangedApiKeyExpires: { value: Schema.String },
  SelectedApiKeyPreset: { preset: Schema.Literals(["read", "read_write"]) },
  SelectedApiKeyCustom: {},
  ToggledApiKeyScope: { scope: Schema.Literals(ALL_SCOPES) },
  ClickedCreateApiKey: {},
  CreatedApiKey: { created: ApiKeyCreated },
  ClickedCopyApiKeySecret: {},
  CopiedApiKeySecret: {},
  ClickedDismissApiKeySecret: {},
  ClickedAskRevokeApiKey: { id: ApiKeyId },
  ClickedCancelRevokeApiKey: {},
  ClickedConfirmRevokeApiKey: {},
  RevokedApiKey: { id: ApiKeyId },

  // Connected Apps
  ClickedAskRevokeApp: { grantId: Schema.String },
  ClickedCancelRevokeApp: {},
  ClickedConfirmRevokeApp: {},
  RevokedApp: { grantId: Schema.String },

  // Danger Zone
  ClickedStartExport: {},
  StartedExport: {},
  ChangedTransferTarget: { userId: Schema.String },
  ClickedAskTransfer: {},
  ClickedCancelTransfer: {},
  ClickedConfirmTransfer: {},
  TransferredOwnership: {},
  ChangedCloseConfirm: { value: Schema.String },
  ClickedCloseWorkspace: {},
  ClosedWorkspace: {},

  // Notifications (ADR-0011)
  GotOverrides: { seq: Remote.Seq, data: WorkspaceNotificationPreferences },
  FailedOverrides: { seq: Remote.Seq, failure: Failure },
  ToggledOverride: { topic: AlertTopic, channel: NotificationChannel, enabled: Schema.Boolean },
  ClickedResetOverride: { topic: AlertTopic, channel: NotificationChannel },
  SavedOverrides: { data: WorkspaceNotificationPreferences },
  QueuedOverrides: { edit: PendingEdit },
  FailedSaveOverrides: {
    topic: AlertTopic,
    channel: NotificationChannel,
    previous: Schema.NullOr(WorkspaceNotificationPreferenceView),
    seq: Schema.Int,
    failure: Failure,
  },
  GotWebhooks: { seq: Remote.Seq, data: Webhooks },
  FailedWebhooks: { seq: Remote.Seq, failure: Failure },
  ClickedToggleCreateWebhook: {},
  ChangedWebhookName: { value: Schema.String },
  ChangedWebhookUrl: { value: Schema.String },
  ToggledWebhookDraftTopic: { topic: AlertTopic },
  ClickedCreateWebhook: {},
  CreatedWebhook: { created: WebhookCreated },
  ClickedCopyWebhookSecret: {},
  CopiedWebhookSecret: { copied: Schema.Boolean },
  ClickedDismissWebhookSecret: {},
  ToggledWebhookEnabled: { id: WebhookId, enabled: Schema.Boolean },
  UpdatedWebhook: { webhook: WebhookView, seq: Schema.optionalKey(Schema.Int) },
  QueuedWebhookToggle: { id: WebhookId, edit: PendingEdit },
  FailedWebhookToggle: {
    id: WebhookId,
    enabled: Schema.Boolean,
    seq: Schema.Int,
    failure: Failure,
  },
  ClickedTestWebhook: { id: WebhookId },
  TestedWebhook: { id: WebhookId, result: WebhookTestResult },
  ClickedAskDeleteWebhook: { id: WebhookId },
  ClickedCancelDeleteWebhook: {},
  ClickedConfirmDeleteWebhook: {},
  DeletedWebhook: { id: WebhookId },
  ClickedAskRotateWebhook: { id: WebhookId },
  ChangedRotateWebhookGrace: { seconds: Schema.Int },
  ClickedCancelRotateWebhook: {},
  ClickedConfirmRotateWebhook: {},
  RotatedWebhookSecret: { rotated: WebhookRotateResponse },
  ClickedAskExpireWebhookPrevious: { id: WebhookId },
  ClickedCancelExpireWebhookPrevious: {},
  ClickedConfirmExpireWebhookPrevious: {},
  ExpiredWebhookPreviousSecret: { webhook: WebhookView },
  ClickedToggleWebhookDeliveries: { id: WebhookId },
  ClickedLoadMoreWebhookDeliveries: { id: WebhookId },
  GotWebhookDeliveries: {
    id: WebhookId,
    page: WebhookDeliveriesPage,
    append: Schema.Boolean,
  },
  FailedWebhookDeliveries: { id: WebhookId, failure: Failure },
  ClickedRedeliverWebhook: { webhookId: WebhookId, deliveryId: WebhookDeliveryId },
  RedeliveredWebhook: { webhookId: WebhookId, response: WebhookRedeliverResponse },
  FailedRedeliverWebhook: { webhookId: WebhookId, failure: Failure },
  FailedWebhookAction: { failure: Failure },

  // Autosave
  SettingsAutosaveDue: { form: AutosaveFormKey, seq: Schema.Int },
  BlurredSettingsForm: { form: AutosaveFormKey },
  SettingsAutosaveConfirmedWorkspace: {
    form: AutosaveFormKey,
    seq: Schema.Int,
    data: WorkspaceDetail,
  },
  SettingsAutosaveConfirmedBranding: { seq: Schema.Int, data: BrandingView },
  SettingsAutosaveConfirmedBank: { seq: Schema.Int, item: BankAccount },
  SettingsAutosaveConfirmedSeries: { seq: Schema.Int, item: NumberingSeriesView },
  SettingsAutosaveSettled: {
    form: AutosaveFormKey,
    seq: Schema.Int,
    outcome: AutosaveOutcome,
    targetId: Schema.optional(Schema.String),
  },
  ClickedRetrySettingsAutosave: { form: AutosaveFormKey },
  ClickedReloadSettingsAutosave: { form: AutosaveFormKey },

  // Shared
  FailedAction: {
    failure: Failure,
    section: Schema.optionalKey(RouteCases.Settings.fields.section),
  },
  ClickedRetry: {},
});
export type Message = typeof Message.Type;

// --- Helpers ------------------------------------------------------------------------------------

export const canEditSettings = (ctx: PageContext): boolean =>
  ctx.workspace?.closed === false && canManageWorkspaceSettings(ctx);

export const scopePickerFromModel: {
  (ctx: PageContext): (model: Model) => ViewModels.ScopePickerState;
  (model: Model, ctx: PageContext): ViewModels.ScopePickerState;
} = Fn.dual(2, (model: Model, ctx: PageContext): ViewModels.ScopePickerState => {
  const grantable = ViewModels.roleScopeCeiling(ctx.workspace?.role ?? "member");
  return {
    mode: model.apiKeysForm.accessMode,
    selected: new Set(model.apiKeysForm.selectedScopes),
    grantable,
  };
});
