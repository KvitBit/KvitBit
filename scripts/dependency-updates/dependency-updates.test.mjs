import { expect, test } from "bun:test";
import { dependencyGroups, selectUpdates, updateManifests } from "./plan.mjs";
import { advisories, changedPackages, cooldownFailures, exactExclusions } from "./scan.mjs";
import { advisoryTicket, publishTickets } from "./tickets.mjs";

const base = {
  packages: {
    tool: ["tool@1.2.3", "", {}, "sha512-a"],
    workspace: ["workspace@workspace:lib"],
  },
};
const current = {
  packages: {
    ...base.packages,
    tool: ["tool@1.2.3", "", {}, "sha512-b"],
    "tool/alias": ["@scope/actual@2.0.0", "", {}, "sha512-c"],
  },
};
const changed = changedPackages(current, base);

test("checks changed registry resolutions, including an alias and a changed digest", () => {
  expect(changed.map(({ id }) => id)).toEqual(["tool@1.2.3", "@scope/actual@2.0.0"]);
  expect(changedPackages(current, current)).toEqual([]);
});

test("enforces an exact seven-day cutoff and rejects unknown publication times", async () => {
  const cutoff = Date.parse("2026-01-08T00:00:00Z");
  const metadata = async () => ({
    time: { "1.2.3": "2026-01-01T00:00:00Z", "2.0.0": "2026-01-01T00:00:01Z" },
  });
  expect(await cooldownFailures(changed, [], cutoff, metadata)).toEqual(["@scope/actual@2.0.0"]);
  expect(await cooldownFailures(changed, ["@scope/actual@2.0.0"], cutoff, metadata)).toEqual([]);
  expect(await cooldownFailures(changed, ["tool@1.2.3"], cutoff, async () => ({}))).toHaveLength(2);
  expect(() => exactExclusions({ install: { minimumReleaseAgeExcludes: ["tool"] } })).toThrow();
});

test("associates OSV findings with queried versions and rejects incomplete responses", async () => {
  const request = (_url, options) => {
    expect(JSON.parse(options.body).queries[1]).toEqual({
      package: { name: "@scope/actual", ecosystem: "npm" },
      version: "2.0.0",
    });
    return { results: [{}, { vulns: [{ id: "GHSA-example" }] }] };
  };
  expect(await advisories(changed, request)).toEqual([{ package: changed[1], id: "GHSA-example" }]);
  await expect(advisories(changed, async () => ({ results: [] }))).rejects.toThrow(
    "Incomplete OSV batch",
  );
});

test("files one priority ticket per package and skips an existing marker", async () => {
  const matches = changed.map((entry) => ({ package: entry, id: "GHSA-example" }));
  const existing = advisoryTicket("tool", matches.slice(0, 1));
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    return JSON.stringify([[{ body: existing.marker }]]);
  };
  await publishTickets(matches, gh, "owner/repo");
  const creations = calls.filter((args) => args[0] === "issue");
  expect(creations).toHaveLength(1);
  expect(creations[0]).toContain("dependency-security");
  expect(creations[0].at(-1)).toContain("Read and diff");
  expect(creations[0].at(-1)).toContain("seven days old");
});

test("selects compatible and major upgrades after cooldown, and updates Effect together", () => {
  const workspaces = {
    "": { overrides: { effect: "4.2.0" }, dependencies: { effect: "4.2.0", crapload: "1.0.0" } },
    lib: { devDependencies: { effect: "~4.2.0", "@effect/ui": "1.0.0" } },
  };
  const groups = dependencyGroups(workspaces);
  expect([...groups.keys()]).toEqual(["effect"]);
  const entries = groups.get("effect");
  const metadata = {
    "dist-tags": { latest: "10.0.0" },
    versions: { "4.2.1": {}, "4.2.2": {}, "5.0.0": {}, "10.0.0": {} },
    time: {
      "4.2.1": "2026-01-01",
      "4.2.2": "2026-01-07",
      "5.0.0": "2026-01-01",
      "10.0.0": "2026-01-01",
    },
  };
  expect(selectUpdates(entries, metadata, Date.parse("2026-01-09"))).toEqual({
    major: "10.0.0",
    compatible: "4.2.1",
  });
  updateManifests(workspaces, "effect", entries, "4.2.1");
  expect(workspaces[""].overrides.effect).toBe("4.2.1");
  expect(workspaces.lib.devDependencies.effect).toBe("~4.2.1");
});

test("workspace Effect pins match the root override", async () => {
  const lock = Bun.JSON5.parse(await Bun.file("bun.lock").text());
  const root = await Bun.file("package.json").json();
  const manifests = Object.fromEntries(
    await Promise.all(
      Object.keys(lock.workspaces).map(async (directory) => [
        directory,
        await Bun.file(`${directory || "."}/package.json`).json(),
      ]),
    ),
  );
  const entries = dependencyGroups(manifests).get("effect");
  expect(entries.length).toBeGreaterThan(0);
  for (const { pin } of entries) expect(pin).toBe(root.overrides.effect);
});
