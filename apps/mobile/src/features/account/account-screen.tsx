import type { ThemeContrast, ThemeMode, ThemeStyle } from "@kvitbit/domain/contract";
import { enumText } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { KeyRound, LogOut, MonitorSmartphone, ShieldAlert, Trash2 } from "lucide-react-native";
import { useEffect } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { useSession } from "../../session/session-provider";
import { useAppTheme } from "../../theme/theme-provider";
import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  ListRow,
  Loading,
  LocaleSelect,
  RemoteView,
  Screen,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
  useWindowSizeClass,
} from "../../ui";
import type { AuthClient, PasskeyView, SessionView } from "../auth/auth-port";
import { useAuthClient } from "../auth/use-auth-client";
import { NotificationPreferences } from "../notifications/notification-preferences";
import { forkFeatureEffect } from "../ui-effect";
import { useAccountForms } from "./account-forms";
import type { AccountTab } from "./account-tab";

export function AccountScreen(props: {
  readonly tab: AccountTab;
  readonly onTabChange: (tab: AccountTab) => void;
  readonly authClient?: AuthClient;
  /** Mounted in the workspace shell, whose wide rail or drawer replaces Back. */
  readonly inWorkspace?: boolean;
}) {
  const { t } = useI18n();
  const { isWide } = useWindowSizeClass();
  const { state } = useSession();
  const contextAuth = useAuthClient();
  const auth = props.authClient ?? contextAuth;
  const user = state.status === "signed-in" ? state.user : null;
  const { feedback, profile, passkeys, password, sessions, danger } = useAccountForms({
    auth,
    initialName: user?.name ?? "",
    tab: props.tab,
    userId: user?.id,
    userEmail: user?.email,
  });
  const { busy, errorBanner, setErrorBanner, handleSignOut } = feedback;
  const { loadPasskeys } = passkeys;
  const { loadSessions } = sessions;

  useEffect(() => {
    setErrorBanner(null);
    if (props.tab === "security") forkFeatureEffect(Effect.promise(loadPasskeys));
    if (props.tab === "sessions") forkFeatureEffect(Effect.promise(loadSessions));
  }, [props.tab, loadPasskeys, loadSessions, setErrorBanner]);

  const tabs = {
    profile: (
      <AccountProfile
        form={profile}
        busy={busy}
        email={user?.email ?? null}
        handleSignOut={handleSignOut}
      />
    ),
    appearance: <AccountAppearance />,
    security: (
      <>
        <PasskeysSection passkeyForm={passkeys} busy={busy} />
        <PasswordSection form={password} busy={busy} />
      </>
    ),
    sessions: <AccountSessions form={sessions} busy={busy} handleSignOut={handleSignOut} />,
    notifications: <NotificationPreferences />,
    danger: <AccountDanger form={danger} busy={busy} />,
  };
  return (
    <Screen title={t("account.title")} back={!(isWide && props.inWorkspace === true)}>
      <SegmentedChoice<AccountTab>
        value={props.tab}
        onChange={props.onTabChange}
        choices={[
          { value: "profile", label: t("account.profile.title") },
          { value: "appearance", label: t("account.appearance.title") },
          { value: "security", label: t("account.security.title") },
          { value: "sessions", label: t("account.security.sessions") },
          { value: "notifications", label: t("account.notifications.title") },
          { value: "danger", label: t("account.danger.title") },
        ]}
      />

      {errorBanner !== null && <Banner tone="error" text={errorBanner} />}

      {tabs[props.tab]}
    </Screen>
  );
}

function AccountProfile({
  form,
  busy,
  email,
  handleSignOut,
}: {
  readonly form: ReturnType<typeof useAccountForms>["profile"];
  readonly busy: boolean;
  readonly email: string | null;
  readonly handleSignOut: () => void;
}) {
  const { t, locale, setLocale } = useI18n();
  const {
    name,
    setName,
    newEmail,
    setNewEmail,
    emailChangeSent,
    handleSaveName,
    handleChangeEmail,
  } = form;
  return (
    <>
      <Section title={t("account.profile.title")}>
        <Card>
          <TextField
            label={t("account.profile.name")}
            value={name}
            onChangeText={setName}
            disabled={busy}
            testID="account-name"
          />
          <Button
            label={t("common.action.save")}
            onPress={handleSaveName}
            busy={busy}
            testID="account-save-name"
          />
          <LocaleSelect
            label={t("account.profile.language")}
            value={locale}
            onChange={setLocale}
            testID="account-language"
          />
        </Card>
      </Section>

      <Section title={t("account.profile.email")}>
        <Card>
          {email !== null && (
            <Text variant="bodyMedium" color="onSurfaceVariant">
              {email}
            </Text>
          )}
          {emailChangeSent !== null && (
            <Banner
              tone="info"
              text={t("account.profile.emailChangeSent", { email: emailChangeSent })}
            />
          )}
          <TextField
            label={t("account.profile.changeEmail")}
            value={newEmail}
            onChangeText={setNewEmail}
            keyboardType="email-address"
            autoCapitalize="none"
            disabled={busy}
            testID="account-new-email"
          />
          <Button
            kind="tonal"
            label={t("account.profile.changeEmail")}
            onPress={handleChangeEmail}
            disabled={Str.trim(newEmail).length === 0}
            busy={busy}
            testID="account-change-email"
          />
        </Card>
      </Section>

      <Button
        kind="danger"
        icon={LogOut}
        label={t("common.action.signOut")}
        onPress={handleSignOut}
        busy={busy}
        testID="account-sign-out"
      />
    </>
  );
}

function AccountAppearance() {
  const { t, text } = useI18n();
  const appTheme = useAppTheme();
  return (
    <Section title={t("account.appearance.title")}>
      <Card>
        <SegmentedChoice<ThemeMode>
          label={t("account.appearance.mode")}
          value={appTheme.preference.mode}
          onChange={(mode) => appTheme.setPreference({ ...appTheme.preference, mode })}
          choices={[
            { value: "system", label: text(enumText({ name: "themeMode", value: "system" })) },
            { value: "light", label: text(enumText({ name: "themeMode", value: "light" })) },
            { value: "dark", label: text(enumText({ name: "themeMode", value: "dark" })) },
          ]}
        />
        <SegmentedChoice<ThemeStyle>
          label={t("account.appearance.style")}
          value={appTheme.preference.style}
          onChange={(style) => appTheme.setPreference({ ...appTheme.preference, style })}
          choices={[
            {
              value: "elegant",
              label: text(enumText({ name: "themeStyle", value: "elegant" })),
            },
            { value: "cozy", label: text(enumText({ name: "themeStyle", value: "cozy" })) },
          ]}
        />
        <SegmentedChoice<ThemeContrast>
          label={t("account.appearance.contrast")}
          value={appTheme.preference.contrast}
          onChange={(contrast) => appTheme.setPreference({ ...appTheme.preference, contrast })}
          choices={[
            {
              value: "standard",
              label: text(enumText({ name: "themeContrast", value: "standard" })),
            },
            {
              value: "medium",
              label: text(enumText({ name: "themeContrast", value: "medium" })),
            },
            { value: "high", label: text(enumText({ name: "themeContrast", value: "high" })) },
          ]}
        />
        {appTheme.dynamicAvailable && (
          <SwitchRow
            label={t("account.appearance.dynamicColor")}
            description={t("account.appearance.dynamicColorHint")}
            value={appTheme.preference.dynamicColor}
            onChange={(dynamicColor) =>
              appTheme.setPreference({ ...appTheme.preference, dynamicColor })
            }
          />
        )}
      </Card>
    </Section>
  );
}

function PasskeysSection({
  passkeyForm,
  busy,
}: {
  readonly passkeyForm: ReturnType<typeof useAccountForms>["passkeys"];
  readonly busy: boolean;
}) {
  const { t } = useI18n();
  const { newPasskeyName, setNewPasskeyName, handleAddPasskey } = passkeyForm;
  return (
    <Section title={t("account.security.passkeys")}>
      <Card>
        <View className="flex-row items-end gap-2">
          <View className="flex-1">
            <TextField
              label={t("account.security.passkeyName")}
              value={newPasskeyName}
              onChangeText={setNewPasskeyName}
              disabled={busy}
              testID="passkey-name-input"
            />
          </View>
          <Button
            kind="tonal"
            icon={KeyRound}
            label={t("account.security.addPasskey")}
            onPress={handleAddPasskey}
            busy={busy}
            testID="passkey-add-btn"
          />
        </View>

        <PasskeyList passkeyForm={passkeyForm} busy={busy} />
      </Card>
    </Section>
  );
}

function PasskeyList({
  passkeyForm,
  busy,
}: {
  readonly passkeyForm: ReturnType<typeof useAccountForms>["passkeys"];
  readonly busy: boolean;
}) {
  const { t } = useI18n();
  const { passkeys } = passkeyForm;
  if (passkeys === null) return <Loading />;
  if (passkeys.length === 0) return <EmptyState title={t("account.security.noPasskeys")} />;
  return Arr.map(passkeys, (pk) => (
    <PasskeyRow key={pk.id} pk={pk} form={passkeyForm} busy={busy} />
  ));
}

function PasskeyRow({
  pk,
  form,
  busy,
}: {
  readonly pk: PasskeyView;
  readonly form: ReturnType<typeof useAccountForms>["passkeys"];
  readonly busy: boolean;
}) {
  const { t } = useI18n();
  const {
    renamingId,
    renameText,
    setRenameText,
    startRename,
    cancelRename,
    handleRenamePasskey,
    handleRemovePasskey,
  } = form;
  return (
    <View className="gap-1">
      {renamingId === pk.id ? (
        <View className="flex-row items-end gap-2">
          <View className="flex-1">
            <TextField
              label={t("account.security.passkeyName")}
              value={renameText}
              onChangeText={setRenameText}
              disabled={busy}
            />
          </View>
          <Button
            label={t("common.action.save")}
            onPress={() => handleRenamePasskey(pk.id)}
            busy={busy}
          />
          <Button kind="text" label={t("common.action.cancel")} onPress={() => cancelRename()} />
        </View>
      ) : (
        <>
          <ListRow leading={KeyRound} title={pk.name} subtitle={Str.slice(0, 10)(pk.createdAt)} />
          <View className="flex-row justify-end gap-2">
            <Button
              kind="text"
              label={t("common.action.rename")}
              onPress={() => {
                startRename(pk);
              }}
              disabled={busy}
            />
            <Button
              kind="text"
              label={t("common.action.remove")}
              onPress={() => handleRemovePasskey(pk)}
              disabled={busy}
              testID={`passkey-remove-${pk.id}`}
            />
          </View>
        </>
      )}
    </View>
  );
}

function PasswordSection({
  form,
  busy,
}: {
  readonly form: ReturnType<typeof useAccountForms>["password"];
  readonly busy: boolean;
}) {
  const { t } = useI18n();
  const {
    currentPassword,
    setCurrentPassword,
    nextPassword,
    setNextPassword,
    confirmPassword,
    setConfirmPassword,
    revokeOthers,
    setRevokeOthers,
    handleChangePassword,
  } = form;
  return (
    <Section title={t("account.security.changePassword")}>
      <Card>
        <TextField
          label={t("account.security.currentPassword")}
          value={currentPassword}
          onChangeText={setCurrentPassword}
          secureTextEntry
          disabled={busy}
          testID="change-password-current"
        />
        <TextField
          label={t("account.security.newPassword")}
          value={nextPassword}
          onChangeText={setNextPassword}
          supporting={t("auth.signUp.passwordHint")}
          secureTextEntry
          disabled={busy}
          testID="change-password-next"
        />
        <TextField
          label={t("auth.resetPassword.confirmPassword")}
          value={confirmPassword}
          onChangeText={setConfirmPassword}
          secureTextEntry
          disabled={busy}
          testID="change-password-confirm"
        />
        <SwitchRow
          label={t("account.security.signOutOthers")}
          value={revokeOthers}
          onChange={setRevokeOthers}
          disabled={busy}
        />
        <Button
          label={t("account.security.changePassword")}
          onPress={handleChangePassword}
          busy={busy}
          testID="change-password-submit"
        />
      </Card>
    </Section>
  );
}

function AccountSessions({
  form,
  busy,
  handleSignOut,
}: {
  readonly form: ReturnType<typeof useAccountForms>["sessions"];
  readonly busy: boolean;
  readonly handleSignOut: () => void;
}) {
  const { t } = useI18n();
  const { sessions, handleRevokeSession } = form;
  return (
    <Section
      title={t("account.security.sessions")}
      action={
        <Button
          kind="text"
          label={t("account.security.signOutOthers")}
          onPress={() => handleRevokeSession("others")}
          disabled={busy}
          testID="sessions-revoke-others"
        />
      }
    >
      <Card>
        <SessionList sessions={sessions} busy={busy} onRevoke={handleRevokeSession} />
      </Card>
      <Button
        kind="danger"
        icon={LogOut}
        label={t("common.action.signOut")}
        onPress={handleSignOut}
        busy={busy}
        testID="sessions-sign-out"
      />
    </Section>
  );
}

function SessionList({
  sessions,
  busy,
  onRevoke,
}: {
  readonly sessions: ReadonlyArray<SessionView> | null;
  readonly busy: boolean;
  readonly onRevoke: (id: string) => void;
}) {
  const { t } = useI18n();
  if (sessions === null) return <Loading />;
  if (sessions.length === 0) return <EmptyState title={t("common.state.empty")} />;
  return Arr.map(sessions, (s) => <SessionRow key={s.id} s={s} busy={busy} onRevoke={onRevoke} />);
}

function SessionRow({
  s,
  busy,
  onRevoke,
}: {
  readonly s: SessionView;
  readonly busy: boolean;
  readonly onRevoke: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <View className="gap-1">
      <ListRow
        leading={MonitorSmartphone}
        title={s.userAgent ?? t("common.state.unknown")}
        subtitle={Arr.join(
          Arr.filter(
            [s.ipAddress, Str.slice(0, 10)(s.createdAt)],
            (part): part is string => part !== null && part !== "",
          ),
          " · ",
        )}
        badge={
          s.current ? <Badge tone="info" label={t("account.security.thisDevice")} /> : undefined
        }
      />
      {!s.current && (
        <View className="flex-row justify-end gap-2">
          <Button
            kind="text"
            label={t("account.security.revokeSession")}
            onPress={() => onRevoke(s.id)}
            disabled={busy}
            testID={`session-revoke-${s.id}`}
          />
        </View>
      )}
    </View>
  );
}

function AccountDanger({
  form,
  busy,
}: {
  readonly form: ReturnType<typeof useAccountForms>["danger"];
  readonly busy: boolean;
}) {
  const { t, text } = useI18n();
  const {
    workspaces,
    deleteEmail,
    setDeleteEmail,
    deletePassword,
    setDeletePassword,
    expectedEmail,
    confirmed,
    handleDeleteAccount,
  } = form;
  return (
    <Section title={t("account.danger.title")}>
      <Card>
        <View className="flex-row items-center gap-2">
          <ShieldAlert size={20} />
          <Text variant="bodyMedium">{t("account.danger.body")}</Text>
        </View>

        <RemoteView state={workspaces.state} onRetry={workspaces.reload}>
          {(list) =>
            list.length === 0 ? null : (
              <View>
                {Arr.map(list, (ws) => (
                  <ListRow
                    key={ws.id}
                    title={ws.name}
                    subtitle={text(enumText({ name: "role", value: ws.role }))}
                  />
                ))}
              </View>
            )
          }
        </RemoteView>

        <TextField
          label={t("account.danger.confirm", { email: expectedEmail })}
          value={deleteEmail}
          onChangeText={setDeleteEmail}
          autoCapitalize="none"
          keyboardType="email-address"
          disabled={busy}
          testID="delete-account-phrase"
        />
        <TextField
          label={t("common.field.password")}
          value={deletePassword}
          onChangeText={setDeletePassword}
          supporting={t("common.state.optional")}
          secureTextEntry
          disabled={busy}
          testID="delete-account-password"
        />
        <Button
          kind="danger"
          icon={Trash2}
          label={t("account.danger.submit")}
          onPress={handleDeleteAccount}
          disabled={!confirmed}
          busy={busy}
          testID="delete-account-submit"
        />
      </Card>
    </Section>
  );
}
