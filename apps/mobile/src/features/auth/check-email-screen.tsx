import { describeError } from "@kvitbit/ui-port/api";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import MailCheck from "lucide-react-native/icons/mail-check";
import { useEffect, useState } from "react";
import { View } from "react-native";
import { useI18n } from "../../i18n/i18n-provider";
import { safeReturnTo } from "../../navigation/return-to";
import { navigate } from "../../navigation/routes";
import { Banner, Button, Card, Icon, Screen, Text, useOverlay } from "../../ui";
import type { AuthClient, AuthResult } from "../shared/auth-port";
import { runFeatureCallback, runFeatureEffect } from "../shared/ui-effect";
import { useAuthClient } from "../shared/use-auth-client";

const RESEND_COOLDOWN_SECONDS = 60;

export function CheckEmailScreen(props: {
  readonly email: string;
  readonly initialCooldown?: number;
  readonly returnTo?: string;
  readonly resend?: () => Promise<AuthResult<void>>;
  readonly onWrongEmail?: () => void;
  readonly authClient?: AuthClient;
}) {
  const { t, text } = useI18n();
  const overlay = useOverlay();
  const contextAuth = useAuthClient();
  const auth = props.authClient ?? contextAuth;

  const [cooldown, setCooldown] = useResendCooldown(props.initialCooldown);
  const [busy, setBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const resendDisabled = cooldown > 0 || props.email.length === 0;

  const handleResend = () =>
    runFeatureEffect(
      Effect.gen(function* () {
        if (resendDisabled) return;
        setBusy(true);
        setErrorBanner(null);
        const { resend } = props;
        const res =
          resend === undefined
            ? yield* Effect.promise(() =>
                auth.resendVerification(props.email, safeReturnTo(props.returnTo)),
              )
            : yield* Effect.promise(resend);
        setBusy(false);

        if (res._tag === "Ok") {
          setCooldown(RESEND_COOLDOWN_SECONDS);
          overlay.toast(t("auth.checkEmail.resent"));
          return;
        }
        if (res._tag === "Cancelled") return;
        setErrorBanner(text(describeError(res.error).text));
      }),
    );

  return (
    <Screen title={t("auth.checkEmail.title")} back maxWidth="narrow">
      {errorBanner !== null && <Banner tone="error" text={errorBanner} />}
      <Card>
        <View className="items-center py-2">
          <Icon icon={MailCheck} size={32} color="primary" />
        </View>
        <Text variant="bodyLarge" align="center">
          {t("auth.checkEmail.body", { email: props.email })}
        </Text>
        <Button
          label={
            cooldown > 0
              ? t("auth.checkEmail.resendIn", { seconds: cooldown })
              : t("auth.checkEmail.resend")
          }
          onPress={() => {
            handleResend();
          }}
          disabled={resendDisabled}
          busy={busy}
          testID="check-email-resend"
        />
        <Button
          kind="text"
          label={t("auth.checkEmail.wrongEmail")}
          onPress={props.onWrongEmail ?? (() => navigate({ _tag: "SignIn" }, { replace: true }))}
          testID="check-email-back"
        />
      </Card>
    </Screen>
  );
}

function useResendCooldown(initialCooldown: number | undefined) {
  const [cooldown, setCooldown] = useState(initialCooldown ?? RESEND_COOLDOWN_SECONDS);

  useEffect(() => {
    if (cooldown <= 0) return;
    const interrupt = runFeatureCallback({
      effect: Effect.sleep("1 second"),
      onExit: (exit) => {
        if (Exit.isSuccess(exit)) setCooldown((prev) => Math.max(0, prev - 1));
      },
    });
    return () => interrupt();
  }, [cooldown]);

  return [cooldown, setCooldown] as const;
}
