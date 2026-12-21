/** @jsxImportSource @kvitbit/effect-ui-jsx */
import { UiSchema } from "@effect/ui";
/**
 * Account & Security Settings page (Screen 22, route `Account`).
 * Tabs: profile, appearance, notifications, security (passkeys + password), sessions, danger
 * (soft-delete).
 * Contract: src/app/page.ts.
 */
import {
  AccountPreferences,
  type AccountPreferencesPatch,
  NotificationPreferences,
  NotificationPreferencesPatch,
  OAuthProviderId,
  PushDevices,
  PushDeviceView,
  type ThemeSource,
  Unauthorized,
  VapidPublicKey,
} from "@kvitbit/api-contract";
import {
  AlertTopic,
  DigestMode,
  NotificationChannel,
  PushDeviceId,
} from "@kvitbit/domain/contract";
import type { Send } from "@kvitbit/effect-ui-jsx/runtime";
import { Format, I18n, Theme, ViewModels } from "@kvitbit/ui-port";
import { LocalStore } from "@kvitbit/ui-port/local";
import { Autosave } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import {
  authFetch,
  Failure,
  failureFromUnknown,
  failureOf,
  lookupStrict,
  queuedWrite,
  request,
} from "../../app/api";
import {
  AutosaveModel,
  AutosaveOutcome,
  autosaveCommands,
  autosaveFailure,
  autosaveGate,
  autosaveHandlers,
} from "../../app/autosave";
import { AutosaveStatus } from "../../app/autosave-view";
import { apiCommand as cmd, type PageCommand } from "../../app/commands";
import {
  loadOAuthSignIn,
  OAuthCallbackError,
  oauthCopy,
  startOAuth,
  unlinkOAuthAccount,
} from "../../app/google-auth";
import { textOf, translator } from "../../app/i18n";
import { Intent_ } from "../../app/intent";
import { localeOptions } from "../../app/locales";
import { enrollWebPush } from "../../app/notifications";
import {
  type MessageHandlers,
  type PageContext,
  type PageReturn,
  RouteCases,
} from "../../app/page";
import { PendingEdit, pendingEdits, pendingLabels } from "../../app/pending";
import { Locale, type Prefs, type ThemeChoice } from "../../app/prefs";
import * as Remote from "../../app/remote";
import { href } from "../../app/routing";
import { performPasskeyRegistration } from "../../app/webauthn";
import { OAuthProviderButton } from "../../ui/google-button";
import type { Markup } from "../../ui/html";
import {
  ActionButton,
  Badge,
  Banner,
  Button,
  Card,
  CardActions,
  CardTitle,
  Checkbox,
  Dialog,
  EmptyState,
  Input,
  Page,
  PageHeader,
  PendingBadge,
  Segmented,
  SelectField,
  SkeletonTable,
  Table,
  Tabs,
  TextField,
} from "../../ui/kit";
import { buttonVariants, cn, ui } from "../../ui/styles";
import { sCopy } from "./copy";
import { PasskeyItem, SessionItem } from "./models";
import { NotificationMatrix } from "./notification-matrix-view";
import {
  patchFor,
  revertSettings,
  type Toggle,
  withDigest,
  withToggle,
} from "./notification-prefs";
import {
  initialPersonalWebhooks,
  liftPersonalWebhooks,
  loadPersonalWebhooks,
  PersonalWebhooksMessage,
  PersonalWebhooksState,
  updatePersonalWebhooks,
} from "./personal-webhooks";
import { PersonalWebhooksSection } from "./personal-webhooks-view";
import { blockedNotice, saveUnlessPending } from "./save-guard";

export { PersonalWebhooksMessage } from "./personal-webhooks";
export const Route = RouteCases.Account;
export type Route = typeof Route.Type;
export type AccountTab = Route["tab"];

const ACCOUNT_TABS: ReadonlyArray<AccountTab> = [
  "profile",
  "appearance",
  "notifications",
  "security",
  "sessions",
  "danger",
];

const ProfileForm = Schema.Struct({
  name: Schema.String,
  newEmail: Schema.String,
  savingProfile: Schema.Boolean,
  savingEmail: Schema.Boolean,
  emailSentTo: Schema.NullOr(Schema.String),
  autosave: AutosaveModel,
});

const AppearanceState = Schema.Struct({
  seedInput: Schema.String,
  seedError: Schema.NullOr(Schema.String),
  saving: Schema.Boolean,
  dirty: Schema.Boolean,
  reloading: Schema.Boolean,
  autosave: AutosaveModel,
});

const LinkedOAuthAccount = Schema.Struct({
  provider: OAuthProviderId,
  id: Schema.String,
});

const OAuthSecurityError = Schema.Struct({
  provider: OAuthProviderId,
  error: Schema.Literals(["linkFailed", "unlinkFailed", "lastMethod"]),
});

const isOAuthProvider = Schema.is(OAuthProviderId);

const PROVIDER_TITLES: Readonly<Record<OAuthProviderId, string>> = {
  google: "Google",
  github: "GitHub",
  gitlab: "GitLab",
  chatgpt: "ChatGPT",
};

const RemovePasskeyDialog = Schema.Union([
  Schema.TaggedStruct("Closed", {}),
  Schema.TaggedStruct("Confirming", { id: Schema.String, busy: Schema.Boolean }),
]);
const closedRemovePasskey: typeof RemovePasskeyDialog.Type = { _tag: "Closed" };

const RevokeSessionState = Schema.Union([
  Schema.TaggedStruct("Idle", {}),
  Schema.TaggedStruct("One", { id: Schema.String }),
  Schema.TaggedStruct("Others", {}),
]);
const idleRevokeSession: typeof RevokeSessionState.Type = { _tag: "Idle" };

const SecurityState = Schema.Struct({
  passkeys: PasskeyItem.pipe(Schema.Array, Remote.remoteSchema),
  newPasskeyName: Schema.String,
  addingPasskey: Schema.Boolean,
  renamingId: Schema.NullOr(Schema.String),
  renameValue: Schema.String,
  renameAutosave: AutosaveModel,
  removePasskey: RemovePasskeyDialog,
  currentPassword: Schema.String,
  newPassword: Schema.String,
  confirmPassword: Schema.String,
  signOutOthers: Schema.Boolean,
  passwordError: Schema.NullOr(Schema.String),
  savingPassword: Schema.Boolean,
  hasPassword: Remote.remoteSchema(Schema.Boolean),
  oauthProviders: Schema.Array(OAuthProviderId),
  oauthAccounts: Schema.Array(LinkedOAuthAccount),
  oauthBusyProvider: Schema.NullOr(OAuthProviderId),
  oauthError: Schema.NullOr(OAuthSecurityError),
});

const SessionsState = Schema.Struct({
  list: SessionItem.pipe(Schema.Array, Remote.remoteSchema),
  revoking: RevokeSessionState,
});

const PushEnrollIssue = Schema.Literals(["unsupported", "denied", "failed"]);
type PushEnrollIssue = typeof PushEnrollIssue.Type;

/**
 * Connected push devices (ADR-0010); `notice` reports the last test push, `enrollIssue` why this
 * browser could not be enrolled.
 */
const PushState = Schema.Struct({
  status: Remote.remoteSchema(VapidPublicKey),
  devices: Remote.remoteSchema(PushDevices),
  busyId: Schema.NullOr(PushDeviceId),
  notice: Schema.NullOr(Schema.Struct({ id: PushDeviceId, sent: Schema.Boolean })),
  enrolling: Schema.Boolean,
  enrollIssue: Schema.NullOr(PushEnrollIssue),
});

const DangerState = Schema.Struct({
  confirmText: Schema.String,
  deleting: Schema.Boolean,
});

export const Model = Schema.Struct({
  route: Route,
  preferences: Remote.remoteSchema(AccountPreferences),
  notifications: Remote.remoteSchema(NotificationPreferences),
  /** A quiet-hours time that is not HH:MM; it is not saved. */
  quietHoursInvalid: Schema.Boolean,
  push: PushState,
  personalWebhooks: PersonalWebhooksState,
  profile: ProfileForm,
  appearance: AppearanceState,
  security: SecurityState,
  sessions: SessionsState,
  danger: DangerState,
  actionFailure: Schema.NullOr(Failure),
  /** Queued preference edits; `preferences` stays the confirmed read. */
  pending: Schema.Array(PendingEdit),
  /** The latest outbox read; a `GotPendingPreferences` for an older read is dropped. */
  pendingSeq: Schema.Int,
});
export type Model = typeof Model.Type;

export const Message = UiSchema.TaggedEnum({
  // Preferences
  GotPreferences: { seq: Remote.Seq, data: AccountPreferences },
  FailedPreferences: { seq: Remote.Seq, failure: Failure },
  ClickedSaveAppearance: {},
  SavedPreferences: { data: AccountPreferences },
  QueuedPreferences: { edit: PendingEdit },
  /** A preferences save found an earlier one still queued (see `save-guard.ts`). */
  BlockedPreferences: { pending: Schema.Array(PendingEdit) },
  FailedSavePreferences: { failure: Failure },
  /** `pending` is `null` when the outbox read failed; the last good list stays. */
  GotPendingPreferences: {
    seq: Schema.Int,
    pending: PendingEdit.pipe(Schema.Array, Schema.NullOr),
  },
  AppearanceAutosaveDue: { seq: Schema.Int },
  AppearanceAutosaveConfirmed: { seq: Schema.Int, data: AccountPreferences },
  AppearanceAutosaveSettled: { seq: Schema.Int, outcome: AutosaveOutcome },
  ClickedRetryAppearanceAutosave: {},
  ClickedReloadAppearanceAutosave: {},
  ProfileAutosaveDue: { seq: Schema.Int },
  BlurredProfileName: {},
  ProfileAutosaveSettled: { seq: Schema.Int, outcome: AutosaveOutcome },
  ClickedRetryProfileAutosave: {},
  // Notifications
  GotNotificationPrefs: { seq: Remote.Seq, data: NotificationPreferences },
  FailedNotificationPrefs: { seq: Remote.Seq, failure: Failure },
  ToggledNotificationPref: {
    topic: AlertTopic,
    channel: NotificationChannel,
    enabled: Schema.Boolean,
  },
  SavedNotificationPrefs: { data: NotificationPreferences },
  QueuedNotificationPrefs: { edit: PendingEdit },
  FailedSaveNotificationPref: {
    topic: AlertTopic,
    channel: NotificationChannel,
    enabled: Schema.Boolean,
    failure: Failure,
  },
  ChangedDigest: { topic: AlertTopic, mode: DigestMode },
  ChangedTimeZone: { timeZone: Schema.String },
  ChangedQuietHours: { enabled: Schema.Boolean, start: Schema.String, end: Schema.String },
  FailedSaveNotificationSettings: {
    previous: NotificationPreferences,
    payload: NotificationPreferencesPatch,
    failure: Failure,
  },
  GotPushStatus: { seq: Remote.Seq, data: VapidPublicKey },
  FailedPushStatus: { seq: Remote.Seq, failure: Failure },
  GotPushDevices: { seq: Remote.Seq, data: PushDevices },
  FailedPushDevices: { seq: Remote.Seq, failure: Failure },
  ClickedTestPush: { id: PushDeviceId },
  TestedPush: { id: PushDeviceId, sent: Schema.Boolean },
  ClickedRemovePushDevice: { id: PushDeviceId },
  RemovedPushDevice: { id: PushDeviceId },
  FailedPushAction: { failure: Failure },
  ClickedEnrollPush: {},
  EnrolledPushDevice: { device: PushDeviceView },
  BlockedPushEnroll: { issue: PushEnrollIssue },
  FailedPushEnroll: { failure: Failure },
  // Personal Webhooks (ADR-0016)
  PersonalWebhooks: { message: PersonalWebhooksMessage },
  // Profile
  ChangedName: { value: Schema.String },
  ChangedLocale: { locale: Locale },
  ClickedSaveProfile: {},
  SavedProfile: {},
  FailedAction: { failure: Failure },
  ChangedNewEmail: { value: Schema.String },
  ClickedChangeEmail: {},
  SentEmailChange: { email: Schema.String },
  // Appearance
  SelectedPreset: { preset: Schema.Literals(Theme.PRESET_IDS) },
  ChangedSeedInput: { value: Schema.String },
  ClickedApplySeed: {},
  SelectedStyle: { style: Schema.Literals(["elegant", "cozy"]) },
  SelectedMode: { mode: Schema.Literals(["system", "light", "dark"]) },
  SelectedContrast: { contrast: Schema.Literals(["standard", "medium", "high"]) },
  // Security: Passkeys & Accounts
  GotPasskeys: { seq: Remote.Seq, items: Schema.Array(PasskeyItem) },
  FailedPasskeys: { seq: Remote.Seq, failure: Failure },
  GotAccounts: {
    seq: Remote.Seq,
    hasPassword: Schema.Boolean,
    oauthAccounts: Schema.Array(LinkedOAuthAccount),
  },
  GotOAuthConfig: {
    providers: Schema.Array(OAuthProviderId),
    callbackError: OAuthCallbackError,
  },
  ClickedLinkOAuth: { provider: OAuthProviderId },
  ClickedUnlinkOAuth: { provider: OAuthProviderId },
  StartedOAuthLink: { provider: OAuthProviderId, redirected: Schema.Boolean },
  FinishedOAuthUnlink: {
    provider: OAuthProviderId,
    error: Schema.NullOr(
      Schema.Literals(["lastMethod", "unlinkFailed", "reauthenticationRequired"]),
    ),
  },
  FailedAccounts: { seq: Remote.Seq, failure: Failure },
  ChangedNewPasskeyName: { value: Schema.String },
  ClickedAddPasskey: {},
  AddedPasskey: {},
  CancelledAddPasskey: {},
  FailedAddPasskey: { failure: Failure },
  ClickedStartRenamePasskey: { id: Schema.String, currentName: Schema.String },
  ChangedRenamePasskey: { value: Schema.String },
  ClickedConfirmRenamePasskey: {},
  ClickedRetryRenamePasskey: {},
  ClickedCancelRenamePasskey: {},
  RenamedPasskey: { id: Schema.String, name: Schema.String, seq: Schema.optional(Schema.Int) },
  FailedRenamePasskey: { id: Schema.String, seq: Schema.Int, failure: Failure },
  ClickedAskRemovePasskey: { id: Schema.String },
  ClickedCancelRemovePasskey: {},
  ClickedConfirmRemovePasskey: {},
  RemovedPasskey: { id: Schema.String },
  FailedRemovePasskey: { failure: Failure },
  // Security: Password
  ChangedCurrentPassword: { value: Schema.String },
  ChangedNewPassword: { value: Schema.String },
  ChangedConfirmPassword: { value: Schema.String },
  ToggledSignOutOthers: { checked: Schema.Boolean },
  ClickedChangePassword: {},
  ChangedPasswordOk: {},
  // Sessions
  GotSessions: { seq: Remote.Seq, items: Schema.Array(SessionItem) },
  FailedSessions: { seq: Remote.Seq, failure: Failure },
  ClickedRevokeSession: { id: Schema.String },
  RevokedSession: { id: Schema.String },
  ClickedRevokeOtherSessions: {},
  RevokedOtherSessions: {},
  // Danger
  ChangedDeleteConfirm: { value: Schema.String },
  ClickedDeleteAccount: {},
  DeletedAccount: {},
  // Common
  ClickedRetry: {},
});
export type Message = typeof Message.Type;

// --- Commands -----------------------------------------------------------------------------------

const cmdLoadPreferences = (seq: number, policy: "networkFirst" | "serverOnly" = "networkFirst") =>
  cmd(
    Message,
    "Account.LoadPreferences",
    lookupStrict({ kind: "preferences", policy }).pipe(
      Effect.map((data): Message => Message.GotPreferences({ seq, data })),
      Effect.catch((failure) => Effect.succeed(Message.FailedPreferences({ seq, failure }))),
    ),
  );

const cmdLoadNotificationPrefs = (seq: number) =>
  cmd(
    Message,
    "Account.LoadNotificationPrefs",
    request(
      (c) => c.notifications.getPreferences(),
      (data): Message => Message.GotNotificationPrefs({ seq, data }),
      (failure): Message => Message.FailedNotificationPrefs({ seq, failure }),
    ),
  );

const cmdSaveNotificationPref = (
  toggle: Toggle,
  payload: typeof NotificationPreferencesPatch.Type,
) =>
  cmd(
    Message,
    "Account.SaveNotificationPref",
    queuedWrite(
      "notifications.updatePreferences",
      { payload },
      {
        confirmed: (data): Message => Message.SavedNotificationPrefs({ data }),
        queued: (edit): Message => Message.QueuedNotificationPrefs({ edit }),
        failed: (failure): Message => Message.FailedSaveNotificationPref({ ...toggle, failure }),
      },
    ),
  );

/** Saves time zone, quiet hours or a cadence; a failure restores `previous`. */
const cmdSaveNotificationSettings = (
  previous: typeof NotificationPreferences.Type,
  payload: typeof NotificationPreferencesPatch.Type,
) =>
  cmd(
    Message,
    "Account.SaveNotificationSettings",
    queuedWrite(
      "notifications.updatePreferences",
      { payload },
      {
        confirmed: (data): Message => Message.SavedNotificationPrefs({ data }),
        queued: (edit): Message => Message.QueuedNotificationPrefs({ edit }),
        failed: (failure): Message =>
          Message.FailedSaveNotificationSettings({ previous, payload, failure }),
      },
    ),
  );

const cmdLoadPushStatus = (seq: number) =>
  cmd(
    Message,
    "Account.LoadPushStatus",
    request(
      (c) => c.notifications.vapidPublicKey(),
      (data): Message => Message.GotPushStatus({ seq, data }),
      (failure): Message => Message.FailedPushStatus({ seq, failure }),
    ),
  );

const cmdLoadPushDevices = (seq: number) =>
  cmd(
    Message,
    "Account.LoadPushDevices",
    request(
      (c) => c.notifications.listPushDevices(),
      (data): Message => Message.GotPushDevices({ seq, data }),
      (failure): Message => Message.FailedPushDevices({ seq, failure }),
    ),
  );

const cmdTestPush = (id: PushDeviceId) =>
  cmd(
    Message,
    "Account.TestPush",
    request(
      (c) => c.notifications.testPushDevice({ params: { id } }),
      ({ sent }): Message => Message.TestedPush({ id, sent }),
      (failure): Message => Message.FailedPushAction({ failure }),
    ),
  );

const ENROLL_ISSUES = { Unsupported: "unsupported", Denied: "denied", Failed: "failed" } as const;

const cmdEnrollPush = (publicKey: string) =>
  cmd(
    Message,
    "Account.EnrollPush",
    Effect.flatMap(enrollWebPush(publicKey), (enrollment) =>
      enrollment._tag === "Subscribed"
        ? request(
            (c) =>
              c.notifications.registerPushDevice({
                headers: { "x-kvitbit-push-intent": "user" },
                payload: {
                  platform: "web_push",
                  token: enrollment.token,
                  deviceLabel: enrollment.deviceLabel,
                },
              }),
            (device): Message => Message.EnrolledPushDevice({ device }),
            (failure): Message => Message.FailedPushEnroll({ failure }),
          )
        : Effect.succeed<Message>(
            Message.BlockedPushEnroll({ issue: ENROLL_ISSUES[enrollment._tag] }),
          ),
    ),
  );

const cmdRemovePushDevice = (id: PushDeviceId) =>
  cmd(
    Message,
    "Account.RemovePushDevice",
    request(
      (c) =>
        c.notifications.revokePushDevice({
          headers: { "x-kvitbit-push-intent": "user" },
          params: { id },
        }),
      (): Message => Message.RemovedPushDevice({ id }),
      (failure): Message => Message.FailedPushAction({ failure }),
    ),
  );

const toThemeSource = (choice: ThemeChoice): ThemeSource =>
  choice._tag === "Preset" ? { _tag: "Preset", id: choice.id } : { _tag: "Seed", seed: choice.hex };

const fromThemeSource = (source: ThemeSource | null, fallback: ThemeChoice): ThemeChoice => {
  if (source === null) return fallback;
  if (source._tag === "Preset") return { _tag: "Preset", id: source.id };
  if (source._tag === "Seed") return { _tag: "Seed", hex: source.seed };
  return fallback;
};

const prefsFromAccount = (data: AccountPreferences, current: Prefs): Prefs => ({
  ...current,
  locale: data.locale ?? current.locale,
  mode: data.theme.mode,
  style: data.theme.style,
  contrast: data.theme.contrast,
  theme: fromThemeSource(data.theme.source, current.theme),
});

const cmdAutosavePreferences = (
  prefs: Prefs,
  revision: number,
  seq: number,
): PageCommand<Message> => {
  const payload: AccountPreferencesPatch = {
    locale: prefs.locale,
    theme: {
      mode: prefs.mode,
      style: prefs.style,
      contrast: prefs.contrast,
      dynamicColor: false,
      source: toThemeSource(prefs.theme),
    },
  };
  return cmd(
    Message,
    "Account.AutosavePreferences",
    queuedWrite(
      "account.updatePreferences",
      { expectedRevision: revision, payload },
      autosaveHandlers({
        confirmed: (data): Message => Message.AppearanceAutosaveConfirmed({ seq, data }),
        settled: (outcome): Message => Message.AppearanceAutosaveSettled({ seq, outcome }),
      }),
    ),
  );
};

const cmdAutosaveProfile = (name: string, seq: number): PageCommand<Message> =>
  cmd(
    Message,
    "Account.AutosaveProfile",
    authFetch(
      "/update-user",
      { method: "POST", body: { name } },
      (): Message => Message.ProfileAutosaveSettled({ seq, outcome: { _tag: "Confirmed" } }),
      (failure): Message =>
        Message.ProfileAutosaveSettled({ seq, outcome: autosaveFailure(failure) }),
    ),
  );

const PREFERENCES = "account.updatePreferences";

const isPreferencesEdit = (edit: PendingEdit): boolean => edit.kind === PREFERENCES;

const cmdSavePreferences = (prefs: Prefs, revision: number, known: ReadonlyArray<PendingEdit>) => {
  const payload: AccountPreferencesPatch = {
    locale: prefs.locale,
    theme: {
      mode: prefs.mode,
      style: prefs.style,
      contrast: prefs.contrast,
      dynamicColor: false,
      source: toThemeSource(prefs.theme),
    },
  };
  return cmd(
    Message,
    "Account.SavePreferences",
    saveUnlessPending({
      scope: { _tag: "Account" },
      kind: "account.updatePreferences",
      known,
      blocked: (pending): Message =>
        Message.BlockedPreferences({ pending: Arr.filter(pending, isPreferencesEdit) }),
      save: queuedWrite(
        "account.updatePreferences",
        { expectedRevision: revision, payload },
        {
          confirmed: (data): Message => Message.SavedPreferences({ data }),
          queued: (edit): Message => Message.QueuedPreferences({ edit }),
          failed: (failure): Message => Message.FailedSavePreferences({ failure }),
        },
      ),
    }),
  );
};

// Queued edits outlive the page instance, so a fresh visit reads them back from the outbox.
const cmdLoadPendingPreferences = (seq: number) =>
  cmd(
    Message,
    "Account.LoadPendingPreferences",
    Effect.flatMap(LocalStore, (store) => store.outbox({ _tag: "Account" })).pipe(
      Effect.map((intents) =>
        Message.GotPendingPreferences({
          seq,
          pending: Arr.filter(pendingEdits(intents), isPreferencesEdit),
        }),
      ),
      Effect.orElseSucceed(() => Message.GotPendingPreferences({ seq, pending: null })),
    ),
  );

const decodeAccounts = Schema.decodeUnknownOption(
  Schema.Array(Schema.Struct({ providerId: Schema.String, id: Schema.optionalKey(Schema.String) })),
);
const decodePasskeys = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
      createdAt: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
      deviceType: Schema.String,
    }),
  ),
);
const decodeCurrentSession = Schema.decodeUnknownOption(
  Schema.Struct({ session: Schema.Struct({ id: Schema.String }) }),
);
const decodeSessions = Schema.decodeUnknownOption(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      token: Schema.String,
      userAgent: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
      ipAddress: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
      updatedAt: Schema.String,
    }),
  ),
);

const invalidAuthResponse = (path: string): Failure =>
  failureFromUnknown(new Error(`Unexpected response from ${path}`));

const cmdLoadAccounts = (seq: number) =>
  cmd(
    Message,
    "Account.LoadAccounts",
    authFetch(
      "/list-accounts",
      { method: "GET" },
      (json): Message => {
        const accounts = decodeAccounts(json);
        return Option.isSome(accounts)
          ? Message.GotAccounts({
              seq,
              oauthAccounts: Arr.filterMap(accounts.value, (account) =>
                isOAuthProvider(account.providerId) && account.id !== undefined
                  ? Result.succeed({ provider: account.providerId, id: account.id })
                  : Result.failVoid,
              ),
              hasPassword: Arr.some(
                accounts.value,
                (account) => account.providerId === "credential",
              ),
            })
          : Message.FailedAccounts({ seq, failure: invalidAuthResponse("/list-accounts") });
      },
      (failure): Message => Message.FailedAccounts({ seq, failure }),
    ),
  );

const cmdLoadPasskeys = (seq: number, locale: Locale) =>
  cmd(
    Message,
    "Account.LoadPasskeys",
    authFetch(
      "/passkey/list-user-passkeys",
      { method: "GET" },
      (json): Message => {
        const passkeys = decodePasskeys(json);
        return Option.isSome(passkeys)
          ? Message.GotPasskeys({
              seq,
              items: Arr.map(passkeys.value, (passkey) => ({
                ...passkey,
                name:
                  Str.trim(passkey.name ?? "") || sCopy(locale, "account.security.unnamedPasskey"),
                createdAt: passkey.createdAt ?? "",
              })),
            })
          : Message.FailedPasskeys({
              seq,
              failure: invalidAuthResponse("/passkey/list-user-passkeys"),
            });
      },
      (failure): Message => Message.FailedPasskeys({ seq, failure }),
    ),
  );

const cmdAddPasskey = (name: string) =>
  cmd(
    Message,
    "Account.AddPasskey",
    performPasskeyRegistration(name).pipe(
      Effect.map(
        (res): Message =>
          res.supported
            ? Message.AddedPasskey()
            : Message.FailedAddPasskey({
                failure: {
                  tag: "Invalid",
                  surface: "inline",
                  text: { key: "auth.passkey.unsupported" },
                  issues: [],
                  retryable: false,
                  staleRevision: false,
                  freshBotProof: false,
                  requestId: null,
                },
              }),
      ),
      Effect.catchTag("PasskeyCancelled", () => Effect.succeed(Message.CancelledAddPasskey())),
      Effect.catch((e) =>
        Effect.succeed<Message>(Message.FailedAddPasskey({ failure: failureFromUnknown(e) })),
      ),
    ),
  );

const cmdRenamePasskey = (id: string, name: string, seq: number) =>
  cmd(
    Message,
    "Account.RenamePasskey",
    authFetch(
      "/passkey/update-passkey",
      { method: "POST", body: { id, name } },
      (): Message => Message.RenamedPasskey({ id, name, seq }),
      (failure): Message => Message.FailedRenamePasskey({ id, seq, failure }),
    ),
  );

const cmdDeletePasskey = (id: string) =>
  cmd(
    Message,
    "Account.DeletePasskey",
    authFetch(
      "/passkey/delete-passkey",
      { method: "POST", body: { id } },
      (): Message => Message.RemovedPasskey({ id }),
      (failure): Message => Message.FailedRemovePasskey({ failure }),
    ),
  );

const cmdUpdateProfile = (name: string) =>
  cmd(
    Message,
    "Account.UpdateProfile",
    authFetch(
      "/update-user",
      { method: "POST", body: { name } },
      (): Message => Message.SavedProfile(),
      (failure): Message => Message.FailedAction({ failure }),
    ),
  );

const cmdChangeEmail = (newEmail: string) =>
  cmd(
    Message,
    "Account.ChangeEmail",
    authFetch(
      "/change-email",
      { method: "POST", body: { newEmail } },
      (): Message => Message.SentEmailChange({ email: newEmail }),
      (failure): Message => Message.FailedAction({ failure }),
    ),
  );

const cmdChangePassword = (
  currentPassword: string,
  newPassword: string,
  revokeOtherSessions: boolean,
) =>
  cmd(
    Message,
    "Account.ChangePassword",
    authFetch(
      "/change-password",
      { method: "POST", body: { currentPassword, newPassword, revokeOtherSessions } },
      (): Message => Message.ChangedPasswordOk(),
      (failure): Message => Message.FailedAction({ failure }),
    ),
  );

const cmdLoadSessions = (seq: number, unknownDevice: string) =>
  cmd(
    Message,
    "Account.LoadSessions",
    authFetch(
      "/get-session",
      { method: "GET" },
      (json) => {
        const current = decodeCurrentSession(json);
        return Option.isSome(current)
          ? { _tag: "Current" as const, id: current.value.session.id }
          : Message.FailedSessions({ seq, failure: invalidAuthResponse("/get-session") });
      },
      (failure) => Message.FailedSessions({ seq, failure }),
    ).pipe(
      Effect.andThen((current) => {
        if (current._tag === "FailedSessions") return Effect.succeed(current);
        return authFetch(
          "/list-sessions",
          { method: "GET" },
          (json): Message => {
            const sessions = decodeSessions(json);
            if (Option.isNone(sessions) || !Arr.some(sessions.value, (s) => s.id === current.id)) {
              return Message.FailedSessions({
                seq,
                failure: invalidAuthResponse("/list-sessions"),
              });
            }
            return Message.GotSessions({
              seq,
              items: Arr.map(sessions.value, (session) => ({
                ...session,
                userAgent: Str.trim(session.userAgent ?? "") || unknownDevice,
                ipAddress: session.ipAddress ?? null,
                current: session.id === current.id,
              })),
            });
          },
          (failure): Message => Message.FailedSessions({ seq, failure }),
        );
      }),
    ),
  );

const cmdRevokeSession = (id: string, token: string) =>
  cmd(
    Message,
    "Account.RevokeSession",
    authFetch(
      "/revoke-session",
      { method: "POST", body: { token } },
      (): Message => Message.RevokedSession({ id }),
      (failure): Message => Message.FailedAction({ failure }),
    ),
  );

const cmdRevokeOtherSessions = () =>
  cmd(
    Message,
    "Account.RevokeOtherSessions",
    authFetch(
      "/revoke-other-sessions",
      { method: "POST", body: {} },
      (): Message => Message.RevokedOtherSessions(),
      (failure): Message => Message.FailedAction({ failure }),
    ),
  );

const cmdDeleteAccount = () =>
  cmd(
    Message,
    "Account.DeleteAccount",
    authFetch(
      "/delete-user",
      { method: "POST", body: {} },
      (): Message => Message.DeletedAccount(),
      (failure): Message => Message.FailedAction({ failure }),
    ),
  );

// --- Init ---------------------------------------------------------------------------------------

const initialAccountModel = (route: Route, ctx: PageContext): Model => {
  const userName = ctx.session._tag === "SignedIn" ? ctx.session.user.name : "";
  const seedInput = ctx.prefs.theme._tag === "Seed" ? ctx.prefs.theme.hex : "";
  return {
    route,
    preferences: Remote.idle,
    notifications: Remote.idle,
    quietHoursInvalid: false,
    profile: {
      name: userName,
      newEmail: "",
      savingProfile: false,
      savingEmail: false,
      emailSentTo: null,
      autosave: Autosave.init(),
    },
    appearance: {
      seedInput,
      seedError: null,
      saving: false,
      dirty: false,
      reloading: false,
      autosave: Autosave.init(),
    },
    security: {
      passkeys: Remote.idle,
      newPasskeyName: "",
      addingPasskey: false,
      renamingId: null,
      renameValue: "",
      renameAutosave: Autosave.init("blurOnly"),
      removePasskey: closedRemovePasskey,
      currentPassword: "",
      newPassword: "",
      confirmPassword: "",
      signOutOthers: true,
      passwordError: null,
      savingPassword: false,
      hasPassword: Remote.idle,
      oauthProviders: [],
      oauthAccounts: [],
      oauthBusyProvider: null,
      oauthError: null,
    },
    sessions: {
      list: Remote.idle,
      revoking: idleRevokeSession,
    },
    push: {
      status: Remote.idle,
      devices: Remote.idle,
      busyId: null,
      notice: null,
      enrolling: false,
      enrollIssue: null,
    },
    personalWebhooks: initialPersonalWebhooks,
    danger: {
      confirmText: "",
      deleting: false,
    },
    actionFailure: null,
    pending: [],
    pendingSeq: 0,
  };
};

const loadNotificationPrefs = (model: Model): PageReturn<Model, Message> => {
  const notifications = Remote.load(model.notifications);
  const status = Remote.load(model.push.status);
  const devices = Remote.load(model.push.devices);
  const personal = loadPersonalWebhooks(model.personalWebhooks);
  return {
    model: {
      ...model,
      notifications,
      push: { ...model.push, status, devices },
      personalWebhooks: personal.state,
    },
    commands: [
      cmdLoadNotificationPrefs(Remote.seqOf(notifications)),
      cmdLoadPushStatus(Remote.seqOf(status)),
      cmdLoadPushDevices(Remote.seqOf(devices)),
      ...liftPersonalWebhooks({
        commands: [personal.command],
        wrap: (message) => Message.PersonalWebhooks({ message }),
      }),
    ],
  };
};

export const init: {
  (ctx: PageContext): (route: Route) => PageReturn<Model, Message>;
  (route: Route, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(2, (route: Route, ctx: PageContext): PageReturn<Model, Message> => {
  const model = initialAccountModel(route, ctx);
  if (route.tab === "profile" || route.tab === "appearance") {
    const preferences = Remote.load(model.preferences);
    return {
      model: { ...model, preferences, pendingSeq: 1 },
      commands: [cmdLoadPreferences(Remote.seqOf(preferences)), cmdLoadPendingPreferences(1)],
    };
  }
  if (route.tab === "notifications") return loadNotificationPrefs(model);
  if (route.tab === "security") {
    const passkeys = Remote.load(model.security.passkeys);
    const hasPassword = Remote.load(model.security.hasPassword);
    return {
      model: { ...model, security: { ...model.security, passkeys, hasPassword } },
      commands: [
        cmdLoadPasskeys(Remote.seqOf(passkeys), ctx.locale),
        cmdLoadAccounts(Remote.seqOf(hasPassword)),
        cmd(Message, "Account.OAuthConfig", loadOAuthSignIn(Message.GotOAuthConfig)),
      ],
    };
  }
  if (route.tab === "sessions") {
    const list = Remote.load(model.sessions.list);
    return {
      model: { ...model, sessions: { ...model.sessions, list } },
      commands: [
        cmdLoadSessions(Remote.seqOf(list), sCopy(ctx.locale, "account.sessions.unknownDevice")),
      ],
    };
  }
  return { model, commands: [] };
});

// --- Update -------------------------------------------------------------------------------------

const canRemovePasskey = (security: Model["security"], id: string): boolean =>
  !(security.removePasskey._tag === "Confirming" && security.removePasskey.busy) &&
  security.passkeys._tag === "Loaded" &&
  Arr.some(security.passkeys.data, (passkey) => passkey.id === id) &&
  security.hasPassword._tag === "Loaded" &&
  (security.hasPassword.data ||
    Arr.some(security.oauthAccounts, (entry) =>
      Arr.contains(security.oauthProviders, entry.provider),
    ) ||
    security.passkeys.data.length > 1);

// A save before the first read would guess the revision, and a queued intent would then go
// Stale on drain; the save waits for confirmed preferences instead.
const confirmedRevision = (model: Model): number | undefined =>
  Remote.dataOf(model.preferences)?.revision;

/** Re-reads the queued edits after a save settles; older reads in flight are then dropped. */
const rereadPending = (model: Model): PageReturn<Model, Message> => ({
  model: { ...model, pendingSeq: model.pendingSeq + 1 },
  commands: [cmdLoadPendingPreferences(model.pendingSeq + 1)],
});

// A 412 means another device changed the preferences: reload them so the next save can win.
const reloadStalePreferences = (model: Model, failure: Failure): PageReturn<Model, Message> => {
  if (!failure.staleRevision) return { model };
  const preferences = Remote.load(model.preferences);
  return {
    model: { ...model, preferences },
    commands: [cmdLoadPreferences(Remote.seqOf(preferences), "serverOnly")],
  };
};

type UpdateHandlers = MessageHandlers<Message, PageReturn<Model, Message>>;

const appearanceAutosaveHandlers = (model: Model, ctx: PageContext) =>
  ({
    AppearanceAutosaveDue: ({ seq }) => {
      const revision = confirmedRevision(model);
      if (revision === undefined) return { model };
      const step = Autosave.due(
        model.appearance.autosave,
        seq,
        appearanceGate(model, model.pending),
      );
      return {
        model: { ...model, appearance: { ...model.appearance, autosave: step.state } },
        commands: autosaveCommands(step.directive, appearanceAutosaveRun(ctx.prefs, revision)),
      };
    },
    AppearanceAutosaveConfirmed: ({ seq, data }) => {
      const step = Autosave.settle(
        model.appearance.autosave,
        seq,
        { _tag: "Confirmed" },
        appearanceGate(model, model.pending),
      );
      const nextModel: Model = {
        ...model,
        preferences: { _tag: "Loaded", seq: Remote.seqOf(model.preferences) + 1, data },
        appearance: { ...model.appearance, saving: false, dirty: false, autosave: step.state },
      };
      return {
        model: nextModel,
        commands: [
          ...autosaveCommands(step.directive, appearanceAutosaveRun(ctx.prefs, data.revision)),
        ],
      };
    },
    AppearanceAutosaveSettled: ({ seq, outcome }) => {
      const revision = confirmedRevision(model);
      const step = Autosave.settle(
        model.appearance.autosave,
        seq,
        outcome,
        appearanceGate(model, model.pending),
      );
      return {
        model: {
          ...model,
          appearance: { ...model.appearance, saving: false, autosave: step.state },
        },
        commands:
          revision === undefined
            ? []
            : autosaveCommands(step.directive, appearanceAutosaveRun(ctx.prefs, revision)),
      };
    },
    ClickedRetryAppearanceAutosave: () => {
      const revision = confirmedRevision(model);
      if (revision === undefined) return { model };
      const step = Autosave.retry(model.appearance.autosave, appearanceGate(model, model.pending));
      return {
        model: { ...model, appearance: { ...model.appearance, autosave: step.state } },
        commands: autosaveCommands(step.directive, appearanceAutosaveRun(ctx.prefs, revision)),
      };
    },
    ClickedReloadAppearanceAutosave: () => {
      const preferences = Remote.load(model.preferences);
      return {
        model: {
          ...model,
          preferences,
          appearance: {
            ...model.appearance,
            reloading: true,
            autosave: Autosave.reloaded(model.appearance.autosave),
          },
        },
        commands: [cmdLoadPreferences(Remote.seqOf(preferences), "serverOnly")],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const gotPreferences = (
  model: Model,
  ctx: PageContext,
  seq: number,
  data: AccountPreferences,
): PageReturn<Model, Message> => {
  const nextPrefs = Remote.succeed(model.preferences, seq, data);
  if (nextPrefs === model.preferences) return { model };
  const nextModel: Model = {
    ...model,
    preferences: nextPrefs,
    appearance: { ...model.appearance, reloading: false },
  };
  if (model.appearance.reloading) {
    const serverPrefs = prefsFromAccount(data, ctx.prefs);
    const seedInput =
      serverPrefs.theme._tag === "Seed" ? serverPrefs.theme.hex : nextModel.appearance.seedInput;
    return {
      model: {
        ...nextModel,
        appearance: { ...nextModel.appearance, seedInput, seedError: null, dirty: false },
      },
      outMessage: Intent_.setPrefs(serverPrefs),
    };
  }
  if (model.appearance.autosave.status._tag === "Dirty") {
    const step = Autosave.flush(
      model.appearance.autosave,
      appearanceGate(nextModel, nextModel.pending),
    );
    return {
      model: { ...nextModel, appearance: { ...nextModel.appearance, autosave: step.state } },
      commands: autosaveCommands(step.directive, appearanceAutosaveRun(ctx.prefs, data.revision)),
    };
  }
  return { model: nextModel };
};

const preferencesHandlers = (model: Model, ctx: PageContext) =>
  ({
    GotPreferences: ({ seq, data }) => gotPreferences(model, ctx, seq, data),
    FailedPreferences: ({ seq, failure }) => ({
      model: {
        ...model,
        preferences: Remote.fail(model.preferences, seq, failure),
        appearance: { ...model.appearance, reloading: false },
      },
    }),
    ClickedSaveAppearance: () => {
      const revision = confirmedRevision(model);
      if (revision === undefined) return { model };
      return {
        model: {
          ...model,
          appearance: { ...model.appearance, saving: true },
          actionFailure: null,
        },
        commands: [cmdSavePreferences(ctx.prefs, revision, model.pending)],
      };
    },
    SavedPreferences: ({ data }) => ({
      ...rereadPending({
        ...model,
        preferences: { _tag: "Loaded", seq: Remote.seqOf(model.preferences) + 1, data },
        appearance: { ...model.appearance, saving: false, dirty: false },
      }),
      outMessage: Intent_.toast(sCopy(ctx.locale, "account.appearance.saved")),
    }),
    QueuedPreferences: ({ edit }) => ({
      ...rereadPending({
        ...model,
        appearance: { ...model.appearance, saving: false, dirty: false },
        pending: [...model.pending, edit],
      }),
      outMessage: Intent_.toast(pendingLabels(ctx.locale).label),
    }),
    // The applied prefs stay as the user set them and stay marked unsaved for the next Save.
    BlockedPreferences: ({ pending }) => ({
      model: {
        ...model,
        appearance: { ...model.appearance, saving: false, dirty: true },
        pending,
        pendingSeq: model.pendingSeq + 1,
      },
      outMessage: Intent_.toast(
        sCopy(ctx.locale, blockedNotice(pending, PREFERENCES) ?? "pending.saveBlocked"),
      ),
    }),
    FailedSavePreferences: ({ failure }) =>
      reloadStalePreferences(
        { ...model, appearance: { ...model.appearance, saving: false }, actionFailure: failure },
        failure,
      ),
    GotPendingPreferences: ({ seq, pending }) => {
      if (seq !== model.pendingSeq || pending === null) return { model };
      const revision = confirmedRevision(model);
      const step = Autosave.pendingChanged(
        model.appearance.autosave,
        appearanceGate(model, pending),
      );
      const nextModel: Model = {
        ...model,
        pending,
        appearance: { ...model.appearance, autosave: step.state },
      };
      return {
        model: nextModel,
        commands:
          revision === undefined
            ? []
            : autosaveCommands(step.directive, appearanceAutosaveRun(ctx.prefs, revision)),
      };
    },
    ...appearanceAutosaveHandlers(model, ctx),
  }) satisfies Partial<UpdateHandlers>;

/** Replaces loaded preferences in place; a toggle before the first load does nothing. */
const mapNotificationPrefs = (
  model: Model,
  f: (data: typeof NotificationPreferences.Type) => typeof NotificationPreferences.Type,
): Model =>
  model.notifications._tag === "Loaded"
    ? { ...model, notifications: { ...model.notifications, data: f(model.notifications.data) } }
    : model;

const notificationHandlers = (model: Model) =>
  ({
    GotNotificationPrefs: ({ seq, data }) => ({
      model: { ...model, notifications: Remote.succeed(model.notifications, seq, data) },
    }),
    FailedNotificationPrefs: ({ seq, failure }) => ({
      model: { ...model, notifications: Remote.fail(model.notifications, seq, failure) },
    }),
    ToggledNotificationPref: (toggle) => {
      const data = Remote.dataOf(model.notifications);
      const patch = data === undefined ? Option.none() : patchFor({ data, toggle });
      if (Option.isNone(patch)) return { model };
      return {
        model: {
          ...mapNotificationPrefs(model, (d) => withToggle({ data: d, toggle })),
          actionFailure: null,
        },
        commands: [cmdSaveNotificationPref(toggle, patch.value)],
      };
    },
    SavedNotificationPrefs: ({ data }) => ({ model: mapNotificationPrefs(model, () => data) }),
    QueuedNotificationPrefs: () => ({ model }),
    FailedSaveNotificationPref: ({ failure, ...toggle }) => ({
      model: {
        ...mapNotificationPrefs(model, (d) =>
          withToggle({ data: d, toggle: { ...toggle, enabled: !toggle.enabled } }),
        ),
        actionFailure: failure,
      },
    }),
  }) satisfies Partial<UpdateHandlers>;

/** Applies `next` optimistically and saves `payload`; does nothing before the first load. */
const saveSettings = (
  model: Model,
  next: (data: typeof NotificationPreferences.Type) => typeof NotificationPreferences.Type,
  payload: typeof NotificationPreferencesPatch.Type,
): PageReturn<Model, Message> => {
  const data = Remote.dataOf(model.notifications);
  if (data === undefined || model.notifications._tag !== "Loaded") return { model };
  return {
    model: { ...mapNotificationPrefs(model, next), actionFailure: null },
    commands: [cmdSaveNotificationSettings(data, payload)],
  };
};

const notificationSettingsHandlers = (model: Model) =>
  ({
    ChangedDigest: ({ topic, mode }) => {
      const data = Remote.dataOf(model.notifications);
      return data === undefined
        ? { model }
        : saveSettings(
            model,
            (d) => withDigest({ data: d, topic, mode }),
            ViewModels.digestPatch({ prefs: data, topic, mode }),
          );
    },
    ChangedTimeZone: ({ timeZone }) =>
      saveSettings(model, (d) => ({ ...d, timeZone }), { timeZone }),
    ChangedQuietHours: (quiet) => {
      const quietHours = { enabled: quiet.enabled, start: quiet.start, end: quiet.end };
      const checked = ViewModels.quietHoursPatch(quietHours);
      if (!checked.ok) return { model: { ...model, quietHoursInvalid: true } };
      return saveSettings(
        { ...model, quietHoursInvalid: false },
        (d) => ({ ...d, quietHours }),
        checked.patch,
      );
    },
    FailedSaveNotificationSettings: ({ previous, payload, failure }) => ({
      model: {
        ...mapNotificationPrefs(model, (data) => revertSettings({ data, previous, payload })),
        actionFailure: failure,
      },
    }),
  }) satisfies Partial<UpdateHandlers>;

const withPush = (model: Model, push: Partial<Model["push"]>): Model => ({
  ...model,
  push: { ...model.push, ...push },
});

const pushHandlers = (model: Model) =>
  ({
    GotPushStatus: ({ seq, data }) => ({
      model: withPush(model, { status: Remote.succeed(model.push.status, seq, data) }),
    }),
    FailedPushStatus: ({ seq, failure }) => ({
      model: withPush(model, { status: Remote.fail(model.push.status, seq, failure) }),
    }),
    GotPushDevices: ({ seq, data }) => ({
      model: withPush(model, { devices: Remote.succeed(model.push.devices, seq, data) }),
    }),
    FailedPushDevices: ({ seq, failure }) => ({
      model: withPush(model, { devices: Remote.fail(model.push.devices, seq, failure) }),
    }),
    ClickedTestPush: ({ id }) =>
      model.push.busyId === null
        ? {
            model: { ...withPush(model, { busyId: id, notice: null }), actionFailure: null },
            commands: [cmdTestPush(id)],
          }
        : { model },
    TestedPush: ({ id, sent }) => ({
      model: withPush(model, { busyId: null, notice: { id, sent } }),
    }),
    ClickedRemovePushDevice: ({ id }) =>
      model.push.busyId === null
        ? {
            model: { ...withPush(model, { busyId: id, notice: null }), actionFailure: null },
            commands: [cmdRemovePushDevice(id)],
          }
        : { model },
    RemovedPushDevice: ({ id }) => {
      const devices = model.push.devices;
      return {
        model: withPush(model, {
          busyId: null,
          devices:
            devices._tag === "Loaded"
              ? {
                  ...devices,
                  data: { devices: Arr.filter(devices.data.devices, (d) => d.id !== id) },
                }
              : devices,
        }),
      };
    },
    FailedPushAction: ({ failure }) => ({
      model: { ...withPush(model, { busyId: null }), actionFailure: failure },
    }),
    ...enrollHandlers(model),
  }) satisfies Partial<UpdateHandlers>;

/** Replaces the device with the same id (a re-enrolled browser) or appends it. */
const withDevice = (model: Model, device: PushDeviceView): Model["push"]["devices"] => {
  const devices = model.push.devices;
  return devices._tag === "Loaded"
    ? {
        ...devices,
        data: {
          devices: [...Arr.filter(devices.data.devices, (d) => d.id !== device.id), device],
        },
      }
    : devices;
};

const enrollHandlers = (model: Model) =>
  ({
    ClickedEnrollPush: () => {
      const publicKey = Remote.dataOf(model.push.status)?.publicKey ?? null;
      return model.push.enrolling || model.push.busyId !== null || publicKey === null
        ? { model }
        : {
            model: {
              ...withPush(model, { enrolling: true, enrollIssue: null, notice: null }),
              actionFailure: null,
            },
            commands: [cmdEnrollPush(publicKey)],
          };
    },
    EnrolledPushDevice: ({ device }) => ({
      model: withPush(model, { enrolling: false, devices: withDevice(model, device) }),
    }),
    BlockedPushEnroll: ({ issue }) => ({
      model: withPush(model, { enrolling: false, enrollIssue: issue }),
    }),
    FailedPushEnroll: ({ failure }) => ({
      model: { ...withPush(model, { enrolling: false }), actionFailure: failure },
    }),
  }) satisfies Partial<UpdateHandlers>;

const profileHandlers = (model: Model, ctx: PageContext, t: ReturnType<typeof translator>) =>
  ({
    ChangedName: ({ value }) =>
      applyProfileAutosave(model, value, Autosave.edit(model.profile.autosave, "text")),
    ProfileAutosaveDue: ({ seq }) =>
      applyProfileAutosave(
        model,
        model.profile.name,
        Autosave.due(model.profile.autosave, seq, profileGate(model.profile.name)),
      ),
    BlurredProfileName: () =>
      applyProfileAutosave(
        model,
        model.profile.name,
        Autosave.flush(model.profile.autosave, profileGate(model.profile.name)),
      ),
    ProfileAutosaveSettled: ({ seq, outcome }) =>
      applyProfileAutosave(
        model,
        model.profile.name,
        Autosave.settle(model.profile.autosave, seq, outcome, profileGate(model.profile.name)),
        outcome._tag === "Confirmed" ? Intent_.reloadSession() : undefined,
      ),
    ClickedRetryProfileAutosave: () =>
      applyProfileAutosave(
        model,
        model.profile.name,
        Autosave.retry(model.profile.autosave, profileGate(model.profile.name)),
      ),
    ChangedLocale: ({ locale }) => {
      // The language applies at once and has no Save of its own, so while an earlier edit waits
      // it is refused before applying; the re-read lets a retry go through once that edit synced.
      const notice = blockedNotice(model.pending, PREFERENCES);
      if (notice !== undefined) {
        return { ...rereadPending(model), outMessage: Intent_.toast(sCopy(ctx.locale, notice)) };
      }
      const nextPrefs: Prefs = { ...ctx.prefs, locale };
      const revision = confirmedRevision(model);
      return {
        model,
        commands:
          revision === undefined ? [] : [cmdSavePreferences(nextPrefs, revision, model.pending)],
        outMessage: Intent_.setPrefs(nextPrefs),
      };
    },
    ...profileSaveAndEmailHandlers(model, t),
  }) satisfies Partial<UpdateHandlers>;

const profileSaveAndEmailHandlers = (model: Model, t: ReturnType<typeof translator>) =>
  ({
    ClickedSaveProfile: () => {
      const trimmed = Str.trim(model.profile.name);
      if (trimmed === "") return { model };
      return {
        model: {
          ...model,
          profile: { ...model.profile, savingProfile: true },
          actionFailure: null,
        },
        commands: [cmdUpdateProfile(trimmed)],
      };
    },
    SavedProfile: () => ({
      model: { ...model, profile: { ...model.profile, savingProfile: false } },
      outMessage: Intent_.reloadSession(),
    }),
    ChangedNewEmail: ({ value }) => ({
      model: { ...model, profile: { ...model.profile, newEmail: value } },
    }),
    ClickedChangeEmail: () => {
      const trimmed = Str.trim(model.profile.newEmail);
      if (!Str.includes("@")(trimmed)) return { model };
      return {
        model: {
          ...model,
          profile: { ...model.profile, savingEmail: true },
          actionFailure: null,
        },
        commands: [cmdChangeEmail(trimmed)],
      };
    },
    SentEmailChange: ({ email }) => ({
      model: {
        ...model,
        profile: { ...model.profile, savingEmail: false, newEmail: "", emailSentTo: email },
      },
      outMessage: Intent_.toast(t.t("account.profile.emailChangeSent", { email })),
    }),
  }) satisfies Partial<UpdateHandlers>;

const applyProfileAutosave = (
  model: Model,
  name: string,
  step: {
    readonly state: Model["profile"]["autosave"];
    readonly directive: ReturnType<typeof Autosave.edit>["directive"];
  },
  outMessage?: ReturnType<typeof Intent_.reloadSession>,
) => ({
  model: { ...model, profile: { ...model.profile, name, autosave: step.state } },
  commands: autosaveCommands(step.directive, profileAutosaveRun(name)),
  outMessage,
});

const appearanceGate = (model: Model, pending: ReadonlyArray<PendingEdit>) =>
  autosaveGate({
    valid: confirmedRevision(model) !== undefined,
    pending,
    target: { _tag: "Kinds", kinds: [PREFERENCES] },
  });

const appearanceAutosaveRun = (prefs: Prefs, revision: number) => ({
  timer: "AccountAppearanceAutosaveDebounce",
  due: (seq: number): Message => Message.AppearanceAutosaveDue({ seq }),
  write: (seq: number): PageCommand<Message> => cmdAutosavePreferences(prefs, revision, seq),
});

const profileGate = (name: string) =>
  autosaveGate({
    valid: Str.trim(name) !== "",
    pending: [],
    target: { _tag: "Kinds", kinds: [] },
  });

const profileAutosaveRun = (name: string) => ({
  timer: "AccountProfileAutosaveDebounce",
  due: (seq: number): Message => Message.ProfileAutosaveDue({ seq }),
  write: (seq: number): PageCommand<Message> => cmdAutosaveProfile(Str.trim(name), seq),
});

const editAppearance = (
  model: Model,
  nextPrefs: Prefs,
  patch: Partial<Model["appearance"]> = {},
): PageReturn<Model, Message> => {
  const revision = confirmedRevision(model);
  const step = Autosave.edit(model.appearance.autosave, "discrete");
  return {
    model: {
      ...model,
      appearance: { ...model.appearance, ...patch, dirty: true, autosave: step.state },
    },
    commands:
      revision === undefined
        ? []
        : autosaveCommands(step.directive, appearanceAutosaveRun(nextPrefs, revision)),
    outMessage: Intent_.setPrefs(nextPrefs),
  };
};

const appearanceHandlers = (model: Model, ctx: PageContext) =>
  ({
    SelectedPreset: ({ preset }) =>
      editAppearance(
        model,
        { ...ctx.prefs, theme: { _tag: "Preset", id: preset } },
        { seedError: null },
      ),
    ChangedSeedInput: ({ value }) => ({
      model: {
        ...model,
        appearance: { ...model.appearance, seedInput: value, seedError: null },
      },
    }),
    ClickedApplySeed: () => {
      const raw = Str.trim(model.appearance.seedInput);
      const normalized = Str.startsWith("#")(raw)
        ? Str.toUpperCase(raw)
        : `#${Str.toUpperCase(raw)}`;
      if (!Theme.isHex(normalized)) {
        return {
          model: {
            ...model,
            appearance: {
              ...model.appearance,
              seedError: sCopy(ctx.locale, "account.appearance.seedInvalid"),
            },
          },
        };
      }
      return editAppearance(
        model,
        { ...ctx.prefs, theme: { _tag: "Seed", hex: normalized } },
        { seedInput: normalized, seedError: null },
      );
    },
    SelectedStyle: ({ style }) => editAppearance(model, { ...ctx.prefs, style }),
    SelectedMode: ({ mode }) => editAppearance(model, { ...ctx.prefs, mode }),
    SelectedContrast: ({ contrast }) => editAppearance(model, { ...ctx.prefs, contrast }),
  }) satisfies Partial<UpdateHandlers>;

const passkeyRenameGate = (name: string) =>
  autosaveGate({
    valid: name !== "",
    pending: [],
    target: { _tag: "Kinds", kinds: [] },
  });

const confirmRenamePasskey = (model: Model, allowRetry: boolean): PageReturn<Model, Message> => {
  const id = model.security.renamingId;
  const name = Str.trim(model.security.renameValue);
  if (id === null) return { model };
  const current = Option.getOrUndefined(
    Arr.findFirst(Remote.dataOf(model.security.passkeys) ?? [], (p) => p.id === id),
  );
  if (name === "" || current?.name === name) {
    return {
      model: {
        ...model,
        security: {
          ...model.security,
          renamingId: null,
          renameValue: "",
          renameAutosave: Autosave.reloaded(model.security.renameAutosave),
        },
      },
    };
  }
  const gate = passkeyRenameGate(name);
  const step = allowRetry
    ? Autosave.retry(model.security.renameAutosave, gate)
    : Autosave.flush(model.security.renameAutosave, gate);
  const next: Model = {
    ...model,
    actionFailure: null,
    security: { ...model.security, renameAutosave: step.state },
  };
  return step.directive._tag === "Write"
    ? { model: next, commands: [cmdRenamePasskey(id, name, step.directive.seq)] }
    : { model: next };
};

const renamedPasskey = (
  model: Model,
  ctx: PageContext,
  id: string,
  name: string,
  seq: number | undefined,
): PageReturn<Model, Message> => {
  const existing = Remote.dataOf(model.security.passkeys) ?? [];
  const passkeysSeq = Remote.seqOf(model.security.passkeys) + 1;
  const passkeys = {
    _tag: "Refreshing",
    seq: passkeysSeq,
    data: Arr.map(existing, (p) => (p.id === id ? { ...p, name } : p)),
  } as const;
  if (model.security.renamingId !== id) {
    return {
      model: { ...model, security: { ...model.security, passkeys } },
      commands: [cmdLoadPasskeys(passkeysSeq, ctx.locale)],
      outMessage: Intent_.toast(sCopy(ctx.locale, "account.security.passkeyRenamed")),
    };
  }
  const trimmed = Str.trim(model.security.renameValue);
  const step =
    seq === undefined
      ? undefined
      : Autosave.settle(
          model.security.renameAutosave,
          seq,
          { _tag: "Confirmed" },
          passkeyRenameGate(trimmed),
        );
  const done = step === undefined || step.state.status._tag === "Saved";
  const commands =
    step !== undefined && step.directive._tag === "Write"
      ? [
          cmdLoadPasskeys(passkeysSeq, ctx.locale),
          cmdRenamePasskey(id, trimmed, step.directive.seq),
        ]
      : [cmdLoadPasskeys(passkeysSeq, ctx.locale)];
  return {
    model: {
      ...model,
      security: {
        ...model.security,
        renamingId: done ? null : id,
        renameValue: done ? "" : model.security.renameValue,
        renameAutosave: done ? Autosave.reloaded(model.security.renameAutosave) : step.state,
        passkeys,
      },
    },
    commands,
    outMessage: Intent_.toast(sCopy(ctx.locale, "account.security.passkeyRenamed")),
  };
};

const failedRenamePasskey = (
  model: Model,
  id: string,
  seq: number,
  failure: Failure,
): PageReturn<Model, Message> => {
  if (model.security.renamingId !== id) return { model };
  const step = Autosave.settle(
    model.security.renameAutosave,
    seq,
    autosaveFailure(failure),
    passkeyRenameGate(Str.trim(model.security.renameValue)),
  );
  return {
    model: {
      ...model,
      security: { ...model.security, renameAutosave: step.state },
    },
  };
};

const passkeyManagementHandlers = (model: Model, ctx: PageContext) =>
  ({
    ClickedStartRenamePasskey: ({ id, currentName }) => ({
      model: {
        ...model,
        security: {
          ...model.security,
          renamingId: id,
          renameValue: currentName,
          renameAutosave: Autosave.reloaded(model.security.renameAutosave),
        },
      },
    }),
    ChangedRenamePasskey: ({ value }) => ({
      model: {
        ...model,
        security: {
          ...model.security,
          renameValue: value,
          renameAutosave: Autosave.edit(model.security.renameAutosave, "text").state,
        },
      },
    }),
    ClickedCancelRenamePasskey: () => ({
      model: {
        ...model,
        security: {
          ...model.security,
          renamingId: null,
          renameValue: "",
          renameAutosave: Autosave.reloaded(model.security.renameAutosave),
        },
      },
    }),
    ClickedConfirmRenamePasskey: () => confirmRenamePasskey(model, false),
    ClickedRetryRenamePasskey: () => confirmRenamePasskey(model, true),
    RenamedPasskey: ({ id, name, seq }) => renamedPasskey(model, ctx, id, name, seq),
    FailedRenamePasskey: ({ id, seq, failure }) => failedRenamePasskey(model, id, seq, failure),
    ClickedAskRemovePasskey: ({ id }) =>
      canRemovePasskey(model.security, id)
        ? {
            model: {
              ...model,
              security: {
                ...model.security,
                removePasskey: { _tag: "Confirming", id, busy: false },
              },
            },
          }
        : { model },
    ClickedCancelRemovePasskey: () =>
      model.security.removePasskey._tag === "Confirming" && model.security.removePasskey.busy
        ? { model }
        : {
            model: {
              ...model,
              security: { ...model.security, removePasskey: closedRemovePasskey },
            },
          },
    ClickedConfirmRemovePasskey: () => {
      const dialog = model.security.removePasskey;
      if (dialog._tag !== "Confirming" || dialog.busy) return { model };
      if (!canRemovePasskey(model.security, dialog.id)) {
        return {
          model: { ...model, security: { ...model.security, removePasskey: closedRemovePasskey } },
        };
      }
      return {
        model: {
          ...model,
          security: {
            ...model.security,
            removePasskey: { _tag: "Confirming", id: dialog.id, busy: true },
          },
          actionFailure: null,
        },
        commands: [cmdDeletePasskey(dialog.id)],
      };
    },
    RemovedPasskey: ({ id }) => {
      const existing = Remote.dataOf(model.security.passkeys) ?? [];
      const seq = Remote.seqOf(model.security.passkeys) + 1;
      return {
        model: {
          ...model,
          security: {
            ...model.security,
            removePasskey: closedRemovePasskey,
            passkeys: {
              _tag: "Refreshing",
              seq,
              data: Arr.filter(existing, (p) => p.id !== id),
            },
          },
        },
        commands: [cmdLoadPasskeys(seq, ctx.locale)],
        outMessage: Intent_.toast(sCopy(ctx.locale, "account.security.passkeyRemoved")),
      };
    },

    FailedRemovePasskey: ({ failure }) => {
      const passkeys = Remote.load(model.security.passkeys);
      return {
        model: {
          ...model,
          security: { ...model.security, removePasskey: closedRemovePasskey, passkeys },
          actionFailure: failure,
        },
        commands: [cmdLoadPasskeys(Remote.seqOf(passkeys), ctx.locale)],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const passkeyHandlers = (model: Model, ctx: PageContext, t: ReturnType<typeof translator>) =>
  ({
    GotPasskeys: ({ seq, items }) => ({
      model: {
        ...model,
        security: {
          ...model.security,
          passkeys: Remote.succeed(model.security.passkeys, seq, items),
        },
      },
    }),
    FailedPasskeys: ({ seq, failure }) => ({
      model: {
        ...model,
        security: {
          ...model.security,
          passkeys: Remote.fail(model.security.passkeys, seq, failure),
        },
      },
    }),
    GotAccounts: ({ seq, hasPassword, oauthAccounts }) => ({
      model: {
        ...model,
        security: {
          ...model.security,
          hasPassword: Remote.succeed(model.security.hasPassword, seq, hasPassword),
          oauthAccounts:
            seq === Remote.seqOf(model.security.hasPassword)
              ? oauthAccounts
              : model.security.oauthAccounts,
        },
      },
    }),
    FailedAccounts: ({ seq, failure }) => ({
      model: {
        ...model,
        security: {
          ...model.security,
          hasPassword: Remote.fail(model.security.hasPassword, seq, failure),
        },
      },
    }),
    ChangedNewPasskeyName: ({ value }) => ({
      model: { ...model, security: { ...model.security, newPasskeyName: value } },
    }),
    ClickedAddPasskey: () => {
      if (model.security.addingPasskey) return { model };
      const name =
        Str.trim(model.security.newPasskeyName) ||
        sCopy(ctx.locale, "account.security.unnamedPasskey");
      return {
        model: {
          ...model,
          security: { ...model.security, addingPasskey: true },
          actionFailure: null,
        },
        commands: [cmdAddPasskey(name)],
      };
    },
    AddedPasskey: () => {
      const passkeys = Remote.load(model.security.passkeys);
      return {
        model: {
          ...model,
          security: { ...model.security, addingPasskey: false, newPasskeyName: "", passkeys },
        },
        commands: [cmdLoadPasskeys(Remote.seqOf(passkeys), ctx.locale)],
        outMessage: Intent_.toast(t.t("account.security.passkeyAdded")),
      };
    },
    // Flow 1.5: a dismissed prompt is not an error; the form stays as the user left it.
    CancelledAddPasskey: () => ({
      model: { ...model, security: { ...model.security, addingPasskey: false } },
    }),
    FailedAddPasskey: ({ failure }) => ({
      model: {
        ...model,
        security: { ...model.security, addingPasskey: false },
        actionFailure: failure,
      },
    }),
    ...passkeyManagementHandlers(model, ctx),
  }) satisfies Partial<UpdateHandlers>;

const passwordHandlers = (model: Model, ctx: PageContext, t: ReturnType<typeof translator>) =>
  ({
    ChangedCurrentPassword: ({ value }) => ({
      model: {
        ...model,
        security: { ...model.security, currentPassword: value, passwordError: null },
      },
    }),
    ChangedNewPassword: ({ value }) => ({
      model: {
        ...model,
        security: { ...model.security, newPassword: value, passwordError: null },
      },
    }),
    ChangedConfirmPassword: ({ value }) => ({
      model: {
        ...model,
        security: { ...model.security, confirmPassword: value, passwordError: null },
      },
    }),
    ToggledSignOutOthers: ({ checked }) => ({
      model: { ...model, security: { ...model.security, signOutOthers: checked } },
    }),
    ClickedChangePassword: () => {
      if (model.security.newPassword.length < 12) {
        return {
          model: {
            ...model,
            security: {
              ...model.security,
              passwordError: sCopy(ctx.locale, "account.security.passwordTooShort"),
            },
          },
        };
      }
      if (model.security.newPassword !== model.security.confirmPassword) {
        return {
          model: {
            ...model,
            security: {
              ...model.security,
              passwordError: sCopy(ctx.locale, "account.security.passwordMismatch"),
            },
          },
        };
      }
      return {
        model: {
          ...model,
          security: { ...model.security, savingPassword: true, passwordError: null },
          actionFailure: null,
        },
        commands: [
          cmdChangePassword(
            model.security.currentPassword,
            model.security.newPassword,
            model.security.signOutOthers,
          ),
        ],
      };
    },
    ChangedPasswordOk: () => ({
      model: {
        ...model,
        security: {
          ...model.security,
          savingPassword: false,
          currentPassword: "",
          newPassword: "",
          confirmPassword: "",
          hasPassword: {
            _tag: "Loaded",
            seq: Remote.seqOf(model.security.hasPassword) + 1,
            data: true,
          },
        },
      },
      outMessage: Intent_.toast(t.t("account.security.passwordChanged")),
    }),
  }) satisfies Partial<UpdateHandlers>;

const linkedAccountId = (
  security: typeof SecurityState.Type,
  provider: OAuthProviderId,
): string | null =>
  Option.getOrUndefined(Arr.findFirst(security.oauthAccounts, (a) => a.provider === provider))
    ?.id ?? null;

const cmdUnlinkOAuth = (provider: OAuthProviderId, accountId: string) =>
  cmd(
    Message,
    "Account.UnlinkOAuth",
    unlinkOAuthAccount(accountId).pipe(
      Effect.map((error) => Message.FinishedOAuthUnlink({ provider, error })),
    ),
  );

const oauthHandlers = (model: Model) =>
  ({
    GotOAuthConfig: ({ providers, callbackError }) => ({
      model: {
        ...model,
        security: {
          ...model.security,
          oauthProviders: providers,
          oauthError:
            callbackError !== null
              ? { provider: callbackError.provider, error: "linkFailed" }
              : model.security.oauthError,
        },
      },
    }),
    ClickedLinkOAuth: ({ provider }) => {
      const security = model.security;
      if (
        !Arr.contains(security.oauthProviders, provider) ||
        security.oauthBusyProvider !== null ||
        linkedAccountId(security, provider) !== null ||
        security.hasPassword._tag !== "Loaded"
      )
        return { model };
      const route = { _tag: "Account", tab: "security" } as const;
      return {
        model: {
          ...model,
          security: { ...security, oauthBusyProvider: provider, oauthError: null },
        },
        commands: [
          cmd(
            Message,
            "Account.LinkOAuth",
            startOAuth({
              provider,
              path: "/link-social",
              callbackURL: href(route),
              errorPath: href(route),
            }).pipe(Effect.map((redirected) => Message.StartedOAuthLink({ provider, redirected }))),
          ),
        ],
      };
    },
    StartedOAuthLink: ({ provider, redirected }) =>
      redirected
        ? { model }
        : {
            model: {
              ...model,
              security: {
                ...model.security,
                oauthBusyProvider: null,
                oauthError: { provider, error: "linkFailed" },
              },
            },
          },
    ClickedUnlinkOAuth: ({ provider }) => {
      const security = model.security;
      const accountId = linkedAccountId(security, provider);
      if (
        !Arr.contains(security.oauthProviders, provider) ||
        security.oauthBusyProvider !== null ||
        accountId === null ||
        security.hasPassword._tag !== "Loaded"
      )
        return { model };
      return {
        model: {
          ...model,
          security: { ...security, oauthBusyProvider: provider, oauthError: null },
        },
        commands: [cmdUnlinkOAuth(provider, accountId)],
      };
    },
    FinishedOAuthUnlink: ({ provider, error }) => {
      const security = model.security;
      const hasPassword = Remote.load(security.hasPassword);
      const reauthRequired = error === "reauthenticationRequired";
      return {
        model: {
          ...model,
          actionFailure: reauthRequired
            ? failureOf(Unauthorized.make({ reason: "reauthentication_required" }))
            : model.actionFailure,
          security: {
            ...security,
            hasPassword,
            oauthBusyProvider: null,
            oauthAccounts:
              error === null
                ? Arr.filter(security.oauthAccounts, (entry) => entry.provider !== provider)
                : security.oauthAccounts,
            oauthError: error === null || reauthRequired ? null : { provider, error },
          },
        },
        commands: [cmdLoadAccounts(Remote.seqOf(hasPassword))],
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const sessionHandlers = (model: Model, ctx: PageContext) =>
  ({
    GotSessions: ({ seq, items }) => ({
      model: {
        ...model,
        sessions: { ...model.sessions, list: Remote.succeed(model.sessions.list, seq, items) },
      },
    }),
    FailedSessions: ({ seq, failure }) => ({
      model: {
        ...model,
        sessions: { ...model.sessions, list: Remote.fail(model.sessions.list, seq, failure) },
      },
    }),
    ClickedRevokeSession: ({ id }) => {
      if (model.sessions.revoking._tag !== "Idle") return { model };
      const target = Option.getOrUndefined(
        Arr.findFirst(Remote.dataOf(model.sessions.list) ?? [], (s) => s.id === id),
      );
      if (target === undefined || target.current) return { model };
      return {
        model: {
          ...model,
          sessions: { ...model.sessions, revoking: { _tag: "One", id } },
          actionFailure: null,
        },
        commands: [cmdRevokeSession(id, target.token)],
      };
    },
    RevokedSession: ({ id }) => {
      const existing = Remote.dataOf(model.sessions.list) ?? [];
      return {
        model: {
          ...model,
          sessions: {
            ...model.sessions,
            revoking: idleRevokeSession,
            list: {
              _tag: "Loaded",
              seq: Remote.seqOf(model.sessions.list) + 1,
              data: Arr.filter(existing, (s) => s.id !== id),
            },
          },
        },
        outMessage: Intent_.toast(sCopy(ctx.locale, "account.sessions.revoked")),
      };
    },
    ClickedRevokeOtherSessions: () => {
      if (
        model.sessions.revoking._tag !== "Idle" ||
        !Arr.some(Remote.dataOf(model.sessions.list) ?? [], (s) => !s.current)
      )
        return { model };
      return {
        model: {
          ...model,
          sessions: { ...model.sessions, revoking: { _tag: "Others" } },
          actionFailure: null,
        },
        commands: [cmdRevokeOtherSessions()],
      };
    },
    RevokedOtherSessions: () => {
      const existing = Remote.dataOf(model.sessions.list) ?? [];
      return {
        model: {
          ...model,
          sessions: {
            ...model.sessions,
            revoking: idleRevokeSession,
            list: {
              _tag: "Loaded",
              seq: Remote.seqOf(model.sessions.list) + 1,
              data: Arr.filter(existing, (s) => s.current),
            },
          },
        },
        outMessage: Intent_.toast(sCopy(ctx.locale, "account.sessions.othersRevoked")),
      };
    },
  }) satisfies Partial<UpdateHandlers>;

const accountDeletionHandlers = (model: Model, ctx: PageContext) =>
  ({
    ChangedDeleteConfirm: ({ value }) => ({
      model: { ...model, danger: { ...model.danger, confirmText: value } },
    }),
    ClickedDeleteAccount: () => {
      if (!confirmsOwnEmail(ctx, model.danger.confirmText)) return { model };
      return {
        model: {
          ...model,
          danger: { ...model.danger, deleting: true },
          actionFailure: null,
        },
        commands: [cmdDeleteAccount()],
      };
    },
    DeletedAccount: () => ({
      model: { ...model, danger: { ...model.danger, deleting: false } },
      outMessage: Intent_.accountDeleted(),
    }),

    FailedAction: ({ failure }) => ({
      model: {
        ...model,
        profile: { ...model.profile, savingProfile: false, savingEmail: false },
        security: { ...model.security, savingPassword: false },
        sessions: { ...model.sessions, revoking: idleRevokeSession },
        danger: { ...model.danger, deleting: false },
        actionFailure: failure,
      },
    }),

    ClickedRetry: () => {
      if (model.route._tag !== "Account") return { model };
      if (model.route.tab === "notifications") return loadNotificationPrefs(model);
      if (model.route.tab === "security") {
        const passkeys = Remote.load(model.security.passkeys);
        const hasPassword = Remote.load(model.security.hasPassword);
        return {
          model: { ...model, security: { ...model.security, passkeys, hasPassword } },
          commands: [
            cmdLoadPasskeys(Remote.seqOf(passkeys), ctx.locale),
            cmdLoadAccounts(Remote.seqOf(hasPassword)),
          ],
        };
      }
      return init(model.route, ctx);
    },
  }) satisfies Partial<UpdateHandlers>;

export const update: {
  (message: Message, ctx: PageContext): (model: Model) => PageReturn<Model, Message>;
  (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message>;
} = Fn.dual(3, (model: Model, message: Message, ctx: PageContext): PageReturn<Model, Message> => {
  const t = translator(ctx.locale);

  return Message.match(message, {
    ...preferencesHandlers(model, ctx),
    ...notificationHandlers(model),
    ...notificationSettingsHandlers(model),
    ...pushHandlers(model),
    PersonalWebhooks: ({ message: sub }) => handlePersonalWebhooksMessage(model, sub, ctx),
    ...profileHandlers(model, ctx, t),
    ...appearanceHandlers(model, ctx),
    ...passkeyHandlers(model, ctx, t),
    ...passwordHandlers(model, ctx, t),
    ...oauthHandlers(model),
    ...sessionHandlers(model, ctx),
    ...accountDeletionHandlers(model, ctx),
  } satisfies UpdateHandlers);
});

const handlePersonalWebhooksMessage = (
  model: Model,
  sub: PersonalWebhooksMessage,
  ctx: PageContext,
): PageReturn<Model, Message> => {
  const next = updatePersonalWebhooks({ state: model.personalWebhooks, message: sub, ctx });
  const commands = liftPersonalWebhooks({
    commands: next.commands,
    wrap: (inner) => Message.PersonalWebhooks({ message: inner }),
  });
  const updatedModel: Model = { ...model, personalWebhooks: next.model };
  if (commands.length === 0 && next.outMessage === undefined) return { model: updatedModel };
  if (commands.length === 0) return { model: updatedModel, outMessage: next.outMessage };
  if (next.outMessage === undefined) return { model: updatedModel, commands };
  return { model: updatedModel, commands, outMessage: next.outMessage };
};

// --- Title --------------------------------------------------------------------------------------

export const title: {
  (ctx: PageContext): (model: Model) => string;
  (model: Model, ctx: PageContext): string;
} = Fn.dual(2, (model: Model, ctx: PageContext): string => {
  const t = translator(ctx.locale);
  if (model.route._tag !== "Account") return t.t("account.title");
  return `${t.t("account.title")} · ${sCopy(ctx.locale, `account.nav.${model.route.tab}`)}`;
});

// --- View ---------------------------------------------------------------------------------------

const tabLabel = (locale: Locale, tab: AccountTab): string => sCopy(locale, `account.nav.${tab}`);

const viewProfile = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const currentEmail = ctx.session._tag === "SignedIn" ? ctx.session.user.email : "";

  return (
    <div class={ui.stack}>
      <Card>
        <CardTitle
          title={t.t("account.profile.title")}
          actions={[
            ...pendingBadge(model.pending, ctx.locale),
            <AutosaveStatus
              locale={ctx.locale}
              state={model.profile.autosave}
              onRetry={send(Message.ClickedRetryProfileAutosave())}
            />,
          ]}
        />
        <div
          data-slot="form-grid"
          class={ui.formGridAuto}
          use={(el) => el.on("focusout", send(Message.BlurredProfileName()))}
        >
          <TextField
            id="kb-account-name"
            label={t.t("account.profile.name")}
            value={model.profile.name}
            onInput={(value) => send(Message.ChangedName({ value }))}
            autocomplete="name"
          />
          <SelectField
            id="kb-account-language"
            label={t.t("account.profile.language")}
            {...languageHint(model.pending, ctx.locale)}
            value={ctx.prefs.locale}
            options={localeOptions}
            onChange={(value) =>
              I18n.isLocale(value) ? send(Message.ChangedLocale({ locale: value })) : undefined
            }
          />
        </div>
      </Card>
      <Card>
        <CardTitle title={t.t("account.profile.email")} />
        <p class={ui.muted}>{currentEmail}</p>
        {model.profile.emailSentTo !== null && (
          <Banner
            tone="info"
            text={t.t("account.profile.emailChangeSent", { email: model.profile.emailSentTo })}
          />
        )}
        <TextField
          id="kb-account-new-email"
          label={sCopy(ctx.locale, "account.profile.newEmail")}
          type="email"
          value={model.profile.newEmail}
          onInput={(value) => send(Message.ChangedNewEmail({ value }))}
          autocomplete="email"
          action={
            <Button
              label={t.t("account.profile.changeEmail")}
              busy={model.profile.savingEmail}
              onClick={send(Message.ClickedChangeEmail())}
            />
          }
        />
      </Card>
    </div>
  );
};

const viewAppearancePreview = (t: ReturnType<typeof translator>): Markup => (
  <Card>
    <CardTitle title={t.t("account.appearance.preview")} />
    <div
      class={
        "flex flex-col gap-3 rounded-panel border border-outline-variant bg-surface-container-lowest p-4"
      }
    >
      <div data-slot={"spread"} class={ui.spread}>
        <strong>{t.t("account.appearance.sampleCard")}</strong>
        <Badge label={t.translate(I18n.enumText({ name: "badge", value: "paid" }))} tone={"paid"} />
      </div>
      <div class={ui.row}>
        <Badge
          label={t.translate(I18n.enumText({ name: "badge", value: "proforma" }))}
          tone={"proforma"}
        />
        <Badge
          label={t.translate(I18n.enumText({ name: "badge", value: "overdue" }))}
          tone={"overdue"}
        />
        <Badge
          label={t.translate(I18n.enumText({ name: "badge", value: "draft" }))}
          tone={"draft"}
        />
      </div>
      <div class={ui.row}>
        <Button label={t.t("account.appearance.sampleButton")} variant={"primary"} />
      </div>
      <p class={cn(ui.small, ui.muted)}>{t.t("account.appearance.contrastOk")}</p>
    </div>
  </Card>
);

const viewThemePresets = (
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  activePreset: (typeof Theme.PRESET_IDS)[number] | null,
): Markup => (
  <div class={"flex flex-col gap-3"}>
    <h3>{t.t("account.appearance.presets")}</h3>
    <div class={"grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-2.5"}>
      {Arr.map(Theme.PRESET_IDS, (id) => {
        const def = Theme.PresetDefinitions[id];
        return (
          <ActionButton
            look="choiceCard"
            layout="row"
            selected={activePreset === id}
            aria-pressed={String(activePreset === id ? "true" : "false")}
            data-preset={id}
            onClick={send(Message.SelectedPreset({ preset: id }))}
          >
            <span
              class={
                "size-5.5 flex-none rounded-badge border border-outline-variant bg-[var(--kb-swatch-color,var(--md-sys-color-primary))]"
              }
              style={{ "--kb-swatch-color": def.seed }}
            />
            <span>{t.translate(Theme.presetNameText(id))}</span>
          </ActionButton>
        );
      })}
    </div>
  </div>
);

const viewThemePreferences = (
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): Markup => (
  <div data-slot={"form-grid"} class={ui.formGridAuto}>
    <div data-slot={"field"} class={ui.field}>
      <span class={ui.fieldLabel}>{t.t("account.appearance.style")}</span>
      <Segmented
        label={t.t("account.appearance.style")}
        selected={ctx.prefs.style}
        fill={true}
        items={Arr.map(["elegant", "cozy"] as const, (s) => ({
          id: s,
          label: t.translate(Theme.styleNameText(s)),
        }))}
        onSelect={(id) =>
          id === "cozy" || id === "elegant" ? send(Message.SelectedStyle({ style: id })) : undefined
        }
      />
      <span class={ui.fieldHint}>
        {t.translate(I18n.enumText({ name: "themeStyleHint", value: ctx.prefs.style }))}
      </span>
    </div>
    <div data-slot={"field"} class={ui.field}>
      <span class={ui.fieldLabel}>{t.t("account.appearance.mode")}</span>
      <Segmented
        label={t.t("account.appearance.mode")}
        selected={ctx.prefs.mode}
        fill={true}
        items={Arr.map(["system", "light", "dark"] as const, (m) => ({
          id: m,
          label: t.translate(Theme.modeNameText(m)),
        }))}
        onSelect={(id) =>
          id === "light" || id === "dark" || id === "system"
            ? send(Message.SelectedMode({ mode: id }))
            : undefined
        }
      />
    </div>
    <div data-slot={"field"} class={ui.field}>
      <span class={ui.fieldLabel}>{t.t("account.appearance.contrast")}</span>
      <Segmented
        label={t.t("account.appearance.contrast")}
        selected={ctx.prefs.contrast}
        fill={true}
        items={Arr.map(["standard", "medium", "high"] as const, (c) => ({
          id: c,
          label: t.translate(Theme.contrastNameText(c)),
        }))}
        onSelect={(id) =>
          id === "medium" || id === "high" || id === "standard"
            ? send(Message.SelectedContrast({ contrast: id }))
            : undefined
        }
      />
    </div>
  </div>
);

const pendingBadge = (
  pending: ReadonlyArray<PendingEdit>,
  locale: Locale,
): ReadonlyArray<Markup> => {
  const badge = PendingBadge({ edits: pending, ...pendingLabels(locale) });
  return badge === null ? [] : [badge];
};

// Save stays enabled: the save re-reads the outbox, so a drained edit never strands it.
const saveBlockedNote = (
  pending: ReadonlyArray<PendingEdit>,
  locale: Locale,
): ReadonlyArray<Markup> => {
  const notice = blockedNotice(pending, PREFERENCES);
  return notice === undefined
    ? []
    : [
        <p class={cn(ui.small, ui.muted)} data-save-blocked={PREFERENCES}>
          {sCopy(locale, notice)}
        </p>,
      ];
};

/** The language select saves on change, so its blocked notice sits on the field. */
const languageHint = (
  pending: ReadonlyArray<PendingEdit>,
  locale: Locale,
): { readonly hint?: string } => {
  const notice = blockedNotice(pending, PREFERENCES);
  return notice === undefined ? {} : { hint: sCopy(locale, notice) };
};

const viewAppearance = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const activePreset = ctx.prefs.theme._tag === "Preset" ? ctx.prefs.theme.id : null;

  return (
    <div
      class={
        "grid grid-cols-1 items-start gap-5 @split:grid-cols-[minmax(0,1fr)_minmax(300px,420px)]"
      }
    >
      <Card>
        <CardTitle
          title={t.t("account.appearance.title")}
          actions={[
            ...pendingBadge(model.pending, ctx.locale),
            <AutosaveStatus
              locale={ctx.locale}
              state={model.appearance.autosave}
              onRetry={send(Message.ClickedRetryAppearanceAutosave())}
              onReload={send(Message.ClickedReloadAppearanceAutosave())}
            />,
          ]}
        />
        {saveBlockedNote(model.pending, ctx.locale)}
        {viewThemePresets(send, t, activePreset)}
        <TextField
          id={"kb-account-seed"}
          label={t.t("account.appearance.seed")}
          hint={t.t("account.appearance.seedHint")}
          placeholder={sCopy(ctx.locale, "account.appearance.seedPlaceholder")}
          value={model.appearance.seedInput}
          error={model.appearance.seedError ?? undefined}
          mono={true}
          onInput={(value) => send(Message.ChangedSeedInput({ value }))}
          action={
            <Button
              label={sCopy(ctx.locale, "account.appearance.applySeed")}
              onClick={send(Message.ClickedApplySeed())}
            />
          }
        />
        {viewThemePreferences(ctx, send, t)}
      </Card>
      {viewAppearancePreview(t)}
    </div>
  );
};

const viewPasskeyTable = (
  model: Model,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  passkeys: ReadonlyArray<PasskeyItem> | undefined,
): Markup => (
  <Table<PasskeyItem>
    caption={t.t("account.security.passkeys")}
    rows={passkeys ?? []}
    rowKey={(row) => row.id}
    columns={[
      {
        header: t.t("common.field.name"),
        cell: (row) =>
          model.security.renamingId === row.id ? (
            <div
              class={ui.row}
              use={(el) =>
                el
                  .on("focusout", send(Message.ClickedConfirmRenamePasskey()))
                  .on("keydown", (event) =>
                    event.key === "Escape" ? send(Message.ClickedCancelRenamePasskey()) : undefined,
                  )
              }
            >
              <Input
                value={model.security.renameValue}
                aria-label={t.t("account.security.passkeyName")}
                onInput={({ value }) => send(Message.ChangedRenamePasskey({ value }))}
              />
              <AutosaveStatus
                locale={t.locale}
                state={model.security.renameAutosave}
                onRetry={send(Message.ClickedRetryRenamePasskey())}
              />
            </div>
          ) : (
            row.name
          ),
      },
      {
        header: t.t("common.field.created"),
        cell: (row) => (
          <span class={ui.num}>
            {row.createdAt === ""
              ? "—"
              : Format.formatInstantDate({ locale: t.locale, instant: row.createdAt })}
          </span>
        ),
      },
      {
        header: "",
        align: "end",
        cell: (row) => (
          <div class={ui.row}>
            <Button
              data-row-primary={model.security.renamingId === row.id ? undefined : "true"}
              label={t.t("common.action.rename")}
              small={true}
              variant={"ghost"}
              onClick={send(
                Message.ClickedStartRenamePasskey({
                  id: row.id,
                  currentName: row.name,
                }),
              )}
            />
            <Button
              label={t.t("common.action.remove")}
              small={true}
              variant={"danger"}
              disabled={!canRemovePasskey(model.security, row.id)}
              onClick={send(Message.ClickedAskRemovePasskey({ id: row.id }))}
            />
          </div>
        ),
      },
    ]}
  />
);

const viewSecurityPasskeys = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  passkeys: ReadonlyArray<PasskeyItem> | undefined,
): Markup => (
  <Card>
    <CardTitle title={t.t("account.security.passkeys")} />
    <TextField
      id={"kb-passkey-name"}
      label={t.t("account.security.passkeyName")}
      placeholder={sCopy(ctx.locale, "account.security.passkeyPlaceholder")}
      value={model.security.newPasskeyName}
      onInput={(value) => send(Message.ChangedNewPasskeyName({ value }))}
      action={
        <Button
          label={t.t("account.security.addPasskey")}
          variant={"primary"}
          busy={model.security.addingPasskey}
          onClick={send(Message.ClickedAddPasskey())}
        />
      }
    />
    {model.security.hasPassword._tag === "Failed" && model.security.passkeys._tag !== "Failed" && (
      <Banner
        tone={"error"}
        text={textOf(t, model.security.hasPassword.failure.text)}
        action={
          <Button
            label={t.t("common.action.retry")}
            small={true}
            onClick={send(Message.ClickedRetry())}
          />
        }
      />
    )}
    {viewPasskeySectionBody(model, send, t, passkeys)}
  </Card>
);

const viewPasskeySectionBody = (
  model: Model,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  passkeys: ReadonlyArray<PasskeyItem> | undefined,
): ReadonlyArray<Markup> => {
  if (model.security.passkeys._tag === "Loading") {
    return [
      <SkeletonTable
        headers={[
          t.t("common.field.name"),
          t.t("common.field.created"),
          { label: "", align: "end" },
        ]}
        rows={2}
      />,
    ];
  }
  if (model.security.passkeys._tag === "Failed") {
    return [
      <Banner
        tone={"error"}
        text={textOf(t, model.security.passkeys.failure.text)}
        action={
          <Button
            label={t.t("common.action.retry")}
            small={true}
            onClick={send(Message.ClickedRetry())}
          />
        }
      />,
    ];
  }
  if (passkeys !== undefined && passkeys.length === 0) {
    return [<EmptyState title={t.t("account.security.noPasskeys")} />];
  }
  return [viewPasskeyTable(model, send, t, passkeys)];
};

const viewSecurityPassword = (
  ctx: PageContext,
  model: Model,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): Markup => (
  <Card>
    <CardTitle title={t.t("account.security.changePassword")} />
    {model.security.passwordError !== null && (
      <Banner tone={"error"} text={model.security.passwordError} />
    )}
    <div data-slot={"form-grid"} class={ui.formGridAuto}>
      <TextField
        id={"kb-pw-current"}
        label={t.t("account.security.currentPassword")}
        type={"password"}
        value={model.security.currentPassword}
        autocomplete={"current-password"}
        onInput={(value) => send(Message.ChangedCurrentPassword({ value }))}
      />
      <TextField
        id={"kb-pw-new"}
        label={t.t("account.security.newPassword")}
        type={"password"}
        value={model.security.newPassword}
        autocomplete={"new-password"}
        onInput={(value) => send(Message.ChangedNewPassword({ value }))}
      />
      <TextField
        id={"kb-pw-confirm"}
        label={sCopy(ctx.locale, "account.security.confirmPassword")}
        type={"password"}
        value={model.security.confirmPassword}
        autocomplete={"new-password"}
        onInput={(value) => send(Message.ChangedConfirmPassword({ value }))}
      />
    </div>
    <Checkbox
      id={"kb-pw-signout-others"}
      label={t.t("account.security.signOutOthers")}
      checked={model.security.signOutOthers}
      onToggle={(checked) => send(Message.ToggledSignOutOthers({ checked }))}
    />
    <CardActions>
      <Button
        label={t.t("account.security.changePassword")}
        variant={"primary"}
        busy={model.security.savingPassword}
        onClick={send(Message.ClickedChangePassword())}
      />
    </CardActions>
  </Card>
);

const viewRemovePasskeyDialog = (
  model: Model,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  removing: PasskeyItem | undefined,
): ReadonlyArray<Markup> =>
  removing !== undefined
    ? [
        <Dialog
          id={"kb-remove-passkey-dialog"}
          title={t.t("account.security.removePasskeyTitle", { name: removing.name })}
          alert={true}
          body={[<p>{t.t("common.confirm.delete.body")}</p>]}
          actions={[
            <Button
              label={t.t("common.action.cancel")}
              disabled={
                model.security.removePasskey._tag === "Confirming" &&
                model.security.removePasskey.busy
              }
              onClick={send(Message.ClickedCancelRemovePasskey())}
            />,
            <Button
              label={t.t("common.action.remove")}
              variant={"danger"}
              busy={
                model.security.removePasskey._tag === "Confirming" &&
                model.security.removePasskey.busy
              }
              disabled={!canRemovePasskey(model.security, removing.id)}
              onClick={send(Message.ClickedConfirmRemovePasskey())}
            />,
          ]}
          onClose={send(Message.ClickedCancelRemovePasskey())}
        />,
      ]
    : [];

const viewOAuthAccounts = (model: Model, ctx: PageContext, send: Send<Message>) => {
  const security = model.security;
  if (security.oauthProviders.length === 0) return [];
  return Arr.map(security.oauthProviders, (provider) => {
    const linked = linkedAccountId(security, provider) !== null;
    const providerError =
      security.oauthError !== null && security.oauthError.provider === provider
        ? security.oauthError.error
        : null;
    const busy = security.oauthBusyProvider === provider;
    const disabled =
      security.hasPassword._tag !== "Loaded" || (security.oauthBusyProvider !== null && !busy);
    return (
      <Card>
        <CardTitle title={PROVIDER_TITLES[provider]} />
        {providerError !== null && (
          <Banner
            tone="error"
            text={oauthCopy({ locale: ctx.locale, provider, key: providerError })}
          />
        )}
        {linked ? (
          <Button
            label={oauthCopy({ locale: ctx.locale, provider, key: "unlink" })}
            busy={busy}
            disabled={disabled}
            onClick={send(Message.ClickedUnlinkOAuth({ provider }))}
          />
        ) : (
          <OAuthProviderButton
            provider={provider}
            label={oauthCopy({ locale: ctx.locale, provider, key: "continue" })}
            busy={busy}
            disabled={disabled}
            onClick={send(Message.ClickedLinkOAuth({ provider }))}
          />
        )}
      </Card>
    );
  });
};

const viewSecurity = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const passkeys = Remote.dataOf(model.security.passkeys);
  const removeDialog = model.security.removePasskey;
  const removing =
    removeDialog._tag === "Confirming"
      ? Option.getOrUndefined(Arr.findFirst(passkeys ?? [], (p) => p.id === removeDialog.id))
      : undefined;

  return (
    <div class={ui.stack}>
      {viewSecurityPasskeys(model, ctx, send, t, passkeys)}
      {viewSecurityPassword(ctx, model, send, t)}
      {viewOAuthAccounts(model, ctx, send)}
      {viewRemovePasskeyDialog(model, send, t, removing)}
    </div>
  );
};

const viewSessionTable = (
  model: Model,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  rows: ReadonlyArray<SessionItem> | undefined,
): Markup => (
  <Table<SessionItem>
    caption={t.t("account.security.sessions")}
    rows={rows ?? []}
    rowKey={(s) => s.id}
    columns={[
      {
        header: t.t("common.field.name"),
        cell: (s) => (
          <div class={ui.row}>
            <span>{s.userAgent}</span>
            {s.current && <Badge label={t.t("account.security.thisDevice")} tone={"paid"} />}
          </div>
        ),
      },
      {
        header: "IP",
        cell: (s) => <span class={ui.mono}>{s.ipAddress ?? "—"}</span>,
      },
      {
        header: t.t("common.field.updated"),
        cell: (s) => (
          <span class={ui.num}>
            {t.t("account.security.lastActive", {
              date: Format.formatInstantDate({ locale: t.locale, instant: s.updatedAt }),
            })}
          </span>
        ),
      },
      {
        header: "",
        align: "end",
        cell: (s) =>
          s.current ? (
            ""
          ) : (
            <Button
              label={t.t("account.security.revokeSession")}
              small={true}
              variant={"danger"}
              busy={model.sessions.revoking._tag === "One" && model.sessions.revoking.id === s.id}
              disabled={model.sessions.revoking._tag !== "Idle"}
              onClick={send(Message.ClickedRevokeSession({ id: s.id }))}
            />
          ),
      },
    ]}
  />
);

const viewSessionRows = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
  rows: ReadonlyArray<SessionItem> | undefined,
): ReadonlyArray<Markup> => {
  if (model.sessions.list._tag === "Loading") {
    return [
      <SkeletonTable
        headers={[
          t.t("common.field.name"),
          "IP",
          t.t("common.field.updated"),
          { label: "", align: "end" },
        ]}
        rows={3}
      />,
    ];
  }
  if (model.sessions.list._tag === "Failed") {
    return [
      <Banner
        tone={"error"}
        text={textOf(t, model.sessions.list.failure.text)}
        action={
          <Button
            label={t.t("common.action.retry")}
            small={true}
            onClick={send(Message.ClickedRetry())}
          />
        }
      />,
    ];
  }
  if (rows !== undefined && rows.length === 0) {
    return [<EmptyState title={sCopy(ctx.locale, "account.sessions.empty")} />];
  }
  return [viewSessionTable(model, send, t, rows)];
};

const viewSessions = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const rows = Remote.dataOf(model.sessions.list);

  return (
    <Card>
      <CardTitle
        title={t.t("account.security.sessions")}
        actions={[
          <Button
            label={t.t("account.security.signOutOthers")}
            small={true}
            busy={model.sessions.revoking._tag === "Others"}
            disabled={
              model.sessions.revoking._tag === "One" ||
              !Arr.some(rows ?? [], (session) => !session.current)
            }
            onClick={send(Message.ClickedRevokeOtherSessions())}
          />,
        ]}
      />
      {viewSessionRows(model, ctx, send, t, rows)}
    </Card>
  );
};

// Deletion is confirmed by typing the signed-in user's own email; a signed-out
// session has no email to match, so it never confirms.
const confirmsOwnEmail = (ctx: PageContext, typed: string): boolean =>
  ctx.session._tag === "SignedIn" &&
  ctx.session.user.email.length > 0 &&
  Str.toLowerCase(Str.trim(typed)) === Str.toLowerCase(Str.trim(ctx.session.user.email));

const viewDanger = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const email = ctx.session._tag === "SignedIn" ? ctx.session.user.email : "";
  const blockingWorkspaces =
    ctx.session._tag === "SignedIn"
      ? Arr.filter(
          ctx.session.workspaces,
          (w) => w.role === "owner" && w.memberCount === 1 && !w.closed,
        )
      : [];
  const blocked = blockingWorkspaces.length > 0;
  const canSubmit = !blocked && confirmsOwnEmail(ctx, model.danger.confirmText);

  return (
    <Card tone="danger">
      <CardTitle title={t.t("account.danger.title")} />
      <p>{t.t("account.danger.body")}</p>
      {Arr.map(blockingWorkspaces, (w) => (
        <Banner tone="error" text={t.t("account.danger.blocked", { workspace: w.name })} />
      ))}
      <TextField
        id="kb-delete-account-confirm"
        label={t.t("account.danger.confirm", { email })}
        value={model.danger.confirmText}
        disabled={blocked}
        mono={true}
        onInput={(value) => send(Message.ChangedDeleteConfirm({ value }))}
      />
      <CardActions>
        <Button
          label={t.t("account.danger.submit")}
          variant="danger"
          disabled={!canSubmit}
          busy={model.danger.deleting}
          onClick={send(Message.ClickedDeleteAccount())}
        />
      </CardActions>
    </Card>
  );
};

const viewNotificationCell = (
  row: ViewModels.PreferenceRow,
  cell: ViewModels.PreferenceCell,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): Markup => (
  <div class="flex flex-col items-start gap-0.5">
    <Checkbox
      id={`kb-notif-${row.topic}-${cell.channel}`}
      label={textOf(t, cell.label)}
      checked={cell.enabled}
      disabled={cell.locked}
      onToggle={(enabled) =>
        send(Message.ToggledNotificationPref({ topic: row.topic, channel: cell.channel, enabled }))
      }
    />
    {cell.locked && (
      <span class={cn(ui.small, ui.muted, "pl-6.5")}>{t.t("account.notifications.mandatory")}</span>
    )}
  </div>
);

const viewNotificationRows = (
  rows: ReadonlyArray<ViewModels.PreferenceRow>,
  channels: ReadonlyArray<NotificationChannel>,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): Markup =>
  NotificationMatrix<ViewModels.PreferenceRow>({
    label: t.t("account.notifications.title"),
    topicHeader: t.t("account.notifications.title"),
    channels,
    rows,
    renderCell: (row, index) =>
      Option.match(Arr.get(row.cells, index), {
        onNone: () => "",
        onSome: (cell) => viewNotificationCell(row, cell, send, t),
      }),
    t,
  });

/** Push is configured on the server (VAPID key served); hides the push column otherwise. */
const pushEnabled = (model: Model): boolean => Remote.dataOf(model.push.status)?.enabled === true;

const viewPushDevice = (
  model: Model,
  row: ViewModels.PushDeviceRow,
  ctx: PageContext,
  send: Send<Message>,
): Markup => {
  const t = translator(ctx.locale);
  const busy = model.push.busyId === row.id;
  const notice = model.push.notice;
  return (
    <li class="@container flex flex-col gap-2 py-3 first:pt-1 last:pb-1" data-device={row.id}>
      <div class="flex flex-col gap-2 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-4">
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="font-semibold">{row.label}</span>
          <span class={cn(ui.small, ui.muted)}>
            {`${textOf(t, row.platform)} · ${t.t("account.pushDevices.lastSeen", {
              date: Format.formatDateTime({ locale: ctx.locale, instant: row.lastSeenAt }),
            })}`}
          </span>
        </div>
        <div class={cn(ui.row, "shrink-0")}>
          <Button
            label={t.t("account.pushDevices.test")}
            small={true}
            busy={busy}
            disabled={model.push.busyId !== null || model.push.enrolling}
            onClick={send(Message.ClickedTestPush({ id: row.id }))}
          />
          <Button
            label={t.t("account.pushDevices.remove")}
            small={true}
            variant="danger"
            disabled={model.push.busyId !== null || model.push.enrolling}
            onClick={send(Message.ClickedRemovePushDevice({ id: row.id }))}
          />
        </div>
      </div>
      {notice?.id === row.id && (
        <Banner
          tone={notice.sent ? "info" : "error"}
          text={textOf(t, ViewModels.pushTestText(notice.sent))}
        />
      )}
    </li>
  );
};

const ENROLL_ISSUE_TEXT = {
  unsupported: "account.pushDevices.unsupported",
  denied: "account.pushDevices.denied",
  failed: "account.pushDevices.enrollFailed",
} as const satisfies Record<PushEnrollIssue, I18n.MessageKey>;

const viewPushEnroll = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
): ReadonlyArray<Markup> => {
  const t = translator(ctx.locale);
  const issue = model.push.enrollIssue;
  return [
    ...(issue === null ? [] : [<Banner tone="error" text={t.t(ENROLL_ISSUE_TEXT[issue])} />]),
    <CardActions>
      <Button
        label={t.t("account.pushDevices.enroll")}
        busy={model.push.enrolling}
        disabled={model.push.busyId !== null || model.push.enrolling}
        onClick={send(Message.ClickedEnrollPush())}
      />
    </CardActions>,
  ];
};

const viewPushDevicesBody = (
  model: Model,
  ctx: PageContext,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): Markup => {
  const devices = model.push.devices;
  const rows = ViewModels.pushDeviceRows(Remote.dataOf(devices)?.devices ?? []);
  if (devices._tag === "Failed")
    return <Banner tone="error" text={textOf(t, devices.failure.text)} />;
  if (devices._tag === "Idle" || devices._tag === "Loading") {
    return <SkeletonTable headers={[t.t("account.pushDevices.title")]} rows={2} />;
  }
  if (rows.length === 0) return <EmptyState title={t.t("account.pushDevices.empty")} />;
  return (
    <ul class="m-0 flex list-none flex-col divide-y divide-outline-variant p-0">
      {Arr.map(rows, (row) => viewPushDevice(model, row, ctx, send))}
    </ul>
  );
};

const viewPushDevices = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  return (
    <Card>
      <CardTitle title={t.t("account.pushDevices.title")} />
      {viewPushDevicesBody(model, ctx, send, t)}
      {viewPushEnroll(model, ctx, send)}
    </Card>
  );
};

const viewDigestGroup = ({
  heading,
  topics,
  rows,
  modes,
  send,
  t,
}: {
  readonly heading: string;
  readonly topics: ReadonlyArray<AlertTopic>;
  readonly rows: ReadonlyArray<ViewModels.DigestRow>;
  readonly modes: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly send: Send<Message>;
  readonly t: ReturnType<typeof translator>;
}): Markup => (
  <div class="flex flex-col gap-2">
    <h3 class="text-sm font-semibold">{heading}</h3>
    <div data-slot="form-grid" class={ui.formGridAuto}>
      {Arr.map(
        Arr.filter(rows, (row) => topics.includes(row.topic)),
        (row) => (
          <SelectField
            id={`kb-digest-${row.topic}`}
            label={textOf(t, row.label)}
            value={row.mode}
            options={modes}
            onChange={(value) =>
              Schema.is(DigestMode)(value)
                ? send(Message.ChangedDigest({ topic: row.topic, mode: value }))
                : undefined
            }
          />
        ),
      )}
    </div>
  </div>
);

const viewDigest = (
  prefs: typeof NotificationPreferences.Type,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): Markup => {
  const modes = Arr.map(ViewModels.DIGEST_MODES, (mode) => ({
    value: mode,
    label: textOf(t, ViewModels.digestModeLabel(mode)),
  }));
  const rows = ViewModels.digestRows(prefs);
  return (
    <Card>
      <CardTitle title={t.t("account.notifications.digest.title")} />
      <div class="flex flex-col gap-6">
        {viewDigestGroup({
          heading: t.t("account.notifications.group.operational"),
          topics: ViewModels.OPERATIONAL_ALERT_TOPICS,
          rows,
          modes,
          send,
          t,
        })}
        {viewDigestGroup({
          heading: t.t("account.notifications.group.business"),
          topics: ViewModels.BUSINESS_ALERT_TOPICS,
          rows,
          modes,
          send,
          t,
        })}
      </div>
    </Card>
  );
};

const viewTiming = (
  model: Model,
  prefs: typeof NotificationPreferences.Type,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): Markup => {
  const quiet = prefs.quietHours;
  const zones = ViewModels.timeZoneOptions({
    supported: ViewModels.supportedTimeZones(),
    current: prefs.timeZone,
  });
  const invalid = model.quietHoursInvalid
    ? t.t("account.notifications.quietHours.invalid")
    : undefined;
  return (
    <Card>
      <CardTitle title={t.t("account.notifications.quietHours.title")} />
      <p class={ui.muted}>{textOf(t, ViewModels.quietHoursSummary(quiet))}</p>
      <SelectField
        id="kb-notif-time-zone"
        label={t.t("account.notifications.timeZone")}
        hint={t.t("account.notifications.timeZone.hint")}
        value={prefs.timeZone}
        searchable={true}
        options={Arr.map(zones, (zone) => ({ value: zone, label: zone }))}
        onChange={(timeZone) => send(Message.ChangedTimeZone({ timeZone }))}
      />
      <Checkbox
        id="kb-notif-quiet-enabled"
        label={t.t("account.notifications.quietHours.toggle")}
        checked={quiet.enabled}
        onToggle={(enabled) => send(Message.ChangedQuietHours({ ...quiet, enabled }))}
      />
      <div data-slot="form-grid" class={ui.formGridAuto}>
        <TextField
          id="kb-notif-quiet-start"
          type="time"
          label={t.t("account.notifications.quietHours.start")}
          value={quiet.start}
          error={invalid}
          disabled={!quiet.enabled}
          onInput={(start) => send(Message.ChangedQuietHours({ ...quiet, start }))}
        />
        <TextField
          id="kb-notif-quiet-end"
          type="time"
          label={t.t("account.notifications.quietHours.end")}
          value={quiet.end}
          disabled={!quiet.enabled}
          onInput={(end) => send(Message.ChangedQuietHours({ ...quiet, end }))}
        />
      </div>
    </Card>
  );
};

const viewNotificationsBody = (
  prefs: Model["notifications"],
  channels: ReturnType<typeof ViewModels.notificationChannels>,
  send: Send<Message>,
  t: ReturnType<typeof translator>,
): Markup => {
  if (prefs._tag === "Failed") {
    return (
      <Banner
        tone={"error"}
        text={textOf(t, prefs.failure.text)}
        action={
          <Button
            label={t.t("common.action.retry")}
            small={true}
            onClick={send(Message.ClickedRetry())}
          />
        }
      />
    );
  }
  if (prefs._tag === "Loaded" || prefs._tag === "Refreshing") {
    return viewNotificationRows(
      ViewModels.preferenceRowsFor({ prefs: prefs.data, channels }),
      channels,
      send,
      t,
    );
  }
  return <SkeletonTable headers={[t.t("account.notifications.title"), "", "", ""]} rows={5} />;
};

const viewNotifications = (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const prefs = model.notifications;
  const channels = ViewModels.notificationChannels({ push: pushEnabled(model), webhook: true });
  const body = viewNotificationsBody(prefs, channels, send, t);
  return (
    <div class={ui.stack}>
      <Card>
        <CardTitle title={t.t("account.notifications.title")} />
        {body}
      </Card>
      {(prefs._tag === "Loaded" || prefs._tag === "Refreshing") && [
        viewTiming(model, prefs.data, send, t),
        viewDigest(prefs.data, send, t),
      ]}
      {pushEnabled(model) && viewPushDevices(model, ctx, send)}
      <PersonalWebhooksSection
        state={model.personalWebhooks}
        ctx={ctx}
        act={(message) => send(Message.PersonalWebhooks({ message }))}
      />
    </div>
  );
};

const accountTabViews = {
  profile: viewProfile,
  appearance: viewAppearance,
  notifications: viewNotifications,
  security: viewSecurity,
  sessions: viewSessions,
  danger: viewDanger,
};

export const view: {
  (ctx: PageContext, send: Send<Message>): (model: Model) => Markup;
  (model: Model, ctx: PageContext, send: Send<Message>): Markup;
} = Fn.dual(3, (model: Model, ctx: PageContext, send: Send<Message>): Markup => {
  const t = translator(ctx.locale);
  const activeTab: AccountTab = model.route._tag === "Account" ? model.route.tab : "profile";

  const body = accountTabViews[activeTab](model, ctx, send);

  const subtitle =
    ctx.session._tag === "SignedIn" ? { subtitle: ctx.session.user.email } : undefined;
  return (
    <Page>
      <PageHeader title={t.t("account.title")} {...subtitle} />
      <Tabs
        label={t.t("account.title")}
        selected={activeTab}
        items={Arr.map(ACCOUNT_TABS, (tab) => ({
          id: tab,
          label: tabLabel(ctx.locale, tab),
          href: href({ _tag: "Account", tab }),
        }))}
      />
      {model.actionFailure !== null && (
        <Banner
          tone="error"
          text={textOf(t, model.actionFailure.text)}
          action={
            model.actionFailure.text.key === "error.unauthorized.reauthentication_required" ? (
              <a
                class={buttonVariants({ size: "small" })}
                href={href({ _tag: "SignIn", returnTo: href({ _tag: "Account", tab: activeTab }) })}
              >
                {t.t("common.action.signIn")}
              </a>
            ) : undefined
          }
        />
      )}
      {body}
    </Page>
  );
});
