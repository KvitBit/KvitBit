/**
 * Session-wide notification state: the unread count (polled with ETag on app foreground and
 * screen focus, no SSE in phase 1) and the System Notices dismissed in this app session.
 */
import * as Effect from "effect/Effect";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { useApi } from "../../runtime/api-runtime";
import { useSession } from "../../session/session-provider";
import { forkFeatureEffect } from "../ui-effect";
import {
  initialUnreadPoll,
  nextUnreadPoll,
  type UnreadPoll,
  unreadQuery,
  withDismissed,
} from "./model";
import { NotificationsContext } from "./notifications-context";

function useUnreadPoll(signedIn: boolean) {
  const api = useApi();
  const [poll, setPoll] = useState<UnreadPoll>(initialUnreadPoll);
  const latest = useRef(poll);
  latest.current = poll;
  const refreshUnread = useCallback(() => {
    if (!signedIn) return;
    forkFeatureEffect(
      Effect.gen(function* () {
        const result = yield* Effect.promise(() =>
          api.run((client) =>
            client.notifications.unreadCount({
              headers: unreadQuery(latest.current.etag),
              responseMode: "decoded-and-response",
            }),
          ),
        );
        if (result._tag === "Err") return;
        const [body, response] = result.value;
        const next = nextUnreadPoll({
          previous: latest.current,
          body: body ?? undefined,
          etag: response.headers["etag"],
        });
        latest.current = next;
        setPoll(next);
      }),
    );
  }, [api, signedIn]);
  useEffect(() => {
    if (!signedIn) {
      latest.current = initialUnreadPoll;
      setPoll(initialUnreadPoll);
      return;
    }
    refreshUnread();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") refreshUnread();
    });
    return () => sub.remove();
  }, [signedIn, refreshUnread]);
  return { unread: poll.count, refreshUnread };
}

export function NotificationsProvider(props: { readonly children: ReactNode }) {
  const signedIn = useSession().state.status === "signed-in";
  const { unread, refreshUnread } = useUnreadPoll(signedIn);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(() => new Set());
  const dismiss = useCallback(
    (key: string) => setDismissed((d) => withDismissed({ dismissed: d, key })),
    [],
  );
  const value = useMemo(
    () => ({ signedIn, unread, refreshUnread, dismissed, dismiss }),
    [signedIn, unread, refreshUnread, dismissed, dismiss],
  );
  return (
    <NotificationsContext.Provider value={value}>{props.children}</NotificationsContext.Provider>
  );
}
