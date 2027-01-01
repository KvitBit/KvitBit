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
    return JSON.stringify([[{ number: 12, body: existing.body }]]);
  };
  await publishTickets(matches, gh, "owner/repo");
  const creations = calls.filter((args) => args[0] === "issue" && args[1] === "create");
  expect(creations).toHaveLength(1);
  expect(creations[0]).toContain("dependency-security");
  expect(creations[0].at(-1)).toContain("Read and diff");
  expect(creations[0].at(-1)).toContain("seven days old");
  expect(creations[0].at(-1)).toContain("bun@1.4.4");
});

test("adds newly disclosed advisories to an open ticket once", async () => {
  const prior = { package: changed[0], id: "GHSA-old" };
  const newer = { package: { ...changed[0], version: "1.2.4" }, id: "GHSA-new" };
  let body = advisoryTicket("tool", [prior]).body;
  const edits = [];
  const gh = (args) => {
    if (args[0] === "api") return JSON.stringify([[{ number: 42, body }]]);
    if (args[1] === "edit") {
      body = args.at(-1);
      edits.push(args);
    }
    return "";
  };
  await publishTickets([prior, newer], gh, "owner/repo");
  await publishTickets([prior, newer], gh, "owner/repo");
  expect(edits).toHaveLength(1);
  expect(edits[0].slice(0, 3)).toEqual(["issue", "edit", "42"]);
  expect(body).toContain("- 1.2.3: GHSA-old");
  expect(body).toContain("- 1.2.4: GHSA-new");
});

test("updates a prerelease pin within its track or to an eligible stable release", () => {
  const groups = dependencyGroups({ "": { dependencies: { "drizzle-orm": "1.0.0-rc.5" } } });
  const entries = groups.get("drizzle-orm");
  const metadata = {
    "dist-tags": { latest: "1.0.0" },
    versions: { "1.0.0-rc.6": {}, "1.0.1-alpha.1": {}, "1.0.0": {} },
    time: { "1.0.0-rc.6": "2026-01-01", "1.0.1-alpha.1": "2026-01-01", "1.0.0": "2026-01-03" },
  };
  expect(selectUpdates(entries, metadata, Date.parse("2026-01-09")).compatible).toBe("1.0.0-rc.6");
  expect(selectUpdates(entries, metadata, Date.parse("2026-01-11")).compatible).toBe("1.0.0");
});

test("numbered betas skip experimental builds even when semver ranks them higher", () => {
  const entries = [{ pin: "2.0.0-beta.87" }];
  const metadata = {
    "dist-tags": { latest: "2.0.0-beta.88" },
    versions: { "2.0.0-beta.88": {}, "2.0.0-beta.test-export-fix-4": {} },
    time: { "2.0.0-beta.88": "2026-12-03", "2.0.0-beta.test-export-fix-4": "2026-04-16" },
  };
  expect(selectUpdates(entries, metadata, Date.parse("2026-12-09")).compatible).toBeUndefined();
  expect(selectUpdates(entries, metadata, Date.parse("2026-12-11")).compatible).toBe(
    "2.0.0-beta.88",
  );
});

test("compound prerelease tracks advance only when all pins share the track", () => {
  const preview = { pin: "~2.0.0-beta.preview.1" };
  const metadata = {
    versions: { "2.0.0-beta.preview.2": {}, "2.0.0-beta.test.3": {} },
    time: { "2.0.0-beta.preview.2": "2026-01-01", "2.0.0-beta.test.3": "2026-01-01" },
  };
  const now = Date.parse("2026-01-10");
  expect(selectUpdates([preview], metadata, now).compatible).toBe("2.0.0-beta.preview.2");
  expect(
    selectUpdates([preview, { pin: "2.0.0-beta.87" }], metadata, now).compatible,
  ).toBeUndefined();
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

test("SQLite upgrades keep the mobile driver and the adapter override together", () => {
  const name = "@op-engineering/op-sqlite";
  const workspaces = {
    "": { overrides: { [name]: "19.0.7" } },
    mobile: { dependencies: { [name]: "19.0.7" } },
  };
  const entries = dependencyGroups(workspaces).get(name);
  expect(updateManifests(workspaces, name, entries, "19.0.8")).toEqual(new Set(["mobile", ""]));
  expect(workspaces.mobile.dependencies[name]).toBe("19.0.8");
  expect(workspaces[""].overrides[name]).toBe("19.0.8");
});

test("Neon upgrades keep Alchemy on the same Neon and core release", () => {
  const name = "@distilled.cloud/neon";
  const core = "@distilled.cloud/core";
  const workspaces = {
    "": { overrides: { [name]: "1.0.0-rc.23", [core]: "1.0.0-rc.23" } },
    alchemy: { dependencies: { [name]: "1.0.0-rc.23" } },
  };
  const entries = dependencyGroups(workspaces).get(name);
  expect(updateManifests(workspaces, name, entries, "1.0.0-rc.24")).toEqual(
    new Set(["alchemy", ""]),
  );
  expect(workspaces[""].overrides).toEqual({ [name]: "1.0.0-rc.24", [core]: "1.0.0-rc.24" });
});

test("workspace Effect, SQLite and Neon pins match the root overrides", async () => {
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
  const neon = lock.packages["@distilled.cloud/neon"][2];
  expect(neon.dependencies["@distilled.cloud/core"]).toBe(root.overrides["@distilled.cloud/core"]);
  const groups = dependencyGroups(manifests);
  for (const name of ["effect", "@op-engineering/op-sqlite", "@distilled.cloud/neon"]) {
    const entries = groups.get(name);
    expect(entries.length).toBeGreaterThan(0);
    for (const { pin } of entries) expect(pin).toBe(root.overrides[name]);
  }
});

test("the mobile release dependency remains successful when the PR scan is inapplicable", async () => {
  const mobile = Bun.YAML.parse(await Bun.file(".github/workflows/mobile-release.yml").text());
  const policy = Bun.YAML.parse(await Bun.file(".github/workflows/dependency-policy.yml").text());
  expect(mobile.jobs["dependency-policy"]).toEqual({
    uses: "./.github/workflows/dependency-policy.yml",
    with: { "pull-requests-only": true },
  });
  const prerequisite = policy.jobs["dependency-policy"];
  expect(prerequisite.if).toBeUndefined();
  const [releaseStep, ...scanSteps] = prerequisite.steps;
  expect(releaseStep.if).toBe("inputs.pull-requests-only && github.event_name != 'pull_request'");
  expect(releaseStep.run).toBe(":");
  for (const step of scanSteps) {
    expect(step.if).toBe(
      `\${{ !inputs.pull-requests-only || github.event_name == 'pull_request' }}`,
    );
  }
  expect(mobile.jobs.prepare.needs).toEqual(["dependency-policy", "select-source"]);
  expect(mobile.jobs.prepare.if).toContain("needs.select-source.outputs.source-sha");
  for (const job of ["plan-auto", "rollback"]) expect(mobile.jobs[job].needs).toBe("prepare");
});
