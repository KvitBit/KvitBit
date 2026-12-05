import type { OAuthProviderId } from "@kvitbit/api-contract";
import type { GoogleSignInProps } from "./google-sign-in-button";

export interface SignInOAuthState {
  readonly providers: ReadonlyArray<OAuthProviderId>;
  readonly onSelect: (provider: OAuthProviderId) => void;
}

const emptyProviders: ReadonlyArray<OAuthProviderId> = [];

// Web (/app/ PWA) uses cookie sessions rather than the native system-browser exchange.
export function useSignInOAuth(_props: GoogleSignInProps): SignInOAuthState {
  return { providers: emptyProviders, onSelect: () => undefined };
}
