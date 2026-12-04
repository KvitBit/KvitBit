import { useI18n } from "../../i18n/i18n-provider";
import { Button } from "../../ui";
import { forkFeatureEffect } from "../ui-effect";
import type { GoogleSignInProps } from "./google-sign-in-button";
import { useGoogleSignIn } from "./use-google-sign-in";

export function GoogleSignInButton(props: GoogleSignInProps) {
  const { local } = useI18n();
  const { available, submit } = useGoogleSignIn(props);
  if (!available) return null;
  return (
    <Button
      kind="tonal"
      label={local({ en: "Continue with Google", cs: "Pokračovat přes Google" })}
      disabled={props.disabled === true || props.busy}
      testID="google-sign-in"
      onPress={() => {
        forkFeatureEffect(submit());
      }}
    />
  );
}
