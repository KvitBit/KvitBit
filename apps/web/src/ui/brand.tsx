/** @jsxImportSource @kvitbit/effect-ui-jsx */
/**
 * Kvitbit brand rendering (DESIGN.md "Brand Identity"). The N2 mark ships as two optical masters:
 * the light master (10-unit gaps) for dark ink on light surfaces and the dark master (14-unit gaps)
 * for light ink on dark surfaces. The master follows the surface, so both are rendered and CSS shows
 * the one matching the active scheme (`.kb-only-light` / `.kb-only-dark`). K4 lockups are the
 * committed path-only SVGs; the wordmark is never retyped in a font.
 */
// biome-ignore-start lint/correctness/noUnresolvedImports: Biome cannot resolve Vite's ?no-inline query.
import loaderDark from "../../../../assets/brand/kvitbit-loader-dark.svg?no-inline";
import loaderLight from "../../../../assets/brand/kvitbit-loader-light.svg?no-inline";
import markDark from "../../../../assets/brand/kvitbit-mark-dark.svg?no-inline";
import markLight from "../../../../assets/brand/kvitbit-mark-light.svg?no-inline";
import horizontalDark from "../../../../assets/brand/lockup/kvitbit-lockup-horizontal-dark.svg?no-inline";
import horizontalLight from "../../../../assets/brand/lockup/kvitbit-lockup-horizontal-light.svg?no-inline";
import stackedDark from "../../../../assets/brand/lockup/kvitbit-lockup-stacked-dark.svg?no-inline";
import stackedLight from "../../../../assets/brand/lockup/kvitbit-lockup-stacked-light.svg?no-inline";
// biome-ignore-end lint/correctness/noUnresolvedImports: Biome cannot resolve Vite's ?no-inline query.
import type { Markup } from "./html";

// Fixed-ink optical masters: external <img> SVGs cannot inherit CSS currentColor. Vite fingerprints
// the URLs so they are cached as immutable; `assets/brand` keeps the stable copies for external use.
const LOADER_ASPECT = 348 / 256;

// Each lockup master with its viewBox aspect ratio, so the <img> reserves its box before it loads.
const LOCKUPS = {
  horizontal: {
    light: { src: horizontalLight, aspect: 366.01 / 75.04 },
    dark: { src: horizontalDark, aspect: 367.58 / 75.04 },
  },
  stacked: {
    light: { src: stackedLight, aspect: 256.58 / 235.5 },
    dark: { src: stackedDark, aspect: 256.58 / 235.5 },
  },
} as const;

/**
 * One optical master. `width` follows the viewBox aspect ratio so the browser reserves the box
 * before the SVG loads; CSS still sets the rendered size.
 */
const BrandImg = ({
  master,
  src,
  alt,
  height,
  aspect,
}: {
  readonly master: "light" | "dark";
  readonly src: string;
  readonly alt: string;
  readonly height: number;
  readonly aspect: number;
}): Markup => (
  // biome-ignore lint/performance/noImgElement: These local SVGs use the browser image element.
  <img
    class={master === "light" ? "kb-only-light" : "kb-only-dark"}
    src={src}
    alt={alt}
    height={height}
    use={(img) => img.attr("width", String(Math.round(height * aspect)))}
  />
);

/** The mark alone (minimum 16px). `size` sets the rendered square in px. */
export const Mark = ({
  size = 28,
  label = "Kvitbit",
}: {
  readonly size?: number | undefined;
  readonly label?: string | undefined;
}): Markup => (
  <span
    class={"inline-flex [&_img]:size-[var(--kb-mark-size,28px)]"}
    role="img"
    aria-label={label}
    style={{ "--kb-mark-size": `${size}px` }}
  >
    <BrandImg master="light" src={markLight} alt="" height={size} aspect={1} />
    <BrandImg master="dark" src={markDark} alt="" height={size} aspect={1} />
  </span>
);

/** Animated N2 Push-Fuse 2:1 brand loader (DESIGN.md). `height` sets the rendered height in px. */
export const MarkLoader = ({
  height = 28,
  label = "Loading",
}: {
  readonly height?: number | undefined;
  readonly label?: string | undefined;
}): Markup => (
  <span
    class="inline-flex items-center [&_img]:h-[var(--kb-loader-height,28px)] [&_img]:w-auto"
    role="status"
    aria-label={label}
    style={{ "--kb-loader-height": `${height}px` }}
  >
    <BrandImg master="light" src={loaderLight} alt="" height={height} aspect={LOADER_ASPECT} />
    <BrandImg master="dark" src={loaderDark} alt="" height={height} aspect={LOADER_ASPECT} />
  </span>
);

/**
 * K4 lockup. Horizontal minimum 16px tall, stacked minimum 48px tall; clear space (2u) is the
 * wrapper padding. Below the horizontal minimum use `mark` instead.
 */
export const Lockup = ({
  layout = "horizontal",
  height = layout === "horizontal" ? 22 : 64,
}: {
  readonly layout?: "horizontal" | "stacked" | undefined;
  readonly height?: number | undefined;
}): Markup => (
  <span
    class={"inline-flex items-center p-1 [&_img]:h-[var(--kb-lockup-height,22px)] [&_img]:w-auto"}
    style={{ "--kb-lockup-height": `${height}px` }}
  >
    <BrandImg master="light" alt="Kvitbit" height={height} {...LOCKUPS[layout].light} />
    <BrandImg master="dark" alt="Kvitbit" height={height} {...LOCKUPS[layout].dark} />
  </span>
);
