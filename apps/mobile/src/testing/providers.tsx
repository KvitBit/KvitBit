import type { Locale } from "@kvitbit/ui-port/i18n";
import { type ReactNode, useMemo } from "react";
import { EditorHandoffProvider } from "../features/shared/editor-handoff";
import { I18nProvider } from "../i18n/i18n-provider";
import {
  defaultKeyValueStorage,
  type KeyValueStorage,
  KeyValueStorageContext,
} from "../platform/key-value-storage";
import { makeAuthFetch } from "../session/auth-http";
import { type Session, SessionContext } from "../session/session-context";
import { useSession } from "../session/session-provider";
import { ThemeProvider } from "../theme/theme-provider";
import { type Overlay, OverlayContextProvider } from "../ui/overlay";
import { recordedOverlay } from "./recorded-overlay";

export function SignedInFixture({ children }: { readonly children: ReactNode }) {
  return useSession().state.status === "signed-in" ? children : null;
}

function signedInTestSession(options?: {
  readonly origin?: string | undefined;
  readonly token?: string | null | undefined;
  readonly userId?: string | undefined;
  readonly sharedDevice?: boolean | undefined;
}): Session {
  const origin = options?.origin ?? "https://kvitbit.test";
  const token = options?.token === undefined ? "tok" : options.token;
  const userId = options?.userId ?? "test-user";
  return {
    state: {
      status: "signed-in",
      user: {
        id: userId,
        email: `${userId}@kvitbit.test`,
        name: "Test User",
        emailVerified: true,
      },
      token,
      sharedDevice: options?.sharedDevice ?? true,
    },
    origin,
    auth: makeAuthFetch(origin, () => token),
    signedIn: () => Promise.resolve(true),
    refresh: () => Promise.resolve(),
    clear: () => Promise.resolve(),
  };
}

export function SignedInTestSession(props: {
  readonly children: ReactNode;
  readonly origin?: string;
  readonly token?: string | null;
  readonly userId?: string;
  readonly sharedDevice?: boolean;
}) {
  const { origin, token, userId, sharedDevice } = props;
  const value = useMemo(
    () => signedInTestSession({ origin, token, userId, sharedDevice }),
    [origin, token, userId, sharedDevice],
  );
  return <SessionContext.Provider value={value}>{props.children}</SessionContext.Provider>;
}

/**
 * Theme, i18n and a recording overlay for component tests. Renders no host elements, so it also
 * works as `hostTree`'s `within`.
 */
export function TestProviders(props: {
  readonly children: ReactNode;
  readonly locale?: Locale;
  readonly overlay?: Overlay;
  readonly storage?: KeyValueStorage;
}) {
  return (
    <KeyValueStorageContext.Provider value={props.storage ?? defaultKeyValueStorage}>
      <I18nProvider initialLocale={props.locale ?? "en"}>
        <ThemeProvider>
          <OverlayContextProvider value={props.overlay ?? recordedOverlay()}>
            <EditorHandoffProvider>{props.children}</EditorHandoffProvider>
          </OverlayContextProvider>
        </ThemeProvider>
      </I18nProvider>
    </KeyValueStorageContext.Provider>
  );
}
