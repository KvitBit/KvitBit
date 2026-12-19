import * as Effect from "effect/Effect";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useApi } from "../../runtime/api-runtime";
import { forkFeatureEffect } from "../shared/ui-effect";
import { initialUnreadPoll, nextUnreadPoll, type UnreadPoll, unreadQuery } from "./model";

/** The unread count, polled with ETag on sign-in and app foreground. */
export function useUnreadPoll(signedIn: boolean) {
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
