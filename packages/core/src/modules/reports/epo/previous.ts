/**
 * Reads an EPO file filed earlier (Kvitbit's own export or one saved from EPO) for corrective
 * filings. Only the form element and its flat `Veta*` records matter, so a tolerant tag scan
 * replaces an XML parser: no DTD, entity expansion or external resources are processed.
 */
import type { TaxForm } from "@kvitbit/domain/contract";
import { TaxForm as TaxFormSchema } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as EffectString from "effect/String";

/** One `Veta*` record with its attribute values decoded. */
export interface FiledVeta {
  readonly name: string;
  readonly attrs: ReadonlyMap<string, string>;
}

export interface FiledForm {
  readonly form: TaxForm;
  readonly vety: ReadonlyArray<FiledVeta>;
}

const TAG = /<([A-Za-z_][\w.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*\/?>/gu;
const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;
const COMMENT = /<!--[\s\S]*?(?:-->|$)/gu;
/** An entity or a run of text, so each entity is decoded exactly once. */
const TOKEN = /&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|lt|gt|quot|apos|amp);|[^&]+|&/gu;

const NAMED: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  amp: "&",
};

const isTaxForm = Schema.is(TaxFormSchema);

const characterOf = (ref: string): string => {
  const code = EffectString.startsWith("#x")(ref)
    ? Number.parseInt(EffectString.slice(2)(ref), 16)
    : Number.parseInt(EffectString.slice(1)(ref), 10);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
};

const decodeToken = (match: RegExpMatchArray): string => {
  const ref = match[1];
  if (ref === undefined) return match[0];
  return NAMED[ref] ?? characterOf(ref);
};

const decode = (value: string): string =>
  EffectArray.join(
    EffectArray.map(Array.from(EffectString.matchAll(TOKEN)(value)), decodeToken),
    "",
  );

const attrsOf = (text: string): ReadonlyMap<string, string> =>
  new Map(
    EffectArray.map(
      Array.from(EffectString.matchAll(ATTR)(text)),
      (m): readonly [string, string] => [m[1] ?? "", decode(m[2] ?? m[3] ?? "")],
    ),
  );

const filedVeta = (m: RegExpMatchArray): ReadonlyArray<FiledVeta> => {
  const name = m[1] ?? "";
  return EffectString.startsWith("Veta")(name) ? [{ name, attrs: attrsOf(m[2] ?? "") }] : [];
};

/**
 * The first EPO form element and the `Veta*` records inside it; none when the text has no
 * form. Comments are dropped and the scan stops at the form's closing tag.
 */
export const readFiledForm = (text: string): Option.Option<FiledForm> => {
  const body = EffectString.replaceAll(COMMENT, "")(text);
  return Option.flatMap(
    EffectArray.findFirst(Array.from(EffectString.matchAll(TAG)(body)), (m) => isTaxForm(m[1])),
    (open): Option.Option<FiledForm> => {
      const form = open[1];
      if (!isTaxForm(form)) return Option.none();
      const after = EffectString.slice((open.index ?? 0) + open[0].length)(body);
      const [inside = ""] = EffectString.split(`</${form}>`)(after);
      const tags = Array.from(EffectString.matchAll(TAG)(inside));
      return Option.some({ form, vety: EffectArray.flatMap(tags, filedVeta) });
    },
  );
};

/** Records named `name`, in file order. */
export const vetyNamed: {
  (name: string): (filed: FiledForm) => ReadonlyArray<FiledVeta>;
  (filed: FiledForm, name: string): ReadonlyArray<FiledVeta>;
} = Fn.dual(2, (filed: FiledForm, name: string) =>
  EffectArray.filter(filed.vety, (v) => v.name === name),
);

const ZERO = BigDecimal.fromBigInt(0n);

/** A filed amount attribute; missing or unreadable counts as zero. */
export const filedAmount = (text: string | undefined): BigDecimal.BigDecimal =>
  text === undefined ? ZERO : Option.getOrElse(BigDecimal.fromString(text), () => ZERO);
