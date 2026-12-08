import { MARK_VIEW_BOX, type MarkMaster, markDefaultFill, markMasters } from "@kvitbit/brand";
import * as EffectArray from "effect/Array";
import * as EffectString from "effect/String";

/** Id of the boot splash inside `#root`. React clears `#root` on its first commit, which removes it. */
export const BOOT_SPLASH_ID = "kvitbit-boot";

const ROOT_OPEN = /<div\s[^>]*\bid=["']root["'][^>]*>/i;

/** Same on-screen width as the native splash (`expo-splash-screen` `imageWidth: 160`). */
const SPLASH_WIDTH = 160;

const markGroup = (master: MarkMaster): string =>
  `<g class="kb-${master}" fill="${markDefaultFill[master]}">${EffectArray.join(
    EffectArray.map(markMasters[master].paths, (d) => `<path d="${d}"/>`),
    "",
  )}</g>`;

/**
 * Both optical masters in one inline SVG; the stylesheet shows the one for the active scheme.
 * Inline so the first paint needs no request.
 */
export const bootSplashMarkup = `<div id="${BOOT_SPLASH_ID}"><svg viewBox="${MARK_VIEW_BOX}" width="${SPLASH_WIDTH}" height="${SPLASH_WIDTH}" role="img" aria-label="Kvitbit" focusable="false">${markGroup("light")}${markGroup("dark")}</svg></div>`;

/** Centres the mark over the boot surface and swaps the light master for the dark one. */
export const bootSplashStyle = `#${BOOT_SPLASH_ID}{position:fixed;inset:0;display:grid;place-items:center;pointer-events:none}#${BOOT_SPLASH_ID} svg{width:min(${SPLASH_WIDTH}px,40vmin);height:auto}#${BOOT_SPLASH_ID} .kb-dark{display:none}@media (prefers-color-scheme:dark){#${BOOT_SPLASH_ID} .kb-light{display:none}#${BOOT_SPLASH_ID} .kb-dark{display:inline}}`;

/** Puts the splash inside `#root`. Throws when the shell has no `#root` or already has the splash. */
export const injectBootSplash = (html: string): string => {
  if (EffectString.includes(`id="${BOOT_SPLASH_ID}"`)(html))
    throw new Error("index.html already has the boot splash");
  const match = ROOT_OPEN.exec(html);
  if (match === null) throw new Error('index.html has no <div id="root">');
  const at = match.index + match[0].length;
  return `${EffectString.slice(0, at)(html)}${bootSplashMarkup}${EffectString.slice(at)(html)}`;
};
