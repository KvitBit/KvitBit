/**
 * Numbering module: Numbering Series storage, number allocation (S3) and overrides (D4).
 * Core-internal (no domain tag): `Workspaces` and `Documents` call `NumberingSeries`.
 */

export {
  DEFAULT_PER_KIND,
  NumberingSeriesRepo,
  NumberingSeriesTable,
  SeriesRow,
} from "./repo";
export type { Allocation, ConfigureSeriesInput, NumberingSeriesService } from "./service";
export {
  DEFAULT_SERIES_NAMES,
  DEFAULT_SERIES_PATTERNS,
  NumberingSeries,
  NumberingSeriesLive,
} from "./service";
