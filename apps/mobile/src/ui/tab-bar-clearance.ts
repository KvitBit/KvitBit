import { createContext, useContext } from "react";

/**
 * Bottom padding a screen needs so its content scrolls clear of the floating
 * tab dock. 0 outside the workspace tabs and wherever the dock is hidden.
 */
export const TabBarClearance = createContext(0);

export const useTabBarClearance = (): number => useContext(TabBarClearance);
