import { TabRootStack } from "../../../../src/navigation/tab-root-stack";
import { accountTabRootStackRouterOverride } from "../../../../src/navigation/tab-root-stack-router";

export default function Layout() {
  return <TabRootStack router={accountTabRootStackRouterOverride} />;
}
