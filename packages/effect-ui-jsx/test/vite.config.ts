// @effect-diagnostics-next-line nodeBuiltinImport:off - Vite config runs in the build host.
import { resolve } from "node:path";
import { effectUiJsx } from "@kvitbit/effect-ui-jsx/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [effectUiJsx(), tailwindcss()],
  build: {
    ssr: resolve(import.meta.dirname, "vite-entry.ts"),
    sourcemap: true,
    ssrEmitAssets: true,
    target: "node22",
  },
});
