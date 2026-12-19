import { expect, mock, spyOn, test } from "bun:test";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { act } from "react";
import { I18nContext, makeI18n } from "../../i18n/i18n-context";
import { type Session, SessionContext } from "../../session/session-context";
import { clientRoot, waitForRender } from "../../testing/client-root";
import { installExpoWebBrowserStandIn } from "../../testing/expo-modules-stand-in";
import { expoRouterStandIn, installExpoRouterStandIn } from "../../testing/expo-router-stand-in";
import { runFeatureEffect } from "../shared/ui-effect";
import type { GoogleSignInProps } from "./use-sign-in-oauth";

const openBrowser = mock(
  (
    _url: string,
    _callback: string,
  ): Promise<{ type: "cancel" } | { type: "success"; url: string }> =>
    Promise.resolve({ type: "cancel" }),
);
installExpoWebBrowserStandIn({ openAuthSessionAsync: openBrowser });

const destinations: string[] = [];
installExpoRouterStandIn(() => {
  const standIn = expoRouterStandIn();
  return {
    ...standIn,
    router: { ...standIn.router, replace: (href: string) => destinations.push(href) },
  };
});

const root = clientRoot();
const origin = "https://mobile-google.test";
const { useGoogleSignIn } = await import("./use-google-sign-in");
const exchangeBody = Schema.decodeUnknownOption(
  Schema.Struct({ code: Schema.String, verifier: Schema.String }),
);
const prepareBody = Schema.decodeUnknownOption(
  Schema.Struct({ challenge: Schema.String, mode: Schema.String, invitationToken: Schema.String }),
);

// biome-ignore lint/style/useComponentExportOnlyModules: This test fixture is never hot-reloaded.
function Fixture({
  capture,
  ...props
}: GoogleSignInProps & {
  readonly capture: (value: ReturnType<typeof useGoogleSignIn>) => void;
}) {
  capture(useGoogleSignIn(props));
  return null;
}

test.each(["signin", "signup"] as const)(
  "native Google %s preserves invitation verification and continuation",
  async (mode) => {
    destinations.length = 0;
    const i18n = makeI18n(mode === "signin" ? "en" : "cs", () => undefined);
    const config = spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ googleSignInEnabled: true }),
    );
    const code = Str.repeat("c", 43);
    const ticket = Str.repeat("t", 43);
    const token = "test-bearer";
    const returnTo = "/invite/test-invite";
    const signedIn = mock((_token: string | null) => Promise.resolve(true));
    const setErrorBanner = mock((_error: string | null) => undefined);
    const setBusy = mock((_busy: boolean) => undefined);
    const auth = mock<Session["auth"]>((path) =>
      Promise.resolve({
        status: 200,
        ok: true,
        body: path === "/google-mobile/prepare" ? { ticket } : {},
        token: path === "/google-mobile/exchange" ? token : null,
      }),
    );
    const session: Session = {
      state: { status: "signed-out" },
      origin,
      auth,
      signedIn,
      refresh: () => Promise.resolve(),
      clear: () => Promise.resolve(),
    };

    let current: ReturnType<typeof useGoogleSignIn> | undefined;

    try {
      await root.render(
        <I18nContext.Provider value={i18n}>
          <SessionContext.Provider value={session}>
            <Fixture
              mode={mode}
              {...(mode === "signup" ? { invitationToken: "test-invite" } : {})}
              returnTo={returnTo}
              busy={false}
              setBusy={setBusy}
              setErrorBanner={setErrorBanner}
              capture={(value) => {
                current = value;
              }}
            />
          </SessionContext.Provider>
        </I18nContext.Provider>,
      );
      await waitForRender({ check: () => current?.available === true, attempts: 50 });

      const submit = current?.submit;
      expect(submit).toBeDefined();
      if (submit === undefined) return;
      await act(() => runFeatureEffect(submit()));
      expect(auth).toHaveBeenCalledTimes(1);
      expect(setErrorBanner.mock.calls).toEqual([[null]]);
      expect(setBusy.mock.calls).toEqual([[true], [false]]);
      expect(signedIn).not.toHaveBeenCalled();

      openBrowser.mockResolvedValueOnce({
        type: "success",
        url: `kvitbit://auth/google?code=${code}`,
      });
      await act(() => runFeatureEffect(submit()));
      expect(openBrowser).toHaveBeenLastCalledWith(
        `${origin}/api/auth/google-mobile/start?ticket=${ticket}`,
        "kvitbit://auth/google",
      );
      const prepared = prepareBody(auth.mock.calls[1]?.[1]?.body);
      const exchanged = exchangeBody(auth.mock.calls[2]?.[1]?.body);
      expect(prepared._tag).toBe("Some");
      expect(exchanged._tag).toBe("Some");
      if (prepared._tag === "None" || exchanged._tag === "None") return;
      expect(prepared.value).toEqual({
        mode,
        invitationToken: "test-invite",
        challenge: Bun.CryptoHasher.hash("sha256", exchanged.value.verifier, "base64url"),
      });
      expect(exchanged.value.code).toBe(code);
      expect(signedIn).toHaveBeenCalledWith(token);
      expect(destinations).toEqual([returnTo]);

      const expectError = async (error: string, copy: string) => {
        openBrowser.mockResolvedValueOnce({
          type: "success",
          url: `kvitbit://auth/google?error=${error}`,
        });
        await act(() => runFeatureEffect(submit()));
        expect(setErrorBanner.mock.calls.at(-1)?.[0]).toContain(copy);
      };
      await expectError(
        "google_email_not_authoritative",
        mode === "signin"
          ? "use a Gmail or Google Workspace account"
          : "použijte účet Gmail nebo Google Workspace",
      );
      await expectError(
        "google_invitation_email_mismatch",
        mode === "signin"
          ? "matches your invitation email"
          : "stejnou e-mailovou adresou jako v pozvánce",
      );
      await expectError(
        "unknown_error",
        mode === "signin" ? "Couldn’t continue with Google" : "Přihlášení přes Google se nezdařilo",
      );
      expect(signedIn).toHaveBeenCalledTimes(1);
    } finally {
      config.mockRestore();
    }
  },
);
