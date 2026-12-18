import type { ThemeContrast, ThemeMode, ThemeStyle, WorkspaceSlug } from "@kvitbit/domain/contract";
import { formatInstantDate } from "@kvitbit/ui-port/format";
import { enumText } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { router } from "expo-router";
import KeyRound from "lucide-react-native/icons/key-round";
import LogOut from "lucide-react-native/icons/log-out";
import { type ComponentRef, useEffect, useRef } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { hrefOf, navigate } from "../../navigation/routes";
import { useSession } from "../../session/session-provider";
import { useAppTheme } from "../../theme/theme-provider";
import {
  Banner,
  Button,
  Card,
  chipVariants,
  EmptyState,
  IconButton,
  ListRow,
  ListSkeleton,
  LocaleSelect,
  Screen,
  Section,
  SegmentedChoice,
  SwitchRow,
  Text,
  TextField,
} from "../../ui";
import type { AuthClient, PasskeyView } from "../auth/auth-port";
import { useAuthClient } from "../auth/use-auth-client";
import { NotificationPreferences } from "../notifications/notification-preferences";
import { AutosaveStatus } from "../shared/autosave-status";
import { forkFeatureEffect } from "../ui-effect";
import { AccountDanger } from "./account-danger";
import { useAccountFeedback, useAccountForms } from "./account-forms";
import { AccountMenuCard } from "./account-menu";
import { AccountSessions } from "./account-sessions";
import { ACCOUNT_MENU_TABS, type AccountTab, accountTabTitleKey } from "./account-tab";

export function AccountIndexScreen(props: {
  readonly ws: WorkspaceSlug;
  readonly authClient?: AuthClient;
}) {
  const { t } = useI18n();
  const contextAuth = useAuthClient();
  const auth = props.authClient ?? contextAuth;
  const { busy, handleSignOut } = useAccountFeedback(auth);

  return (
    <Screen
      title={t("account.title")}
      back="compact-only"
      actions={
        <IconButton
          icon={LogOut}
          label={t("common.action.signOut")}
          onPress={handleSignOut}
          disabled={busy}
          testID="account-sign-out"
        />
      }
    >
      <AccountMenuCard ws={props.ws} testIdPrefix="account-nav" />
    </Screen>
  );
}

function AccountTabs({ active }: { readonly active: AccountTab }) {
  const { t } = useI18n();
  const strip = useRef<ComponentRef<typeof ScrollView>>(null);
  return (
    <ScrollView
      horizontal
      ref={strip}
      accessibilityLabel={t("account.title")}
      contentContainerClassName="gap-2 py-1"
      keyboardShouldPersistTaps="handled"
    >
      {Arr.map(ACCOUNT_MENU_TABS, (tab) => {
        const selected = tab === active;
        return (
          <Pressable
            key={tab}
            testID={`account-tab-${tab}`}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            onLayout={
              selected
                ? (event) =>
                    strip.current?.scrollTo({ x: event.nativeEvent.layout.x, animated: false })
                : undefined
            }
            onPress={() => router.setParams({ tab })}
            className={chipVariants({ selected })}
          >
            <Text
              variant="labelLarge"
              color={selected ? "onSecondaryContainer" : "onSurfaceVariant"}
            >
              {t(accountTabTitleKey(tab))}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export function AccountScreen(props: {
  readonly tab: AccountTab;
  readonly authClient?: AuthClient;
}) {
  const { t } = useI18n();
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
  const { busy, errorBanner, reauthRequired, setErrorBanner, handleSignOut } = feedback;
  const { loadPasskeys } = passkeys;
  const { loadSessions } = sessions;
  const retrySessions = () => {
    forkFeatureEffect(Effect.promise(loadSessions));
  };

  useEffect(() => {
    setErrorBanner(null);
    if (props.tab === "security") forkFeatureEffect(Effect.promise(loadPasskeys));
    if (props.tab === "sessions") forkFeatureEffect(Effect.promise(loadSessions));
  }, [props.tab, loadPasskeys, loadSessions, setErrorBanner]);

  const tabs = {
    profile: <AccountProfile form={profile} busy={busy} email={user?.email ?? null} />,
    appearance: <AccountAppearance />,
    security: (
      <>
        <PasskeysSection passkeyForm={passkeys} busy={busy} />
        <PasswordSection form={password} busy={busy} />
      </>
    ),
    sessions: (
      <AccountSessions
        sessions={sessions.sessions}
        failed={sessions.failedLoad}
        busy={busy}
        onRevoke={sessions.handleRevokeSession}
        onRetry={retrySessions}
      />
    ),
    notifications: <NotificationPreferences />,
    danger: <AccountDanger form={danger} busy={busy} />,
  };
  return (
    <Screen
      title={t(accountTabTitleKey(props.tab))}
      back
      actions={
        <IconButton
          icon={LogOut}
          label={t("common.action.signOut")}
          onPress={handleSignOut}
          disabled={busy}
          testID="account-sign-out"
        />
      }
    >
      <AccountTabs active={props.tab} />
      <AccountErrorBanner text={errorBanner} reauthRequired={reauthRequired} tab={props.tab} />

      {tabs[props.tab]}
    </Screen>
  );
}

function AccountErrorBanner(props: {
  readonly text: string | null;
  readonly reauthRequired: boolean;
  readonly tab: AccountTab;
}) {
  const { t } = useI18n();
  if (props.text === null) return null;
  if (!props.reauthRequired) return <Banner tone="error" text={props.text} />;
  return (
    <Banner
      tone="error"
      text={props.text}
      action={{
        label: t("common.action.signIn"),
        onPress: () =>
          navigate({
            _tag: "SignIn",
            returnTo: hrefOf({ _tag: "Account", tab: props.tab }),
          }),
      }}
    />
  );
}

function AccountProfile({
  form,
  busy,
  email,
}: {
  readonly form: ReturnType<typeof useAccountForms>["profile"];
  readonly busy: boolean;
  readonly email: string | null;
}) {
  const { t, locale, setLocale } = useI18n();
  const { name, setName, nameAutosave, newEmail, setNewEmail, emailChangeSent, handleChangeEmail } =
    form;
  return (
    <>
      <Section title={t("account.profile.title")}>
        <Card>
          <TextField
            label={t("account.profile.name")}
            value={name}
            onChangeText={setName}
            onBlur={nameAutosave.flush}
            disabled={busy}
            testID="account-name"
          />
          <AutosaveStatus state={nameAutosave.state} onRetry={nameAutosave.retry} />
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
            action={
              <Button
                kind="tonal"
                label={t("account.profile.changeEmail")}
                onPress={handleChangeEmail}
                disabled={Str.trim(newEmail).length === 0}
                busy={busy}
                testID="account-change-email"
              />
            }
          />
        </Card>
      </Section>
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
        <TextField
          label={t("account.security.passkeyName")}
          value={newPasskeyName}
          onChangeText={setNewPasskeyName}
          disabled={busy}
          testID="passkey-name-input"
          action={
            <Button
              kind="tonal"
              icon={KeyRound}
              label={t("common.action.add")}
              accessibilityLabel={t("account.security.addPasskey")}
              onPress={handleAddPasskey}
              busy={busy}
              testID="passkey-add-btn"
            />
          }
        />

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
  const { passkeys, failedLoad, loadPasskeys } = passkeyForm;
  if (passkeys === null) {
    if (failedLoad) {
      return (
        <EmptyState
          title={t("account.security.passkeys")}
          action={{
            label: t("common.action.retry"),
            onPress: () => forkFeatureEffect(Effect.promise(loadPasskeys)),
          }}
        />
      );
    }
    return <ListSkeleton rows={2} showTrailing={false} />;
  }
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
  const { locale, t } = useI18n();
  const {
    renamingId,
    renameText,
    setRenameText,
    renameAutosave,
    startRename,
    finishRename,
    handleRemovePasskey,
  } = form;
  return (
    <View className="gap-1">
      {renamingId === pk.id ? (
        <View className="gap-1">
          <TextField
            label={t("account.security.passkeyName")}
            value={renameText}
            onChangeText={setRenameText}
            onBlur={finishRename}
            disabled={busy}
            testID="passkey-rename-input"
          />
          <AutosaveStatus state={renameAutosave.state} onRetry={renameAutosave.retry} />
        </View>
      ) : (
        <>
          <ListRow
            leading={KeyRound}
            title={pk.name}
            subtitle={
              pk.createdAt === "" ? "—" : formatInstantDate({ locale, instant: pk.createdAt })
            }
          />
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
