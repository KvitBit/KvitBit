import type { WorkspaceSummary } from "@kvitbit/domain/contract";
import {
  canWriteWorkspace,
  type NavSection,
  navLabelKey,
  type Route,
} from "@kvitbit/ui-port/view-models";
import * as Str from "effect/String";

/** Dock and Create button height (and the Create button width), in dp. */
export const DOCK_HEIGHT = 60;
/** Space between the dock and the Create button, and between the button and its menu. */
export const DOCK_GAP = 8;
const SIDE_MARGIN = 12;
// Lifts the dock off the bottom edge even when the system reports no inset
// (Android 3-button navigation hidden, older devices).
const MIN_BOTTOM_INSET = 8;
const BOTTOM_LIFT = 8;
// Extra scroll room above the dock so the last row also clears the fade.
const FADE_LIFT = 24;

export interface DockGeometry {
  /** Distance from the screen bottom to the dock's bottom edge. */
  readonly bottom: number;
  /** Distance from the screen bottom to the dock's top edge. */
  readonly top: number;
  /** Left and right margin of the dock row. */
  readonly side: number;
  /** Bottom padding scroll content needs to scroll clear of the dock and its fade. */
  readonly clearance: number;
}

export const dockGeometry = (insets: {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}): DockGeometry => {
  const bottom = Math.max(insets.bottom, MIN_BOTTOM_INSET) + BOTTOM_LIFT;
  const top = bottom + DOCK_HEIGHT;
  return {
    bottom,
    top,
    side: Math.max(SIDE_MARGIN, insets.left, insets.right),
    clearance: top + FADE_LIFT,
  };
};

/** Tab route per dock destination; every other workspace route is a hidden tab reached from More. */
export const DOCK_ROUTE: Readonly<Partial<Record<NavSection, string>>> = {
  dashboard: "index",
  documents: "documents",
  expenses: "expenses",
  more: "more",
};

const TOP_LEVEL_DOCK_SEGMENTS: ReadonlySet<string> = new Set(["documents", "expenses", "more"]);

/**
 * True only on the four top-level tab routes (Home, Documents, Expenses, More).
 * Pushed stack, detail, form, and settings routes hide the floating dock so it
 * never obscures controls near the bottom edge or steals vertical viewport.
 */
export const isTopLevelDockRoute = ({
  pathname,
  ws,
}: {
  readonly pathname: string;
  readonly ws: string;
}): boolean => {
  const withoutTrailing =
    Str.endsWith("/")(pathname) && pathname.length > 1 ? Str.slice(0, -1)(pathname) : pathname;
  const normalized = Str.startsWith("/app/w/")(withoutTrailing)
    ? Str.slice(4)(withoutTrailing)
    : withoutTrailing;
  const base = `/w/${ws}`;
  if (normalized === base) return true;
  if (!Str.startsWith(`${base}/`)(normalized)) return false;
  return TOP_LEVEL_DOCK_SEGMENTS.has(Str.slice(base.length + 1)(normalized));
};

/** Dock label: the Dashboard destination is "Home" on the phone dock. */
export const dockLabelKey = (section: NavSection) =>
  section === "dashboard" ? "shell.nav.home" : navLabelKey(section);

/** The dock route to highlight: hidden tabs (Contacts, Templates, Settings…) live under More. */
export const activeDockRoute = ({
  focused,
  dockRoutes,
}: {
  readonly focused: string;
  readonly dockRoutes: ReadonlyArray<string>;
}): string => (dockRoutes.includes(focused) ? focused : "more");

export type CreateActionId =
  | "newInvoice"
  | "fromTemplate"
  | "snapReceipt"
  | "recordPayment"
  | "addContact";

export interface CreateAction {
  readonly id: CreateActionId;
  readonly route: Route;
}

/**
 * Entries of the dock's Create ("+") menu. Each creates a record, so all share
 * the write gate: accountants and closed Workspaces get none, which hides "+".
 * Mobile has no standalone payment form: Record payment opens unpaid issued
 * documents, whose Payments tab records it.
 */
export const createMenuActions = (workspace: WorkspaceSummary): ReadonlyArray<CreateAction> => {
  if (!canWriteWorkspace(workspace)) return [];
  const ws = workspace.slug;
  return [
    { id: "newInvoice", route: { _tag: "DocumentNew", ws, kind: "invoice" } },
    { id: "fromTemplate", route: { _tag: "Templates", ws } },
    { id: "snapReceipt", route: { _tag: "ExpenseCapture", ws } },
    {
      id: "recordPayment",
      route: { _tag: "Documents", ws, query: { status: "issued", settlement: "unpaid" } },
    },
    { id: "addContact", route: { _tag: "ContactNew", ws } },
  ];
};

export interface DockBadgeCount {
  readonly count: number;
  readonly blocked: boolean;
  /** What the count is about, for the tab's accessibility label. */
  readonly label?: string;
}

/**
 * Expenses carries the capture queue; More carries sync (ADR-0018 L3) in its already-reserved
 * badge slot, so a sync transition never moves the dock.
 */
export const dockBadge = ({
  section,
  capture,
  sync,
  syncLabel,
}: {
  readonly section: NavSection;
  readonly capture: DockBadgeCount;
  readonly sync: DockBadgeCount | undefined;
  readonly syncLabel: string;
}): DockBadgeCount | undefined => {
  if (section === "expenses") return capture;
  return section === "more" && sync !== undefined ? { ...sync, label: syncLabel } : undefined;
};
