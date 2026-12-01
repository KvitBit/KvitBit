/** vCard 3.0 / 4.0 parser into `VCardContact`. */

import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Rec from "effect/Record";
import * as Result from "effect/Result";
import * as Str from "effect/String";
import { countryCode } from "./country";
import {
  baseName,
  groupOf,
  parseContentLine,
  splitComponents,
  splitList,
  unescapeText,
  unfoldLines,
} from "./text";
import type { VCardContact, VCardProperty } from "./types";

export type VCardParseErrorReason =
  | "Empty"
  | "MissingBegin"
  | "MissingEnd"
  | "NestedBegin"
  | "MalformedLine";

/** `line` is the 1-based logical (unfolded) line number. */
export interface VCardParseError {
  readonly _tag: "VCardParseError";
  readonly reason: VCardParseErrorReason;
  readonly line: number;
}

const parseError = (reason: VCardParseErrorReason, line: number): VCardParseError => ({
  _tag: "VCardParseError",
  reason,
  line,
});

const TEL_URI = /^tel:/i;
const QUOTES = /"/g;

const isMarker = (property: VCardProperty, name: string): boolean =>
  baseName(property.name) === name &&
  Fn.pipe(property.value, Str.trim, Str.toUpperCase) === "VCARD";

interface Scan {
  readonly cards: Array<ReadonlyArray<VCardProperty>>;
  open: Array<VCardProperty> | undefined;
}

const step = (scan: Scan, line: string, lineNo: number): VCardParseError | undefined => {
  if (Str.trim(line) === "") return undefined;
  const property = parseContentLine(line);
  if (property === undefined) return parseError("MalformedLine", lineNo);
  if (isMarker(property, "BEGIN")) {
    if (scan.open !== undefined) return parseError("NestedBegin", lineNo);
    scan.open = [];
    return undefined;
  }
  if (scan.open === undefined) return parseError("MissingBegin", lineNo);
  if (isMarker(property, "END")) {
    scan.cards.push(scan.open);
    scan.open = undefined;
    return undefined;
  }
  scan.open.push(property);
  return undefined;
};

const scanCards = (
  text: string,
): Result.Result<ReadonlyArray<ReadonlyArray<VCardProperty>>, VCardParseError> => {
  const lines = unfoldLines(text);
  const scan: Scan = { cards: [], open: undefined };
  for (const [index, line] of lines.entries()) {
    const error = step(scan, line, index + 1);
    if (error !== undefined) return Result.fail(error);
  }
  if (scan.open !== undefined) return Result.fail(parseError("MissingEnd", lines.length));
  if (scan.cards.length === 0) return Result.fail(parseError("Empty", lines.length));
  return Result.succeed(scan.cards);
};

const SINGLE = {
  FN: "fn",
  N: "n",
  ORG: "org",
  TEL: "tel",
  NOTE: "note",
  UID: "uid",
  REV: "rev",
  "X-KVITBIT-ICO": "ico",
  "X-KVITBIT-DIC": "dic",
  "X-KVITBIT-LEGAL-FORM": "legalForm",
  "X-KVITBIT-ROLES": "roles",
} as const;

type Slot = (typeof SINGLE)[keyof typeof SINGLE];

const SLOTS: ReadonlyMap<string, Slot> = new Map(Rec.toEntries(SINGLE));

const typeTokens = ([key, value]: readonly [string, string]): ReadonlyArray<string> => {
  const upper = Str.toUpperCase(key);
  if (upper === "PREF") return ["pref"];
  if (upper !== "TYPE") return [];
  return Arr.map(Str.split(value, ","), (token) =>
    Fn.pipe(token, Str.replace(QUOTES, ""), Str.trim, Str.toLowerCase),
  );
};

const isPreferred = (property: VCardProperty): boolean =>
  Arr.some(
    Arr.flatMap(property.params, typeTokens),
    (token) => token === "work" || token === "pref",
  );

// First ADR typed work or pref (v4 PREF param too) wins, else the first ADR.
const chooseAddress = (properties: ReadonlyArray<VCardProperty>): VCardProperty | undefined => {
  const addresses = Arr.filter(properties, (property) => baseName(property.name) === "ADR");
  return Fn.pipe(
    Arr.findFirst(addresses, isPreferred),
    Option.orElse(() => Arr.head(addresses)),
    Option.getOrUndefined,
  );
};

interface Sorted {
  readonly single: Partial<Record<Slot, string>>;
  readonly emails: Array<string>;
  readonly extra: Array<VCardProperty>;
  abadr: string | undefined;
}

const sameGroup = (adr: VCardProperty | undefined, property: VCardProperty): boolean =>
  adr !== undefined && groupOf(adr.name) !== "" && groupOf(adr.name) === groupOf(property.name);

// Single-valued fields take their first occurrence; later ones go to `extra`.
const place = (sorted: Sorted, property: VCardProperty, adr: VCardProperty | undefined): void => {
  const name = baseName(property.name);
  const slot = SLOTS.get(name);
  if (name === "VERSION" || property === adr) return;
  if (name === "EMAIL") sorted.emails.push(property.value);
  else if (name === "X-ABADR" && sorted.abadr === undefined && sameGroup(adr, property))
    sorted.abadr = property.value;
  else if (slot !== undefined && sorted.single[slot] === undefined)
    sorted.single[slot] = property.value;
  else sorted.extra.push(property);
};

const nullable = (raw: string | undefined): string | null => {
  if (raw === undefined) return null;
  const value = unescapeText(raw);
  return value === "" ? null : value;
};

const components = (raw: string | undefined): ReadonlyArray<string> =>
  raw === undefined ? [] : Arr.map(splitComponents(raw), unescapeText);

const nameFromN = (raw: string | undefined): string => {
  const [family = "", given = "", additional = "", prefix = "", suffix = ""] = components(raw);
  return Fn.pipe(
    [prefix, given, additional, family, suffix],
    Arr.map(Str.trim),
    Arr.filter((part) => part !== ""),
    Arr.join(" "),
  );
};

const displayName = (single: Sorted["single"]): string => {
  const fn = Str.trim(nullable(single.fn) ?? "");
  if (fn !== "") return fn;
  return nameFromN(single.n) || Str.trim(components(single.org)[0] ?? "");
};

const stripTel = (raw: string | undefined): string | null => {
  const value = nullable(raw);
  return value === null ? null : Str.replace(TEL_URI, "")(value);
};

const country = (abadr: string | undefined, adrCountry: string | undefined): string | null => {
  const raw = nullable(abadr) ?? nullable(adrCountry);
  return raw === null ? null : countryCode(raw);
};

const roles = (raw: string | undefined): ReadonlyArray<string> =>
  raw === undefined
    ? []
    : Fn.pipe(
        splitList(raw),
        Arr.map(unescapeText),
        Arr.filter((role) => role !== ""),
      );

const toContact = (properties: ReadonlyArray<VCardProperty>): VCardContact => {
  const adr = chooseAddress(properties);
  const sorted: Sorted = { single: {}, emails: [], extra: [], abadr: undefined };
  for (const property of properties) place(sorted, property, adr);
  const { single } = sorted;
  const [, , street, city, , postalCode, adrCountry] =
    adr === undefined ? [] : splitComponents(adr.value);
  return {
    uid: nullable(single.uid),
    name: displayName(single),
    organization: nullable(splitComponents(single.org ?? "")[0]),
    street: nullable(street),
    city: nullable(city),
    postalCode: nullable(postalCode),
    country: country(sorted.abadr, adrCountry),
    emails: Arr.map(sorted.emails, unescapeText),
    phone: stripTel(single.tel),
    note: nullable(single.note),
    revision: nullable(single.rev),
    ico: nullable(single.ico),
    dic: nullable(single.dic),
    legalForm: nullable(single.legalForm),
    roles: roles(single.roles),
    extra: sorted.extra,
  };
};

/** Parse every vCard (3.0 or 4.0) in `text`. Unknown and surplus properties land in `extra`. */
export const parseVCards = (
  text: string,
): Result.Result<ReadonlyArray<VCardContact>, VCardParseError> =>
  Result.map(scanCards(text), Arr.map(toContact));
