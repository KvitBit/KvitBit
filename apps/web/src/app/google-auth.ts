import { OAuthProviderId } from "@kvitbit/api-contract";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { getPublicConfig, request, sendAuthRequest } from "./api";
import { currentSearch, leaveApp } from "./browser";
import type { Locale } from "./prefs";

const isOAuthProvider = Schema.is(OAuthProviderId);
const hasGoogleSignIn = Schema.is(Schema.Struct({ googleSignInEnabled: Schema.Literal(true) }));

export const GoogleCallbackError = Schema.NullOr(
  Schema.Literals(["failed", "nonAuthoritativeEmail", "invitationEmailMismatch"]),
);
export type GoogleCallbackError = typeof GoogleCallbackError.Type;

export const OAuthErrorKey = Schema.Literals([
  "failed",
  "nonAuthoritativeEmail",
  "invitationEmailMismatch",
  "emailNotVerified",
]);
export type OAuthErrorKey = typeof OAuthErrorKey.Type;

export const OAuthCallbackError = Schema.NullOr(
  Schema.Struct({ provider: OAuthProviderId, error: OAuthErrorKey }),
);
export type OAuthCallbackError = typeof OAuthCallbackError.Type;

export const googleCallbackError = (search: string): GoogleCallbackError => {
  const params = new URLSearchParams(search);
  if (!params.has("googleAuth")) return null;
  switch (params.get("error")) {
    case "google_email_not_authoritative":
      return "nonAuthoritativeEmail";
    case "google_invitation_email_mismatch":
      return "invitationEmailMismatch";
    default:
      return "failed";
  }
};

export const oauthCallbackError = (search: string): OAuthCallbackError => {
  const params = new URLSearchParams(search);
  if (params.has("googleAuth")) {
    const legacy = googleCallbackError(search);
    return legacy === null ? null : { provider: "google", error: legacy };
  }
  if (!params.has("oauthAuth")) return null;
  const rawProvider = params.get("provider");
  const provider: OAuthProviderId =
    rawProvider !== null && isOAuthProvider(rawProvider) ? rawProvider : "google";
  switch (params.get("error")) {
    case "google_email_not_authoritative":
      return { provider, error: "nonAuthoritativeEmail" };
    case "google_invitation_email_mismatch":
    case "oauth_invitation_email_mismatch":
      return { provider, error: "invitationEmailMismatch" };
    case "google_email_not_verified":
    case "oauth_email_not_verified":
      return { provider, error: "emailNotVerified" };
    default:
      return { provider, error: "failed" };
  }
};

const emptyProviders: ReadonlyArray<OAuthProviderId> = [];

const extractProviders = (value: {
  readonly oauthProviders?: ReadonlyArray<OAuthProviderId> | undefined;
  readonly googleSignInEnabled?: boolean | undefined;
}): ReadonlyArray<OAuthProviderId> => {
  if (value.oauthProviders !== undefined) return value.oauthProviders;
  return value.googleSignInEnabled === true ? ["google"] : emptyProviders;
};

export const loadOAuthSignIn = <Message>(
  result: (status: {
    providers: ReadonlyArray<OAuthProviderId>;
    callbackError: OAuthCallbackError;
  }) => Message,
) =>
  request(getPublicConfig, extractProviders, () => emptyProviders).pipe(
    Effect.map((providers) =>
      result({ providers, callbackError: oauthCallbackError(currentSearch()) }),
    ),
  );

export const loadGoogleSignIn = <Message>(
  result: (status: { enabled: boolean; callbackError: GoogleCallbackError }) => Message,
) =>
  request(getPublicConfig, hasGoogleSignIn, () => false).pipe(
    Effect.map((enabled) =>
      result({ enabled, callbackError: googleCallbackError(currentSearch()) }),
    ),
  );

const oauthErrorCallback = (provider: OAuthProviderId, path: string) => {
  const sep = Str.includes("?")(path) ? "&" : "?";
  return provider === "google"
    ? `${path}${sep}googleAuth=failed`
    : `${path}${sep}oauthAuth=failed&provider=${provider}`;
};

const ALLOWED_PROVIDER_ORIGINS: Readonly<Record<OAuthProviderId, string>> = {
  google: "https://accounts.google.com",
  github: "https://github.com",
  gitlab: "https://gitlab.com",
  chatgpt: "https://auth.openai.com",
};

const decodeRedirect = Schema.decodeUnknownEffect(
  Schema.Struct({ url: Schema.String, redirect: Schema.Literal(true) }),
);

export const startOAuth = ({
  provider,
  path,
  callbackURL,
  errorPath,
  invitationToken,
}: {
  provider: OAuthProviderId;
  path: "/sign-in/social" | "/link-social";
  callbackURL: string;
  errorPath: string;
  invitationToken?: string | undefined;
}) =>
  sendAuthRequest({
    path,
    method: "POST",
    body: {
      provider,
      callbackURL,
      errorCallbackURL: oauthErrorCallback(provider, errorPath),
      additionalData: invitationToken === undefined ? {} : { invitationToken },
    },
  }).pipe(
    Effect.flatMap(decodeRedirect),
    Effect.flatMap(({ url }) =>
      Effect.try({ try: () => new URL(url), catch: () => "invalid-url" as const }).pipe(
        Effect.filterOrFail(
          (target) => target.origin === ALLOWED_PROVIDER_ORIGINS[provider],
          () => "unexpected-origin" as const,
        ),
        Effect.flatMap((target) => leaveApp(target.href)),
      ),
    ),
    Effect.isSuccess,
  );

export const startGoogleAuth = (input: {
  path: "/sign-in/social" | "/link-social";
  callbackURL: string;
  errorPath: string;
  invitationToken?: string | undefined;
}) => startOAuth({ ...input, provider: "google" });

const PROVIDER_NAMES: Readonly<Record<OAuthProviderId, string>> = {
  google: "Google",
  github: "GitHub",
  gitlab: "GitLab",
  chatgpt: "ChatGPT",
};

export type OAuthCopyKey =
  | "continue"
  | "failed"
  | "nonAuthoritativeEmail"
  | "invitationEmailMismatch"
  | "emailNotVerified"
  | "unlink"
  | "linkFailed"
  | "unlinkFailed"
  | "lastMethod";

export const oauthCopy = (input: {
  locale: Locale;
  provider: OAuthProviderId;
  key: OAuthCopyKey;
}): string => {
  const name = PROVIDER_NAMES[input.provider];
  if (input.locale === "cs") {
    switch (input.key) {
      case "continue":
        return `Pokračovat přes ${name}`;
      case "failed":
        return `Přihlášení přes ${name} se nezdařilo. Zkuste to znovu.`;
      case "nonAuthoritativeEmail":
        return "K přihlášení přes Google potřebujete adresu Gmail nebo Google Workspace. Pokud u Googlu používáte jinou adresu, nejdřív se přihlaste e-mailem a pak propojte Google v části Účet → Zabezpečení.";
      case "invitationEmailMismatch":
        return `E-mailová adresa vašeho účtu ${name} se neshoduje s adresou v pozvánce. Použijte e-mail, na který vám přišla pozvánka.`;
      case "emailNotVerified":
        return `Váš účet ${name} nemá ověřenou e-mailovou adresu. Ověřte ji u poskytovatele nebo se přihlaste e-mailem.`;
      case "unlink":
        return `Odpojit účet ${name}`;
      case "linkFailed":
        return `Účet ${name} se nepodařilo propojit. Zkuste to znovu.`;
      case "unlinkFailed":
        return `Účet ${name} se nepodařilo odpojit. Zkuste to znovu.`;
      case "lastMethod":
        return `Před odpojením účtu ${name} nastavte jiný způsob přihlášení.`;
    }
  }
  switch (input.key) {
    case "continue":
      return `Continue with ${name}`;
    case "failed":
      return `${name} sign-in failed. Try again.`;
    case "nonAuthoritativeEmail":
      return "Google sign-in requires a Gmail or Google Workspace address. If you use another address with Google, sign in with email first, then link Google under Account → Security.";
    case "invitationEmailMismatch":
      return `Your ${name} account email does not match the invitation. Use the email address the invitation was sent to.`;
    case "emailNotVerified":
      return `Your ${name} account does not have a verified email address. Verify it with ${name} or sign in with email.`;
    case "unlink":
      return `Unlink ${name} account`;
    case "linkFailed":
      return `Could not link your ${name} account. Try again.`;
    case "unlinkFailed":
      return `Could not unlink your ${name} account. Try again.`;
    case "lastMethod":
      return `Set up another sign-in method before unlinking ${name}.`;
  }
};

export const googleCopy = (input: { locale: Locale; key: OAuthCopyKey }) =>
  oauthCopy({ locale: input.locale, provider: "google", key: input.key });

const isLastMethodRefusal = Schema.is(
  Schema.TaggedStruct("AuthResponseError", {
    json: Schema.Struct({ code: Schema.Literal("FAILED_TO_UNLINK_LAST_ACCOUNT") }),
  }),
);

export const unlinkGoogle = (accountId: string) =>
  sendAuthRequest({ path: "/unlink-account", method: "POST", body: { accountId } }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ status: Schema.Literal(true) }))),
    Effect.match({
      onSuccess: () => null,
      onFailure: (failure) =>
        isLastMethodRefusal(failure) ? ("lastMethod" as const) : ("unlinkFailed" as const),
    }),
  );

export { unlinkGoogle as unlinkOAuthAccount };
