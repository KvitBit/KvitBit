/** Time zone, quiet hours and email digest cadence of the account (ADR-0011). */
import type { NotificationPreferences, NotificationPreferencesPatch } from "@kvitbit/api-contract";
import type { AlertTopic, DigestMode } from "@kvitbit/domain/contract";
import type { Text } from "@kvitbit/ui-port";
import type { UiError } from "@kvitbit/ui-port/api";
import { digestPatch, digestRows, quietHoursPatch } from "@kvitbit/ui-port/view-models";
import * as Arr from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { useCallback, useMemo, useRef, useState } from "react";
import { type ApiRunner, editorWrite, useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../shared/ui-effect";
import {
  type AutosaveAdapterResult,
  autosaveOutcomeFromError,
  useAutosave,
  type WriteAdapter,
  whileCurrent,
} from "../shared/use-autosave";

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

const writeNotificationPreferences = (api: ApiRunner, payload: Patch) =>
  Effect.promise(() =>
    api.store((store) =>
      store
        .write("notifications.updatePreferences", { payload })
        .pipe(Effect.flatMap(editorWrite({ store, scope: { _tag: "Account" } }))),
    ),
  );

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
          const result = yield* writeNotificationPreferences(api, payload);
          if (result._tag === "Ok") return;
          setPrefs(revert);
          onFail();
          setError(result.error);
        }),
      );
    },
    [api],
  );
  return { prefs, setPrefs, error, setError, save };
}

export function useNotificationTiming({
  loaded,
  emailEnabled,
}: {
  readonly loaded: Preferences;
  /** The email toggle as the Phase 2 switches currently show it. */
  readonly emailEnabled: (topic: AlertTopic) => boolean;
}) {
  const { prefs, setPrefs, error, setError, save } = useOptimisticPrefs(loaded);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const quietControls = useQuietHoursAutosave({
    loaded: loaded.quietHours,
    prefsRef,
    setPrefs,
    setError,
  });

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

  return {
    prefs,
    ...quietControls,
    error,
    setTimeZone,
    setDigest,
  };
}

function useQuietHoursAutosave({
  loaded,
  prefsRef,
  setPrefs,
  setError,
}: {
  readonly loaded: QuietHours;
  readonly prefsRef: { readonly current: Preferences };
  readonly setPrefs: (updater: Update) => void;
  readonly setError: (error: UiError | null) => void;
}) {
  const api = useApi();
  const [quiet, setQuiet] = useState<QuietHours>(loaded);
  const quietRef = useRef<QuietHours>(quiet);
  quietRef.current = quiet;
  const [quietError, setQuietError] = useState<Text | null>(null);

  const quietAdapter = useMemo<WriteAdapter<QuietHours>>(
    () => ({
      write: (next, isCurrent): Effect.Effect<AutosaveAdapterResult> =>
        Effect.gen(function* () {
          const publishPrefs = whileCurrent(isCurrent)(setPrefs);
          const publishError = whileCurrent(isCurrent)(setError);
          const before = prefsRef.current.quietHours;
          publishPrefs((p) => ({ ...p, quietHours: next }));
          publishError(null);
          const result = yield* writeNotificationPreferences(api, { quietHours: next });
          if (result._tag === "Ok") {
            return result.value._tag === "Queued"
              ? { _tag: "Queued", intentId: result.value.intent.id }
              : { _tag: "Confirmed" };
          }
          publishPrefs((p) => ({ ...p, quietHours: before }));
          publishError(result.error);
          return autosaveOutcomeFromError(result.error);
        }),
    }),
    [api, prefsRef, setError, setPrefs],
  );

  const quietAutosave = useAutosave<QuietHours>({
    adapter: quietAdapter,
    getPayload: () => quietRef.current,
    validate: () => {
      const current = quietRef.current;
      return { valid: current.enabled === false || quietHoursPatch(current).ok };
    },
  });

  const editQuiet = (next: QuietHours) => {
    quietRef.current = next;
    setQuiet(next);
    setQuietError(next.enabled ? quietHoursValidationError(next) : null);
    quietAutosave.markDirty("text");
  };

  const commitQuiet = (next: QuietHours) => {
    // Turning off keeps the saved times, so a half-typed draft never blocks it.
    if (!next.enabled) {
      const disabled = { ...prefsRef.current.quietHours, enabled: false };
      quietRef.current = disabled;
      setQuiet(disabled);
      setQuietError(null);
      quietAutosave.commitNow();
      return;
    }
    const validationError = quietHoursValidationError(next);
    if (validationError !== null) {
      setQuietError(validationError);
      return;
    }
    quietRef.current = next;
    setQuiet(next);
    setQuietError(null);
    quietAutosave.commitNow();
  };

  return {
    quiet,
    quietError,
    quietAutosave,
    editQuiet,
    commitQuiet,
    flushQuiet: quietAutosave.flush,
  };
}

function quietHoursValidationError(quiet: QuietHours): Text | null {
  const checked = quietHoursPatch(quiet);
  return checked.ok ? null : checked.error;
}

export type NotificationTiming = ReturnType<typeof useNotificationTiming>;
