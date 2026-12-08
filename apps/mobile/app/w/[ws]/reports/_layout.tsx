import { Tabs } from "expo-router";

const hideTabBar = () => null;

// Report views are flat siblings switched by tab, never stacked on each other.
export default function Layout() {
  return <Tabs backBehavior="none" tabBar={hideTabBar} screenOptions={{ headerShown: false }} />;
}
