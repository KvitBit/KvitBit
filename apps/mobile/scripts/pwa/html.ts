import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import * as EffectString from "effect/String";
import { jsonLiteral } from "./json";
import { APP_BASE, appleTouchIcon } from "./manifest";
import { BOOT_SPLASH_ID, bootSplashStyle } from "./splash";

const closingHead = /<\/head>/i;
const assetReference = /\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const THEME_COLOR = /<meta\s+name=["']theme-color["'][^>]*>\s*/gi;
const COLOR_SCHEME = /<meta\s+name=["']color-scheme["'][^>]*>\s*/gi;
const VIEWPORT_META = /<meta\s+[^>]*name=["']viewport["'][^>]*>/i;
const VIEWPORT_CONTENT = /content=(["'])([^"']*)\1/i;
const VIEWPORT_FIT = /\bviewport-fit\s*=/i;
const DEFAULT_VIEWPORT =
  '<meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover">';

/**
 * Registers the worker only where it is served: the export under `/app/`, not `expo start`.
 * `updateViaCache: "none"` keeps HTTP caches out of `sw.js` update checks; navigations and
 * returning to the app check for a new worker. A page that booted under an older worker
 * reloads once if a newer one takes control before the app mounts (the splash is still in
 * `#root`), so a stale cached shell never outlives the launch that found the update.
 * A sessionStorage timestamp caps those reloads across documents.
 */
const APP_PATH_NO_SLASH = EffectString.slice(0, -1)(APP_BASE);
const RELOAD_KEY = "kvitbit-sw-reload";
const RELOAD_GAP_MS = 60_000;
const serviceWorkerRegistration = `<script>
if ("serviceWorker" in navigator && (location.pathname === ${jsonLiteral(APP_PATH_NO_SLASH)} || location.pathname.startsWith(${jsonLiteral(APP_BASE)}))) {
  const workers = navigator.serviceWorker;
  const bootedUnderWorker = workers.controller !== null;
  let reloading = false;
  // At most one takeover reload per tab per minute, so workers that alternate (e.g. replicas
  // serving different sw.js bytes) cannot loop. Without sessionStorage there is no reload.
  const reloadAllowed = () => {
    try {
      const last = Number(sessionStorage.getItem(${jsonLiteral(RELOAD_KEY)}));
      if (Date.now() - last < ${RELOAD_GAP_MS}) return false;
      sessionStorage.setItem(${jsonLiteral(RELOAD_KEY)}, String(Date.now()));
      return true;
    } catch {
      return false;
    }
  };
  workers.addEventListener("controllerchange", () => {
    if (!bootedUnderWorker || reloading) return;
    if (document.readyState !== "loading" && document.getElementById(${jsonLiteral(BOOT_SPLASH_ID)}) === null) return;
    if (!reloadAllowed()) return;
    reloading = true;
    location.reload();
  });
  addEventListener("load", () => {
    workers.register(${jsonLiteral(`${APP_BASE}sw.js`)}, { scope: ${jsonLiteral(APP_BASE)}, updateViaCache: "none" }).then((registration) => {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") registration.update().catch(() => {});
      });
    }, () => {});
  });
}
</script>`;

/**
 * Ensures `<meta name="viewport">` enables `viewport-fit=cover` so mobile PWAs render
 * edge-to-edge under system gesture bars instead of leaving an unstyled bottom chin.
 */
const ensureViewportFitCover = (
  headHtml: string,
): { readonly html: string; readonly hasTag: boolean } => {
  const match = VIEWPORT_META.exec(headHtml);
  if (match === null) return { html: headHtml, hasTag: false };
  const tag = match[0];
  if (VIEWPORT_FIT.test(tag)) return { html: headHtml, hasTag: true };
  const updated = VIEWPORT_CONTENT.test(tag)
    ? EffectString.replace(VIEWPORT_CONTENT, "content=$1$2, viewport-fit=cover$1")(tag)
    : DEFAULT_VIEWPORT;
  return {
    html: `${EffectString.slice(0, match.index)(headHtml)}${updated}${EffectString.slice(match.index + tag.length)(headHtml)}`,
    hasTag: true,
  };
};

/**
 * Adds viewport-fit=cover, color-scheme, adaptive theme-color metas (replacing Expo's),
 * initial surface and boot splash CSS, the manifest link, apple-touch-icon, and worker registration.
 * Throws when the shell has no `</head>` or is already injected.
 */
interface PwaHeadOptions {
  readonly light: string;
  readonly dark: string;
}

export const injectPwaHead: {
  (options: PwaHeadOptions): (html: string) => string;
  (html: string, options: PwaHeadOptions): string;
} = Fn.dual(2, (html: string, { light, dark }: PwaHeadOptions): string => {
  if (EffectString.includes('rel="manifest"')(html))
    throw new Error("index.html already links a manifest");
  const close = closingHead.exec(html)?.index;
  if (close === undefined) throw new Error("index.html has no </head>");
  const stripped = EffectString.replace(
    COLOR_SCHEME,
    "",
  )(EffectString.replace(THEME_COLOR, "")(EffectString.slice(0, close)(html)));
  const viewport = ensureViewportFitCover(stripped);
  const head = EffectArray.join(
    [
      ...(viewport.hasTag ? [] : [DEFAULT_VIEWPORT]),
      '<meta name="color-scheme" content="light dark">',
      `<meta name="theme-color" content="${light}" media="(prefers-color-scheme: light)">`,
      `<meta name="theme-color" content="${dark}" media="(prefers-color-scheme: dark)">`,
      `<style id="pwa-theme-boot">html,body{color-scheme:light dark;background-color:${light}}@media (prefers-color-scheme:dark){html,body{background-color:${dark}}}${bootSplashStyle}</style>`,
      `<link rel="manifest" href="${APP_BASE}manifest.webmanifest">`,
      `<link rel="apple-touch-icon" href="${APP_BASE}icons/${appleTouchIcon}">`,
      serviceWorkerRegistration,
    ],
    "\n",
  );
  return `${viewport.html}${head}\n${EffectString.slice(close)(html)}`;
});

/** Every `src=` / `href=` value in the document, in order. */
export const assetUrls = (html: string): ReadonlyArray<string> =>
  EffectArray.map(
    [...EffectString.matchAll(assetReference)(html)],
    (match) => match[1] ?? match[2] ?? "",
  );

/** URLs that would not load from the `/app/` mount: anything outside it, including cross-origin ones. */
export const urlsOutsideBase = (html: string): ReadonlyArray<string> =>
  EffectArray.filter(
    assetUrls(html),
    (url) => !(EffectString.startsWith(APP_BASE)(url) || EffectString.startsWith("data:")(url)),
  );

/** Hashed bundle URLs the shell loads, for the worker's precache list. */
export const staticAssetUrls = (html: string): ReadonlyArray<string> => [
  ...new Set(
    EffectArray.filter(assetUrls(html), (url) =>
      EffectString.startsWith(`${APP_BASE}_expo/static/`)(url),
    ),
  ),
];
