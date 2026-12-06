import * as fs from "node:fs";
import { test as teardown } from "@playwright/test";
import * as Schema from "effect/Schema";
import { loadE2EEnvironment } from "./env";
import { RunContextSchema } from "./helpers/decode";

/**
 * Suite-level teardown: records completion timestamp in run-context.json.
 * Infrastructure teardown (Alchemy preview stack + Neon branch) runs in CI's `if: always()` step.
 */
teardown("finalize E2E run summary", () => {
  const env = loadE2EEnvironment();
  fs.rmSync(env.sharedSessionPath, { force: true });
  if (!fs.existsSync(env.runContextPath)) return;
  const current = Schema.decodeSync(Schema.fromJsonString(RunContextSchema))(
    fs.readFileSync(env.runContextPath, "utf8"),
  );
  fs.writeFileSync(
    env.runContextPath,
    JSON.stringify({ ...current, finishedAt: new Date().toISOString() }, null, 2),
  );
});
