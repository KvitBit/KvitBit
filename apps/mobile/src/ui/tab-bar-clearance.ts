import { createContext, useContext } from "react";

export interface TabBarMetrics {
  /** Distance from the screen bottom to the dock's top edge (0 when undocked). */
  readonly dockTop: number;
  /** Bottom padding scroll content needs to scroll clear of the dock and its fade (0 when undocked). */
  readonly content: number;
}

export const NO_TAB_BAR: TabBarMetrics = { dockTop: 0, content: 0 };

/**
 * Floating tab dock metrics provided by the workspace tab shell. Zeroes outside
 * the workspace tabs and wherever the dock is hidden.
 */
export const TabBarClearance = createContext<TabBarMetrics>(NO_TAB_BAR);

export const useTabBarClearance = (): TabBarMetrics => useContext(TabBarClearance);
