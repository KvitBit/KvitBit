import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";
import {
  LOADER_GRID_HEIGHT,
  LOADER_GRID_WIDTH,
  type LoaderFrame,
  type LoaderUnitFrame,
  loaderMasters,
  type MarkMaster,
  markMasters,
} from "../src/index";

// Independent coverage model of the loader SVG (`loaderSvg`, mobile `AnimatedPushFuseMark`) and
// the static mark paths, sampled at pixel centres of the 348×256 grid. Same-ink shapes composite
// as 1 - Π(1 - a), so equal coverage means the same picture.

type Point = readonly [number, number];
type Polygon = readonly Point[];

const PATH_TOKEN = /[MHVLZ]|-?\d+(?:\.\d+)?/g;
const COMMAND = /[MHVLZ]/;

const tokenize = (d: string): readonly string[] =>
  Option.getOrElse(Str.match(PATH_TOKEN)(d), () => []);

/** Absolute `M/H/V/L/Z` path data (all the mark uses) to a polygon. */
const parsePolygon = (d: string): Polygon => {
  const points: Point[] = [];
  let cmd = "M";
  let x = 0;
  let y = 0;
  const tokens = tokenize(d);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    if (COMMAND.test(token)) {
      cmd = token;
      continue;
    }
    if (cmd === "H") x = Number(token);
    else if (cmd === "V") y = Number(token);
    else {
      x = Number(token);
      i += 1;
      y = Number(tokens[i]);
    }
    points.push([x, y]);
  }
  return points;
};

const masterPolygons = (master: MarkMaster) => ({
  chevron: parsePolygon(loaderMasters[master].chevron),
  mark: Arr.map(markMasters[master].paths, parsePolygon),
});
const polygons = { light: masterPolygons("light"), dark: masterPolygons("dark") } as const;

const edges = (polygon: Polygon): readonly (readonly [Point, Point])[] =>
  Arr.map(polygon, (p, i) => [p, polygon[(i + 1) % polygon.length] ?? p] as const);

const contains = (polygon: Polygon, [px, py]: Point): boolean =>
  Arr.reduce(edges(polygon), false, (inside, [[x1, y1], [x2, y2]]) =>
    y1 > py !== y2 > py && px < x1 + ((py - y1) * (x2 - x1)) / (y2 - y1) ? !inside : inside,
  );

const segmentDistance = ([px, py]: Point, [[x1, y1], [x2, y2]]: readonly [Point, Point]) => {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const t = Math.min(1, Math.max(0, ((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
};

/** Fill plus a stroke of half-width `half` (round joins: a subset of the SVG miter stroke). */
const strokedContains = (polygon: Polygon, half: number, point: Point): boolean =>
  contains(polygon, point) || Arr.some(edges(polygon), (e) => segmentDistance(point, e) <= half);

const inRect = ([px, py]: Point, x: number, y: number, w: number, h: number): boolean =>
  px >= x && px <= x + w && py >= y && py <= y + h;

/** `kv-fade`: opaque to 65% of the runway from x=128, transparent from 86%. */
const fade = (x: number): number => {
  const t = (x - 128) / (LOADER_GRID_WIDTH - 128);
  if (t < 0 || t > 1) return 0;
  if (t <= 0.65) return 1;
  if (t >= 0.86) return 0;
  return 1 - (t - 0.65) / 0.21;
};

const stemCoverage = (master: MarkMaster, frame: LoaderFrame, [x, y]: Point): number => {
  const m = loaderMasters[master];
  const local: Point = [x - frame.stemRecoilX, y];
  if (!inRect(local, m.stemX, 32, 48, 192)) return 0;
  const divotX = m.stemRight - 7;
  const masked =
    Arr.some(frame.divots, (d) => inRect(local, divotX + d.x, 92 + d.y, 28, 44)) ||
    Arr.some(frame.notches, (n) => inRect(local, m.notchX + n.x, 92 + n.y, 42, 44));
  return masked ? 0 : 1;
};

const unitCovers = (bitX: number, unit: LoaderUnitFrame, point: Point): boolean =>
  inRect(point, bitX + 21 + unit.rideX + unit.half1X, 106, 23, 44) ||
  inRect(point, bitX + unit.rideX + unit.half2X, 106, 23, 44);

/** Coverage of the masked conveyor group; `only` restricts it to one unit. */
export const unitsCoverage = ({
  master,
  frame,
  point,
  only,
}: {
  readonly master: MarkMaster;
  readonly frame: LoaderFrame;
  readonly point: Point;
  readonly only?: number;
}): number => {
  const m = loaderMasters[master];
  const covered = Arr.some(
    frame.units,
    (unit, i) => (only === undefined || only === i) && unitCovers(m.bitX, unit, point),
  );
  if (!covered) return 0;
  const black = strokedContains(polygons[master].chevron, m.gap, [
    point[0] - frame.chevronX,
    point[1],
  ]);
  return black ? 0 : fade(point[0]);
};

const loaderCoverage = (master: MarkMaster, frame: LoaderFrame, point: Point): number => {
  const chevron = contains(polygons[master].chevron, [point[0] - frame.chevronX, point[1]]) ? 1 : 0;
  const parts = [
    stemCoverage(master, frame, point),
    chevron,
    unitsCoverage({ master, frame, point }),
  ];
  return 1 - Arr.reduce(parts, 1, (keep, a) => keep * (1 - a));
};

const markCoverage = (master: MarkMaster, point: Point): number =>
  Arr.some(polygons[master].mark, (polygon) => contains(polygon, point)) ? 1 : 0;

export const pixelCentres: readonly Point[] = Arr.flatMap(
  Arr.makeBy(LOADER_GRID_HEIGHT, (y) => y + 0.5),
  (y) => Arr.makeBy(LOADER_GRID_WIDTH, (x): Point => [x + 0.5, y]),
);

/** Pixel centres where the loader frame and the static mark differ in coverage. */
export const differingPixels = ({
  master,
  frame,
}: {
  readonly master: MarkMaster;
  readonly frame: LoaderFrame;
}): readonly Point[] =>
  Arr.filter(
    pixelCentres,
    (point) => Math.abs(loaderCoverage(master, frame, point) - markCoverage(master, point)) > 1e-9,
  );
