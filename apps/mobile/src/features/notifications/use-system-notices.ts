import { Remote } from "@kvitbit/ui-port/api";
import type { OnlineClient } from "@kvitbit/ui-port/local";
import type { systemNoticeKey } from "@kvitbit/ui-port/view-models";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { useEffect, useMemo } from "react";
import { AppState } from "react-native";
import { useRemote } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../shared/ui-effect";

/** Active notices, refetched on app foreground and retried after a failed load (stale ones stay). */
export function useSystemNotices({
  signedIn,
  retryAfter = "30 seconds",
}: {
  readonly signedIn: boolean;
  readonly retryAfter?: Duration.Input;
}): ReadonlyArray<Parameters<typeof systemNoticeKey>[0]> {
  const { state, reload } = useRemote(
    useMemo(
      () => (signedIn ? (api: OnlineClient) => api.notifications.systemNotices() : null),
      [signedIn],
    ),
  );
  useEffect(() => {
    if (!signedIn) return;
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") reload();
    });
    return () => sub.remove();
  }, [signedIn, reload]);
  const failed = state._tag === "Failed";
  useEffect(() => {
    if (!(signedIn && failed)) return;
    const retry = Effect.sleep(retryAfter).pipe(
      Effect.andThen(Effect.sync(reload)),
      forkFeatureEffect,
    );
    return () => {
      retry.pipe(Fiber.interrupt, forkFeatureEffect);
    };
  }, [signedIn, failed, reload, retryAfter]);
  return signedIn
    ? Option.match(Remote.value(state), { onNone: () => [], onSome: (data) => data.notices })
    : [];
}
