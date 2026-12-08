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
 * Workspace tab roots and flat tab destinations use `router.navigate` so switching
 * tabs or sections never stacks duplicate screens onto a nested tab stack.
 */
const TAB_DESTINATIONS: ReadonlySet<Route["_tag"]> = new Set([
  "Dashboard",
  "Documents",
  "Expenses",
  "More",
  "Contacts",
  "Templates",
  "PriceList",
  "Settings",
  "Reports",
]);

export const isTabDestination = (route: Route): boolean => TAB_DESTINATIONS.has(route._tag);

export const navigate: {
  (options?: NavigationOptions): (route: Route) => void;
  (route: Route, options?: NavigationOptions): void;
} = Fn.dual(
  (args) => Predicate.hasProperty(args[0], "_tag"),
  (route: Route, options: NavigationOptions = {}) => {
    const href = hrefOf(route);
    if (options.replace === true) router.replace(href);
    else if (isTabDestination(route)) router.navigate(href);
    else router.push(href);
  },
);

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

/** Expo Router search params can be arrays; ui-port wants the first value. */
export const param = (value: string | ReadonlyArray<string> | undefined): string | undefined =>
  Predicate.isString(value) ? value : value?.[0];
