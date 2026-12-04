/**
 * Session-wide notification state: the unread count (polled with ETag on app foreground and
 * screen focus, no SSE in phase 1) and the System Notices dismissed in this app session.
 */
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useSession } from "../../session/session-provider";
import { withDismissed } from "./model";
import { NotificationsContext } from "./notifications-context";
import { PushEnrollmentProvider } from "./push-enrollment-provider";
import { useUnreadPoll } from "./use-unread-poll";

export function NotificationsProvider(props: { readonly children: ReactNode }) {
  const session = useSession().state;
  const signedIn = session.status === "signed-in";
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
    <NotificationsContext.Provider value={value}>
      <PushEnrollmentProvider accountId={session.status === "signed-in" ? session.user.id : null}>
        {props.children}
      </PushEnrollmentProvider>
    </NotificationsContext.Provider>
  );
}
