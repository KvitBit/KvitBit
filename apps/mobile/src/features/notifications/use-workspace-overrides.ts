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
import { useCallback, useRef, useState } from "react";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../ui-effect";

type Patch = typeof WorkspaceNotificationPreferencesPatch.Type;

export function useWorkspaceOverrides(props: {
  readonly workspaceId: WorkspaceId;
  readonly loaded: ReadonlyArray<OverrideRow>;
  readonly channels: ReadonlyArray<NotificationChannel>;
}) {
  const api = useApi();
  const { workspaceId, channels } = props;
  const [rows, setRows] = useState(props.loaded);
  const [error, setError] = useState<UiError | null>(null);
  const [busy, setBusy] = useState(false);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const send = useCallback(
    (payload: Patch) => {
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
          setBusy(false);
          if (result._tag !== "Ok") return setError(result.error);
          setRows(overrideRows({ prefs: result.value, channels }));
        }),
      );
    },
    [api, workspaceId, channels],
  );
  const toggle = (intent: OverrideIntent, enabled: boolean) =>
    Option.map(overrideTogglePatch({ rows: rowsRef.current, ...intent, enabled }), send);
  const reset = (intent: OverrideIntent) =>
    Option.map(overrideResetPatch({ rows: rowsRef.current, ...intent }), send);
  return { rows, error, busy, toggle, reset };
}
