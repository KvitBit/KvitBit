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
import * as NativeSplash from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { Animated, Platform, StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { NotificationsProvider } from "../src/features/notifications/notifications-provider";
import { SystemNoticeFrame } from "../src/features/notifications/system-notice-bar";
import { EditorHandoffProvider } from "../src/features/shared/editor-handoff";
import { forkFeatureEffect } from "../src/features/shared/ui-effect";
import { I18nProvider } from "../src/i18n/i18n-provider";
import {
  registerBackgroundCaptureDrain,
  unregisterBackgroundCaptureDrain,
} from "../src/platform/capture/background-drain";
import { defaultKeyValueStorage, KeyValueStorageContext } from "../src/platform/key-value-storage";
import { ViewerPreferencesProvider } from "../src/preferences/viewer-preferences-provider";
import { trackWebPageview } from "../src/runtime/analytics-platform";
import { ApiProvider } from "../src/runtime/api-provider-view";
import { forkMobileEffect, fromMobilePromise } from "../src/runtime/request-intent";
import { viewerPreferencesKeyValue } from "../src/runtime/viewer-preferences-key-value";
import { SessionProvider, useSession } from "../src/session/session-provider";
import { ThemeProvider, useAppTheme } from "../src/theme/theme-provider";
import { navigationTheme } from "../src/theme/theme-state";
import { OverlayProvider } from "../src/ui/overlay";
import { ScreenSkeleton } from "../src/ui/skeleton";
import {
  hidesNativeSplash,
  type LaunchLayers,
  LaunchSplashSurface,
  launchLayers,
  resolveLaunchGate,
  SplashRevealOverlay,
  UpdateBannerView,
  useAppUpdate,
  useLaunchReveal,
  useLaunchUpdate,
  useRequiredUpdate,
} from "../src/updates";

// Keep the native splash up while the cold-start OTA check runs and session restores.
fromMobilePromise(() => SplashScreen.preventAutoHideAsync()).pipe(Effect.ignore, forkMobileEffect);
// The reveal's first frame matches the splash, so drop it at once instead of fading it over the reveal.
Effect.try({
  try: () => NativeSplash.setOptions({ duration: 0, fade: false }),
  catch: () => "SplashOptionsUnavailable" as const,
}).pipe(Effect.ignore, forkMobileEffect);

const hideSplash = () => SplashScreen.hide();

function Navigator() {
  const requirement = useRequiredUpdate();
  const launchUpdate = useLaunchUpdate({ blocked: requirement?.reason === "native" });
  const appUpdate = useAppUpdate({
    initialReadyUpdate: launchUpdate.lateReadyUpdate,
    requirement,
    launchSettled: launchUpdate.settled,
  });
  const session = useSession();
  useCaptureDrain(session.state.status);
  const gate = resolveLaunchGate({
    requirement,
    activityKind: appUpdate.activity.kind,
    launchPhase: launchUpdate.phase,
    restoring: session.state.status === "restoring",
  });
  const launch = useLaunchReveal(gate);
  const layers = launchLayers({ gate, reveal: launch.reveal });
  const appScale = useRef(new Animated.Value(1)).current;
  const splashHidden = hidesNativeSplash(layers);

  useEffect(() => {
    if (splashHidden) hideSplash();
  }, [splashHidden]);

  const base = launchBase(layers, () => (
    <Animated.View style={[styles.fill, { transform: [{ scale: appScale }] }]}>
      <AppRoutes token={signedInToken(session.state)} appUpdate={appUpdate} />
    </Animated.View>
  ));
  // The splash surface keeps the second slot across splash, loader, settling, and required so MarkLoader never remounts.
  return (
    <>
      {base}
      {launchOverlay(layers.overlay, {
        appScale,
        appUpdate,
        settled: launch.settled,
        revealed: launch.revealed,
      })}
    </>
  );
}

const signedInToken = (state: ReturnType<typeof useSession>["state"]): string | null =>
  state.status === "signed-in" ? state.token : null;

function launchBase(layers: LaunchLayers, routes: () => ReactNode): ReactNode {
  if (layers.base === "skeleton") return <ScreenSkeleton />;
  return layers.base === "routes" ? routes() : null;
}

function launchOverlay(
  overlay: LaunchLayers["overlay"],
  handlers: {
    readonly appScale: Animated.Value;
    readonly appUpdate: ReturnType<typeof useAppUpdate>;
    readonly settled: () => void;
    readonly revealed: () => void;
  },
): ReactNode {
  if (
    overlay === "splash" ||
    overlay === "loader" ||
    overlay === "settling" ||
    overlay === "required"
  ) {
    return (
      <LaunchSplashSurface
        mode={overlay}
        activity={handlers.appUpdate.activity}
        onAccept={handlers.appUpdate.accept}
        onFallback={handlers.appUpdate.fallback}
        onSettled={handlers.settled}
      />
    );
  }
  if (overlay === "none") return null;
  return (
    <SplashRevealOverlay
      entry={overlay === "reveal-splash" ? "splash" : "updating"}
      appScale={handlers.appScale}
      onFirstFrame={hideSplash}
      onDone={handlers.revealed}
    />
  );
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
        <EditorHandoffProvider>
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
        </EditorHandoffProvider>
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

const styles = StyleSheet.create({
  fill: { flex: 1 },
});

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <KeyValueStorageContext.Provider value={defaultKeyValueStorage}>
        <ViewerPreferencesProvider keyValue={viewerPreferencesKeyValue}>
          <I18nProvider>
            <ThemeProvider>
              <SessionProvider>
                {Platform.OS === "web" && <WebPageviews />}
                <Navigator />
              </SessionProvider>
            </ThemeProvider>
          </I18nProvider>
        </ViewerPreferencesProvider>
      </KeyValueStorageContext.Provider>
    </SafeAreaProvider>
  );
}
