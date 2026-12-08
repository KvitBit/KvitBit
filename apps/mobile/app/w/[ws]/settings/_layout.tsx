import { Tabs } from "expo-router";

const hideTabBar = () => null;

// Settings sections are flat siblings reached from More or the sidebar, never stacked on each other.
export default function Layout() {
  return <Tabs backBehavior="none" tabBar={hideTabBar} screenOptions={{ headerShown: false }} />;
}
