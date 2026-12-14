import type { Remote } from "@kvitbit/ui-port/api";

/** First loads have a skeleton. Only a reload with visible data needs the refresh indicator. */
export const isRefreshing = (state: Remote<unknown, unknown>): boolean =>
  state._tag === "Ready" && state.refreshing;
