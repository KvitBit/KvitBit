import type { ComponentProps } from "react";
import { SafeAreaView as RNSafeAreaView } from "react-native-safe-area-context";
import { withUniwind } from "uniwind";
import { cn } from "./styles";

const UniwindSafeAreaView = withUniwind(RNSafeAreaView);

export type SafeAreaSurface = "default" | "navPane";

export interface SafeAreaViewProps extends ComponentProps<typeof UniwindSafeAreaView> {
  readonly surface?: SafeAreaSurface | undefined;
}

const SURFACE_CLASS: Readonly<Record<SafeAreaSurface, string>> = {
  default: "",
  navPane: "border-r border-outline-variant bg-surface-container-low",
};

export function SafeAreaView({ surface = "default", className, ...rest }: SafeAreaViewProps) {
  return <UniwindSafeAreaView {...rest} className={cn(SURFACE_CLASS[surface], className)} />;
}
