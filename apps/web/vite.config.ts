// Vite provides native synchronous filesystem hooks to build-config plugins.

import { cpSync, existsSync, readFileSync, statSync } from "node:fs";
// Use native paths for the Vite host, including Windows.

import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { effectUiJsx } from "@kvitbit/effect-ui-jsx/vite";
import tailwindcss from "@tailwindcss/vite";
import * as Str from "effect/String";
import { defineConfig, type Plugin } from "vite";

const brandRoot = resolve(import.meta.dirname, "../../assets/brand");
const webManifestPath = join(brandRoot, "web/site.webmanifest");

const MIME: Readonly<Record<string, string>> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

const serveWebManifest = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
  const pathname = Str.split(req.url ?? "/", "?")[0] ?? "/";
  if (pathname !== "/" && pathname !== "") {
    next();
    return;
  }
  res.setHeader("content-type", "application/manifest+json; charset=utf-8");
  res.end(readFileSync(webManifestPath));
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
  cpSync(webManifestPath, join(out, "manifest.webmanifest"));
};

/**
 * Serves `assets/brand/**` at `/assets/brand/**` in dev and copies it into `dist/assets/brand`
 * on build, so the committed brand files stay the single source (DESIGN.md "Web assets").
 */
const brandAssets = (): Plugin => ({
  name: "kvitbit-brand-assets",
  configureServer(server) {
    server.middlewares.use("/manifest.webmanifest", serveWebManifest);
    server.middlewares.use("/assets/brand", serveBrandAsset);
  },
  writeBundle(options) {
    copyBrandBundle(options.dir ?? resolve(import.meta.dirname, "dist"));
  },
});

export default defineConfig({
  plugins: [effectUiJsx(), tailwindcss(), brandAssets()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    target: "es2022",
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
      "/docs/mcp.md": "http://localhost:8080",
      "/android.md": "http://localhost:8080",
      "/legal/privacy.md": "http://localhost:8080",
      "/legal/terms.md": "http://localhost:8080",
    },
  },
});
