import { Tabs } from "expo-router";
import { useTheme } from "../../../../src/theme/theme-provider";

const hideTabBar = () => null;

// Settings sections are flat siblings reached from More or the sidebar, never stacked on each other.
// Expo Router Tabs only renders screens explicitly declared with <Tabs.Screen>.
export default function Layout() {
  const theme = useTheme();
  return (
    <Tabs
      backBehavior="none"
      tabBar={hideTabBar}
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: theme.colors.surface },
      }}
    >
      <Tabs.Screen name="index" />
      <Tabs.Screen name="[section]" />
    </Tabs>
  );
}
