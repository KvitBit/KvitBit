import { expect, test } from "bun:test";

const serverDir = `${import.meta.dir}/../..`;
const auditPath = `${serverDir}/../../docs/design/core-surface-audit.tsv`;

// The committed audit must equal the generator's output for this tree.
// Regenerate with: bun apps/server/core-surface-audit.ts > docs/design/core-surface-audit.tsv
test("docs/design/core-surface-audit.tsv matches apps/server/core-surface-audit.ts", async () => {
  const child = Bun.spawn([process.execPath, "--no-env-file", "core-surface-audit.ts"], {
    cwd: serverDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect({ stderr, exitCode }).toEqual({ stderr: "", exitCode: 0 });
  expect(stdout).toBe(await Bun.file(auditPath).text());
});
