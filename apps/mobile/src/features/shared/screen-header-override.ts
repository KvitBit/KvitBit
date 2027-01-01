import { createContext, useContext, useEffect } from "react";

export interface ScreenHeaderOverride {
  readonly title?: string | undefined;
  readonly onBack?: (() => void) | undefined;
}

export type SetScreenHeaderOverride = (override: ScreenHeaderOverride | null) => void;

export const ScreenHeaderOverrideContext = createContext<SetScreenHeaderOverride | null>(null);

/** Registers an optional title/back override with a hosting `Screen` (returns whether a host exists). */
export function useScreenHeaderOverride(override: ScreenHeaderOverride | null): boolean {
  const setOverride = useContext(ScreenHeaderOverrideContext);
  const title = override?.title;
  const onBack = override?.onBack;
  const active = override !== null;
  useEffect(() => {
    if (setOverride === null) return;
    setOverride(active ? { title, onBack } : null);
    return () => setOverride(null);
  }, [setOverride, active, title, onBack]);
  return setOverride !== null;
}
