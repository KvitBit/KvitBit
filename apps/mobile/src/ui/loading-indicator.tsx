import type { M3ColorRole } from "@kvitbit/api-contract";
import { ActivityIndicator } from "react-native";
import { useTheme } from "../theme/theme-provider";

export interface LoadingIndicatorProps {
  readonly size?: "small" | "large" | number | undefined;
  readonly color?: M3ColorRole | undefined;
}

export function LoadingIndicator({ size = "small", color }: LoadingIndicatorProps) {
  const theme = useTheme();
  return (
    <ActivityIndicator size={size} color={color === undefined ? undefined : theme.colors[color]} />
  );
}
