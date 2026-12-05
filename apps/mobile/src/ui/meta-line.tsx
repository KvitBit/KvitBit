import * as Arr from "effect/Array";
import { useCallback, useState } from "react";
import { type LayoutChangeEvent, View } from "react-native";
import { buildMetaSegments, hiddenSeparatorIndices } from "./meta-line-layout";
import { Text } from "./text";

const SEPARATOR = " · ";
const HIDDEN_SEPARATOR_STYLE = { opacity: 0 } as const;

/**
 * Renders atomic metadata segments joined by ` · ` on the same line.
 * Each segment stays on one line (never breaking mid-date), and when a segment
 * wraps to the next line the trailing separator is hidden so the line break
 * happens in place of the dot without a dangling delimiter or layout oscillation.
 */
export function MetaLine({
  parts,
  numeric = false,
}: {
  readonly parts: ReadonlyArray<string>;
  readonly numeric?: boolean;
}) {
  const segments = buildMetaSegments(parts);
  const [ys, setYs] = useState<ReadonlyArray<number | undefined>>([]);

  const recordY = useCallback((index: number, event: LayoutChangeEvent) => {
    const y = Math.round(event.nativeEvent.layout.y);
    setYs((prev) => {
      if (prev[index] === y) return prev;
      const next = [...prev];
      next[index] = y;
      return next;
    });
  }, []);

  if (segments.length === 0) return null;

  const hidden = hiddenSeparatorIndices(ys);
  const lastIndex = segments.length - 1;

  return (
    <View className="flex-row flex-wrap items-center">
      {Arr.map(segments, (segment, index) => (
        <View
          key={segment.key}
          className="max-w-full flex-row items-center"
          onLayout={(event) => recordY(index, event)}
        >
          <Text
            variant="meta"
            color="onSurfaceVariant"
            numeric={numeric}
            numberOfLines={1}
            className="shrink"
          >
            {segment.text}
          </Text>
          {index < lastIndex ? (
            <Text
              variant="meta"
              color="onSurfaceVariant"
              accessibilityElementsHidden
              importantForAccessibility="no"
              {...(hidden.has(index) ? { style: HIDDEN_SEPARATOR_STYLE } : {})}
            >
              {SEPARATOR}
            </Text>
          ) : null}
        </View>
      ))}
    </View>
  );
}
