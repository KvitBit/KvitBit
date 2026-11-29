import { transformEtsx } from "@kvitbit/effect-ui-jsx";
import type { KnipConfig } from "knip";

export default {
  // Discover Bun tests and the entry points launched by Expo, Vite, Alchemy, Nix, and the formal runner.
  includeEntryExports: false,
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
        "lint/**/*.test.ts",
        "scripts/biome-etsx.mjs",
        "scripts/check-import-cycles.mjs",
        "scripts/**/*.test.ts",
        "scripts/prepare-bun-tarball-cache.ts",
        "scripts/release/mobile-auto-release.ts",
        "scripts/issue-pool/service.ts",
        "formal/**/*.replay.test.ts",
        "formal/**/*.replay-fixture.ts",
      ],
    },
    "apps/mobile": {
      expo: { config: ["app.json"] },
      "expo-router": { config: ["app.json"] },
      entry: [
        "app.config.ts",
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
      entry: ["test/**/*.test.ts", "e2e/**/*.spec.ts", "e2e/render.ts"],
      project: ["**/*.{js,cjs,mjs,jsx,ts,cts,mts,tsx,etsx}"],
      playwright: { config: ["e2e/playwright.config.ts"] },
    },
    "infra/alchemy": {
      entry: ["alchemy.run.ts", "src/mail-forwarder/server.ts", "test/**/*.test.ts"],
    },
    "packages/ui-port": { entry: ["test/**/*.test.ts", "test/theme/generate-default-theme.ts"] },
    "packages/effect-ui-jsx": {
      entry: [
        "server.mjs",
        "test/**/*.test.{ts,mjs}",
        "test/vite-entry.ts",
        "test/fixtures/errors.etsx",
      ],
      project: ["**/*.{ts,mjs,etsx}", "!test/fixtures/**"],
    },
    "packages/*": {
      entry: ["test/**/*.test.ts"],
    },
  },
} satisfies KnipConfig;
