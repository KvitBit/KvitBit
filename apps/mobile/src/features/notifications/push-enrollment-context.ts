import type { PushDeviceView } from "@kvitbit/api-contract";
import type { PushDeviceId } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { ApiRunner } from "../../runtime/api-client-runtime";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../ui-effect";
import type { NativePush, PushPermission } from "./native-push";

const noop = () => undefined;
export const EnrollmentContext = createContext<ReturnType<typeof useEnrollment>>({
  permission: "unsupported",
  enrolling: false,
  enroll: noop,
  forget: noop,
  openSettings: noop,
  registered: [],
  error: null,
  clearError: noop,
  lock: Semaphore.makeUnsafe(1),
});

export const usePushEnrollment = () => useContext(EnrollmentContext);

interface EnrollmentState {
  readonly permission: PushPermission | null;
  readonly enrolling: boolean;
  readonly registered: ReadonlyArray<PushDeviceView>;
  readonly error: UiError | null;
}

function newEnrollment(supported: boolean): EnrollmentState {
  return {
    permission: supported ? null : "unsupported",
    enrolling: false,
    registered: [],
    error: null,
  };
}

interface EnrollmentSession {
  state: EnrollmentState;
  current: { readonly id: PushDeviceId; readonly token: string } | null;
  readonly lock: Semaphore.Semaphore;
}

function enrollmentSession(supported: boolean): EnrollmentSession {
  return {
    state: newEnrollment(supported),
    current: null,
    lock: Semaphore.makeUnsafe(1),
  };
}

export function useEnrollment({
  push,
  accountId,
}: {
  readonly push: NativePush;
  readonly accountId: string | null;
}) {
  const api = useApi();
  const session = useMemo(
    () => enrollmentSession(push.supported && accountId !== null),
    [push, accountId],
  );
  const [, render] = useState(0);
  const update = useCallback(
    (patch: Partial<EnrollmentState>) => {
      session.state = { ...session.state, ...patch };
      render((revision) => revision + 1);
    },
    [session],
  );
  const clearError = useCallback(() => update({ error: null }), [update]);
  const nativeError = useCallback(() => {
    update({ error: { _tag: "Unexpected", status: null, requestId: null } });
  }, [update]);

  const register = useCallback(
    (token: string) => registerToken({ token, api, session, update }),
    [api, session, update],
  );

  const enroll = useCallback(() => {
    if (session.state.permission === "unsupported" || session.state.enrolling) return;
    update({ enrolling: true, error: null });
    const request = Effect.gen(function* () {
      const permission = yield* push.requestPermission;
      update({ permission });
      if (permission !== "granted") return;
      const token = yield* push.getToken;
      yield* register(token);
    });
    forkFeatureEffect(
      request.pipe(
        session.lock.withPermit,
        Effect.catch(() => Effect.sync(nativeError)),
        Effect.ensuring(Effect.sync(() => update({ enrolling: false }))),
      ),
    );
  }, [push, register, session, update, nativeError]);

  useTokenRotation({ push, session, register, nativeError });

  const forget = useCallback(
    (id: PushDeviceId) => {
      if (session.current?.id === id) session.current = null;
      update({ registered: Arr.filter(session.state.registered, (device) => device.id !== id) });
    },
    [session, update],
  );
  const openSettings = useCallback(() => {
    forkFeatureEffect(push.openSettings.pipe(Effect.catch(() => Effect.sync(nativeError))));
  }, [push, nativeError]);

  return { ...session.state, enroll, forget, openSettings, clearError, lock: session.lock };
}

const registerToken = Effect.fn("MobilePush.register")(function* ({
  api,
  session,
  token,
  update,
}: {
  readonly api: ApiRunner;
  readonly session: EnrollmentSession;
  readonly token: string;
  readonly update: (next: Partial<EnrollmentState>) => void;
}) {
  const result = yield* Effect.promise(() =>
    api.run((client) =>
      client.notifications.registerPushDevice({
        payload: { platform: "android_fcm", token, deviceLabel: "Android" },
      }),
    ),
  );
  if (result._tag !== "Ok") return update({ error: result.error });
  const device = result.value;
  session.current = { id: device.id, token };
  update({
    registered: [device, ...Arr.filter(session.state.registered, (row) => row.id !== device.id)],
  });
});

function useTokenRotation({
  push,
  session,
  register,
  nativeError,
}: {
  readonly push: NativePush;
  readonly session: EnrollmentSession;
  readonly register: (token: string) => Effect.Effect<void>;
  readonly nativeError: () => void;
}) {
  const enrolled = session.current !== null;
  useEffect(() => {
    if (!enrolled) return;
    let active = true;
    const onToken = (token: string) => {
      const refresh = Effect.suspend(() => {
        const current = session.current;
        return !active || current === null || token === current.token
          ? Effect.void
          : register(token);
      });
      forkFeatureEffect(refresh.pipe(session.lock.withPermit));
    };
    const subscribe = Effect.acquireUseRelease(
      push.watchToken(onToken),
      () => Effect.never,
      (unsubscribe) => Effect.sync(unsubscribe),
    ).pipe(Effect.catch(() => Effect.sync(nativeError)));
    const listener = forkFeatureEffect(subscribe);
    return () => {
      active = false;
      listener.pipe(Fiber.interrupt, forkFeatureEffect);
    };
  }, [enrolled, push, register, session, nativeError]);
}
