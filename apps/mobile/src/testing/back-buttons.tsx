import * as Arr from "effect/Array";
import type { ReactElement } from "react";
import { findAll, hostTree } from "./element-tree";
import { TestWindowDimensions } from "./window-dimensions";

/** Counts Back-labelled pressables in `screen` rendered `width` dp wide inside `within`. */
export const backButtonsAt = (
  ...[width, screen, within]: [
    width: number,
    screen: ReactElement,
    within: (node: ReactElement) => ReactElement,
  ]
): number => {
  const tree = hostTree(screen, (node) => (
    <TestWindowDimensions.Provider value={{ width, height: 800, scale: 1, fontScale: 1 }}>
      {within(node)}
    </TestWindowDimensions.Provider>
  ));
  return Arr.filter(
    findAll<{ accessibilityLabel?: string }>(tree, "Pressable"),
    (p) => p.props.accessibilityLabel === "Back",
  ).length;
};
