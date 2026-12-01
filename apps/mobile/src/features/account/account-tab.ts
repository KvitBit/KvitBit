import * as Arr from "effect/Array";
import * as Option from "effect/Option";

export type AccountTab =
  | "profile"
  | "appearance"
  | "security"
  | "sessions"
  | "notifications"
  | "danger";

const TABS: ReadonlyArray<AccountTab> = [
  "profile",
  "appearance",
  "security",
  "sessions",
  "notifications",
  "danger",
];

export const parseAccountTab = (raw: string | undefined): AccountTab =>
  Option.getOrElse(
    Arr.findFirst(TABS, (tab) => tab === raw),
    (): AccountTab => "profile",
  );
