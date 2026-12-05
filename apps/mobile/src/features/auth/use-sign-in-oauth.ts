import type { OAuthProviderId } from "@kvitbit/api-contract";

export interface GoogleSignInProps {
  readonly mode: "signin" | "signup";
  readonly invitationToken?: string | undefined;
  readonly returnTo: string | null;
  readonly disabled?: boolean;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly setErrorBanner: (error: string | null) => void;
}

export interface SignInOAuthState {
  readonly providers: ReadonlyArray<OAuthProviderId>;
  readonly onSelect: (provider: OAuthProviderId) => void;
}

const emptyProviders: ReadonlyArray<OAuthProviderId> = [];

// Web (/app/ PWA) uses cookie sessions rather than the native system-browser exchange.
export function useSignInOAuth(_props: GoogleSignInProps): SignInOAuthState {
  return { providers: emptyProviders, onSelect: () => undefined };
}
