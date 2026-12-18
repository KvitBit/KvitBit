import { OAuthProviderId } from "@kvitbit/api-contract";
import { byLocale, type Localized } from "@kvitbit/domain";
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
  sharedDevice,
}: {
  provider: OAuthProviderId;
  path: "/sign-in/social" | "/link-social";
  callbackURL: string;
  errorPath: string;
  invitationToken?: string | undefined;
  /** A sign-in start from a shared device (`SHARED_DEVICE_HEADER`). */
  sharedDevice?: boolean | undefined;
}) =>
  sendAuthRequest({
    path,
    method: "POST",
    sharedDevice,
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

type OAuthCopy = Readonly<Record<OAuthCopyKey, (name: string) => string>>;

const OAUTH_COPY: Localized<OAuthCopy> = {
  cs: {
    continue: (name) => `Pokračovat přes ${name}`,
    failed: (name) => `Přihlášení přes ${name} se nezdařilo. Zkuste to znovu.`,
    nonAuthoritativeEmail: () =>
      "K přihlášení přes Google potřebujete adresu Gmail nebo Google Workspace. Pokud u Googlu používáte jinou adresu, nejdřív se přihlaste e-mailem a pak propojte Google v části Účet → Zabezpečení.",
    invitationEmailMismatch: (name) =>
      `E-mailová adresa vašeho účtu ${name} se neshoduje s adresou v pozvánce. Použijte e-mail, na který vám přišla pozvánka.`,
    emailNotVerified: (name) =>
      `Váš účet ${name} nemá ověřenou e-mailovou adresu. Ověřte ji u poskytovatele nebo se přihlaste e-mailem.`,
    unlink: (name) => `Odpojit účet ${name}`,
    linkFailed: (name) => `Účet ${name} se nepodařilo propojit. Zkuste to znovu.`,
    unlinkFailed: (name) => `Účet ${name} se nepodařilo odpojit. Zkuste to znovu.`,
    lastMethod: (name) => `Před odpojením účtu ${name} nastavte jiný způsob přihlášení.`,
  },
  en: {
    continue: (name) => `Continue with ${name}`,
    failed: (name) => `${name} sign-in failed. Try again.`,
    nonAuthoritativeEmail: () =>
      "Google sign-in requires a Gmail or Google Workspace address. If you use another address with Google, sign in with email first, then link Google under Account → Security.",
    invitationEmailMismatch: (name) =>
      `Your ${name} account email does not match the invitation. Use the email address the invitation was sent to.`,
    emailNotVerified: (name) =>
      `Your ${name} account does not have a verified email address. Verify it with ${name} or sign in with email.`,
    unlink: (name) => `Unlink ${name} account`,
    linkFailed: (name) => `Could not link your ${name} account. Try again.`,
    unlinkFailed: (name) => `Could not unlink your ${name} account. Try again.`,
    lastMethod: (name) => `Set up another sign-in method before unlinking ${name}.`,
  },
  pl: {
    continue: (name) => `Kontynuuj przez ${name}`,
    failed: (name) => `Logowanie przez ${name} nie powiodło się. Spróbuj ponownie.`,
    nonAuthoritativeEmail: () =>
      "Logowanie przez Google wymaga adresu Gmail lub Google Workspace. Jeśli w Google używasz innego adresu, najpierw zaloguj się e-mailem, a potem połącz Google w sekcji Konto → Bezpieczeństwo.",
    invitationEmailMismatch: (name) =>
      `Adres e-mail Twojego konta ${name} nie zgadza się z adresem w zaproszeniu. Użyj adresu e-mail, na który wysłano zaproszenie.`,
    emailNotVerified: (name) =>
      `Twoje konto ${name} nie ma zweryfikowanego adresu e-mail. Zweryfikuj go w serwisie ${name} lub zaloguj się e-mailem.`,
    unlink: (name) => `Odłącz konto ${name}`,
    linkFailed: (name) => `Nie udało się połączyć konta ${name}. Spróbuj ponownie.`,
    unlinkFailed: (name) => `Nie udało się odłączyć konta ${name}. Spróbuj ponownie.`,
    lastMethod: (name) => `Zanim odłączysz konto ${name}, skonfiguruj inną metodę logowania.`,
  },
  sk: {
    continue: (name) => `Pokračovať cez ${name}`,
    failed: (name) => `Prihlásenie cez ${name} sa nepodarilo. Skúste to znova.`,
    nonAuthoritativeEmail: () =>
      "Na prihlásenie cez Google potrebujete adresu Gmail alebo Google Workspace. Ak v Google používate inú adresu, najprv sa prihláste e-mailom a potom prepojte Google v časti Účet → Zabezpečenie.",
    invitationEmailMismatch: (name) =>
      `E-mailová adresa vášho účtu ${name} sa nezhoduje s adresou v pozvánke. Použite e-mail, na ktorý vám prišla pozvánka.`,
    emailNotVerified: (name) =>
      `Váš účet ${name} nemá overenú e-mailovú adresu. Overte ju u poskytovateľa alebo sa prihláste e-mailom.`,
    unlink: (name) => `Odpojiť účet ${name}`,
    linkFailed: (name) => `Účet ${name} sa nepodarilo prepojiť. Skúste to znova.`,
    unlinkFailed: (name) => `Účet ${name} sa nepodarilo odpojiť. Skúste to znova.`,
    lastMethod: (name) => `Pred odpojením účtu ${name} nastavte iný spôsob prihlásenia.`,
  },
  uk: {
    continue: (name) => `Продовжити через ${name}`,
    failed: (name) => `Не вдалося увійти через ${name}. Спробуйте ще раз.`,
    nonAuthoritativeEmail: () =>
      "Для входу через Google потрібна адреса Gmail або Google Workspace. Якщо в Google ви використовуєте іншу адресу, спершу увійдіть через електронну пошту, а потім під’єднайте Google у розділі Обліковий запис → Безпека.",
    invitationEmailMismatch: (name) =>
      `Email-адреса вашого облікового запису ${name} не збігається з адресою в запрошенні. Використайте адресу, на яку надійшло запрошення.`,
    emailNotVerified: (name) =>
      `Ваш обліковий запис ${name} не має підтвердженої email-адреси. Підтвердьте її в ${name} або увійдіть через електронну пошту.`,
    unlink: (name) => `Від’єднати обліковий запис ${name}`,
    linkFailed: (name) => `Не вдалося під’єднати обліковий запис ${name}. Спробуйте ще раз.`,
    unlinkFailed: (name) => `Не вдалося від’єднати обліковий запис ${name}. Спробуйте ще раз.`,
    lastMethod: (name) =>
      `Перш ніж від’єднати обліковий запис ${name}, налаштуйте інший спосіб входу.`,
  },
  vi: {
    continue: (name) => `Tiếp tục với ${name}`,
    failed: (name) => `Đăng nhập bằng ${name} thất bại. Vui lòng thử lại.`,
    nonAuthoritativeEmail: () =>
      "Để đăng nhập bằng Google, bạn cần địa chỉ Gmail hoặc Google Workspace. Nếu bạn dùng địa chỉ khác với Google, hãy đăng nhập bằng email trước, sau đó liên kết Google trong Tài khoản → Bảo mật.",
    invitationEmailMismatch: (name) =>
      `Email của tài khoản ${name} không khớp với lời mời. Hãy dùng địa chỉ email đã nhận lời mời.`,
    emailNotVerified: (name) =>
      `Tài khoản ${name} của bạn chưa có địa chỉ email đã xác minh. Hãy xác minh email với ${name} hoặc đăng nhập bằng email.`,
    unlink: (name) => `Hủy liên kết tài khoản ${name}`,
    linkFailed: (name) => `Không thể liên kết tài khoản ${name}. Vui lòng thử lại.`,
    unlinkFailed: (name) => `Không thể hủy liên kết tài khoản ${name}. Vui lòng thử lại.`,
    lastMethod: (name) =>
      `Hãy thiết lập phương thức đăng nhập khác trước khi hủy liên kết ${name}.`,
  },
};

export const oauthCopy = (input: {
  locale: Locale;
  provider: OAuthProviderId;
  key: OAuthCopyKey;
}): string => byLocale(input.locale, OAUTH_COPY)[input.key](PROVIDER_NAMES[input.provider]);

export const googleCopy = (input: { locale: Locale; key: OAuthCopyKey }) =>
  oauthCopy({ locale: input.locale, provider: "google", key: input.key });

const isLastMethodRefusal = Schema.is(
  Schema.TaggedStruct("AuthResponseError", {
    json: Schema.Struct({ code: Schema.Literal("FAILED_TO_UNLINK_LAST_ACCOUNT") }),
  }),
);
const isReauthRequired = Schema.is(
  Schema.TaggedStruct("Unauthorized", {
    reason: Schema.Literal("reauthentication_required"),
  }),
);

export const unlinkGoogle = (accountId: string) =>
  sendAuthRequest({ path: "/unlink-account", method: "POST", body: { accountId } }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ status: Schema.Literal(true) }))),
    Effect.match({
      onSuccess: () => null,
      onFailure: (failure) => {
        if (isReauthRequired(failure)) return "reauthenticationRequired" as const;
        if (isLastMethodRefusal(failure)) return "lastMethod" as const;
        return "unlinkFailed" as const;
      },
    }),
  );

export { unlinkGoogle as unlinkOAuthAccount };
