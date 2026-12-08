import type { DocumentKind, DocumentSettlement, DocumentStatus } from "@kvitbit/domain";
import * as Fn from "effect/Function";
import * as Option from "effect/Option";
import * as EffectRecord from "effect/Record";
import * as Schema from "effect/Schema";
import { type PageContext, RouteCases } from "../../app/page";
import { href } from "../../app/routing";

// Kept out of documents.etsx so the route switch can key the lazily loaded page.
const Route = RouteCases.Documents;
type Route = typeof Route.Type;

export type QueryPatch = Partial<{
  text: string | undefined;
  status: DocumentStatus | undefined;
  kind: DocumentKind | undefined;
  settlement: DocumentSettlement | undefined;
  overdue: boolean | undefined;
}>;

const routeWithQueryImpl = (route: Route, patch: QueryPatch): Route => {
  const filtered = EffectRecord.filter<string, string | boolean | undefined>(
    { ...route.query, ...patch },
    (value) => value !== undefined && value !== "" && value !== false,
  );
  const query = Option.getOrElse(
    Schema.decodeOption(Route.fields.query)(filtered),
    () => route.query,
  );
  return { _tag: "Documents", ws: route.ws, query };
};

export const routeWithQuery: {
  (patch: QueryPatch): (route: Route) => Route;
  (route: Route, patch: QueryPatch): Route;
} = Fn.dual(2, routeWithQueryImpl);

export const withoutText = (route: Route): Route => routeWithQuery(route, { text: undefined });

/**
 * Pages are keyed by path, so the search text is left out: a text-only URL change keeps the page,
 * and the search box keeps focus.
 */
export const instanceKey = ({ route, path }: PageContext): string =>
  route._tag === "Documents" ? href(withoutText(route)) : path;
