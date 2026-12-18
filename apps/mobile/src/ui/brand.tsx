import {
  brandColors,
  MARK_VIEW_BOX,
  markMasters,
  PATTERN_TILE_SIZE,
  PATTERN_VIEW_BOX,
} from "@kvitbit/brand";
import { useId } from "react";
import { View } from "react-native";
import Svg, { Defs, G, Path, Pattern, Rect } from "react-native-svg";
import { useAppTheme } from "../theme/theme-provider";

export interface BrandMarkProps {
  readonly size?: number | undefined;
}

export function BrandMark({ size = 24 }: BrandMarkProps) {
  const { effective } = useAppTheme();
  const [stem, chevron, bit] = markMasters[effective.scheme].paths;
  const fill = effective.scheme === "dark" ? brandColors.inkOnDark : brandColors.inkOnLight;
  return (
    <Svg width={size} height={size} viewBox={MARK_VIEW_BOX}>
      <Path fill={fill} d={stem} />
      <Path fill={fill} d={chevron} />
      <Path fill={fill} d={bit} />
    </Svg>
  );
}

export interface BrandPatternProps {
  readonly testID?: string | undefined;
}

/** Seamless T4 Micro-Glyph Graph tiling backdrop matching web's `.kb-pattern`. */
export function BrandPattern({ testID }: BrandPatternProps) {
  const { effective } = useAppTheme();
  const patternId = useId();
  const ink = effective.scheme === "dark" ? brandColors.inkOnDark : brandColors.inkOnLight;
  return (
    <View
      testID={testID}
      pointerEvents="none"
      className="absolute inset-0 opacity-35"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern
            id={patternId}
            patternUnits="userSpaceOnUse"
            width={PATTERN_TILE_SIZE}
            height={PATTERN_TILE_SIZE}
            viewBox={PATTERN_VIEW_BOX}
          >
            <Path
              d="M0 0 H96 M0 48 H96 M0 96 H96 M0 0 V96 M48 0 V96 M96 0 V96"
              fill="none"
              stroke={ink}
              strokeWidth={0.65}
              opacity={0.084}
            />
            <Path
              d="M0 48 L48 0 M48 96 L96 48"
              fill="none"
              stroke={ink}
              strokeWidth={0.55}
              strokeDasharray={[2, 3]}
              opacity={0.078}
            />
            <G fill={ink} opacity="0.434">
              <Rect x={-2.5} y={-2.5} width={5} height={5} />
              <Rect x={93.5} y={-2.5} width={5} height={5} />
              <Rect x={-2.5} y={93.5} width={5} height={5} />
              <Rect x={93.5} y={93.5} width={5} height={5} />
              <Rect x={50} y={46.2} width={3.6} height={3.6} />
            </G>
            <G fill="none" stroke={ink} opacity={0.322}>
              <Path d="M50 42 L44 48 L50 54" strokeWidth={1.35} strokeLinecap="square" />
              <Path d="M48 -5 V-2 M48 2 V5 M48 91 V94 M48 98 V101" strokeWidth={1.6} />
              <Rect x={-2.5} y={45.5} width={5} height={5} strokeWidth={1.1} />
              <Rect x={93.5} y={45.5} width={5} height={5} strokeWidth={1.1} />
            </G>
          </Pattern>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${patternId})`} />
      </Svg>
    </View>
  );
}
