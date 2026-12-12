import {
  brandColors,
  MARK_VIEW_BOX,
  markMasters,
  PATTERN_TILE_SIZE,
  PATTERN_VIEW_BOX,
} from "@kvitbit/brand";
import { type ReactNode, useId } from "react";
import { Pressable, View } from "react-native";
import Svg, { Defs, G, Path, Pattern, Rect } from "react-native-svg";
import { useAppTheme } from "../../theme/theme-provider";
import { Card, Screen, Text } from "../../ui";

export function AuthBrandMark({ size = 24 }: { readonly size?: number }) {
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

/** Seamless T4 Micro-Glyph Graph tiling backdrop matching web's `.kb-pattern`. */
function BrandPatternBackground({ testID }: { readonly testID: string }) {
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

export function AuthFooterLink({
  prompt,
  actionLabel,
  onPress,
  testID,
}: {
  readonly prompt: string;
  readonly actionLabel: string;
  readonly onPress: () => void;
  readonly testID: string;
}) {
  return (
    <View className="flex-row flex-wrap items-center gap-1.5">
      <Text variant="bodySmall" color="onSurfaceVariant">
        {prompt}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={onPress}
        testID={testID}
        className="min-h-12 min-w-12 items-center justify-center py-1 active:opacity-70"
      >
        <Text variant="labelLarge" color="primary">
          {actionLabel}
        </Text>
      </Pressable>
    </View>
  );
}

export function AuthShell({
  brandName,
  title,
  compactTitle,
  subtitle,
  footer,
  isWide,
  shellTestID,
  brandRailTestID,
  mobileBrandTestID,
  formCenterTestID,
  children,
}: {
  readonly brandName: string;
  readonly title: string;
  readonly compactTitle: string;
  readonly subtitle: string;
  readonly footer: ReactNode;
  readonly isWide: boolean;
  readonly shellTestID: string;
  readonly brandRailTestID: string;
  readonly mobileBrandTestID: string;
  readonly formCenterTestID: string;
  readonly children: ReactNode;
}) {
  if (isWide) {
    return (
      <Screen maxWidth="default" verticalAlign="center">
        <View
          testID={shellTestID}
          className="w-full max-w-3xl flex-row self-center overflow-hidden rounded-panel border border-outline-variant bg-surface-container-lowest"
        >
          <View
            testID={brandRailTestID}
            className="relative w-64 justify-between gap-6 overflow-hidden border-r border-outline-variant bg-surface-container-low p-6"
          >
            <BrandPatternBackground testID="brand-pattern-kb-t4-rail" />
            <View className="gap-4">
              <AuthBrandMark size={28} />
              <View className="gap-1.5">
                <Text variant="headlineSmall" accessibilityRole="header">
                  {title}
                </Text>
                <Text variant="bodySmall" color="onSurfaceVariant">
                  {subtitle}
                </Text>
              </View>
            </View>
            {footer}
          </View>
          <View className="flex-1 p-6">{children}</View>
        </View>
      </Screen>
    );
  }

  return (
    <Screen
      maxWidth="narrow"
      verticalAlign="fill"
      background={<BrandPatternBackground testID="brand-pattern-kb-t4-screen" />}
    >
      <View testID={mobileBrandTestID} className="items-center gap-2 pt-6 pb-2">
        <AuthBrandMark size={40} />
        <Text variant="headlineSmall" accessibilityRole="header">
          {brandName}
        </Text>
      </View>
      <View testID={formCenterTestID} className="grow justify-center py-4">
        <Card className="gap-4">
          <Text variant="titleLarge" accessibilityRole="header">
            {compactTitle}
          </Text>
          {children}
          {footer}
        </Card>
      </View>
    </Screen>
  );
}
