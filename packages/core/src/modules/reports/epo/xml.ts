/**
 * The XML writer and value formats EPO structures share. EPO dates are `D.M.YYYY` (emitted
 * zero-padded), amounts are `xs:decimal` without grouping: whole CZK in DPH, SH and DPFO,
 * two decimals in KH. Attributes whose value is `undefined` are left out.
 */
import type { IsoDate, TaxForm } from "@kvitbit/domain/contract";
import * as EffectArray from "effect/Array";
import * as BigDecimal from "effect/BigDecimal";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as EffectString from "effect/String";
import { HUNDRED, ZERO } from "../../../engines/decimal";

export type XmlAttr = readonly [name: string, value: string | undefined];

export interface XmlElement {
  readonly name: string;
  readonly attrs: ReadonlyArray<XmlAttr>;
  readonly children: ReadonlyArray<XmlElement>;
}

/** An element with attributes and no children (every EPO `Veta*`). */
export const veta: {
  (attrs: ReadonlyArray<XmlAttr>): (name: string) => XmlElement;
  (name: string, attrs: ReadonlyArray<XmlAttr>): XmlElement;
} = Fn.dual(
  2,
  (name: string, attrs: ReadonlyArray<XmlAttr>): XmlElement => ({ name, attrs, children: [] }),
);

/** An element with children and attributes. */
export const parent: {
  (
    attrs: ReadonlyArray<XmlAttr>,
    children: ReadonlyArray<XmlElement>,
  ): (name: string) => XmlElement;
  (name: string, attrs: ReadonlyArray<XmlAttr>, children: ReadonlyArray<XmlElement>): XmlElement;
} = Fn.dual(
  3,
  (name: string, attrs: ReadonlyArray<XmlAttr>, children: ReadonlyArray<XmlElement>) => ({
    name,
    attrs,
    children,
  }),
);

// XML 1.0 forbids C0 controls other than tab, newline and carriage return, and U+FFFE/U+FFFF.
const allowedInXml = (c: string): boolean => {
  const code = Option.getOrElse(EffectString.codePointAt(0)(c), () => 0);
  if (code < 0x20) return code === 0x09 || code === 0x0a || code === 0x0d;
  return code !== 0xfffe && code !== 0xffff;
};

/** Attribute-safe text: entities for markup and whitespace, forbidden controls dropped. */
export const escapeXml = (value: string): string =>
  Fn.pipe(
    value,
    (text) => EffectArray.join(EffectArray.filter([...text], allowedInXml), ""),
    EffectString.replaceAll("&", "&amp;"),
    EffectString.replaceAll("<", "&lt;"),
    EffectString.replaceAll(">", "&gt;"),
    EffectString.replaceAll('"', "&quot;"),
    EffectString.replaceAll("'", "&apos;"),
    EffectString.replaceAll("\t", "&#9;"),
    EffectString.replaceAll("\n", "&#10;"),
    EffectString.replaceAll("\r", "&#13;"),
  );

const renderAttrs = (attrs: ReadonlyArray<XmlAttr>): string =>
  EffectArray.join(
    EffectArray.flatMap(attrs, ([name, value]) =>
      value === undefined ? [] : [` ${name}="${escapeXml(value)}"`],
    ),
    "",
  );

const renderElement = (node: XmlElement, depth: number): string => {
  const indent = EffectString.repeat(depth)("  ");
  const open = `${indent}<${node.name}${renderAttrs(node.attrs)}`;
  if (node.children.length === 0) return `${open}/>`;
  const inner = EffectArray.join(
    EffectArray.map(node.children, (c) => renderElement(c, depth + 1)),
    "\n",
  );
  return `${open}>\n${inner}\n${indent}</${node.name}>`;
};

/** A UTF-8 XML document, one element per line, LF line ends, trailing newline. */
export const renderXml = (root: XmlElement): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n${renderElement(root, 0)}\n`;

/** Structure versions on the EPO2 structure pages (checked 2026-12-08). */
export const STRUCTURE_VERSION: Readonly<Record<TaxForm, string>> = {
  DPHDP3: "03.01.04",
  DPHKH1: "03.01.15",
  DPHSHV: "02.01.05",
  DPFDP7: "01.01.02",
};

/** `<Pisemnost><FORM verzePis>…vety…</FORM></Pisemnost>`, the EPO import envelope. */
export const epoDocument: {
  (vety: ReadonlyArray<XmlElement>): (form: TaxForm) => string;
  (form: TaxForm, vety: ReadonlyArray<XmlElement>): string;
} = Fn.dual(2, (form: TaxForm, vety: ReadonlyArray<XmlElement>): string =>
  renderXml(
    parent(
      "Pisemnost",
      [
        ["nazevSW", "Kvitbit"],
        ["verzeSW", "1.0"],
      ],
      [parent(form, [["verzePis", STRUCTURE_VERSION[form]]], vety)],
    ),
  ),
);

/** `2026-03-07` → `07.03.2026`. */
export const epoDate = (date: IsoDate): string =>
  `${EffectString.slice(8, 10)(date)}.${EffectString.slice(5, 7)(date)}.${EffectString.slice(0, 4)(date)}`;

/** Plain decimal text with exactly `scale` fraction digits (never exponent notation). */
const fixed = (value: BigDecimal.BigDecimal, scale: number): string => {
  const scaled = BigDecimal.scale(value, scale).value;
  const digits = EffectString.padStart(scale + 1, "0")((scaled < 0n ? -scaled : scaled).toString());
  const sign = scaled < 0n ? "-" : "";
  if (scale === 0) return `${sign}${digits}`;
  return `${sign}${EffectString.slice(0, -scale)(digits)}.${EffectString.slice(-scale)(digits)}`;
};

type WholeRounding = "half-from-zero" | "ceil" | "floor";

const wholeOf = (value: BigDecimal.BigDecimal, mode: WholeRounding) =>
  BigDecimal.normalize(BigDecimal.round(value, { scale: 0, mode }));

/** Whole CZK, half away from zero (VAT return rows). */
export const roundWhole = (value: BigDecimal.BigDecimal): BigDecimal.BigDecimal =>
  wholeOf(value, "half-from-zero");

/** Whole CZK rounded up, toward +∞ (SH `pln_hodnota`, DPFO tax "zaokrouhlí nahoru"). */
export const roundWholeUp = (value: BigDecimal.BigDecimal): BigDecimal.BigDecimal =>
  wholeOf(value, "ceil");

/** Whole CZK rounded down, toward −∞. */
export const roundWholeDown = (value: BigDecimal.BigDecimal): BigDecimal.BigDecimal =>
  wholeOf(value, "floor");

/** Whole CZK rounded down to hundreds (DPFDP7 `kc_zdzaokr`, §16 ZDP); negatives give 0. */
export const hundredsDown = (value: BigDecimal.BigDecimal): BigDecimal.BigDecimal =>
  BigDecimal.isNegative(value)
    ? ZERO
    : wholeOf(BigDecimal.divideUnsafe(value, HUNDRED), "floor").pipe(
        BigDecimal.multiply(HUNDRED),
        BigDecimal.normalize,
      );

/** Integer text of a value already rounded to whole CZK (`1600000`, `-250`). */
export const integerText = (value: BigDecimal.BigDecimal): string => fixed(roundWhole(value), 0);

/** Whole CZK text, half away from zero. */
export const wholeCzk = (value: BigDecimal.BigDecimal): string => integerText(value);

/** Two decimals, half away from zero, e.g. `1234.50` (KH amounts). */
export const amount2 = (value: BigDecimal.BigDecimal): string =>
  fixed(BigDecimal.round(value, { scale: 2, mode: "half-from-zero" }), 2);

/** `undefined` for zero, so optional amount attributes stay out of the file. */
export const nonZero: {
  (
    format: (v: BigDecimal.BigDecimal) => string,
  ): (value: BigDecimal.BigDecimal) => string | undefined;
  (value: BigDecimal.BigDecimal, format: (v: BigDecimal.BigDecimal) => string): string | undefined;
} = Fn.dual(2, (value: BigDecimal.BigDecimal, format: (v: BigDecimal.BigDecimal) => string) =>
  BigDecimal.isZero(value) ? undefined : format(value),
);
