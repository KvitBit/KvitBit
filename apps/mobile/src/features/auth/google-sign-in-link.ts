import type { OAuthProviderId } from "@kvitbit/api-contract";
import * as Str from "effect/String";

export const googleCallback = "kvitbit://auth/google";
const codePattern = /^[A-Za-z0-9_-]{43}$/u;

export interface OAuthCallbackInput {
  readonly provider: OAuthProviderId;
  readonly href: string;
}

export const oauthCallbackFor = (provider: OAuthProviderId): string => `kvitbit://auth/${provider}`;

export const isOAuthCallback = ({ provider, href }: OAuthCallbackInput): boolean => {
  const base = oauthCallbackFor(provider);
  return href === base || Str.startsWith(`${base}?`)(href);
};

export const oauthCallbackCode = ({ provider, href }: OAuthCallbackInput): string | null => {
  if (!isOAuthCallback({ provider, href })) return null;
  const base = oauthCallbackFor(provider);
  const query = new URLSearchParams(Str.slice(base.length)(href));
  const code = query.get("code");
  return !query.has("error") && code !== null && codePattern.test(code) ? code : null;
};

export type OAuthMobileError =
  | "failed"
  | "google_email_not_authoritative"
  | "google_invitation_email_mismatch"
  | "oauth_email_not_verified"
  | "oauth_invitation_email_mismatch";

export const oauthCallbackError = ({ provider, href }: OAuthCallbackInput): OAuthMobileError => {
  if (!isOAuthCallback({ provider, href })) return "failed";
  const base = oauthCallbackFor(provider);
  const error = new URLSearchParams(Str.slice(base.length)(href)).get("error");
  switch (error) {
    case "google_email_not_authoritative":
    case "google_invitation_email_mismatch":
    case "oauth_email_not_verified":
    case "oauth_invitation_email_mismatch":
      return error;
    default:
      return "failed";
  }
};

export const isGoogleCallback = (href: string): boolean =>
  isOAuthCallback({ provider: "google", href });
export const googleCallbackCode = (href: string): string | null =>
  oauthCallbackCode({ provider: "google", href });
export const googleCallbackError = (href: string): OAuthMobileError =>
  oauthCallbackError({ provider: "google", href });
