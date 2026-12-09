import * as Arr from "effect/Array";
import * as Option from "effect/Option";

export type AccountTab =
  | "profile"
  | "appearance"
  | "security"
  | "sessions"
  | "notifications"
  | "danger";

export const ACCOUNT_TABS: ReadonlyArray<AccountTab> = [
  "profile",
  "appearance",
  "security",
  "sessions",
  "notifications",
  "danger",
];

export const ACCOUNT_MENU_TABS: ReadonlyArray<Exclude<AccountTab, "danger">> = [
  "profile",
  "appearance",
  "security",
  "sessions",
  "notifications",
];

export type AccountTabTitleKey =
  | "account.profile.title"
  | "account.appearance.title"
  | "account.security.title"
  | "account.security.sessions"
  | "account.notifications.title"
  | "account.danger.title";

const TAB_TITLE_KEY: Readonly<Record<AccountTab, AccountTabTitleKey>> = {
  profile: "account.profile.title",
  appearance: "account.appearance.title",
  security: "account.security.title",
  sessions: "account.security.sessions",
  notifications: "account.notifications.title",
  danger: "account.danger.title",
};

export const accountTabTitleKey = (tab: AccountTab): AccountTabTitleKey => TAB_TITLE_KEY[tab];

export const parseAccountTab = (raw: string | undefined): AccountTab =>
  Option.getOrElse(
    Arr.findFirst(ACCOUNT_TABS, (tab) => tab === raw),
    (): AccountTab => "profile",
  );
