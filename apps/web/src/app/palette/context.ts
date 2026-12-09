/**
 * The palette's `PaletteContext` from the shell Model: the surface, the signed-in Member's
 * role in the current Workspace, the connection and the page's own record.
 */

import type { WorkspaceSummary } from "@kvitbit/domain";
import { UserId } from "@kvitbit/domain/contract";
import {
  type PaletteContext,
  type PaletteWorkspace,
  type RouteAt,
  type Subject,
  surfaceOf,
} from "@kvitbit/ui-port/commands";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";

import type { Model } from "../root";
import { workspaceBySlug } from "../session";

const decodeUser = Schema.decodeUnknownOption(UserId);

export const currentWorkspace = (model: Model): WorkspaceSummary | null =>
  "ws" in model.route ? Option.getOrNull(workspaceBySlug(model.session, model.route.ws)) : null;

export const paletteUser = (model: Model): UserId | null =>
  model.session._tag === "SignedIn" ? Option.getOrNull(decodeUser(model.session.user.id)) : null;

/** The Member's Workspaces as switch targets (`paletteIndex` leaves the current one out). */
export const paletteWorkspaces = (model: Model): ReadonlyArray<PaletteWorkspace> =>
  model.session._tag === "SignedIn"
    ? Arr.map(model.session.workspaces, (w) => ({
        id: w.id,
        slug: w.slug,
        name: w.name,
        role: w.role,
      }))
    : [];

export const paletteContext = ({
  model,
  subject,
}: {
  readonly model: Model;
  readonly subject: Subject | null;
}): PaletteContext => {
  const workspace = currentWorkspace(model);
  return {
    surface: surfaceOf(model.route),
    userId: paletteUser(model),
    workspaceId: workspace?.id ?? null,
    role: workspace?.role ?? null,
    closed: workspace?.closed ?? false,
    online: model.palette.online,
    route: model.route,
    subject,
    locale: model.prefs.locale,
  };
};

/** Where route builders resolve: the Workspace slug, the record and this year's reports. */
export const routeAt = ({
  model,
  subject,
}: {
  readonly model: Model;
  readonly subject: Subject | null;
}): RouteAt => ({
  ws: "ws" in model.route ? model.route.ws : null,
  subject,
  period: Str.slice(0, 4)(model.today),
});

/** The snapshot key of the page's record (`document:<id>`), when the page shows one. */
export const routeRecordKey = (route: Model["route"]): string | null => {
  switch (route._tag) {
    case "Document":
    case "DocumentEdit":
      return `document:${route.id}`;
    case "Contact":
      return route.id === "new" ? null : `contact:${route.id}`;
    case "Expense":
      return route.id === "new" ? null : `expense:${route.id}`;
    default:
      return null;
  }
};

/** The page's record when the route alone names it fully (no facts to look up). */
export const routeSubject = (route: Model["route"]): Subject | null => {
  if (route._tag === "Expense" && route.id !== "new")
    return { kind: "expense", id: route.id, revision: null };
  if (route._tag === "Template" && route.id !== "new") return { kind: "template", id: route.id };
  if (route._tag === "Contact" && route.id !== "new")
    return { kind: "contact", id: route.id, archived: false };
  return null;
};
