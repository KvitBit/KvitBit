import type { EdgeInsets } from "react-native-safe-area-context";
import { space } from "./tokens";

export const TOOLTIP_MAX_WIDTH = 320;
export const TOOLTIP_EDGE_MARGIN = space.md;
export const TOOLTIP_ANCHOR_GAP = space.sm;
const TOOLTIP_ESTIMATED_HEIGHT = 120;

export interface AnchorRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface TooltipSize {
  readonly width: number;
  readonly height: number;
}

export interface TooltipWindow {
  readonly width: number;
  readonly height: number;
}

export interface TooltipPlacement {
  readonly left: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly maxWidth: number;
  readonly maxHeight: number;
  readonly side: "below" | "above" | "center";
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(Math.max(value, min), Math.max(min, max));

export const normalizeAnchorRect = (rect: AnchorRect): AnchorRect | null => {
  const { x, y, width, height } = rect;
  const finite =
    Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(width) && Number.isFinite(height);
  if (!finite || (width <= 0 && height <= 0)) return null;
  return { x, y, width, height };
};

const measuredDimension = (value: number | undefined): number | null =>
  value !== undefined && Number.isFinite(value) && value > 0 ? value : null;

const horizontalPlacement = ({
  anchor,
  windowWidth,
  insets,
  measuredWidth,
}: {
  readonly anchor: AnchorRect | null;
  readonly windowWidth: number;
  readonly insets: EdgeInsets;
  readonly measuredWidth: number | null;
}) => {
  const minLeft = insets.left + TOOLTIP_EDGE_MARGIN;
  const maxRight = Math.max(minLeft, windowWidth - insets.right - TOOLTIP_EDGE_MARGIN);
  const availableWidth = Math.max(0, maxRight - minLeft);
  const maxWidth = Math.min(TOOLTIP_MAX_WIDTH, availableWidth);
  const bubbleWidth = measuredWidth !== null ? Math.min(measuredWidth, maxWidth) : maxWidth;
  const idealLeft =
    anchor === null
      ? minLeft + (availableWidth - bubbleWidth) / 2
      : anchor.x + anchor.width / 2 - bubbleWidth / 2;
  const left = clamp(idealLeft, minLeft, maxRight - bubbleWidth);
  return { left, maxWidth };
};

const verticalPlacement = ({
  anchor,
  windowHeight,
  insets,
  measuredHeight,
}: {
  readonly anchor: AnchorRect | null;
  readonly windowHeight: number;
  readonly insets: EdgeInsets;
  readonly measuredHeight: number | null;
}): Pick<TooltipPlacement, "top" | "bottom" | "maxHeight" | "side"> => {
  const minTop = insets.top + TOOLTIP_EDGE_MARGIN;
  const minBottom = insets.bottom + TOOLTIP_EDGE_MARGIN;
  const maxBottom = Math.max(minTop, windowHeight - minBottom);
  const availableHeight = Math.max(0, maxBottom - minTop);

  if (anchor === null) {
    const bubbleHeight =
      measuredHeight !== null
        ? Math.min(measuredHeight, availableHeight)
        : Math.min(TOOLTIP_ESTIMATED_HEIGHT, availableHeight);
    const top = clamp(
      minTop + (availableHeight - bubbleHeight) / 2,
      minTop,
      maxBottom - bubbleHeight,
    );
    return { top, maxHeight: Math.max(0, maxBottom - top), side: "center" };
  }

  const belowTop = anchor.y + anchor.height + TOOLTIP_ANCHOR_GAP;
  const aboveBottomEdge = anchor.y - TOOLTIP_ANCHOR_GAP;
  const spaceBelow = Math.max(0, maxBottom - Math.max(minTop, belowTop));
  const spaceAbove = Math.max(0, Math.min(maxBottom, aboveBottomEdge) - minTop);
  const neededHeight = measuredHeight ?? TOOLTIP_ESTIMATED_HEIGHT;

  if (neededHeight > spaceBelow && spaceAbove > spaceBelow) {
    const clampedBubble = measuredHeight !== null ? Math.min(measuredHeight, availableHeight) : 0;
    const maxBottomOffset = windowHeight - minTop - clampedBubble;
    const bottom = clamp(windowHeight - aboveBottomEdge, minBottom, maxBottomOffset);
    return {
      bottom,
      maxHeight: Math.max(0, windowHeight - bottom - minTop),
      side: "above",
    };
  }

  const clampedBubble = measuredHeight !== null ? Math.min(measuredHeight, availableHeight) : 0;
  const top =
    measuredHeight === null && spaceBelow === 0
      ? minTop
      : clamp(belowTop, minTop, maxBottom - clampedBubble);
  return {
    top,
    maxHeight: Math.max(0, maxBottom - top),
    side: "below",
  };
};

/** Computes viewport-clamped floating tooltip geometry anchored to a trigger rect in window space. */
export const computeTooltipPlacement = ({
  anchor,
  window,
  insets,
  size,
}: {
  readonly anchor: AnchorRect | null;
  readonly window: TooltipWindow;
  readonly insets: EdgeInsets;
  readonly size: TooltipSize | null;
}): TooltipPlacement => {
  const horizontal = horizontalPlacement({
    anchor,
    windowWidth: window.width,
    insets,
    measuredWidth: measuredDimension(size?.width),
  });
  const vertical = verticalPlacement({
    anchor,
    windowHeight: window.height,
    insets,
    measuredHeight: measuredDimension(size?.height),
  });
  return { ...horizontal, ...vertical };
};
