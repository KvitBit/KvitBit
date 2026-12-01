/** Time zone, quiet hours and email digest cadence of the account (ADR-0011). */
import type { NotificationPreferences, NotificationPreferencesPatch } from "@kvitbit/api-contract";
import type { AlertTopic, DigestMode } from "@kvitbit/domain/contract";
import type { Text } from "@kvitbit/ui-port";
import type { UiError } from "@kvitbit/ui-port/api";
import { digestPatch, quietHoursPatch } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import { useCallback, useState } from "react";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../ui-effect";

export type Preferences = typeof NotificationPreferences.Type;
type QuietHours = Preferences["quietHours"];
type Patch = typeof NotificationPreferencesPatch.Type;

const withDigest = (prefs: Preferences, topic: AlertTopic, mode: DigestMode): Preferences => ({
  ...prefs,
  preferences: Arr.map(prefs.preferences, (p) =>
    p.topic === topic && p.channel === "email" ? { ...p, digestMode: mode } : p,
  ),
});

export function useNotificationTiming(loaded: Preferences) {
  const api = useApi();
  const [prefs, setPrefs] = useState(loaded);
  const [quiet, setQuiet] = useState<QuietHours>(loaded.quietHours);
  const [quietError, setQuietError] = useState<Text | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  // Optimistic: show `next` now, keep the server answer, restore `previous` on failure.
  const save = useCallback(
    (payload: Patch, next: Preferences, previous: Preferences) => {
      setPrefs(next);
      setError(null);
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() =>
            api.run((client) => client.notifications.updatePreferences({ payload })),
          );
          if (result._tag === "Ok") return setPrefs(result.value);
          setPrefs(previous);
          setError(result.error);
        }),
      );
    },
    [api],
  );
  const setTimeZone = (timeZone: string) => save({ timeZone }, { ...prefs, timeZone }, prefs);
  const setDigest = (topic: AlertTopic, mode: DigestMode) =>
    save(digestPatch({ prefs, topic, mode }), withDigest(prefs, topic, mode), prefs);
  const commitQuiet = (next: QuietHours) => {
    setQuiet(next);
    const checked = quietHoursPatch(next);
    if (!checked.ok) return setQuietError(checked.error);
    setQuietError(null);
    save(checked.patch, { ...prefs, quietHours: next }, prefs);
  };
  return {
    prefs,
    quiet,
    quietError,
    error,
    setTimeZone,
    setDigest,
    /** Edits a time locally; `commitQuiet` validates and saves. */
    editQuiet: setQuiet,
    commitQuiet,
  };
}

export type NotificationTiming = ReturnType<typeof useNotificationTiming>;
