import { createContext, useContext } from "react";

export interface NotificationsState {
  readonly signedIn: boolean;
  readonly unread: number;
  readonly refreshUnread: () => void;
  readonly dismissed: ReadonlySet<string>;
  readonly dismiss: (key: string) => void;
}

const signedOut: NotificationsState = {
  signedIn: false,
  unread: 0,
  refreshUnread: () => undefined,
  dismissed: new Set(),
  dismiss: () => undefined,
};

export const NotificationsContext = createContext<NotificationsState>(signedOut);

export const useNotifications = (): NotificationsState => useContext(NotificationsContext);
