// Vite provides native synchronous filesystem hooks to build-config plugins.

import { cpSync, existsSync, readFileSync, statSync } from "node:fs";
// Use native paths for the Vite host, including Windows.

import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { effectUiJsx } from "@kvitbit/effect-ui-jsx/vite";
import tailwindcss from "@tailwindcss/vite";
import * as Arr from "effect/Array";
import * as Str from "effect/String";
import { defineConfig, type Plugin, type Rolldown } from "vite";

const brandRoot = resolve(import.meta.dirname, "../../assets/brand");

const MIME: Readonly<Record<string, string>> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

const resolveBrandFile = (rawUrl: string | undefined): string | undefined => {
  const file = join(brandRoot, decodeURIComponent(Str.split(rawUrl ?? "/", "?")[0] ?? "/"));
  return Str.startsWith(brandRoot)(file) && existsSync(file) && statSync(file).isFile()
    ? file
    : undefined;
};

const serveBrandAsset = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
  const file = resolveBrandFile(req.url);
  if (file === undefined) {
    next();
    return;
  }
  res.setHeader("content-type", MIME[extname(file)] ?? "application/octet-stream");
  res.end(readFileSync(file));
};

const copyBrandBundle = (out: string) => {
  for (const dir of ["web", "lockup", "pattern"]) {
    cpSync(join(brandRoot, dir), join(out, "assets/brand", dir), { recursive: true });
  }
  for (const mark of [
    "kvitbit-mark-light.svg",
    "kvitbit-mark-dark.svg",
    "kvitbit-loader-light.svg",
    "kvitbit-loader-dark.svg",
  ]) {
    cpSync(join(brandRoot, mark), join(out, "assets/brand", mark));
  }
};

/**
 * Serves `assets/brand/**` at `/assets/brand/**` in dev and copies it into `dist/assets/brand`
 * on build, so the committed brand files stay the single source (DESIGN.md "Web assets").
 */
const brandAssets = (): Plugin => ({
  name: "kvitbit-brand-assets",
  configureServer(server) {
    server.middlewares.use("/assets/brand", serveBrandAsset);
  },
  writeBundle(options) {
    const out = options.dir ?? resolve(import.meta.dirname, "dist");
    if (Str.endsWith("dist-ssr")(out)) return;
    copyBrandBundle(out);
  },
});

/**
 * Preloads every chunk the entry imports in stages (src/entry.ts): they download in parallel with
 * the entry, and each stage still evaluates in a task of its own.
 */
const stageChunks = (
  bundle: Rolldown.OutputBundle,
  entry: Rolldown.OutputChunk,
): ReadonlyArray<string> => {
  const files = new Set<string>();
  const visit = (file: string): void => {
    const out = bundle[file];
    if (out?.type !== "chunk" || files.has(file)) return;
    files.add(file);
    for (const dep of out.imports) visit(dep);
  };
  for (const file of entry.dynamicImports) visit(file);
  // The entry and its static imports already load from the HTML.
  for (const file of [entry.fileName, ...entry.imports]) files.delete(file);
  return Array.from(files);
};

const preloadStages = (): Plugin => ({
  name: "kvitbit-preload-stages",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler: (html, { bundle, chunk }) =>
      bundle === undefined || chunk === undefined
        ? html
        : {
            html,
            tags: Arr.map(stageChunks(bundle, chunk), (file) => ({
              tag: "link",
              attrs: { rel: "modulepreload", crossorigin: true, href: `/${file}` },
              injectTo: "head" as const,
            })),
          },
  },
});

// Pure modules: no package listed here imports for side effects or mutates shared state on load.
const workspaceSource =
  /[\\/]packages[\\/](?:api-contract|domain|ui-port|effect-ui-jsx|brand)[\\/]src[\\/]/;

export default defineConfig({
  plugins: [effectUiJsx(), tailwindcss(), brandAssets(), preloadStages()],
  ssr: {
    noExternal: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    target: "es2022",
    rolldownOptions: {
      // The workspace packages export through barrels and define schemas at module scope, so
      // without this every module of @kvitbit/api-contract, domain and ui-port is evaluated at boot.
      treeshake: {
        moduleSideEffects: (id) => (workspaceSource.test(id) ? false : undefined),
      },
      output: {
        codeSplitting: {
          groups: [
            // The SDK's lazy imports depend on Vite's preload helper; without its own chunk the
            // helper joins the SDK group and the entry would load the whole SDK to reach it.
            { name: "preload-helper", test: /vite[\\/]preload-helper/, priority: 2 },
            // UI SDK modules shared by element families go in one chunk instead of dozens of
            // small ones; what only one family uses stays in that family's on-demand chunk.
            { name: "ui-sdk", test: /[\\/]@ui-sdk[\\/]/, minShareCount: 2, priority: 1 },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": "http://localhost:8080",
      "/mcp": "http://localhost:8080",
      "/llms.txt": "http://localhost:8080",
      "/llms-full.txt": "http://localhost:8080",
      "/robots.txt": "http://localhost:8080",
      "/sitemap.xml": "http://localhost:8080",
      "/.well-known": "http://localhost:8080",
      "/index.md": "http://localhost:8080",
      // Doc pages are web SSR routes; only their Markdown mirrors come from the server. The
      // config loader runs under Node and cannot import the api-contract registry.
      "^/(?:developers|docs/[a-z]+)\\.md(?:\\?|$)": "http://localhost:8080",
      "/android.md": "http://localhost:8080",
      "/about.md": "http://localhost:8080",
      "/contact.md": "http://localhost:8080",
      "/privacy.md": "http://localhost:8080",
      "/legal/privacy.md": "http://localhost:8080",
      "/legal/terms.md": "http://localhost:8080",
    },
  },
});
