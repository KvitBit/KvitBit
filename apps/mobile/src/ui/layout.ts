import { useWindowDimensions } from "react-native";

export type WindowSizeClass = "compact" | "medium" | "expanded";

export const BREAKPOINTS = {
  medium: 600,
  expanded: 900,
} as const;

export const windowSizeClass = (width: number): WindowSizeClass => {
  if (width >= BREAKPOINTS.expanded) return "expanded";
  if (width >= BREAKPOINTS.medium) return "medium";
  return "compact";
};

export interface WindowLayout {
  readonly width: number;
  readonly sizeClass: WindowSizeClass;
  readonly isCompact: boolean;
  readonly isMedium: boolean;
  readonly isExpanded: boolean;
  /** True on medium (foldables / portrait tablets) and expanded (landscape tablets). */
  readonly isWide: boolean;
}

export function useWindowSizeClass(): WindowLayout {
  const { width } = useWindowDimensions();
  const sizeClass = windowSizeClass(width);
  return {
    width,
    sizeClass,
    isCompact: sizeClass === "compact",
    isMedium: sizeClass === "medium",
    isExpanded: sizeClass === "expanded",
    isWide: sizeClass !== "compact",
  };
}
