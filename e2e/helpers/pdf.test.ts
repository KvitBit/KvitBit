import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import {
  makeChromiumPdfEngine,
  PdfEngine,
  renderDocumentPdf,
} from "../../packages/adapters/src/pdf";
import { czkModel, eurModel } from "../../packages/adapters/test/pdf/fixtures";
import { extractPdfText, normalizeSpaces } from "./pdf";

const hex4 = (value: number): string => value.toString(16).padStart(4, "0");
const utf16Hex = (text: string): string =>
  Array.from({ length: text.length }, (_, index) => hex4(text.charCodeAt(index))).join("");

// ── Synthetic PDF fixtures ───────────────────────────────────────────────────

const BFCHAR_CHAR = /^(?:[^0-9ŽŠČ]|ﬁ|😀)$/u;
const LETTERS = "NÁVRHávrhPříišžluťoučkýůňQRtb-: ";
const GLYPHS = new Map<string, number>([
  ...Array.from(new Set(LETTERS), (char, index): [string, number] => [char, index + 1]),
  ...Array.from("0123456789", (char, index): [string, number] => [char, 0x100 + index]),
  ...Array.from("ŽŠČ", (char, index): [string, number] => [char, 0x200 + index]),
  ["ﬁ", 0x300],
  ["😀", 0x301],
]);

/** Hex string operand that shows `text` through the Type0 font built by `CMAP_TYPE0`. */
const glyphs = (text: string): string =>
  `<${Array.from(text, (char) => hex4(GLYPHS.get(char) ?? 0)).join("")}>`;

const bfchar = (entries: ReadonlyArray<readonly [number, string]>): string =>
  `${entries.length} beginbfchar\n${entries
    .map(([code, text]) => `<${hex4(code)}> <${utf16Hex(text)}>`)
    .join("\n")}\nendbfchar`;

const cmap = (codespace: string, body: ReadonlyArray<string>): string =>
  [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CMapName /Adobe-Identity-UCS def",
    `1 begincodespacerange\n${codespace}\nendcodespacerange`,
    ...body,
    "endcmap",
    "end",
    "end",
  ].join("\n");

const CMAP_TYPE0 = cmap("<0000> <FFFF>", [
  bfchar(
    [...GLYPHS]
      .filter(([char]) => BFCHAR_CHAR.test(char))
      .map(([char, code]): [number, string] => [code, char === "ﬁ" ? "fi" : char]),
  ),
  "1 beginbfrange\n<0100> <0109> <0030>\nendbfrange",
  "1 beginbfrange\n<0200> <0202> [<017D> <0160> <010C>]\nendbfrange",
]);

const CMAP_BYTE = cmap("<00> <FF>", ["1 beginbfchar\n<41> <017D>\nendbfchar"]);

const latin1 = (text: string): Buffer => Buffer.from(text, "latin1");

const pdfObject = (id: number, dict: string, stream?: Buffer): Buffer =>
  stream === undefined
    ? latin1(`${id} 0 obj\n<<${dict}>>\nendobj\n`)
    : Buffer.concat([
        latin1(`${id} 0 obj\n<<${dict}/Length ${stream.length}>>\nstream\n`),
        stream,
        latin1("\nendstream\nendobj\n"),
      ]);

/** Assembles objects into a PDF. The extractor scans objects, so no xref table is needed. */
const buildPdf = (objects: ReadonlyArray<Buffer>): Uint8Array =>
  new Uint8Array(Buffer.concat([latin1("%PDF-1.4\n%\xd3\xeb\xe9\xe1\n"), ...objects]));

const flate = (text: string): Buffer => deflateSync(Buffer.from(text, "utf8"));

const PAGE_ONE = [
  "q 1 0 0 1 0 0 cm 0 0 10 10 re f Q",
  `BT /F1 12 Tf 10 10 Td ${glyphs("Návrh")} Tj ET`,
  `BT /F1 12 Tf [${glyphs("Př")} -20 ${glyphs("íliš")} -300 ${glyphs("žluťoučký")}] TJ ET`,
  `BT /F1 12 Tf ${glyphs("kůň ﬁ 😀")} Tj 0 -14 Td ${glyphs("NÁVRH 0042")} Tj ET`,
  `BT /F1 12 Tf ${glyphs("0123456789")} Tj <0200> Tj <0201> Tj <0202> Tj ET`,
].join("\n");

const syntheticPdf = (): Uint8Array =>
  buildPdf([
    pdfObject(1, "/Type /Catalog /Pages 2 0 R"),
    pdfObject(
      2,
      "/Type /Pages /Count 2 /Kids [3 0 R 4 0 R] /Resources << /Font << /F1 5 0 R /F2 6 0 R /F3 7 0 R >> >>",
    ),
    pdfObject(3, "/Type /Page /Parent 2 0 R /Contents 8 0 R"),
    pdfObject(4, "/Type /Page /Parent 2 0 R /Contents [9 0 R 10 0 R]"),
    pdfObject(5, "/Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 11 0 R"),
    pdfObject(6, "/Type /Font /Subtype /Type1 /BaseFont /Helvetica"),
    pdfObject(7, "/Type /Font /Subtype /TrueType /ToUnicode 12 0 R"),
    pdfObject(8, "/Filter /FlateDecode", flate(PAGE_ONE)),
    pdfObject(
      9,
      "",
      latin1("BT /F2 12 Tf (Ahoj \\(svete\\) \\101\\102) Tj ET\nBT /F3 12 Tf <41> Tj ET"),
    ),
    pdfObject(10, "", latin1("BT /F2 12 Tf [(Pa) -50 (ge) -400 (x)] TJ T* (two) ' ET")),
    pdfObject(11, "/Filter /FlateDecode", flate(CMAP_TYPE0)),
    pdfObject(12, "", latin1(CMAP_BYTE)),
  ]);

describe("extractPdfText (synthetic Flate + ToUnicode fixtures)", () => {
  test("recovers Czech diacritics, ligatures and surrogate pairs through Tj and TJ", () => {
    const [first] = extractPdfText(syntheticPdf()).pages;
    expect(first).toEqual([
      "Návrh",
      "Příliš žluťoučký",
      "kůň fi 😀",
      "NÁVRH 0042",
      "0123456789ŽŠČ",
    ]);
  });

  test("decodes bfchar, increasing bfrange and array-form bfrange entries", () => {
    const { text } = extractPdfText(syntheticPdf());
    expect(text).toContain("0042");
    expect(text).toContain("0123456789");
    expect(text).toContain("ŽŠČ");
  });

  test("reads simple fonts, one-byte CMaps, inherited resources and split content streams", () => {
    const pages = extractPdfText(syntheticPdf()).pages;
    expect(pages[1]).toEqual(["Ahoj (svete) AB", "Ž", "Page x", "two"]);
  });

  test("reports pages in page-tree order", () => {
    expect(extractPdfText(syntheticPdf()).pages).toHaveLength(2);
  });

  test("skips streams it cannot inflate instead of throwing", () => {
    const pdf = buildPdf([
      pdfObject(1, "/Type /Catalog /Pages 2 0 R"),
      pdfObject(2, "/Type /Pages /Count 1 /Kids [3 0 R]"),
      pdfObject(3, "/Type /Page /Parent 2 0 R /Contents 4 0 R"),
      pdfObject(4, "/Filter /FlateDecode", latin1("not a zlib stream")),
    ]);
    expect(extractPdfText(pdf).pages).toEqual([[]]);
  });

  test("rejects input that is not a PDF", () => {
    expect(() => extractPdfText(new TextEncoder().encode("hello"))).toThrow("%PDF-");
  });
});

describe("normalizeSpaces", () => {
  test("collapses NBSP, narrow NBSP and newlines from Czech number formatting", () => {
    expect(normalizeSpaces("48\u00a0500,00\u202fKč\nCelkem  ")).toBe("48 500,00 Kč Celkem");
  });
});

// ── Chromium-printed KvitBit documents ───────────────────────────────────────

/** KVITBIT_CHROMIUM_PATH / CHROMIUM_PATH, then a system Chromium or Chrome, then playwright's cache. */
const findChromium = async (): Promise<string | null> => {
  for (const name of ["KVITBIT_CHROMIUM_PATH", "CHROMIUM_PATH"]) {
    const fromEnv = Config.String(name).pipe(Config.option, Effect.runSync);
    if (
      Option.isSome(fromEnv) &&
      fromEnv.value !== "" &&
      (await Bun.file(fromEnv.value).exists())
    ) {
      return fromEnv.value;
    }
  }
  for (const name of ["chromium", "chromium-browser", "google-chrome"]) {
    const found = Bun.which(name);
    if (found !== null) {
      return found;
    }
  }
  try {
    const { chromium } = await import("@playwright/test");
    const cached = chromium.executablePath();
    return (await Bun.file(cached).exists()) ? cached : null;
  } catch {
    return null;
  }
};

const chromiumPath = await findChromium();
if (chromiumPath === null) {
  process.stderr.write(
    "[e2e pdf] Chromium test skipped: no KVITBIT_CHROMIUM_PATH, CHROMIUM_PATH, system browser or playwright cache\n",
  );
}

describe.skipIf(chromiumPath === null)("extractPdfText (Chromium-printed KvitBit PDFs)", () => {
  test("recovers watermark, VAT rows, invoice number, CNB line and QR captions", async () => {
    const program = Effect.gen(function* () {
      const engine = yield* makeChromiumPdfEngine({ executablePath: chromiumPath ?? "" });
      const layer = Layer.succeed(PdfEngine, engine);
      const draft = yield* renderDocumentPdf(
        { ...czkModel(), status: "draft", number: null },
        "classic",
        "cs",
      ).pipe(Effect.provide(layer));
      const eur = yield* renderDocumentPdf(eurModel(), "modern_minimal", "en").pipe(
        Effect.provide(layer),
      );
      return { draft, eur };
    });
    const { draft, eur } = await program.pipe(Effect.scoped, Effect.runPromise);

    const draftText = normalizeSpaces(extractPdfText(draft).text);
    expect(draftText).toContain("NÁVRH");
    expect(draftText).toContain("QR Platba");
    expect(draftText).toContain("21 % 42 000,00 Kč 8 820,00 Kč 50 820,00 Kč");
    expect(draftText).toContain("12 % 6 500,00 Kč 780,00 Kč 7 280,00 Kč");

    const eurText = normalizeSpaces(extractPdfText(eur).text);
    expect(eurText).toContain("2026-0042");
    expect(eurText).toContain("EPC QR (SEPA)");
    expect(eurText).toContain("CNB fixing of 02 Nov 2026: 1 EUR = 25.240 CZK");
    expect(eurText).not.toContain("DRAFT");
  }, 60_000);
});
