import { enumText } from "@kvitbit/ui-port/i18n";
import * as Arr from "effect/Array";
import ShieldAlert from "lucide-react-native/icons/shield-exclamation-point";
import Trash2 from "lucide-react-native/icons/trash";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { hrefOf } from "../../navigation/routes";
import { useSession } from "../../session/session-provider";
import {
  Button,
  Card,
  ListRow,
  ListSkeleton,
  RemoteView,
  Section,
  Text,
  TextField,
} from "../../ui";
import type { AuthClient } from "../shared/auth-port";
import { ReauthErrorBanner } from "../shared/reauth-error-banner";
import { useAuthClient } from "../shared/use-auth-client";
import { useAccountDanger, useAccountFeedback, type useAccountForms } from "./account-forms";

export function AccountDanger({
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

        <RemoteView
          state={workspaces.state}
          onRetry={workspaces.reload}
          loading={<ListSkeleton rows={2} showLeading={false} showTrailing={false} />}
        >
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

/** Standalone Delete account section for Settings -> Danger zone. */
export function DeleteAccountSection(props: {
  readonly authClient?: AuthClient;
  readonly returnTo?: string;
}) {
  const { state } = useSession();
  const contextAuth = useAuthClient();
  const auth = props.authClient ?? contextAuth;
  const user = state.status === "signed-in" ? state.user : null;
  const feedback = useAccountFeedback(auth);
  const danger = useAccountDanger({
    auth,
    feedback,
    tab: "danger",
    userId: user?.id,
    userEmail: user?.email,
  });

  return (
    <View className="gap-4">
      <ReauthErrorBanner
        text={feedback.errorBanner}
        reauthRequired={feedback.reauthRequired}
        returnTo={props.returnTo ?? hrefOf({ _tag: "Account", tab: "danger" })}
      />
      <AccountDanger form={danger} busy={feedback.busy} />
    </View>
  );
}
