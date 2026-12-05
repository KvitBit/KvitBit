import * as Str from "effect/String";

const WRAP_TOLERANCE_PX = 2;

/**
 * Returns the indices whose trailing `·` separator should be hidden because the
 * following segment wrapped onto a lower line.
 */
export const hiddenSeparatorIndices = (
  ys: ReadonlyArray<number | undefined>,
): ReadonlySet<number> => {
  const hidden = new Set<number>();
  for (let i = 0; i < ys.length - 1; i++) {
    const current = ys[i];
    const next = ys[i + 1];
    if (current !== undefined && next !== undefined && next > current + WRAP_TOLERANCE_PX) {
      hidden.add(i);
    }
  }
  return hidden;
};

export interface MetaSegment {
  readonly key: string;
  readonly text: string;
}

/** Filters empty parts and assigns stable, unique keys without relying on array indices. */
export const buildMetaSegments = (parts: ReadonlyArray<string>): ReadonlyArray<MetaSegment> => {
  const counts = new Map<string, number>();
  const segments: MetaSegment[] = [];
  for (const raw of parts) {
    const text = Str.trim(raw);
    if (text === "") continue;
    const seen = counts.get(text) ?? 0;
    counts.set(text, seen + 1);
    segments.push({ key: seen === 0 ? text : `${text}#${seen}`, text });
  }
  return segments;
};
