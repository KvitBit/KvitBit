import { describeError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { safeReturnTo } from "../../navigation/return-to";
import { navigate } from "../../navigation/routes";
import { Banner, Button, EmptyState, MarkLoader, Screen, Text } from "../../ui";
import { verifiedSignInHref } from "../shared/auth-links";
import type { AuthClient } from "../shared/auth-port";
import { forkFeatureEffect } from "../shared/ui-effect";
import { useAuthClient } from "../shared/use-auth-client";

export type AuthLinkKind = "verify" | "magic" | "reset";
type AuthLinkStatus = "verifying" | "expired" | "error";

export function AuthLinkScreen(props: {
  readonly kind: AuthLinkKind;
  readonly token: string;
  readonly returnTo?: string;
  readonly authClient?: AuthClient;
}) {
  const { text } = useI18n();
  const contextAuth = useAuthClient();
  const auth = props.authClient ?? contextAuth;
  const returnTo = safeReturnTo(props.returnTo);

  const [status, setStatus] = useState<AuthLinkStatus>("verifying");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const { kind, token } = props;
  useEffect(() => {
    if (kind === "reset") {
      navigate({ _tag: "ResetPassword", token }, { replace: true });
      return;
    }
    if (token.length === 0) {
      setStatus("expired");
      return;
    }
    let live = true;
    const verify = Effect.map(
      Effect.promise(() => auth.verifyLink(kind, token)),
      (res) => {
        if (!live) return;
        if (res._tag === "Ok") {
          router.replace(res.value === null ? verifiedSignInHref(returnTo) : (returnTo ?? "/"));
          return;
        }
        if (res._tag === "Err" && res.error._tag === "NotFound") {
          setStatus("expired");
          return;
        }
        if (res._tag === "Err") {
          setStatus("error");
          setErrorMessage(text(describeError(res.error).text));
        }
      },
    );
    forkFeatureEffect(verify);
    return () => {
      live = false;
    };
  }, [auth, kind, token, returnTo, text]);

  return <AuthLinkStatusView status={status} errorMessage={errorMessage} />;
}

function AuthLinkStatusView({
  status,
  errorMessage,
}: {
  readonly status: AuthLinkStatus;
  readonly errorMessage: string | null;
}) {
  const { t } = useI18n();
  if (status === "verifying") {
    return (
      <Screen scroll={false}>
        <View className="flex-1 items-center justify-center gap-4 p-6">
          <MarkLoader height={72} label={t("auth.link.verifying")} />
          <Text variant="titleMedium" color="onSurfaceVariant" align="center">
            {t("auth.link.verifying")}
          </Text>
        </View>
      </Screen>
    );
  }

  if (status === "expired") {
    return (
      <Screen title={t("auth.link.expired.title")} maxWidth="narrow">
        <EmptyState
          title={t("auth.link.expired.title")}
          body={t("auth.link.expired.body")}
          action={{
            label: t("auth.link.sendNew"),
            onPress: () => navigate({ _tag: "SignIn" }, { replace: true }),
          }}
        />
      </Screen>
    );
  }

  return (
    <Screen title={t("common.state.error")} maxWidth="narrow">
      <Banner tone="error" text={errorMessage ?? t("auth.genericError")} />
      <Button
        label={t("common.action.signIn")}
        onPress={() => navigate({ _tag: "SignIn" }, { replace: true })}
      />
    </Screen>
  );
}
