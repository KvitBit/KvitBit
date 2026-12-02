const label = "dependency-upgrade";
const securityLabel = "dependency-security";

export function advisoryTicket(name, matches) {
  const marker = `<!-- kvitbit-dep-upgrade:group:security:${name} -->`;
  const findings = matches.map(({ package: { version }, id }) => `- ${version}: ${id}`).join("\n");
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

Once verified, add the exact name@version to minimumReleaseAgeExcludes and
open the upgrade PR. Remove the exception once the version is seven days old.
Record the source comparison and evidence in the PR.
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
    if (!issue)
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

if (import.meta.main) {
  const gh = async (args) => {
    const result = Bun.spawn(["gh", ...args], { stdout: "pipe", stderr: "inherit" });
    const output = await new Response(result.stdout).text();
    if (await result.exited) throw new Error(`gh ${args[0]} failed`);
    return output;
  };
  await publishTickets(await Bun.file(Bun.argv[2]).json(), gh, Bun.argv[3]);
}
