import { isLocale, type Locale } from "@kvitbit/domain/contract";

/** A workspace's stored `default_language` as a Locale; `cs` when the row is missing or unknown. */
export const workspaceLocale = (language: string | undefined): Locale =>
  language !== undefined && isLocale(language) ? language : "cs";
