import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export const checkout = resolve(import.meta.dirname, "..");
export const biome = join(checkout, "node_modules/.bin/biome");

function hasEntry(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return false;
  }
}

export function mirrorConfig(repoRoot, directory) {
  const config = Bun.JSONC.parse(readFileSync(join(repoRoot, "biome.jsonc"), "utf8"));
  config.vcs = { ...config.vcs, enabled: false };
  writeFileSync(join(directory, "biome.jsonc"), JSON.stringify(config));

  const lintDir = join(directory, "lint");
  mkdirSync(lintDir);
  for (const filename of readdirSync(join(repoRoot, "lint")).filter((name) =>
    name.endsWith(".grit"),
  )) {
    copyFileSync(join(repoRoot, "lint", filename), join(lintDir, filename));
  }
}

function mirrorContext(repoRoot, directory, paths) {
  const parents = new Set([""]);
  for (const path of paths) {
    for (let parent = dirname(path); parent !== "."; parent = dirname(parent)) {
      parents.add(parent);
    }
  }
  // Biome resolves dependencies relative to the mirror. Link the rest of the
  // checkout for lookup, keeping every linted file and all GritQL rules real.
  for (const parent of parents) {
    mkdirSync(join(directory, parent), { recursive: true });
    for (const name of readdirSync(join(repoRoot, parent))) {
      const path = join(parent, name);
      if (parents.has(path) || (parent === "" && [".git", "biome.jsonc", "lint"].includes(name)))
        continue;
      const source = join(repoRoot, path);
      const destination = join(directory, path);
      if (name === "package.json") copyFileSync(source, destination);
      else symlinkSync(source, destination, lstatSync(source).isDirectory() ? "junction" : "file");
    }
  }
}

function collectEtsx(path, files) {
  const entry = lstatSync(path);
  if (entry.isDirectory()) {
    for (const name of readdirSync(path)) {
      if (["node_modules", "dist", "coverage", ".git", ".turbo", ".cache"].includes(name)) continue;
      collectEtsx(join(path, name), files);
    }
  } else if (path.endsWith(".etsx")) {
    files.add(path);
  }
}

export async function runBiome({
  repoRoot = checkout,
  cwd = process.cwd(),
  tempRoot = tmpdir(),
  mode,
  write = false,
  paths,
}) {
  if (!["check", "format"].includes(mode) || (write && mode !== "format") || paths.length === 0) {
    throw new Error("Usage: biome-etsx.mjs (check | format [--write]) <directory|file.etsx> [...]");
  }

  const sources = new Set();
  for (const path of paths) {
    const source = resolve(cwd, path);
    if (lstatSync(source).isDirectory()) collectEtsx(source, sources);
    else sources.add(source);
  }
  if (sources.size === 0) return { status: 0, stdout: "", stderr: "" };

  const files = new Map();
  for (const source of sources) {
    const original = relative(repoRoot, source);
    if (!original.endsWith(".etsx") || original.startsWith(`..${sep}`) || isAbsolute(original)) {
      throw new Error(`Expected a repo-relative .etsx file, got ${source}`);
    }
    const mirror = `${original.slice(0, -4)}tsx`;
    if (hasEntry(join(repoRoot, mirror))) {
      throw new Error(`Cannot mirror ${original}: sibling ${mirror} already exists.`);
    }
    if (realpathSync(source) !== source || !lstatSync(source).isFile()) {
      throw new Error(`Expected a regular file without symlinks, got ${original}`);
    }
    files.set(mirror, { original, source });
  }

  const directory = mkdtempSync(join(tempRoot, "biome-etsx-"));
  try {
    mirrorConfig(repoRoot, directory);
    mirrorContext(repoRoot, directory, files.keys());
    for (const [path, file] of files) {
      const destination = join(directory, path);
      mkdirSync(dirname(destination), { recursive: true });
      if (write) {
        file.before = readFileSync(file.source);
        writeFileSync(destination, file.before);
      } else {
        copyFileSync(file.source, destination);
      }
    }

    const proc = Bun.spawn(
      [
        process.execPath,
        biome,
        mode,
        "--colors=off",
        "--error-on-warnings",
        "--max-diagnostics=none",
        ...(write ? ["--write"] : []),
        "--",
        ...files.keys(),
      ],
      { cwd: directory, stdout: "pipe", stderr: "pipe" },
    );
    const [status, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);

    if (write && proc.signalCode === null) {
      const updates = [];
      for (const [path, { source, before, original }] of files) {
        const formatted = readFileSync(join(directory, path));
        if (formatted.equals(before)) continue;
        if (realpathSync(source) !== source || !before.equals(readFileSync(source))) {
          throw new Error(`${original} changed during formatting. Re-run the formatter.`);
        }
        updates.push({ source, formatted });
      }
      for (const { source, formatted } of updates) writeFileSync(source, formatted);
    }

    const escapeRegex = (path) => path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const mirroredPaths = [...files.keys()].map(escapeRegex).join("|");
    const pattern = new RegExp(
      `^(?:${escapeRegex(directory + sep)})?(${mirroredPaths})(?=:\\d+| format)`,
      "gm",
    );
    const remap = (output) => output.replace(pattern, (_, path) => files.get(path).original);
    return {
      status,
      stdout: remap(stdout),
      stderr: remap(stderr),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2);
  const [write, paths] = args[0] === "--write" ? [true, args.slice(1)] : [false, args];
  try {
    const result = await runBiome({ mode, write, paths });
    process.stdout.write(result.stdout);
    process.stderr.write(result.stderr);
    process.exitCode = result.status;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
