import * as Effect from "effect/Effect";
import { type ReactNode, useContext, useEffect, useMemo, useRef } from "react";
import { apiOrigin } from "../config/env";
import { useI18n } from "../i18n/i18n-provider";
import {
  onCaptureSessionActivate,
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

const signOutSession = (runner: SessionApiRunner) =>
  fromMobilePromise(() => runner.session((s) => s.signOut("discardUnsynced"))).pipe(
    Effect.andThen(fromMobilePromise(onCaptureSessionSignOut)),
    Effect.ignore,
  );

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
  const ephemeral = props.ephemeral ?? false;
  const prevUserIdRef = useRef<string | null>(null);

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
    const prevUserId = prevUserIdRef.current;
    prevUserIdRef.current = userId;
    if (userId !== null) {
      forkMobileEffect(activateSession(runner, userId, ephemeral));
      return;
    }
    if (prevUserId !== null && session?.state.status === "signed-out") {
      forkMobileEffect(signOutSession(runner));
    }
  }, [runner, userId, ephemeral, session?.state.status]);

  useEffect(
    () => () => {
      fromMobilePromise(runner.dispose).pipe(Effect.ignore, forkMobileEffect);
    },
    [runner],
  );
  return <ApiContext.Provider value={runner}>{props.children}</ApiContext.Provider>;
}
