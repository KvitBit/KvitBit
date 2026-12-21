/** All demo handlers backed by one shared `DemoStore`. Shell fixtures live in `./shell`. */
import { createDocumentRoutes } from "./documents";
import { routes as publicRoutes } from "./public";
import { createRecordRoutes } from "./records";
import type { DemoRoute } from "./router";
import { createSettingsRoutes } from "./settings";
import { routes as shell } from "./shell";
import { createDemoStore, type DemoStore, defaultDemoStore } from "./store";

export { createDemoStore, type DemoStore } from "./store";

/** Builds the complete, deduplicated demo route table over one shared fixture store. */
export const createDemoRoutes = (
  store: DemoStore = createDemoStore(),
): ReadonlyArray<DemoRoute> => [
  ...shell,
  ...publicRoutes,
  ...createDocumentRoutes(store),
  ...createRecordRoutes(store),
  ...createSettingsRoutes(store),
];

export const demoRoutes: ReadonlyArray<DemoRoute> = createDemoRoutes(defaultDemoStore);
