import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Str from "effect/String";

const PAINT_PATTERN = /^(?:currentColor|#[0-9A-Fa-f]{3}|#[0-9A-Fa-f]{6}|#[0-9A-Fa-f]{8})$/u;

/** Accepts `currentColor` or a hex color; rejects anything that could break out of an SVG attribute. */
export const assertPaint = (paint: string): string => {
  if (!PAINT_PATTERN.test(paint)) {
    throw new TypeError(
      `Invalid SVG paint "${paint}": expected currentColor or #RGB/#RRGGBB/#RRGGBBAA`,
    );
  }
  return paint;
};

/** Rejects fills outside a master's shipped inks. */
export const assertAllowedFill = (input: {
  readonly master: string;
  readonly fill: string;
  readonly allowed: readonly string[];
}): string => {
  if (!input.allowed.includes(input.fill)) {
    throw new TypeError(
      `Invalid fill "${input.fill}" for the ${input.master} master: expected one of ${Arr.join(input.allowed, ", ")}`,
    );
  }
  return input.fill;
};

/** Rejects non-finite or non-positive SVG pixel dimensions. */
export const assertPositiveSize = (input: {
  readonly label: string;
  readonly size: number;
}): number => {
  if (!Number.isFinite(input.size) || input.size <= 0) {
    throw new RangeError(`Invalid ${input.label} ${input.size}: expected a positive number`);
  }
  return input.size;
};

export const escapeXmlText = (text: string): string =>
  Fn.pipe(
    text,
    Str.replaceAll("&", "&amp;"),
    Str.replaceAll("<", "&lt;"),
    Str.replaceAll(">", "&gt;"),
  );
