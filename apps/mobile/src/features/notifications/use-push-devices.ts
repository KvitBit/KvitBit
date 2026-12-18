import type { PushDeviceView } from "@kvitbit/api-contract";
import type { PushDeviceId } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useCallback, useState } from "react";
import { useApi } from "../../runtime/api-runtime";
import { usePushEnrollment } from "../shared/push-enrollment-context";
import { forkFeatureEffect } from "../shared/ui-effect";

export interface PushDevicesState {
  /** The device with a test or removal in flight; blocks other device actions. */
  readonly busyId: PushDeviceId | null;
  readonly notice: { readonly id: PushDeviceId; readonly sent: boolean } | null;
}

export function usePushDevices(loaded: ReadonlyArray<PushDeviceView>) {
  const api = useApi();
  const [devices, setDevices] = useState(loaded);
  const [state, setState] = useState<PushDevicesState>({ busyId: null, notice: null });
  const [error, setError] = useState<UiError | null>(null);
  const enrollment = usePushEnrollment();
  const [loadedEnrollment] = useState(enrollment.registered);
  const begin = useCallback(
    (id: PushDeviceId) => {
      setState({ busyId: id, notice: null });
      setError(null);
      enrollment.clearError();
    },
    [enrollment.clearError],
  );
  const fail = useCallback((e: UiError) => {
    setState({ busyId: null, notice: null });
    setError(e);
  }, []);
  const test = useCallback(
    (id: PushDeviceId) => {
      begin(id);
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() =>
            api.run((client) => client.notifications.testPushDevice({ params: { id } })),
          );
          if (result._tag !== "Ok") return fail(result.error);
          setState({ busyId: null, notice: { id, sent: result.value.sent } });
        }),
      );
    },
    [api, begin, fail],
  );
  const remove = useCallback(
    (id: PushDeviceId) => {
      begin(id);
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() =>
            api.run((client) =>
              client.notifications.revokePushDevice({
                headers: { "x-kvitbit-push-intent": "user" },
                params: { id },
              }),
            ),
          );
          if (result._tag !== "Ok") return fail(result.error);
          yield* enrollment.forget(id);
          setDevices((current) => Arr.filter(current, (d) => d.id !== id));
          setState({ busyId: null, notice: null });
        }).pipe(enrollment.lock.withPermit),
      );
    },
    [api, begin, fail, enrollment.forget, enrollment.lock],
  );
  // A fresh device list wins over registrations made before this screen opened.
  const registered = Arr.filter(enrollment.registered, (row) => !loadedEnrollment.includes(row));
  const registeredIds = new Set(Arr.map(registered, (device) => device.id));
  const rows = [
    ...registered,
    ...Arr.filter(devices, ({ id }) => !(registeredIds.has(id) || enrollment.removed.has(id))),
  ];
  return { ...state, ...enrollment, devices: rows, error: error ?? enrollment.error, test, remove };
}
