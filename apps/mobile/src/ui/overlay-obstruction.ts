import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { type OverlayObstruction, useReportObstruction } from "./overlay-context";

/**
 * Keeps bottom toasts and banners clear of `obstruction` while the caller's screen is focused, so
 * a mounted but covered screen (a tab left behind, the workspace under /account) stops counting.
 */
export const useOverlayObstruction = ({ bottom, left }: OverlayObstruction): void => {
  const report = useReportObstruction();
  useFocusEffect(
    useCallback(() => {
      report({ bottom, left });
      return () => report(undefined);
    }, [report, bottom, left]),
  );
};
