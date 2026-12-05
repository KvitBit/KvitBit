import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { View } from "react-native";
import { Text } from "./text";

interface MetaSegment {
  readonly key: string;
  readonly text: string;
}

const buildMetaSegments = (parts: ReadonlyArray<string>): ReadonlyArray<MetaSegment> => {
  const counts = new Map<string, number>();
  const segments: MetaSegment[] = [];
  for (const raw of parts) {
    const text = Str.trim(raw);
    if (text === "") continue;
    const seen = counts.get(text) ?? 0;
    counts.set(text, seen + 1);
    segments.push({ key: seen === 0 ? text : `${text}#${seen}`, text });
  }
  return segments;
};

/**
 * Renders atomic metadata segments separated by a geometric dot on the same line.
 * Each segment stays single-line (never breaking mid-date). A fixed 12px leading dot
 * shifted into the container's clipped negative start margin (`-ml-3` inside
 * `overflow-hidden`) hides the dot at the start of every wrapped line with zero
 * JS measurement, zero first-frame flicker, and zero wasted trailing width.
 */
export function MetaLine({
  parts,
  numeric = false,
}: {
  readonly parts: ReadonlyArray<string>;
  readonly numeric?: boolean;
}) {
  const segments = buildMetaSegments(parts);
  if (segments.length === 0) return null;

  return (
    <View className="overflow-hidden">
      <View className="-ml-3 flex-row flex-wrap items-center">
        {Arr.map(segments, (segment) => (
          <View key={segment.key} className="max-w-full flex-row items-center">
            <View
              className="w-3 shrink-0 items-center justify-center"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <View className="size-0.75 rounded-full bg-on-surface-variant opacity-60" />
            </View>
            <Text
              variant="meta"
              color="onSurfaceVariant"
              numeric={numeric}
              numberOfLines={1}
              className="shrink"
            >
              {segment.text}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}
