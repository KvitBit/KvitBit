import { cooldownFailures, exactExclusions } from "./scan.mjs";

const versionPin = /^([~^]?)(\d+)\.\d+\.\d+(?:-([\w]+(?:[.-][\w]+)*))?$/u;
const sections = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
const excluded = new Set(["crapload", "@effect/ui"]);

export function dependencyGroups(workspaces) {
  const groups = new Map();
  for (const [directory, manifest] of Object.entries(workspaces)) {
    for (const section of sections) {
      for (const [name, pin] of Object.entries(manifest[section] ?? {})) {
        if (excluded.has(name) || !versionPin.test(pin)) continue;
        const entries = groups.get(name) ?? [];
        entries.push({ directory, section, pin });
        groups.set(name, entries);
      }
    }
  }
  return groups;
}

// SemVer ranks beta.test-export-fix-4 above beta.87. Only the numeric counter
// may vary within a track.
const numericCounter = /\.\d+$/u;
const releaseTrack = (prerelease) => prerelease?.replace(numericCounter, "");

export function selectUpdates(entries, metadata, now = Date.now()) {
  const latest = metadata["dist-tags"]?.latest;
  const pins = entries.map(({ pin }) => pin.slice(versionPin.exec(pin)[1].length));
  const prerelease = releaseTrack(versionPin.exec(pins[0])[3]);
  const track =
    prerelease && pins.every((pin) => releaseTrack(versionPin.exec(pin)[3]) === prerelease)
      ? prerelease
      : undefined;
  const versions = Object.keys(metadata.versions)
    .filter((version) => {
      const match = versionPin.exec(version);
      if (!match) return false;
      if (match[3])
        return releaseTrack(match[3]) === track && match[2] === versionPin.exec(pins[0])[2];
      return versionPin.test(latest) && Bun.semver.order(version, latest) <= 0;
    })
    .filter((version) => now - Date.parse(metadata.time?.[version]) >= 604_800_000)
    .sort((left, right) => Bun.semver.order(right, left));
  const pending = versions.filter((version) => {
    const comparisons = pins.map((pin) => Bun.semver.order(version, pin));
    return comparisons.every((comparison) => comparison >= 0) && comparisons.includes(1);
  });
  const biggestMajor = Math.max(...pins.map((pin) => Number(pin.split(".")[0])));
  const smallestMajor = Math.min(...pins.map((pin) => Number(pin.split(".")[0])));
  const major = pending.find((version) => Number(version.split(".")[0]) > biggestMajor);
  const compatible = pending.find((version) => Number(version.split(".")[0]) === smallestMajor);
  return { major, compatible };
}

export function updateManifests(workspaces, name, entries, version) {
  const directories = new Set();
  for (const { directory, section, pin } of entries) {
    directories.add(directory);
    workspaces[directory][section][name] = `${versionPin.exec(pin)[1]}${version}`;
  }
  // Effect's React Native adapter otherwise resolves a second native SQLite driver.
  if (name === "effect" || name === "@op-engineering/op-sqlite") {
    workspaces[""].overrides[name] = version;
    directories.add("");
  }
  // Alchemy pins both packages. Keep one Effect service identity across its providers.
  if (name === "@distilled.cloud/neon") {
    workspaces[""].overrides[name] = version;
    workspaces[""].overrides["@distilled.cloud/core"] = version;
    directories.add("");
  }
  return directories;
}

if (import.meta.main) {
  const [command, name, target] = Bun.argv.slice(2);
  const readLock = async (path) => Bun.JSON5.parse(await Bun.file(path).text());
  if (command === "prune") {
    const file = Bun.file("bunfig.toml");
    const content = await file.text();
    const exclusions = exactExclusions(Bun.TOML.parse(content));
    const entries = exclusions.map((id) => {
      const separator = id.lastIndexOf("@");
      return { id, name: id.slice(0, separator), version: id.slice(separator + 1) };
    });
    const stillYoung = await cooldownFailures(entries, []);
    if (stillYoung.length !== exclusions.length) {
      await file.write(
        content.replace(
          /^minimumReleaseAgeExcludes\s*=\s*\[[^\]]*\]/mu,
          `minimumReleaseAgeExcludes = ${JSON.stringify(stillYoung)}`,
        ),
      );
    }
  } else {
    const lock = await readLock("bun.lock");
    const manifests = Object.fromEntries(
      await Promise.all(
        Object.keys(lock.workspaces).map(async (directory) => [
          directory,
          await Bun.file(`${directory === "" ? "." : directory}/package.json`).json(),
        ]),
      ),
    );
    const groups = dependencyGroups(manifests);
    if (command === "apply") {
      const entries = groups.get(name);
      for (const directory of updateManifests(manifests, name, entries, target)) {
        await Bun.write(
          `${directory === "" ? "." : directory}/package.json`,
          `${JSON.stringify(manifests[directory], null, 2)}\n`,
        );
      }
    } else {
      const npmMetadata = async (packageName) => {
        const response = await fetch(
          `https://registry.npmjs.org/${encodeURIComponent(packageName)}`,
          { signal: AbortSignal.timeout(30_000) },
        );
        if (!response.ok) throw new Error(`${packageName}: HTTP ${response.status}`);
        return response.json();
      };
      for (const [packageName, entries] of groups) {
        const { major, compatible } = selectUpdates(entries, await npmMetadata(packageName));
        if (major) process.stdout.write(`major\t${packageName}\t${major}\n`);
        if (compatible) process.stdout.write(`candidate\t${packageName}\t${compatible}\n`);
      }
    }
  }
}
