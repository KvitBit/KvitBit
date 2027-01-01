import type { PushDeviceView } from "@kvitbit/api-contract";
import { PushDeviceId, type PushPlatform } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { type KeyValueStorage, useKeyValueStorage } from "../../platform/key-value-storage";
import type { ApiRunner } from "../../runtime/api-runtime";
import { useApi } from "../../runtime/api-runtime";
import type { NativePush, PushPermission } from "./native-push";
import { forkFeatureEffect } from "./ui-effect";

const noop = () => undefined;
export const EnrollmentContext = createContext<ReturnType<typeof useEnrollment>>({
  permission: "unsupported",
  enrolling: false,
  enroll: noop,
  forget: () => Effect.void,
  revokeCurrent: () => Effect.void,
  clearLocal: () => Effect.void,
  openSettings: noop,
  registered: [],
  removed: new Set(),
  error: null,
  clearError: noop,
  lock: Semaphore.makeUnsafe(1),
});

export const usePushEnrollment = () => useContext(EnrollmentContext);

interface EnrollmentState {
  readonly permission: PushPermission | null;
  readonly enrolling: boolean;
  readonly enrolled: boolean;
  readonly registered: ReadonlyArray<PushDeviceView>;
  readonly removed: ReadonlySet<PushDeviceId>;
  readonly error: UiError | null;
}

function newEnrollment(supported: boolean): EnrollmentState {
  return {
    permission: supported ? null : "unsupported",
    enrolling: false,
    enrolled: false,
    registered: [],
    removed: new Set(),
    error: null,
  };
}

interface EnrollmentSession {
  state: EnrollmentState;
  current: { readonly id: PushDeviceId; readonly token: string | null } | null;
  readonly slot: string;
  readonly storage: KeyValueStorage;
  readonly lock: Semaphore.Semaphore;
  readonly fibers: Set<Fiber.Fiber<void>>;
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => EnrollmentState;
  readonly update: (patch: Partial<EnrollmentState>) => void;
}

function enrollmentSession(
  supported: boolean,
  slot: string,
  storage: KeyValueStorage,
): EnrollmentSession {
  const listeners = new Set<() => void>();
  const session: EnrollmentSession = {
    state: newEnrollment(supported),
    current: null,
    slot,
    storage,
    fibers: new Set(),
    lock: Semaphore.makeUnsafe(1),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => session.state,
    update: (patch) => {
      session.state = { ...session.state, ...patch };
      for (const listener of listeners) listener();
    },
  };
  return session;
}

function forkEnrollment(session: EnrollmentSession, effect: Effect.Effect<void>) {
  const fiber = forkFeatureEffect(effect.pipe(session.lock.withPermit));
  session.fibers.add(fiber);
  fiber.addObserver(() => {
    session.fibers.delete(fiber);
  });
}

function useEnrollmentLifetime(session: EnrollmentSession) {
  useEffect(
    () => () => {
      Fiber.interruptAll(session.fibers).pipe(forkFeatureEffect);
    },
    [session],
  );
}

export function useEnrollment({
  push,
  accountId,
}: {
  readonly push: NativePush;
  readonly accountId: string | null;
}) {
  const api = useApi();
  const storage = useKeyValueStorage();
  const slot = `push-enrollment:${api.origin.length}:${api.origin}:${accountId ?? ""}`;
  const session = useMemo(
    () => enrollmentSession(push.supported && accountId !== null, slot, storage),
    [push, accountId, slot, storage],
  );
  useEnrollmentLifetime(session);
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const update = session.update;
  const clearError = useCallback(() => update({ error: null }), [update]);
  const nativeError = useCallback(() => {
    update({ error: { _tag: "Unexpected", status: null, requestId: null } });
  }, [update]);

  const register = useCallback(
    (token: string, intent?: "user") =>
      registerToken({ token, intent, api, push, session, update }),
    [api, push, session, update],
  );

  const enroll = useCallback(
    () => startEnrollment({ api, push, register, session, update, nativeError }),
    [api, push, register, session, update, nativeError],
  );

  const confirm = useCallback(
    (id: PushDeviceId) => confirmDevice({ api, session, id, update }),
    [api, session, update],
  );
  useRestoreEnrollment({ api, push, session, confirm, register, update });
  useTokenRotation({ enrolled: state.enrolled, push, session, register, confirm, nativeError });

  const forget = useCallback(
    (id: PushDeviceId) => forgetDevice({ id, session, update }),
    [session, update],
  );
  const revokeCurrent = useCallback(
    () => revokeCurrentDevice({ api, session, update }),
    [api, session, update],
  );
  const clearLocal = useCallback(
    () => clearLocalEnrollment({ session, update }),
    [session, update],
  );
  const openSettings = useCallback(() => {
    forkFeatureEffect(push.openSettings.pipe(Effect.catch(reportNativeError(nativeError))));
  }, [push, nativeError]);

  return {
    permission: state.permission,
    enrolling: state.enrolling,
    registered: state.registered,
    removed: state.removed,
    error: state.error,
    enroll,
    forget,
    revokeCurrent,
    clearLocal,
    openSettings,
    clearError,
    lock: session.lock,
  };
}

const registerToken = Effect.fn("MobilePush.register")(function* ({
  api,
  push,
  session,
  token,
  intent,
  update,
}: {
  readonly api: ApiRunner;
  readonly push: Pick<NativePush, "platform" | "deviceLabel">;
  readonly session: EnrollmentSession;
  readonly token: string;
  readonly intent: "user" | undefined;
  readonly update: (next: Partial<EnrollmentState>) => void;
}) {
  const result = yield* Effect.promise(() =>
    api.run((client) =>
      client.notifications.registerPushDevice({
        headers: intent === "user" ? { "x-kvitbit-push-intent": "user" } : {},
        payload: { platform: push.platform, token, deviceLabel: push.deviceLabel },
      }),
    ),
  );
  if (result._tag !== "Ok") return update({ error: result.error });
  const device = result.value;
  const previous = session.current?.id;
  session.current = { id: device.id, token };
  yield* session.storage.set(session.slot, device.id).pipe(Effect.ignore);
  const removed = new Set(session.state.removed);
  removed.delete(device.id);
  update({
    enrolled: true,
    removed,
    registered: [device, ...Arr.filter(session.state.registered, (row) => row.id !== device.id)],
  });
  if (previous !== undefined && previous !== device.id) {
    yield* retireDevice({ api, session, id: previous, update });
  }
});

function useTokenRotation({
  enrolled,
  push,
  session,
  register,
  confirm,
  nativeError,
}: {
  readonly enrolled: boolean;
  readonly push: NativePush;
  readonly session: EnrollmentSession;
  readonly register: (token: string) => Effect.Effect<void>;
  readonly confirm: (id: PushDeviceId) => Effect.Effect<boolean>;
  readonly nativeError: () => void;
}) {
  useEffect(() => {
    if (!enrolled) return;
    let active = true;
    const onToken = (token: string) => {
      const refresh = Effect.suspend(() => {
        const current = session.current;
        return !active || current === null || token === current.token
          ? Effect.void
          : Effect.flatMap(confirm(current.id), (confirmed) =>
              register(token).pipe(
                Effect.when(Effect.sync(() => confirmed && active)),
                Effect.asVoid,
              ),
            );
      });
      forkEnrollment(session, refresh);
    };
    const subscribe = Effect.acquireUseRelease(
      push.watchToken(onToken),
      () => Effect.never,
      (unsubscribe) =>
        Effect.try({
          try: unsubscribe,
          catch: (cause) => `unsubscribe failed: ${String(cause)}`,
        }).pipe(Effect.catch(reportNativeError(nativeError))),
    ).pipe(Effect.catch(reportNativeError(nativeError)));
    const listener = forkFeatureEffect(subscribe);
    return () => {
      active = false;
      listener.pipe(Fiber.interrupt, forkFeatureEffect);
    };
  }, [enrolled, push, register, confirm, session, nativeError]);
}

type UpdateEnrollment = (next: Partial<EnrollmentState>) => void;

const forgetDevice = Effect.fn("MobilePush.forget")(function* ({
  id,
  session,
  update,
}: {
  readonly id: PushDeviceId;
  readonly session: EnrollmentSession;
  readonly update: UpdateEnrollment;
}) {
  if (session.current?.id === id) {
    session.current = null;
    yield* session.storage.remove(session.slot).pipe(Effect.ignore);
  }
  update({
    enrolled: session.current !== null,
    registered: Arr.filter(session.state.registered, (device) => device.id !== id),
    removed: new Set([...session.state.removed, id]),
  });
});

const retireDevice = Effect.fn("MobilePush.retire")(function* ({
  api,
  session,
  id,
  update,
}: {
  readonly api: ApiRunner;
  readonly session: EnrollmentSession;
  readonly id: PushDeviceId;
  readonly update: UpdateEnrollment;
}) {
  const result = yield* Effect.promise(() =>
    api.run((client) => client.notifications.revokePushDevice({ headers: {}, params: { id } })),
  );
  if (result._tag === "Ok" || result.error._tag === "NotFound") {
    yield* forgetDevice({ id, session, update });
    return;
  }
  update({ error: result.error });
});

const confirmDevice = Effect.fn("MobilePush.confirm")(function* ({
  api,
  session,
  id,
  update,
}: {
  readonly api: ApiRunner;
  readonly session: EnrollmentSession;
  readonly id: PushDeviceId;
  readonly update: UpdateEnrollment;
}) {
  const result = yield* Effect.promise(() =>
    api.run((client) => client.notifications.listPushDevices()),
  );
  if (result._tag !== "Ok") return false;
  const ids = new Set(Arr.map(result.value.devices, (device) => device.id));
  if (!ids.has(id)) {
    if (session.current?.id !== id) {
      yield* session.storage.remove(session.slot).pipe(Effect.ignore);
    }
    yield* forgetDevice({ id, session, update });
  }
  update({ registered: Arr.filter(session.state.registered, (device) => ids.has(device.id)) });
  return ids.has(id);
});

const SIGN_OUT_REVOKE_TIMEOUT = Duration.seconds(5);

function startEnrollment({
  api,
  push,
  register,
  session,
  update,
  nativeError,
}: {
  readonly api: ApiRunner;
  readonly push: NativePush;
  readonly register: (token: string, intent: "user") => Effect.Effect<void>;
  readonly session: EnrollmentSession;
  readonly update: UpdateEnrollment;
  readonly nativeError: () => void;
}) {
  if (session.state.permission === "unsupported" || session.state.enrolling) return;
  update({ enrolling: true, error: null });
  const request = Effect.gen(function* () {
    if (!(yield* isTransportAvailable(api, push.platform))) return;
    const permission = yield* push.requestPermission;
    update({ permission });
    if (permission !== "granted") return;
    const token = yield* push.getToken;
    yield* register(token, "user");
  });
  forkEnrollment(
    session,
    request.pipe(
      Effect.catch(reportNativeError(nativeError)),
      Effect.ensuring(Effect.sync(() => update({ enrolling: false }))),
    ),
  );
}

const reportNativeError =
  (nativeError: () => void) =>
  <E>(error: E) =>
    Effect.logWarning("Push notification native call failed", error).pipe(
      Effect.andThen(Effect.sync(nativeError)),
    );

const isTransportAvailable = Effect.fn("MobilePush.isTransportAvailable")(function* (
  api: ApiRunner,
  platform: PushPlatform,
) {
  const result = yield* Effect.promise(() =>
    api.run((client) => client.notifications.vapidPublicKey()),
  );
  if (result._tag !== "Ok") return false;
  return platform === "web_push" ? result.value.transports.webPush : result.value.transports.fcm;
});

/** Clears this device's stored enrollment slot without calling the server (e.g. after deleteAccount). */
const clearLocalEnrollment = Effect.fn("MobilePush.clearLocal")(function* ({
  session,
  update,
}: {
  readonly session: EnrollmentSession;
  readonly update: UpdateEnrollment;
}) {
  const previous = session.current?.id;
  session.current = null;
  yield* session.storage.remove(session.slot).pipe(Effect.ignore);
  if (previous !== undefined) {
    update({
      enrolled: false,
      registered: Arr.filter(session.state.registered, (device) => device.id !== previous),
      removed: new Set([...session.state.removed, previous]),
    });
  }
});

/**
 * Best-effort revoke of this device's push registration before sign-out invalidates the session.
 * Never fails or blocks sign-out beyond a short timeout, and always clears the local slot.
 */
const revokeCurrentDevice = Effect.fn("MobilePush.revokeCurrent")(function* ({
  api,
  session,
  update,
}: {
  readonly api: ApiRunner;
  readonly session: EnrollmentSession;
  readonly update: UpdateEnrollment;
}) {
  const rawStored =
    session.current === null
      ? yield* session.storage.get(session.slot).pipe(
          Effect.map(Option.getOrNull),
          Effect.orElseSucceed(() => null),
        )
      : null;
  const stored =
    session.current?.id ??
    Option.getOrUndefined(Schema.decodeUnknownOption(PushDeviceId)(rawStored));
  if (stored !== undefined) {
    yield* Effect.promise(() =>
      api.run((client) =>
        client.notifications.revokePushDevice({ headers: {}, params: { id: stored } }),
      ),
    ).pipe(Effect.timeoutOption(SIGN_OUT_REVOKE_TIMEOUT), Effect.ignore);
  }
  yield* clearLocalEnrollment({ session, update });
});

function useRestoreEnrollment({
  api,
  push,
  session,
  confirm,
  register,
  update,
}: {
  readonly api: ApiRunner;
  readonly push: NativePush;
  readonly session: EnrollmentSession;
  readonly confirm: (id: PushDeviceId) => Effect.Effect<boolean>;
  readonly register: (token: string) => Effect.Effect<void>;
  readonly update: UpdateEnrollment;
}) {
  useEffect(() => {
    if (session.state.permission === "unsupported") return;
    const restore = Effect.gen(function* () {
      if (session.current !== null) return;
      const rawStored = yield* session.storage.get(session.slot);
      const stored = Option.getOrNull(rawStored);
      const id = Schema.decodeUnknownOption(PushDeviceId)(stored);
      if (Option.isNone(id) || !(yield* push.hasPermission)) return;
      if (!(yield* isTransportAvailable(api, push.platform))) return;
      if (!(yield* confirm(id.value))) return;
      session.current = { id: id.value, token: null };
      update({ enrolled: true, permission: "granted" });
      const token = yield* push.getToken;
      yield* register(token);
    });
    const restoreFiber = forkFeatureEffect(restore.pipe(session.lock.withPermit, Effect.ignore));
    return () => {
      restoreFiber.pipe(Fiber.interrupt, forkFeatureEffect);
    };
  }, [api, push, session, confirm, register, update]);
}
