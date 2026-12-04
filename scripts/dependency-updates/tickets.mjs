const label = "dependency-upgrade";
const securityLabel = "dependency-security";

const findingLines = (matches) =>
  matches.map(({ package: { version }, id }) => `- ${version}: ${id}`);

export function advisoryTicket(name, matches) {
  const marker = `<!-- kvitbit-dep-upgrade:group:security:${name} -->`;
  const findings = findingLines(matches).join("\n");
  return {
    marker,
    title: `Priority dependency upgrade: ${name}`,
    body: `${marker}

OSV reports advisories for installed versions:

${findings}

Identify a fixed version and confirm it clears the dependency policy and CI.
If the fix is less than seven days old, fetch the published source for both
the currently installed version and the proposed version without installing
or executing it. Read and diff the sources and package contents, including
install scripts and bundled files. Verify that the fix is legitimate and
that the published changes show no signs of supply-chain tampering.

Once verified, add the exact name@version to minimumReleaseAgeExcludes in
bunfig.toml. Generate the lockfile with
\`npm exec --yes --package=bun@1.4.4 -- bun install --lockfile-only --ignore-scripts\`.
Bun 1.4.4 supports exact-version exceptions during resolution. The pinned
Bun 1.4.2 can install the resulting lockfile in frozen mode. Run the pre-install dependency policy
and regenerate bun.nix. Open a draft PR on the issue-pool branch and wait for
CI to pass on that commit before marking it ready for review. Record the source
comparison and evidence in the PR. The updater will propose removing the
exception once the version is seven days old.
`,
  };
}

export async function publishTickets(matches, gh, repository) {
  if (!matches.length) return;
  await gh([
    "label",
    "create",
    label,
    "--force",
    "--description",
    "Dependency upgrades for the issue pool",
  ]);
  await gh([
    "label",
    "create",
    securityLabel,
    "--force",
    "--description",
    "Priority dependency security work",
  ]);
  const existing = JSON.parse(
    await gh([
      "api",
      "--paginate",
      "--slurp",
      `repos/${repository}/issues?state=open&labels=${label}&per_page=100`,
    ]),
  ).flat();
  const packages = Map.groupBy(matches, ({ package: { name } }) => name);
  for (const [name, findings] of packages) {
    const { marker, title, body } = advisoryTicket(name, findings);
    const issue = existing.find((item) => !item.pull_request && item.body?.includes(marker));
    if (issue) {
      const previous = new Set(issue.body.split("\n"));
      const additions = findingLines(findings).filter((line) => !previous.has(line));
      if (additions.length > 0) {
        const updated = `${issue.body.trimEnd()}\n\nAdditional OSV findings\n\n${additions.join("\n")}\n`;
        await gh(["issue", "edit", String(issue.number), "--body", updated]);
      }
    } else {
      await gh([
        "issue",
        "create",
        "--label",
        label,
        "--label",
        securityLabel,
        "--title",
        title,
        "--body",
        body,
      ]);
    }
  }
}

if (import.meta.main) {
  const gh = async (args) => {
    const result = Bun.spawn(["gh", ...args], { stdout: "pipe", stderr: "inherit" });
    const output = await new Response(result.stdout).text();
    if (await result.exited) throw new Error(`gh ${args[0]} failed`);
    return output;
  };
  await publishTickets(await Bun.file(Bun.argv[2]).json(), gh, Bun.argv[3]);
}
