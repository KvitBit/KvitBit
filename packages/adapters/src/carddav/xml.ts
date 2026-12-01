/**
 * Minimal WebDAV multistatus reader. One linear pass with `indexOf`, so hostile bodies cost
 * O(n). Any `<!DOCTYPE`/`<!ENTITY` fails the parse, so no entity is ever resolved; only the
 * five predefined entities and in-range character references decode.
 */
import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Str from "effect/String";

export interface DavResponse {
  readonly href: string;
  /** 200 when a propstat succeeded, else the response-level status. */
  readonly status: number | null;
  readonly etag: string | null;
  readonly addressData: string | null;
  readonly collection: boolean;
}

type Token =
  | { readonly kind: "open" | "close" | "empty"; readonly name: string }
  | { readonly kind: "text"; readonly text: string };

const LT = /</g;
const GT = />/g;
const CDATA_END = /\]\]>/g;
const COMMENT_END = /-->/g;
const PI_END = /\?>/g;

/** Position of `pattern` (a global regex) at or after `from`, else -1. Linear, no rescans. */
const indexFrom = (text: string, pattern: RegExp, from: number): number => {
  pattern.lastIndex = from;
  return pattern.exec(text)?.index ?? -1;
};

const ENTITY_TOKEN = /(&#?[0-9a-zA-Z]+;)/;
const STATUS_CODE = /\s(\d{3})(\s|$)/;
const TAG_NAME = /^\/?\s*([^\s/>]+)/;
const ENTITIES: Readonly<Record<string, string>> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
};

/** Parses a `207 Multi-Status` body. */
export const parseMultistatus = (xml: string): Result.Result<readonly DavResponse[], string> =>
  Result.flatMap(tokenize(xml), (tokens) =>
    Arr.some(tokens, (t) => t.kind !== "text" && t.name === "multistatus")
      ? Result.succeed(collect(tokens))
      : Result.fail("not a multistatus document"),
  );

const tokenize = (xml: string): Result.Result<readonly Token[], string> => {
  const tokens: Token[] = [];
  let at = 0;
  while (at < xml.length) {
    const next = indexFrom(xml, LT, at);
    if (next === -1) return Result.succeed(withText(tokens, Str.slice(at)(xml)));
    withText(tokens, Str.slice(at, next)(xml));
    const step = markup(xml, next);
    if (Result.isFailure(step)) return Result.fail(step.failure);
    if (step.success.token !== null) tokens.push(step.success.token);
    at = step.success.end;
  }
  return Result.succeed(tokens);
};

const withText = (tokens: Token[], raw: string): Token[] => {
  if (raw !== "") tokens.push({ kind: "text", text: decodeText(raw) });
  return tokens;
};

const SKIPPED: ReadonlyArray<readonly [open: string, close: RegExp, closeLength: number]> = [
  ["<!--", COMMENT_END, 3],
  ["<?", PI_END, 2],
];

/** One markup construct starting at `start`: CDATA, comment, PI or tag. */
const markup = (
  xml: string,
  start: number,
): Result.Result<{ token: Token | null; end: number }, string> => {
  if (Str.startsWith("<![CDATA[", start)(xml)) {
    const end = indexFrom(xml, CDATA_END, start + 9);
    if (end === -1) return Result.fail("unterminated CDATA");
    return Result.succeed({
      token: { kind: "text", text: Str.slice(start + 9, end)(xml) },
      end: end + 3,
    });
  }
  const skipped = Arr.findFirst(SKIPPED, ([open]) => Str.startsWith(open, start)(xml));
  if (Option.isSome(skipped)) {
    const [open, close, closeLength] = skipped.value;
    const end = indexFrom(xml, close, start + open.length);
    return end === -1
      ? Result.fail("unterminated markup")
      : Result.succeed({ token: null, end: end + closeLength });
  }
  if (Str.startsWith("<!", start)(xml)) return Result.fail("DTD or entity declaration in XML");
  const end = indexFrom(xml, GT, start);
  if (end === -1) return Result.fail("unterminated tag");
  return Result.map(tag(Str.slice(start + 1, end)(xml)), (token) => ({ token, end: end + 1 }));
};

const tag = (inner: string): Result.Result<Token, string> => {
  const name = Fn.pipe(
    Str.match(TAG_NAME)(inner),
    Option.flatMap((m) => Option.fromNullishOr(m[1])),
  );
  if (Option.isNone(name)) return Result.fail("malformed tag");
  const local = Option.getOrElse(Arr.last(Str.split(name.value, ":")), () => name.value);
  if (Str.startsWith("/")(inner)) return Result.succeed({ kind: "close", name: local });
  return Result.succeed({ kind: Str.endsWith("/")(inner) ? "empty" : "open", name: local });
};

const decodeText = (text: string): string =>
  Arr.join(Arr.map(Str.split(text, ENTITY_TOKEN), decodeToken), "");

const decodeToken = (token: string): string => {
  if (!(Str.startsWith("&")(token) && Str.endsWith(";")(token))) return token;
  const body = Str.slice(1, -1)(token);
  if (!Str.startsWith("#")(body)) return ENTITIES[body] ?? token;
  const hex = Str.startsWith("#x")(body) || Str.startsWith("#X")(body);
  const code = Number.parseInt(Str.slice(hex ? 2 : 1)(body), hex ? 16 : 10);
  // fromCodePoint throws outside the Unicode range; keep such references verbatim.
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : token;
};

interface PropstatDraft {
  status: number | null;
  etag: string | null;
  addressData: string | null;
  collection: boolean;
}

interface ResponseDraft {
  href: string;
  status: number | null;
  propstats: PropstatDraft[];
}

interface Walk {
  readonly stack: string[];
  readonly out: DavResponse[];
  response: ResponseDraft | null;
  propstat: PropstatDraft | null;
  text: string;
}

const collect = (tokens: readonly Token[]): readonly DavResponse[] => {
  const walk: Walk = { stack: [], out: [], response: null, propstat: null, text: "" };
  for (const token of tokens) step(walk, token);
  return walk.out;
};

const step = (walk: Walk, token: Token): void => {
  if (token.kind === "text") {
    walk.text += token.text;
    return;
  }
  if (token.kind === "close") {
    closeElement(walk, token.name);
    walk.stack.pop();
    return;
  }
  openElement(walk, token.name);
  if (token.kind === "open") walk.stack.push(token.name);
};

const openElement = (walk: Walk, name: string): void => {
  walk.text = "";
  if (name === "response") walk.response = { href: "", status: null, propstats: [] };
  if (name === "propstat" && walk.response !== null) {
    walk.propstat = { status: null, etag: null, addressData: null, collection: false };
  }
  if (name === "collection" && walk.propstat !== null && walk.stack.at(-1) === "resourcetype") {
    walk.propstat.collection = true;
  }
};

const closeElement = (walk: Walk, name: string): void => {
  const text = Str.trim(walk.text);
  walk.text = "";
  if (walk.response === null) return;
  const target = walk.propstat;
  if (name === "href" && target === null) walk.response.href = text;
  if (name === "status") setStatus(walk.response, target, statusCode(text));
  if (name === "getetag" && target !== null) target.etag = text;
  if (name === "address-data" && target !== null) target.addressData = text;
  if (name === "propstat" && target !== null) {
    walk.response.propstats.push(target);
    walk.propstat = null;
  }
  if (name === "response") {
    walk.out.push(finish(walk.response));
    walk.response = null;
  }
};

const setStatus = (
  response: ResponseDraft,
  propstat: PropstatDraft | null,
  code: number | null,
): void => {
  if (propstat === null) response.status = code;
  else propstat.status = code;
};

const statusCode = (line: string): number | null =>
  Fn.pipe(
    Str.match(STATUS_CODE)(` ${line}`),
    Option.map((m) => Number(m[1])),
    Option.getOrNull,
  );

const finish = (response: ResponseDraft): DavResponse => {
  const ok = Arr.findFirst(response.propstats, (p) => p.status === 200);
  return Option.match(ok, {
    onNone: () => ({
      href: response.href,
      status: response.status,
      etag: null,
      addressData: null,
      collection: false,
    }),
    onSome: (p) => ({
      href: response.href,
      status: 200,
      etag: p.etag,
      addressData: p.addressData,
      collection: p.collection,
    }),
  });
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
