import { demoRoutes } from "./index";
import { installDemoFetch } from "./router";

/** Answers the web app's API calls from the demo fixtures; loaded only by demo builds. */
export const installDemo = (run: Parameters<typeof installDemoFetch>[0]["run"]): void =>
  installDemoFetch({ routes: demoRoutes, run });
