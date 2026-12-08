import { Slot } from "expo-router";

// Settings sections are flat siblings reached from More or the sidebar, never stacked on each other.
export default function Layout() {
  return <Slot />;
}
