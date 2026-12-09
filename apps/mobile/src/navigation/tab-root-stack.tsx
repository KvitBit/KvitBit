import { Stack } from "expo-router";
import { tabRootStackRouterOverride } from "./tab-root-stack-router";

/**
 * Shared nested stack layout for stack-backed workspace tabs. Uses
 * `tabRootStackRouterOverride` so `router.navigate` to the tab root resets
 * any deeper or stranded stack atomically without dispatching `POP_TO_TOP`.
 */
export function TabRootStack({
  router = tabRootStackRouterOverride,
}: {
  readonly router?: typeof tabRootStackRouterOverride;
} = {}) {
  return <Stack screenOptions={{ headerShown: false }} UNSTABLE_router={router} />;
}
