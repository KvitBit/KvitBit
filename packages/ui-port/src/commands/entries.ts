/**
 * The palette's search index for one context: the commands available there, the other
 * Workspaces to switch to, and the device's records. Rebuild it when the context, locale or
 * snapshot changes; search runs over it synchronously.
 */

import type { Role, WorkspaceId, WorkspaceSlug } from "@kvitbit/domain/contract";
import * as Arr from "effect/Array";
import * as Result from "effect/Result";

import type { LocalSnapshot } from "../local/store";
import { COMMANDS } from "./catalog";
import { availability, isContextual } from "./context";
import { commandCopy, fallbackCopyLocales, paletteText } from "./copy";
import { type PaletteRecord, recordEntries } from "./entity-actions";
import { buildIndex, type Entry, type SearchIndex } from "./search";
import type { Availability, CommandSpec, PaletteContext } from "./types";

export interface PaletteWorkspace {
  readonly id: WorkspaceId;
  readonly slug: WorkspaceSlug;
  readonly name: string;
  readonly role: Role;
}

/** What an entry stands for; the shell runs, opens or switches accordingly. */
export type PaletteItem =
  | {
      readonly _tag: "Command";
      readonly spec: CommandSpec;
      readonly availability: Exclude<Availability, { readonly _tag: "Hidden" }>;
    }
  | { readonly _tag: "Record"; readonly record: PaletteRecord }
  | { readonly _tag: "Workspace"; readonly workspace: PaletteWorkspace };

/** Navigation without a record goes under Pages; everything else is an action. */
const sectionOf = (spec: CommandSpec) =>
  spec.execution._tag === "Navigate" && spec.subject === null ? "navigate" : "actions";

const commandEntry = (
  spec: CommandSpec,
  state: Exclude<Availability, { readonly _tag: "Hidden" }>,
  context: PaletteContext,
): Entry<PaletteItem> => {
  const own = commandCopy(spec.id, context.locale);
  const fallbacks = Arr.map(fallbackCopyLocales(context.locale), (locale) =>
    commandCopy(spec.id, locale),
  );
  const [primaryFallback, ...extraFallbacks] = fallbacks;
  return {
    key: `cmd:${spec.id}`,
    section: sectionOf(spec),
    title: own.title,
    alt: primaryFallback?.title ?? "",
    detail: "",
    keywords: Arr.join(
      [
        own.keywords,
        ...Arr.map(fallbacks, (entry) => entry.keywords),
        ...Arr.map(extraFallbacks, (entry) => entry.title),
      ],
      " ",
    ),
    quick: spec.quick,
    context: isContextual(spec, context),
    value: { _tag: "Command", spec, availability: state },
  };
};

/** Commands available in `context` (hidden ones left out), in catalog order. */
export const commandEntries = (context: PaletteContext): ReadonlyArray<Entry<PaletteItem>> =>
  Arr.filterMap(COMMANDS, (spec): Result.Result<Entry<PaletteItem>, void> => {
    const state = availability(spec, context);
    return state._tag === "Hidden"
      ? Result.failVoid
      : Result.succeed(commandEntry(spec, state, context));
  });

const workspaceEntry =
  (context: PaletteContext) =>
  (workspace: PaletteWorkspace): Entry<PaletteItem> => ({
    key: `workspace:${workspace.id}`,
    section: "workspaces",
    title: paletteText(context.locale)("palette.entity.switchTo", {
      name: workspace.name,
    }),
    alt: workspace.name,
    detail: "",
    keywords: workspace.slug,
    quick: false,
    context: false,
    value: { _tag: "Workspace", workspace },
  });

export interface PaletteSources {
  readonly context: PaletteContext;
  /** `LocalStore.snapshot` of the current Workspace; `null` outside one. */
  readonly snapshot: LocalSnapshot | null;
  /** The user's Workspaces (`Workspaces.listMine`); the current one is left out. */
  readonly workspaces: ReadonlyArray<PaletteWorkspace>;
}

const records = (sources: PaletteSources): ReadonlyArray<Entry<PaletteItem>> =>
  sources.snapshot === null || sources.context.workspaceId === null
    ? []
    : Arr.map(
        recordEntries(sources.snapshot, {
          copy: sources.context.locale,
          focus: sources.context.subject,
        }),
        (entry): Entry<PaletteItem> => ({
          ...entry,
          value: { _tag: "Record", record: entry.value },
        }),
      );

/** Every entry for the context, prepared for search. */
export const paletteIndex = (sources: PaletteSources): SearchIndex<PaletteItem> => {
  const signedIn = sources.context.userId !== null;
  const others = Arr.filter(sources.workspaces, (w) => w.id !== sources.context.workspaceId);
  return buildIndex([
    ...commandEntries(sources.context),
    ...records(sources),
    ...(signedIn ? Arr.map(others, workspaceEntry(sources.context)) : []),
  ]);
};
