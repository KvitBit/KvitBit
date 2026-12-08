/**
 * XSD conformance for generated EPO files, without a schema engine: `xsd/<form>.json` holds
 * the official Finanční správa XSD (adisspr.mfcr.cz/adis/jepo/schema/<form>_epo2.xsd, fetched
 * 2026-12-08) as an element tree with every attribute's use, base type and facets. `xsdErrors`
 * parses the writer's output and checks element order and counts, required and unknown
 * attributes, fixed values, decimal digits, string lengths and patterns.
 */
import * as EffectArray from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as EffectString from "effect/String";
import dpfdp7 from "./xsd/dpfdp7.json" with { type: "json" };
import dphdp3 from "./xsd/dphdp3.json" with { type: "json" };
import dphkh1 from "./xsd/dphkh1.json" with { type: "json" };
import dphshv from "./xsd/dphshv.json" with { type: "json" };

interface AttrSpec {
  readonly required: boolean;
  readonly base?: string;
  readonly fixed?: string;
  readonly totalDigits?: number;
  readonly fractionDigits?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
}

interface ElementSpec {
  readonly name: string;
  readonly min: number;
  readonly max: number | null;
  readonly attrs: Readonly<Record<string, AttrSpec>>;
  readonly children: ReadonlyArray<ElementSpec>;
}

export const SCHEMAS: Readonly<Record<string, ElementSpec>> = {
  DPHDP3: dphdp3,
  DPHKH1: dphkh1,
  DPHSHV: dphshv,
  DPFDP7: dpfdp7,
};

export interface ParsedElement {
  readonly name: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly children: Array<ParsedElement>;
}

const TAG = /<(\/?)([A-Za-z_][\w.-]*)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>/gu;
const ATTR = /([\w:.-]+)="([^"]*)"/gu;
const DECIMAL = /^-?(\d+)(?:\.(\d+))?$/u;

const LEADING_ZEROS = /^0+(?=\d)/u;

/** Reverses `escapeXml` (`&amp;` last, so `&amp;lt;` stays `&lt;`). */
const decodeEntities = (value: string): string =>
  Fn.pipe(
    value,
    EffectString.replaceAll("&#9;", "\t"),
    EffectString.replaceAll("&#10;", "\n"),
    EffectString.replaceAll("&#13;", "\r"),
    EffectString.replaceAll("&lt;", "<"),
    EffectString.replaceAll("&gt;", ">"),
    EffectString.replaceAll("&quot;", '"'),
    EffectString.replaceAll("&apos;", "'"),
    EffectString.replaceAll("&amp;", "&"),
  );

/** Parses the writer's output (declaration, elements and attributes only; no text nodes). */
export const parseXml = (xml: string): ParsedElement => {
  const root: ParsedElement = { name: "#document", attrs: new Map(), children: [] };
  const stack: Array<ParsedElement> = [root];
  for (const m of EffectString.matchAll(TAG)(xml)) {
    const [, closing, name = "", rawAttrs = "", selfClosing] = m;
    const top = stack.at(-1) ?? root;
    if (closing === "/") {
      if (top.name !== name) throw new Error(`mismatched </${name}> in <${top.name}>`);
      stack.pop();
      continue;
    }
    const attrs = new Map<string, string>();
    for (const a of EffectString.matchAll(ATTR)(rawAttrs))
      attrs.set(a[1] ?? "", decodeEntities(a[2] ?? ""));
    const node: ParsedElement = { name, attrs, children: [] };
    top.children.push(node);
    if (selfClosing !== "/") stack.push(node);
  }
  if (stack.length !== 1) throw new Error("unclosed element");
  const [document] = root.children;
  if (document === undefined || root.children.length !== 1) throw new Error("one root expected");
  return document;
};

const codePoints = (value: string) => Array.from(value).length;

const decimalErrors = (where: string, value: string, spec: AttrSpec): ReadonlyArray<string> => {
  const m = DECIMAL.exec(value);
  if (m === null) return [`${where}: "${value}" is not a decimal`];
  const int = EffectString.replace(LEADING_ZEROS, "")(m[1] ?? "");
  const frac = m[2] ?? "";
  const errors: Array<string> = [];
  const digits = (int === "0" ? 0 : int.length) + frac.length;
  if (spec.totalDigits !== undefined && digits > spec.totalDigits) {
    errors.push(`${where}: "${value}" exceeds totalDigits ${spec.totalDigits}`);
  }
  if (spec.fractionDigits !== undefined && frac.length > spec.fractionDigits) {
    errors.push(`${where}: "${value}" exceeds fractionDigits ${spec.fractionDigits}`);
  }
  return errors;
};

const stringErrors = (where: string, value: string, spec: AttrSpec): ReadonlyArray<string> => {
  const errors: Array<string> = [];
  if (spec.maxLength !== undefined && codePoints(value) > spec.maxLength) {
    errors.push(`${where}: "${value}" longer than ${spec.maxLength}`);
  }
  if (spec.minLength !== undefined && codePoints(value) < spec.minLength) {
    errors.push(`${where}: "${value}" shorter than ${spec.minLength}`);
  }
  // XSD patterns match the whole value.
  if (spec.pattern !== undefined && !new RegExp(`^(?:${spec.pattern})$`, "u").test(value)) {
    errors.push(`${where}: "${value}" does not match ${spec.pattern}`);
  }
  return errors;
};

const valueErrors = (where: string, value: string, spec: AttrSpec): ReadonlyArray<string> => {
  if (spec.fixed !== undefined) {
    return value === spec.fixed ? [] : [`${where}: "${value}" must be "${spec.fixed}"`];
  }
  if (spec.base === "xs:decimal") return decimalErrors(where, value, spec);
  return stringErrors(where, value, spec);
};

const attrErrors = (path: string, node: ParsedElement, spec: ElementSpec) => {
  const errors: Array<string> = [];
  for (const [name, value] of node.attrs) {
    const a = spec.attrs[name];
    if (a === undefined) errors.push(`${path}@${name}: not in the XSD`);
    else errors.push(...valueErrors(`${path}@${name}`, value, a));
  }
  for (const [name, a] of EffectRecord.toEntries(spec.attrs)) {
    if (a.required && !node.attrs.has(name)) errors.push(`${path}@${name}: required`);
  }
  return errors;
};

const childErrors = (path: string, node: ParsedElement, spec: ElementSpec) => {
  const errors: Array<string> = [];
  const order = EffectArray.map(spec.children, (c) => c.name);
  let last = -1;
  for (const child of node.children) {
    const at = order.indexOf(child.name);
    if (at === -1) errors.push(`${path}/${child.name}: not in the XSD`);
    else if (at < last) errors.push(`${path}/${child.name}: out of XSD sequence order`);
    last = Math.max(last, at);
  }
  for (const c of spec.children) {
    const count = EffectArray.filter(node.children, (n) => n.name === c.name).length;
    if (count < c.min) errors.push(`${path}/${c.name}: at least ${c.min} required`);
    if (c.max !== null && count > c.max) errors.push(`${path}/${c.name}: at most ${c.max}`);
  }
  return errors;
};

const elementErrors = (path: string, node: ParsedElement, spec: ElementSpec): Array<string> => [
  ...attrErrors(path, node, spec),
  ...childErrors(path, node, spec),
  ...EffectArray.flatMap(node.children, (child) =>
    Option.match(
      EffectArray.findFirst(spec.children, (c) => c.name === child.name),
      {
        onNone: () => [],
        onSome: (c) => elementErrors(`${path}/${child.name}`, child, c),
      },
    ),
  ),
];

/** Every way `xml` breaks the form's XSD; `[]` when it conforms. */
export const xsdErrors: {
  (form: string): (xml: string) => ReadonlyArray<string>;
  (xml: string, form: string): ReadonlyArray<string>;
} = Fn.dual(2, (xml: string, form: string): ReadonlyArray<string> => {
  const spec = SCHEMAS[form];
  if (spec === undefined) return [`unknown form ${form}`];
  if (!EffectString.startsWith('<?xml version="1.0" encoding="UTF-8"?>')(xml)) {
    return ["missing UTF-8 XML declaration"];
  }
  return elementErrors("Pisemnost", parseXml(xml), spec);
});

/** The form's `Veta*` records by name, for value assertions. */
export const vety: {
  (name: string): (xml: string) => ReadonlyArray<ReadonlyMap<string, string>>;
  (xml: string, name: string): ReadonlyArray<ReadonlyMap<string, string>>;
} = Fn.dual(2, (xml: string, name: string): ReadonlyArray<ReadonlyMap<string, string>> => {
  const form = parseXml(xml).children[0];
  return form === undefined
    ? []
    : EffectArray.map(
        EffectArray.filter(form.children, (c) => c.name === name),
        (c) => c.attrs,
      );
});
