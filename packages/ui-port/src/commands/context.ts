/**
 * Where a command may run: the surface a route belongs to, the reach of each command, the
 * Member's role (through the core policy, never a copy of it), a closed Workspace and the
 * connection.
 */

import { can } from "@kvitbit/core/contract";
import type { Action } from "@kvitbit/domain/contract";
import * as Fn from "effect/Function";

import { type Route, Routes, type RouteTag } from "../view-models/routes";
import type { Availability, CommandSpec, PaletteContext, Reach, Subject, Surface } from "./types";

const AUTH_TAGS: ReadonlySet<RouteTag> = new Set<RouteTag>([
  "SignIn",
  "SignUp",
  "CheckEmail",
  "AuthLink",
  "ResetPassword",
]);

/** The surface of the page the palette opens on (no route: a public page). */
export const surfaceOf = (route: Route | null): Surface => {
  if (route === null) return "public";
  if (route._tag === "Share") return "share";
  if (AUTH_TAGS.has(route._tag)) return "auth";
  return Routes.requires(route);
};

const inWorkspace = (context: PaletteContext): boolean =>
  context.surface === "workspace" && context.workspaceId !== null && context.role !== null;

const reaches = (reach: Reach, context: PaletteContext): boolean => {
  switch (reach) {
    case "anywhere":
      return true;
    case "signedOut":
      return context.userId === null;
    case "signedIn":
      return context.userId !== null;
    case "workspace":
      return context.userId !== null && inWorkspace(context);
    case "share":
      return context.surface === "share";
  }
};

/** The session Member's policy check; outside a Workspace no Member action is allowed. */
const memberCanImpl = (context: PaletteContext, action: Action): boolean =>
  context.userId !== null &&
  context.workspaceId !== null &&
  context.role !== null &&
  can(
    {
      _tag: "Member",
      userId: context.userId,
      workspaceId: context.workspaceId,
      role: context.role,
      scopes: "all",
      locale: context.locale,
      channel: "web",
      client: null,
    },
    action,
  );

export const memberCan: {
  (action: Action): (context: PaletteContext) => boolean;
  (context: PaletteContext, action: Action): boolean;
} = Fn.dual(2, memberCanImpl);

const allowed = (spec: CommandSpec, context: PaletteContext): boolean =>
  spec.requires === null || memberCan(context, spec.requires);

const fitsSubject = (spec: CommandSpec, subject: Subject | null): boolean => {
  if (spec.subject === null) return true;
  if (subject === null || subject.kind !== spec.subject) return false;
  return spec.when === null || spec.when(subject);
};

const HIDDEN: Availability = { _tag: "Hidden" };

/** Hidden when out of reach, not allowed, off-subject or writing a closed Workspace. */
const availabilityImpl = (spec: CommandSpec, context: PaletteContext): Availability => {
  if (!(reaches(spec.reach, context) && allowed(spec, context))) return HIDDEN;
  if (!fitsSubject(spec, context.subject)) return HIDDEN;
  if (context.closed && spec.mutates) return HIDDEN;
  return spec.online && !context.online ? { _tag: "Offline" } : { _tag: "Ready" };
};

export const availability: {
  (context: PaletteContext): (spec: CommandSpec) => Availability;
  (spec: CommandSpec, context: PaletteContext): Availability;
} = Fn.dual(2, availabilityImpl);

/** Its own action on this page: the route lists it, or it acts on the page's record. */
const isContextualImpl = (spec: CommandSpec, context: PaletteContext): boolean =>
  (context.route !== null && spec.contextRoutes.includes(context.route._tag)) ||
  (spec.subject !== null && context.subject?.kind === spec.subject);

export const isContextual: {
  (context: PaletteContext): (spec: CommandSpec) => boolean;
  (spec: CommandSpec, context: PaletteContext): boolean;
} = Fn.dual(2, isContextualImpl);
