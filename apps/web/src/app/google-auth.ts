import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { getPublicConfig, request, sendAuthRequest } from "./api";
import { currentSearch, leaveApp } from "./browser";
import { copy } from "./i18n";

const hasGoogleSignIn = Schema.is(Schema.Struct({ googleSignInEnabled: Schema.Literal(true) }));

export const GoogleCallbackError = Schema.NullOr(
  Schema.Literals(["failed", "nonAuthoritativeEmail", "invitationEmailMismatch"]),
);
export type GoogleCallbackError = typeof GoogleCallbackError.Type;

const googleCallbackError = (search: string): GoogleCallbackError => {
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

export const loadGoogleSignIn = <Message>(
  result: (status: { enabled: boolean; callbackError: GoogleCallbackError }) => Message,
) =>
  request(getPublicConfig, hasGoogleSignIn, () => false).pipe(
    Effect.map((enabled) =>
      result({ enabled, callbackError: googleCallbackError(currentSearch()) }),
    ),
  );

const googleErrorCallback = (path: string) =>
  `${path}${Str.includes("?")(path) ? "&" : "?"}googleAuth=failed`;

const decodeRedirect = Schema.decodeUnknownEffect(
  Schema.Struct({ url: Schema.String, redirect: Schema.Literal(true) }),
);

export const startGoogleAuth = ({
  path,
  callbackURL,
  errorPath,
  invitationToken,
}: {
  path: "/sign-in/social" | "/link-social";
  callbackURL: string;
  errorPath: string;
  invitationToken?: string | undefined;
}) =>
  sendAuthRequest({
    path,
    method: "POST",
    body: {
      provider: "google",
      callbackURL,
      errorCallbackURL: googleErrorCallback(errorPath),
      additionalData: invitationToken === undefined ? {} : { invitationToken },
    },
  }).pipe(
    Effect.flatMap(decodeRedirect),
    Effect.flatMap(({ url }) =>
      Effect.try({ try: () => new URL(url), catch: () => "invalid-url" as const }).pipe(
        Effect.filterOrFail(
          (target) => target.origin === "https://accounts.google.com",
          () => "unexpected-origin" as const,
        ),
        Effect.flatMap((target) => leaveApp(target.href)),
      ),
    ),
    Effect.isSuccess,
  );

const translations = copy({
  en: {
    continue: "Continue with Google",
    failed: "Google sign-in failed. Try again.",
    nonAuthoritativeEmail:
      "Google sign-in requires a Gmail or Google Workspace address. If you use another address with Google, sign in with email first, then link Google under Account → Security.",
    invitationEmailMismatch:
      "Your Google account email does not match the invitation. Use the email address the invitation was sent to.",
    link: "Link Google account",
    unlink: "Unlink Google account",
    linkFailed: "Could not link your Google account. Try again.",
    unlinkFailed: "Could not unlink your Google account. Try again.",
    lastMethod: "Set up another sign-in method before unlinking Google.",
  },
  cs: {
    continue: "Pokračovat přes Google",
    failed: "Přihlášení přes Google se nezdařilo. Zkuste to znovu.",
    nonAuthoritativeEmail:
      "K přihlášení přes Google potřebujete adresu Gmail nebo Google Workspace. Pokud u Googlu používáte jinou adresu, nejdřív se přihlaste e-mailem a pak propojte Google v části Účet → Zabezpečení.",
    invitationEmailMismatch:
      "E-mailová adresa vašeho účtu Google se neshoduje s adresou v pozvánce. Použijte e-mail, na který vám přišla pozvánka.",
    link: "Propojit účet Google",
    unlink: "Odpojit účet Google",
    linkFailed: "Účet Google se nepodařilo propojit. Zkuste to znovu.",
    unlinkFailed: "Účet Google se nepodařilo odpojit. Zkuste to znovu.",
    lastMethod: "Před odpojením účtu Google nastavte jiný způsob přihlášení.",
  },
});

export const googleCopy = (input: {
  locale: Parameters<typeof translations>[0];
  key: Parameters<typeof translations>[1];
}) => translations(input.locale, input.key);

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
