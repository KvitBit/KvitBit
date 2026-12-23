import * as Effect from "effect/Effect";
import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { apiOrigin } from "../config/env";
import {
  CaptureQueueContext,
  type CaptureQueueInstance,
  captureQueue,
  makeDefaultCaptureQueue,
} from "../features/expenses/capture-queue-instance";
import { useI18n } from "../i18n/i18n-provider";
import "../platform/capture/blob-store";
import "../platform/capture/capture-storage";
import "../platform/capture/receipt-files";
import {
  onCaptureSessionActivate,
  onCaptureSessionLost,
  onCaptureSessionSignOut,
} from "../platform/capture/capture-session";
import {
  SessionContext,
  type SessionState,
  type SignedOutReason,
} from "../session/session-context";
import {
  credentialsFor,
  makeSessionApiRunner,
  runPersistedSessionLost,
  type SessionApiRunner,
} from "./api-client-runtime";
import { ApiContext } from "./api-context";
import { forkMobileEffect, fromMobilePromise } from "./request-intent";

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
  const { userId, ephemeral, reason } = sessionDetails(session?.state, props.ephemeral);
  const prevRef = useRef<{
    readonly userId: string | null;
    readonly runner: SessionApiRunner;
  } | null>(null);
  const [activeQueue, setActiveQueue] = useState<CaptureQueueInstance>(captureQueue);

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
    let live = true;
    const prev = prevRef.current;
    prevRef.current = { userId, runner };
    reconcileRunner(prev, {
      userId,
      runner,
      ephemeral,
      status: session?.state.status,
      reason,
      onCaptureQueue: (next) => {
        if (live) setActiveQueue(next);
      },
      onAnonymousBootLoss: () =>
        runPersistedSessionLost({
          origin,
          credentials: credentialsFor(props.token),
          acceptLanguage: () => localeRef.current,
        }),
    });
    return () => {
      live = false;
    };
  }, [runner, userId, ephemeral, session?.state.status, reason, origin, props.token]);

  useEffect(
    () => () => {
      disposeRef(prevRef);
    },
    [],
  );
  return (
    <ApiContext.Provider value={runner}>
      <CaptureQueueContext.Provider value={activeQueue}>
        {props.children}
      </CaptureQueueContext.Provider>
    </ApiContext.Provider>
  );
}

function sessionDetails(state: SessionState | undefined, ephemeralOverride: boolean | undefined) {
  const userId = state?.status === "signed-in" ? state.user.id : null;
  const ephemeral =
    ephemeralOverride ?? (state?.status === "signed-in" && state.sharedDevice === true);
  const reason = state?.status === "signed-out" ? state.reason : undefined;
  return { userId, ephemeral, reason };
}

function disposeRef(ref: {
  current: { readonly userId: string | null; readonly runner: SessionApiRunner } | null;
}) {
  const current = ref.current;
  if (current === null) return;
  ref.current = null;
  forkMobileEffect(fromMobilePromise(current.runner.dispose).pipe(Effect.ignore));
}

const activateSession = Effect.fn("ApiProvider.activateSession")(
  function* (
    runner: SessionApiRunner,
    userId: string,
    ephemeral: boolean,
    onCaptureQueue: (queue: CaptureQueueInstance) => void,
  ) {
    yield* fromMobilePromise(runner.activate);
    const binding = yield* fromMobilePromise(runner.capture).pipe(Effect.orElseSucceed(() => null));
    onCaptureQueue(binding === null ? captureQueue : makeDefaultCaptureQueue(binding.storage));
    yield* fromMobilePromise(() => onCaptureSessionActivate({ userId, ephemeral, binding }));
  },
  (effect) => Effect.ignore(effect),
);

const signOutAndDispose = Effect.fn("ApiProvider.signOutAndDispose")(
  function* (runner: SessionApiRunner) {
    const binding = yield* fromMobilePromise(runner.capture).pipe(Effect.orElseSucceed(() => null));
    // Consent already wiped local data (useConfirmSignOut). A sign-out that skipped it keeps
    // unsynced intents for this user's next sign-in, like a lost session (ADR-0014 invariant 5).
    const kept = yield* fromMobilePromise(() =>
      runner.session((s) =>
        s.signOut("keepUnsynced").pipe(
          Effect.as(true),
          Effect.catchTag("UnsyncedIntents", () => s.onSessionLost.pipe(Effect.as(false))),
        ),
      ),
    );
    if (kept._tag === "Ok" && !kept.value) {
      return yield* fromMobilePromise(() => onCaptureSessionLost({ binding }));
    }
    yield* fromMobilePromise(() => onCaptureSessionSignOut({ binding }));
  },
  (effect, runner) =>
    effect.pipe(
      Effect.ensuring(fromMobilePromise(runner.dispose).pipe(Effect.ignore)),
      Effect.ignore,
    ),
);

const loseSessionAndDispose = Effect.fn("ApiProvider.loseSessionAndDispose")(
  function* (runner: SessionApiRunner) {
    const binding = yield* fromMobilePromise(runner.capture).pipe(Effect.orElseSucceed(() => null));
    yield* fromMobilePromise(() => runner.session((s) => s.onSessionLost));
    yield* fromMobilePromise(() => onCaptureSessionLost({ binding }));
  },
  (effect, runner) =>
    effect.pipe(
      Effect.ensuring(fromMobilePromise(runner.dispose).pipe(Effect.ignore)),
      Effect.ignore,
    ),
);

interface ReconcileNext {
  readonly userId: string | null;
  readonly runner: SessionApiRunner;
  readonly ephemeral: boolean;
  readonly status: string | undefined;
  readonly reason: SignedOutReason | undefined;
  readonly onCaptureQueue: (queue: CaptureQueueInstance) => void;
  readonly onAnonymousBootLoss: () => Promise<
    import("../platform/capture/capture-binding").CaptureBinding | null
  >;
}

function handlePreviousRunner(
  prev: { readonly userId: string | null; readonly runner: SessionApiRunner } | null,
  next: ReconcileNext,
): boolean {
  if (prev === null || prev.runner === next.runner) return false;
  const lostOrSignedOut =
    prev.userId !== null && next.userId === null && next.status === "signed-out";
  if (lostOrSignedOut && next.reason === "signed-out") {
    forkMobileEffect(signOutAndDispose(prev.runner));
    return true;
  }
  if (lostOrSignedOut && next.reason === "session-lost") {
    forkMobileEffect(loseSessionAndDispose(prev.runner));
    return true;
  }
  forkMobileEffect(fromMobilePromise(prev.runner.dispose).pipe(Effect.ignore));
  return false;
}

function reconcileRunner(
  prev: { readonly userId: string | null; readonly runner: SessionApiRunner } | null,
  next: ReconcileNext,
) {
  const handled = handlePreviousRunner(prev, next);
  if (next.userId !== null) {
    forkMobileEffect(
      activateSession(next.runner, next.userId, next.ephemeral, next.onCaptureQueue),
    );
    return;
  }
  next.onCaptureQueue(captureQueue);
  if (!handled && next.status === "signed-out" && next.reason === "session-lost") {
    forkMobileEffect(
      fromMobilePromise(next.onAnonymousBootLoss).pipe(
        Effect.flatMap((binding) => fromMobilePromise(() => onCaptureSessionLost({ binding }))),
        Effect.ignore,
      ),
    );
  }
}
