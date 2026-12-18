import type { M3ColorRole } from "@kvitbit/api-contract";
import { useId } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useTheme } from "../theme/theme-provider";

export interface FadeScrimProps {
  readonly height: number;
  readonly color?: M3ColorRole | undefined;
}

/** Vertical linear-gradient backdrop that fades scrolled content into a surface role. */
export function FadeScrim({ height, color = "surface" }: FadeScrimProps) {
  const theme = useTheme();
  const id = useId();
  const fill = theme.colors[color];
  return (
    <View pointerEvents="none" style={[styles.fade, { height }]}>
      <Svg width="100%" height="100%" preserveAspectRatio="none">
        <Defs>
          <LinearGradient id={id} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={fill} stopOpacity={0} />
            <Stop offset="0.55" stopColor={fill} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  fade: { position: "absolute", left: 0, right: 0, bottom: 0 },
});
