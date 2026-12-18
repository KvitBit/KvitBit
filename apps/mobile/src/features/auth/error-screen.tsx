import { router } from "expo-router";
import { useI18n } from "../../i18n/i18n-provider";
import { useSession } from "../../session/session-provider";
import { EmptyState, Screen, Text } from "../../ui";
import type { ErrorKind } from "./auth-links";

export function ErrorScreen(props: { readonly kind: ErrorKind; readonly requestId?: string }) {
  const { t, local } = useI18n();
  const { state } = useSession();
  const title =
    props.kind === "invalid_link"
      ? local({
          cs: "Neplatný odkaz",
          en: "Invalid link",
          pl: "Nieprawidłowy link",
          sk: "Neplatný odkaz",
          uk: "Недійсне посилання",
          vi: "Liên kết không hợp lệ",
        })
      : t(`public.error.${props.kind}.title`);
  const body =
    props.kind === "invalid_link"
      ? t("auth.link.expired.body")
      : t(`public.error.${props.kind}.body`);
  const retry = props.kind === "offline" || props.kind === "server";
  const signIn = !retry && state.status !== "signed-in";
  let actionLabel = t("common.action.goHome");
  if (retry) actionLabel = t("common.action.retry");
  else if (signIn) actionLabel = t("common.action.signIn");
  const action = {
    label: actionLabel,
    onPress: () => router.replace(signIn ? "/sign-in" : "/"),
  };

  return (
    <Screen title={title} maxWidth="narrow">
      <EmptyState title={title} body={body} action={action} />
      {props.kind === "server" && props.requestId !== undefined && props.requestId.length > 0 && (
        <Text variant="meta" color="onSurfaceVariant" align="center">
          {t("public.error.server.requestId", { requestId: props.requestId })}
        </Text>
      )}
    </Screen>
  );
}
