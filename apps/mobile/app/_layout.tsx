import "../global.css";
import * as Effect from "effect/Effect";
import {
  DarkTheme,
  DefaultTheme,
  ThemeProvider as NavigationThemeProvider,
  SplashScreen,
  Stack,
  usePathname,
} from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo } from "react";
import { Platform } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { NotificationsProvider } from "../src/features/notifications/notifications-provider";
import { SystemNoticeFrame } from "../src/features/notifications/system-notice-bar";
import { forkFeatureEffect } from "../src/features/ui-effect";
import { I18nProvider } from "../src/i18n/i18n-provider";
import {
  registerBackgroundCaptureDrain,
  unregisterBackgroundCaptureDrain,
} from "../src/platform/capture/background-drain";
import { trackWebPageview } from "../src/runtime/analytics-platform";
import { ApiProvider } from "../src/runtime/api-runtime";
import { forkMobileEffect, fromMobilePromise } from "../src/runtime/request-intent";
import { SessionProvider, useSession } from "../src/session/session-provider";
import { ThemeProvider, useAppTheme } from "../src/theme/theme-provider";
import { navigationTheme } from "../src/theme/theme-state";
import { OverlayProvider } from "../src/ui/overlay";
import { ScreenSkeleton } from "../src/ui/skeleton";
import {
  LaunchUpdateScreen,
  RequiredUpdateScreen,
  UpdateBannerView,
  useAppUpdate,
  useLaunchUpdate,
  useRequiredUpdate,
} from "../src/updates";

// Keep the native splash up while the cold-start OTA check runs and session restores.
fromMobilePromise(() => SplashScreen.preventAutoHideAsync()).pipe(Effect.ignore, forkMobileEffect);

function Navigator() {
  const requirement = useRequiredUpdate();
  const nativeRequired = requirement?.reason === "native";
  const jsRequired = requirement?.reason === "js";
  const required = nativeRequired || jsRequired;
  const launchUpdate = useLaunchUpdate({ blocked: nativeRequired });
  const appUpdate = useAppUpdate({
    initialReadyUpdate: launchUpdate.lateReadyUpdate,
    requirement,
    launchSettled: launchUpdate.settled,
  });
  const session = useSession();
  useCaptureDrain(session.state.status);
  const restoring = session.state.status === "restoring";
  const splashReady =
    required || launchUpdate.phase === "updating" || (launchUpdate.phase === "done" && !restoring);

  useEffect(() => {
    if (splashReady) SplashScreen.hide();
  }, [splashReady]);

  if (nativeRequired || (jsRequired && appUpdate.activity.kind === "error")) {
    return (
      <RequiredUpdateScreen
        activity={appUpdate.activity}
        onAccept={appUpdate.accept}
        onFallback={appUpdate.fallback}
      />
    );
  }
  if (jsRequired || launchUpdate.phase === "updating") {
    return <LaunchUpdateScreen />;
  }
  if (launchUpdate.phase === "checking") {
    return null;
  }
  if (restoring) {
    return <ScreenSkeleton />;
  }
  const token = session.state.status === "signed-in" ? session.state.token : null;
  return <AppRoutes token={token} appUpdate={appUpdate} />;
}

function AppRoutes({
  token,
  appUpdate,
}: {
  readonly token: string | null;
  readonly appUpdate: ReturnType<typeof useAppUpdate>;
}) {
  const { native } = useAppTheme();
  const navTheme = useMemo(
    () => navigationTheme({ native, base: native.dark ? DarkTheme : DefaultTheme }),
    [native],
  );
  return (
    <NavigationThemeProvider value={navTheme}>
      <ApiProvider token={token}>
        <NotificationsProvider>
          <OverlayProvider>
            <StatusBar style={native.dark ? "light" : "dark"} />
            <SystemNoticeFrame>
              <Stack
                screenOptions={{
                  headerShown: false,
                  contentStyle: { backgroundColor: native.colors.surface },
                }}
              />
            </SystemNoticeFrame>
            <UpdateBannerView
              prompt={appUpdate.prompt}
              activity={appUpdate.activity}
              onAccept={appUpdate.accept}
              onDismiss={appUpdate.dismiss}
              onFallback={appUpdate.fallback}
            />
          </OverlayProvider>
        </NotificationsProvider>
      </ApiProvider>
    </NavigationThemeProvider>
  );
}

function useCaptureDrain(status: ReturnType<typeof useSession>["state"]["status"]) {
  useEffect(() => {
    if (status === "signed-in") {
      forkFeatureEffect(Effect.promise(() => registerBackgroundCaptureDrain()));
    } else if (status === "signed-out") {
      forkFeatureEffect(Effect.promise(() => unregisterBackgroundCaptureDrain()));
    }
  }, [status]);
}

function WebPageviews() {
  const pathname = usePathname();
  useEffect(() => {
    if (Platform.OS === "web") trackWebPageview(pathname);
  }, [pathname]);
  return null;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <I18nProvider>
        <ThemeProvider>
          <SessionProvider>
            {Platform.OS === "web" && <WebPageviews />}
            <Navigator />
          </SessionProvider>
        </ThemeProvider>
      </I18nProvider>
    </SafeAreaProvider>
  );
}
