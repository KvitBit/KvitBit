import * as Effect from "effect/Effect";
import * as Str from "effect/String";
import { apiOrigin, ROUTE_BASE } from "../config/env";
import { createPageviewTracker } from "./analytics";
import { fetchPublicConfig } from "./public-api";
import { runMobileEffect } from "./request-intent";

let track: ReturnType<typeof createPageviewTracker> | undefined;

const loadAnalyticsConfig = fetchPublicConfig({
  origin: apiOrigin(),
  timeout: "10 seconds",
}).pipe(
  Effect.map((config) => config.analytics),
  Effect.orElseSucceed(() => undefined),
);

const loadConfig = () => runMobileEffect(loadAnalyticsConfig);

export const trackWebPageview = (pathname: string): void => {
  const location = globalThis.location;
  if (location === undefined) return;
  track ??= createPageviewTracker({ origin: location.origin, loadConfig });
  track(Str.slice(0, -1)(ROUTE_BASE) + pathname);
};
