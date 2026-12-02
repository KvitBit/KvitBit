// Runs before installation and uses only Bun and platform APIs.
const cooldownMs = 604_800_000;
const registryVersion =
  /^((?:@[a-z0-9._-]+\/)?[a-z0-9._-]+)@(\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?)$/iu;

export function changedPackages(current, base = { packages: {} }) {
  const versions = new Map();
  for (const [path, entry] of Object.entries(current.packages)) {
    if (JSON.stringify(entry) === JSON.stringify(base.packages[path])) continue;
    const match = registryVersion.exec(entry[0]);
    if (match) versions.set(match[0], { id: match[0], name: match[1], version: match[2] });
  }
  return [...versions.values()];
}

async function json(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.json();
}

export async function advisories(packages, request = json) {
  const matches = [];
  for (let offset = 0; offset < packages.length; offset += 100) {
    const batch = packages.slice(offset, offset + 100);
    const queries = batch.map(({ name, version }) => ({
      package: { name, ecosystem: "npm" },
      version,
    }));
    const response = await request("https://api.osv.dev/v1/querybatch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ queries }),
    });
    if (response.results?.length !== batch.length) throw new Error("Incomplete OSV batch");
    response.results.forEach(({ vulns = [] }, index) => {
      for (const { id } of vulns) matches.push({ package: batch[index], id });
    });
  }
  return matches;
}

export async function cooldownFailures(packages, excludes, now = Date.now(), request = json) {
  const failures = [];
  for (let offset = 0; offset < packages.length; offset += 20) {
    const batch = packages.slice(offset, offset + 20);
    const dates = await Promise.all(
      batch.map(async ({ name, version }) => {
        const metadata = await request(`https://registry.npmjs.org/${encodeURIComponent(name)}`);
        return Date.parse(metadata.time?.[version]);
      }),
    );
    batch.forEach(({ id }, index) => {
      const age = now - dates[index];
      if (!Number.isFinite(age) || age < 0 || (age < cooldownMs && !excludes.includes(id))) {
        failures.push(id);
      }
    });
  }
  return failures;
}

export function exactExclusions(config) {
  const excludes = config.install?.minimumReleaseAgeExcludes ?? [];
  if (!excludes.every((entry) => registryVersion.test(entry))) {
    throw new Error("Cooldown exceptions must name exact package versions");
  }
  return excludes;
}

if (import.meta.main) {
  const [candidate, baseline, bunfig] = Bun.argv.slice(2);
  const readLock = async (path) => Bun.JSON5.parse(await Bun.file(path).text());
  const packages = changedPackages(
    await readLock(candidate),
    baseline ? await readLock(baseline) : undefined,
  );
  const matches = await advisories(packages);
  if (!baseline) {
    process.stdout.write(`${JSON.stringify(matches)}\n`);
  } else {
    const config = Bun.TOML.parse(await Bun.file(bunfig).text());
    if (config.install?.minimumReleaseAge !== cooldownMs / 1000)
      throw new Error("Expected a seven-day cooldown");
    const failures = await cooldownFailures(packages, exactExclusions(config));
    if (failures.length || matches.length) {
      process.stderr.write(
        `${JSON.stringify({ cooldown: failures, advisories: matches }, null, 2)}\n`,
      );
      process.exitCode = 3;
    }
  }
}
