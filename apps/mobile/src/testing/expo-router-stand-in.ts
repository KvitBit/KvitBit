/**
 * The navigation hooks tests replace: Bun can't load expo-router itself (its
 * build imports image assets), so a test of a navigating component mocks it.
 * Bun keeps one module namespace per specifier for the whole run, with the
 * export names of the first mock, so every test file mocks expo-router with
 * this stand-in: it sets the hooks it needs and the rest stay inert. It names
 * every export the app takes from expo-router, whichever file links it first.
 */
import type { Href, Tabs } from "expo-router";
import { type ComponentProps, createElement, type ReactNode } from "react";

interface NavigationRoute {
  readonly key: string;
  readonly name: string;
}

const inertHooks = {
  useFocusEffect: (_effect: () => undefined | (() => void)) => undefined,
  useIsFocused: () => true,
  useLocalSearchParams: (): Record<string, string> => ({}),
  useGlobalSearchParams: (): Record<string, string> => ({}),
  useNavigation: () => ({
    getState: (): { routes: readonly NavigationRoute[] } => ({ routes: [] }),
  }),
  usePathname: () => "/",
  usePreventRemove: (_prevent: boolean, _blocked: (event: { repeat: () => void }) => void): void =>
    undefined,
  useRoute: () => ({ key: "" }),
  useRouter: () => ({ push: (_href: Href) => undefined }),
  useSegments: (): string[] => [],
  useUnstableGlobalHref: () => "/",
};

const unusedExport = () => {
  throw new Error("The expo-router stand-in doesn't provide this export.");
};

/** Exports the stand-in leaves unusable, named so a file that mocks them links. */
const unusedExports = {
  DarkTheme: {
    dark: true,
    colors: {
      primary: "rgb(10, 132, 255)",
      background: "rgb(1, 1, 1)",
      card: "rgb(18, 18, 18)",
      text: "rgb(229, 229, 231)",
      border: "rgb(39, 39, 41)",
      notification: "rgb(255, 69, 58)",
    },
    fonts: {
      regular: { fontFamily: "sans-serif", fontWeight: "400" as const },
      medium: { fontFamily: "sans-serif", fontWeight: "500" as const },
      bold: { fontFamily: "sans-serif", fontWeight: "600" as const },
      heavy: { fontFamily: "sans-serif", fontWeight: "700" as const },
    },
  },
  DefaultTheme: {
    dark: false,
    colors: {
      primary: "rgb(0, 122, 255)",
      background: "rgb(242, 242, 242)",
      card: "rgb(255, 255, 255)",
      text: "rgb(28, 28, 30)",
      border: "rgb(216, 216, 216)",
      notification: "rgb(255, 59, 48)",
    },
    fonts: {
      regular: { fontFamily: "sans-serif", fontWeight: "400" as const },
      medium: { fontFamily: "sans-serif", fontWeight: "500" as const },
      bold: { fontFamily: "sans-serif", fontWeight: "600" as const },
      heavy: { fontFamily: "sans-serif", fontWeight: "700" as const },
    },
  },
  Redirect: unusedExport,
  SplashScreen: {
    hide: () => undefined,
    hideAsync: unusedExport,
    preventAutoHideAsync: () => Promise.resolve(true),
  },
  Stack: unusedExport,
  Tabs: Object.assign(
    ({ children }: { children?: ReactNode }) => createElement("Tabs", {}, children),
    { Screen: (props: ComponentProps<typeof Tabs.Screen>) => createElement("TabScreen", props) },
  ),
  ThemeProvider: unusedExport,
  router: {
    back: unusedExport,
    canGoBack: unusedExport,
    dismissAll: unusedExport,
    navigate: unusedExport,
    push: unusedExport,
    replace: unusedExport,
  },
};

type ExpoRouterHooks = Record<keyof typeof inertHooks, (...args: never[]) => unknown>;

/** An expo-router module whose `hooks` replace the inert defaults. */
export const expoRouterStandIn = (hooks: Partial<ExpoRouterHooks> = {}) => ({
  ...unusedExports,
  ...inertHooks,
  ...hooks,
});
