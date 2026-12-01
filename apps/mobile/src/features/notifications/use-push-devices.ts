import type { PushDeviceView } from "@kvitbit/api-contract";
import type { PushDeviceId } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useCallback, useState } from "react";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../ui-effect";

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
  const begin = useCallback((id: PushDeviceId) => {
    setState({ busyId: id, notice: null });
    setError(null);
  }, []);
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
            api.run((client) => client.notifications.revokePushDevice({ params: { id } })),
          );
          if (result._tag !== "Ok") return fail(result.error);
          setDevices((current) => Arr.filter(current, (d) => d.id !== id));
          setState({ busyId: null, notice: null });
        }),
      );
    },
    [api, begin, fail],
  );
  return { devices, ...state, error, test, remove };
}
