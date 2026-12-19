import type { OAuthProviderId } from "@kvitbit/api-contract";
import { forkFeatureEffect } from "../shared/ui-effect";
import { useOAuthSignIn } from "./use-google-sign-in";
import type { GoogleSignInProps, SignInOAuthState } from "./use-sign-in-oauth";

export function useSignInOAuth(props: GoogleSignInProps): SignInOAuthState {
  const { providers, submit } = useOAuthSignIn(props);
  return {
    providers,
    onSelect: (provider: OAuthProviderId) => {
      forkFeatureEffect(submit(provider));
    },
  };
}
