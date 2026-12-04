export interface GoogleSignInProps {
  readonly mode: "signin" | "signup";
  readonly invitationToken?: string;
  readonly returnTo: string | null;
  readonly disabled?: boolean;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly setErrorBanner: (error: string | null) => void;
}

// The system-browser exchange is used by native builds. Web uses its cookie session.
export function GoogleSignInButton(_props: GoogleSignInProps) {
  return null;
}
