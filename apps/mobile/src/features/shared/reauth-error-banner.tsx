import { useI18n } from "../../i18n/i18n-provider";
import { navigate } from "../../navigation/routes";
import { Banner } from "../../ui";

/** Error banner that offers a Sign-in action returning to `returnTo` when re-auth is required. */
export function ReauthErrorBanner(props: {
  readonly text: string | null;
  readonly reauthRequired: boolean;
  readonly returnTo: string;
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
        onPress: () => navigate({ _tag: "SignIn", returnTo: props.returnTo }),
      }}
    />
  );
}
