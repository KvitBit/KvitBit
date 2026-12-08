/**
 * What the open palette lists, derived from the Model: grouped rows with one flat index for the
 * selection. The update and the view call it with the same Model, so Enter acts on the row the
 * user sees. The fuzzysort index is rebuilt only when its sources change (single-entry memo,
 * dropped on close with `releaseRows`).
 */

import {
  commandCopy,
  copyLocale,
  type EmptySection,
  type Hit,
  type PaletteContext,
  type PaletteItem,
  type PaletteRecord,
  type PaletteTextKey,
  type PaletteWorkspace,
  paletteIndex,
  paletteText,
  parseQuery,
  type Range,
  type RecordAction,
  recordActions,
  recordEntries,
  type SearchIndex,
  type Section,
  type Subject,
  searchPalette,
} from "@kvitbit/ui-port/commands";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Str from "effect/String";

import type { Model } from "../root";
import { paletteContext, paletteWorkspaces, routeRecordKey, routeSubject } from "./context";
import type { PaletteSnapshot, RecordFocus } from "./schema";

export type RowItem =
  | { readonly _tag: "Item"; readonly item: PaletteItem }
  | { readonly _tag: "Action"; readonly action: RecordAction; readonly subject: Subject }
  | { readonly _tag: "Workspace"; readonly workspace: PaletteWorkspace };

export type Badge = "offline" | "pending" | "archived" | null;

export interface Row {
  readonly key: string;
  readonly index: number;
  readonly title: string;
  readonly detail: string;
  readonly titleRanges: ReadonlyArray<Range>;
  readonly detailRanges: ReadonlyArray<Range>;
  readonly badge: Badge;
  readonly item: RowItem;
}

export interface RowGroup {
  readonly key: string;
  readonly heading: string;
  readonly rows: ReadonlyArray<Row>;
}

export interface PaletteRows {
  readonly context: PaletteContext;
  readonly groups: ReadonlyArray<RowGroup>;
  readonly rows: ReadonlyArray<Row>;
}

/** Hits per group: a short list keeps the arrow keys useful. */
const GROUP_LIMIT = 8;

// --- Index (memoized on its sources) -------------------------------------------------------------

interface Indexed {
  readonly context: PaletteContext;
  readonly index: SearchIndex<PaletteItem>;
}

let memo: { readonly keys: ReadonlyArray<unknown>; readonly value: Indexed } | null = null;

const sameKeys = (a: ReadonlyArray<unknown>, b: ReadonlyArray<unknown>): boolean =>
  a.length === b.length && Arr.every(a, (key, i) => key === b[i]);

/** Drops the memoized index (the palette closed). */
export const releaseRows = (): void => {
  memo = null;
};

/** The device's rows plus the server's, while the server's answer the current query. */
const merged = (model: Model): PaletteSnapshot | null => {
  const { snapshot, remote, query } = model.palette;
  if (snapshot === null) return null;
  if (remote.query !== parseQuery(query).text) return snapshot;
  return {
    ...snapshot,
    contacts: [...snapshot.contacts, ...remote.contacts],
    documents: [...snapshot.documents, ...remote.documents],
    priceListItems: [...snapshot.priceListItems, ...remote.priceListItems],
  };
};

/** The title of the record a command acts on (shown by its confirmation), when known. */
export const subjectTitle = ({
  model,
  subject,
}: {
  readonly model: Model;
  readonly subject: Subject | null;
}): string | null => {
  if (subject === null) return null;
  const key = `${subject.kind}:${subject.id}`;
  const focus = model.palette.record;
  if (focus?.key === key) return focus.title;
  const snapshot = merged(model);
  if (snapshot === null) return null;
  const copy = copyLocale(model.prefs.locale);
  return Option.getOrNull(
    Option.map(
      Arr.findFirst(recordEntries(snapshot, { copy, focus: null }), (e) => e.key === key),
      (e) => e.title,
    ),
  );
};

/** The selected row's index within `count` rows (a shorter list keeps it in range). */
export const clampSelected = ({
  selected,
  count,
}: {
  readonly selected: number;
  readonly count: number;
}): number => Math.max(0, Math.min(selected, count - 1));

/** The page's record: from the device's rows (for document facts), else from the route. */
const pageSubject = (model: Model, snapshot: PaletteSnapshot | null): Subject | null => {
  const key = routeRecordKey(model.route);
  if (key !== null && snapshot !== null) {
    const copy = copyLocale(model.prefs.locale);
    const found = Arr.findFirst(
      recordEntries(snapshot, { copy, focus: null }),
      (e) => e.key === key,
    );
    if (found._tag === "Some" && found.value.value._tag === "Confirmed")
      return found.value.value.subject;
  }
  return routeSubject(model.route);
};

const buildIndexed = (model: Model): Indexed => {
  const snapshot = merged(model);
  const context = paletteContext({ model, subject: pageSubject(model, snapshot) });
  const workspaces = paletteWorkspaces(model);
  return { context, index: paletteIndex({ context, snapshot, workspaces }) };
};

const indexed = (model: Model): Indexed => {
  const p = model.palette;
  // The server's rows count only for the query they answer (see `merged`).
  const remote = p.remote.query === parseQuery(p.query).text ? p.remote : null;
  const keys = [p.snapshot, remote, p.online, model.session, model.route, model.prefs.locale];
  if (memo !== null && sameKeys(memo.keys, keys)) return memo.value;
  const value = buildIndexed(model);
  memo = { keys, value };
  return value;
};

// --- Rows ----------------------------------------------------------------------------------------

const archived = (record: PaletteRecord): boolean =>
  record._tag === "Confirmed" &&
  (record.subject.kind === "contact" || record.subject.kind === "priceListItem") &&
  record.subject.archived;

const badgeOf = (item: PaletteItem): Badge => {
  if (item._tag === "Command") return item.availability._tag === "Offline" ? "offline" : null;
  if (item._tag !== "Record") return null;
  if (item.record._tag === "Pending") return "pending";
  return archived(item.record) ? "archived" : null;
};

const hitRow = (hit: Hit<PaletteItem>, index: number): Row => ({
  key: hit.entry.key,
  index,
  title: hit.entry.title,
  detail: hit.entry.detail,
  titleRanges: hit.title,
  detailRanges: hit.detail,
  badge: badgeOf(hit.entry.value),
  item: { _tag: "Item", item: hit.entry.value },
});

const plainRow = (key: string, title: string, item: RowItem, badge: Badge, index: number): Row => ({
  key,
  index,
  title,
  detail: "",
  titleRanges: [],
  detailRanges: [],
  badge,
  item,
});

/** Numbers rows across groups in display order. */
const numbered = (
  groups: ReadonlyArray<{
    readonly key: string;
    readonly heading: string;
    readonly build: ReadonlyArray<(index: number) => Row>;
  }>,
): ReadonlyArray<RowGroup> => {
  let next = 0;
  // A group with no rows would leave a heading over nothing.
  const filled = Arr.filter(groups, (group) => group.build.length > 0);
  return Arr.map(filled, (group) => ({
    key: group.key,
    heading: group.heading,
    rows: Arr.map(group.build, (build) => build(next++)),
  }));
};

const sectionHeading = (model: Model, section: Section | EmptySection): string => {
  const key: PaletteTextKey = `palette.section.${section}` as const;
  return paletteText(copyLocale(model.prefs.locale))(key);
};

const searchGroups = (model: Model, index: SearchIndex<PaletteItem>): ReadonlyArray<RowGroup> =>
  numbered(
    Arr.map(
      searchPalette(index, model.palette.query, {
        recents: model.palette.recents,
        limit: GROUP_LIMIT,
      }),
      (group) => ({
        key: group.section,
        heading: sectionHeading(model, group.section),
        build: Arr.map(group.hits, (hit) => (at: number) => hitRow(hit, at)),
      }),
    ),
  );

const includes = (query: string) => {
  const needle = Str.toLowerCase(Str.trim(query));
  return (text: string): boolean => needle === "" || Str.includes(needle)(Str.toLowerCase(text));
};

const actionGroups = (
  model: Model,
  focus: RecordFocus,
  context: PaletteContext,
): ReadonlyArray<RowGroup> => {
  if (focus.record._tag === "Pending") return [];
  const subject = focus.record.subject;
  const copy = copyLocale(model.prefs.locale);
  const fits = includes(model.palette.query);
  const actions = Arr.filter(recordActions(focus.record, context), (action) =>
    fits(commandCopy(action.spec.id, copy).title),
  );
  const build = Arr.map(
    actions,
    (action) => (index: number) =>
      plainRow(
        `action:${action.spec.id}`,
        commandCopy(action.spec.id, copy).title,
        { _tag: "Action", action, subject },
        action.availability._tag === "Offline" ? "offline" : null,
        index,
      ),
  );
  return numbered([{ key: "record", heading: focus.title, build }]);
};

const workspaceGroups = (model: Model): ReadonlyArray<RowGroup> => {
  const current = "ws" in model.route ? model.route.ws : null;
  const fits = includes(model.palette.draft);
  const workspaces = Arr.filter(
    paletteWorkspaces(model),
    (w) => w.slug !== current && (fits(w.name) || fits(w.slug)),
  );
  const build = Arr.map(
    workspaces,
    (workspace) => (index: number) =>
      plainRow(
        `workspace:${workspace.id}`,
        workspace.name,
        { _tag: "Workspace", workspace },
        null,
        index,
      ),
  );
  return numbered([{ key: "workspaces", heading: sectionHeading(model, "workspaces"), build }]);
};

const groupsFor = (model: Model, found: Indexed): ReadonlyArray<RowGroup> => {
  const { step, record } = model.palette;
  if (step._tag === "Params")
    return step.command === "workspace.switch" ? workspaceGroups(model) : [];
  if (step._tag !== "Browse") return [];
  return record === null
    ? searchGroups(model, found.index)
    : actionGroups(model, record, found.context);
};

/** The open palette's rows for the Model (none while it is closed). */
export const paletteRows = (model: Model): PaletteRows => {
  const found = indexed(model);
  const groups = model.palette.open ? groupsFor(model, found) : [];
  return { context: found.context, groups, rows: Arr.flatMap(groups, (group) => group.rows) };
};
