/**
 * Minimal WebDAV multistatus reader. Rejects any DTD or entity declaration, so no external
 * entity is ever resolved; only the five predefined entities and character references decode.
 */
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Str from "effect/String";

const TAG = /<[^>]*>/g;
const ENTITY_TOKEN = /(&#?[0-9a-zA-Z]+;)/;
const CDATA = /(<!\[CDATA\[[\s\S]*?\]\]>)/;
const STATUS_CODE = /\s(\d{3})(\s|$)/;
const COLLECTION = /<(?:[\w.-]+:)?collection\b/;
const DTD = /<!DOCTYPE|<!ENTITY/i;
const MULTISTATUS = /<(?:[\w.-]+:)?multistatus\b/;

export interface DavResponse {
  readonly href: string;
  /** 200 when a propstat succeeded, else the response-level status. */
  readonly status: number | null;
  readonly etag: string | null;
  readonly addressData: string | null;
  readonly collection: boolean;
}

const element = (name: string) =>
  new RegExp(
    `<(?:[\\w.-]+:)?${name}\\b[^>]*?(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}\\s*>)`,
    "g",
  );

const ENTITIES: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

const decodeToken = (token: string): string => {
  const body = Fn.pipe(token, Str.slice(1, -1));
  if (!(Str.startsWith("&")(token) && Str.endsWith(";")(token))) return token;
  if (Str.startsWith("#x")(body) || Str.startsWith("#X")(body)) {
    return String.fromCodePoint(Number.parseInt(Str.slice(2)(body), 16));
  }
  if (Str.startsWith("#")(body))
    return String.fromCodePoint(Number.parseInt(Str.slice(1)(body), 10));
  return ENTITIES[body] ?? token;
};

const decodeText = (text: string): string =>
  Arr.join(Arr.map(Str.split(Str.replace(TAG, "")(text), ENTITY_TOKEN), decodeToken), "");

/** Text content: CDATA kept verbatim, markup stripped, entities decoded. */
export const textOf = (raw: string): string =>
  Arr.join(
    Arr.map(Str.split(raw, CDATA), (part) =>
      Str.startsWith("<![CDATA[")(part) ? Str.slice(9, -3)(part) : decodeText(part),
    ),
    "",
  );

const inner = (name: string, scope: string): Option.Option<string> =>
  Option.fromNullishOr(element(name).exec(scope)).pipe(Option.map((m) => m[1] ?? ""));

const first = (name: string, scope: string): string | null =>
  inner(name, scope).pipe(
    Option.map((raw) => Str.trim(textOf(raw))),
    Option.getOrNull,
  );

const statusCode = (scope: string): number | null =>
  Option.fromNullishOr(first("status", scope)).pipe(
    Option.flatMap(Str.match(STATUS_CODE)),
    Option.map((m) => Number(m[1])),
    Option.getOrNull,
  );

const toResponse = (block: string): DavResponse => {
  const propstats = Arr.map(
    Arr.fromIterable(Str.matchAll(element("propstat"))(block)),
    (m) => m[1] ?? "",
  );
  const ok = Arr.findFirst(propstats, (p) => statusCode(p) === 200);
  const props = Option.getOrElse(ok, () => "");
  return {
    href: first("href", block) ?? "",
    status: Option.isSome(ok) ? 200 : statusCode(Str.replace(element("propstat"), "")(block)),
    etag: first("getetag", props),
    addressData: first("address-data", props),
    collection: COLLECTION.test(Option.getOrElse(inner("resourcetype", props), () => "")),
  };
};

/** Parses a `207 Multi-Status` body. */
export const parseMultistatus = (xml: string): Result.Result<readonly DavResponse[], string> => {
  if (DTD.test(xml)) return Result.fail("DTD or entity declaration in XML");
  if (!MULTISTATUS.test(xml)) return Result.fail("not a multistatus document");
  return Result.succeed(
    Arr.map(Arr.fromIterable(Str.matchAll(element("response"))(xml)), (m) =>
      toResponse(m[1] ?? ""),
    ),
  );
};

const escapeXml = (text: string): string =>
  Fn.pipe(text, Str.replace(/&/g, "&amp;"), Str.replace(/</g, "&lt;"), Str.replace(/>/g, "&gt;"));

export const PROPFIND_ETAGS = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/></d:prop></d:propfind>`;

export const multigetBody = (hrefs: readonly string[]): string => {
  const items = Arr.join(
    Arr.map(hrefs, (href) => `<d:href>${escapeXml(href)}</d:href>`),
    "",
  );
  return `<?xml version="1.0" encoding="utf-8"?>
<c:addressbook-multiget xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/><c:address-data/></d:prop>${items}</c:addressbook-multiget>`;
};
