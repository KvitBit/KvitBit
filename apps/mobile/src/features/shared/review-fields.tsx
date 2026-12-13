import { type ReactNode, useContext, useRef } from "react";
import { View } from "react-native";

import { type Targets, TargetsContext } from "./review-targets";
export function ReviewFields({ children }: { readonly children: ReactNode }) {
  const targets = useRef<Targets>(new Map());
  return <TargetsContext.Provider value={targets.current}>{children}</TargetsContext.Provider>;
}

export function ReviewField({
  name,
  children,
}: {
  readonly name: string;
  readonly children: ReactNode;
}) {
  const targets = useContext(TargetsContext);
  return (
    <View
      collapsable={false}
      tabIndex={-1}
      ref={(view) => {
        if (view === null) targets?.delete(name);
        else targets?.set(name, view);
      }}
    >
      {children}
    </View>
  );
}
