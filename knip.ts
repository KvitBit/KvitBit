import type { KnipConfig } from "knip";

export default {
  // Discover Bun tests and the entry points launched by Expo, Vite, Alchemy, Nix, and the formal runner.
  includeEntryExports: false,
  workspaces: {
    ".": {
      entry: [
        "lint/**/*.test.ts",
        "scripts/check-import-cycles.mjs",
        "scripts/**/*.test.ts",
        "scripts/prepare-bun-tarball-cache.ts",
        "scripts/turbo-run/task-status.ts",
        "scripts/release/mobile-auto-release.ts",
        "issue-pool.config.ts",
        "formal/**/*.replay.test.ts",
        "formal/**/*.replay-fixture.ts",
      ],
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
        "**/*.test.{ts,tsx}",
      ],
    },
    "apps/server": {
      entry: ["src/{main,migrate,worker}.ts", "test/**/*.{test,integration}.ts"],
    },
    "apps/web": {
      entry: ["test/**/*.test.ts"],
      project: ["**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx}"],
    },
    "infra/alchemy": {
      entry: [
        "alchemy.run.ts",
        "preview.run.ts",
        "src/mail-forwarder/server.ts",
        "test/**/*.test.ts",
      ],
    },
    "packages/ui-port": { entry: ["test/**/*.test.ts", "test/theme/generate-default-theme.ts"] },
    "packages/effect-ui-jsx": {
      entry: ["test/**/*.test.{ts,mjs}", "test/fixtures/errors.tsx"],
      project: ["**/*.{ts,tsx,mjs}", "!test/fixtures/**"],
    },
    "packages/*": {
      entry: ["test/**/*.test.ts"],
    },
  },
} satisfies KnipConfig;
