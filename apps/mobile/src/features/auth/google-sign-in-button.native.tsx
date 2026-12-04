import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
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
import { Button } from "../../ui";
import { forkFeatureEffect } from "../ui-effect";
import type { GoogleSignInProps } from "./google-sign-in-button";
import { googleCallback, googleCallbackCode } from "./google-sign-in-link";

const encodeVerifier = Schema.encodeEffect(Schema.Uint8ArrayFromBase64Url);
const preparedTicket = Schema.Struct({ ticket: Schema.String });
const googleConfig = Schema.Struct({ googleSignInEnabled: Schema.optional(Schema.Boolean) });

const checkAvailability = Effect.fn("GoogleSignIn.availability")(function* (origin: string) {
  const fetch = yield* FetchHttpClient.Fetch;
  const response = yield* fromMobilePromise(() =>
    fetch(new URL("/api/v1/config", origin), { signal: AbortSignal.timeout(10_000) }),
  );
  if (!response.ok) return false;
  const body: unknown = yield* fromMobilePromise(() => response.json());
  const config = yield* Schema.decodeUnknownEffect(googleConfig)(body);
  return config.googleSignInEnabled === true;
});

function useGoogleSignInAvailable(origin: string) {
  const [enabledOrigin, setEnabledOrigin] = useState<string | null>(null);
  useEffect(() => {
    const fiber = forkFeatureEffect(
      checkAvailability(origin).pipe(
        Effect.orElseSucceed(() => false),
        Effect.tap((enabled) => Effect.sync(() => setEnabledOrigin(enabled ? origin : null))),
      ),
    );
    return () => fiber.interruptUnsafe();
  }, [origin]);
  return enabledOrigin === origin;
}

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
        invitationToken: props.invitationToken,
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
  if (code === null) return "failed";
  const response = yield* fromMobilePromise(() =>
    session.auth("/google-mobile/exchange", { method: "POST", body: { code, verifier } }),
  );
  if (!response.ok || response.token === null) return "failed";
  const signedIn = yield* fromMobilePromise(() => session.signedIn(response.token));
  return signedIn ? "signed-in" : "failed";
});

export function GoogleSignInButton(props: GoogleSignInProps) {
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
    if (result === "failed") {
      props.setErrorBanner(
        local({
          en: "Couldn’t continue with Google. Try again.",
          cs: "Přihlášení přes Google se nezdařilo. Zkuste to znovu.",
        }),
      );
    }
  });
  if (!available) return null;
  return (
    <Button
      kind="tonal"
      label={local({ en: "Continue with Google", cs: "Pokračovat přes Google" })}
      disabled={props.disabled === true || props.busy}
      testID="google-sign-in"
      onPress={() => {
        forkFeatureEffect(submit());
      }}
    />
  );
}
