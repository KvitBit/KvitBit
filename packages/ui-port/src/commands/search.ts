/**
 * Palette search over commands and records with fuzzysort 4. Text is NFC-normalized before it
 * is prepared or searched: fuzzysort folds diacritics one character at a time (ř → r), so
 * decomposed input would shift its match indexes off the displayed string. The global
 * `fuzzysort.remap()` table is never touched; `releaseSearchCaches` frees its internal caches.
 */

import * as Arr from "effect/Array";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import { cleanup, go, type KeysResult, type Prepared, prepare } from "fuzzysort";

/** Result groups, in the order the empty-query view and the matches list use. */
export type Section =
  | "actions"
  | "navigate"
  | "contacts"
  | "documents"
  | "expenses"
  | "priceListItems"
  | "workspaces";

/** What the empty query shows. */
export type EmptySection = "context" | "recent" | "quick" | "workspaces";

/** `>` actions, `@` contacts, `#` documents, `/` pages; no prefix searches everything. */
export type Scope = "all" | "actions" | "contacts" | "documents" | "navigate";

const PREFIXES: Readonly<Record<string, Exclude<Scope, "all">>> = {
  ">": "actions",
  "@": "contacts",
  "#": "documents",
  "/": "navigate",
};

export interface Entry<A> {
  /** Unique across the index: `cmd:<id>`, `contact:<id>`, `pending:<intentId>`, `workspace:<id>`. */
  readonly key: string;
  readonly section: Section;
  /** Shown; highlight ranges index into it. */
  readonly title: string;
  /** The title in the other palette language (or a second name); searched, not shown. */
  readonly alt: string;
  /** Shown under the title (IČO, number, amount); highlight ranges index into it. */
  readonly detail: string;
  readonly keywords: string;
  readonly quick: boolean;
  /** The current page's own action or record: listed first, ranked higher. */
  readonly context: boolean;
  readonly value: A;
}

/** A half-open range `[start, end)` of matched characters. */
export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface Hit<A> {
  readonly entry: Entry<A>;
  readonly score: number;
  readonly title: ReadonlyArray<Range>;
  readonly detail: ReadonlyArray<Range>;
}

export interface Group<A, S extends string> {
  readonly section: S;
  readonly hits: ReadonlyArray<Hit<A>>;
}

export interface Target<A> {
  readonly t: Prepared;
  readonly a: Prepared;
  readonly d: Prepared;
  readonly k: Prepared;
  readonly entry: Entry<A>;
  readonly order: number;
}

export interface SearchIndex<A> {
  readonly targets: ReadonlyArray<Target<A>>;
}

/** One used entry: newest first, per Workspace (or the account outside one). */
export const Recent = Schema.Struct({ key: Schema.String, at: Schema.Finite });
export type Recent = typeof Recent.Type;
export const Recents = Schema.Array(Recent);

export interface ParsedQuery {
  readonly scope: Scope;
  readonly text: string;
}

export interface SearchOptions {
  readonly recents: ReadonlyArray<Recent>;
  /** Hits per group; 0 keeps all. */
  readonly limit: number;
}

/** Field weights: a title match beats the same match in a keyword. */
const WEIGHTS = { t: 1, a: 0.9, d: 0.85, k: 0.7 } as const;
/** Weighted scores below this are noise (a stray letter deep in a keyword). */
const MIN_SCORE = 0.3;
const CONTEXT_BOOST = 0.15;
const RECENT_BOOST = 0.1;
const RECENTS_KEPT = 12;

const nfc = Str.normalize("NFC");

const normalized = <A>(entry: Entry<A>): Entry<A> => ({
  ...entry,
  title: nfc(entry.title),
  alt: nfc(entry.alt),
  detail: nfc(entry.detail),
  keywords: nfc(entry.keywords),
});

/** Prepares every entry once; rebuild when the entries change (locale, snapshot, context). */
export const buildIndex = <A>(entries: ReadonlyArray<Entry<A>>): SearchIndex<A> => ({
  targets: Arr.map(entries, (raw, order) => {
    const entry = normalized(raw);
    return {
      t: prepare(entry.title),
      a: prepare(entry.alt),
      d: prepare(entry.detail),
      k: prepare(entry.keywords),
      entry,
      order,
    };
  }),
});

export const parseQuery = (raw: string): ParsedQuery => {
  const text = Str.trim(nfc(raw));
  const scope = PREFIXES[Option.getOrElse(Str.charAt(text, 0), () => "")];
  return scope === undefined
    ? { scope: "all", text }
    : { scope, text: Str.trim(Str.slice(1)(text)) };
};

const SCOPE_SECTIONS: Readonly<Record<Scope, ReadonlyArray<Section> | null>> = {
  all: null,
  actions: ["actions"],
  contacts: ["contacts"],
  documents: ["documents"],
  navigate: ["navigate"],
};

const inScope = (scope: Scope) => {
  const sections = SCOPE_SECTIONS[scope];
  return (section: Section): boolean => sections === null || sections.includes(section);
};

/** Consecutive match indexes folded into ranges. */
export const toRanges = (indexes: ReadonlyArray<number>): ReadonlyArray<Range> => {
  const sorted = Arr.sort(indexes, Order.Number);
  const ranges: Array<Range> = [];
  for (const index of sorted) {
    const last = ranges.at(-1);
    if (last !== undefined && last.end === index)
      ranges[ranges.length - 1] = { ...last, end: index + 1 };
    else ranges.push({ start: index, end: index + 1 });
  }
  return ranges;
};

const recencyBoost = (recents: ReadonlyArray<Recent>) => {
  const rank = new Map(Arr.map(recents, (recent, index) => [recent.key, index] as const));
  return (key: string): number => {
    const index = rank.get(key);
    return index === undefined ? 0 : RECENT_BOOST * (1 - index / Math.max(recents.length, 1));
  };
};

const fieldScore = (result: KeysResult<unknown>, field: number): number =>
  result[field]?.score ?? 0;

const weighted = (result: KeysResult<unknown>): number =>
  Math.max(
    fieldScore(result, 0) * WEIGHTS.t,
    fieldScore(result, 1) * WEIGHTS.a,
    fieldScore(result, 2) * WEIGHTS.d,
    fieldScore(result, 3) * WEIGHTS.k,
  );

/** Copies the indexes out at once: fuzzysort reuses its result buffers between searches. */
const toHit = <A>(
  result: KeysResult<Target<A>>,
  base: number,
  boost: (key: string) => number,
): Hit<A> => {
  const entry = result.obj.entry;
  return {
    entry,
    score: base + boost(entry.key) + (entry.context ? CONTEXT_BOOST : 0),
    title: toRanges([...(result[0]?.indexes ?? [])]),
    detail: toRanges([...(result[2]?.indexes ?? [])]),
  };
};

const byScore = <A>(order: (hit: Hit<A>) => number): Order.Order<Hit<A>> =>
  Order.combine(
    Order.flip(Order.mapInput(Order.Number, (hit: Hit<A>) => hit.score)),
    Order.mapInput(Order.Number, order),
  );

const matchesImpl = <A>(
  index: SearchIndex<A>,
  query: ParsedQuery,
  recents: ReadonlyArray<Recent>,
): ReadonlyArray<Hit<A>> => {
  const fits = inScope(query.scope);
  const targets = Arr.filter(index.targets, (target) => fits(target.entry.section));
  const results = go(query.text, targets, { keys: ["t", "a", "d", "k"], threshold: 0, limit: 0 });
  const boost = recencyBoost(recents);
  const order = new Map(Arr.map(targets, (target) => [target.entry.key, target.order] as const));
  // Several words: fuzzysort's combined score requires every word somewhere, so a field that
  // matches one word fully cannot tie with a full match; one word: the weighted field score.
  const score = Str.includes(" ")(query.text)
    ? (result: KeysResult<unknown>) => result.score
    : weighted;
  const hits: Array<Hit<A>> = [];
  for (const result of results) {
    const base = score(result);
    if (base >= MIN_SCORE) hits.push(toHit(result, base, boost));
  }
  return Arr.sort(
    hits,
    byScore<A>((hit) => order.get(hit.entry.key) ?? 0),
  );
};

/** Every entry of the query's scope that matches its text, best first. */
export const matches: {
  (
    query: ParsedQuery,
    recents: ReadonlyArray<Recent>,
  ): <A>(index: SearchIndex<A>) => ReadonlyArray<Hit<A>>;
  <A>(
    index: SearchIndex<A>,
    query: ParsedQuery,
    recents: ReadonlyArray<Recent>,
  ): ReadonlyArray<Hit<A>>;
} = Fn.dual(3, matchesImpl);

const plain = <A>(entry: Entry<A>): Hit<A> => ({ entry, score: 0, title: [], detail: [] });

const take = <A>(hits: ReadonlyArray<A>, limit: number): ReadonlyArray<A> =>
  limit === 0 ? hits : Arr.take(hits, limit);

/** Hits grouped by section; groups ordered by their best hit. */
const grouped = <A>(
  hits: ReadonlyArray<Hit<A>>,
  limit: number,
): ReadonlyArray<Group<A, Section>> => {
  const groups = new Map<Section, Array<Hit<A>>>();
  for (const hit of hits) {
    const group = groups.get(hit.entry.section);
    if (group === undefined) groups.set(hit.entry.section, [hit]);
    else group.push(hit);
  }
  return Arr.map([...groups], ([section, sectionHits]) => ({
    section,
    hits: take(sectionHits, limit),
  }));
};

/**
 * The empty query: the page's own actions and record first, then recents (newest first), quick
 * actions and the other Workspaces. An entry appears once, in its first group.
 */
const emptyViewImpl = <A>(
  index: SearchIndex<A>,
  options: SearchOptions,
): ReadonlyArray<Group<A, EmptySection>> => {
  const entries = Arr.map(index.targets, (target) => target.entry);
  const byKey = new Map(Arr.map(entries, (entry) => [entry.key, entry] as const));
  const shown = new Set<string>();
  const fresh = (candidates: ReadonlyArray<Entry<A>>): ReadonlyArray<Entry<A>> => {
    const unseen = take(
      Arr.filter(candidates, (entry) => !shown.has(entry.key)),
      options.limit,
    );
    for (const entry of unseen) shown.add(entry.key);
    return unseen;
  };
  const recent = Arr.filter(
    Arr.map(options.recents, (used) => byKey.get(used.key)),
    Predicate.isNotUndefined,
  );
  const groups: ReadonlyArray<readonly [EmptySection, ReadonlyArray<Entry<A>>]> = [
    ["context", fresh(Arr.filter(entries, (entry) => entry.context))],
    ["recent", fresh(recent)],
    ["quick", fresh(Arr.filter(entries, (entry) => entry.quick))],
    ["workspaces", fresh(Arr.filter(entries, (entry) => entry.section === "workspaces"))],
  ];
  return Arr.filterMap(groups, ([section, list]) =>
    list.length === 0 ? Result.failVoid : Result.succeed({ section, hits: Arr.map(list, plain) }),
  );
};

export const emptyView: {
  (options: SearchOptions): <A>(index: SearchIndex<A>) => ReadonlyArray<Group<A, EmptySection>>;
  <A>(index: SearchIndex<A>, options: SearchOptions): ReadonlyArray<Group<A, EmptySection>>;
} = Fn.dual(2, emptyViewImpl);

const searchPaletteImpl = <A>(
  index: SearchIndex<A>,
  raw: string,
  options: SearchOptions,
): ReadonlyArray<Group<A, Section | EmptySection>> => {
  const query = parseQuery(raw);
  if (query.text !== "") return grouped(matches(index, query, options.recents), options.limit);
  if (query.scope === "all") return emptyView(index, options);
  const fits = inScope(query.scope);
  const entries = Arr.filter(index.targets, (target) => fits(target.entry.section));
  return grouped(
    Arr.map(entries, (target) => plain(target.entry)),
    options.limit,
  );
};

/** Results for raw input: grouped matches, or the scope's entries / the empty view without text. */
export const searchPalette: {
  (
    raw: string,
    options: SearchOptions,
  ): <A>(index: SearchIndex<A>) => ReadonlyArray<Group<A, Section | EmptySection>>;
  <A>(
    index: SearchIndex<A>,
    raw: string,
    options: SearchOptions,
  ): ReadonlyArray<Group<A, Section | EmptySection>>;
} = Fn.dual(3, searchPaletteImpl);

const rememberRecentImpl = (
  recents: ReadonlyArray<Recent>,
  key: string,
  at: number,
): ReadonlyArray<Recent> =>
  Arr.take([{ key, at }, ...Arr.filter(recents, (recent) => recent.key !== key)], RECENTS_KEPT);

/** Records a used entry at the front, without duplicates, keeping the newest few. */
export const rememberRecent: {
  (key: string, at: number): (recents: ReadonlyArray<Recent>) => ReadonlyArray<Recent>;
  (recents: ReadonlyArray<Recent>, key: string, at: number): ReadonlyArray<Recent>;
} = Fn.dual(3, rememberRecentImpl);

/** The `KeyValue` key recents are kept under: per Workspace, or `account` outside one. */
export const recentsKey = (workspaceId: string | null): string =>
  `palette.recents.${workspaceId ?? "account"}`;

/** Frees fuzzysort's prepared-target and search caches (call when the palette closes). */
export const releaseSearchCaches = (): void => cleanup();
