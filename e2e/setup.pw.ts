import * as fs from "node:fs";
import { expect, test as setup } from "@playwright/test";
import { loadE2EEnvironment } from "./env";
import { saveSharedUser } from "./helpers/bootstrap";
import { MailpitClient } from "./helpers/mailpit";

/**
 * Single setup barrier for the entire E2E run:
 * 1. Verifies preview server `/healthz`, `/readyz`, and `robots.txt` (`Disallow: /`).
 * 2. Verifies Mailpit SMTP sink HTTP API is reachable.
 * 3. Writes `e2e/artifacts/run-context.json` so all parallel flow lanes start immediately.
 */
setup("verify preview readiness and initialize run context", async ({ request }) => {
  const env = loadE2EEnvironment();
  fs.mkdirSync(env.artifactsDir, { recursive: true });

  // Cloud Run reserves external /healthz at GFE; /readyz exercises both process liveness and DB connectivity.
  const [readyz, robots] = await Promise.all([
    request.get(`${env.baseUrl}/readyz`),
    request.get(`${env.baseUrl}/robots.txt`),
  ]);

  expect(readyz.ok(), `/readyz returned ${readyz.status()}`).toBe(true);
  expect(robots.ok(), `/robots.txt returned ${robots.status()}`).toBe(true);
  expect(await robots.text()).toContain("Disallow: /");

  const mailpit = new MailpitClient(env);
  const info = await mailpit.info();
  expect(info.Version).toBeTruthy();

  if (env.selectedFlows.some((flow) => flow !== "public-auth" && flow !== "workspace-team")) {
    await saveSharedUser(env);
  }

  fs.writeFileSync(
    env.runContextPath,
    JSON.stringify(
      {
        runId: env.runId,
        startedAt: new Date().toISOString(),
        selectedFlows: env.selectedFlows,
        mailpitVersion: info.Version,
      },
      null,
      2,
    ),
  );
});
