/**
 * `@kvitbit/ui-port/commands`: the site-wide command palette's registry, availability rules,
 * bilingual search and record drill-down. Pure; the web shell performs every effect.
 */

export { COMMANDS, commandSpec } from "./catalog";
export { availability, isContextual, memberCan, surfaceOf } from "./context";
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
export {
  commandEntries,
  type PaletteItem,
  type PaletteSources,
  type PaletteWorkspace,
  paletteIndex,
} from "./entries";
export { CORE_OPERATION_COMMANDS } from "./parity";
export {
  buildIndex,
  type EmptySection,
  type Entry,
  emptyView,
  type Group,
  type Hit,
  matches,
  type ParsedQuery,
  parseQuery,
  type Range,
  Recent,
  Recents,
  recentsKey,
  releaseSearchCaches,
  rememberRecent,
  type Scope,
  type SearchIndex,
  type SearchOptions,
  type Section,
  searchPalette,
  toRanges,
} from "./search";
export type {
  Availability,
  CommandGroup,
  CommandId,
  CommandSpec,
  DocumentFacts,
  Execution,
  HttpOperation,
  PaletteContext,
  ParamKind,
  ParamSpec,
  Reach,
  RouteAt,
  RouteBuilder,
  Subject,
  SubjectKind,
  Surface,
} from "./types";
export { SURFACES } from "./types";
