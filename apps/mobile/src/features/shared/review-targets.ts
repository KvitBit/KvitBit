import { type ComponentRef, createContext } from "react";
import type { View } from "react-native";
export type Targets = Map<string, ComponentRef<typeof View>>;
export const TargetsContext = createContext<Targets | null>(null);
