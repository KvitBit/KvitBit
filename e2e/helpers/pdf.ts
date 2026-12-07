import { inflateSync } from "node:zlib";

/**
 * Zero-dependency text extractor for Chromium (Skia) printed PDFs.
 *
 * Handles plain objects with FlateDecode streams, Type0 fonts with a ToUnicode CMap
 * (`beginbfchar` / `beginbfrange`, UTF-16BE destinations) and simple fonts without one, and the
 * `Tj` / `TJ` / `'` / `"` text operators. Object streams, xref streams, encryption and
 * non-Flate filters are out of scope: Skia emits none of them.
 */

export interface PdfText {
  /** Text runs per page, one entry per `BT … ET` block (or per line break inside one). */
  readonly pages: ReadonlyArray<ReadonlyArray<string>>;
  /** Every run of every page, one per line. */
  readonly text: string;
}

interface PdfObject {
  readonly body: string;
  readonly stream: Buffer | undefined;
}

interface FontMap {
  /** Bytes per character code. */
  readonly width: number;
  readonly map: ReadonlyMap<number, string> | undefined;
}

/** One `TJ` array element: a string, or a kerning adjustment in thousandths of an em. */
type ArrayItem = { readonly text: string } | { readonly kern: number };

const OBJECT_HEADER = /(\d+)\s+\d+\s+obj\b/g;
const REFERENCE = /^(\d+)\s+\d+\s+R$/;
const NAME_REFERENCE = /\/([^\s/<>[\]()]+)\s+(\d+)\s+\d+\s+R/g;
const WHITESPACE = /\s/;
const DELIMITER = /[\s()<>[\]/%]/;
const HEX_DIGITS = /^[0-9a-fA-F]*$/;
const HEX_TOKEN = /<([0-9a-fA-F\s]*)>/g;
const RANGE_ENTRY = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]+>|\[[^\]]*\])/g;
const CHAR_ENTRY = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g;
const CMAP_BLOCK = /begin(bfchar|bfrange|codespacerange)([\s\S]*?)end\1/g;
const DEFAULT_CODE_WIDTH = 1;
const SPACE_KERN = -200;
const LENGTH_ENTRY = /\/Length\s+(\d+)(\s+\d+\s+R)?/;
const INTEGER = /^\d+$/;
const REFERENCE_PREFIX = /^\d+\s+\d+\s+R/;
const BARE_TOKEN = /^[^\s/<>[\]()]+/;
const FIRST_HEX = /<([0-9a-fA-F]+)>/;
const OCTAL = /^[0-7]{1,3}/;
const LINE_BREAK = /[\r\n]/;
const OPERATOR = /^[A-Za-z'"*]/;
const PAGE = /\/Type\s*\/Page(?![a-z])/i;
const CATALOG = /\/Type\s*\/Catalog/;
const NBSP_LIKE = /[\s\u00a0\u202f]+/g;

const isPage = (object: PdfObject): boolean => PAGE.test(object.body);

const toLatin1 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("latin1");

/** Collapses every whitespace run, including NBSP and narrow NBSP from Czech number formatting. */
export const normalizeSpaces = (text: string): string => text.replace(NBSP_LIKE, " ").trim();

// ── Object table ─────────────────────────────────────────────────────────────

const readLength = (dict: string, objects: ReadonlyMap<number, PdfObject>): number | undefined => {
  const match = LENGTH_ENTRY.exec(dict);
  if (match?.[1] === undefined) {
    return undefined;
  }
  if (match[2] === undefined) {
    return Number(match[1]);
  }
  const body = objects.get(Number(match[1]))?.body.trim();
  return body !== undefined && INTEGER.test(body) ? Number(body) : undefined;
};

const parseObjects = (pdf: Buffer): Map<number, PdfObject> => {
  const source = toLatin1(pdf);
  const objects = new Map<number, PdfObject>();
  OBJECT_HEADER.lastIndex = 0;
  let header = OBJECT_HEADER.exec(source);
  while (header?.[1] !== undefined) {
    const start = OBJECT_HEADER.lastIndex;
    const streamKeyword = source.indexOf("stream", start);
    const objectEnd = source.indexOf("endobj", start);
    const hasStream = streamKeyword !== -1 && (objectEnd === -1 || streamKeyword < objectEnd);
    let next = objectEnd === -1 ? source.length : objectEnd + "endobj".length;
    if (hasStream) {
      let dataStart = streamKeyword + "stream".length;
      if (source[dataStart] === "\r") {
        dataStart += 1;
      }
      if (source[dataStart] === "\n") {
        dataStart += 1;
      }
      const dict = source.slice(start, streamKeyword);
      const declared = readLength(dict, objects);
      const dataEnd =
        declared !== undefined && source.startsWith("endstream", dataStart + declared + 1)
          ? dataStart + declared
          : source.indexOf("endstream", dataStart);
      const end = dataEnd === -1 ? source.length : dataEnd;
      objects.set(Number(header[1]), { body: dict, stream: pdf.subarray(dataStart, end) });
      next = end;
    } else {
      objects.set(Number(header[1]), {
        body: source.slice(start, objectEnd === -1 ? source.length : objectEnd),
        stream: undefined,
      });
    }
    OBJECT_HEADER.lastIndex = next;
    header = OBJECT_HEADER.exec(source);
  }
  return objects;
};

const streamBytes = (object: PdfObject | undefined): Buffer | undefined => {
  if (object?.stream === undefined) {
    return undefined;
  }
  if (!object.body.includes("/FlateDecode")) {
    return object.stream;
  }
  try {
    return inflateSync(object.stream);
  } catch {
    return undefined;
  }
};

// ── Dictionary values ────────────────────────────────────────────────────────

/** Index just past the bracket that closes the one at `from`, honoring nesting and strings. */
const skipBalanced = (src: string, from: number, open: string, close: string): number => {
  let depth = 0;
  let index = from;
  while (index < src.length) {
    const char = src.charAt(index);
    if (char === "(") {
      index = skipLiteral(src, index);
      continue;
    }
    if (src.startsWith(open, index)) {
      depth += 1;
      index += open.length;
    } else if (src.startsWith(close, index)) {
      depth -= 1;
      index += close.length;
      if (depth === 0) {
        return index;
      }
    } else {
      index += 1;
    }
  }
  return src.length;
};

/** Index just past the literal string that starts at `from` (a `(`). */
const skipLiteral = (src: string, from: number): number => {
  let depth = 0;
  let index = from;
  while (index < src.length) {
    const char = src.charAt(index);
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
    index += 1;
  }
  return src.length;
};

/** Raw text of the value after `/key`: a dict, array, reference or single token. */
const dictValue = (dict: string, key: string): string | undefined => {
  const pattern = new RegExp(`/${key}(?![^\\s/<>[\\]()])\\s*`);
  const found = pattern.exec(dict);
  if (found === null) {
    return undefined;
  }
  const from = found.index + found[0].length;
  if (dict.startsWith("<<", from)) {
    return dict.slice(from, skipBalanced(dict, from, "<<", ">>"));
  }
  if (dict.charAt(from) === "[") {
    return dict.slice(from, skipBalanced(dict, from, "[", "]"));
  }
  const reference = REFERENCE_PREFIX.exec(dict.slice(from));
  if (reference !== null) {
    return reference[0];
  }
  const token = BARE_TOKEN.exec(dict.slice(from));
  return token?.[0] ?? undefined;
};

/** Resolves an indirect reference to the referenced object's body; inline values pass through. */
const resolveValue = (
  raw: string | undefined,
  objects: ReadonlyMap<number, PdfObject>,
): string | undefined => {
  const reference = raw === undefined ? null : REFERENCE.exec(raw.trim());
  if (reference?.[1] === undefined) {
    return raw;
  }
  return objects.get(Number(reference[1]))?.body;
};

const referenceList = (raw: string | undefined): number[] => {
  const numbers: number[] = [];
  for (const match of (raw ?? "").matchAll(/(\d+)\s+\d+\s+R/g)) {
    numbers.push(Number(match[1]));
  }
  return numbers;
};

// ── ToUnicode ────────────────────────────────────────────────────────────────

const utf16FromHex = (hex: string): string => {
  const units: number[] = [];
  for (let index = 0; index + 4 <= hex.length; index += 4) {
    units.push(Number.parseInt(hex.slice(index, index + 4), 16));
  }
  return String.fromCharCode(...units);
};

const addRange = (map: Map<number, string>, entry: RegExpExecArray): void => {
  const [, loHex, hiHex, target] = entry;
  if (loHex === undefined || hiHex === undefined || target === undefined) {
    return;
  }
  const lo = Number.parseInt(loHex, 16);
  const hi = Number.parseInt(hiHex, 16);
  if (target.startsWith("[")) {
    const items = [...target.matchAll(HEX_TOKEN)];
    items.forEach((item, offset) => {
      if (lo + offset <= hi) {
        map.set(lo + offset, utf16FromHex(item[1] ?? ""));
      }
    });
    return;
  }
  const base = target.slice(1, -1);
  const last = Number.parseInt(base.slice(-4), 16);
  const prefix = base.slice(0, -4);
  for (let code = lo; code <= hi; code += 1) {
    const unit = (last + code - lo).toString(16).padStart(4, "0");
    map.set(code, utf16FromHex(prefix + unit));
  }
};

const parseToUnicode = (cmap: string): FontMap => {
  const map = new Map<number, string>();
  let width = DEFAULT_CODE_WIDTH;
  let widthKnown = false;
  for (const block of cmap.matchAll(CMAP_BLOCK)) {
    const [, kind, content = ""] = block;
    if (kind === "codespacerange" && !widthKnown) {
      const first = FIRST_HEX.exec(content);
      width = first?.[1] === undefined ? width : Math.max(1, Math.ceil(first[1].length / 2));
      widthKnown = first !== null;
    } else if (kind === "bfchar") {
      for (const pair of content.matchAll(CHAR_ENTRY)) {
        map.set(Number.parseInt(pair[1] ?? "", 16), utf16FromHex(pair[2] ?? ""));
      }
    } else if (kind === "bfrange") {
      for (const entry of content.matchAll(RANGE_ENTRY)) {
        addRange(map, entry);
      }
    }
  }
  return { width, map };
};

const fontFromObject = (
  font: PdfObject | undefined,
  objects: ReadonlyMap<number, PdfObject>,
): FontMap => {
  const toUnicode = referenceList(
    font === undefined ? undefined : dictValue(font.body, "ToUnicode"),
  )[0];
  const bytes = toUnicode === undefined ? undefined : streamBytes(objects.get(toUnicode));
  return bytes === undefined
    ? { width: DEFAULT_CODE_WIDTH, map: undefined }
    : parseToUnicode(toLatin1(bytes));
};

// ── Content streams ──────────────────────────────────────────────────────────

const decodeLiteral = (body: string): string => {
  let out = "";
  for (let index = 0; index < body.length; index += 1) {
    const char = body.charAt(index);
    if (char !== "\\") {
      out += char;
      continue;
    }
    index += 1;
    const escaped = body.charAt(index);
    const octal = OCTAL.exec(body.slice(index));
    if (octal !== null) {
      out += String.fromCharCode(Number.parseInt(octal[0], 8));
      index += octal[0].length - 1;
    } else if (escaped === "n") {
      out += "\n";
    } else if (escaped === "r") {
      out += "\r";
    } else if (escaped === "t") {
      out += "\t";
    } else if (escaped === "b") {
      out += "\b";
    } else if (escaped === "f") {
      out += "\f";
    } else if (escaped !== "\n" && escaped !== "\r") {
      out += escaped;
    }
  }
  return out;
};

const hexToBinary = (hex: string): string => {
  const clean = hex.replace(/\s+/g, "");
  const even = clean.length % 2 === 0 ? clean : `${clean}0`;
  let out = "";
  for (let index = 0; index < even.length; index += 2) {
    out += String.fromCharCode(Number.parseInt(even.slice(index, index + 2), 16));
  }
  return out;
};

const showBytes = (binary: string, font: FontMap | undefined): string => {
  if (font?.map === undefined) {
    return binary;
  }
  let out = "";
  for (let index = 0; index < binary.length; index += font.width) {
    let code = 0;
    for (let offset = 0; offset < font.width; offset += 1) {
      code = code * 256 + binary.charCodeAt(index + offset);
    }
    out += font.map.get(code) ?? "";
  }
  return out;
};

interface Token {
  readonly kind: "string" | "array" | "name" | "word";
  /** Decoded bytes, name or operator; empty for arrays. */
  readonly text: string;
  /** Elements of a `TJ` array; empty for every other kind. */
  readonly items: ReadonlyArray<ArrayItem>;
  readonly end: number;
}

interface StringToken {
  readonly value: string;
  readonly end: number;
}

const readString = (src: string, from: number): StringToken => {
  if (src.charAt(from) === "(") {
    const end = skipLiteral(src, from);
    return { value: decodeLiteral(src.slice(from + 1, end - 1)), end };
  }
  const end = src.indexOf(">", from);
  const stop = end === -1 ? src.length : end;
  const hex = src.slice(from + 1, stop).replace(/\s+/g, "");
  return { value: HEX_DIGITS.test(hex) ? hexToBinary(hex) : "", end: stop + 1 };
};

const startsString = (src: string, index: number): boolean =>
  src.charAt(index) === "(" || (src.charAt(index) === "<" && src.charAt(index + 1) !== "<");

const readArray = (src: string, from: number): Token => {
  const items: ArrayItem[] = [];
  let index = from + 1;
  while (index < src.length && src.charAt(index) !== "]") {
    if (startsString(src, index)) {
      const token = readString(src, index);
      items.push({ text: token.value });
      index = token.end;
    } else if (WHITESPACE.test(src.charAt(index))) {
      index += 1;
    } else {
      let stop = index;
      while (stop < src.length && !DELIMITER.test(src.charAt(stop))) {
        stop += 1;
      }
      const kern = Number(src.slice(index, stop));
      if (Number.isFinite(kern) && stop > index) {
        items.push({ kern });
      }
      index = Math.max(stop, index + 1);
    }
  }
  return { kind: "array", text: "", items, end: index + 1 };
};

const nextToken = (src: string, from: number): Token | undefined => {
  let index = from;
  while (index < src.length) {
    const char = src.charAt(index);
    if (WHITESPACE.test(char)) {
      index += 1;
    } else if (char === "%") {
      const eol = src.slice(index).search(LINE_BREAK);
      index = eol === -1 ? src.length : index + eol;
    } else {
      break;
    }
  }
  if (index >= src.length) {
    return undefined;
  }
  const char = src.charAt(index);
  if (startsString(src, index)) {
    const token = readString(src, index);
    return { kind: "string", text: token.value, items: [], end: token.end };
  }
  if (char === "[") {
    return readArray(src, index);
  }
  if (char === "<" || char === ">") {
    return { kind: "word", text: src.slice(index, index + 2), items: [], end: index + 2 };
  }
  let stop = index + 1;
  while (stop < src.length && !DELIMITER.test(src.charAt(stop))) {
    stop += 1;
  }
  const text = src.slice(index, stop);
  return char === "/"
    ? { kind: "name", text: text.slice(1), items: [], end: stop }
    : { kind: "word", text, items: [], end: stop };
};

const kernedText = (items: ReadonlyArray<ArrayItem>, font: FontMap | undefined): string =>
  items
    .map((item) => {
      if ("text" in item) {
        return showBytes(item.text, font);
      }
      return item.kern <= SPACE_KERN ? " " : "";
    })
    .join("");

const asText = (operand: Token | undefined): string => operand?.text ?? "";

class TextState {
  readonly runs: string[] = [];
  #line = "";
  #font: FontMap | undefined;
  readonly #fonts: ReadonlyMap<string, FontMap>;

  constructor(fonts: ReadonlyMap<string, FontMap>) {
    this.#fonts = fonts;
  }

  flush(): void {
    const line = this.#line.trim();
    if (line !== "") {
      this.runs.push(line);
    }
    this.#line = "";
  }

  apply(operator: string, operands: ReadonlyArray<Token>): void {
    const last = operands.at(-1);
    switch (operator) {
      case "BT":
      case "ET":
      case "T*":
        this.flush();
        break;
      case "Tf":
        this.#font = this.#fonts.get(asText(operands.at(-2)));
        break;
      case "Td":
      case "TD":
        if (Number(asText(last)) !== 0) {
          this.flush();
        }
        break;
      case "Tj":
        this.#line += showBytes(asText(last), this.#font);
        break;
      case "TJ":
        this.#line += kernedText(last?.items ?? [], this.#font);
        break;
      case "'":
      case '"':
        this.flush();
        this.#line += showBytes(asText(last), this.#font);
        break;
      default:
        break;
    }
  }
}

const extractContentRuns = (content: string, fonts: ReadonlyMap<string, FontMap>): string[] => {
  const state = new TextState(fonts);
  let operands: Token[] = [];
  let index = 0;
  let token = nextToken(content, index);
  while (token !== undefined) {
    index = token.end;
    const word = token.kind === "word" ? token.text : "";
    if (OPERATOR.test(word)) {
      if (word === "BI") {
        const inlineEnd = content.indexOf("EI", index);
        index = inlineEnd === -1 ? content.length : inlineEnd + 2;
      } else {
        state.apply(word, operands);
      }
      operands = [];
    } else {
      operands.push(token);
    }
    token = nextToken(content, index);
  }
  state.flush();
  return state.runs;
};

// ── Page tree ────────────────────────────────────────────────────────────────

interface PageNode {
  readonly object: PdfObject;
  readonly resources: string | undefined;
}

const collectPages = (
  objects: ReadonlyMap<number, PdfObject>,
  id: number,
  inherited: string | undefined,
  seen: Set<number>,
): PageNode[] => {
  const object = objects.get(id);
  if (object === undefined || seen.has(id)) {
    return [];
  }
  seen.add(id);
  const resources = resolveValue(dictValue(object.body, "Resources"), objects) ?? inherited;
  const kids = dictValue(object.body, "Kids");
  if (kids !== undefined) {
    return referenceList(kids).flatMap((kid) => collectPages(objects, kid, resources, seen));
  }
  return isPage(object) ? [{ object, resources }] : [];
};

const findPages = (objects: ReadonlyMap<number, PdfObject>): PageNode[] => {
  for (const object of objects.values()) {
    if (CATALOG.test(object.body)) {
      const root = referenceList(dictValue(object.body, "Pages"))[0];
      const pages = root === undefined ? [] : collectPages(objects, root, undefined, new Set());
      if (pages.length > 0) {
        return pages;
      }
    }
  }
  // No usable page tree: fall back to every /Page object in file order.
  return [...objects.values()].filter(isPage).map((object) => ({
    object,
    resources: resolveValue(dictValue(object.body, "Resources"), objects),
  }));
};

const fontsFor = (
  resources: string | undefined,
  objects: ReadonlyMap<number, PdfObject>,
  cache: Map<number, FontMap>,
): Map<string, FontMap> => {
  const fonts = new Map<string, FontMap>();
  const fontDict =
    resources === undefined ? undefined : resolveValue(dictValue(resources, "Font"), objects);
  for (const entry of (fontDict ?? "").matchAll(NAME_REFERENCE)) {
    const name = entry[1];
    const id = Number(entry[2]);
    if (name === undefined) {
      continue;
    }
    const font = cache.get(id) ?? fontFromObject(objects.get(id), objects);
    cache.set(id, font);
    fonts.set(name, font);
  }
  return fonts;
};

const pageContent = (page: PageNode, objects: ReadonlyMap<number, PdfObject>): string => {
  const contents = dictValue(page.object.body, "Contents");
  const parts = referenceList(contents).map((id) => streamBytes(objects.get(id)));
  return parts.map((bytes) => (bytes === undefined ? "" : toLatin1(bytes))).join("\n");
};

/** Extracts the text runs of every page of a Chromium-printed PDF. */
export const extractPdfText = (pdf: Uint8Array): PdfText => {
  const buffer = Buffer.from(pdf);
  if (!toLatin1(buffer.subarray(0, 8)).startsWith("%PDF-")) {
    throw new Error("extractPdfText: input does not start with %PDF-");
  }
  const objects = parseObjects(buffer);
  const fontCache = new Map<number, FontMap>();
  const pages = findPages(objects).map((page) =>
    extractContentRuns(pageContent(page, objects), fontsFor(page.resources, objects, fontCache)),
  );
  return { pages, text: pages.flat().join("\n") };
};
