import { Router } from "@effect/ui";
import { BrowserRouter, HtmlHydrate } from "@effect/ui/html";
import { Format } from "@kvitbit/ui-port";
import type { LocalStore } from "@kvitbit/ui-port/local";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { StartupConfig } from "./app/api";
import { RunApi } from "./app/commands";
import { preloadRoutePage } from "./app/pages";
import type { Prefs } from "./app/prefs";
import { BrowserRoutes, routeFromPath } from "./app/routing";
import { RunShell } from "./app/shell-commands";
import { createThemeCssCache, type ThemeCssCache } from "./app/theme";
import { pragueDateAt } from "./app/utc-date";
import { ViewerPreferences } from "./app/viewer-preferences";
import { LocalDemo, LocalLive, makeShellTransport, ShellTransportLive } from "./local";
import { browserAnalytics, init, makeApp, Navigate } from "./main";
import { mountFresh, readBootstrap } from "./runtime/boot";
import { listenForRowActivation } from "./runtime/row-activation";
import { registerUiSdk } from "./ui/sdk";
import { cn } from "./ui/styles";
import { makeToolLockRegistry } from "./webmcp/register";

const state = readBootstrap(document);

/**
 * Prepares what hydration would otherwise build inside its own task: the server's theme
 * stylesheet, tailwind-merge's class map and the locale's currency formatter.
 */
const prepareHydration = Effect.fn("prepareHydration")(function* (
  prefs: Prefs,
  themeCache: ThemeCssCache,
) {
  const css = document.querySelector("#kb-theme-vars")?.textContent;
  if (css !== undefined && css !== null && css !== "") themeCache.adopt(prefs, css);
  cn("p-0", "p-1");
  yield* Effect.yieldNow;
  Format.moneyDisplay(prefs.locale, { amount: "0", currency: "CZK" });
});

const makeBrowserApp = Effect.fn(function* (router: Router.Router, themeCache: ThemeCssCache) {
  const services = yield* Effect.context<LocalStore>();
  const fork = Effect.runForkWith(services);
  return makeApp({
    browser: {
      run: Effect.runPromiseWith(services),
      locks: makeToolLockRegistry(),
      navigation: {
        sequence: () => router.location().seq,
        open: (path, expectedSequence) => {
          // Let the tool return its result before a route change ends its registration.
          Effect.sleep(1).pipe(
            Effect.andThen(
              router
                .navigate(path)
                .pipe(Effect.when(Effect.sync(() => router.location().seq === expectedSequence))),
            ),
            fork,
          );
        },
      },
    },
    themeCache,
  });
});

type BrowserApp = Effect.Success<ReturnType<typeof makeBrowserApp>>;
type Bootstrap = Option.Option.Value<typeof state>;

/** Adopts the server-rendered DOM, then defines the UI SDK elements it contains. */
const hydrate = (
  App: BrowserApp,
  { flags, state: saved }: Bootstrap,
  container: HTMLDivElement,
  pageLoaded: Fiber.Fiber<void>,
  themeCache: ThemeCssCache,
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      yield* Effect.yieldNow;
      yield* prepareHydration(flags.prefs, themeCache);
      yield* Fiber.join(pageLoaded);
      yield* Effect.yieldNow;
      const root = yield* HtmlHydrate.hydrateEffect(App, flags, container, saved);
      yield* root.adopted;
      yield* Effect.yieldNow;
      yield* registerUiSdk;
    }),
  );

/** Renders a new tree when the page carries no server state. */
const mount = Effect.fn("mount")(function* (
  App: BrowserApp,
  router: Router.Router,
  container: HTMLDivElement,
  pageLoaded: Fiber.Fiber<void>,
) {
  yield* registerUiSdk;
  yield* Fiber.join(pageLoaded);
  const viewerPrefs = yield* ViewerPreferences;
  const prefs = yield* viewerPrefs.loadPrefs;
  const lastWorkspace = yield* viewerPrefs.loadLastWorkspace;
  const now = yield* Clock.currentTimeMillis;
  document.documentElement.lang = prefs.locale;
  return mountFresh(
    App,
    {
      path: router.location().url,
      today: pragueDateAt(now),
      prefs,
      session: { _tag: "Unknown" },
      lastWorkspace,
    },
    container,
  );
});

const host = (pageLoaded: Fiber.Fiber<void>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const router = yield* Router.Router;
      const themeCache = createThemeCssCache();
      const App = yield* makeBrowserApp(router, themeCache);
      const container = document.querySelector<HTMLDivElement>("#root");
      if (container === null) return yield* Effect.die("Missing #root for the application");
      yield* listenForRowActivation(container);
      return Option.isSome(state)
        ? hydrate(App, state.value, container, pageLoaded, themeCache)
        : yield* mount(App, router, container, pageLoaded);
    }),
  );

// Demo builds answer API calls through an Effect HttpClient layer instead of FetchHttpClient. The
// check folds to a constant at build time, so production bundles drop the demo fixtures chunk.
const shellTransport =
  import.meta.env.VITE_KVITBIT_DEMO === "1"
    ? Effect.promise(() => import("./demo/layer")).pipe(
        Effect.map(({ DemoHttpClientLive }) => makeShellTransport(DemoHttpClientLive)),
        Layer.unwrap,
      )
    : ShellTransportLive;

const routerLayer = BrowserRouter.layer({ routes: BrowserRoutes });
// Reflecting every API endpoint into the typed client is the heaviest boot step, so it starts a
// task of its own instead of extending the one that evaluated the modules.
// Demo mode keeps its cache and outbox in memory over the demo HttpClient layer.
const local = (import.meta.env.VITE_KVITBIT_DEMO === "1" ? LocalDemo : LocalLive).pipe(
  Layer.provide(shellTransport),
);
const webServices = Effect.yieldNow.pipe(
  Effect.as(
    Layer.mergeAll(StartupConfig.layer, ViewerPreferences.layer).pipe(Layer.provideMerge(local)),
  ),
  Layer.unwrap,
);
const layers = Layer.mergeAll(
  RunApi.fromClient,
  RunShell.fromServices,
  Navigate.layer,
  browserAnalytics({ origin: location.origin, runSync: Effect.runSync }),
).pipe(Layer.provideMerge(webServices), Layer.provideMerge(routerLayer));

/**
 * Boots the browser app: hydrates the server-rendered page when `#kb-state` decodes, otherwise
 * mounts a fresh tree, and runs until the page closes.
 */
export const start = Effect.gen(function* () {
  // The page module must be loaded before hydration, or the client swaps the server's nodes
  // for the route skeleton until it arrives. The fetch starts now, while the layers build. The
  // server may render another route than the URL's (access checks), so hydration follows its flags.
  const route = Option.match(state, {
    onNone: () => routeFromPath(location.pathname + location.search),
    onSome: ({ flags }) => init(flags).model.route,
  });
  const pageLoaded = yield* Effect.forkDetach(Effect.promise(() => preloadRoutePage(route)));
  yield* Effect.yieldNow;
  return yield* host(pageLoaded).pipe(Layer.provide(layers), Layer.launch);
});
