import { useEffect, useState } from "react";

interface RefreshOptions {
  readonly onRefresh?: () => void;
  readonly refreshing?: boolean;
}

export function usePullRefresh({ onRefresh: reload, refreshing: busy }: RefreshOptions) {
  const [pull, setPull] = useState<"idle" | "requested" | "tracking">("idle");

  // Remote hooks start the read in an effect. Keep the native control active through
  // that first commit, then follow the read until it settles (including a no-op).
  useEffect(() => {
    if (pull === "requested") setPull("tracking");
    else if (pull === "tracking" && busy !== true) setPull("idle");
  }, [pull, busy]);

  return {
    refreshing: pull === "requested" || (pull === "tracking" && busy === true),
    onRefresh: () => {
      if (busy !== undefined) setPull("requested");
      reload?.();
    },
  };
}
