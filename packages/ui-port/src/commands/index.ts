/**
 * `@kvitbit/ui-port/commands`: the site-wide command palette's registry, availability rules,
 * bilingual search and record drill-down. Pure; the web shell performs every effect.
 */

export { COMMANDS, commandSpec } from "./catalog";
export { availability, isContextual, surfaceOf } from "./context";
export {
  COMMAND_COPY,
  COMMAND_IDS,
  commandCopy,
  fallbackCopyLocales,
  PALETTE_TEXT,
  type PaletteTextKey,
  paletteText,
} from "./copy";
export {
  type PaletteRecord,
  type RecordAction,
  recordActions,
  recordEntries,
} from "./entity-actions";
export { commandEntries, type PaletteItem, type PaletteWorkspace, paletteIndex } from "./entries";
export { CORE_OPERATION_COMMANDS } from "./parity";
export {
  buildIndex,
  type EmptySection,
  type Entry,
  emptyView,
  type Group,
  type Hit,
  matches,
  parseQuery,
  type Range,
  Recent,
  Recents,
  recentsKey,
  releaseSearchCaches,
  rememberRecent,
  type SearchIndex,
  type Section,
  searchPalette,
  toRanges,
} from "./search";
export type {
  CommandId,
  CommandSpec,
  DocumentFacts,
  PaletteContext,
  RouteAt,
  Subject,
  SubjectKind,
} from "./types";
