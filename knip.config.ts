import { transformEtsx } from "@kvitbit/effect-ui-jsx";
import type { KnipConfig } from "knip";

export default {
  // Discover Bun tests and the entry points launched by Expo, Vite, Alchemy, Nix, and the formal runner.
  includeEntryExports: false,
  ignoreIssues: {
    // Generated OpenAPI clients (verified by `check:cnb`).
    "**/generated/**": ["exports", "types", "duplicates"],
    // ExpensePatch intentionally aliases ExpenseInput in the domain contract.
    "packages/domain/src/modules/expenses.ts": ["duplicates"],
    // Loaded dynamically from Vite's built SSR output in tooling.test.mjs.
    "packages/effect-ui-jsx/test/vite-entry.ts": ["exports"],
    // Deployed byte-for-byte to the T3 workflow runtime; it exports more than the repo imports.
    "scripts/alert-inbox/workflow/kvitbit-alert-inbox-lib/gcm.ts": ["exports", "types"],
    // Intentional error fixture checked by tooling.test.mjs.
    "packages/effect-ui-jsx/test/fixtures/errors.etsx": ["unresolved", "exports", "types"],
  },
  compilers: {
    etsx: (source, fileName) => {
      const result = transformEtsx(source, { fileName });
      const diagnostic = result.diagnostics?.[0];
      if (diagnostic !== undefined) throw new Error(`${fileName}: ${diagnostic.messageText}`);
      return result.text;
    },
  },
  workspaces: {
    ".": {
      entry: [
        ".github/actions/kvitbit-e2e-flows/{cli,publish-status}.mjs",
        ".github/actions/kvitbit-e2e-flows/flows.d.mts",
        "lint/**/*.test.ts",
        "scripts/**/*.test.{ts,mjs}",
        "scripts/dependency-updates/plan.mjs",
        "scripts/prepare-bun-tarball-cache.ts",
        "scripts/turbo-run/task-status.ts",
        "issue-pool.config.ts",
        "formal/**/*.replay.test.ts",
        "formal/**/*.replay-fixture.ts",
      ],
      // Invoked via `bun --cwd packages/{core,domain} mutant-cafe` in root scripts.
      ignoreDependencies: ["mutant-cafe"],
    },
    "apps/mobile": {
      expo: { config: ["app.json"] },
      "expo-router": { config: ["app.json"] },
      entry: [
        "app.config.ts",
        "benchmark/index.ts",
        "plugins/with-android-platform-modules.cjs",
        "plugins/with-android-release-signing.cjs",
        "app/**/*.{ts,tsx}",
        "src/**/*.{web,native}.{ts,tsx}",
        "src/testing/sqlite-crash.ts",
        "**/*.test.{ts,tsx}",
      ],
    },
    "apps/server": {
      entry: ["src/{main,migrate,worker}.ts", "test/**/*.{test,integration,contention}.ts"],
    },
    "apps/web": {
      entry: ["public/push-sw.js", "src/entry-server.ts", "test/**/*.test.ts"],
      project: ["**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx,etsx,css}", "!test/verify/fixtures/**"],
    },
    "infra/alchemy": {
      entry: [
        "alchemy.run.ts",
        "preview.run.ts",
        "src/mail-forwarder/server.ts",
        "test/**/*.test.ts",
      ],
    },
    "packages/cli": {
      includeEntryExports: true,
      entry: ["src/main.ts", "test/**/*.test.ts"],
    },
    "packages/domain": {
      includeEntryExports: true,
      entry: ["test/**/*.test.ts", "test/closed-contract.ts"],
    },
    "packages/ui-port": {
      includeEntryExports: true,
      entry: ["test/**/*.test.ts", "test/theme/generate-default-theme.ts"],
    },
    "packages/effect-ui-jsx": {
      includeEntryExports: true,
      vite: { config: ["test/vite.config.ts"] },
      entry: ["test/**/*.test.{ts,mjs}", "test/vite-entry.ts", "test/fixtures/errors.etsx"],
      project: ["**/*.{ts,mjs,etsx,css}", "!test/fixtures/**"],
    },
    "packages/*": {
      includeEntryExports: true,
      entry: ["test/**/*.test.ts"],
    },
  },
} satisfies KnipConfig;
