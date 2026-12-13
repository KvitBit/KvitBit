import * as Effect from "effect/Effect";
import { Redirect, router } from "expo-router";
import { useState } from "react";
import { authErrorText } from "../src/features/auth/auth-error-text";
import { useAuthClient } from "../src/features/auth/use-auth-client";
import { forkFeatureEffect } from "../src/features/ui-effect";
import { useI18n } from "../src/i18n/i18n-provider";
import { hrefOf } from "../src/navigation/routes";
import { useSession } from "../src/session/session-provider";
import { Banner, Button, Card, Screen, Text } from "../src/ui";

export default function PasskeySetupRoute() {
  const auth = useAuthClient();
  const { state: session } = useSession();
  const { t, text } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (session.status !== "signed-in" || !session.user.emailVerified) {
    return <Redirect href={hrefOf({ _tag: "SignIn", returnTo: "/passkey-setup" })} />;
  }

  const addPasskey = () => {
    if (busy === true) return;
    setBusy(true);
    setError(null);
    const registration = Effect.map(
      Effect.promise(() => auth.passkeyAdd(t("app.name"))),
      (result) => {
        setBusy(false);
        if (result._tag === "Ok") router.replace("/");
        else if (result._tag === "Err") setError(text(authErrorText(result.error)));
      },
    );
    forkFeatureEffect(registration);
  };

  return (
    <PasskeySetupCard email={session.user.email} busy={busy} error={error} onAdd={addPasskey} />
  );
}

function PasskeySetupCard({
  email,
  busy,
  error,
  onAdd,
}: {
  email: string;
  busy: boolean;
  error: string | null;
  onAdd: () => void;
}) {
  const { t, local } = useI18n();
  return (
    <Screen title={t("account.security.addPasskey")}>
      {error !== null && <Banner tone="error" text={error} />}
      <Card>
        <Text variant="bodyMedium">{email}</Text>
        <Text variant="bodyMedium">{t("auth.passkey.prompt")}</Text>
        <Button label={t("account.security.addPasskey")} onPress={onAdd} busy={busy} />
        <Button
          kind="text"
          disabled={busy}
          onPress={() => router.replace("/")}
          label={local({
            cs: "Prozatím přeskočit",
            en: "Skip for now",
            pl: "Pomiń na razie",
            sk: "Zatiaľ preskočiť",
            uk: "Поки пропустити",
            vi: "Tạm thời bỏ qua",
          })}
        />
      </Card>
    </Screen>
  );
}
