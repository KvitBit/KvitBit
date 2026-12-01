/**
 * Minimal, zero-dependency XML helpers for reading Fakturoid XML, Pohoda XML, and ISDOC files.
 */

import * as Fn from "effect/Function";
import * as EffectString from "effect/String";

export const decodeXmlEntities = (raw: string): string =>
  Fn.pipe(
    raw,
    EffectString.replace(/&amp;/g, "&"),
    EffectString.replace(/&lt;/g, "<"),
    EffectString.replace(/&gt;/g, ">"),
    EffectString.replace(/&quot;/g, '"'),
    EffectString.replace(/&apos;/g, "'"),
  );

const escapeTag = (tag: string): string => EffectString.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")(tag);

/** Returns the inner XML of every matching `<tag ...>...</tag>` block. */
export const findBlocks = ({
  xml,
  tag,
}: {
  readonly xml: string;
  readonly tag: string;
}): ReadonlyArray<string> => {
  const escaped = escapeTag(tag);
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, "g");
  const out: Array<string> = [];
  for (const match of EffectString.matchAll(re)(xml)) {
    const body = match[1];
    if (body !== undefined) {
      out.push(body);
    }
  }
  return out;
};

/** Returns the trimmed, entity-decoded text of the first matching `<tag>...</tag>` or null. */
export const findTag = ({
  xml,
  tag,
}: {
  readonly xml: string;
  readonly tag: string;
}): string | null => {
  const escaped = escapeTag(tag);
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`);
  const match = re.exec(xml);
  const raw = match?.[1];
  if (raw === undefined) {
    return null;
  }
  const cleaned = EffectString.trim(decodeXmlEntities(raw));
  return cleaned.length > 0 ? cleaned : null;
};

/** Returns the first non-null tag value among several candidate tag names. */
export const findFirstTag = ({
  xml,
  tags,
}: {
  readonly xml: string;
  readonly tags: ReadonlyArray<string>;
}): string | null => {
  for (const tag of tags) {
    const value = findTag({ xml, tag });
    if (value !== null) {
      return value;
    }
  }
  return null;
};
