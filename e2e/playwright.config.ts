import { defineConfig, devices, type Project } from "@playwright/test";
import { type E2EFlowId, loadE2EEnvironment } from "./env";

const env = loadE2EEnvironment();
process.env["KVITBIT_E2E_RUN_ID"] = env.runId;
const chromiumExecutable = process.env["KVITBIT_CHROMIUM_PATH"]?.trim() || "";

const FLOW_PROJECTS = {
  "public-auth": {
    name: "public-auth",
    dependencies: ["setup"],
    testMatch: "flows/public-auth.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  "workspace-team": {
    name: "workspace-team",
    dependencies: ["setup"],
    testMatch: "flows/workspace-team.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  invoicing: {
    name: "invoicing",
    dependencies: ["setup"],
    testMatch: "flows/invoicing.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  "proforma-credit": {
    name: "proforma-credit",
    dependencies: ["setup"],
    testMatch: "flows/proforma-credit.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  "templates-recurring": {
    name: "templates-recurring",
    dependencies: ["setup"],
    testMatch: "flows/templates-recurring.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  expenses: {
    name: "expenses",
    dependencies: ["setup"],
    testMatch: "flows/expenses.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  "contacts-pricelist": {
    name: "contacts-pricelist",
    dependencies: ["setup"],
    testMatch: "flows/contacts-pricelist.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  "payments-reminders": {
    name: "payments-reminders",
    dependencies: ["setup"],
    testMatch: "flows/payments-reminders.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  "share-links": {
    name: "share-links",
    dependencies: ["setup"],
    testMatch: "flows/share-links.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  "reports-exports": {
    name: "reports-exports",
    dependencies: ["setup"],
    testMatch: "flows/reports-exports.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  "settings-api-mcp": {
    name: "settings-api-mcp",
    dependencies: ["setup"],
    testMatch: ["flows/settings-api-mcp.pw.ts", "flows/settings-import.pw.ts"],
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  "pwa-ui": {
    name: "pwa-ui",
    dependencies: ["setup"],
    testMatch: "flows/pwa-ui.pw.ts",
    use: { ...devices["Pixel 5"], viewport: { width: 390, height: 844 } },
  },
  "roles-rbac": {
    name: "roles-rbac",
    dependencies: ["setup"],
    testMatch: "flows/roles-rbac.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
  "locale-cs": {
    name: "locale-cs",
    dependencies: ["setup"],
    testMatch: "flows/locale-cs.pw.ts",
    use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
  },
} satisfies Record<E2EFlowId, Project>;

const activeFlowProjects = env.selectedFlows.map((flowId) => FLOW_PROJECTS[flowId]);

/**
 * Full-stack composable Playwright E2E config targeting a disposable preview deploy.
 *
 * Concurrency model:
 * - One `setup` project (with `teardown: cleanup`) — zero extra dependency barriers.
 * - All selected flow projects depend only on `setup` and run concurrently across 6 workers,
 *   each owning isolated synthetic users and workspaces (`e2e+<runId>-<lane>@kvitbit.test`).
 * - `KVITBIT_E2E_FLOWS` (parsed via `.github/actions/kvitbit-e2e-flows/flows.mjs`) selects
 *   only the requested projects on PRs, or all 14 nightly.
 */
export default defineConfig({
  testDir: ".",
  outputDir: "./artifacts/results",
  fullyParallel: true,
  workers: env.ci ? 6 : 4,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  forbidOnly: env.ci,
  retries: env.ci ? 1 : 0,
  reporter: env.ci
    ? [["github"], ["list"], ["html", { outputFolder: "./artifacts/report", open: "never" }]]
    : "list",
  use: {
    baseURL: env.baseUrl,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    launchOptions: chromiumExecutable === "" ? {} : { executablePath: chromiumExecutable },
  },
  projects: [
    {
      name: "setup",
      teardown: "cleanup",
      testMatch: "setup.pw.ts",
    },
    {
      name: "cleanup",
      testMatch: "cleanup.pw.ts",
    },
    ...activeFlowProjects,
  ],
});
