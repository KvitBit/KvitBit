import type { M3ColorRole } from "@kvitbit/api-contract";
import type { ComponentType } from "react";
import Svg, { Path } from "react-native-svg";
import { useTheme } from "../theme/theme-provider";

export type IconComponent = ComponentType<{
  readonly size?: number;
  readonly color?: string;
  readonly strokeWidth?: number;
}>;

export function Icon(props: {
  readonly icon: IconComponent;
  readonly size?: number;
  readonly color?: M3ColorRole;
}) {
  const theme = useTheme();
  const Glyph = props.icon;
  return <Glyph size={props.size ?? 24} color={theme.colors[props.color ?? "onSurfaceVariant"]} />;
}

export interface VectorPathProps {
  readonly viewBox: string;
  readonly path: string;
  readonly size?: number;
  readonly color?: M3ColorRole;
}

export function VectorPath({ viewBox, path, size = 18, color = "onSurface" }: VectorPathProps) {
  const theme = useTheme();
  return (
    <Svg width={size} height={size} viewBox={viewBox}>
      <Path fill={theme.colors[color]} d={path} />
    </Svg>
  );
}
