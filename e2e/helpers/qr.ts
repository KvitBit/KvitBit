import jsQR from "jsqr";

/**
 * Decodes the payment QR codes KvitBit renders as SVG: the web `/i/<token>` share page (an
 * `<img src="data:image/svg+xml,…">` of one `<rect>` per dark module) and the adapter
 * `toSvg` output used in PDFs (one `<path>` of `M x y h w v1 h-w z` module runs).
 *
 * The SVG is rasterized and handed to jsQR. There is no DOM parsing, so the helper runs
 * unchanged under Node (Playwright) and Bun.
 */

const SCALE = 4;
const DATA_URL = /^data:image\/svg\+xml(;[^,]*)?,/i;
const VIEW_BOX = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)\s*["']/i;
const RECT = /<rect\b([^>]*?)\/?>/gi;
const PATH = /<path\b([^>]*?)\/?>/gi;
const PATH_COMMAND = /([MmHhVvLlZz])([^MmHhVvLlZz]*)/g;
const PAINT_NONE = new Set(["white", "#fff", "#ffffff", "none", "transparent"]);

interface Cell {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const attribute = (attributes: string, name: string): string | undefined =>
  new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
    .exec(attributes)
    ?.slice(1)
    .find((value) => value !== undefined);

const numberAttribute = (attributes: string, name: string, fallback: number): number => {
  const raw = attribute(attributes, name);
  const value = raw === undefined ? fallback : Number(raw);
  return Number.isFinite(value) ? value : fallback;
};

/** True for the white background rectangle; dark modules carry no fill or an inherited one. */
const isBackground = (attributes: string): boolean =>
  PAINT_NONE.has(attribute(attributes, "fill")?.trim().toLowerCase() ?? "");

/** Rectangles of the web format: `<rect x y width="1" height="1"/>` per dark module. */
const rectCells = (svg: string): Cell[] =>
  [...svg.matchAll(RECT)].flatMap(([, attributes = ""]) =>
    isBackground(attributes)
      ? []
      : [
          {
            x: numberAttribute(attributes, "x", 0),
            y: numberAttribute(attributes, "y", 0),
            width: numberAttribute(attributes, "width", 0),
            height: numberAttribute(attributes, "height", 0),
          },
        ],
  );

const subpathCell = (points: ReadonlyArray<readonly [number, number]>): Cell[] => {
  if (points.length < 3) {
    return [];
  }
  const xs = points.map(([px]) => px);
  const ys = points.map(([, py]) => py);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return [{ x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top }];
};

/** Axis-aligned rectangles from `M/H/V/L/Z` subpaths (absolute and relative). */
const pathCells = (d: string): Cell[] => {
  const cells: Cell[] = [];
  let points: Array<readonly [number, number]> = [];
  let x = 0;
  let y = 0;
  const close = () => {
    cells.push(...subpathCell(points));
    points = [];
  };
  for (const [, command = "", args = ""] of d.matchAll(PATH_COMMAND)) {
    const values = (args.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []).map(Number);
    const relative = command === command.toLowerCase();
    const upper = command.toUpperCase();
    if (upper === "Z") {
      close();
    } else if (upper === "M" || upper === "L") {
      if (upper === "M") {
        close();
      }
      x = (relative ? x : 0) + (values[0] ?? 0);
      y = (relative ? y : 0) + (values[1] ?? 0);
      points.push([x, y]);
    } else if (upper === "H") {
      x = (relative ? x : 0) + (values[0] ?? 0);
      points.push([x, y]);
    } else {
      y = (relative ? y : 0) + (values[0] ?? 0);
      points.push([x, y]);
    }
  }
  close();
  return cells;
};

/** Rectangles of the adapter format: a single `<path d="M… h… v1 h-… z">` of module runs. */
const pathModuleCells = (svg: string): Cell[] =>
  [...svg.matchAll(PATH)].flatMap(([, attributes = ""]) => {
    const d = attribute(attributes, "d");
    return d === undefined || isBackground(attributes) ? [] : pathCells(d);
  });

const decodeDataUrl = (url: string): string => {
  const header = DATA_URL.exec(url);
  if (header === null) {
    return url;
  }
  const body = url.slice(header[0].length);
  return header[1]?.toLowerCase().includes("base64") === true
    ? Buffer.from(body, "base64").toString("utf8")
    : decodeURIComponent(body);
};

const rasterize = (svg: string): { pixels: Uint8ClampedArray; size: number } | undefined => {
  const cells = [...rectCells(svg), ...pathModuleCells(svg)].filter(
    (cell) => cell.width > 0 && cell.height > 0,
  );
  if (cells.length === 0) {
    return undefined;
  }
  const box = VIEW_BOX.exec(svg);
  const modules = box?.[1] === undefined ? undefined : Math.ceil(Number(box[1]));
  const extent = Math.ceil(
    Math.max(...cells.map((cell) => Math.max(cell.x + cell.width, cell.y + cell.height))),
  );
  const size = (modules ?? extent + 4) * SCALE;
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255);
  for (const cell of cells) {
    const top = Math.round(cell.y * SCALE);
    const left = Math.round(cell.x * SCALE);
    const bottom = Math.min(size, Math.round((cell.y + cell.height) * SCALE));
    const right = Math.min(size, Math.round((cell.x + cell.width) * SCALE));
    for (let row = top; row < bottom; row += 1) {
      for (let col = left; col < right; col += 1) {
        pixels.fill(0, (row * size + col) * 4, (row * size + col) * 4 + 3);
      }
    }
  }
  return { pixels, size };
};

/**
 * Decodes a QR code from a `data:image/svg+xml,…` URL (percent-encoded or base64) or a raw SVG
 * string and returns its text payload. Returns `null` when the symbol is present but unreadable;
 * throws when the input holds no QR modules at all.
 */
export const decodeQrSvg = (input: string): string | null => {
  const raster = rasterize(decodeDataUrl(input.trim()));
  if (raster === undefined) {
    throw new Error("decodeQrSvg: input contains no <rect> or <path> QR modules");
  }
  return jsQR(raster.pixels, raster.size, raster.size)?.data ?? null;
};

/** Fields of a SPAYD (QR Platba) payload; `*` and `%` arrive percent-escaped. */
export interface SpaydPayload {
  readonly version: string;
  readonly fields: Readonly<Record<string, string>>;
}

const unescapeSpayd = (value: string): string => value.replace(/%2A/gi, "*").replace(/%25/g, "%");

export const parseSpayd = (payload: string): SpaydPayload => {
  const [tag, version = "", ...rest] = payload.split("*");
  if (tag !== "SPD") {
    throw new Error(
      `parseSpayd: expected an SPD header, got ${JSON.stringify(payload.slice(0, 12))}`,
    );
  }
  const fields: Record<string, string> = {};
  for (const part of rest) {
    const colon = part.indexOf(":");
    if (colon > 0) {
      fields[part.slice(0, colon)] = unescapeSpayd(part.slice(colon + 1));
    }
  }
  return { version, fields };
};

/** Fields of an EPC069-12 (SEPA credit transfer) payload. */
export interface EpcPayload {
  readonly version: string;
  readonly bic: string;
  readonly name: string;
  readonly iban: string;
  readonly currency: string;
  readonly amount: string;
  readonly reference: string;
  readonly text: string;
}

export const parseEpc = (payload: string): EpcPayload => {
  const lines = payload.split("\n");
  if (lines[0] !== "BCD" || lines[3] !== "SCT") {
    throw new Error(
      `parseEpc: expected a BCD/SCT header, got ${JSON.stringify(lines.slice(0, 4))}`,
    );
  }
  const money = lines[7] ?? "";
  return {
    version: lines[1] ?? "",
    bic: lines[4] ?? "",
    name: lines[5] ?? "",
    iban: lines[6] ?? "",
    currency: money.slice(0, 3),
    amount: money.slice(3),
    reference: lines[9] ?? "",
    text: lines[10] ?? "",
  };
};
