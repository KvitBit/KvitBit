import type { SyncStatus } from "@kvitbit/ui-port/local";
import { useEffect, useRef, useState } from "react";
import { useApi } from "../../runtime/api-runtime";

const sameCounts = (a: SyncStatus | null, b: SyncStatus): boolean =>
  a !== null &&
  a.attention === b.attention &&
  a.deferred === b.deferred &&
  a.unsynced === b.unsynced;

/** The shell's `SyncStatus`; repeated statuses with the same counts keep the same object. */
export function useSyncStatus(): SyncStatus | null {
  const { subscribeStatus } = useApi();
  const [status, setStatus] = useState<SyncStatus | null>(null);
  useEffect(
    () =>
      subscribeStatus((next) =>
        setStatus((current) => (sameCounts(current, next) ? current : next)),
      ),
    [subscribeStatus],
  );
  return status;
}

/**
 * Calls `announce` once each time `attention` rises (ADR-0018 L3: new attention is announced
 * out-of-flow). A first status that already carries attention counts as a rise from 0.
 */
export function useAttentionRise({
  status,
  announce,
}: {
  readonly status: SyncStatus | null;
  readonly announce: () => void;
}): void {
  const seen = useRef(0);
  const latest = useRef(announce);
  latest.current = announce;
  const attention = status?.attention ?? 0;
  useEffect(() => {
    const rose = attention > seen.current;
    seen.current = attention;
    if (rose) latest.current();
  }, [attention]);
}
