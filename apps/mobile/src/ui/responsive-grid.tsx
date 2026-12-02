import type { ReactNode } from "react";
import { View } from "react-native";
import { useWindowSizeClass } from "./layout";
import { cn } from "./styles";

/**
 * 8-column subgrid row: stacks vertically on compact widths and aligns two panes
 * along the 8-column grid (e.g. 5:3, 4:4, 3:5) on medium and expanded widths.
 */
export function SplitRow(props: {
  readonly left: ReactNode;
  readonly right: ReactNode;
  readonly leftSpan?: number;
  readonly rightSpan?: number;
  readonly className?: string;
}) {
  const { isWide } = useWindowSizeClass();
  const leftSpan = props.leftSpan ?? 4;
  const rightSpan = props.rightSpan ?? 4;

  if (!isWide) {
    return (
      <View className={cn("gap-4", props.className)}>
        {props.left}
        {props.right}
      </View>
    );
  }

  return (
    <View className={cn("flex-row items-stretch gap-3", props.className)}>
      <View style={{ flex: leftSpan }} className="min-w-0">
        {props.left}
      </View>
      <View style={{ flex: rightSpan }} className="min-w-0">
        {props.right}
      </View>
    </View>
  );
}
