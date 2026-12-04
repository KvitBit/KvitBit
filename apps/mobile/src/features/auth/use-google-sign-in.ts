import { Routes } from "@kvitbit/ui-port/view-models";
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
import { useI18n } from "../../i18n/i18n-provider";
import { toBase64Url } from "../../platform/passkeys/passkey-codec";
import { fromMobilePromise } from "../../runtime/request-intent";
import type { Session } from "../../session/session-context";
import { useSession } from "../../session/session-provider";
import { forkFeatureEffect } from "../ui-effect";
import type { GoogleSignInProps } from "./google-sign-in-button";
import { googleCallback, googleCallbackCode, googleCallbackError } from "./google-sign-in-link";

const encodeVerifier = Schema.encodeEffect(Schema.Uint8ArrayFromBase64Url);
const preparedTicket = Schema.Struct({ ticket: Schema.String });
const googleConfig = Schema.Struct({ googleSignInEnabled: Schema.optional(Schema.Boolean) });

const checkAvailability = Effect.fn("GoogleSignIn.availability")(function* (origin: string) {
  const response = yield* HttpClient.get(new URL("/api/v1/config", origin));
  const config = yield* HttpClientResponse.filterStatusOk(response).pipe(
    Effect.flatMap(HttpClientResponse.schemaBodyJson(googleConfig)),
  );
  return config.googleSignInEnabled === true;
}, Effect.timeout("10 seconds"));

function useGoogleSignInAvailable(origin: string) {
  const [enabledOrigin, setEnabledOrigin] = useState<string | null>(null);
  useEffect(() => {
    const fiber = forkFeatureEffect(
      checkAvailability(origin).pipe(
        // @effect-diagnostics-next-line strictEffectProvide:off
        Effect.provide(FetchHttpClient.layer),
        Effect.orElseSucceed(() => false),
        Effect.tap((enabled) => Effect.sync(() => setEnabledOrigin(enabled ? origin : null))),
      ),
    );
    return () => fiber.interruptUnsafe();
  }, [origin]);
  return enabledOrigin === origin;
}

const invitationFor = (props: GoogleSignInProps): string | undefined => {
  if (props.invitationToken !== undefined) return props.invitationToken;
  if (props.returnTo === null) return undefined;
  const route = Option.getOrUndefined(Routes.fromPath(props.returnTo, "/"));
  return route?._tag === "Invitation" ? route.token : undefined;
};

const googleErrorCopy = {
  failed: {
    en: "Couldn’t continue with Google. Try again.",
    cs: "Přihlášení přes Google se nezdařilo. Zkuste to znovu.",
  },
  google_email_not_authoritative: {
    en: "To continue with Google, use a Gmail or Google Workspace account. If you already have a Kvitbit account, sign in another way and link your other Google account in Account Security on the web.",
    cs: "Pro přihlášení přes Google použijte účet Gmail nebo Google Workspace. Pokud už máte účet Kvitbit, přihlaste se jiným způsobem a propojte svůj další účet Google v nastavení zabezpečení účtu na webu.",
  },
  google_invitation_email_mismatch: {
    en: "Use the Gmail or Google Workspace account that matches your invitation email. If you already have a Kvitbit account, you can link another Google account in Account Security on the web.",
    cs: "Použijte účet Gmail nebo Google Workspace se stejnou e-mailovou adresou jako v pozvánce. Pokud už máte účet Kvitbit, další účet Google můžete propojit v nastavení zabezpečení účtu na webu.",
  },
};

const signIn = Effect.fn("GoogleSignIn.authenticate")(function* (
  session: Session,
  props: GoogleSignInProps,
) {
  const bytes = yield* fromMobilePromise(() => getRandomBytesAsync(32));
  const verifier = yield* encodeVerifier(bytes);
  const hash = yield* fromMobilePromise(() =>
    digestStringAsync(CryptoDigestAlgorithm.SHA256, verifier, { encoding: CryptoEncoding.BASE64 }),
  );
  const prepared = yield* fromMobilePromise(() =>
    session.auth("/google-mobile/prepare", {
      method: "POST",
      body: {
        challenge: toBase64Url(hash),
        mode: props.mode,
        invitationToken: invitationFor(props),
      },
    }),
  );
  if (!prepared.ok) return "failed";
  const { ticket } = yield* Schema.decodeUnknownEffect(preparedTicket)(prepared.body);
  const url = new URL("/api/auth/google-mobile/start", session.origin);
  url.searchParams.set("ticket", ticket);
  const browser = yield* fromMobilePromise(() => openAuthSessionAsync(url.href, googleCallback));
  if (browser.type === "cancel" || browser.type === "dismiss") return "cancelled";
  if (browser.type !== "success") return "failed";
  const code = googleCallbackCode(browser.url);
  if (code === null) return googleCallbackError(browser.url);
  const response = yield* fromMobilePromise(() =>
    session.auth("/google-mobile/exchange", { method: "POST", body: { code, verifier } }),
  );
  if (!response.ok || response.token === null) return "failed";
  const signedIn = yield* fromMobilePromise(() => session.signedIn(response.token));
  return signedIn ? "signed-in" : "failed";
});

export function useGoogleSignIn(props: GoogleSignInProps) {
  const session = useSession();
  const { local } = useI18n();
  const available = useGoogleSignInAvailable(session.origin);
  const pending = useRef<boolean>(false);
  const submit = Effect.fn("GoogleSignIn.submit")(function* () {
    if (pending.current) return;
    pending.current = true;
    props.setBusy(true);
    props.setErrorBanner(null);
    const result = yield* signIn(session, props).pipe(
      Effect.orElseSucceed(() => "failed" as const),
      Effect.ensuring(
        Effect.sync(() => {
          pending.current = false;
          props.setBusy(false);
        }),
      ),
    );
    if (result === "signed-in") router.replace(props.returnTo ?? "/");
    if (result !== "signed-in" && result !== "cancelled") {
      props.setErrorBanner(local(googleErrorCopy[result]));
    }
  });
  return { available, submit };
}
