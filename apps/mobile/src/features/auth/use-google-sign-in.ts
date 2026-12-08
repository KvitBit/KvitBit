import { OAuthProviderId } from "@kvitbit/api-contract";
import { Routes } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  CryptoDigestAlgorithm,
  CryptoEncoding,
  digestStringAsync,
  getRandomBytesAsync,
} from "expo-crypto";
import { router } from "expo-router";
import { openAuthSessionAsync } from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import type { LocalCopy } from "../../i18n/i18n-context";
import { useI18n } from "../../i18n/i18n-provider";
import { toBase64Url } from "../../platform/passkeys/passkey-codec";
import { fromMobilePromise } from "../../runtime/request-intent";
import type { Session } from "../../session/session-context";
import { useSession } from "../../session/session-provider";
import { mobileApiFetch } from "../../updates/app-version";
import { forkFeatureEffect } from "../ui-effect";
import {
  type OAuthMobileError,
  oauthCallbackCode,
  oauthCallbackError,
  oauthCallbackFor,
} from "./google-sign-in-link";
import type { GoogleSignInProps } from "./use-sign-in-oauth";

const encodeVerifier = Schema.encodeEffect(Schema.Uint8ArrayFromBase64Url);
const preparedTicket = Schema.Struct({ ticket: Schema.String });
const oauthConfig = Schema.Struct({
  googleSignInEnabled: Schema.optional(Schema.Boolean),
  oauthProviders: Schema.Array(OAuthProviderId).pipe(Schema.optional),
});

const checkAvailability = Effect.fn("OAuthSignIn.availability")(function* (origin: string) {
  const response = yield* HttpClient.get(new URL("/api/v1/config", origin));
  const config = yield* HttpClientResponse.filterStatusOk(response).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(oauthConfig)),
  );
  if (config.oauthProviders !== undefined) return config.oauthProviders;
  return config.googleSignInEnabled === true ? (["google"] as const) : ([] as const);
}, Effect.timeout("10 seconds"));

const emptyProviders: ReadonlyArray<OAuthProviderId> = [];

function useOAuthProviders(origin: string): ReadonlyArray<OAuthProviderId> {
  const [state, setState] = useState<{
    readonly origin: string;
    readonly providers: ReadonlyArray<OAuthProviderId>;
  }>({ origin: "", providers: emptyProviders });
  useEffect(() => {
    const fiber = forkFeatureEffect(
      checkAvailability(origin).pipe(
        // @effect-diagnostics-next-line strictEffectProvide:off
        Effect.provide(FetchHttpClient.layer),
        Effect.provideServiceEffect(FetchHttpClient.Fetch, mobileApiFetch),
        Effect.orElseSucceed(() => emptyProviders),
        Effect.tap((providers) => Effect.sync(() => setState({ origin, providers }))),
      ),
    );
    return () => fiber.interruptUnsafe();
  }, [origin]);
  return state.origin === origin ? state.providers : emptyProviders;
}

const invitationFor = (props: GoogleSignInProps): string | undefined => {
  if (props.invitationToken !== undefined) return props.invitationToken;
  if (props.returnTo === null) return undefined;
  const route = Option.getOrUndefined(Routes.fromPath(props.returnTo, "/"));
  return route?._tag === "Invitation" ? route.token : undefined;
};

const PROVIDER_NAMES: Readonly<Record<OAuthProviderId, string>> = {
  google: "Google",
  github: "GitHub",
  gitlab: "GitLab",
  chatgpt: "ChatGPT",
};

const errorCopyFor = (provider: OAuthProviderId, error: OAuthMobileError): LocalCopy => {
  const name = PROVIDER_NAMES[provider];
  switch (error) {
    case "google_email_not_authoritative":
      return {
        en: "To continue with Google, use a Gmail or Google Workspace account. If you already have a Kvitbit account, sign in another way and link your other Google account in Account Security on the web.",
        cs: "Pro přihlášení přes Google použijte účet Gmail nebo Google Workspace. Pokud už máte účet Kvitbit, přihlaste se jiným způsobem a propojte svůj další účet Google v nastavení zabezpečení účtu na webu.",
        pl: "Aby kontynuować przez Google, użyj konta Gmail lub Google Workspace. Jeśli masz już konto Kvitbit, zaloguj się w inny sposób i połącz swoje drugie konto Google w ustawieniach bezpieczeństwa konta w wersji internetowej.",
        sk: "Na prihlásenie cez Google použite účet Gmail alebo Google Workspace. Ak už máte účet Kvitbit, prihláste sa iným spôsobom a prepojte svoj ďalší účet Google v nastaveniach zabezpečenia účtu na webe.",
        uk: "Щоб продовжити через Google, використайте обліковий запис Gmail або Google Workspace. Якщо у вас уже є обліковий запис Kvitbit, увійдіть іншим способом і прив’яжіть інший обліковий запис Google у розділі «Безпека» облікового запису у вебверсії.",
        vi: "Để tiếp tục với Google, hãy dùng tài khoản Gmail hoặc Google Workspace. Nếu bạn đã có tài khoản Kvitbit, hãy đăng nhập bằng cách khác và liên kết tài khoản Google còn lại trong mục Bảo mật tài khoản trên web.",
      };
    case "google_invitation_email_mismatch":
      return {
        en: "Use the Gmail or Google Workspace account that matches your invitation email. If you already have a Kvitbit account, you can link another Google account in Account Security on the web.",
        cs: "Použijte účet Gmail nebo Google Workspace se stejnou e-mailovou adresou jako v pozvánce. Pokud už máte účet Kvitbit, další účet Google můžete propojit v nastavení zabezpečení účtu na webu.",
        pl: "Użyj konta Gmail lub Google Workspace z tym samym adresem e-mail co w zaproszeniu. Jeśli masz już konto Kvitbit, możesz połączyć kolejne konto Google w ustawieniach bezpieczeństwa konta w wersji internetowej.",
        sk: "Použite účet Gmail alebo Google Workspace s rovnakou e-mailovou adresou ako v pozvánke. Ak už máte účet Kvitbit, ďalší účet Google môžete prepojiť v nastaveniach zabezpečenia účtu na webe.",
        uk: "Використайте обліковий запис Gmail або Google Workspace з тією самою email-адресою, що й у запрошенні. Якщо у вас уже є обліковий запис Kvitbit, ви можете прив’язати інший обліковий запис Google у розділі «Безпека» облікового запису у вебверсії.",
        vi: "Hãy dùng tài khoản Gmail hoặc Google Workspace có cùng địa chỉ email với lời mời. Nếu bạn đã có tài khoản Kvitbit, bạn có thể liên kết thêm tài khoản Google trong mục Bảo mật tài khoản trên web.",
      };
    case "oauth_invitation_email_mismatch":
      return {
        en: `Use the ${name} account that matches your invitation email.`,
        cs: `Použijte účet ${name} se stejnou e-mailovou adresou jako v pozvánce.`,
        pl: `Użyj konta ${name} z tym samym adresem e-mail co w zaproszeniu.`,
        sk: `Použite účet ${name} s rovnakou e-mailovou adresou ako v pozvánke.`,
        uk: `Використайте обліковий запис ${name} з тією самою email-адресою, що й у запрошенні.`,
        vi: `Hãy dùng tài khoản ${name} có cùng địa chỉ email với lời mời.`,
      };
    case "oauth_email_not_verified":
      return {
        en: `Your ${name} account does not have a verified email address.`,
        cs: `Váš účet ${name} nemá ověřenou e-mailovou adresu.`,
        pl: `Twoje konto ${name} nie ma zweryfikowanego adresu e-mail.`,
        sk: `Váš účet ${name} nemá overenú e-mailovú adresu.`,
        uk: `Ваш обліковий запис ${name} не має підтвердженої email-адреси.`,
        vi: `Tài khoản ${name} của bạn chưa có địa chỉ email đã xác minh.`,
      };
    default:
      return {
        en: `Couldn’t continue with ${name}. Try again.`,
        cs: `Přihlášení přes ${name} se nezdařilo. Zkuste to znovu.`,
        pl: `Nie udało się zalogować przez ${name}. Spróbuj ponownie.`,
        sk: `Prihlásenie cez ${name} sa nepodarilo. Skúste to znova.`,
        uk: `Не вдалося увійти через ${name}. Спробуйте ще раз.`,
        vi: `Không thể tiếp tục với ${name}. Vui lòng thử lại.`,
      };
  }
};

const mobileEndpoints = (provider: OAuthProviderId) =>
  provider === "google"
    ? {
        prepare: "/google-mobile/prepare",
        start: "/api/auth/google-mobile/start",
        exchange: "/google-mobile/exchange",
      }
    : {
        prepare: "/oauth-mobile/prepare",
        start: "/api/auth/oauth-mobile/start",
        exchange: "/oauth-mobile/exchange",
      };

const prepareAuthUrl = Effect.fn("OAuthSignIn.prepare")(function* (
  session: Session,
  props: GoogleSignInProps,
  provider: OAuthProviderId,
  verifier: string,
) {
  const hash = yield* fromMobilePromise(() =>
    digestStringAsync(CryptoDigestAlgorithm.SHA256, verifier, { encoding: CryptoEncoding.BASE64 }),
  );
  const endpoints = mobileEndpoints(provider);
  const prepared = yield* fromMobilePromise(() =>
    session.auth(endpoints.prepare, {
      method: "POST",
      body: {
        ...(provider === "google" ? undefined : { provider }),
        challenge: toBase64Url(hash),
        mode: props.mode,
        invitationToken: invitationFor(props),
      },
    }),
  );
  if (!prepared.ok) return null;
  const { ticket } = yield* Schema.decodeUnknownEffect(preparedTicket)(prepared.body);
  const url = new URL(endpoints.start, session.origin);
  url.searchParams.set("ticket", ticket);
  if (provider !== "google") url.searchParams.set("provider", provider);
  return url.href;
});

const exchangeSessionCode = Effect.fn("OAuthSignIn.exchange")(function* (
  session: Session,
  provider: OAuthProviderId,
  code: string,
  verifier: string,
) {
  const response = yield* fromMobilePromise(() =>
    session.auth(mobileEndpoints(provider).exchange, {
      method: "POST",
      body: { code, verifier },
    }),
  );
  if (!response.ok || response.token === null) return "failed" as const;
  const signedIn = yield* fromMobilePromise(() => session.signedIn(response.token));
  return signedIn ? ("signed-in" as const) : ("failed" as const);
});

const signInWithProvider = Effect.fn("OAuthSignIn.authenticate")(function* (
  session: Session,
  props: GoogleSignInProps,
  provider: OAuthProviderId,
) {
  const bytes = yield* fromMobilePromise(() => getRandomBytesAsync(32));
  const verifier = yield* encodeVerifier(bytes);
  const authUrl = yield* prepareAuthUrl(session, props, provider, verifier);
  if (authUrl === null) return "failed" as const;
  const browser = yield* fromMobilePromise(() =>
    openAuthSessionAsync(authUrl, oauthCallbackFor(provider)),
  );
  if (browser.type === "cancel" || browser.type === "dismiss") return "cancelled" as const;
  if (browser.type !== "success") return "failed" as const;
  const code = oauthCallbackCode({ provider, href: browser.url });
  if (code === null) return oauthCallbackError({ provider, href: browser.url });
  return yield* exchangeSessionCode(session, provider, code, verifier);
});

export function useOAuthSignIn(props: GoogleSignInProps) {
  const session = useSession();
  const { local } = useI18n();
  const providers = useOAuthProviders(session.origin);
  const pending = useRef<boolean>(false);
  const submit = Effect.fn("OAuthSignIn.submit")(function* (provider: OAuthProviderId) {
    if (pending.current) return;
    pending.current = true;
    props.setBusy(true);
    props.setErrorBanner(null);
    const outcome = yield* signInWithProvider(session, props, provider).pipe(
      Effect.orElseSucceed(() => "failed" as const),
      Effect.ensuring(
        Effect.sync(() => {
          pending.current = false;
          props.setBusy(false);
        }),
      ),
    );
    if (outcome === "signed-in") {
      router.replace(props.returnTo ?? "/");
    } else if (outcome !== "cancelled") {
      props.setErrorBanner(local(errorCopyFor(provider, outcome)));
    }
  });
  return { providers, submit };
}

export function useGoogleSignIn(props: GoogleSignInProps) {
  const { providers, submit } = useOAuthSignIn(props);
  return {
    available: Arr.contains(providers, "google"),
    submit: () => submit("google"),
  };
}
