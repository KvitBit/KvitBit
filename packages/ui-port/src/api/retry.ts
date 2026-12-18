/**
 * Retry backoff configuration and connectivity state: online/offline from platform signals and
 * observed request outcomes.
 */

import type { UiError } from "./errors";

export interface Backoff {
  readonly baseMillis: number;
  readonly factor: number;
  readonly maxMillis: number;
  readonly maxAttempts: number;
}

// --- connectivity -------------------------------------------------------------------------------

export type Connectivity =
  | { readonly _tag: "Online" }
  | { readonly _tag: "Offline"; readonly since: number };

const online: Connectivity = { _tag: "Online" };

/** Platform signal (navigator.onLine events, NetInfo). */
const fromPlatform = (state: Connectivity, isOnline: boolean, now: number): Connectivity =>
  isOnline ? online : state._tag === "Offline" ? state : { _tag: "Offline", since: now };

/**
 * What a finished request says: `Offline` means no response arrived; any response (success or a
 * wire error) proves the server is reachable. Timeouts and cancellations say nothing.
 */
const observe = (
  state: Connectivity,
  outcome: { readonly _tag: "Ok" } | { readonly _tag: "Err"; readonly error: UiError },
  now: number,
): Connectivity => {
  if (outcome._tag === "Ok") return online;
  switch (outcome.error._tag) {
    case "Offline":
      return state._tag === "Offline" ? state : { _tag: "Offline", since: now };
    case "Timeout":
    case "Cancelled":
      return state;
    case "Unexpected":
      // Without a status no HTTP response arrived (a pre-send defect): it proves nothing.
      return outcome.error.status === null ? state : online;
    default:
      return online;
  }
};

export const Connectivity = { online, fromPlatform, observe } as const;
