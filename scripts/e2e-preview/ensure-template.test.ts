import { expect, test } from "bun:test";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// Exercise the workflow's actual shell guard, replacing only the database calls.
const harness = `
set -eu
state=$(mktemp -d)
trap 'rm -rf "$state"' EXIT
bun() {
  if [[ "$1" == "-" ]]; then
    cat >/dev/null
    echo '{"project":"e2e","branch":"template"}'
  elif [[ "$#" == 2 && "$2" == "--check-pending" ]]; then
    echo check >&2
    if [[ -f "$state/migrated" ]]; then echo "$AFTER"; else echo "$BEFORE"; fi
  else
    echo migrate >&2
    touch "$state/migrated"
  fi
}
source scripts/e2e-preview/ensure-template.sh
`;

const hashes = await Promise.all(
  Array.from(new Bun.Glob("packages/db/drizzle/*/migration.sql").scanSync(), async (file) =>
    new Bun.CryptoHasher("sha256").update(await Bun.file(file).arrayBuffer()).digest("hex"),
  ),
);
const current = { appliedDrizzleHashes: hashes, drizzlePendingCount: 0, clusterPending: false };
const missing = { ...current, appliedDrizzleHashes: hashes.slice(1), drizzlePendingCount: 1 };

const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const run = async (
  before: Partial<typeof current> | null,
  after = current,
  project = "e2e",
  branch = "template",
) => {
  const result = Bun.spawn(["bash", "-c", harness], {
    stdout: "ignore",
    stderr: "pipe",
    env: {
      PATH: await Effect.runPromise(Config.String("PATH")),
      TEMPLATE_PROJECT: project,
      TEMPLATE_BRANCH: branch,
      KVITBIT_DB_MIGRATION_OWNER_URL: "stub",
      BEFORE: await Effect.runPromise(encode(before)),
      AFTER: await Effect.runPromise(encode(after)),
    },
  });
  return { code: await result.exited, calls: await new Response(result.stderr).text() };
};

test("a current template needs only a read", async () => {
  expect(await run(current)).toEqual({ code: 0, calls: "check\n" });
});

test.each([missing, { ...current, clusterPending: true }])(
  "repair missing migrations and check again (%#)",
  async (before) => {
    expect(await run(before)).toEqual({ code: 0, calls: "check\nmigrate\ncheck\n" });
    expect((await run(before, before)).code).not.toBe(0);
  },
);

test.each([{ ...current, appliedDrizzleHashes: ["unknown"] }, {}, null])(
  "never migrate an unknown journal or malformed report (%#)",
  async (before) => {
    const result = await run(before);
    expect(result.code).not.toBe(0);
    expect(result.calls).not.toContain("migrate\n");
  },
);

test.each([
  ["hidden-hall-00717862", "template"],
  ["other", "template"],
  ["e2e", "other"],
])("reject target %s/%s before checking migrations", async (project, branch) => {
  const result = await run(current, current, project, branch);
  expect(result.code).not.toBe(0);
  expect(result.calls).not.toContain("check\n");
});
