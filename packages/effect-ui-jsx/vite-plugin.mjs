import { addSegment, GenMapping, setSourceContent, toEncodedMap } from "@jridgewell/gen-mapping";
import { SpanMapKind } from "ts-content-mapper";
import { transformWithOxc } from "vite";
import { transformEtsx } from "./transform.mjs";

function lineStarts(text) {
  const starts = [0];
  for (const match of text.matchAll(/\r\n|[\n\r\u2028\u2029]/g)) {
    starts.push(match.index + match[0].length);
  }
  return starts;
}

function location(starts, offset) {
  let low = 0;
  let high = starts.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (starts[mid] <= offset) low = mid;
    else high = mid;
  }
  return { line: low, column: offset - starts[low] };
}

function buildSourceMap(source, id, result) {
  const map = new GenMapping({ file: id });
  setSourceContent(map, id, source);
  const originalLines = lineStarts(source);
  const generatedLines = lineStarts(result.text);

  for (const [genStart, length, origStart, , kind] of result.mappings ?? []) {
    for (let rel = 0; rel < length; rel++) {
      const genOffset = genStart + rel;
      const gen = location(generatedLines, genOffset);
      if (kind !== SpanMapKind.Verbatim && rel && gen.column) continue;
      const orig = location(originalLines, origStart + (kind === SpanMapKind.Verbatim ? rel : 0));
      addSegment(map, gen.line, gen.column, id, orig.line, orig.column);
    }
    const end = location(generatedLines, genStart + length);
    addSegment(map, end.line, end.column);
  }
  return toEncodedMap(map);
}

/**
 * Compile .etsx files with the same transform as the TS 7.1 content mapper.
 * @returns {import("vite").Plugin}
 */
export function effectUiJsx() {
  const transform = async function (source, id) {
    const [fileName, query = ""] = id.split("?", 2);
    if (!fileName.endsWith(".etsx")) return;
    const params = new URLSearchParams(query);
    if (params.has("raw") || params.has("url")) return;

    const result = transformEtsx(source, {
      fileName,
      positionEncoding: "utf-16",
    });
    const diag = result.diagnostics?.[0];
    if (diag) {
      this.error({ id: fileName, pos: diag.start, message: diag.messageText });
    }

    const compiled = await transformWithOxc(
      result.text,
      fileName,
      { lang: "ts", sourcemap: true },
      buildSourceMap(source, fileName, result),
    );
    for (const warning of compiled.warnings) this.warn(warning);
    return {
      code: compiled.code,
      map: compiled.map,
      moduleType: "js",
    };
  };

  return {
    name: "effect-ui-jsx-mapper",
    enforce: "pre",
    config(config) {
      const extensions = config.resolve?.extensions ?? [
        ".mjs",
        ".js",
        ".mts",
        ".ts",
        ".jsx",
        ".tsx",
        ".json",
      ];
      return {
        resolve: {
          extensions: extensions.includes(".etsx") ? extensions : [...extensions, ".etsx"],
        },
      };
    },
    transform,
  };
}
