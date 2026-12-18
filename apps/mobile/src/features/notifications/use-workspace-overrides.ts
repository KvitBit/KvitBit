/** The member's per-Workspace notification overrides (ADR-0011). */
import type { WorkspaceNotificationPreferencesPatch } from "@kvitbit/api-contract";
import type { NotificationChannel, WorkspaceId } from "@kvitbit/domain/contract";
import { inWorkspace, type UiError } from "@kvitbit/ui-port/api";
import {
  type OverrideIntent,
  type OverrideRow,
  overrideResetPatch,
  overrideRows,
  overrideTogglePatch,
} from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../shared/ui-effect";

type Patch = typeof WorkspaceNotificationPreferencesPatch.Type;

export function useWorkspaceOverrides(props: {
  readonly workspaceId: WorkspaceId;
  readonly loaded: ReadonlyArray<OverrideRow>;
  readonly confirmWrite?: () => void;
  readonly channels: ReadonlyArray<NotificationChannel>;
}) {
  const api = useApi();
  const { workspaceId } = props;
  const [rows, setRows] = useState(props.loaded);
  const [error, setError] = useState<UiError | null>(null);
  const [busy, setBusy] = useState(false);
  const pendingRef = useRef<boolean>(false);
  const latestPropsRef = useRef(props);
  latestPropsRef.current = props;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useEffect(() => {
    if (!pendingRef.current) setRows(props.loaded);
  }, [props.loaded]);
  const send = useCallback(
    (payload: Patch) => {
      pendingRef.current = true;
      setBusy(true);
      setError(null);
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() =>
            api.run((client) =>
              client.workspaceNotifications.updatePreferences({
                params: inWorkspace(workspaceId),
                payload,
              }),
            ),
          );
          pendingRef.current = false;
          setBusy(false);
          if (result._tag !== "Ok") {
            setRows(latestPropsRef.current.loaded);
            return setError(result.error);
          }
          latestPropsRef.current.confirmWrite?.();
          setRows(overrideRows({ prefs: result.value, channels: latestPropsRef.current.channels }));
        }),
      );
    },
    [api, workspaceId],
  );
  const toggle = (intent: OverrideIntent, enabled: boolean) =>
    Option.map(overrideTogglePatch({ rows: rowsRef.current, ...intent, enabled }), send);
  const reset = (intent: OverrideIntent) =>
    Option.map(overrideResetPatch({ rows: rowsRef.current, ...intent }), send);
  return { rows, error, busy, toggle, reset };
}
