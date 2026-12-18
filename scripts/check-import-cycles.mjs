/** biome-ignore-all lint/correctness/noNodejsModules: Bun provides these APIs for this CLI. */
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { parse } from "@babel/parser";
import * as babelTypes from "@babel/types";

const checkout = resolve(import.meta.dirname, "..");
const extensions = [".ts", ".tsx", ".etsx", ".mts", ".cts"];
const substitutions = new Map([
  [".js", [".ts", ".tsx", ".etsx"]],
  [".jsx", [".tsx"]],
  [".mjs", [".mts"]],
  [".cjs", [".cts"]],
]);
const ignored = new Set(["node_modules", "dist", ".git", ".cache", ".turbo", "coverage"]);
const isIgnored = (path) => path.split(sep).some((part) => ignored.has(part));
const relativeSpecifier = /^(?:\.\.?\/|\.\.?$)/;
const directorySpecifier = /(?:\/|(?:^|\/)\.\.?)$/;
const declarationFile = /\.d\.[cm]?ts$/;
const explicitModuleFile = /\.[cm]ts$/;
const comparePaths = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

function displayPath(file) {
  const fromCheckout = relative(checkout, file);
  if (fromCheckout === ".." || fromCheckout.startsWith(`..${sep}`)) {
    return relative(process.cwd(), file);
  }
  return fromCheckout;
}

function collectSources(path, files) {
  if (isIgnored(path)) return;
  const entry = lstatSync(path);
  if (entry.isDirectory()) {
    for (const name of readdirSync(path)) collectSources(join(path, name), files);
  } else if (extensions.includes(extname(path))) {
    const source = sourceFile(path);
    if (source !== undefined) files.add(source);
  }
}

function isFile(path) {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  } catch (error) {
    if (error.code === "ENOTDIR") return false;
    throw error;
  }
}

function sourceFile(path) {
  if (isIgnored(path) || !isFile(path)) return;
  const source = realpathSync(path);
  if (!isIgnored(source)) return source;
}

function resolveImport(file, specifier) {
  if (!relativeSpecifier.test(specifier)) return;
  const target = resolve(dirname(file), specifier);
  const extension = extname(target);
  const mapped = substitutions.get(extension);
  let fileCandidates = [];
  if (!directorySpecifier.test(specifier)) {
    if (extensions.includes(extension)) fileCandidates = [target];
    else if (mapped !== undefined) {
      // Bun and Vite use the explicit JavaScript file before any TypeScript fallback.
      if (isFile(target)) return;
      const stem = target.slice(0, -extension.length);
      fileCandidates = mapped.map((suffix) => stem + suffix);
    } else {
      fileCandidates = extensions.map((suffix) => target + suffix);
    }
  }
  const indexFiles = extensions.map((suffix) => join(target, `index${suffix}`));
  for (const candidate of [...fileCandidates, ...indexFiles]) {
    const source = sourceFile(candidate);
    if (source !== undefined) return source;
  }
}

function moduleSpecifier(node) {
  // The root Biome configuration uses the default ignoreTypes behavior.
  if (node.type === "ImportDeclaration") {
    if (node.importKind === "type") return;
    const { specifiers } = node;
    if (specifiers.length > 0 && specifiers.every((item) => item.importKind === "type")) return;
    return node.source.value;
  }
  if (node.type === "TSImportEqualsDeclaration" && node.importKind !== "type") {
    const reference = node.moduleReference;
    if (reference.type === "TSExternalModuleReference") return reference.expression.value;
  }
  if (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") {
    if (node.exportKind === "type") return;
    const { specifiers } = node;
    if (specifiers?.length > 0 && specifiers.every((item) => item.exportKind === "type")) return;
    return node.source?.value;
  }
  if (node.type === "ImportExpression") {
    const { source } = node;
    if (source.type === "StringLiteral") return source.value;
    if (source.type === "TemplateLiteral" && source.expressions.length === 0) {
      return source.quasis[0]?.value.cooked ?? undefined;
    }
  }
}

function importedFiles(file) {
  try {
    const plugins = [
      [
        "typescript",
        {
          dts: declarationFile.test(file),
          disallowAmbiguousJSXLike: explicitModuleFile.test(file),
        },
      ],
      "decorators",
    ];
    if (file.endsWith(".tsx") || file.endsWith(".etsx")) plugins.push("jsx");
    const tree = parse(readFileSync(file, "utf8"), {
      sourceType: "unambiguous",
      createImportExpressions: true,
      plugins,
    });
    const imports = new Set();
    const pending = [tree];
    while (pending.length > 0) {
      const node = pending.pop();
      const specifier = moduleSpecifier(node);
      if (specifier !== undefined) {
        const imported = resolveImport(file, specifier);
        if (imported !== undefined) imports.add(imported);
      }
      for (const key of babelTypes.VISITOR_KEYS[node.type]) {
        const child = node[key];
        if (Array.isArray(child)) {
          for (const item of child) {
            if (item) pending.push(item);
          }
        } else if (child) {
          pending.push(child);
        }
      }
    }
    return [...imports].sort(comparePaths);
  } catch (error) {
    throw new Error(`${displayPath(file)}: ${error.message}`, { cause: error });
  }
}

function findCycles(graph) {
  const cycles = [];
  const seen = new Set();
  const active = new Map();
  const chain = [];

  function visit(file) {
    seen.add(file);
    active.set(file, chain.length);
    chain.push(file);
    for (const dependency of graph.get(file)) {
      const start = active.get(dependency);
      if (start !== undefined) {
        cycles.push([...chain.slice(start), dependency]);
      } else if (!seen.has(dependency)) {
        visit(dependency);
      }
    }
    chain.pop();
    active.delete(file);
  }

  for (const file of [...graph.keys()].sort(comparePaths)) {
    if (!seen.has(file)) visit(file);
  }
  return cycles;
}

function main(paths) {
  if (paths.length === 0) {
    throw new Error("Usage: check-import-cycles.mjs <directory|file> [...]");
  }
  const files = new Set();
  for (const path of paths) collectSources(resolve(path), files);
  const graph = new Map();
  for (const file of files) {
    const imports = importedFiles(file);
    graph.set(file, imports);
    for (const dependency of imports) files.add(dependency);
  }
  const cycles = findCycles(graph);
  for (const cycle of cycles) {
    process.stderr.write(`Import cycle: ${cycle.map(displayPath).join(" -> ")}\n`);
  }
  return cycles.length > 0 ? 1 : 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 2;
}
