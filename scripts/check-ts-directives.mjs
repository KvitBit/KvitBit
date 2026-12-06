/** biome-ignore-all lint/correctness/noNodejsModules: Bun provides these APIs for this CLI. */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { parse } from "@babel/parser";

const sourceFile = /\.(?:[cm]?[jt]s|[jt]sx|etsx)$/;
const typescriptFile = /\.(?:[cm]?ts|tsx|etsx)$/;
const ignoredDirectories = new Set([
  ".git",
  ".cache",
  ".turbo",
  "coverage",
  "dist",
  "node_modules",
]);
const declarationFile = /\.d\.[cm]?ts$/;
const jsxFile = /\.(?:[jt]sx|etsx|[cm]?js)$/;
const lineBreak = /\r\n|[\n\r\u2028\u2029]/;
// TypeScript accepts a suppression directive even when its explanation has no separator.
const directive = /^[/\s*]*(@ts-(?:expect-error|ignore|nocheck))/i;

function findDirectives(file, source) {
  const plugins = ["decorators"];
  if (typescriptFile.test(file)) {
    plugins.push(["typescript", { dts: declarationFile.test(file) }]);
  }
  if (jsxFile.test(file)) plugins.push("jsx");

  // CommonJS modules can return from Node's wrapper, including in .js files.
  const tree = parse(source, {
    sourceType: "unambiguous",
    allowReturnOutsideFunction: true,
    plugins,
  });
  const matches = [];
  for (const comment of tree.comments) {
    const lines = comment.value.split(lineBreak);
    for (const [offset, line] of lines.entries()) {
      const match = directive.exec(line);
      if (match) matches.push({ line: comment.loc.start.line + offset, directive: match[1] });
    }
  }
  return matches;
}

function collectSources(path, files) {
  const entry = lstatSync(path);
  if (entry.isDirectory()) {
    for (const name of readdirSync(path).sort()) {
      if (!ignoredDirectories.has(name)) collectSources(join(path, name), files);
    }
  } else if (entry.isFile() && sourceFile.test(path)) {
    files.add(path);
  }
}

if (import.meta.main) {
  const paths = process.argv.slice(2);
  const files = new Set();
  for (const path of paths.length === 0 ? ["."] : paths) collectSources(path, files);
  for (const file of files) {
    for (const match of findDirectives(file, readFileSync(file, "utf8"))) {
      process.stderr.write(
        `${file}:${match.line}: ${match.directive} is forbidden. Fix the type error or use expectTypeOf from bun:test for type tests.\n`,
      );
      process.exitCode = 1;
    }
  }
}
