import { Slot } from "expo-router";

// Report views are flat siblings switched by tab, never stacked on each other.
export default function Layout() {
  return <Slot />;
}
