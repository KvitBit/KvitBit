/** Time zone, quiet hours and email digest cadence of the account (ADR-0011). */
import type { NotificationPreferences, NotificationPreferencesPatch } from "@kvitbit/api-contract";
import type { AlertTopic, DigestMode } from "@kvitbit/domain/contract";
import type { Text } from "@kvitbit/ui-port";
import type { UiError } from "@kvitbit/ui-port/api";
import { digestPatch, digestRows, quietHoursPatch } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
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

type Update = (prefs: Preferences) => Preferences;

/** Replaces one email row's `enabled`; digest PATCHes must carry the live toggle value. */
const withEmailEnabled = (payload: Patch, enabled: boolean): Patch => ({
  ...payload,
  preferences: Arr.map(payload.preferences ?? [], (p) => ({ ...p, enabled })),
});

/** Optimistic account PATCHes; a failure reverts only its own field. */
function useOptimisticPrefs(loaded: Preferences) {
  const api = useApi();
  const [prefs, setPrefs] = useState(loaded);
  const [error, setError] = useState<UiError | null>(null);
  const save = useCallback(
    (payload: Patch, apply: Update, revert: Update, onFail: () => void = () => undefined) => {
      setPrefs(apply);
      setError(null);
      forkFeatureEffect(
        Effect.gen(function* () {
          const result = yield* Effect.promise(() =>
            api.run((client) => client.notifications.updatePreferences({ payload })),
          );
          if (result._tag === "Ok") return;
          setPrefs(revert);
          onFail();
          setError(result.error);
        }),
      );
    },
    [api],
  );
  return { prefs, error, save };
}

export function useNotificationTiming({
  loaded,
  emailEnabled,
}: {
  readonly loaded: Preferences;
  /** The email toggle as the Phase 2 switches currently show it. */
  readonly emailEnabled: (topic: AlertTopic) => boolean;
}) {
  const { prefs, error, save } = useOptimisticPrefs(loaded);
  const [quiet, setQuiet] = useState<QuietHours>(loaded.quietHours);
  const [quietError, setQuietError] = useState<Text | null>(null);
  const setTimeZone = (timeZone: string) => {
    const before = prefs.timeZone;
    save(
      { timeZone },
      (p) => ({ ...p, timeZone }),
      (p) => ({ ...p, timeZone: before }),
    );
  };
  const setDigest = (topic: AlertTopic, mode: DigestMode) => {
    const before = Option.match(
      Arr.findFirst(digestRows(prefs), (r) => r.topic === topic),
      { onNone: (): DigestMode => "instant", onSome: (r) => r.mode },
    );
    save(
      withEmailEnabled(digestPatch({ prefs, topic, mode }), emailEnabled(topic)),
      (p) => withDigest(p, topic, mode),
      (p) => withDigest(p, topic, before),
    );
  };
  const saveQuiet = (next: QuietHours) => {
    const before = prefs.quietHours;
    setQuiet(next);
    setQuietError(null);
    save(
      { quietHours: next },
      (p) => ({ ...p, quietHours: next }),
      (p) => ({ ...p, quietHours: before }),
      () => setQuiet(before),
    );
  };
  const commitQuiet = (next: QuietHours) => {
    // Turning off keeps the saved times, so a half-typed draft never blocks it.
    if (!next.enabled) return saveQuiet({ ...prefs.quietHours, enabled: false });
    const checked = quietHoursPatch(next);
    if (!checked.ok) return setQuietError(checked.error);
    saveQuiet(next);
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
