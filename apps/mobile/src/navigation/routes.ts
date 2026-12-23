/**
 * ui-port Route values to expo-router hrefs. Expo Router adds the `/app` base itself
 * (app.json experiments.baseUrl), so hrefs use base "/".
 */
import type { WorkspaceSlug } from "@kvitbit/domain/contract";
import { type Route, Routes } from "@kvitbit/ui-port/view-models";
import * as Fn from "effect/Function";
import * as Predicate from "effect/Predicate";
import { router } from "expo-router";
import type { AccountTab } from "../features/account/account-tab";

export const hrefOf = (route: Route): string => Routes.toPath(route, "/");

interface NavigationOptions {
  readonly replace?: boolean;
}

/**
 * Stack-backed tab roots use `router.navigate`. Their nested `TabRootStack`
 * overrides `NAVIGATE` to `index` to reset any deeper or stranded stack
 * atomically without dispatching `POP_TO_TOP`.
 */
const STACK_TAB_ROOTS: ReadonlySet<Route["_tag"]> = new Set([
  "Documents",
  "Expenses",
  "BankMovements",
  "Contacts",
  "Templates",
]);

/** Flat tab destinations (no nested stack) use `router.navigate`. */
const FLAT_TAB_DESTINATIONS: ReadonlySet<Route["_tag"]> = new Set([
  "Dashboard",
  "More",
  "PriceList",
  "Settings",
  "Reports",
]);

export const isStackTabRoot = (route: Route): boolean => STACK_TAB_ROOTS.has(route._tag);
export const isFlatTabDestination = (route: Route): boolean =>
  FLAT_TAB_DESTINATIONS.has(route._tag);

export const navigate: {
  (options?: NavigationOptions): (route: Route) => void;
  (route: Route, options?: NavigationOptions): void;
} = Fn.dual(
  (args) => Predicate.hasProperty(args[0], "_tag"),
  (route: Route, options: NavigationOptions = {}) => {
    const href = hrefOf(route);
    if (options.replace === true) router.replace(href);
    else if (isStackTabRoot(route) || isFlatTabDestination(route)) router.navigate(href);
    else router.push(href);
  },
);

export const backOrReplace = (fallback: Route): void => {
  if (router.canGoBack()) router.back();
  else navigate(fallback, { replace: true });
};

export const openWorkspaceAccount = ({
  ws,
  tab,
}: {
  readonly ws: WorkspaceSlug;
  readonly tab?: AccountTab;
}): void =>
  tab === undefined
    ? router.navigate({ pathname: "/w/[ws]/account", params: { ws } })
    : router.navigate({ pathname: "/w/[ws]/account/[tab]", params: { ws, tab } });

export const openWorkspaceSettings = ({ ws }: { readonly ws: WorkspaceSlug }): void =>
  router.navigate({ pathname: "/w/[ws]/settings", params: { ws } });

/** Expo Router search params can be arrays; ui-port wants the first value. */
export const param = (value: string | ReadonlyArray<string> | undefined): string | undefined =>
  Predicate.isString(value) ? value : value?.[0];

/** The dedicated Sync screen (ADR-0018 L3); a hidden workspace tab like Settings. */
export const openWorkspaceSync = ({ ws }: { readonly ws: WorkspaceSlug }): void =>
  router.navigate({ pathname: "/w/[ws]/sync", params: { ws } });
