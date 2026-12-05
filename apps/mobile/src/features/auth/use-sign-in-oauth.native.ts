import type { OAuthProviderId } from "@kvitbit/api-contract";
import { forkFeatureEffect } from "../ui-effect";
import type { GoogleSignInProps } from "./google-sign-in-button";
import { useOAuthSignIn } from "./use-google-sign-in";
import type { SignInOAuthState } from "./use-sign-in-oauth";

export function useSignInOAuth(props: GoogleSignInProps): SignInOAuthState {
  const { providers, submit } = useOAuthSignIn(props);
  return {
    providers,
    onSelect: (provider: OAuthProviderId) => {
      forkFeatureEffect(submit(provider));
    },
  };
}
