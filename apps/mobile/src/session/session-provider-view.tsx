import * as Effect from "effect/Effect";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { apiOrigin } from "../config/env";
import { forkMobileEffect, fromMobilePromise, runMobileEffect } from "../runtime/request-intent";
import { type AuthResponse, makeAuthFetch } from "./auth-http";
import { type Session, SessionContext, type SessionState } from "./session-context";
import { readSessionUser, readSharedDevice } from "./session-user";
import { tokenStore } from "./token-store";

function restoredSession(response: AuthResponse, token: string | null): SessionState {
  if (!response.ok && response.status !== 401) {
    return { status: "signed-out", reason: "offline" };
  }
  const user = response.ok ? readSessionUser(response.body) : null;
  if (user === null) return { status: "signed-out", reason: "session-lost" };
  return {
    status: "signed-in",
    user,
    token,
    sharedDevice: readSharedDevice(response.body),
  };
}

function useRestoreSession<E>(
  tokenRef: RefObject<string | null>,
  load: () => Effect.Effect<boolean, E>,
  setState: (state: SessionState) => void,
): void {
  useEffect(() => {
    const restore = Effect.gen(function* () {
      tokenRef.current = tokenStore.usesBearer
        ? yield* fromMobilePromise(tokenStore.read).pipe(Effect.orElseSucceed(() => null))
        : null;
      if (tokenStore.usesBearer && tokenRef.current === null) {
        setState({ status: "signed-out", reason: "session-lost" });
      } else yield* load();
    });
    forkMobileEffect(restore);
  }, [load, setState, tokenRef]);
}

function restoreSessionRequest(
  auth: ReturnType<typeof makeAuthFetch>,
  tokenRef: RefObject<string | null>,
  setState: (state: SessionState) => void,
) {
  return fromMobilePromise(() => auth("/get-session")).pipe(
    Effect.matchEffect({
      // Keep a stored bearer when restoring the session offline.
      onFailure: (error) =>
        Effect.logWarning("Session restore request failed", error).pipe(
          Effect.andThen(
            Effect.sync(() => {
              setState({ status: "signed-out", reason: "offline" });
              return false;
            }),
          ),
        ),
      onSuccess: (response) =>
        Effect.sync(() => {
          const restored = restoredSession(response, tokenRef.current);
          setState(restored);
          return restored.status === "signed-in";
        }),
    }),
  );
}

export function SessionProvider(props: { readonly children: ReactNode; readonly origin?: string }) {
  const origin = props.origin ?? apiOrigin();
  const [state, setState] = useState<SessionState>({ status: "restoring" });
  const tokenRef = useRef<string | null>(null);
  const auth = useMemo(() => makeAuthFetch(origin, () => tokenRef.current), [origin]);

  const load = useCallback(() => restoreSessionRequest(auth, tokenRef, setState), [auth]);

  useRestoreSession(tokenRef, load, setState);

  const value = useMemo<Session>(() => {
    const signedIn = Effect.fn("MobileSession.signedIn")(function* (token: string | null) {
      if (token !== null && tokenStore.usesBearer) {
        tokenRef.current = token;
        yield* fromMobilePromise(() => tokenStore.write(token));
      }
      return yield* load();
    });
    const clear = Effect.gen(function* () {
      tokenRef.current = null;
      yield* fromMobilePromise(tokenStore.clear);
      setState({ status: "signed-out", reason: "signed-out" });
    });
    return {
      state,
      origin,
      auth,
      signedIn: (token) => runMobileEffect(signedIn(token)),
      refresh: () => load().pipe(Effect.asVoid, runMobileEffect),
      clear: () => runMobileEffect(clear),
    };
  }, [state, origin, auth, load]);
  return <SessionContext.Provider value={value}>{props.children}</SessionContext.Provider>;
}
