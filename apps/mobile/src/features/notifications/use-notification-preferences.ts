import type { AlertTopic, NotificationChannel } from "@kvitbit/domain/contract";
import type { UiError } from "@kvitbit/ui-port/api";
import {
  NOTIFICATION_CHANNELS,
  type PreferenceRow,
  preferencePatch,
  preferenceRowsFor,
  setPreference,
} from "@kvitbit/ui-port/view-models";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useEffect, useRef, useState } from "react";
import { editorWrite, useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../shared/ui-effect";

export interface PreferenceToggleInput {
  readonly topic: AlertTopic;
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
}

export function useNotificationPreferences({
  loaded,
  channels = NOTIFICATION_CHANNELS,
}: {
  readonly loaded: ReadonlyArray<PreferenceRow> | null;
  readonly channels?: ReadonlyArray<NotificationChannel>;
}) {
  const api = useApi();
  const [rows, setRows] = useState<ReadonlyArray<PreferenceRow>>(loaded ?? []);
  const [error, setError] = useState<UiError | null>(null);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useEffect(() => {
    if (loaded !== null) setRows(loaded);
  }, [loaded]);
  const update = useCallback((next: ReadonlyArray<PreferenceRow>) => {
    rowsRef.current = next;
    setRows(next);
  }, []);
  const toggle = useCallback(
    (input: PreferenceToggleInput) => {
      const current = rowsRef.current;
      Option.map(preferencePatch({ rows: current, ...input }), (payload) => {
        update(setPreference({ rows: current, ...input }));
        setError(null);
        forkFeatureEffect(
          Effect.gen(function* () {
            const result = yield* Effect.promise(() =>
              api.store((store) =>
                store
                  .write("notifications.updatePreferences", { payload })
                  .pipe(Effect.flatMap(editorWrite({ store, scope: { _tag: "Account" } }))),
              ),
            );
            if (result._tag === "Ok") {
              if (result.value._tag === "Confirmed") {
                update(preferenceRowsFor({ prefs: result.value.value, channels }));
              }
              return;
            }
            // Revert only this toggle; another in-flight toggle keeps its optimistic value.
            update(setPreference({ rows: rowsRef.current, ...input, enabled: !input.enabled }));
            setError(result.error);
          }),
        );
      });
    },
    [api, update, channels],
  );
  return { rows, error, toggle };
}
