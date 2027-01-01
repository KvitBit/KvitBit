import { WorkspaceSlug } from "@kvitbit/domain";
import * as Fn from "effect/Function";
/**
 * URL <-> Route for the web build (base "/"), with the Shell's access gates: account and workspace
 * routes need a session; a workspace route needs membership of that workspace.
 */

import { Route as UiRoute } from "@effect/ui";
import { DEVELOPER_DOCS } from "@kvitbit/api-contract";
import { ViewModels } from "@kvitbit/ui-port";
import * as Arr from "effect/Array";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import * as Str from "effect/String";
import type { Route } from "./page";
import type { SessionState } from "./session";
import { pickWorkspace } from "./viewer-preferences";

export const NOT_FOUND: Route = { _tag: "Error", kind: "not_found" };

export const routeFromPath = (pathAndSearch: string): Route =>
  Option.getOrElse(ViewModels.Routes.fromPath(pathAndSearch, "/"), () => NOT_FOUND);

export const href = (route: Route): string => ViewModels.Routes.toPath(route, "/");

/** Returns a safe relative internal path for post-auth redirects, rejecting open redirects. */
export const safeReturnTo = (raw: string | undefined): string | undefined => {
  if (raw === undefined || raw === "") return undefined;
  if (!Str.startsWith("/")(raw) || Str.startsWith("//")(raw) || Str.includes("\\")(raw))
    return undefined;
  const base = "https://kvitbit.invalid";
  const target = new URL(raw, base);
  if (target.origin !== base || Str.startsWith("//")(target.pathname)) return undefined;
  return target.pathname + target.search + target.hash;
};

/** The current year as a report period, for nav links into Reports. */
const defaultReportRouteImpl = (ws: string, year: number): Route => ({
  _tag: "Reports",
  ws: WorkspaceSlug.make(ws),
  report: "revenue",
  period: String(year),
});

export const defaultReportRoute: {
  (year: number): (ws: string) => Route;
  (ws: string, year: number): Route;
} = Fn.dual(2, defaultReportRouteImpl);

export type Gate =
  | { readonly _tag: "Allow" }
  | { readonly _tag: "Wait" }
  | { readonly _tag: "Retry" }
  | { readonly _tag: "Redirect"; readonly route: Route };

type SignedInWorkspaces = Extract<SessionState, { readonly _tag: "SignedIn" }>["workspaces"];

const signedInHomeImpl = (workspaces: SignedInWorkspaces, remembered: string | null): Route =>
  Option.match(pickWorkspace(workspaces, remembered), {
    onNone: (): Route => ({ _tag: "Onboarding" }),
    onSome: (w): Route => ({ _tag: "Dashboard", ws: w.slug }),
  });

/** Where a signed-in user lands: the chosen Workspace dashboard, else onboarding (flows 1.1, 1.3). */
export const signedInHome: {
  (remembered: string | null): (workspaces: SignedInWorkspaces) => Route;
  (workspaces: SignedInWorkspaces, remembered: string | null): Route;
} = Fn.dual(2, signedInHomeImpl);

/**
 * What the Shell does with a route given the session (pure). Landing stays public for anonymous and
 * unresolved sessions; a signed-in viewer goes to `signedInHome` instead.
 */
const gateImpl = (
  route: Route,
  session: SessionState,
  path: string,
  remembered: string | null,
): Gate => {
  if (route._tag === "Landing" && session._tag === "SignedIn")
    return { _tag: "Redirect", route: signedInHome(session.workspaces, remembered) };
  const needs = ViewModels.Routes.requires(route);
  if (needs === "public") return { _tag: "Allow" };
  switch (session._tag) {
    case "Unknown":
      return { _tag: "Wait" };
    case "Unavailable":
      return { _tag: "Retry" };
    case "Anonymous":
      return {
        _tag: "Redirect",
        route: { _tag: "SignIn", returnTo: safeReturnTo(path) ?? href(route) },
      };
    case "SignedIn": {
      if (needs === "account") return { _tag: "Allow" };
      const ws = "ws" in route ? route.ws : undefined;
      const member = Arr.some(session.workspaces, (w) => w.slug === ws);
      return member
        ? { _tag: "Allow" }
        : { _tag: "Redirect", route: { _tag: "Error", kind: "no_access" } };
    }
  }
};

export const gate: {
  (session: SessionState, path: string, remembered: string | null): (route: Route) => Gate;
  (route: Route, session: SessionState, path: string, remembered: string | null): Gate;
} = Fn.dual(4, gateImpl);

const search = <const Key extends string>(...keys: ReadonlyArray<Key>) =>
  EffectRecord.fromEntries(Arr.map(keys, (key) => [key, Schema.optionalKey(Schema.String)]));

export const magicSignInCallback = "/sign-in?magic=complete";

const workspace = { ws: Schema.String };
const resource = { ...workspace, id: Schema.String };

const webRoutes = UiRoute.union({
  Landing: UiRoute.make("/"),
  Developers: UiRoute.make("/developers"),
  Docs: UiRoute.make("/docs/:page", { params: { page: Schema.String } }),
  About: UiRoute.make("/about"),
  SiteContact: UiRoute.make("/contact"),
  Legal: UiRoute.make("/legal/:page", { params: { page: Schema.String } }),
  PrivacyAlias: UiRoute.make("/privacy"),
  SignUp: UiRoute.make("/sign-up", { search: search("invitation") }),
  SignIn: UiRoute.make("/sign-in", { search: search("returnTo", "magic") }),
  CheckEmail: UiRoute.make("/check-email", { search: search("email") }),
  AuthLink: UiRoute.make("/auth/:kind/:token", {
    params: { kind: Schema.String, token: Schema.String },
  }),
  ResetPassword: UiRoute.make("/reset-password", { search: search("token") }),
  Android: UiRoute.make("/android"),
  Share: UiRoute.make("/i/:token", { params: { token: Schema.String } }),
  ShareAlias: UiRoute.make("/s/:token", { params: { token: Schema.String } }),
  McpConsent: UiRoute.make("/oauth/consent", { search: search("consent_id") }),
  McpConsentAlias: UiRoute.make("/consent/:id", { params: { id: Schema.String } }),
  CliAuthorize: UiRoute.make("/cli/authorize", { search: search("token") }),
  Invitation: UiRoute.make("/invite/:token", {
    params: { token: Schema.String },
    search: search("accept"),
  }),
  ErrorPage: UiRoute.make("/error/:kind", { params: { kind: Schema.String } }),
  Onboarding: UiRoute.make("/onboarding", { search: search("step") }),
  Account: UiRoute.make("/account/:tab", { params: { tab: Schema.String } }),
  WorkspaceAccount: UiRoute.make("/w/:ws/account", { params: workspace, search: search("tab") }),
  WorkspaceAccountTab: UiRoute.make("/w/:ws/account/:tab", {
    params: { ...workspace, tab: Schema.String },
  }),
  Dashboard: UiRoute.make("/w/:ws", { params: workspace }),
  Documents: UiRoute.make("/w/:ws/documents", {
    params: workspace,
    search: search("text", "status", "kind", "settlement", "contact", "from", "to", "overdue"),
  }),
  Document: UiRoute.make("/w/:ws/documents/:id", {
    params: resource,
    search: search("tab", "dialog"),
  }),
  DocumentNew: UiRoute.make("/w/:ws/documents/new/:kind", {
    params: { ...workspace, kind: Schema.String },
    search: search("contact", "template", "duplicate"),
  }),
  DocumentEdit: UiRoute.make("/w/:ws/documents/:id/edit", { params: resource }),
  Templates: UiRoute.make("/w/:ws/templates", { params: workspace }),
  Template: UiRoute.make("/w/:ws/templates/:id", {
    params: resource,
    search: search("tab", "from"),
  }),
  Expenses: UiRoute.make("/w/:ws/expenses", {
    params: workspace,
    search: search("text", "incomplete"),
  }),
  ExpenseCapture: UiRoute.make("/w/:ws/expenses/capture", { params: workspace }),
  Expense: UiRoute.make("/w/:ws/expenses/:id", {
    params: resource,
    search: search("mode", "attachment", "job"),
  }),
  BankMovements: UiRoute.make("/w/:ws/bank-movements", {
    params: workspace,
    search: search("status", "direction", "bankAccountId", "search"),
  }),
  BankMovement: UiRoute.make("/w/:ws/bank-movements/:id", { params: resource }),
  Contacts: UiRoute.make("/w/:ws/contacts", {
    params: workspace,
    search: search("text", "role", "archived"),
  }),
  Contact: UiRoute.make("/w/:ws/contacts/:id", { params: resource, search: search("mode") }),
  PriceList: UiRoute.make("/w/:ws/price-list", {
    params: workspace,
    search: {
      text: Schema.optionalKey(Schema.String),
      archived: Schema.optionalKey(Schema.String),
    },
  }),
  Reports: UiRoute.make("/w/:ws/reports/:report", {
    params: { ...workspace, report: Schema.String },
    search: search("period"),
  }),
  Settings: UiRoute.make("/w/:ws/settings/:section", {
    params: { ...workspace, section: Schema.String },
    search: search("serverId", "session", "issue"),
  }),
  More: UiRoute.make("/w/:ws/more", { params: workspace }),
  UnknownPath: UiRoute.make("/*", { params: { "*": Schema.String } }),
});

// The shared route codec owns validation and defaults. BrowserRouter owns navigation and
// leaves requests for the other app and the API to the browser.
const resolveWeb = (path: string) => {
  const pathname = Str.split(path, searchOrFragment)[0];
  if (reservedBrowserPath.test(pathname) || standalonePaths.has(pathname)) return Option.none();
  const match = webRoutes.resolve(path);
  if (
    pdfPath.test(pathname) &&
    (Option.isNone(match) ||
      match.value.notFound ||
      Option.isNone(ViewModels.Routes.fromPath(path, "/")))
  ) {
    return Option.none();
  }
  return match.pipe(Option.orElse(() => webRoutes.resolve("/error/not-found")));
};

export const BrowserRoutes = {
  ...webRoutes,
  parse: (path: string) => Option.map(resolveWeb(path), (resolved) => resolved.route),
  resolve: resolveWeb,
};

const searchOrFragment = /[?#]/;
const reservedBrowserPath = /^\/(?:app|api|assets|fonts|mcp|\.well-known)(?:\/|$)/;
// Server-rendered discovery files and Markdown mirrors: the browser loads them as documents.
const standalonePaths: ReadonlySet<string> = new Set([
  "/manifest.webmanifest",
  "/llms.txt",
  "/llms-full.txt",
  "/robots.txt",
  "/sitemap.xml",
  ...Arr.map(DEVELOPER_DOCS, (page) => page.mirror),
  ...Arr.map(
    ["index", "android", "about", "contact", "privacy", "legal/privacy", "legal/terms"],
    (page) => `/${page}.md`,
  ),
]);
const pdfPath = /\.pdf$/i;
