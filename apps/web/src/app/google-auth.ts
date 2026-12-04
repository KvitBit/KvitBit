import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { getPublicConfig, request, sendAuthRequest } from "./api";
import { currentSearch, leaveApp } from "./browser";
import { copy } from "./i18n";

const hasGoogleSignIn = Schema.is(Schema.Struct({ googleSignInEnabled: Schema.Literal(true) }));

export const loadGoogleSignIn = <Message>(
  result: (status: { enabled: boolean; callbackFailed: boolean }) => Message,
) =>
  request(getPublicConfig, hasGoogleSignIn, () => false).pipe(
    Effect.map((enabled) =>
      result({ enabled, callbackFailed: new URLSearchParams(currentSearch()).has("googleAuth") }),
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
    link: "Link Google account",
    unlink: "Unlink Google account",
    linkFailed: "Could not link your Google account. Try again.",
    unlinkFailed: "Could not unlink your Google account. Try again.",
    lastMethod: "Set up another sign-in method before unlinking Google.",
  },
  cs: {
    continue: "Pokračovat přes Google",
    failed: "Přihlášení přes Google se nezdařilo. Zkuste to znovu.",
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
