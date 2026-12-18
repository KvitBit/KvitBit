/**
 * The command palette's vocabulary: what a command is, where it may run, and how it runs. Pure
 * data plus small predicates; the web shell renders it and performs the effects.
 */

import type { CoreOperationId } from "@kvitbit/core/contract";
import type {
  Action,
  ContactId,
  DocumentId,
  DocumentKind,
  DocumentStatus,
  ExpenseId,
  Locale,
  PriceListItemId,
  Role,
  TemplateId,
  UserId,
  WorkspaceId,
  WorkspaceSlug,
} from "@kvitbit/domain/contract";
import type * as Option from "effect/Option";

import type { commands as enCommands } from "../i18n/catalog/en/commands";
import type { Period, Route } from "../view-models/routes";

/** Stable command ids; the English copy is the source of truth (like `MessageKey`). */
export type CommandId = keyof typeof enCommands;

/**
 * Where the palette is open. `auth`: the sign-in family of pages; `share`: a public share link;
 * `public`: any other signed-out page; `account`: signed in outside a Workspace.
 */
export const SURFACES = ["public", "auth", "share", "account", "workspace"] as const;
export type Surface = (typeof SURFACES)[number];

/**
 * Who may see a command. `anywhere`: every surface; `signedOut`: no session; `signedIn`: any
 * signed-in surface; `workspace`: inside a Workspace; `share`: on a share link only.
 */
export type Reach = "anywhere" | "signedOut" | "signedIn" | "workspace" | "share";

export type CommandGroup =
  | "navigate"
  | "create"
  | "document"
  | "contact"
  | "expense"
  | "priceList"
  | "template"
  | "report"
  | "settings"
  | "workspace"
  | "account"
  | "preferences"
  | "help";

/** The record a command acts on; `null` for commands that need none. */
export type SubjectKind = "document" | "contact" | "expense" | "priceListItem" | "template";

export interface DocumentFacts {
  readonly status: DocumentStatus | null;
  readonly kind: DocumentKind | null;
  readonly locked: boolean;
  /** `true` when nothing is left to pay (`settlement` paid or overpaid). */
  readonly settled: boolean;
}

/**
 * The record in focus: the page's record, or an entity picked in the palette. `revision` is the
 * one the user saw (the If-Match of a write); `null` when only the route names the record.
 */
export type Subject =
  | {
      readonly kind: "document";
      readonly id: DocumentId;
      readonly revision: number | null;
      readonly facts: DocumentFacts;
    }
  | { readonly kind: "contact"; readonly id: ContactId; readonly archived: boolean }
  | { readonly kind: "expense"; readonly id: ExpenseId; readonly revision: number | null }
  | {
      readonly kind: "priceListItem";
      readonly id: PriceListItemId;
      readonly name: string;
      readonly archived: boolean;
    }
  | { readonly kind: "template"; readonly id: TemplateId };

/** What a route builder may use: the Workspace slug, the subject and the default report period. */
export interface RouteAt {
  readonly ws: WorkspaceSlug | null;
  readonly subject: Subject | null;
  readonly period: Period;
}

export type RouteBuilder = (at: RouteAt) => Option.Option<Route>;

/** One input the palette asks for before running a command (the inline parameter step). */
export type ParamKind = "text" | "email" | "ico" | "date" | "amount" | "currency" | "role";

export interface ParamSpec {
  readonly name: string;
  readonly kind: ParamKind;
  readonly required: boolean;
}

/**
 * How a command runs. `Run`: in the palette, after its parameter step and confirmation.
 * `Navigate`: opens a page. `Editor`: opens the dedicated form (rich, multi-line input).
 * `Reauth`: opens the settings flow that asks for a fresh session first.
 */
export type Execution =
  | {
      readonly _tag: "Run";
      readonly params: ReadonlyArray<ParamSpec>;
      readonly confirm: "none" | "default" | "destructive";
    }
  | { readonly _tag: "Navigate"; readonly route: RouteBuilder }
  | { readonly _tag: "Editor"; readonly route: RouteBuilder }
  | { readonly _tag: "Reauth"; readonly route: RouteBuilder };

/** An HTTP endpoint (`group.endpoint`) or a same-origin path outside the typed contract. */
export type HttpOperation = `${string}.${string}` | `site:${string}`;

export interface CommandSpec {
  readonly id: CommandId;
  readonly group: CommandGroup;
  readonly reach: Reach;
  /** Core policy action a Member's role must allow (`can`); `null` for no Workspace check. */
  readonly requires: Action | null;
  /**
   * Its write cannot queue offline (ADR-0014: only the `INTENT_KINDS` writes queue), so offline
   * it shows as unavailable. Pages and editors of queueable writes (drafts, contacts) stay usable.
   */
  readonly online: boolean;
  /** It writes Workspace data, so a closed Workspace (read only) hides it. */
  readonly mutates: boolean;
  readonly subject: SubjectKind | null;
  /** Further condition on the subject (a draft, an unlocked document). */
  readonly when: ((subject: Subject) => boolean) | null;
  readonly execution: Execution;
  /** The core operations it drives (parity with `userOperationPort`). */
  readonly core: ReadonlyArray<CoreOperationId>;
  /** HTTP-only endpoints it drives (no core operation behind them). */
  readonly http: ReadonlyArray<HttpOperation>;
  /** Shown in the empty-query view as a quick action. */
  readonly quick: boolean;
  /** Route tags where it is the page's own action (listed first when the query is empty). */
  readonly contextRoutes: ReadonlyArray<Route["_tag"]>;
}

/** Everything availability depends on. */
export interface PaletteContext {
  readonly surface: Surface;
  /** The signed-in user; `null` signed out. */
  readonly userId: UserId | null;
  readonly workspaceId: WorkspaceId | null;
  readonly role: Role | null;
  /** The Workspace is closed: everything is read only. */
  readonly closed: boolean;
  readonly online: boolean;
  readonly route: Route | null;
  readonly subject: Subject | null;
  readonly locale: Locale;
}

/** Whether a command can run now. Hidden commands are not listed at all. */
export type Availability =
  | { readonly _tag: "Hidden" }
  | { readonly _tag: "Ready" }
  | { readonly _tag: "Offline" };
