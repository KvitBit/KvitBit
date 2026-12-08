import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as BunServices from "@effect/platform-bun/BunServices";
import { brandColors, MARK_VIEW_BOX, markDefaultFill, markMasters } from "@kvitbit/brand";
import * as EffectArray from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as EffectString from "effect/String";
import appJson from "../app.json" with { type: "json" };
import { decorateExport, exportVersion, pwaEntryFiles } from "./build-pwa";
import { assetUrls, injectPwaHead, staticAssetUrls, urlsOutsideBase } from "./pwa/html";
import { appleTouchIcon, pwaIcons, pwaManifest, pwaThemeColors } from "./pwa/manifest";
import { CACHE_PREFIX, STATE_CACHE, serviceWorkerSource } from "./pwa/service-worker";
import { BOOT_SPLASH_ID, bootSplashMarkup, bootSplashStyle, injectBootSplash } from "./pwa/splash";

const { fs, path } = Effect.runSync(
  Effect.all({ fs: FileSystem.FileSystem, path: Path.Path }, { concurrency: 1 }).pipe(
    Effect.provide(BunServices.layer),
  ),
);
const { join, resolve } = path;

const brandWebAssets = resolve(import.meta.dir, "../../../assets/brand/web");

/** Width and height from a PNG's IHDR chunk. */
const pngSize = async (pngPath: string) => {
  const view = new DataView(await Bun.file(pngPath).arrayBuffer());
  return `${view.getUint32(16)}x${view.getUint32(20)}`;
};

const INLINE_SCRIPT = /<script>\n([\s\S]*?)<\/script>/;
const SHORT_HASH = /^[0-9a-f]{12}$/;

/** The shape `expo export --platform web` writes with `experiments.baseUrl: "/app"`. */
const expoShell = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no" />
    <title>Kvitbit</title>
  <meta name="theme-color" content="#000000">
<link rel="icon" href="/app/favicon.ico"/></head>
  <body>
    <div id="root"></div>
  <script src="/app/_expo/static/js/web/__common-ef16.js" defer></script><script src="/app/_expo/static/js/web/index-fc40.js" defer></script>
</body>
</html>`;

describe("manifest", () => {
  test("keeps the installed app's identity and scope on /app/", () => {
    const manifest = pwaManifest();
    expect(manifest).toMatchObject({
      id: "/app/",
      name: "Kvitbit",
      short_name: "Kvitbit",
      start_url: "/app/",
      scope: "/app/",
      display: "standalone",
    });
  });

  test("uses the app.json web colours from the brand tokens", () => {
    expect<string>(pwaManifest().theme_color).toBe(appJson.expo.web.themeColor);
    expect<string>(pwaManifest().background_color).toBe(appJson.expo.web.backgroundColor);
  });

  test("declares 192 and 512 px icons plus a maskable 512 that match the brand PNGs", async () => {
    const { icons } = pwaManifest();
    expect(EffectArray.map(icons, (icon) => [icon.sizes, icon.purpose])).toEqual([
      ["192x192", "any"],
      ["512x512", "any"],
      ["512x512", "maskable"],
    ]);
    const pngSizes = await Promise.all(
      EffectArray.map(pwaIcons, (icon) => pngSize(join(brandWebAssets, icon.file))),
    );
    expect(EffectArray.map(icons, (icon) => icon.src)).toEqual(
      EffectArray.map(pwaIcons, (icon) => `/app/icons/${icon.file}`),
    );
    expect(EffectArray.map(icons, (icon) => icon.sizes)).toEqual(pngSizes);
  });
});

describe("index.html injection", () => {
  const injected = injectPwaHead(expoShell, pwaThemeColors);

  test("links the manifest and the apple-touch-icon under /app/", () => {
    expect(injected).toContain('<link rel="manifest" href="/app/manifest.webmanifest">');
    expect(injected).toContain(`<link rel="apple-touch-icon" href="/app/icons/${appleTouchIcon}">`);
  });

  test("enables viewport-fit=cover on Expo's viewport meta and adds one when absent", () => {
    expect(injected).toContain(
      '<meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover" />',
    );
    expect(EffectString.match(/name="viewport"/g)(injected).pipe(Option.getOrNull)).toHaveLength(1);

    const withoutViewport = injectPwaHead(
      "<!doctype html><html><head><title>Kvitbit</title></head><body></body></html>",
      pwaThemeColors,
    );
    expect(withoutViewport).toContain("viewport-fit=cover");

    const alreadyCovered = injectPwaHead(
      '<!doctype html><html><head><meta name="viewport" content="width=device-width, viewport-fit=cover"></head><body></body></html>',
      pwaThemeColors,
    );
    expect(
      EffectString.match(/viewport-fit=cover/g)(alreadyCovered).pipe(Option.getOrNull),
    ).toHaveLength(1);
  });

  test("replaces Expo's theme-color with adaptive light/dark theme-color, color-scheme, and boot surface CSS", () => {
    expect(EffectString.match(/name="theme-color"/g)(injected).pipe(Option.getOrNull)).toHaveLength(
      2,
    );
    expect(injected).toContain('<meta name="color-scheme" content="light dark">');
    expect(injected).toContain(
      `<meta name="theme-color" content="${pwaThemeColors.light}" media="(prefers-color-scheme: light)">`,
    );
    expect(injected).toContain(
      `<meta name="theme-color" content="${pwaThemeColors.dark}" media="(prefers-color-scheme: dark)">`,
    );
    expect(injected).toContain(
      `<style id="pwa-theme-boot">html,body{color-scheme:light dark;background-color:${pwaThemeColors.light}}@media (prefers-color-scheme:dark){html,body{background-color:${pwaThemeColors.dark}}}${bootSplashStyle}</style>`,
    );
  });

  test("registers the worker with scope /app/ inside the head", () => {
    const head = EffectString.slice(
      0,
      Option.getOrThrow(EffectString.indexOf("</head>")(injected)),
    )(injected);
    expect(head).toContain('location.pathname === "/app" || location.pathname.startsWith("/app/")');
    expect(head).toContain(
      'workers.register("/app/sw.js", { scope: "/app/", updateViaCache: "none" })',
    );
  });

  test("keeps the body and its bundles untouched", () => {
    expect(
      EffectString.slice(Option.getOrThrow(EffectString.indexOf("</head>")(injected)))(injected),
    ).toBe(
      EffectString.slice(Option.getOrThrow(EffectString.indexOf("</head>")(expoShell)))(expoShell),
    );
  });

  test("refuses a shell without </head> or one injected twice", () => {
    expect(() => injectPwaHead("<html><body></body></html>", pwaThemeColors)).toThrow("</head>");
    expect(() => injectPwaHead(injected, pwaThemeColors)).toThrow("already");
  });
});

describe("asset URL verification", () => {
  test("lists every src and href in order", () => {
    expect(assetUrls(expoShell)).toEqual([
      "/app/favicon.ico",
      "/app/_expo/static/js/web/__common-ef16.js",
      "/app/_expo/static/js/web/index-fc40.js",
    ]);
  });

  test("accepts a shell whose URLs all sit under /app/", () => {
    expect(urlsOutsideBase(injectPwaHead(expoShell, pwaThemeColors))).toEqual([]);
  });

  test("flags root-relative, relative, sibling-prefix and cross-origin URLs", () => {
    const html = `<head><script src="/_expo/static/js/a.js"></script><link href='favicon.ico'><img src="/application/x.png"><script src="https://cdn.example/x.js"></script><img src="data:image/png;base64,AA"></head>`;
    expect(urlsOutsideBase(html)).toEqual([
      "/_expo/static/js/a.js",
      "favicon.ico",
      "/application/x.png",
      "https://cdn.example/x.js",
    ]);
  });

  test("precaches only the hashed static bundles", () => {
    expect(staticAssetUrls(expoShell)).toEqual([
      "/app/_expo/static/js/web/__common-ef16.js",
      "/app/_expo/static/js/web/index-fc40.js",
    ]);
  });
});

describe("boot splash", () => {
  const shell = injectBootSplash(injectPwaHead(expoShell, pwaThemeColors));

  test("paints both canonical mark masters inside #root before any bundle runs", () => {
    expect(shell).toContain(`<div id="root">${bootSplashMarkup}</div>`);
    for (const master of ["light", "dark"] as const) {
      const group = `<g class="kb-${master}" fill="${markDefaultFill[master]}">${EffectArray.join(
        EffectArray.map(markMasters[master].paths, (d) => `<path d="${d}"/>`),
        "",
      )}</g>`;
      expect(bootSplashMarkup).toContain(group);
    }
    expect(markDefaultFill).toEqual({
      light: brandColors.inkOnLight,
      dark: brandColors.inkOnDark,
    });
    expect(bootSplashMarkup).toContain(`viewBox="${MARK_VIEW_BOX}"`);
    expect(bootSplashMarkup).toContain('role="img" aria-label="Kvitbit"');
  });

  test("centres the mark and shows the dark master only in dark mode", () => {
    expect(bootSplashStyle).toContain(
      `#${BOOT_SPLASH_ID}{position:fixed;inset:0;display:grid;place-items:center;pointer-events:none}`,
    );
    expect(bootSplashStyle).toContain(`#${BOOT_SPLASH_ID} .kb-dark{display:none}`);
    expect(bootSplashStyle).toContain(
      `@media (prefers-color-scheme:dark){#${BOOT_SPLASH_ID} .kb-light{display:none}#${BOOT_SPLASH_ID} .kb-dark{display:inline}}`,
    );
  });

  test("requests nothing and leaves the bundles alone", () => {
    expect(urlsOutsideBase(shell)).toEqual([]);
    expect(assetUrls(bootSplashMarkup)).toEqual([]);
    expect(staticAssetUrls(shell)).toEqual(staticAssetUrls(expoShell));
  });

  test("refuses a shell without #root or one that already has the splash", () => {
    expect(() => injectBootSplash("<html><body></body></html>")).toThrow('id="root"');
    expect(() => injectBootSplash(shell)).toThrow("already");
  });
});

describe("worker registration script", () => {
  const script = Option.getOrThrow(
    Option.flatMapNullishOr(
      EffectString.match(INLINE_SCRIPT)(injectPwaHead(expoShell, pwaThemeColors)),
      (match) => match[1],
    ),
  );

  /** Runs the inline registration script against a stand-in page. */
  /** sessionStorage shared by the documents of one tab; `blocked` throws like a locked-down browser. */
  const tabSession = (blocked = false) => {
    const items = new Map<string, string>();
    const guard = () => {
      if (blocked) throw new DOMException("blocked", "SecurityError");
    };
    return {
      getItem: (key: string) => {
        guard();
        return items.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        guard();
        items.set(key, value);
      },
    };
  };

  const bootPage = (
    page: { controlled: boolean; splash: boolean; readyState: string },
    session = tabSession(),
  ) => {
    const listeners = new Map<string, () => void>();
    const registrations: unknown[] = [];
    const counts = { reloads: 0, updates: 0 };
    const state = { ...page, visibilityState: "visible" };
    const registration = {
      update: () => {
        counts.updates += 1;
        return Promise.resolve();
      },
    };
    const navigator = {
      serviceWorker: {
        controller: page.controlled ? {} : null,
        addEventListener: (type: string, listener: () => void) =>
          listeners.set(`sw:${type}`, listener),
        register: (url: string, options: { scope?: string; updateViaCache?: string }) => {
          registrations.push({ url, options });
          return Promise.resolve(registration);
        },
      },
    };
    const document = {
      get readyState() {
        return state.readyState;
      },
      get visibilityState() {
        return state.visibilityState;
      },
      getElementById: (id: string) => (id === BOOT_SPLASH_ID && state.splash ? {} : null),
      addEventListener: (type: string, listener: () => void) =>
        listeners.set(`document:${type}`, listener),
    };
    const location = {
      pathname: "/app/w/acme",
      reload: () => {
        counts.reloads += 1;
      },
    };
    new Function("navigator", "location", "document", "sessionStorage", "addEventListener", script)(
      navigator,
      location,
      document,
      session,
      (type: string, listener: () => void) => listeners.set(`window:${type}`, listener),
    );
    const fire = (key: string) => listeners.get(key)?.();
    return { counts, fire, registrations, state };
  };

  test("registers sw.js with updateViaCache none and checks for updates on resume", async () => {
    const page = bootPage({ controlled: true, splash: true, readyState: "complete" });
    expect(page.registrations).toEqual([]);
    page.fire("window:load");
    await Promise.resolve();
    expect(page.registrations).toEqual([
      { url: "/app/sw.js", options: { scope: "/app/", updateViaCache: "none" } },
    ]);
    page.fire("document:visibilitychange");
    page.state.visibilityState = "hidden";
    page.fire("document:visibilitychange");
    expect(page.counts.updates).toBe(1);
  });

  test("reloads once when a newer worker takes over before the app mounts", () => {
    const page = bootPage({ controlled: true, splash: true, readyState: "interactive" });
    page.fire("sw:controllerchange");
    page.fire("sw:controllerchange");
    expect(page.counts.reloads).toBe(1);

    const parsing = bootPage({ controlled: true, splash: false, readyState: "loading" });
    parsing.fire("sw:controllerchange");
    expect(parsing.counts.reloads).toBe(1);
  });

  test("keeps a mounted app and a first install running", () => {
    const mounted = bootPage({ controlled: true, splash: false, readyState: "complete" });
    mounted.fire("sw:controllerchange");
    expect(mounted.counts.reloads).toBe(0);

    const firstVisit = bootPage({ controlled: false, splash: true, readyState: "interactive" });
    firstVisit.fire("sw:controllerchange");
    expect(firstVisit.counts.reloads).toBe(0);
  });

  test("caps takeover reloads across the documents of a tab", () => {
    const booting = { controlled: true, splash: true, readyState: "interactive" };
    const session = tabSession();
    const first = bootPage(booting, session);
    first.fire("sw:controllerchange");
    expect(first.counts.reloads).toBe(1);
    const reloaded = bootPage(booting, session);
    reloaded.fire("sw:controllerchange");
    expect(reloaded.counts.reloads).toBe(0);

    const locked = bootPage(booting, tabSession(true));
    locked.fire("sw:controllerchange");
    expect(locked.counts.reloads).toBe(0);
  });
});

describe("service worker", () => {
  const ORIGIN = "https://kvitbit.com";
  const SHELL = "/app/index.html";
  const bundleOf = (version: string) => `/app/_expo/static/js/web/index-${version}.js`;
  const workerSource = (version: string) =>
    serviceWorkerSource({
      version,
      precache: [bundleOf(version)],
      integrity: {
        [bundleOf(version)]: `sha256-bundle-${version}`,
        [SHELL]: `sha256-shell-${version}`,
      },
    });
  const source = workerSource("abc123");

  test("versions its cache", () => {
    expect(source).toContain(`const CACHE = "${CACHE_PREFIX}abc123";`);
  });

  test("is valid JavaScript", () => {
    expect(() => new Function(source)).not.toThrow();
  });

  const served = (
    request: Request,
    body: string,
    init: { status?: number; headers?: Record<string, string>; url?: string } = {},
  ) => {
    const response = new Response(body, {
      status: init.status ?? 200,
      headers: init.headers ?? { "content-type": "text/html" },
    });
    Object.defineProperty(response, "url", { value: init.url ?? request.url });
    return response;
  };

  type Server = (pathname: string, request: Request) => Response;

  /** One deployment: the SPA shell for every route, its own bundle, 404 for other static files. */
  const deployment =
    (version: string): Server =>
    (pathname, request) => {
      if (pathname === bundleOf(version)) return served(request, `bundle ${version}`);
      if (EffectString.startsWith("/app/_expo/static/")(pathname))
        return served(request, "missing", { status: 404 });
      return served(request, `shell ${version}`);
    };

  /** The browser state every worker version of the origin shares: Cache Storage and the network. */
  const makeOrigin = (
    server: Server = (pathname, request) => served(request, `net ${pathname}`),
  ) => {
    const storage = new Map<string, Map<string, Response>>();
    const network: string[] = [];
    const requests: RequestInit[] = [];
    let online = true;
    let current = server;
    const cachePath = (request: string | Request) =>
      Predicate.isString(request) ? request : new URL(request.url).pathname;
    const read = (name: string | undefined, request: string | Request) =>
      Promise.resolve(
        name === undefined ? undefined : storage.get(name)?.get(cachePath(request))?.clone(),
      );
    const caches = {
      open: (name: string) => {
        const entries = storage.get(name) ?? new Map<string, Response>();
        storage.set(name, entries);
        return Promise.resolve({
          match: (request: string | Request) => read(name, request),
          put: (request: string | Request, response: Response) => {
            entries.set(cachePath(request), response);
            return Promise.resolve();
          },
        });
      },
      keys: () => Promise.resolve([...storage.keys()]),
      delete: (name: string) => Promise.resolve(storage.delete(name)),
      match: (request: string | Request, options: { cacheName?: string } = {}) =>
        read(options.cacheName, request),
    };
    class WorkerRequest extends Request {
      constructor(input: string, init: RequestInit) {
        super(input, init);
        requests.push(init);
      }
    }
    const fetch = (request: Request) => {
      const pathname = new URL(request.url).pathname;
      network.push(pathname);
      if (!online) return Promise.reject(new TypeError("offline"));
      return Promise.resolve(current(pathname, request));
    };
    const entries = (name: string) => [...(storage.get(name)?.keys() ?? [])];
    const versionedCaches = () =>
      EffectArray.filter([...storage.keys()], EffectString.startsWith(CACHE_PREFIX));
    const setOnline = (value: boolean) => {
      online = value;
    };
    const deploy = (next: Server) => {
      current = next;
    };
    return {
      caches,
      deploy,
      entries,
      versionedCaches,
      fetch,
      network,
      requests,
      setOnline,
      storage,
      WorkerRequest,
    };
  };

  type Origin = ReturnType<typeof makeOrigin>;

  interface WorkerEvent {
    readonly request?: Request;
    readonly waitUntil?: (pending: Promise<unknown>) => void;
    readonly respondWith?: (response: Promise<Response>) => void;
  }

  /** Runs one generated worker version against the origin's shared state. */
  const loadWorker = (origin: Origin, workerScript = source) => {
    const listeners = new Map<string, (event: WorkerEvent) => void>();
    const lifecycle = { skippedWaiting: false, claimed: false };
    const self = {
      location: { origin: ORIGIN },
      addEventListener: (type: string, listener: (event: WorkerEvent) => void) =>
        listeners.set(type, listener),
      skipWaiting: () => {
        lifecycle.skippedWaiting = true;
        return Promise.resolve();
      },
      clients: {
        claim: () => {
          lifecycle.claimed = true;
          return Promise.resolve();
        },
      },
    };
    new Function("self", "caches", "fetch", "Request", workerScript)(
      self,
      origin.caches,
      origin.fetch,
      origin.WorkerRequest,
    );

    const extend = async (type: string) => {
      const pending: Promise<unknown>[] = [];
      listeners.get(type)?.({ waitUntil: (promise) => pending.push(promise) });
      await Promise.all(pending);
    };

    const dispatch = async (url: string, init: { mode?: string; method?: string } = {}) => {
      const pending: Promise<unknown>[] = [];
      let answer: Promise<Response> | undefined;
      const request = new Request(url, { method: init.method ?? "GET" });
      Object.defineProperty(request, "mode", { value: init.mode ?? "cors" });
      listeners.get("fetch")?.({
        request,
        respondWith: (response) => {
          answer = response;
        },
        waitUntil: (promise) => pending.push(promise),
      });
      if (answer === undefined) return;
      const text = await (await answer).text();
      await Promise.all(pending);
      return text;
    };
    const navigate = (pathname: string) => dispatch(`${ORIGIN}${pathname}`, { mode: "navigate" });
    return {
      install: () => extend("install"),
      activate: () => extend("activate"),
      dispatch,
      lifecycle,
      navigate,
    };
  };

  test("leaves /api/**, /mcp/**, cross-origin, non-GET and non-/app/ requests to the network", async () => {
    const origin = makeOrigin();
    const worker = loadWorker(origin);
    expect(await worker.dispatch(`${ORIGIN}/api/documents`)).toBeUndefined();
    expect(await worker.dispatch(`${ORIGIN}/mcp/tools`)).toBeUndefined();
    expect(await worker.navigate("/api/auth/session")).toBeUndefined();
    expect(await worker.dispatch("https://cdn.example/app/_expo/static/x.js")).toBeUndefined();
    expect(
      await worker.dispatch(`${ORIGIN}/app/_expo/static/x.js`, { method: "POST" }),
    ).toBeUndefined();
    expect(origin.storage.size).toBe(0);
  });

  test("serves hashed static assets cache-first with SRI", async () => {
    const origin = makeOrigin();
    const worker = loadWorker(origin);
    const bundle = bundleOf("abc123");
    expect(await worker.dispatch(`${ORIGIN}${bundle}`)).toBe(`net ${bundle}`);
    origin.setOnline(false);
    expect(await worker.dispatch(`${ORIGIN}${bundle}`)).toBe(`net ${bundle}`);
    expect(origin.network).toEqual([bundle]);
    expect(origin.requests[0]).toMatchObject({
      cache: "reload",
      credentials: "omit",
      redirect: "error",
      integrity: "sha256-bundle-abc123",
    });
  });

  test("installs the bundles and then the shell, and serves the shell from cache on every navigation", async () => {
    const origin = makeOrigin();
    const worker = loadWorker(origin);
    await worker.install();
    expect(origin.network).toEqual([bundleOf("abc123"), SHELL]);
    expect(origin.requests[1]).toMatchObject({ integrity: "sha256-shell-abc123" });
    expect(worker.lifecycle.skippedWaiting).toBe(true);

    origin.network.length = 0;
    expect(await worker.navigate("/app/")).toBe(`net ${SHELL}`);
    expect(await worker.navigate("/app/w/acme/documents")).toBe(`net ${SHELL}`);
    expect(await worker.dispatch(`${ORIGIN}${SHELL}`)).toBe(`net ${SHELL}`);
    origin.setOnline(false);
    expect(await worker.navigate("/app/w/acme/contacts")).toBe(`net ${SHELL}`);
    expect(origin.network).toEqual([]);
  });

  test("answers an uncached navigation from the network and refills the cache", async () => {
    const origin = makeOrigin();
    const worker = loadWorker(origin);
    expect(await worker.navigate("/app/w/acme/documents")).toBe("net /app/w/acme/documents");
    expect(EffectArray.sort(origin.entries(`${CACHE_PREFIX}abc123`), Order.String)).toEqual([
      bundleOf("abc123"),
      SHELL,
    ]);
    origin.network.length = 0;
    expect(await worker.navigate("/app/w/acme/contacts")).toBe(`net ${SHELL}`);
    expect(origin.network).toEqual([]);
  });

  test("never caches a shell whose bundles could not be cached", async () => {
    const origin = makeOrigin((pathname, request) =>
      pathname === bundleOf("abc123")
        ? served(request, "bundle", { headers: { "cache-control": "no-store" } })
        : served(request, "PUBLIC-SHELL"),
    );
    const worker = loadWorker(origin);
    await worker.install();
    expect(origin.entries(`${CACHE_PREFIX}abc123`)).toEqual([]);
    expect(await worker.navigate("/app/")).toBe("PUBLIC-SHELL");
    expect(origin.entries(`${CACHE_PREFIX}abc123`)).toEqual([]);
  });

  test("never serves or caches private, no-store, or Set-Cookie navigation responses", async () => {
    const privateRoute = (request: Request) =>
      served(request, "PRIVATE-ROUTE-SENTINEL", {
        headers: {
          "content-type": "text/html",
          "cache-control": "private, no-store",
          "set-cookie": "session=secret",
        },
      });
    const origin = makeOrigin((pathname, request) => {
      if (pathname === SHELL)
        return served(request, "PUBLIC-SHELL", {
          headers: { "content-type": "text/html", "cache-control": "public, max-age=60" },
        });
      if (pathname === bundleOf("abc123")) return served(request, "bundle");
      return privateRoute(request);
    });
    const worker = loadWorker(origin);

    expect(await worker.navigate("/app/w/acme/invoices")).toBe("PRIVATE-ROUTE-SENTINEL");
    expect(await worker.navigate("/app/w/acme/invoices")).toBe("PUBLIC-SHELL");
    expect(await worker.navigate("/app/")).toBe("PUBLIC-SHELL");
    for (const name of origin.storage.keys())
      for (const entry of origin.entries(name)) expect(entry).not.toContain("/w/");
  });

  test.each([
    { "cache-control": "private, max-age=60" },
    { "cache-control": "no-store" },
    { "set-cookie": "session=example" },
    { vary: "Accept-Language, Cookie" },
  ])(
    "checks cache eligibility during installation and on static cache misses (%j)",
    async (headers) => {
      const origin = makeOrigin((_pathname, request) =>
        served(request, "uncacheable", { headers: { "content-type": "text/html", ...headers } }),
      );
      const worker = loadWorker(origin);
      await worker.install();
      await worker.dispatch(`${ORIGIN}${bundleOf("abc123")}`);
      expect(origin.entries(`${CACHE_PREFIX}abc123`)).toEqual([]);
    },
  );

  test("rejects a final URL outside the artifact path and never caches unlisted assets", async () => {
    const origin = makeOrigin((_pathname, request) =>
      served(request, "API data", { url: `${ORIGIN}/api/private` }),
    );
    const worker = loadWorker(origin);
    await worker.install();
    expect(await worker.dispatch(`${ORIGIN}/app/_expo/static/unlisted.js`)).toBe("API data");
    expect(await worker.dispatch(`${ORIGIN}/app/icons/icon-192.png`)).toBeUndefined();
    expect(origin.entries(`${CACHE_PREFIX}abc123`)).toEqual([]);
  });

  test("updates v1 to v2 without a stale shell or a broken v1 page", async () => {
    const origin = makeOrigin(deployment("v1"));
    const v1 = loadWorker(origin, workerSource("v1"));
    await v1.install();
    await v1.activate();
    expect(await v1.navigate("/app/")).toBe("shell v1");

    // Deploy v2: the server drops v1's bundle. A v1 page booting from its cached shell
    // keeps loading v1's bundle from cache while v2 installs.
    origin.deploy(deployment("v2"));
    expect(await v1.navigate("/app/")).toBe("shell v1");
    const v2 = loadWorker(origin, workerSource("v2"));
    await v2.install();
    expect(await v1.dispatch(`${ORIGIN}${bundleOf("v1")}`)).toBe("bundle v1");
    expect(origin.entries(`${CACHE_PREFIX}v2`)).toEqual([bundleOf("v2"), SHELL]);

    await v2.activate();
    expect(v2.lifecycle.claimed).toBe(true);
    expect(origin.versionedCaches()).toEqual([`${CACHE_PREFIX}v1`, `${CACHE_PREFIX}v2`]);
    // The claimed v1 page still gets v1's bundle; v1's shell is never served again.
    origin.network.length = 0;
    expect(await v2.dispatch(`${ORIGIN}${bundleOf("v1")}`)).toBe("bundle v1");
    expect(await v2.navigate("/app/")).toBe("shell v2");
    expect(await v2.dispatch(`${ORIGIN}${bundleOf("v2")}`)).toBe("bundle v2");
    expect(origin.network).toEqual([]);

    // v3 drops v1's cache and keeps v2's for v2 pages still open.
    origin.deploy(deployment("v3"));
    const v3 = loadWorker(origin, workerSource("v3"));
    await v3.install();
    await v3.activate();
    expect(origin.versionedCaches()).toEqual([`${CACHE_PREFIX}v2`, `${CACHE_PREFIX}v3`]);
    expect(await v3.navigate("/app/w/acme")).toBe("shell v3");
    expect(await v3.dispatch(`${ORIGIN}${bundleOf("v2")}`)).toBe("bundle v2");
    expect(await v3.dispatch(`${ORIGIN}${bundleOf("v1")}`)).toBe("missing");
  });

  test("keeps v1 serving when the v2 install fails", async () => {
    const origin = makeOrigin(deployment("v1"));
    const v1 = loadWorker(origin, workerSource("v1"));
    await v1.install();
    await v1.activate();

    origin.deploy(deployment("v2"));
    origin.setOnline(false);
    const v2 = loadWorker(origin, workerSource("v2"));
    await expect(v2.install()).rejects.toThrow("offline");
    expect(v2.lifecycle.skippedWaiting).toBe(false);
    expect(await v1.navigate("/app/")).toBe("shell v1");
    expect(await v1.dispatch(`${ORIGIN}${bundleOf("v1")}`)).toBe("bundle v1");

    // The next navigation retries the update.
    origin.setOnline(true);
    const retry = loadWorker(origin, workerSource("v2"));
    await retry.install();
    await retry.activate();
    expect(await retry.navigate("/app/")).toBe("shell v2");
  });

  test("keeps the active cache when a failed install is followed by the next version", async () => {
    const origin = makeOrigin(deployment("v1"));
    const v1 = loadWorker(origin, workerSource("v1"));
    await v1.install();
    await v1.activate();

    origin.deploy(deployment("v2"));
    origin.setOnline(false);
    await expect(loadWorker(origin, workerSource("v2")).install()).rejects.toThrow("offline");
    origin.setOnline(true);
    expect(origin.versionedCaches()).toEqual([`${CACHE_PREFIX}v1`, `${CACHE_PREFIX}v2`]);

    origin.deploy(deployment("v3"));
    const v3 = loadWorker(origin, workerSource("v3"));
    await v3.install();
    await v3.activate();
    expect(origin.versionedCaches()).toEqual([`${CACHE_PREFIX}v1`, `${CACHE_PREFIX}v3`]);
    expect(await v3.dispatch(`${ORIGIN}${bundleOf("v1")}`)).toBe("bundle v1");
  });

  test("keeps the replaced cache across a rollback", async () => {
    const origin = makeOrigin(deployment("v1"));
    for (const version of ["v1", "v2", "v1"]) {
      origin.deploy(deployment(version));
      const worker = loadWorker(origin, workerSource(version));
      await worker.install();
      await worker.activate();
    }
    expect(origin.versionedCaches()).toEqual([`${CACHE_PREFIX}v1`, `${CACHE_PREFIX}v2`]);
    const v1 = loadWorker(origin, workerSource("v1"));
    expect(await v1.navigate("/app/")).toBe("shell v1");
    expect(await v1.dispatch(`${ORIGIN}${bundleOf("v2")}`)).toBe("bundle v2");
  });

  test("never serves from and drops the pre-SRI legacy caches", async () => {
    const origin = makeOrigin(deployment("v2"));
    const legacy = await origin.caches.open("kvitbit-app-0123456789ab");
    await legacy.put(bundleOf("v1"), new Response("unverified legacy bundle"));
    await origin.caches.open("other-app");
    const v2 = loadWorker(origin, workerSource("v2"));
    await v2.install();
    expect(await v2.dispatch(`${ORIGIN}${bundleOf("v1")}`)).toBe("missing");

    await v2.activate();
    expect([...origin.storage.keys()]).toEqual(["other-app", `${CACHE_PREFIX}v2`, STATE_CACHE]);
  });
});

describe("decorateExport", () => {
  let dist: string;
  const decorate = (iconSource: string) =>
    decorateExport({ dist, iconSource }).pipe(Effect.provide(BunServices.layer), Effect.runPromise);

  beforeEach(() =>
    Effect.runPromise(
      Effect.gen(function* () {
        dist = yield* fs.makeTempDirectory({ prefix: "kvitbit-pwa-" });
        yield* fs.writeFileString(join(dist, "index.html"), expoShell);
        yield* Effect.forEach(
          staticAssetUrls(expoShell),
          (url) => {
            const file = join(dist, EffectString.slice("/app/".length)(url));
            return fs
              .makeDirectory(path.dirname(file), { recursive: true })
              .pipe(Effect.andThen(fs.writeFileString(file, "exported bundle")));
          },
          { concurrency: "unbounded", discard: true },
        );
      }),
    ),
  );

  afterEach(() => Effect.runPromise(fs.remove(dist, { recursive: true, force: true })));

  test("writes the manifest, worker, icons and injected shell", async () => {
    await decorate(brandWebAssets);

    const entries = await Effect.runPromise(
      Effect.forEach(pwaEntryFiles, (file) => fs.exists(join(dist, file)), {
        concurrency: "unbounded",
      }),
    );
    expect(entries).toEqual(EffectArray.map(pwaEntryFiles, () => true));
    expect(await Bun.file(join(dist, "manifest.webmanifest")).json()).toEqual(pwaManifest());
    const worker = await Bun.file(join(dist, "sw.js")).text();
    const shell = await Bun.file(join(dist, "index.html")).text();
    expect(shell).toBe(injectBootSplash(injectPwaHead(expoShell, pwaThemeColors)));
    expect(worker).toContain(`const CACHE = "${CACHE_PREFIX}${exportVersion(shell)}";`);
    expect(worker).toContain(
      'const PRECACHE = ["/app/_expo/static/js/web/__common-ef16.js","/app/_expo/static/js/web/index-fc40.js"];',
    );
  });

  test("precaches lazy chunks the shell does not reference", async () => {
    await Bun.write(join(dist, "_expo/static/js/web/lazy-0a1b.js"), "lazy chunk");
    await decorate(brandWebAssets);
    const worker = await Bun.file(join(dist, "sw.js")).text();
    expect(worker).toContain(
      'const PRECACHE = ["/app/_expo/static/js/web/__common-ef16.js","/app/_expo/static/js/web/index-fc40.js","/app/_expo/static/js/web/lazy-0a1b.js"];',
    );
  });

  test("leaves source maps out of the precache", async () => {
    await Bun.write(join(dist, "_expo/static/js/web/index-fc40.js.map"), "{}");
    await decorate(brandWebAssets);
    const worker = await Bun.file(join(dist, "sw.js")).text();
    expect(worker).toContain('"/app/_expo/static/js/web/index-fc40.js.map":"sha256-');
    expect(worker).toContain(
      'const PRECACHE = ["/app/_expo/static/js/web/__common-ef16.js","/app/_expo/static/js/web/index-fc40.js"];',
    );
  });

  test("versions the worker by the final shell, not Expo's raw export", async () => {
    await decorate(brandWebAssets);
    const worker = await Bun.file(join(dist, "sw.js")).text();
    expect(worker).not.toContain(exportVersion(expoShell));
    const shell = await Bun.file(join(dist, "index.html")).text();
    expect(exportVersion(`${shell} `)).not.toBe(exportVersion(shell));
    expect(exportVersion(shell)).toMatch(SHORT_HASH);
  });

  test("fails when the export loads a URL outside /app/", async () => {
    await Bun.write(
      join(dist, "index.html"),
      EffectString.replace("/app/_expo", "/_expo")(expoShell),
    );
    await expect(decorate(brandWebAssets)).rejects.toThrow("outside /app/");
  });

  test("fails when a brand icon is missing", async () => {
    const empty = join(dist, "no-icons");
    await Effect.runPromise(fs.makeDirectory(empty));
    await expect(decorate(empty)).rejects.toThrow();
  });
});
