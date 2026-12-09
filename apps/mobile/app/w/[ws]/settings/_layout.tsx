import { TabRootStack } from "../../../../src/navigation/tab-root-stack";
import { settingsTabRootStackRouterOverride } from "../../../../src/navigation/tab-root-stack-router";

export default function Layout() {
  return <TabRootStack router={settingsTabRootStackRouterOverride} />;
}
