import * as Effect from "effect/Effect";
import { type ReactNode, useContext, useEffect, useMemo, useRef } from "react";
import { apiOrigin } from "../config/env";
import { useI18n } from "../i18n/i18n-provider";
import "../platform/capture/blob-store";
import "../platform/capture/capture-storage";
import "../platform/capture/receipt-files";
import {
  onCaptureSessionActivate,
  onCaptureSessionLost,
  onCaptureSessionSignOut,
} from "../platform/capture/capture-session";
import { SessionContext } from "../session/session-context";
import { credentialsFor, makeSessionApiRunner, type SessionApiRunner } from "./api-client-runtime";
import { ApiContext } from "./api-context";
import { forkMobileEffect, fromMobilePromise } from "./request-intent";

const activateSession = (runner: SessionApiRunner, userId: string, ephemeral: boolean) =>
  fromMobilePromise(() => runner.session((s) => s.activate(userId, { ephemeral }))).pipe(
    Effect.andThen(fromMobilePromise(() => onCaptureSessionActivate({ userId, ephemeral }))),
    Effect.ignore,
  );

const signOutAndDispose = (runner: SessionApiRunner) =>
  fromMobilePromise(() => runner.session((s) => s.signOut("discardUnsynced"))).pipe(
    Effect.andThen(fromMobilePromise(onCaptureSessionSignOut)),
    Effect.ensuring(fromMobilePromise(runner.dispose).pipe(Effect.ignore)),
    Effect.ignore,
  );

const reconcileRunner = (
  prev: { readonly userId: string | null; readonly runner: SessionApiRunner } | null,
  next: {
    readonly userId: string | null;
    readonly runner: SessionApiRunner;
    readonly ephemeral: boolean;
    readonly status: string | undefined;
  },
) => {
  const signedOutFromActive =
    prev !== null && prev.userId !== null && next.userId === null && next.status === "signed-out";
  if (signedOutFromActive) {
    forkMobileEffect(signOutAndDispose(prev.runner));
  } else if (prev !== null && prev.runner !== next.runner) {
    forkMobileEffect(fromMobilePromise(prev.runner.dispose).pipe(Effect.ignore));
  }
  if (next.userId !== null) {
    forkMobileEffect(activateSession(next.runner, next.userId, next.ephemeral));
  } else if (!signedOutFromActive && next.status === "signed-out") {
    forkMobileEffect(fromMobilePromise(() => onCaptureSessionLost()).pipe(Effect.ignore));
  }
};

export function ApiProvider(props: {
  readonly children: ReactNode;
  /** The session bearer on Android; null on the web, where the session cookie rides along. */
  readonly token: string | null;
  readonly origin?: string;
  /** Shared-device ephemeral mode (ADR-0014): keeps the session online-only without persistence. */
  readonly ephemeral?: boolean;
}) {
  const { locale } = useI18n();
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const origin = props.origin ?? apiOrigin();
  const session = useContext(SessionContext);
  const userId = session?.state.status === "signed-in" ? session.state.user.id : null;
  const ephemeral =
    props.ephemeral ??
    (session?.state.status === "signed-in" && session.state.sharedDevice === true);
  const prevRef = useRef<{
    readonly userId: string | null;
    readonly runner: SessionApiRunner;
  } | null>(null);

  const runner = useMemo(
    () =>
      makeSessionApiRunner({
        origin,
        credentials: credentialsFor(props.token),
        acceptLanguage: () => localeRef.current,
        userId,
        ephemeral,
      }),
    [origin, props.token, userId, ephemeral],
  );

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { userId, runner };
    reconcileRunner(prev, { userId, runner, ephemeral, status: session?.state.status });
  }, [runner, userId, ephemeral, session?.state.status]);

  useEffect(
    () => () => {
      const current = prevRef.current;
      if (current !== null) {
        prevRef.current = null;
        forkMobileEffect(fromMobilePromise(current.runner.dispose).pipe(Effect.ignore));
      }
    },
    [],
  );
  return <ApiContext.Provider value={runner}>{props.children}</ApiContext.Provider>;
}
